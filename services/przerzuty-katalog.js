'use strict';

// Katalog dla sklepu (przerzuty K4/K4G -> MAG): kazdy towar z dostepnym stanem na K4 albo K4G,
// z tym, czego sklep potrzebuje do decyzji: stan MAG, ostatnia dostawa, sprzedaz w sklepie
// i w internecie, grupa, ceny Detaliczna i Specjalna z marza, ile juz jest w otwartych zamowieniach.
// Marza = marza handlowa od netto, koszt = srednia dostaw na stanie (services/cennik.js - ta sama liczba
// co Cennik i ekran "Cena sklepu"); sam koszt nie wychodzi do przegladarki, tylko marza.
//
// Stany ZAWSZE z GT (Subiekt = master stanow) - kopia WMS nie mowi nic o MAG, a na K4 potrafi
// byc nieaktualna. Zapytania do GT sa asynchroniczne (nie blokuja Zebr), zlozenie ~12 tys.
// wierszy to kilka ms; wynik trzymamy 3 min, bo sklep klika po zakladkach i filtrach.
// Sprzedaz liczy watek analiz (services/przerzuty-sprzedaz.js) - tu tylko odczyt gotowego.

const db = require('../db/database');
const { query } = require('./gt-sql');
const { MAGAZYN_GT_ID } = require('../config/magazyny');
const sprzedaz = require('./przerzuty-sprzedaz');
const { OTWARTE } = require('./przerzuty-model');
const zdjecia = require('./zdjecia');
const { wycenaHurtem } = require('./cennik');
const cenaModel = require('./cena-sklepu-model');
const awarie = require('./awarie');

const WAZNOSC_MS = 3 * 60 * 1000;
const DOSTAWY_DNI = 120;                 // ile wstecz szukamy ostatniej dostawy (zakladka bierze 7-90 dni)
const PZ_TYP = 10, FZ_TYP = 1;           // jak gt-dokumenty: dostawa = PZ wystawione do faktury zakupu
const RODZAJ_TOWAR = 1;                  // zestawy (8) leza jako skladniki - nie da sie ich "zebrac" z polki

let pamiec = null;   // { czas, pozycje, stan_na }

async function towaryZGt() {
  const k4 = MAGAZYN_GT_ID.K4, k4g = MAGAZYN_GT_ID.K4G, mag = MAGAZYN_GT_ID.MAG;
  // Stan w CTE (sumy per magazyn), zeby dolaczenie ceny i grupy nie mnozylo wierszy.
  const r = await query(`
    WITH st AS (
      SELECT s.st_TowId,
             SUM(CASE WHEN s.st_MagId = @k4 THEN s.st_Stan - s.st_StanRez ELSE 0 END) AS k4,
             SUM(CASE WHEN s.st_MagId = @k4g THEN s.st_Stan - s.st_StanRez ELSE 0 END) AS k4g,
             SUM(CASE WHEN s.st_MagId = @mag THEN s.st_Stan ELSE 0 END) AS mag
      FROM tw_Stan s
      WHERE s.st_MagId IN (@k4, @k4g, @mag)
      GROUP BY s.st_TowId
      HAVING SUM(CASE WHEN s.st_MagId IN (@k4, @k4g) THEN s.st_Stan - s.st_StanRez ELSE 0 END) > 0)
    SELECT t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk AS ean, g.grt_Nazwa AS grupa,
           c.tc_CenaBrutto1 AS cena, c.tc_CenaBrutto3 AS spec, v.vat_Stawka AS vat, st.k4, st.k4g, st.mag
    FROM st
    JOIN tw__Towar t ON t.tw_Id = st.st_TowId
    LEFT JOIN tw_Cena c ON c.tc_IdTowar = t.tw_Id
    LEFT JOIN sl_StawkaVAT v ON v.vat_Id = t.tw_IdVatSp
    LEFT JOIN sl_GrupaTw g ON g.grt_Id = t.tw_IdGrupa
    WHERE t.tw_Rodzaj = @rodzaj AND t.tw_Zablokowany = 0`, { k4, k4g, mag, rodzaj: RODZAJ_TOWAR });
  return r.recordset ?? r;
}

// Ostatnia dostawa (PZ do faktury zakupu) na K4 albo K4G: data i ilosc z tego dnia.
async function dostawyZGt() {
  const od = new Date(Date.now() - DOSTAWY_DNI * 86400000);
  const r = await query(`
    SELECT o.ob_TowId AS tw_id, dok.dok_DataWyst AS data, SUM(o.ob_Ilosc) AS ilosc
    FROM dok__Dokument dok
    JOIN dok_Pozycja o ON o.ob_DokMagId = dok.dok_Id
    JOIN dok__Dokument zr ON zr.dok_Id = dok.dok_DoDokId AND zr.dok_Typ = @fz
    WHERE dok.dok_Typ = @pz AND o.ob_MagId IN (@k4, @k4g) AND dok.dok_DataWyst >= @od
    GROUP BY o.ob_TowId, dok.dok_DataWyst`,
  { fz: FZ_TYP, pz: PZ_TYP, k4: MAGAZYN_GT_ID.K4, k4g: MAGAZYN_GT_ID.K4G, od });
  const mapa = new Map();
  for (const w of r.recordset ?? r) {
    const data = w.data instanceof Date ? w.data.toISOString().slice(0, 10) : String(w.data).slice(0, 10);
    const by = mapa.get(w.tw_id);
    if (!by || data > by.data) mapa.set(w.tw_id, { data, ilosc: Number(w.ilosc) || 0 });
  }
  return mapa;
}

// Ile kazdego towaru siedzi w otwartych zamowieniach sklepu (nowe / w zbiorce) - zeby sklep
// nie zamawial drugi raz tego samego, zanim pierwsze zamowienie dojedzie.
function wZamowieniach() {
  const r = db.prepare(`
    SELECT p.artykul_gt_id AS tw, SUM(p.ilosc) AS szt, GROUP_CONCAT(DISTINCT z.id) AS zam
    FROM przerzuty_pozycje p JOIN przerzuty z ON z.id = p.przerzut_id
    WHERE z.status IN (${OTWARTE.map(() => '?').join(',')})
    GROUP BY p.artykul_gt_id`).all(...OTWARTE);
  return new Map(r.map((w) => [String(w.tw), { szt: Number(w.szt), zam: String(w.zam || '').split(',').map(Number) }]));
}

// Koszt zakupu (Map tw_Id -> koszt netto > 0). Pad wyceny nie gasi katalogu - marza po prostu "—".
async function koszty(ids) {
  try {
    const w = await wycenaHurtem(ids);
    const m = new Map();
    for (const [id, x] of w) if (x?.koszt > 0) m.set(id, Number(x.koszt));
    return m;
  } catch (e) {
    awarie.blad('przerzuty', `koszt zakupu do katalogu: ${e.message}`);
    return new Map();
  }
}

// Ceny i marze jednego towaru (wspolne dla katalogu i latania pamieci po zmianie ceny).
function ceny({ cena, spec, vat, koszt }) {
  const v = vat == null ? 23 : Number(vat);
  return {
    cena, spec, vat: v,
    marza: cena > 0 ? cenaModel.wycena(cena, koszt, v).marza : null,
    marza_spec: spec > 0 ? cenaModel.wycena(spec, koszt, v).marza : null,
  };
}

async function zbuduj() {
  const [towary, dostawy] = await Promise.all([towaryZGt(), dostawyZGt()]);
  const koszt = await koszty(towary.map((w) => w.tw_Id));
  const sp = sprzedaz.gotowe();
  const pozycje = [];
  const widziane = new Set();
  for (const w of towary) {
    if (widziane.has(w.tw_Id)) continue;
    widziane.add(w.tw_Id);
    const s = sp.mapa[w.tw_Id] || [0, 0, 0, null];
    const d = dostawy.get(w.tw_Id);
    pozycje.push({
      tw_id: w.tw_Id,
      symbol: String(w.tw_Symbol || '').trim(),
      nazwa: String(w.tw_Nazwa || '').trim(),
      ean: String(w.ean || '').trim() || null,
      grupa: String(w.grupa || '').trim(),
      ...ceny({ cena: w.cena == null ? null : Number(w.cena), spec: w.spec == null ? null : Number(w.spec), vat: w.vat, koszt: koszt.get(w.tw_Id) }),
      koszt: koszt.get(w.tw_Id) ?? null,
      k4: Math.max(Number(w.k4) || 0, 0),
      k4g: Math.max(Number(w.k4g) || 0, 0),
      mag: Number(w.mag) || 0,
      dost_data: d ? d.data : null,
      dost_ilosc: d ? d.ilosc : null,
      sklep30: s[0], sklep90: s[1], net30: s[2], pierwsze: s[3],
    });
  }
  return { czas: Date.now(), pozycje, sprzedaz_na: sp.czas, sprzedaz_dzien: sp.dzis };
}

let wToku = null;
let ostatnieRozgrzanie = 0;
async function katalog({ odswiez = false } = {}) {
  if (!odswiez && pamiec && Date.now() - pamiec.czas < WAZNOSC_MS) return { ...pamiec, wZam: wZamowieniach() };
  if (!wToku) {
    wToku = zbuduj().then((k) => {
      // miniatury w tle: najpierw to, co sklep oglada najczesciej (dostawy, sprzedaz), potem reszta
      // raz na godzine - cache zdjec zyje 3 dni, wiec czesciej nie ma czego dociagac
      if (Date.now() - ostatnieRozgrzanie > 60 * 60 * 1000) {
        ostatnieRozgrzanie = Date.now();
        const kolejnosc = [...k.pozycje].sort((a, b) => (b.dost_data ? 1 : 0) - (a.dost_data ? 1 : 0)
          || (b.sklep30 + b.net30) - (a.sklep30 + a.net30));
        zdjecia.rozgrzej(kolejnosc.map((p) => p.symbol));
      }
      pamiec = k;
      return k;
    }).finally(() => { wToku = null; });
  }
  const k = await wToku;
  return { ...k, wZam: wZamowieniach() };
}

// Po zapisie ceny Detalicznej: podmien ja w pamieci, zeby sklep zobaczyl zmiane od razu (katalog zyje 3 min).
function ustawCeneWPamieci(twId, cena) {
  const p = pamiec?.pozycje.find((x) => x.tw_id === Number(twId));
  if (p) Object.assign(p, ceny({ cena, spec: p.spec, vat: p.vat, koszt: p.koszt }));
  return p || null;
}

module.exports = { katalog, ustawCeneWPamieci, ceny };
