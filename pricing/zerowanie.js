'use strict';

// Zerowanie ofert przy zerze w GT (2026-12-03): przycisk „Wyzeruj” w Ceny → „Kontrola stanów” (WMS-Node,
// POST /api/ceny/kontrola-stanu/zeruj) i automat w workerze po każdym przebiegu kontroli (auto()). Reguły i
// uzasadnienie: pricing/zerowanie-model.js. Każda próba — także odmowa i „już zero” — w tabeli `zerowania`,
// udany zapis dodatkowo w `zmiany` (Log decyzji).
//
// Rejestr platform: czytaj(x) → { aktywna, ilosc, uchwyt } | null (oferty nie ma) — świeży odczyt z API,
//                   zeruj(x, uchwyt) → { ok, opis } — odmowa platformy to wynik, nie wyjątek.
//   eMAG      light API offer/save { id, stock: [{ warehouse_id: 1, value: 0 }] } — oferta przy 0 szt. sama gaśnie
//   Amazon    Listings PATCH replace fulfillment_availability (DEFAULT, quantity 0) — FBA kontrola i tak pomija
//   Kaufland  PATCH /units/{id_unit} { amount: 0 }
//   Allegro   komenda publikacji END (PUT /sale/offer-publication-commands/{uuid}) — Allegro nie przyjmuje
//             0 szt. na aktywnej ofercie; zakończoną da się wznowić z panelu albo integracji
//   Erli      PATCH /products/{externalId} { stock: 0 }
//   Empik     STO01 — import samych stanów (POST /api/offers/stock/imports, CSV "offer-sku";"quantity"), status STO02.
//             NIE OF24/OF01: te zmieniają całą ofertę (OF24 zeruje pola niewysłane). Test 2026-12-03 HASF3061:
//             import COMPLETE po < 10 s, oferta 0 szt. i nieaktywna, cena bez zmian. Import najwyżej raz na minutę —
//             na 429 api() czeka Retry-After (powtórzony POST jest bezpieczny: ustawia to samo zero).
//   Media Expert  to samo STO01 co Empik (też Mirakl), pricing/mediaexpert-stan.js — od 2026-12-06 (nadsprzedaż XSH36656:
//             BaseLinker nie dowiózł zejścia do 0 na ME, choć na Empiku i eMAG tak).
//   Von Halsky  PATCH /offers/stocks [{ offerId, stock: { quantity: 0 } }] (InPost Pay, pricing/vonhalsky-stan.js) — od
//             2026-12-10 (nadsprzedaż FPHNC10: oferta trzymała 6 szt. od 16.11 przy zerze w GT od 04.12).
//
// Automat: PRICING_KONTROLA_ZERUJ = lista platform („emag,kaufland,amazon,allegro,erli,empik,mediaexpert,vonhalsky”) albo „podglad” (decyzje
// tylko w logu i w tabeli ze statusem `podglad`); brak = wyłączony. Rynek włączamy dopiero po udanym ręcznym
// zerowaniu na nim (zasada: najpierw jedna oferta, potem automat).

const crypto = require('crypto');
const { db, stan } = require('./db');
const model = require('./zerowanie-model');

db.exec(`CREATE TABLE IF NOT EXISTS zerowania (
  id          INTEGER PRIMARY KEY,
  czas        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  kto         TEXT,
  tryb        TEXT NOT NULL,              -- 'reczne' | 'auto'
  platforma   TEXT NOT NULL,
  rynek       TEXT NOT NULL,
  sku         TEXT NOT NULL,
  tw_id       INTEGER,
  oferta_id   INTEGER,
  ilosc_przed INTEGER,                    -- na rynku tuż przed zapisem (świeży odczyt)
  dostepne_gt REAL,                       -- w GT tuż przed zapisem
  status      TEXT NOT NULL,              -- ok | odmowa | blad | juz_zero | gt_ma_stan | podglad
  opis        TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_zerowania_klucz ON zerowania(platforma, rynek, sku, czas)');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PLATFORMY = {
  emag: {
    nazwa: 'eMAG',
    czytaj: async (x) => {
      const emag = require('./emag');
      const lista = await emag.ofertaPoSku(x.sku, x.rynek);
      if (lista.length > 1) throw new Error(`eMAG ${x.rynek}: ${lista.length} ofert z SKU ${x.sku} — oczekiwano jednej`);
      const s = lista[0];
      if (!s) return null;
      return { aktywna: Number(s.status) === 1, ilosc: Number(s.general_stock ?? s.stock?.[0]?.value) || 0, uchwyt: s };
    },
    zeruj: async (x, s) => {
      const emag = require('./emag');
      await emag.api('offer', 'save', { data: [{ id: s.id, stock: [{ warehouse_id: 1, value: 0 }] }] }, 3, x.rynek);
      return { ok: true, opis: 'eMAG: ilość 0 (oferta gaśnie po przeliczeniu, RO bywa do ~50 min)' };
    },
  },
  amazon: {
    nazwa: 'Amazon',
    czytaj: async (x) => {
      const amazon = require('./amazon');
      const mp = amazon.RYNKI_AMAZON[x.rynek]?.id;
      if (!mp) throw new Error(`nieznany rynek Amazon ${x.rynek}`);
      const sciezka = `/listings/2021-08-01/items/${amazon.SELLER_ID}/${encodeURIComponent(x.sku)}`;
      let item;
      try { item = await amazon.api('GET', `${sciezka}?marketplaceIds=${mp}&includedData=summaries,fulfillmentAvailability`); }
      catch (e) { if (/404|NOT_FOUND/.test(e.message)) return null; throw e; }
      const fa = (item.fulfillmentAvailability || []).find((f) => f.fulfillmentChannelCode === 'DEFAULT');
      if (!fa) return { aktywna: false, ilosc: 0, uchwyt: null };   // FBA albo brak oferty sprzedawcy — nie nasz stan
      return { aktywna: true, ilosc: Number(fa.quantity) || 0, uchwyt: { mp, sciezka, productType: item.summaries?.[0]?.productType } };
    },
    zeruj: async (x, u) => {
      const amazon = require('./amazon');
      if (!u.productType) return { ok: false, opis: 'brak productType w odpowiedzi Amazona' };
      const j = await amazon.api('PATCH', `${u.sciezka}?marketplaceIds=${u.mp}&issueLocale=pl_PL`, { productType: u.productType,
        patches: [{ op: 'replace', path: '/attributes/fulfillment_availability', value: [{ fulfillment_channel_code: 'DEFAULT', quantity: 0 }] }] });
      const bledy = (j.issues || []).filter((i) => i.severity === 'ERROR');
      if (j.status !== 'ACCEPTED' || bledy.length) return { ok: false, opis: `Amazon ${j.status}: ${bledy.map((i) => i.message).join('; ') || 'nie przyjął'}` };
      return { ok: true, opis: 'Amazon: ilość 0 (widoczne po kilku minutach)' };
    },
  },
  kaufland: {
    nazwa: 'Kaufland',
    czytaj: async (x) => {
      const kaufland = require('./kaufland');
      const lista = await kaufland.unitPoSku(x.sku, x.rynek);
      if (lista.length > 1) throw new Error(`Kaufland ${x.rynek}: ${lista.length} ofert z SKU ${x.sku} — oczekiwano jednej`);
      const u = lista[0];
      if (!u) return null;
      return { aktywna: true, ilosc: Number(u.amount) || 0, uchwyt: u };
    },
    zeruj: async (x, u) => {
      const kaufland = require('./kaufland');
      await kaufland.api('PATCH', `/units/${encodeURIComponent(u.id_unit)}`, { query: { storefront: kaufland.STOREFRONTY[String(x.rynek).toUpperCase()].sf }, body: { amount: 0 } });
      return { ok: true, opis: 'Kaufland: ilość 0' };
    },
  },
  allegro: {
    nazwa: 'Allegro',
    czytaj: async (x) => {
      const allegro = require('./allegro');
      if (!x.asin) throw new Error('brak numeru oferty Allegro');
      const s = await allegro.ofertaPoId(x.rynek, x.asin);   // tylko aktywne — zakończona = null
      if (!s) return null;
      return { aktywna: s.publication?.status === 'ACTIVE', ilosc: Number(s.stock?.available) || 0, uchwyt: s };
    },
    zeruj: async (x, s) => {
      const allegro = require('./allegro');
      const id = crypto.randomUUID();
      const sciezka = `/sale/offer-publication-commands/${id}`;
      await allegro.zapytanie(x.rynek, sciezka, { metoda: 'PUT', proby: 1,
        body: { publication: { action: 'END' }, offerCriteria: [{ type: 'CONTAINS_OFFERS', offers: [{ id: String(s.id) }] }] } });
      for (let i = 0; i < 6; i++) {
        await sleep(2000);
        const t = (await allegro.zapytanie(x.rynek, `${sciezka}/tasks`)).j?.tasks?.[0];
        if (t?.status === 'SUCCESS') return { ok: true, opis: `Allegro: oferta ${s.id} zakończona` };
        if (t?.status === 'FAIL') return { ok: false, opis: `Allegro odmówiło zakończenia: ${t.message || 'FAIL'}` };
      }
      return { ok: true, opis: `Allegro: zakończenie oferty ${s.id} w toku (komenda ${id})` };
    },
  },
  empik: {
    nazwa: 'Empik',
    czytaj: async (x) => {
      const empik = require('./empik');
      const lista = await empik.ofertaPoSku(x.sku);
      if (lista.length > 1) throw new Error(`Empik: ${lista.length} ofert z SKU ${x.sku} — oczekiwano jednej`);
      const o = lista[0];
      if (!o) return null;
      return { aktywna: o.active === true, ilosc: Number(o.quantity) || 0, uchwyt: o };
    },
    zeruj: async (x, o) => {
      const empik = require('./empik');
      const sku = String(o.shop_sku || x.sku).replace(/"/g, '""');
      const form = new FormData();
      form.append('file', new Blob([`"offer-sku";"quantity"\n"${sku}";"0"\n`], { type: 'text/csv' }), 'stany-wms.csv');
      const { dane } = await empik.api('offers/stock/imports', { metoda: 'POST', body: form });
      const id = dane?.import_id;
      if (!id) return { ok: false, opis: `Empik nie zwrócił numeru importu stanów: ${JSON.stringify(dane).slice(0, 200)}` };
      for (let i = 0; i < 6; i++) {
        await sleep(5000);
        const st = (await empik.api(`offers/stock/imports/${encodeURIComponent(id)}/status`)).dane || {};
        if (st.status === 'COMPLETE') {
          return st.lines_in_error ? { ok: false, opis: `Empik odrzucił linię importu stanów ${id} (raport STO03)` }
            : { ok: true, opis: `Empik: ilość 0 (import stanów ${id})` };
        }
        if (/FAIL|CANCEL/i.test(String(st.status))) return { ok: false, opis: `Empik: import stanów ${id} — ${st.status}` };
      }
      return { ok: true, opis: `Empik: import stanów ${id} przyjęty, jeszcze w toku` };
    },
  },
  mediaexpert: {
    nazwa: 'Media Expert',
    czytaj: async (x) => {
      const lista = await require('./mediaexpert-stan').ofertaPoSku(x.sku);
      if (lista.length > 1) throw new Error(`Media Expert: ${lista.length} ofert z SKU ${x.sku} — oczekiwano jednej`);
      const o = lista[0];
      if (!o) return null;
      return { aktywna: o.active === true, ilosc: Number(o.quantity) || 0, uchwyt: o };
    },
    zeruj: async (x, o) => require('./mediaexpert-stan').zerujStan(o.shop_sku || x.sku),
  },
  vonhalsky: {
    nazwa: 'Von Halsky',
    czytaj: async (x) => {
      if (!x.asin) throw new Error('brak id oferty Von Halsky');
      const o = await require('./vonhalsky-stan').oferta(x.asin);
      if (!o) return null;
      if (o.sku.toUpperCase() !== String(x.sku).trim().toUpperCase()) throw new Error(`Von Halsky: oferta ${x.asin} ma SKU ${o.sku}, oczekiwano ${x.sku}`);
      return { aktywna: o.status === 'PUBLISHED', ilosc: o.quantity, uchwyt: o };
    },
    zeruj: async (x, o) => require('./vonhalsky-stan').zerujStan(o.offer_id, o.unit),
  },
  erli: {
    nazwa: 'Erli',
    czytaj: async (x) => {
      const erli = require('./erli');
      const id = x.asin;
      if (!id) throw new Error('brak externalId produktu Erli');
      const p = await erli.produkt(id);
      if (!p) return null;
      return { aktywna: p.status === 'active' && !p.archived, ilosc: Number(p.stock) || 0, uchwyt: { id } };
    },
    zeruj: async (x, u) => {
      const erli = require('./erli');
      await erli.api('PATCH', `/products/${encodeURIComponent(u.id)}`, { body: { stock: 0 }, proby: 2 });
      return { ok: true, opis: 'Erli: ilość 0' };
    },
  },
};

const obslugiwana = (platforma) => !!PLATFORMY[platforma];

// Platformy automatu z env; 'podglad' = zbiór wszystkich obsługiwanych, ale bez zapisu.
function ustawieniaAuto(env = process.env.PRICING_KONTROLA_ZERUJ) {
  const v = String(env || '').trim().toLowerCase();
  if (!v || v === '0') return { wlaczony: false, podglad: false, platformy: new Set() };
  if (v === 'podglad') return { wlaczony: true, podglad: true, platformy: new Set(Object.keys(PLATFORMY)) };
  return { wlaczony: true, podglad: false, platformy: new Set(v.split(/[\s,;]+/).filter((p) => PLATFORMY[p])) };
}

function historia(dni = model.LIMIT_AUTO_DNI) {
  return db.prepare(`SELECT czas, kto, tryb, platforma, rynek, sku, status, opis FROM zerowania
    WHERE czas >= datetime('now', ?) ORDER BY czas`).all(`-${Number(dni) || 7} days`);
}

function zapisz(x, { tryb, kto, ilosc = null, gt = null, status, opis }) {
  db.prepare(`INSERT INTO zerowania (kto, tryb, platforma, rynek, sku, tw_id, oferta_id, ilosc_przed, dostepne_gt, status, opis)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(kto || null, tryb, x.platforma, x.rynek, x.sku, x.tw_id ?? null,
    x.oferta_id ?? null, ilosc, gt, status, opis || null);
  if (status === 'ok') {
    db.prepare("INSERT INTO zmiany (kto, oferta_id, akcja, opis) VALUES (?, ?, 'oferta_zerowanie', ?)")
      .run(kto || (tryb === 'auto' ? 'system:kontrola-stanu' : null), x.oferta_id ?? null,
        `${x.platforma} ${x.rynek} ${x.sku}: ${ilosc} → 0 szt. (GT dostępne ${gt}; ${tryb === 'auto' ? 'automat' : 'ręcznie'})`);
  }
}

// Jedna pozycja z listy kontroli: świeże GT i rynek, zapis, ślad. → { status, opis }
async function zerujPozycje(x, { tryb = 'reczne', kto = null, podglad = false, gtTeraz } = {}) {
  const p = PLATFORMY[x.platforma];
  if (!p) return { status: 'odmowa', opis: `${x.platforma}: zerowanie z WMS nieobsługiwane — zamknij ofertę w panelu rynku` };
  let gt = null, rynek = null;
  try {
    gt = await gtTeraz(x.tw_id);
    rynek = await p.czytaj(x);
  } catch (e) {
    const w = { status: 'blad', opis: e.message };
    zapisz(x, { tryb, kto, gt, ...w });
    return w;
  }
  const kontrola = model.przedZapisem({ gt, rynek });
  if (!kontrola.zapis) {
    zapisz(x, { tryb, kto, ilosc: rynek?.ilosc ?? null, gt, ...kontrola });
    return kontrola;
  }
  if (podglad) {
    const w = { status: 'podglad', opis: `wyzerowałby ${rynek.ilosc} szt. (GT ${gt})` };
    zapisz(x, { tryb, kto, ilosc: rynek.ilosc, gt, ...w });
    return w;
  }
  let w;
  try {
    const r = await p.zeruj(x, rynek.uchwyt);
    w = r.ok ? { status: 'ok', opis: r.opis } : { status: 'odmowa', opis: r.opis };
  } catch (e) { w = { status: 'blad', opis: e.message }; }
  zapisz(x, { tryb, kto, ilosc: rynek.ilosc, gt, ...w });
  return w;
}

// Dostępne w GT dla jednego towaru teraz (ta sama definicja co kontrola: Razem − rezerwacje, zestaw ze składników).
async function gtTerazDomyslne(twId) {
  const { query } = require('../services/gt-sql');
  const { stanyGt } = require('./kontrola-stanu');
  const g = (await stanyGt(query, [twId])).get(Number(twId));
  return g ? g.dostepne : null;
}

// Ręcznie z ekranu: pozycje wskazane kluczem, dane biorę z ostatniego wyniku kontroli (nie od klienta).
async function zerujReczne(klucze, { kto, wynik, max = 30 } = {}) {
  const lista = (wynik?.lista || []).filter((x) => x.rodzaj === 'zero');
  const poKluczu = new Map(lista.map((x) => [model.kluczZerowania(x), x]));
  const wyniki = [];
  for (const k of [...new Set(klucze)].slice(0, max)) {
    const x = poKluczu.get(k);
    if (!x) { wyniki.push({ klucz: k, status: 'odmowa', opis: 'pozycji nie ma na liście „Zero w GT” ostatniej kontroli — przelicz i spróbuj jeszcze raz' }); continue; }
    wyniki.push({ klucz: k, ...(await zerujPozycje(x, { tryb: 'reczne', kto, gtTeraz: gtTerazDomyslne })) });
  }
  return wyniki;
}

// Automat po przebiegu kontroli (worker). wynik = świeży wynik kontroli (lista z dopasowaniem).
async function auto(wynik, { log = () => {}, env } = {}) {
  const u = ustawieniaAuto(env);
  const poprzednie = (() => { try { return JSON.parse(stan.get('kontrola_zero_od')?.wartosc || '{}'); } catch { return {}; } })();
  const zeroOd = model.zeraOd(wynik.lista, poprzednie);
  stan.set('kontrola_zero_od', JSON.stringify(zeroOd));
  if (!u.wlaczony) return { wlaczony: false };
  const { pewneDopasowanie } = require('./powiazania');
  const h = historia();
  const { zerowac, pominiete } = model.planAuto(wynik.lista, {
    obslugiwane: u.platformy, zeroOd, ostatnie: model.ostatnieZerowania(h), odczyty: model.ostatnieZerowania(h, model.ODCZYTY),
    pewne: (x) => pewneDopasowanie(x.dopasowanie),
  });
  const wyniki = [];
  for (const x of zerowac) {
    const w = await zerujPozycje(x, { tryb: 'auto', kto: 'system:kontrola-stanu', podglad: u.podglad, gtTeraz: gtTerazDomyslne });
    wyniki.push({ ...x, ...w });
    log(`[pricing] zerowanie${u.podglad ? ' (podgląd)' : ''}: ${x.platforma} ${x.rynek} ${x.sku} → ${w.status}${w.opis ? ` (${w.opis})` : ''}`);
  }
  const przywraca = pominiete.filter((x) => x.przywraca).length;
  if (przywraca) log(`[pricing] zerowanie: ${przywraca} ofert wraca po zerowaniu (integracja) — zostają człowiekowi`);
  return { wlaczony: true, podglad: u.podglad, wyniki, pominiete: pominiete.length, przywraca };
}

module.exports = { PLATFORMY, obslugiwana, ustawieniaAuto, historia, zerujPozycje, zerujReczne, auto };
