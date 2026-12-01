'use strict';

// Job listy „Cena sklepu” (Ceny → „Cena sklepu”, 2026-12-01): każdy towar ze stanem dostępnym na K4+K4G z ceną
// SPECJALNĄ (poziom 3 = cena sklepu poszukiwaczefrajdy.pl), kosztem zakupu, marżą handlową i podpowiedzią ceny dla
// marży 30%. Logika: services/cena-sklepu-model.js. Chodzi w workerze WMS-Pricing poza kolejką (PRICING_CENA_SKLEPU_MIN,
// domyślnie 30; PRICING_CENA_SKLEPU=0 wyłącza), wynik w stan.cena_sklepu → GET /api/ceny/sklep (zasada 7: WMS-Node
// podaje gotowy tekst, nie liczy).
//
// TYLKO ODCZYT: GT SELECT-em (towary, stany, ceny, VAT), koszt z services/cennik.js (średnia dostaw na stanie — ta sama
// liczba co Cennik i repricer). Zapis ceny robi WYŁĄCZNIE trasa POST /api/ceny/sklep/cena przez most (Sfera).
//
//   node pricing/cena-sklepu.js          jeden przebieg, podsumowanie na ekran (bez zapisu do stan)

const model = require('../services/cena-sklepu-model');

// Ten sam zakres co Ścieżka wystawienia: dostępne (stan − rezerwacja) na K4+K4G > 0 — to, co sprzedaje się przez
// internet; MAG/LS to sklep stacjonarny (decyzja usera 2026-11-18). Z flagą sklepu i bez niej (bez flagi = kolumna).
async function towaryZGt(query) {
  const r = await query(`
    WITH st AS (
      SELECT s.st_TowId, SUM(s.st_Stan) AS stan, SUM(s.st_StanRez) AS rez
      FROM tw_Stan s JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
      WHERE m.mag_Symbol IN ('K4', 'K4G')
      GROUP BY s.st_TowId
      HAVING SUM(s.st_Stan) - SUM(s.st_StanRez) > 0)
    SELECT t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk AS ean, t.tw_Rodzaj, t.tw_SklepInternet AS sklep,
           st.stan, st.rez, c.tc_CenaBrutto3 AS cena3, v.vat_Stawka AS vat, g.grt_Nazwa AS grupa
    FROM st
    JOIN tw__Towar t ON t.tw_Id = st.st_TowId
    LEFT JOIN tw_Cena c ON c.tc_IdTowar = t.tw_Id
    LEFT JOIN sl_StawkaVAT v ON v.vat_Id = t.tw_IdVatSp
    LEFT JOIN sl_GrupaTw g ON g.grt_Id = t.tw_IdGrupa
    WHERE t.tw_Rodzaj IN (1, 8) AND t.tw_Zablokowany = 0`);
  const mapa = new Map();
  for (const w of r.recordset ?? r) {
    if (mapa.has(w.tw_Id)) continue;
    mapa.set(w.tw_Id, {
      tw_id: w.tw_Id, symbol: String(w.tw_Symbol || '').trim(), nazwa: w.tw_Nazwa, ean: String(w.ean || '').trim() || null,
      grupa: w.grupa || '', zestaw: w.tw_Rodzaj === 8, sklep: !!w.sklep,
      stan: Number(w.stan) - Number(w.rez || 0), vat: w.vat == null ? null : Number(w.vat),
      teraz: w.cena3 == null ? 0 : Number(w.cena3),
    });
  }
  return [...mapa.values()];
}

// Świeży odczyt wybranych towarów przed zapisem (bez filtra stanu — cenę wolno ustawić i towarowi bez stanu).
// tw_id są liczbami całkowitymi (sprawdza trasa), więc bezpieczne w IN.
async function towaryPoId(query, twIds) {
  const ids = [...new Set(twIds.map(Number).filter((x) => Number.isInteger(x) && x > 0))];
  if (!ids.length) return new Map();
  const r = await query(`
    SELECT t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk AS ean, t.tw_Rodzaj, t.tw_SklepInternet AS sklep,
           c.tc_CenaBrutto3 AS cena3, v.vat_Stawka AS vat, g.grt_Nazwa AS grupa,
           ISNULL((SELECT SUM(s.st_Stan - s.st_StanRez) FROM tw_Stan s JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
             WHERE s.st_TowId = t.tw_Id AND m.mag_Symbol IN ('K4', 'K4G')), 0) AS stan
    FROM tw__Towar t
    LEFT JOIN tw_Cena c ON c.tc_IdTowar = t.tw_Id
    LEFT JOIN sl_StawkaVAT v ON v.vat_Id = t.tw_IdVatSp
    LEFT JOIN sl_GrupaTw g ON g.grt_Id = t.tw_IdGrupa
    WHERE t.tw_Id IN (${ids.join(',')})`);
  const mapa = new Map();
  for (const w of r.recordset ?? r) {
    mapa.set(w.tw_Id, {
      tw_id: w.tw_Id, symbol: String(w.tw_Symbol || '').trim(), nazwa: w.tw_Nazwa, ean: String(w.ean || '').trim() || null,
      grupa: w.grupa || '', zestaw: w.tw_Rodzaj === 8, sklep: !!w.sklep, stan: Number(w.stan) || 0,
      vat: w.vat == null ? null : Number(w.vat), teraz: w.cena3 == null ? 0 : Number(w.cena3),
    });
  }
  return mapa;
}

// Nasza NAJTAŃSZA aktywna oferta Allegro PL na towar (ekajtek albo NaTropie) z pricing.db — do wyrównania sklepu
// z Allegro (prośba usera 2026-12-01). tw_id → { cena, konto, oferta }. Bez pricing.db (testy) = pusta mapa.
function ofertyAllegro() {
  const m = new Map();
  try {
    const { db } = require('./db');
    for (const o of db.prepare(`SELECT tw_id, rynek, asin, cena FROM oferty
        WHERE platforma = 'allegro' AND aktywna = 1 AND tw_id IS NOT NULL AND cena > 0`).all()) {
      const p = m.get(o.tw_id);
      if (!p || o.cena < p.cena) m.set(o.tw_id, { cena: o.cena, konto: o.rynek, oferta: o.asin || null });
    }
  } catch { /* brak tabeli oferty — lista bez Allegro */ }
  return m;
}

// Wiersz listy z kosztem (z wyceny), konkurencją (mapa tw_id → { cena, zrodlo, czas }; dziś pusta — Google
// Merchant i Ceneo dojdą osobnym jobem) i naszą najtańszą ofertą Allegro z propozycją wyrównania.
function wiersz(t, wycena, konk, allegro = null) {
  const koszt = wycena?.koszt > 0 ? +wycena.koszt : null;
  const vat = t.vat ?? 23;
  const w = model.wycena(t.teraz, koszt, vat);
  return {
    ...t, vat,
    koszt, koszt_zrodlo: wycena?.kosztZrodlo || null,
    netto: w.netto, zysk: w.zysk, marza: w.marza,
    status: model.status({ teraz: t.teraz, koszt, vat }),
    podpowiedz: model.cenaDlaMarzy(koszt, model.PODLOGA_MARZY, vat),
    konkurencja: konk?.cena ?? null, konkurencja_zrodlo: konk?.zrodlo ?? null, konkurencja_czas: konk?.czas ?? null,
    allegro: allegro?.cena ?? null, allegro_konto: allegro?.konto ?? null,
    allegro_link: allegro?.oferta ? `https://allegro.pl/oferta/${encodeURIComponent(allegro.oferta)}` : null,
    propozycja_allegro: model.propozycjaAllegro({ teraz: t.teraz, allegro: allegro?.cena, koszt, vat }),
  };
}

async function przebieg({ log = () => {} } = {}) {
  const { query } = require('../services/gt-sql');
  const { wycenaHurtem } = require('../services/cennik');
  const start = Date.now();
  const towary = await towaryZGt(query);
  const wyceny = await wycenaHurtem(towary.map((t) => t.tw_id));
  const konk = new Map();
  const allegro = ofertyAllegro();
  const lista = towary.map((t) => wiersz(t, wyceny.get(t.tw_id), konk.get(t.tw_id), allegro.get(t.tw_id)));
  const liczniki = { wszystkie: lista.length };
  for (const x of lista) liczniki[x.status] = (liczniki[x.status] || 0) + 1;
  liczniki.bez_flagi = lista.filter((x) => !x.sklep).length;
  liczniki.drozej_allegro = lista.filter((x) => x.sklep && x.propozycja_allegro?.cena != null).length;
  const w = { czas: new Date().toISOString(), ms: Date.now() - start, podloga: model.PODLOGA_MARZY, liczniki, lista };
  log(`[pricing] cena sklepu: ${lista.length} towarów, zero ${liczniki.zero || 0}, pod podłogą ${liczniki.pod_podloga || 0}, strata ${liczniki.strata || 0}, ${w.ms} ms`);
  return w;
}

module.exports = { przebieg, wiersz, towaryPoId };

if (require.main === module) {
  przebieg({ log: console.log })
    .then((w) => { console.log(JSON.stringify(w.liczniki)); console.log(w.lista.slice(0, 5)); process.exit(0); })
    .catch((e) => { console.error(e); process.exit(1); });
}
