'use strict';
if (require.main === module) require('../config/env');

// Synchronizacja obsługi klienta Allegro → db/obsluga.db. TYLKO ODCZYT z Allegro: nie wysyła wiadomości i NIE
// oznacza wątków jako przeczytane (PUT …/read zabrałby „nowe” z panelu Allegro, w którym ludzie dalej pracują).
// Projekt i wyniki sondy API: docs/obsluga-klienta-allegro.md.
//
// Przebieg na konto (EKAJTEK, NATROPIE — tokeny repricera, pricing/allegro.js):
//   1. wątki (beta.v1, kursor page.id) od najnowszych do ostatniej synchronizacji (pierwszy raz: OBSLUGA_DNI_START),
//   2. wiadomości wątków, w których zmieniła się data ostatniej wiadomości — Allegro oddaje 20 najnowszych
//      (allegro-api#14141), więc zbieramy je przy każdej zmianie i liczymy, kto ma ruch,
//   3. dyskusje i reklamacje (/sale/issues, beta.v1) z rozmową w sprawie (/sale/issues/{id}/chat),
//   4. kontekst: zamówienia rozmówców (po loginie) + przesyłki + ostatni status przewoźnika.
// Chodzi w workerze WMS-Pricing co OBSLUGA_MIN (2) poza kolejką repricera; ręcznie: node obsluga/sync-allegro.js.

const allegro = require('../pricing/allegro');
const { db, stan, zapisz } = require('./db');
const m = require('./model');

const DNI_START = Number(process.env.OBSLUGA_DNI_START) || 60;
const MAX_STRON_WATKOW = 200;            // 4000 wątków — bezpiecznik, nie limit pracy
const STRONY_SPRAW = 5;                  // co przebieg 100 najnowszych spraw (pierwszy raz do DNI_START)
const KONTEKST_CO_MS = 30 * 60_000;      // zamówienia loginu odświeżamy najwyżej co 30 min
const KONTEKST_NA_PRZEBIEG = 60;         // loginów na przebieg (pierwszy przebieg dogoni resztę w kolejnych)
const ZAMOWIEN_NA_LOGIN = 5;
const AKTYWNE_DNI = 14;                 // kontekst tylko dla rozmów z ruchem w tym oknie (albo czekających)

const BETA = { accept: allegro.BETA };

// --- 1–2. wątki i wiadomości ------------------------------------------------------------------------------------

async function watki(konto, od, log) {
  const login = allegro.KONTA[konto].login;
  const zmienione = [];
  let q = { limit: 20 };
  let widziane = 0;
  for (let i = 0; i < MAX_STRON_WATKOW; i++) {
    const j = await allegro.api(konto, '/messaging/threads', { query: q, ...BETA });
    const lista = j?.threads || [];
    let koniec = !lista.length;
    for (const w of lista) {
      const wiersz = m.watekZApi(w, konto, login);
      if (!wiersz) continue;
      if (Date.parse(wiersz.ostatnia) < od) { koniec = true; break; }
      widziane++;
      const zapisany = db.prepare('SELECT ostatnia, zamowienie_id FROM watki WHERE id = ?').get(wiersz.id);
      wiersz.zamowienie_id = wiersz.zamowienie_id || zapisany?.zamowienie_id || null;
      if (m.trzebaPobracWiadomosci(zapisany, wiersz)) zmienione.push(wiersz);
      zapisz('watki', wiersz);
    }
    if (koniec || !j?.nextPage?.id) break;
    q = { limit: 20, 'page.id': j.nextPage.id };
  }
  let wiadomosci = 0, bledy = 0;
  for (const w of zmienione) {
    try {
      const j = await allegro.api(konto, `/messaging/threads/${encodeURIComponent(w.id)}/messages`, { query: { limit: 20 }, ...BETA });
      for (const x of j?.messages || []) {
        const wiersz = m.wiadomoscZApi(x, konto, w.id);
        if (wiersz) { zapisz('wiadomosci', wiersz); wiadomosci++; }
      }
      przeliczWatek(w.id);
    } catch (e) {
      bledy++;
      log(`[obsluga] ${konto} wątek ${w.id}: ${e.message}`);
    }
  }
  return { watki: widziane, zmienione: zmienione.length, wiadomosci, bledy };
}

// Kto ma ruch + zamówienie z wiadomości, gdy wątek go nie podał.
function przeliczWatek(id) {
  const w = db.prepare('SELECT status, zamowienie_id FROM watki WHERE id = ?').get(id);
  const wiad = db.prepare('SELECT czas, autor_rola, zamowienie_id FROM wiadomosci WHERE watek_id = ?').all(id);
  const s = m.stanRozmowy(wiad, { status: w?.status });
  const zam = w?.zamowienie_id || [...wiad].reverse().find((x) => x.zamowienie_id)?.zamowienie_id || null;
  db.prepare(`UPDATE watki SET czeka = ?, ostatni_autor = ?, ostatnia_od_klienta = ?, zamowienie_id = ?,
    wiadomosci_pobrano = ? WHERE id = ?`).run(s.czeka, s.ostatni_autor, s.ostatnia_od_klienta, zam, new Date().toISOString(), id);
}

// --- 3. dyskusje i reklamacje -----------------------------------------------------------------------------------

async function sprawy(konto, { pierwszy, od, log = console.error }) {
  let n = 0;
  const doRozmowy = [];
  let q = { limit: 20 };
  const maxStron = pierwszy ? 100 : STRONY_SPRAW;
  for (let i = 0; i < maxStron; i++) {
    const j = await allegro.api(konto, '/sale/issues', { query: q, ...BETA });
    const lista = j?.issues || [];
    let koniec = !lista.length;
    for (const s of lista) {
      const wiersz = m.sprawaZApi(s, konto);
      if (!wiersz) continue;
      const zapisana = db.prepare('SELECT wiadomosci, ostatnia, rozmowa_pobrano FROM sprawy WHERE id = ?').get(wiersz.id);
      zapisz('sprawy', wiersz);
      n++;
      if (m.trzebaPobracRozmoweSprawy(zapisana, wiersz)) doRozmowy.push(wiersz.id);
      if (pierwszy && Date.parse(wiersz.otwarto) < od) koniec = true;
    }
    if (koniec) break;
    // Sonda 2026-11-29: /sale/issues nie oddaje nextPage — stronicuje offsetem (inaczej niż /messaging/threads).
    if (j?.nextPage?.id) q = { limit: 20, 'page.id': j.nextPage.id };
    else q = { limit: 20, offset: (i + 1) * 20 };
  }
  let rozmowy = 0;
  for (const id of doRozmowy) {
    try {
      const j = await allegro.api(konto, `/sale/issues/${encodeURIComponent(id)}/chat`, BETA);
      for (const x of j?.chat || []) {
        const w = m.wiadomoscSprawyZApi(x, konto, id);
        if (w) zapisz('sprawy_wiadomosci', w);
      }
      przeliczSprawe(id);
      rozmowy++;
    } catch (e) { log(`[obsluga] ${konto} rozmowa sprawy ${id}: ${e.message}`); }
  }
  // Sprawy, które jeszcze nie miały liczenia „czeka” (np. pierwsze wdrożenie bez rozmów) — tanio, bez API.
  for (const r of db.prepare('SELECT id FROM sprawy WHERE konto = ? AND rozmowa_pobrano IS NULL').all(konto)) przeliczSprawe(r.id, { bezZnacznika: true });
  return { sprawy: n, rozmowy };
}

function przeliczSprawe(id, { bezZnacznika = false } = {}) {
  const s = db.prepare('SELECT status, czat_aktywny FROM sprawy WHERE id = ?').get(id);
  const wiad = db.prepare('SELECT czas, autor_rola FROM sprawy_wiadomosci WHERE sprawa_id = ?').all(id);
  const st = m.stanSprawy(s, wiad);
  db.prepare(`UPDATE sprawy SET czeka = ?, ostatni_autor = ?${bezZnacznika ? '' : ', rozmowa_pobrano = ?'} WHERE id = ?`)
    .run(...(bezZnacznika ? [st.czeka, st.ostatni_autor, id] : [st.czeka, st.ostatni_autor, new Date().toISOString(), id]));
}

// --- 4. kontekst: zamówienia, przesyłki, śledzenie --------------------------------------------------------------

function loginyDoKontekstu(konto, teraz = Date.now()) {
  // Czekające na nas najpierw, potem świeżo zmienione; tylko kupujący (USER nic u nas nie kupił).
  // Tylko rozmowy, przy których kontekst się przyda: czeka na nas albo ruch w ostatnich AKTYWNE_DNI. Bez tego
  // co 30 min odświeżalibyśmy zamówienia wszystkich rozmówców z 60 dni (~390 loginów × zamówienia × przesyłki).
  const odAktywne = new Date(teraz - AKTYWNE_DNI * 86400e3).toISOString();
  const kandydaci = db.prepare(`
    SELECT rozmowca_login AS login FROM watki
     WHERE konto = ? AND rozmowca_login IS NOT NULL AND rozmowca_rola = 'BUYER' AND (czeka = 1 OR ostatnia >= ?)
     GROUP BY rozmowca_login
     ORDER BY MAX(czeka) DESC, MAX(ostatnia) DESC`).all(konto, odAktywne).map((r) => r.login);
  const zSpraw = db.prepare(`SELECT DISTINCT kupujacy_login AS login FROM sprawy
     WHERE konto = ? AND kupujacy_login IS NOT NULL AND status NOT LIKE '%CLOSED%' AND status NOT LIKE '%REJECTED%'`)
    .all(konto).map((r) => r.login);
  const wynik = [];
  for (const login of [...new Set([...zSpraw, ...kandydaci])]) {
    const t = Date.parse(stan.get(`kontekst_${konto}_${login}`) || '');
    if (Number.isFinite(t) && teraz - t < KONTEKST_CO_MS) continue;
    wynik.push(login);
    if (wynik.length >= KONTEKST_NA_PRZEBIEG) break;
  }
  return wynik;
}

async function kontekst(konto, log) {
  let zamowien = 0, przesylek = 0, bledy = 0;
  const doSledzenia = new Map();               // carrierId → [{zamowienie_id, numer}]
  for (const login of loginyDoKontekstu(konto)) {
    try {
      const j = await allegro.api(konto, '/order/checkout-forms', { query: { 'buyer.login': login, limit: ZAMOWIEN_NA_LOGIN } });
      for (const o of j?.checkoutForms || []) {
        const wiersz = m.zamowienieZApi(o, konto);
        if (!wiersz) continue;
        const bylo = db.prepare('SELECT zmieniono FROM zamowienia WHERE id = ?').get(wiersz.id);
        const maPrzesylki = !!db.prepare('SELECT 1 FROM przesylki WHERE zamowienie_id = ? LIMIT 1').get(wiersz.id);
        zapisz('zamowienia', wiersz);
        zamowien++;
        // Numer przesyłki dochodzi przy zmianie zamówienia (updatedAt) — bez zmiany nie pytamy o shipments ponownie.
        if (bylo && maPrzesylki && bylo.zmieniono === wiersz.zmieniono) continue;
        const s = await allegro.api(konto, `/order/checkout-forms/${encodeURIComponent(o.id)}/shipments`);
        for (const p of s?.shipments || []) {
          if (!p?.waybill) continue;
          przesylek++;
          db.prepare(`INSERT INTO przesylki (zamowienie_id, numer, przewoznik) VALUES (?, ?, ?)
            ON CONFLICT (zamowienie_id, numer) DO UPDATE SET przewoznik = excluded.przewoznik`).run(String(o.id), String(p.waybill), p.carrierId || null);
        }
      }
      stan.set(`kontekst_${konto}_${login}`, new Date().toISOString());
    } catch (e) {
      bledy++;
      log(`[obsluga] ${konto} kontekst: ${e.message}`);
    }
  }
  // Zamówienia otwartych spraw po numerze — reklamacja dotyczy konkretnego zamówienia, które bywa starsze niż
  // ZAMOWIEN_NA_LOGIN ostatnich zakupów klienta.
  const brakujace = db.prepare(`SELECT DISTINCT s.zamowienie_id AS id FROM sprawy s
     LEFT JOIN zamowienia z ON z.id = s.zamowienie_id
     WHERE s.konto = ? AND s.zamowienie_id IS NOT NULL AND z.id IS NULL AND s.czeka = 1`).all(konto).slice(0, 30);
  for (const { id } of brakujace) {
    // Allegro nie oddaje części starych zamówień (404 „Checkout form not found”) — pytamy o nie raz na dobę, nie co przebieg.
    const brak = stan.get(`brak_zamowienia_${id}`);
    if (brak && Date.now() - Date.parse(brak) < 86400e3) continue;
    try {
      const o = await allegro.api(konto, `/order/checkout-forms/${encodeURIComponent(id)}`);
      const wiersz = m.zamowienieZApi(o, konto);
      if (!wiersz) continue;
      zapisz('zamowienia', wiersz);
      zamowien++;
      const s = await allegro.api(konto, `/order/checkout-forms/${encodeURIComponent(id)}/shipments`);
      for (const p of s?.shipments || []) {
        if (!p?.waybill) continue;
        przesylek++;
        db.prepare(`INSERT INTO przesylki (zamowienie_id, numer, przewoznik) VALUES (?, ?, ?)
          ON CONFLICT (zamowienie_id, numer) DO UPDATE SET przewoznik = excluded.przewoznik`).run(String(id), String(p.waybill), p.carrierId || null);
      }
    } catch (e) {
      if (/HTTP 404/.test(String(e.message))) { stan.set(`brak_zamowienia_${id}`, new Date().toISOString()); continue; }
      bledy++; log(`[obsluga] ${konto} zamówienie sprawy: ${e.message}`);
    }
  }
  // Śledzenie: przesyłki zamówień tego konta, które nie są doręczone i dawno nie sprawdzane — po 20 na przewoźnika.
  const teraz = Date.now();
  for (const p of db.prepare(`SELECT p.* FROM przesylki p JOIN zamowienia z ON z.id = p.zamowienie_id WHERE z.konto = ?`).all(konto)) {
    if (!p.przewoznik || !m.trzebaSledzic(p, teraz)) continue;
    if (!doSledzenia.has(p.przewoznik)) doSledzenia.set(p.przewoznik, []);
    doSledzenia.get(p.przewoznik).push(p);
  }
  let sledzone = 0;
  for (const [przewoznik, lista] of doSledzenia) {
    for (let i = 0; i < lista.length; i += 20) {
      const paczka = lista.slice(i, i + 20);
      try {
        const j = await allegro.api(konto, `/order/carriers/${encodeURIComponent(przewoznik)}/tracking`, { query: { waybill: paczka.map((p) => p.numer) } });
        const poNumerze = new Map((j?.waybills || []).map((w) => [String(w.waybill), w]));
        for (const p of paczka) {
          const st = m.ostatniStatus(poNumerze.get(String(p.numer)));
          db.prepare(`UPDATE przesylki SET status = COALESCE(?, status), status_czas = COALESCE(?, status_czas),
            status_opis = COALESCE(?, status_opis), sprawdzono = ? WHERE zamowienie_id = ? AND numer = ?`)
            .run(st?.status ?? null, st?.czas ?? null, st?.opis ?? null, new Date().toISOString(), p.zamowienie_id, p.numer);
          sledzone++;
        }
      } catch (e) {
        bledy++;
        log(`[obsluga] ${konto} śledzenie ${przewoznik}: ${e.message}`);
      }
    }
  }
  return { zamowien, przesylek, sledzone, bledy };
}

// --- przebieg ---------------------------------------------------------------------------------------------------

async function synchronizujKonto(konto, { log = console.error } = {}) {
  const znacznik = stan.get(`sync_${konto}`);
  const od = m.oknoOd(znacznik, { dniStart: DNI_START });
  const start = new Date().toISOString();
  const w = await watki(konto, od, log);           // błąd listy wątków = brak znacznika, następny przebieg od tego samego miejsca
  let s = null, k = null;
  try { s = await sprawy(konto, { pierwszy: !znacznik, od, log }); } catch (e) { log(`[obsluga] ${konto} sprawy: ${e.message}`); }
  try { k = await kontekst(konto, log); } catch (e) { log(`[obsluga] ${konto} kontekst: ${e.message}`); }
  stan.set(`sync_${konto}`, start);
  return { konto, ...w, sprawy: s, ...(k || {}) };
}

async function synchronizuj({ konta = null, log = console.error } = {}) {
  const lista = (konta || allegro.kontaAutoryzowane()).filter((k) => allegro.KONTA[k]);
  const wynik = [];
  for (const konto of lista) {
    try { wynik.push(await synchronizujKonto(konto, { log })); }
    catch (e) { log(`[obsluga] ${konto}: ${e.message}`); wynik.push({ konto, blad: e.message }); }
  }
  stan.set('sync_ostatni', JSON.stringify({ czas: new Date().toISOString(), wynik }));
  return wynik;
}

module.exports = { synchronizuj, synchronizujKonto, loginyDoKontekstu };

if (require.main === module) {
  const konta = process.argv.slice(2).filter((x) => !x.startsWith('--')).map((x) => x.toUpperCase());
  synchronizuj({ konta: konta.length ? konta : null })
    .then((w) => { console.log(JSON.stringify(w, null, 1)); })
    .catch((e) => { console.error(e); process.exitCode = 1; });
}
