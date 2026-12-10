'use strict';

// Job kontroli stanów ofert na rynkach (2026-12-01): czy któraś aktywna oferta sprzedaje, choć w GT nic nie ma,
// albo stoi na ilości z dnia wystawienia (nikt jej nie synchronizuje). Logika i uzasadnienie:
// pricing/kontrola-stanu-model.js. Chodzi w workerze WMS-Pricing poza kolejką (PRICING_KONTROLA_MIN, domyślnie 30;
// PRICING_KONTROLA_STANU=0 wyłącza), wynik w stan.kontrola_stanu → Ceny → „Kontrola stanów”.
//
// TYLKO ODCZYT: oferty z pricing.db (listy synchronizuje przebieg — Kaufland i eMAG co przebieg, Amazon i Empik raz
// na dobę; wiek danych jest w wierszu), Erli na żywo (POST /products/_search, ~55 zapytań), stany z GT (SELECT).
// Sam przebieg niczego nie zeruje na rynkach — zamyka pricing/zerowanie.js (przycisk na ekranie i automat w workerze
// po przebiegu, PRICING_KONTROLA_ZERUJ).
//
//   node pricing/kontrola-stanu.js          jeden przebieg, wynik na ekran (bez zapisu do stan)

const { db, stan } = require('./db');
const model = require('./kontrola-stanu-model');

const NA_ZAPYTANIE = 900;   // parametry SQL Server (limit 2100) z zapasem

function naCzesci(t, n) { const w = []; for (let i = 0; i < t.length; i += n) w.push(t.slice(i, i + n)); return w; }

// tw_id → { dostepne (Razem − rezerwacje; zestaw: więcej z własnego stanu i ze składników), symbol, zestaw }
async function stanyGt(query, twIds) {
  const { MAGAZYNY_RAZEM } = require('../config/magazyny');
  const { doZlozeniaMapa } = require('../services/gt-zestawy');
  const gt = new Map();
  const ids = [...new Set(twIds.map(Number).filter((x) => x > 0))];
  for (const czesc of naCzesci(ids, NA_ZAPYTANIE)) {
    const p = {};
    const lista = czesc.map((id, i) => { p[`t${i}`] = id; return `@t${i}`; }).join(',');
    const magi = MAGAZYNY_RAZEM.map((kod, i) => { p[`m${i}`] = kod; return `@m${i}`; }).join(',');
    const { recordset } = await query(`SELECT t.tw_Id AS id, t.tw_Symbol AS symbol, t.tw_Rodzaj AS rodzaj,
        ISNULL((SELECT SUM(s.st_Stan - s.st_StanRez) FROM tw_Stan s JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
          WHERE s.st_TowId = t.tw_Id AND m.mag_Symbol IN (${magi})), 0) AS dostepne
      FROM tw__Towar t WHERE t.tw_Id IN (${lista})`, p);
    for (const r of recordset) gt.set(r.id, { dostepne: Number(r.dostepne) || 0, symbol: r.symbol, zestaw: r.rodzaj === 8 });
  }
  const zestawy = [...gt].filter(([, v]) => v.zestaw).map(([id]) => id);
  if (zestawy.length) {
    const zl = await doZlozeniaMapa(zestawy);
    for (const [id, n] of zl) if (n != null) gt.get(id).dostepne = Math.max(gt.get(id).dostepne, n);
  }
  return gt;
}

async function symboleDoTwId(query, symbole) {
  const m = new Map();
  const lista = [...new Set(symbole.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean))];
  for (const czesc of naCzesci(lista, NA_ZAPYTANIE)) {
    const p = {};
    const w = czesc.map((s, i) => { p[`s${i}`] = s; return `@s${i}`; }).join(',');
    const { recordset } = await query(`SELECT tw_Id, tw_Symbol FROM tw__Towar WHERE tw_Usuniety = 0 AND tw_Symbol IN (${w})`, p);
    for (const r of recordset) m.set(String(r.tw_Symbol).trim().toUpperCase(), r.tw_Id);
  }
  return m;
}

async function przebieg({ log = () => {} } = {}) {
  const { query } = require('../services/gt-sql');
  const start = Date.now();
  const oferty = db.prepare(`SELECT id, platforma, rynek, sku, asin, dopasowanie, tw_id, nazwa, ilosc, aktywna, kanal, widziana FROM oferty
    WHERE aktywna = 1 AND ilosc > 0 AND tw_id IS NOT NULL AND platforma <> 'allegro_zagr'`).all();
  const wystawienia = db.prepare('SELECT platforma, rynek, sku, ilosc, czas, status, kto FROM wystawienia').all();

  // Erli nie ma w `oferty` (repricer pilnuje tam tylko ceny, z listy na żywo) — bierzemy ją tak samo, na żywo.
  let erliBlad = null, erliProduktow = 0;
  if (process.env.ERLI_API_KEY) {
    try {
      const erli = require('./erli');
      const produkty = (await erli.wszystkieProdukty(['externalId', 'sku', 'status', 'archived', 'stock']))
        .filter((p) => p.status === 'active' && !p.archived && Number(p.stock) > 0);
      erliProduktow = produkty.length;
      const sym = await symboleDoTwId(query, produkty.map((p) => p.sku));
      const teraz = new Date().toISOString();
      for (const p of produkty) oferty.push(model.ofertaErli(p, sym, teraz));
    } catch (e) { erliBlad = e.message; log(`[pricing] kontrola stanów: Erli — ${e.message}`); }
  }

  // Media Expert też tylko na żywo (WMS nie synchronizuje jego listy; stan prowadzi BaseLinker, który zejścia do 0
  // potrafi nie dowieźć — nadsprzedaż XSH36656 06.12). ~1500 ofert OF21 to ~30 s z czekaniem na limit ME.
  let meBlad = null, meOfert = 0;
  if (process.env.MEDIAEXPERT_API_KEY) {
    try {
      const me = require('./mediaexpert-stan');
      const lista = (await me.oferty()).filter((o) => o.active && o.quantity > 0);
      meOfert = lista.length;
      const sym = await symboleDoTwId(query, lista.map((o) => o.shop_sku));
      const teraz = new Date().toISOString();
      for (const o of lista) oferty.push(model.ofertaMediaExpert(o, sym, teraz));
    } catch (e) { meBlad = e.message; log(`[pricing] kontrola stanów: Media Expert — ${e.message}`); }
  }

  // Von Halsky (InPost Pay) też na żywo — stan prowadzi BaseLinker; FPHNC10 trzymał 6 szt. przy zerze w GT (2026-12-10).
  let vhBlad = null, vhOfert = 0;
  if (require('./vonhalsky-stan').skonfigurowany()) {
    try {
      const vh = require('./vonhalsky-stan');
      const lista = (await vh.oferty()).filter((o) => o.status === 'PUBLISHED' && o.quantity > 0);
      vhOfert = lista.length;
      const sym = await symboleDoTwId(query, lista.map((o) => o.sku));
      const teraz = new Date().toISOString();
      for (const o of lista) oferty.push(model.ofertaVonHalsky(o, sym, teraz));
    } catch (e) { vhBlad = e.message; log(`[pricing] kontrola stanów: Von Halsky — ${e.message}`); }
  }

  const gt = await stanyGt(query, oferty.map((o) => o.tw_id).filter((x) => x != null));
  const w = model.sprawdz({ oferty, gt, wystawienia });
  return { czas: new Date().toISOString(), ms: Date.now() - start, ofert: oferty.length, erli_produktow: erliProduktow, erli_blad: erliBlad,
    me_ofert: meOfert, me_blad: meBlad, vh_ofert: vhOfert, vh_blad: vhBlad, ...w };
}

module.exports = { przebieg, stanyGt };

if (require.main === module) {
  require('../config/env');
  przebieg({ log: console.error }).then((w) => {
    console.log(`ofert ${w.ofert} (Erli ${w.erli_produktow}, Media Expert ${w.me_ofert}, Von Halsky ${w.vh_ofert}), sprawdzone ${w.sprawdzone}, zero ${w.liczniki.zero}, zamrożone ponad GT ${w.liczniki.zamrozona}`
      + `, ${w.ms} ms${w.erli_blad ? `, Erli: ${w.erli_blad}` : ''}${w.me_blad ? `, Media Expert: ${w.me_blad}` : ''}${w.vh_blad ? `, Von Halsky: ${w.vh_blad}` : ''}`);
    for (const x of w.lista.slice(0, 60)) {
      console.log(`  ${x.rodzaj.padEnd(9)} ${`${x.platforma} ${x.rynek}`.padEnd(14)} ${String(x.sku).padEnd(22)} rynek ${x.ilosc} / GT ${x.dostepne}`
        + `${x.zamrozona ? ` · bez zmian od ${x.wystawiona.czas}` : ''}${x.zestaw ? ' · zestaw' : ''}`);
    }
    process.exit(0);
  }).catch((e) => { console.error(e); process.exit(1); });
}
