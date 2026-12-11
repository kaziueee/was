'use strict';

// Paczki nieodebrane (prośba usera 09.12): klient nie odebrał paczki, przewoźnik odesłał ją do nas, a zwrotu
// w Allegro nikt nie zgłosił. Allegro nie ma listy takich paczek — ślad jest tylko w śledzeniu NASZEJ przesyłki
// (kod RETURNED albo opis „zwrócona do nadawcy”). Ten job śledzi wysłane paczki z obu kont:
//   1. zamówienia SENT (pierwszy przebieg / raz na dobę — 35 dni dzień po dniu, potem tylko zmienione od ostatniego),
//   2. przesyłki zamówień, o które jeszcze nie pytaliśmy (raz na zamówienie),
//   3. śledzenie po 20 listów naraz: pierwszy raz 3 dni po nadaniu (większość jest wtedy doręczona i wypada),
//      dalej co 12 h, paczka wracająca do nas co 6 h, po 45 dniach koniec.
// Skala (09.12): ~32,5 tys. wysłanych zamówień w 30 dni, śledzenie 20 listów ≈ 35 ms. Wszystko to I/O; zapisy
// do SQLite po kilka-kilkaset wierszy w jednej transakcji (zasada 7).
// Wynik czyta lista zwrotów (services/zwroty-allegro.js) — wiersze w stanie zwrocona / wrocila.
// ZWROTY_NIEODEBRANE=0 wyłącza, ZWROTY_NIEODEBRANE_MIN = co ile minut (domyślnie 30).

const allegro = require('../pricing/allegro');
const db = require('../db/database');
const M = require('./zwroty-allegro-model');
const { interwalMsZMinut } = require('./interwal');

const DNI_WSTECZ = 35;            // zamówienia kupione najdalej tyle dni temu
const DNI_DO_PIERWSZEGO = 3;      // pierwsze śledzenie po nadaniu
const DNI_KONIEC = 45;            // po tylu dniach od nadania przestajemy śledzić
const ZAMOWIEN_NA_PRZEBIEG = 2000; // pytań o przesyłki na przebieg i konto (~15 s; pierwsze uzupełnienie ~32 tys. rozkłada się na kilka godzin)
const PACZEK_NA_ZAPYTANIE = 20;
const ZAPYTAN_SLEDZENIA = 80;     // ×20 = 1600 paczek na przebieg
const H = 3600e3;

const iso = (t) => new Date(t).toISOString();
let ostatniPelny = 0;
const ostatniPrzyrost = new Map();   // konto → czas startu ostatniego udanego przeglądu
let trwa = false;

// Lista zamówień SENT. Offset Allegro sięga ~10 tys., a ekajtek ma ~1000 zamówień dziennie — dlatego dzień po dniu.
async function zamowieniaWyslane(konto, { pelny }) {
  const out = [];
  const strona = async (query) => {
    for (let offset = 0; offset < 9900; offset += 100) {
      const j = await allegro.api(konto, '/order/checkout-forms', { proby: 2, timeoutMs: 20_000, query: { ...query, 'fulfillment.status': 'SENT', limit: 100, offset } });
      const f = j?.checkoutForms || [];
      out.push(...f);
      if (f.length < 100) break;
    }
  };
  if (pelny || !ostatniPrzyrost.has(konto)) {
    const teraz = Date.now();
    for (let d = DNI_WSTECZ; d > 0; d--) {
      await strona({ 'lineItems.boughtAt.gte': iso(teraz - d * 864e5), 'lineItems.boughtAt.lte': iso(teraz - (d - 1) * 864e5) });
    }
  } else {
    await strona({ 'updatedAt.gte': iso(ostatniPrzyrost.get(konto) - 2 * H) });
  }
  return out;
}

function nowePrzesylki(konto, zamowienia) {
  const znane = new Set(db.prepare('SELECT zamowienie_id FROM allegro_paczki_zam WHERE konto = ? AND (przesylek > 0 OR proby >= 3)').all(konto).map((r) => r.zamowienie_id));
  return zamowienia.filter((z) => !znane.has(z.id));
}

async function pobierzPrzesylki(konto, zamowienia) {
  const wyniki = [];
  let i = 0;
  const pracownik = async () => {
    while (i < zamowienia.length) {
      const z = zamowienia[i++];
      try {
        const j = await allegro.api(konto, `/order/checkout-forms/${encodeURIComponent(z.id)}/shipments`, { proby: 2, timeoutMs: 15_000 });
        wyniki.push({ z, przesylki: j?.shipments || [] });
      } catch { /* następny przebieg */ }
    }
  };
  await Promise.all(Array.from({ length: 4 }, pracownik));
  const zapiszZam = db.prepare(`INSERT INTO allegro_paczki_zam (konto, zamowienie_id, przesylek, proby, sprawdzone) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT (konto, zamowienie_id) DO UPDATE SET przesylek = excluded.przesylek, proby = proby + 1, sprawdzone = excluded.sprawdzone`);
  const zapiszPaczke = db.prepare(`INSERT OR IGNORE INTO allegro_paczki (konto, waybill, przewoznik, zamowienie_id, wyslana, login, rynek, pozycje_json, stan, nastepne)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'w_drodze', ?)`);
  const teraz = iso(Date.now());
  db.exec('BEGIN');
  try {
    for (const { z, przesylki } of wyniki) {
      zapiszZam.run(konto, z.id, przesylki.length, teraz);
      const pozycje = JSON.stringify((z.lineItems || []).map((l) => ({ nazwa: l?.offer?.name || '', ilosc: Number(l.quantity) || 0 })));
      for (const p of przesylki) {
        if (!p.waybill || !p.carrierId) continue;
        const wyslana = p.createdAt || teraz;
        zapiszPaczke.run(konto, p.waybill, p.carrierId, z.id, wyslana, z?.buyer?.login || null, M.RYNKI[z?.marketplace?.id] || 'PL', pozycje,
          iso(Date.parse(wyslana) + DNI_DO_PIERWSZEGO * 864e5));
      }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return wyniki.length;
}

// Śledzenie paczek, którym minął termin: po przewoźniku, 20 listów na zapytanie.
async function sledz() {
  const teraz = Date.now();
  const doSprawdzenia = db.prepare(`SELECT konto, waybill, przewoznik, wyslana, stan FROM allegro_paczki
    WHERE stan IN ('w_drodze', 'zwrocona') AND nastepne <= ? ORDER BY nastepne LIMIT ?`).all(iso(teraz), ZAPYTAN_SLEDZENIA * PACZEK_NA_ZAPYTANIE);
  const grupy = new Map();
  for (const w of doSprawdzenia) {
    const k = `${w.konto}|${w.przewoznik}`;
    if (!grupy.has(k)) grupy.set(k, []);
    grupy.get(k).push(w);
  }
  const zmiany = [];
  for (const [k, wiersze] of grupy) {
    const [konto, przewoznik] = k.split('|');
    for (let i = 0; i < wiersze.length; i += PACZEK_NA_ZAPYTANIE) {
      const paczka = wiersze.slice(i, i + PACZEK_NA_ZAPYTANIE);
      const qs = paczka.map((w) => `waybill=${encodeURIComponent(w.waybill)}`).join('&');
      let j;
      try {
        j = await allegro.api(konto, `/order/carriers/${encodeURIComponent(przewoznik)}/tracking?${qs}`, { proby: 2, timeoutMs: 20_000 });
      } catch {
        for (const w of paczka) zmiany.push({ w, ocena: null });
        continue;
      }
      const poListach = new Map((j?.waybills || []).map((x) => [x.waybill, x?.trackingDetails?.statuses || null]));
      for (const w of paczka) {
        const st = poListach.get(w.waybill);
        zmiany.push({ w, ocena: st ? M.ocenSledzenie(st) : null });
      }
    }
  }
  const upd = db.prepare('UPDATE allegro_paczki SET stan = ?, zwrocona = COALESCE(?, zwrocona), wrocila = COALESCE(?, wrocila), sprawdzona = ?, nastepne = ? WHERE konto = ? AND waybill = ?');
  const licz = { sprawdzone: zmiany.length, doreczone: 0, zwrocone: 0, wrocily: 0 };
  db.exec('BEGIN');
  try {
    for (const { w, ocena } of zmiany) {
      const stary = Date.parse(w.wyslana) < teraz - DNI_KONIEC * 864e5;
      let stan = ocena ? ocena.stan : w.stan;
      if (stan === 'w_drodze' && stary) stan = 'stara';
      const za = stan === 'zwrocona' ? 6 * H : ocena ? 12 * H : 24 * H;   // bez śledzenia (przewoźnik nie oddaje) — raz na dobę
      if (stan === 'doreczona') licz.doreczone++;
      if (stan === 'zwrocona') licz.zwrocone++;
      if (stan === 'wrocila') licz.wrocily++;
      upd.run(stan, ocena?.zwrocona || null, ocena?.wrocila || null, iso(teraz), iso(teraz + za), w.konto, w.waybill);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return licz;
}

async function przebieg() {
  if (trwa) return null;
  trwa = true;
  const t0 = Date.now();
  try {
    if (!allegro.skonfigurowany()) return null;
    const pelny = Date.now() - ostatniPelny > 24 * H;
    let zamowien = 0; let pytanych = 0;
    for (const konto of allegro.kontaAutoryzowane()) {
      const start = Date.now();
      try {
        const zam = await zamowieniaWyslane(konto, { pelny });
        zamowien += zam.length;
        const nowe = nowePrzesylki(konto, zam).slice(0, ZAMOWIEN_NA_PRZEBIEG);
        pytanych += await pobierzPrzesylki(konto, nowe);
        ostatniPrzyrost.set(konto, start);
      } catch (e) {
        console.warn(`[paczki-nieodebrane] ${konto}: ${e.message}`);
      }
    }
    if (pelny) ostatniPelny = Date.now();
    const s = await sledz();
    console.log(`[paczki-nieodebrane] ${pelny ? 'pełny' : 'przyrost'}: zamówień ${zamowien}, przesyłki ${pytanych} zam., śledzenie ${s.sprawdzone}`
      + ` (doręczone ${s.doreczone}, wracają ${s.zwrocone}, wróciły ${s.wrocily}) w ${Math.round((Date.now() - t0) / 1000)} s`);
    return s;
  } catch (e) {
    console.warn('[paczki-nieodebrane]', e.message);
    return null;
  } finally {
    trwa = false;
  }
}

// Paczki, które wracają albo wróciły (lista zwrotów). Jeden wiersz na zamówienie. u_nas = potwierdzenie człowieka.
function nieodebrane({ dni = 60 } = {}) {
  return db.prepare(`SELECT p.konto, p.zamowienie_id, p.waybill, p.przewoznik, p.wyslana, p.login, p.rynek, p.pozycje_json, p.stan, p.zwrocona, p.wrocila,
      u.kiedy u_nas_kiedy, u.kto u_nas_kto
    FROM allegro_paczki p LEFT JOIN allegro_nieodebrane_u_nas u ON u.konto = p.konto AND u.zamowienie_id = p.zamowienie_id
    WHERE (p.stan IN ('zwrocona', 'wrocila') AND p.zwrocona >= ?) OR u.kiedy >= ?
    ORDER BY COALESCE(p.zwrocona, u.kiedy)`).all(iso(Date.now() - dni * 864e5), iso(Date.now() - dni * 864e5))
    .filter((w, i, a) => a.findIndex((x) => x.konto === w.konto && x.zamowienie_id === w.zamowienie_id) === i);
}

// Zamówienie po liście przewozowym z naklejki (AD0RKL93PLPQGD9TQ) — tylko dla paczek, które job już zna.
function poLiscie(kod) {
  const k = String(kod || '').trim().toUpperCase();
  if (!k) return null;
  return db.prepare('SELECT konto, zamowienie_id FROM allegro_paczki WHERE UPPER(waybill) = ? LIMIT 1').get(k) || null;
}

// Wiersz joba dla jednego zamówienia (zwrot klienta nienadany, a nasza paczka wróciła — 9XOK).
function wierszZamowienia(konto, zamowienieId) {
  return db.prepare('SELECT stan, zwrocona, wrocila FROM allegro_paczki WHERE konto = ? AND zamowienie_id = ? ORDER BY wrocila DESC LIMIT 1').get(konto, zamowienieId) || null;
}

// „Paczka jest u nas” — potwierdzenie człowieka (pierwsze zostaje: kiedy paczka naprawdę była w ręku).
function uNas(konto, zamowienieId) {
  return db.prepare('SELECT kiedy, kto FROM allegro_nieodebrane_u_nas WHERE konto = ? AND zamowienie_id = ?').get(konto, zamowienieId) || null;
}
function oznaczUNas(konto, zamowienieId, kto) {
  db.prepare('INSERT OR IGNORE INTO allegro_nieodebrane_u_nas (konto, zamowienie_id, kiedy, kto) VALUES (?, ?, ?, ?)').run(konto, zamowienieId, iso(Date.now()), kto || null);
  return uNas(konto, zamowienieId);
}

function start() {
  if (process.env.ZWROTY_NIEODEBRANE === '0') { console.log('[paczki-nieodebrane] wyłączone (ZWROTY_NIEODEBRANE=0)'); return; }
  const ms = interwalMsZMinut(process.env.ZWROTY_NIEODEBRANE_MIN, 30, 'ZWROTY_NIEODEBRANE_MIN');
  setTimeout(() => { przebieg(); setInterval(przebieg, ms).unref(); }, 12 * 60 * 1000).unref();
}

module.exports = { start, przebieg, nieodebrane, poLiscie, uNas, oznaczUNas, wierszZamowienia };
