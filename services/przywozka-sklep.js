'use strict';

// Przywozka ze sklepu na K4 (MAG -> K4) - druga strona przerzutow, strona /sklep/, zakladka "Przywozka na K4"
// (prosba usera 2026-12-04). Sklep widzi liste "Do przywiezienia z MAG" (services/przywozka-mag.js - ta sama co
// w Zestawieniach) ze zdjeciami, skanuje znalezione albo potwierdza recznie (towar bez EAN-u) i wysyla MM MAG -> K4:
// pelne albo NIEPELNE (czegos nie udalo sie znalezc). Kompletowanie trwa w przegladarce sklepu; w WMS zapisujemy
// dopiero wysylke (przywozki_sklep + pozycje, takze braki - zeby bylo widac, czego zabraklo).
//
// MM idzie zwykla kolejka ruchow (services/ruchy-gt.js), jednym dokumentem na wysylke: grupa PRZYW<nr>-MAG.
// Klucz 'WMS-RUCH:PRZYW...' przepuszczaja zapytania przywozek na K4 (gt-dokumenty), wiec towar laduje w strefie
// przywozek i magazynier rozklada go jak kazda przywozke. Stany WMS bez zmian (towar nie ma jeszcze polki).
// Dlatego przywozka idzie WYLACZNIE MM grupowym (straznik w ruchy-gt: bez mostu z 'mm_pozycje' ruch nie wychodzi).
// Nieudana wysylka (most lezy, Sfera odmowila) = przywozka "niewyslana": czeka na reczne Ponow / Anuluj, job
// ponawiania jej nie rusza (decyzja usera 2026-12-04 - automat po godzinie zdublowalby reczny MM z Subiekta).

const db = require('../db/database');
const { query } = require('./gt-sql');
const gtProdukty = require('./gt-produkty');
const { wykonajRuchGT, wyczyscPauzeGrupy } = require('./ruchy-gt');
const gtDokumenty = require('./gt-dokumenty');
const audyt = require('./audyt');
const awarie = require('./awarie');
const przywozkaMag = require('./przywozka-mag');
const M = require('./przerzuty-model');
const { BladPrzerzutu } = require('./przerzuty');

const blad = (kod, tekst, dane) => new BladPrzerzutu(kod, tekst, dane);
const MAX_POZYCJI = 500;

// Sztuki juz wyslane ze sklepu, ktorych MM jeszcze nie ma w GT (most w trakcie albo wylaczony - ruch czeka
// w kolejce). Subiekt ich jeszcze nie widzi na K4, wiec bez odjecia lista pokazalaby je dalej i sklep wyslalby
// ten sam towar drugi raz. Map<tw_Id, szt>.
function wDrodze() {
  const r = db.prepare(`SELECT artykul_gt_id AS tw, SUM(ilosc) AS szt FROM ruchy
    WHERE mm_grupa LIKE ? AND dok_gt_numer IS NULL AND status IN ('pending', 'wstrzymany') GROUP BY artykul_gt_id`)
    .all(`${M.PREFIKS_PRZYWOZKI}%`);
  return new Map(r.map((w) => [Number(w.tw), Number(w.szt) || 0]));
}

// Lista do kompletowania: tylko to, co da sie dzis przywiezc (potrzeba > 0), z grupa do sortowania po sklepie.
async function lista() {
  let l;
  try { l = await przywozkaMag.doPrzywiezieniaZMag(); } catch (e) {
    throw blad(503, 'Subiekt nie odpowiada — lista do przywiezienia niedostępna. Spróbuj za chwilę.');
  }
  const pozycje = [];
  const droga = wDrodze();
  for (const p of l.produkty) {
    const st = p.stany_gt || {};
    const pot = M.potrzebaPrzywozki(st, p.na_zestawy?.szt || 0);
    const jedzie = droga.get(Number(p.artykul_gt_id)) || 0;
    const potrzeba = Math.max(pot.potrzeba - jedzie, 0);
    if (potrzeba <= 0) continue;
    pozycje.push({
      tw_id: Number(p.artykul_gt_id), symbol: p.symbol, nazwa: p.nazwa, ean: p.ean || null,
      potrzeba, brak_k4: pot.brak, na_zestawy: pot.na_zestawy, w_drodze: jedzie,
      mag: Number(st.MAG?.ilosc) || 0, mag_dost: Math.max(pot.mag_dost - jedzie, 0),
    });
  }
  const grupy = await grupyTowarow(pozycje.map((p) => p.tw_id));
  for (const p of pozycje) p.grupa = grupy.get(p.tw_id) || '';
  pozycje.sort((a, b) => a.grupa.localeCompare(b.grupa, 'pl') || String(a.nazwa).localeCompare(String(b.nazwa), 'pl'));
  try { require('./zdjecia').rozgrzej(pozycje.map((p) => p.symbol)); } catch { /* podglad bez zdjec */ }
  return { pozycje, zestawy_blad: l.zestawy_blad };
}

async function grupyTowarow(ids) {
  if (!ids.length) return new Map();
  try {
    const r = await query(`SELECT t.tw_Id, g.grt_Nazwa FROM tw__Towar t LEFT JOIN sl_GrupaTw g ON g.grt_Id = t.tw_IdGrupa
      WHERE t.tw_Id IN (${ids.filter(Number.isInteger).join(',')})`);
    return new Map((r.recordset ?? r).map((w) => [w.tw_Id, String(w.grt_Nazwa || '').trim()]));
  } catch { return new Map(); }
}

// Skan w sklepie: kod -> towar wg GT (tozsamosc po tw_Id, nie po napisie - CLAUDE.md "Tozsamosc towaru").
async function skan(kod) {
  const k = String(kod || '').trim();
  if (!k) throw blad(400, 'Pusty kod');
  let tw = null;
  try { tw = await gtProdukty.znajdzTowarPoKodzie(k); } catch { throw blad(503, 'Subiekt nie odpowiada — nie da się rozpoznać kodu.'); }
  if (!tw) throw blad(404, `Nie znam kodu ${k}`);
  return { tw_id: Number(tw.artykul_gt_id), symbol: tw.symbol, nazwa: tw.nazwa };
}

const wToku = { teraz: false };

// pozycje: [{ tw_id, potrzeba, ilosc, reczne }] - ilosc 0 = nie znaleziono (trafia do brakow).
async function wyslij({ pozycje, uwagi } = {}, kto) {
  if (!Array.isArray(pozycje) || !pozycje.length) throw blad(400, 'Lista jest pusta');
  if (pozycje.length > MAX_POZYCJI) throw blad(400, `Najwyżej ${MAX_POZYCJI} pozycji naraz`);
  const wpisy = new Map();
  for (const p of pozycje) {
    const tw = Number(p?.tw_id), ilo = Number(p?.ilosc ?? 0), pot = Number(p?.potrzeba ?? 0);
    if (!Number.isInteger(tw) || tw <= 0) throw blad(400, 'Pozycja bez poprawnego tw_id');
    if (!Number.isInteger(ilo) || ilo < 0 || ilo > 10000) throw blad(400, `Ilość musi być liczbą całkowitą 0–10000 (${p.ilosc})`);
    if (wpisy.has(tw)) throw blad(400, 'Ten sam towar dwa razy na liście');
    wpisy.set(tw, { tw, ilosc: ilo, potrzeba: Number.isInteger(pot) && pot >= 0 ? pot : 0, reczne: !!p.reczne });
  }
  const doWyslania = [...wpisy.values()].filter((p) => p.ilosc > 0);
  if (!doWyslania.length) throw blad(409, 'Nic nie zostało znalezione — nie ma czego wysłać');
  if (wToku.teraz) throw blad(409, 'Inna przywózka właśnie się wysyła — spróbuj za chwilę');
  wToku.teraz = true;
  try {
    // Tozsamosc, rodzaj i stan MAG z GT na nowo (zasada 6: MAG najwyzej stan - rezerwacje; wszystko albo nic).
    const ids = [...wpisy.keys()];
    let towary, stany;
    try {
      towary = new Map((await query(`SELECT tw_Id, tw_Symbol, tw_Nazwa, tw_Rodzaj FROM tw__Towar WHERE tw_Id IN (${ids.join(',')})`)).recordset
        .map((t) => [Number(t.tw_Id), t]));
      stany = await gtProdukty.pobierzStanyGt(doWyslania.map((p) => String(p.tw)));
    } catch (e) {
      throw blad(503, 'Subiekt nie odpowiada — przywózka wstrzymana, nic nie wysłano. Spróbuj za chwilę.');
    }
    const bledy = [];
    for (const p of wpisy.values()) {
      const t = towary.get(p.tw);
      if (!t) { bledy.push(`towaru ${p.tw} nie ma w Subiekcie`); continue; }
      p.symbol = String(t.tw_Symbol || '').trim();
      p.nazwa = String(t.tw_Nazwa || '').trim();
      if (p.ilosc <= 0) continue;
      if (Number(t.tw_Rodzaj) !== 1) { bledy.push(`${p.symbol} to zestaw albo usługa — przywieź składniki`); continue; }
      const mag = stany.get(String(p.tw))?.MAG || {};
      const dost = Math.max((Number(mag.ilosc) || 0) - (Number(mag.rezerwacja) || 0), 0);
      if (p.ilosc > dost) bledy.push(`${p.symbol}: na MAG można wydać najwyżej ${dost} szt. (stan − rezerwacje), wysyłasz ${p.ilosc}`);
    }
    if (bledy.length) throw blad(409, `Nie wysłano: ${bledy.join(' · ')}. Popraw i wyślij jeszcze raz.`, { bledy });

    const pelna = [...wpisy.values()].every((p) => p.ilosc >= p.potrzeba);
    const ruchy = [];
    let id;
    db.exec('BEGIN');
    try {
      id = Number(db.prepare('INSERT INTO przywozki_sklep (wyslal, uwagi, pelna) VALUES (?, ?, ?)')
        .run(kto ?? null, uwagi ? String(uwagi).slice(0, 500) : null, pelna ? 1 : 0).lastInsertRowid);
      const grupa = M.grupaPrzywozki(id);
      const insPoz = db.prepare(`INSERT INTO przywozki_sklep_pozycje (przywozka_id, artykul_gt_id, symbol, nazwa, potrzeba, ilosc, reczne, ruch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      // MM MAG -> K4 bez lokalizacji: zrodlo = magazyn zewnetrzny, cel = K4 (towar czeka w strefie przywozek)
      const insRuch = db.prepare(`INSERT INTO ruchy (typ, artykul_gt_id, artykul_symbol, mag_zrodlo_zewnetrzny, mag_cel_zewnetrzny,
          ilosc, status, operator, mm_grupa) VALUES ('MM', ?, ?, 'MAG', 'K4', ?, 'pending', ?, ?)`);
      for (const p of wpisy.values()) {
        let ruchId = null;
        if (p.ilosc > 0) {
          ruchId = Number(insRuch.run(String(p.tw), p.symbol, p.ilosc, kto ?? null, grupa).lastInsertRowid);
          ruchy.push({ ruchId, p });
        }
        insPoz.run(id, String(p.tw), p.symbol, p.nazwa, p.potrzeba, p.ilosc, p.reczne ? 1 : 0, ruchId);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    const braki = [...wpisy.values()].filter((p) => p.ilosc < p.potrzeba).map((p) => ({ symbol: p.symbol, brak: p.potrzeba - p.ilosc }));
    audyt.zapisz({ uzytkownik: kto, akcja: 'przywozka_sklep', magazyn: 'MAG', lokalizacja: 'MAG → K4',
      ilosc: ruchy.reduce((s, r) => s + r.p.ilosc, 0), przed: { przywozka: id, pozycji: ruchy.length, pelna, braki } });

    // Dokument OD RAZU, nie w tle: sklep ma wiedziec, czy MM powstal. Jeden MM na grupe (ruchy-gt dokumentGrupy),
    // kolejne ruchy grupy tylko odbieraja numer. Blad = przywozka "niewyslana" - czeka na reczne Ponow / Anuluj
    // (job ponawiania jej nie rusza, services/ruchy-retry.js).
    const wynik = await wykonajMM(id, ruchy.map((r) => ({ ruchId: r.ruchId, tw: r.p.tw, symbol: r.p.symbol, ilosc: r.p.ilosc, reczne: r.p.reczne })), kto);
    return { id, pelna, pozycji: ruchy.length, szt: ruchy.reduce((s, r) => s + r.p.ilosc, 0), braki, ...wynik };
  } finally {
    wToku.teraz = false;
  }
}

// Wystawia MM dla ruchow przywozki (po kolei - most i tak ma jeden watek). → { wyslana, dokumenty, blad }
async function wykonajMM(id, ruchy, kto) {
  for (const r of ruchy) {
    try {
      const w = await wykonajRuchGT(r.ruchId);
      audyt.zapisz({ uzytkownik: kto, akcja: 'przywozka_MM', artykul_gt_id: String(r.tw), artykul_symbol: r.symbol,
        magazyn: 'MAG', lokalizacja: 'MAG → K4', ilosc: r.ilosc, wynik: w?.status, ruch_id: r.ruchId,
        dok_gt_numer: w?.dok_gt_numer, przed: { przywozka: id, reczne: r.reczne } });
    } catch (e) {
      awarie.blad('przywozka', `MM ruchu #${r.ruchId} (przywozka #${id}): ${e.message}`);
    }
  }
  await domknijZNumerem(id);
  return stanMM(id);
}

// Ruch, ktory odpadl wczesniej w petli (przywozka #36, 10.12: timeout GT przy szukaniu duplikatu), a numer MM
// dostal od pozniejszego wywolania tej samej grupy, zostalby 'pending' ze starym bledem na zawsze - job ponawiania
// przywozek nie rusza, a "Ponow" bierze tylko ruchy bez numeru. Drugi przebieg nie pyta mostu (numer juz jest),
// tylko konczy ruch jak kazdy udany (status 'ok', blad_opis = NULL).
async function domknijZNumerem(id) {
  for (const r of ruchyPrzywozki(id).filter((x) => x.dok_gt_numer && x.status === 'pending')) {
    try {
      await wykonajRuchGT(r.id);
    } catch (e) {
      awarie.blad('przywozka', `Domkniecie ruchu #${r.id} z MM ${r.dok_gt_numer} (przywozka #${id}): ${e.message}`);
    }
  }
}

function ruchyPrzywozki(id) {
  return db.prepare(`SELECT r.* FROM przywozki_sklep_pozycje p JOIN ruchy r ON r.id = p.ruch_id
    WHERE p.przywozka_id = ? ORDER BY r.id`).all(Number(id));
}

function stanMM(id) {
  const r = ruchyPrzywozki(id);
  const bez = r.filter((x) => !x.dok_gt_numer);
  return {
    wyslana: r.length > 0 && !bez.length,
    dokumenty: [...new Set(r.map((x) => x.dok_gt_numer).filter(Boolean))],
    blad: bez.length ? (bez.find((x) => x.blad_opis)?.blad_opis || 'MM jeszcze nie powstał') : null,
  };
}

function naglowek(id) {
  const n = db.prepare('SELECT * FROM przywozki_sklep WHERE id = ?').get(Number(id));
  if (!n) throw blad(404, 'Nie ma takiej przywózki');
  if (n.status === 'anulowana') throw blad(409, `Przywózka #${n.id} jest anulowana`);
  return n;
}

const wTokuPrzywozki = new Set();

// "Ponow probe": niewyslane ruchy przywozki jeszcze raz do mostu. Wstrzymane (3 odmowy Sfery) wracaja do kolejki
// z wyzerowanym licznikiem - jak "Ponow" w Logu zmian. Idempotencja jest w ruchy-gt: przy ponowieniu najpierw
// szukamy MM po kluczu grupy, wiec dokument, ktory jednak powstal (zgubiona odpowiedz), zostanie podpiety, nie zdublowany.
async function ponow(id, kto) {
  const n = naglowek(id);
  if (wTokuPrzywozki.has(n.id)) throw blad(409, 'Ta przywózka właśnie się wysyła');
  wTokuPrzywozki.add(n.id);
  try {
    const doWyslania = ruchyPrzywozki(n.id).filter((r) => !r.dok_gt_numer);
    if (!doWyslania.length) {
      await domknijZNumerem(n.id);
      return { id: n.id, ...stanMM(n.id) };
    }
    db.prepare(`UPDATE ruchy SET status = 'pending', mm_odmowy = 0 WHERE mm_grupa = ? AND dok_gt_numer IS NULL AND status = 'wstrzymany'`)
      .run(M.grupaPrzywozki(n.id));
    wyczyscPauzeGrupy(M.grupaPrzywozki(n.id));
    require('./gt-bridge').zapomnijMozliwosci();
    audyt.zapisz({ uzytkownik: kto, akcja: 'przywozka_ponow', magazyn: 'MAG', lokalizacja: 'MAG → K4', przed: { przywozka: n.id, ruchy: doWyslania.length } });
    const pozycje = db.prepare('SELECT * FROM przywozki_sklep_pozycje WHERE przywozka_id = ?').all(n.id);
    return { id: n.id, ...(await wykonajMM(n.id, doWyslania.map((r) => {
      const p = pozycje.find((x) => x.ruch_id === r.id) || {};
      return { ruchId: r.id, tw: r.artykul_gt_id, symbol: r.artykul_symbol, ilosc: r.ilosc, reczne: !!p.reczne };
    }), kto)) };
  } finally {
    wTokuPrzywozki.delete(n.id);
  }
}

// "Anuluj": niewyslana przywozka znika z kolejki (np. towar pojechal recznym MM w Subiekcie). Najpierw pytamy GT,
// czy MM z naszym kluczem jednak nie powstal - wtedy NIE anulujemy (dokument jest, trzeba go tylko podpiac Ponow).
// GT niedostepne = nie anulujemy na slepo. Stanow WMS nie ma czego cofac (ruch MAG -> K4 bez lokalizacji).
async function anuluj(id, kto) {
  const n = naglowek(id);
  if (wTokuPrzywozki.has(n.id)) throw blad(409, 'Ta przywózka właśnie się wysyła');
  const ruchy = ruchyPrzywozki(n.id);
  if (ruchy.some((r) => r.dok_gt_numer)) throw blad(409, 'Część tej przywózki jest już w Subiekcie — nie da się jej anulować. Dokończ ją przyciskiem „Ponów próbę”.');
  const gt = await gtDokumenty.znajdzMMpoKluczu(M.grupaPrzywozki(n.id));
  if (gt?.blad) throw blad(503, 'Subiekt nie odpowiada — nie da się sprawdzić, czy MM nie powstał. Spróbuj za chwilę.');
  if (gt) throw blad(409, `MM jednak powstał w Subiekcie (${String(gt.dok_NrPelny).trim()}) — kliknij „Ponów próbę”, żeby go podpiąć.`);
  db.exec('BEGIN');
  try {
    for (const r of ruchy) db.prepare("DELETE FROM ruchy WHERE id = ? AND dok_gt_numer IS NULL AND status IN ('pending', 'wstrzymany')").run(r.id);
    db.prepare("UPDATE przywozki_sklep SET status = 'anulowana', anulowal = ?, anulowano = CURRENT_TIMESTAMP WHERE id = ?").run(kto ?? null, n.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  audyt.zapisz({ uzytkownik: kto, akcja: 'przywozka_anulowana', magazyn: 'MAG', lokalizacja: 'MAG → K4',
    przed: { przywozka: n.id, ruchy: ruchy.map((r) => r.id) } });
  return { id: n.id, anulowana: true };
}

// Ostatnie wysylki z pozycjami i stanem dokumentu. stan: wyslana | niewyslana (ruch bez MM) | anulowana.
function historia({ limit = 20 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const naglowki = db.prepare('SELECT * FROM przywozki_sklep ORDER BY id DESC LIMIT ?').all(lim);
  if (!naglowki.length) return [];
  const ids = naglowki.map((n) => n.id);
  const poz = db.prepare(`SELECT p.*, r.status AS ruch_status, r.dok_gt_numer, r.blad_opis FROM przywozki_sklep_pozycje p
    LEFT JOIN ruchy r ON r.id = p.ruch_id WHERE p.przywozka_id IN (${ids.map(() => '?').join(',')}) ORDER BY p.id`).all(...ids);
  return naglowki.map((n) => {
    const moje = poz.filter((p) => p.przywozka_id === n.id);
    const dok = [...new Set(moje.map((p) => p.dok_gt_numer).filter(Boolean))];
    const bez = moje.filter((p) => p.ruch_id && !p.dok_gt_numer);
    const stan = n.status === 'anulowana' ? 'anulowana' : bez.length ? 'niewyslana' : 'wyslana';
    return { ...n, stan, pozycje: moje, dokumenty: dok, blad: bez.find((p) => p.blad_opis)?.blad_opis || null,
      w_toku: wTokuPrzywozki.has(n.id), szt: moje.reduce((s, p) => s + p.ilosc, 0) };
  });
}

module.exports = { lista, skan, wyslij, ponow, anuluj, historia };
