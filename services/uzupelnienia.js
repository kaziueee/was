'use strict';

// Lista "Uzupelnienia K4" - towary, ktore maja stan na K4 Gora (mag 8), a na
// K4 (mag 4) skonczyla sie dostepnosc (stan - rezerwacja <= 0). Replika
// zestawienia Subiekta, plus rozbicie rezerwacji na kanaly wysylki (zob.
// services/kanaly.js), liczone z otwartych zamowien klienta (ZK, dok_Typ=16,
// dok_Status=7) na K4.
//
// Kanal "Sklep" (2026-12-04): otwarte zamowienia sklepu stacjonarnego (przerzuty K4 -> MAG,
// services/przerzuty.js). Niczego nie rezerwuja w GT, wiec st_StanRez ich nie widzi - dokladamy je
// tu jako popyt obok rezerwacji. Przerzut zbiera sie WYLACZNIE z K4, wiec to, czego na K4 brakuje,
// a lezy na K4G, magazynier zwozi stad zwyklym MM K4G -> K4 (decyzja usera: zjazd z palet nie jest
// czescia przerzutu, tylko zadaniem w Uzupelnieniach).
//
// Skladniki zestawow (2026-12-04): z otwartych ZK, ktorych automat kompletacji nie zmontowal, bo
// skladnikow brakowalo na K4 (Zestawienia -> "Zestawy do zmontowania"). ZK rezerwuje ZESTAW, nie
// skladnik, wiec rezerwacja skladnika ich nie widzi. Ile sciagnac z K4G, mowi plan montazu
// (gt-zestawy: K4 -> K4G -> MAG -> LS). Magazyniera nie interesuje, do jakiego zestawu (decyzja
// usera) - skladnik wyglada jak zwykly towar, a jego sztuki dostaja kurierow ZK, ktore czekaja na
// zestaw (rozdzielNaKanaly). Po zjezdzie Zebra odpala montaz (POST /api/uzupelnienia/montaz).
//
// Uwaga - magazyny: K4 = mag 4 (mag 5/ZW swiadomie pomijamy, decyzja uzytkownika);
// K4 Gora = mag 8. Wszystko z bazy, ktora WMS juz czyta (services/gt-sql.js).

const { query, naCzesci } = require('./gt-sql');
const db = require('../db/database');
const { kanalZK } = require('./kanaly');
const { bezAdnotacjiStref } = require('./gt-fields');
const { zapotrzebowanieSklepu } = require('./przerzuty');
const gtZestawy = require('./gt-zestawy');
const awarie = require('./awarie');
const { rozdzielNaKanaly } = require('./zestawy-model');

const MAG_K4 = 4;
const MAG_GORA = 8;
const STATUS_ZK_OTWARTE = 7; // 8 = zrealizowane/zamkniete; 7 = otwarte (tworzy rezerwacje)
const KANAL_SKLEP = 'Sklep';

// Skladniki zestawow do sciagniecia z K4G: Map<tw_Id, { szt, zestawy: [symbol], wg: [[id zestawu, szt]] }>.
// Pad planu nie gasi listy uzupelnien (rezerwacje i sklep sa wazniejsze) - tylko log.
async function skladnikiZestawow() {
  try {
    const lista = await gtZestawy.pobierzSkladnikiDoPrzywiezienia('K4G');
    return new Map(lista.map((r) => [String(r.id), { szt: r.szt, zestawy: r.zestawy, wg: r.wg_zestawu }]));
  } catch (e) {
    awarie.blad('uzupelnienia', `plan montazu zestawow: ${e.message}`);
    return new Map();
  }
}

// Ile sciagnac z K4G, zeby K4 pokrylo rezerwacje, zamowienia sklepu i montaz zestawow.
// Plan montazu bierze najpierw dostepne K4 (stan - rez), wiec gdy kaze wozic z K4G (zest > 0),
// dostepne K4 juz poszlo na zestawy i sklep potrzebuje calego swojego. Bez zestawow - jak dotad.
function doSciagniecia({ stan_k4: stan, rez_k4: rez, sklep, zest }) {
  if (zest > 0) return Math.max(0, rez - stan) + sklep + zest;
  return Math.max(0, rez + sklep - stan);
}

// Rozbicie rezerwacji na kanaly dla listy towarow. Zwraca Map<tw_Id, {kanal: ilosc}>
// (tylko niezerowe). Pozycje otwartych ZK na K4 grupowane po kanale wyliczonym
// w Node (kanalZK) - dlatego nie da sie tego zrobic czystym SQL.
async function rozbicieKanalow(towIds) {
  const wynik = new Map();
  await Promise.all(naCzesci(towIds, 1000).map(async (paczka) => {
    const parametry = { k4: MAG_K4, typ: 16, status: STATUS_ZK_OTWARTE };
    const placeholders = paczka.map((id, i) => {
      parametry[`t${i}`] = id;
      return `@t${i}`;
    }).join(', ');

    const { recordset } = await query(`
      SELECT o.ob_TowId, o.ob_Ilosc,
        z.dok_NrPelnyOryg AS oryg, z.dok_Uwagi AS uwagi,
        p.pwd_Tekst01 AS zrodlo, p.pwd_Tekst03 AS dostawa
      FROM dok_Pozycja o
      JOIN dok__Dokument z ON z.dok_Id = o.ob_DokHanId
      LEFT JOIN vwPolaWlasne_Dokument p ON p.dok_Id = z.dok_Id
      WHERE z.dok_Typ = @typ AND z.dok_Status = @status
        AND o.ob_MagId = @k4 AND o.ob_TowId IN (${placeholders})
    `, parametry);

    for (const r of recordset) {
      const kanal = kanalZK(r);
      if (!wynik.has(r.ob_TowId)) wynik.set(r.ob_TowId, {});
      const m = wynik.get(r.ob_TowId);
      m[kanal] = (m[kanal] || 0) + r.ob_Ilosc;
    }
  }));
  return wynik;
}

// Pelna lista uzupelnien z rozbiciem na kanaly. Rzuca, gdy baza GT niedostepna.
async function pobierzUzupelnienia() {
  // Lista: towar ma stan na gorze (mag 8) <> 0 ORAZ brak dostepnosci na K4 (stan - rezerwacja
  // - zamowienia sklepu <= 0). Towary z zamowien sklepu wchodza do zapytania zawsze, a o tym,
  // czy K4 ich nie pokrywa, rozstrzyga Node (lista jest krotka - zwykle kilkadziesiat SKU).
  const sklep = zapotrzebowanieSklepu();
  const zestawy = await skladnikiZestawow();
  const parSklep = {};
  const idsSklep = [...new Set([...sklep.keys(), ...zestawy.keys()])].map(Number).filter(Number.isInteger)
    .map((id, i) => { parSklep[`s${i}`] = id; return `@s${i}`; });
  const { recordset: wszystkie } = await query(`
    SELECT t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_Pole1, t.tw_Pole8,
      COALESCE(k4.stan, 0) AS stan_k4,
      COALESCE(k4.rez, 0)  AS rez_k4,
      gora.stan AS stan_gora
    FROM tw__Towar t
    JOIN (
      SELECT st_TowId, SUM(st_Stan) AS stan
      FROM tw_Stan WHERE st_MagId = @gora
      GROUP BY st_TowId HAVING SUM(st_Stan) <> 0
    ) gora ON gora.st_TowId = t.tw_Id
    LEFT JOIN (
      SELECT st_TowId, SUM(st_Stan) AS stan, SUM(st_StanRez) AS rez
      FROM tw_Stan WHERE st_MagId = @k4
      GROUP BY st_TowId
    ) k4 ON k4.st_TowId = t.tw_Id
    WHERE COALESCE(k4.stan, 0) - COALESCE(k4.rez, 0) <= 0
      ${idsSklep.length ? `OR t.tw_Id IN (${idsSklep.join(', ')})` : ''}
    ORDER BY COALESCE(k4.rez, 0) DESC, t.tw_Symbol
  `, { gora: MAG_GORA, k4: MAG_K4, ...parSklep });

  const lista = wszystkie
    .map((r) => {
      const z = zestawy.get(String(r.tw_Id));
      return { ...r, sklep: sklep.get(String(r.tw_Id)) || 0, zest: z?.szt || 0, zest_zestawy: z?.zestawy || [], zest_wg: z?.wg || [] };
    })
    .filter((r) => r.stan_k4 - r.rez_k4 - r.sklep <= 0 || r.zest > 0)
    // pilnosc = caly popyt na K4 (rezerwacje + sklep + zestawy); przy samych rezerwacjach kolejnosc jak dotad
    .sort((a, b) => (b.rez_k4 + b.sklep + b.zest) - (a.rez_k4 + a.sklep + a.zest));

  if (lista.length === 0) return [];

  const ids = lista.map((r) => String(r.tw_Id));
  const [kanaly, wms] = await Promise.all([
    // kanaly towarow z listy + kanaly ZK zestawow, na ktore ida skladniki
    rozbicieKanalow([...new Set([...lista.map((r) => r.tw_Id), ...lista.flatMap((r) => r.zest_wg.map(([id]) => id))])]),
    Promise.resolve(pobierzLokalizacjeWms(ids)),
  ]);

  return lista.map((r) => {
    const rozbicie = { ...(kanaly.get(r.tw_Id) || {}) };
    if (r.sklep > 0) rozbicie[KANAL_SKLEP] = r.sklep;
    for (const [zestawId, szt] of r.zest_wg) {
      for (const [k, v] of Object.entries(rozdzielNaKanaly(szt, kanaly.get(zestawId)))) rozbicie[k] = (rozbicie[k] || 0) + v;
    }
    const lok = wms.get(String(r.tw_Id)) || { k4: null, k4g: [] };
    return {
      artykul_gt_id: String(r.tw_Id),
      symbol: r.tw_Symbol,
      nazwa: r.tw_Nazwa,
      // BEZ dopisku stref: Zebra podaje to dalej jako `lok_cel_kod` MM (public/zebra/
      // uzupelnienia.js), wiec musi byc samym kodem - "M2-J14-P2 +Z3" nie rozwiaze sie
      // na zadna lokalizacje.
      lokalizacja_k4: bezAdnotacjiStref(r.tw_Pole1) || null,   // tekst z GT (Miejsce na magazynie)
      lokalizacja_gora: r.tw_Pole8 || null,  // tekst z GT (Lokalizacja Gorna)
      stan_k4: r.stan_k4,
      stan_gora: r.stan_gora,
      rezerwacje: r.rez_k4,
      dostepnosc: r.stan_k4 - r.rez_k4,
      sklep: r.sklep,                                            // zamowione przez sklep (przerzuty), bez rezerwacji w GT
      zestawy: r.zest,                                           // skladnik do niezmontowanych zestawow (plan montazu, z K4G)
      zestawy_symbole: r.zest_zestawy,
      potrzebne: doSciagniecia(r),
      kanaly: rozbicie,                                          // { kanal: ilosc } niezerowe
      rozbicie_suma: Object.values(rozbicie).reduce((s, v) => s + v, 0),
      wms_k4: lok.k4,        // cel MM: { lokalizacja_id, kod, ilosc } albo null
      wms_k4g: lok.k4g,      // zrodla MM: [{ lokalizacja_id, kod, ilosc }] malejaco wg stanu
    };
  });
}

// Lokalizacje WMS (SQLite) dla listy artykulow: cel K4 (1 SKU = 1 lok) i zrodla
// K4G (1 SKU = N lok, ze stanem > 0). Daje id lokalizacji potrzebne do MM
// (/api/ruchy/mm: lok_zrodlo_id + lok_cel_id). Zwraca Map<artykul_gt_id, {k4, k4g}>.
function pobierzLokalizacjeWms(ids) {
  const wynik = new Map(ids.map((id) => [id, { k4: null, k4g: [] }]));
  if (ids.length === 0) return wynik;

  const placeholders = ids.map(() => '?').join(', ');
  // K4 = cel MM: bierzemy NIEZALEZNIE od stanu (cel jest pusty - po to uzupelniamy).
  // K4G = zrodlo MM: tylko ze stanem > 0 (jest co zdjac).
  const wiersze = db.prepare(`
    SELECT s.artykul_gt_id, s.lokalizacja_id, l.kod, l.magazyn, s.ilosc, s.zapas_kod
    FROM stany_lokalizacji s
    JOIN lokalizacje l ON l.id = s.lokalizacja_id
    WHERE s.artykul_gt_id IN (${placeholders})
      AND (l.magazyn = 'K4' OR (l.magazyn = 'K4G' AND s.ilosc > 0))
  `).all(...ids);

  for (const w of wiersze) {
    const wpis = wynik.get(w.artykul_gt_id);
    if (!wpis) continue;
    const lok = { lokalizacja_id: w.lokalizacja_id, kod: w.kod, ilosc: w.ilosc };
    if (w.magazyn === 'K4') {
      // dodatkowe miejsce K4 ("zapas", w tw_Pole1 jako "kod/zapas") - Zebra pokazuje je pod adresem,
      // jak ekran Ruch; bez tego zniknelo z Uzupelnien, odkad adres idzie z WMS, nie z pola GT
      if (w.zapas_kod) lok.zapas_kod = w.zapas_kod;
      // K4 = 1 SKU = 1 lokalizacja; gdyby bylo wiecej, bierzemy o najwiekszym stanie
      if (!wpis.k4 || lok.ilosc > wpis.k4.ilosc) wpis.k4 = lok;
    } else if (w.magazyn === 'K4G') {
      wpis.k4g.push(lok);
    }
  }
  for (const wpis of wynik.values()) {
    wpis.k4g.sort((a, b) => b.ilosc - a.ilosc);
  }
  return wynik;
}

module.exports = { pobierzUzupelnienia };
