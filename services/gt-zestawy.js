'use strict';

// Sklad zestawow (rodzaj 8) MAJACYCH STAN NA K4 - do pokazania "ile sztuk skladnika jest
// zamrozone w zestawach" przy karcie produktu (analogia do rezerwacji ZK).
//
// ZW poza zakresem (decyzja usera): liczy sie WYLACZNIE zmontowany zestaw fizycznie lezacy
// na K4, bo tylko on zaburza liczenie polki skladnika. Zestaw na K4 trzyma swoje skladniki
// (tez towary K4), wiec ich sztuki sa fizycznie na K4, ale zaksiegowane pod SKU zestawu:
//   fizycznie_na_polce(skladnik) = st_Stan_K4(skladnik) + wZestawach(skladnik)
//   wZestawach(skladnik)         = SUM po zestawach na K4:  st_Stan_K4(zestaw) * kpl_Liczba
//
// Zbior zestawow-na-K4 jest MALY (rzad kilku-kilkudziesieciu), wiec czytamy go hurtem raz i
// cache'ujemy z krotkim TTL - zamiast round-tripa do GT per produkt.
//
// tw_Komplet: kpl_IdKomplet=zestaw, kpl_IdSkladnik=skladnik, kpl_Liczba(money)=ile na 1 zestaw.
// Wielokrotnosc ("2-pak") siedzi w kpl_Liczba (potwierdzone: brak zdublowanych wierszy) - ale
// mape odwrotna i tak budujemy SUMUJAC per (skladnik, zestaw), na wypadek recznego dubla.
//
// EDGE 1: zestaw w zestawie (skladnik rodzaj 8) istnieje, rzadki. V1 liczy JEDEN poziom - nie
//         rozwijamy zagniezdzonego skladu. Znacznik luki: patrz TODO nizej.
// EDGE 2: zestaw rodzaj 8 na K4 bez wierszy w tw_Komplet (np. NERCHIKUL10C) - sklad
//         nieokreslony, pomijamy w atrybucji, oznaczamy flaga.
//
// Rzuca gdy GT SQL niedostepny - wywolujacy (endpoint) mapuje na 503, jak inne ekrany GT-only.

const { query, naCzesci } = require('./gt-sql');
const kompletacjaKursor = require('./kompletacja-kursor');
const { MAGAZYNY_RAZEM } = require('../config/magazyny');
const { ileDoZlozenia, planMontazu, skladnikiZMagazynu, MAX_POZIOM_MONTAZU, ZRODLA_MONTAZU } = require('./zestawy-model');

const RODZAJ_ZESTAW = 8;
const MAG_K4_SYMBOL = 'K4';
const TTL_MS = 60 * 1000; // krotki - zestawy na K4 zmieniaja sie rzadko, ale nie podajemy stale bez konca

let cache = null; // { czas, dane }

// Czyta z GT model zestawow na K4 i buduje dwie mapy (opis w rozbudujModel wyzej).
async function zbudujModel() {
  // 1. Zestawy rodzaj 8 ze stanem na K4
  const { recordset: zestawyRows } = await query(
    `SELECT t.tw_Id, t.tw_Symbol, t.tw_Nazwa, s.st_Stan, s.st_StanRez
     FROM tw__Towar t
     JOIN tw_Stan s ON s.st_TowId = t.tw_Id
     JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
     WHERE t.tw_Rodzaj = @rodzaj AND m.mag_Symbol = @mag AND s.st_Stan > 0`,
    { rodzaj: RODZAJ_ZESTAW, mag: MAG_K4_SYMBOL }
  );

  const zestawy = new Map();       // zestawId -> model zestawu
  const wgSkladnikaMapa = new Map(); // skladnikId -> Map<zestawId, wpis> (dedup/suma)

  for (const r of zestawyRows) {
    zestawy.set(r.tw_Id, {
      tw_Id: r.tw_Id,
      symbol: String(r.tw_Symbol || '').trim(),
      nazwa: r.tw_Nazwa || '',
      stan_k4: Number(r.st_Stan) || 0,
      rez_k4: Number(r.st_StanRez) || 0,
      skladniki: [],
      sklad_nieokreslony: false,
    });
  }
  if (zestawy.size === 0) return { zestawy, wgSkladnika: new Map() };

  // 2. Sklad tych zestawow + dane skladnika
  const ids = [...zestawy.keys()];
  const parametry = {};
  const inList = ids.map((id, i) => { parametry[`z${i}`] = id; return `@z${i}`; }).join(',');
  const { recordset: skladRows } = await query(
    `SELECT k.kpl_IdKomplet AS zestaw_id, k.kpl_IdSkladnik AS skladnik_id, k.kpl_Liczba AS liczba,
            st.tw_Symbol AS skladnik_symbol, st.tw_Nazwa AS skladnik_nazwa, st.tw_Rodzaj AS skladnik_rodzaj
     FROM tw_Komplet k
     JOIN tw__Towar st ON st.tw_Id = k.kpl_IdSkladnik
     WHERE k.kpl_IdKomplet IN (${inList})`,
    parametry
  );

  for (const r of skladRows) {
    const zestaw = zestawy.get(r.zestaw_id);
    if (!zestaw) continue;
    const liczba = Number(r.liczba) || 0;

    zestaw.skladniki.push({
      id: r.skladnik_id,
      symbol: String(r.skladnik_symbol || '').trim(),
      nazwa: r.skladnik_nazwa || '',
      rodzaj: r.skladnik_rodzaj, // TODO(zestaw-w-zestawie): rodzaj===8 => sklad zagniezdzony, V1 nie rozwija
      liczba,
    });

    // Mapa odwrotna - dedup po zestawie, SUMA liczby (obrona przed recznym dublem wiersza)
    if (!wgSkladnikaMapa.has(r.skladnik_id)) wgSkladnikaMapa.set(r.skladnik_id, new Map());
    const wpisy = wgSkladnikaMapa.get(r.skladnik_id);
    const istn = wpisy.get(r.zestaw_id);
    if (istn) istn.liczba += liczba;
    else wpisy.set(r.zestaw_id, { zestaw_id: r.zestaw_id, symbol: zestaw.symbol, nazwa: zestaw.nazwa, liczba, stan_k4: zestaw.stan_k4 });
  }

  // EDGE 2: zestaw na K4 bez skladu w GT
  for (const zestaw of zestawy.values()) {
    if (zestaw.skladniki.length === 0) zestaw.sklad_nieokreslony = true;
  }

  const wgSkladnika = new Map();
  for (const [skladnikId, wpisy] of wgSkladnikaMapa) wgSkladnika.set(skladnikId, [...wpisy.values()]);
  return { zestawy, wgSkladnika };
}

async function pobierzModel() {
  if (cache && (Date.now() - cache.czas) < TTL_MS) return cache.dane;
  const dane = await zbudujModel();
  cache = { czas: Date.now(), dane };
  return dane;
}

function sumujZamrozenie(wpisy) {
  return (wpisy || []).reduce((s, w) => s + w.liczba * w.stan_k4, 0);
}

// Ile sztuk danego skladnika jest zamrozone w zestawach lezacych na K4.
async function wZestawach(twId) {
  const { wgSkladnika } = await pobierzModel();
  return sumujZamrozenie(wgSkladnika.get(Number(twId)));
}

// Wersja wsadowa: Map<String(id), liczba> dla listy id - jeden model, bez N zapytan do GT.
async function wZestawachMapa(twIds) {
  const { wgSkladnika } = await pobierzModel();
  const wynik = new Map();
  for (const id of twIds) wynik.set(String(id), sumujZamrozenie(wgSkladnika.get(Number(id))));
  return wynik;
}

// Rozbicie do panelu na karcie produktu (lazy). Dwie strony jednego zjawiska:
//   jako_skladnik: w jakich zestawach na K4 ten towar wystepuje i ile sztuk zamraza
//   jako_zestaw:   jesli ten towar SAM jest zestawem na K4 - jego sklad (lub flaga nieokreslony)
async function rozbicieDlaProduktu(twId) {
  const id = Number(twId);
  const { zestawy, wgSkladnika } = await pobierzModel();

  const jakoSkladnik = (wgSkladnika.get(id) || [])
    .map((w) => ({
      zestaw_id: w.zestaw_id, symbol: w.symbol, nazwa: w.nazwa,
      liczba: w.liczba, stan_zestawu: w.stan_k4, zamraza: w.liczba * w.stan_k4,
    }))
    .sort((a, b) => b.zamraza - a.zamraza);

  const z = zestawy.get(id);
  const jakoZestaw = z
    ? {
        stan_k4: z.stan_k4,
        sklad_nieokreslony: z.sklad_nieokreslony,
        skladniki: z.skladniki.map((s) => ({ id: s.id, symbol: s.symbol, nazwa: s.nazwa, liczba: s.liczba, rodzaj: s.rodzaj })),
      }
    : null;

  return {
    jako_skladnik: jakoSkladnik,
    w_zestawach: jakoSkladnik.reduce((s, w) => s + w.zamraza, 0),
    jako_zestaw: jakoZestaw,
  };
}

// Test/diagnostyka - wymusza swiezy odczyt (pomija cache).
function wyczyscCache() { cache = null; }

// tw_Id → ile kompletów da się złożyć ze składników (wzór i pomiar w services/zestawy-model.js).
// Wpis TYLKO dla zestawów (rodzaj 8) — zwykły towar nie ma wpisu; null = skład nieokreślony w GT.
// Inny model niż wyżej (tam: zestawy ZMONTOWANE na K4, tu: każdy zestaw z listy, potencjał ze składników).
async function doZlozeniaMapa(twIds) {
  const ids = [...new Set(twIds.map(Number).filter((x) => x > 0))];
  const sklady = new Map();                       // zestaw → [{ skladnik, liczba }]
  for (const czesc of naCzesci(ids, 1000)) {
    const p = { rodzaj: RODZAJ_ZESTAW };
    const lista = czesc.map((id, i) => { p[`t${i}`] = id; return `@t${i}`; }).join(',');
    const { recordset } = await query(
      `SELECT t.tw_Id AS zestaw, k.kpl_IdSkladnik AS skladnik, k.kpl_Liczba AS liczba
       FROM tw__Towar t LEFT JOIN tw_Komplet k ON k.kpl_IdKomplet = t.tw_Id
       WHERE t.tw_Rodzaj = @rodzaj AND t.tw_Id IN (${lista})`, p);
    for (const r of recordset) {
      if (!sklady.has(r.zestaw)) sklady.set(r.zestaw, []);
      if (r.skladnik != null) sklady.get(r.zestaw).push({ skladnik: r.skladnik, liczba: Number(r.liczba) || 0 });
    }
  }
  const skladniki = [...new Set([...sklady.values()].flat().map((x) => x.skladnik))];
  const dostepne = new Map();
  for (const czesc of naCzesci(skladniki, 1000)) {
    const p = {};
    const lista = czesc.map((id, i) => { p[`s${i}`] = id; return `@s${i}`; }).join(',');
    const magi = MAGAZYNY_RAZEM.map((kod, i) => { p[`m${i}`] = kod; return `@m${i}`; }).join(',');
    const { recordset } = await query(
      `SELECT s.st_TowId AS id, SUM(s.st_Stan - s.st_StanRez) AS dostepne
       FROM tw_Stan s JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
       WHERE s.st_TowId IN (${lista}) AND m.mag_Symbol IN (${magi})
       GROUP BY s.st_TowId`, p);
    for (const r of recordset) dostepne.set(r.id, Number(r.dostepne) || 0);
  }
  return new Map([...sklady].map(([id, sklad]) => [id, ileDoZlozenia(sklad, dostepne)]));
}

// Zestawy do zmontowania (Zestawienia): rezerwacja zestawu z otwartych ZK na K4 > jego stan K4.
// Plan (co da się zmontować teraz / po przywiezieniu / czego brak) liczy czysty planMontazu.
// Tylko ZK na K4: tam montuje „Automatyczna Kompletacja”; zestaw na ZK sklepu MAG to inny obieg.
const ZK_TYP = 16;
const ZK_STATUS_OTWARTE = 7;
const WYSTAWIA_AUTOMAT = 'Automatyczna Kompletacja';

async function pobierzDaneMontazu() {
  const { recordset: zkRows } = await query(
    `SELECT o.ob_TowId AS id, d.dok_Id, d.dok_NrPelny, d.dok_NrPelnyOryg, d.dok_DataWyst, SUM(o.ob_Ilosc) AS ilosc
     FROM dok_Pozycja o
     JOIN dok__Dokument d ON d.dok_Id = o.ob_DokHanId
     JOIN tw__Towar t ON t.tw_Id = o.ob_TowId
     JOIN sl_Magazyn g ON g.mag_Id = o.ob_MagId
     WHERE d.dok_Typ = @typ AND d.dok_Status = @status AND t.tw_Rodzaj = @rodzaj AND g.mag_Symbol = @mag
     GROUP BY o.ob_TowId, d.dok_Id, d.dok_NrPelny, d.dok_NrPelnyOryg, d.dok_DataWyst`,
    { typ: ZK_TYP, status: ZK_STATUS_OTWARTE, rodzaj: RODZAJ_ZESTAW, mag: MAG_K4_SYMBOL }
  );
  // Do którego ZK doszedł automat: ZK o wyższym dok_Id mógł jeszcze nie widzieć. Najpierw jego kursor
  // z zk.cfg (pewny — services/kompletacja-kursor.js); bez pliku (poza SRV) ostatni dokument automatu
  // (dok_Id rośnie z każdym dokumentem; GT nie trzyma godziny) — wtedy tylko podpowiedź na ekranie,
  // automatyczny montaż pominiętych bez kursora nie rusza (services/montaz-auto.js).
  const zPliku = await kompletacjaKursor.czytajKursor();
  let ostatniAutomat;
  if (zPliku) ostatniAutomat = zPliku.kursor;
  else {
    const { recordset: autoRows } = await query(
      `SELECT MAX(dok_Id) AS ostatni FROM dok__Dokument WHERE dok_Wystawil = @automat AND dok_Typ IN (12, 13)`,
      { automat: WYSTAWIA_AUTOMAT });
    ostatniAutomat = Number(autoRows[0] && autoRows[0].ostatni) || 0;
  }
  const automat = { kursor: ostatniAutomat, zrodlo: zPliku ? 'zk.cfg' : 'dokumenty', zapisany: zPliku ? zPliku.zapisany : null };

  const zamowienia = new Map();                    // id zestawu → { id, zamowione, zk }
  for (const r of zkRows) {
    if (!zamowienia.has(r.id)) zamowienia.set(r.id, { id: r.id, zamowione: 0, zk: [] });
    const z = zamowienia.get(r.id);
    const ilosc = Number(r.ilosc) || 0;
    z.zamowione += ilosc;
    z.zk.push({
      dok_id: r.dok_Id, nr: String(r.dok_NrPelny || '').trim(), nr_oryg: String(r.dok_NrPelnyOryg || '').trim(),
      data: r.dok_DataWyst ? new Date(r.dok_DataWyst).toISOString().slice(0, 10) : null, ilosc,
      po_automacie: r.dok_Id > ostatniAutomat,
    });
  }
  if (zamowienia.size === 0) return { zestawy: [], towary: new Map(), sklady: new Map(), automat };

  // Skład zestawów i podzestawów, poziom po poziomie (MAX_POZIOM_MONTAZU; jeden więcej, żeby
  // wiedzieć, czy podzestaw ostatniego poziomu w ogóle ma skład).
  const sklady = new Map();
  let doCzytania = [...zamowienia.keys()];
  for (let poziom = 0; poziom <= MAX_POZIOM_MONTAZU && doCzytania.length; poziom++) {
    const nastepne = [];
    for (const czesc of naCzesci(doCzytania, 1000)) {
      const p = {};
      const lista = czesc.map((id, i) => { p[`z${i}`] = id; return `@z${i}`; }).join(',');
      const { recordset } = await query(
        `SELECT k.kpl_IdKomplet AS zestaw, k.kpl_IdSkladnik AS skladnik, k.kpl_Liczba AS liczba, s.tw_Rodzaj AS rodzaj
         FROM tw_Komplet k JOIN tw__Towar s ON s.tw_Id = k.kpl_IdSkladnik
         WHERE k.kpl_IdKomplet IN (${lista})`, p);
      for (const r of recordset) {
        if (!sklady.has(r.zestaw)) sklady.set(r.zestaw, []);
        sklady.get(r.zestaw).push({ skladnik: r.skladnik, liczba: Number(r.liczba) || 0 });
        if (Number(r.rodzaj) === RODZAJ_ZESTAW && !sklady.has(r.skladnik)) nastepne.push(r.skladnik);
      }
    }
    doCzytania = [...new Set(nastepne)].filter((id) => !sklady.has(id));
  }

  // Kartoteka + stany wszystkich zaangażowanych towarów (zestawy, podzestawy, składniki).
  const ids = [...new Set([...zamowienia.keys(), ...[...sklady.values()].flat().map((x) => x.skladnik)])];
  const towary = new Map();
  for (const czesc of naCzesci(ids, 1000)) {
    const p = {};
    const lista = czesc.map((id, i) => { p[`t${i}`] = id; return `@t${i}`; }).join(',');
    const kolumny = ZRODLA_MONTAZU.map((kod, i) => {
      p[`z${i}`] = kod;
      return `SUM(CASE WHEN m.mag_Symbol = @z${i} THEN s.st_Stan - s.st_StanRez ELSE 0 END) AS [${kod}]`;
    }).join(',\n              ');
    p.k4 = MAG_K4_SYMBOL;
    const { recordset } = await query(
      `SELECT t.tw_Id AS id, t.tw_Symbol AS symbol, t.tw_Nazwa AS nazwa, t.tw_Rodzaj AS rodzaj,
              SUM(CASE WHEN m.mag_Symbol = @k4 THEN s.st_Stan ELSE 0 END) AS stan_k4,
              ${kolumny}
       FROM tw__Towar t
       LEFT JOIN tw_Stan s ON s.st_TowId = t.tw_Id
       LEFT JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
       WHERE t.tw_Id IN (${lista})
       GROUP BY t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_Rodzaj`, p);
    for (const r of recordset) {
      const w = { symbol: String(r.symbol || '').trim(), nazwa: r.nazwa || '', rodzaj: Number(r.rodzaj), stan_k4: Number(r.stan_k4) || 0 };
      for (const kod of ZRODLA_MONTAZU) w[kod] = Number(r[kod]) || 0;
      towary.set(r.id, w);
    }
  }

  return { zestawy: [...zamowienia.values()], towary, sklady, automat };
}

async function pobierzDoZmontowania() {
  return planMontazu(await pobierzDaneMontazu());
}

// Składniki niezmontowanych zestawów, które plan każe dowieźć z `mag` (domyślnie MAG).
async function pobierzSkladnikiDoPrzywiezienia(mag = 'MAG') {
  const dane = await pobierzDaneMontazu();
  return skladnikiZMagazynu(planMontazu(dane), dane.towary, mag);
}

module.exports = { wZestawach, wZestawachMapa, rozbicieDlaProduktu, zbudujModel, wyczyscCache, doZlozeniaMapa, pobierzDoZmontowania, pobierzDaneMontazu, pobierzSkladnikiDoPrzywiezienia };
