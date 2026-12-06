'use strict';

// Odczyt danych o towarach bezposrednio z bazy GT (SQL Server) - wyszukiwanie
// po symbolu/EAN, np. do uzupelnienia kartoteki WMS przy lokalizowaniu/MM, oraz
// paginowana lista do tabeli kontrolnej "Produkty" (desktop).
// Polaczenie tylko do odczytu, patrz services/gt-sql.js.

const { query, naCzesci } = require('./gt-sql');
const db = require('../db/database');
const { MAGAZYNY, MAGAZYNY_RAZEM, MAGAZYNY_ZAPAS_K4, MAGAZYNY_ZK_NADSPRZEDAZ, MAGAZYN_GT_ID } = require('../config/magazyny');
const { escapeLike, podzielNaSlowa, LIMIT_WYSZUKIWANIA } = require('./wyszukiwanie');
const { pobierzPrzegladLokalizacji, RODZAJ_ZESTAW } = require('./gt-fields');
// wprost z adnotacja-stref (a nie przez re-eksport z gt-fields) - czysty modul bez SQLite/GT
const { bezAdnotacjiStref } = require('./adnotacja-stref');
// kodJestTokenemLokalizacji zyje w modelu lokalizacji (czysty, bez SQLite/GT) - tu tylko
// wolamy i re-eksportujemy, zeby "ten kod jest opisany w GT" mialo JEDNA definicje
// wspolna ze skanem lokalizacji i przegladem zajetosci.
const { golyKod, kodJestTokenemLokalizacji, tokenyLokalizacjiZPola } = require('./lokalizacje-model');
const { bazySymboluWariantu } = require('./kolejnosc-obchodu');

// buduje stany_gt w stalej kolejnosci K4, K4G, MAG, LS - kazdy magazyn ma
// ilosc i rezerwacje (0, jesli towar nie ma wiersza w tw_Stan dla magazynu)
function budujStanyGt(wpisyStanow) {
  const stany_gt = {};
  for (const m of MAGAZYNY) {
    const wpis = wpisyStanow.get(m.kod);
    stany_gt[m.kod] = {
      ilosc: wpis ? wpis.st_Stan : 0,
      rezerwacja: wpis ? wpis.st_StanRez : 0,
    };
  }
  return stany_gt;
}

// Sama TOZSAMOSC towaru po dokladnym symbolu lub EAN - bez stanow. Zwraca null, jesli nie
// znaleziono. To jest odpowiedz na pytanie "jakie tw_Id kryje sie pod tym kodem", i tylko GT
// zna na nie aktualna odpowiedz: symbol w Subiekcie wolno zmienic, tw_Id nigdy (zob.
// services/kartoteka.js). Osobno od pobierzProdukt, bo skan dociaga stany i tak zbiorczo
// (dolaczDaneGt) - drugie zapytanie o te same liczby byloby zmarnowane.
async function znajdzTowarPoKodzie(identyfikator) {
  const towary = await query(`
    SELECT TOP 1 tw_Id, tw_Symbol, tw_Nazwa, tw_PodstKodKresk
    FROM tw__Towar
    WHERE tw_Symbol = @id OR tw_PodstKodKresk = @id
  `, { id: identyfikator });

  const towar = towary.recordset[0];
  if (!towar) return null;

  return {
    artykul_gt_id: String(towar.tw_Id),
    symbol: towar.tw_Symbol,
    nazwa: towar.tw_Nazwa,
    ean: towar.tw_PodstKodKresk || null,
  };
}

// Aktualny symbol towaru wg GT (master kartoteki) - null, gdy tw_Id nie istnieje. Dla
// wywolan, ktore znaja tw_Id, a potrzebuja SKU do systemu zewnetrznego (zdjecia z Sellasist):
// kopia symbolu w WMS potrafi byc nieaktualna po przemianowaniu w Subiekcie.
async function pobierzSymbolPoId(twId) {
  const wynik = await query('SELECT tw_Symbol FROM tw__Towar WHERE tw_Id = @id', { id: Number(twId) });
  return wynik.recordset[0]?.tw_Symbol ?? null;
}

// Jak wyzej, ale ze stanami GT - dla wywolan, ktore potrzebuja obu naraz.
async function pobierzProdukt(identyfikator) {
  const towar = await znajdzTowarPoKodzie(identyfikator);
  if (!towar) return null;

  const stanyMap = await pobierzStanyGt([towar.artykul_gt_id]);
  return { ...towar, stany_gt: stanyMap.get(String(towar.artykul_gt_id)) };
}

// Pobiera stany GT (tw_Stan) dla listy tw_Id - jedno zapytanie zbiorcze.
// Zwraca Map<tw_Id jako string, stanyGt> (zob. budujStanyGt) - dla id
// nienumerycznych (np. "GT-100" z lokalnych danych testowych WMS) lub
// nieznalezionych w GT zwraca stanyGt z samymi zerami, wiec kazdy wejsciowy
// id ma zawsze wpis w mapie wynikowej.
// Warunek wejścia na rynki (pricing/wystawianie-model.js ocenPozycje): flaga „sprzedaż w sklepie internetowym”
// i cena poziomu 3 (internetowa, brutto). → Map(String(tw_Id) → { sklep: bool, cena3: number|null }).
async function pobierzWarunkiSklepu(twIds) {
  const wynik = new Map();
  const idy = [...new Set(twIds.map(Number).filter(Number.isInteger))];
  for (const paczka of naCzesci(idy, 900)) {
    const r = await query(`SELECT t.tw_Id, t.tw_SklepInternet AS sklep, c.tc_CenaBrutto3 AS cena3
        FROM tw__Towar t LEFT JOIN tw_Cena c ON c.tc_IdTowar = t.tw_Id WHERE t.tw_Id IN (${paczka.join(',')})`);
    for (const w of r.recordset ?? r) wynik.set(String(w.tw_Id), { sklep: !!w.sklep, cena3: w.cena3 == null ? null : Number(w.cena3) });
  }
  return wynik;
}

async function pobierzStanyGt(artykulGtIds) {
  const wynik = new Map();
  const idyNumeryczne = [];
  for (const id of new Set(artykulGtIds.map(String))) {
    const n = Number(id);
    if (Number.isInteger(n)) idyNumeryczne.push(n);
    else wynik.set(id, budujStanyGt(new Map()));
  }

  if (idyNumeryczne.length === 0) return wynik;

  const stanyPoTowarze = new Map();
  await Promise.all(naCzesci(idyNumeryczne, 1000).map(async (paczka) => {
    const parametry = {};
    const warunkiTowarow = paczka.map((id, i) => {
      parametry[`tow${i}`] = id;
      return `@tow${i}`;
    }).join(', ');
    const warunkiMagazynow = MAGAZYNY.map((m, i) => {
      parametry[`mag${i}`] = m.kod;
      return `@mag${i}`;
    }).join(', ');

    const stany = await query(`
      SELECT s.st_TowId, m.mag_Symbol, s.st_Stan, s.st_StanRez
      FROM tw_Stan s
      JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
      WHERE s.st_TowId IN (${warunkiTowarow}) AND m.mag_Symbol IN (${warunkiMagazynow})
    `, parametry);

    for (const row of stany.recordset) {
      if (!stanyPoTowarze.has(row.st_TowId)) stanyPoTowarze.set(row.st_TowId, new Map());
      stanyPoTowarze.get(row.st_TowId).set(row.mag_Symbol, row);
    }
  }));

  for (const id of idyNumeryczne) {
    wynik.set(String(id), budujStanyGt(stanyPoTowarze.get(id) || new Map()));
  }
  return wynik;
}

// Szuka towarow po pelnych slowach/ich poczatkach z nazwy lub po symbolu -
// wyszukiwanie reczne, gdy magazynier nie ma kodu kreskowego i zna tylko
// czesc nazwy. Kazde slowo z frazy musi pasowac do poczatku nazwy albo
// poczatku jakiegos wyrazu w nazwie (w dowolnej kolejnosci), wiec np.
// "Nerf Echo" znajdzie tez "Nerf N-Strike Elite Echo".
async function szukajProdukty(fraza, limit = LIMIT_WYSZUKIWANIA) {
  const slowa = podzielNaSlowa(fraza);
  if (slowa.length === 0) return [];

  const parametry = { limit };
  const warunkiSlow = slowa.map((slowo, i) => {
    parametry[`prefiks${i}`] = `${slowo}%`;
    parametry[`wSrodku${i}`] = `% ${slowo}%`;
    return `(tw_Nazwa LIKE @prefiks${i} ESCAPE '\\' OR tw_Nazwa LIKE @wSrodku${i} ESCAPE '\\')`;
  }).join(' AND ');

  parametry.symbolFraza = `${escapeLike(fraza.trim())}%`;

  const towary = await query(`
    SELECT TOP (@limit) tw_Id, tw_Symbol, tw_Nazwa, tw_PodstKodKresk
    FROM tw__Towar
    WHERE tw_Symbol LIKE @symbolFraza ESCAPE '\\'
       OR (${warunkiSlow})
    ORDER BY
      CASE WHEN tw_Nazwa LIKE @prefiks0 ESCAPE '\\' THEN 0 ELSE 1 END,
      tw_Nazwa
  `, parametry);

  const lista = towary.recordset;
  if (lista.length === 0) return [];

  const stanyMap = await pobierzStanyGt(lista.map((t) => t.tw_Id));

  const wyniki = lista.map((t) => ({
    artykul_gt_id: String(t.tw_Id),
    symbol: t.tw_Symbol,
    nazwa: t.tw_Nazwa,
    ean: t.tw_PodstKodKresk || null,
    stany_gt: stanyMap.get(String(t.tw_Id)),
  }));

  // produkty z najwiekszym lacznym stanem na gorze, reszta zachowuje
  // kolejnosc trafnosci/alfabetyczna z zapytania (sort jest stabilny)
  wyniki.sort((a, b) => sumaStanow(b.stany_gt) - sumaStanow(a.stany_gt));

  return wyniki;
}

// Szuka towarow po KODZIE LOKALIZACJI w polach wlasnych GT (tw_Pole1 = miejsce K4,
// tw_Pole8 = lokalizacja K4G). Uzywane, gdy skanujemy/wpisujemy kod lokalizacji towaru,
// ktory jest tylko w GT (t_GT) i nie ma wiersza w WMS `lokalizacje`. Dopasowanie
// TOKENOWE (kod = pelny czlon lokalizacji, nie dowolny podciag). Ograniczone do towarow
// ze stanem K4/K4G > 0 - inaczej zlapaloby inne kategorie (tw_Pole1/8 = autor/pomieszczenie).
async function szukajPoLokalizacjiGt(fraza, limit = LIMIT_WYSZUKIWANIA) {
  const kod = String(fraza || '').trim();
  if (kod.length < 2) return [];
  const kodUp = kod.toUpperCase();

  // Prefiltr SQL podciagiem (LIKE), potem doklandny filtr tokenowy w Node (LIKE nie
  // odroznia czlonu od podciagu). Over-fetch, bo czesc trafien podciagu odpadnie.
  //
  // Prefiltr musi zapytac o OBA zapisy ("A1-P1" i "A1P1"), bo SQL nie umie porownac po formie
  // golej, a pola GT trzymaja obie ortografie. Filtr tokenowy w Node i tak je zrownuje - bez
  // drugiego LIKE po prostu nie doszlyby do niego towary opisane bez myslnika.
  const parametry = { cap: 500, lok: `%${escapeLike(kod)}%`, lokGoly: `%${escapeLike(golyKod(kod))}%` };
  const towary = await query(`
    SELECT TOP (@cap) t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk, t.tw_Pole1, t.tw_Pole8
    FROM tw__Towar t
    WHERE (t.tw_Pole1 LIKE @lok ESCAPE '\\' OR t.tw_Pole8 LIKE @lok ESCAPE '\\'
        OR t.tw_Pole1 LIKE @lokGoly ESCAPE '\\' OR t.tw_Pole8 LIKE @lokGoly ESCAPE '\\')
      AND EXISTS (
        SELECT 1 FROM tw_Stan s JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
        WHERE s.st_TowId = t.tw_Id AND m.mag_Symbol IN ('K4', 'K4G') AND s.st_Stan > 0
      )
    ORDER BY t.tw_Symbol
  `, parametry);

  const lista = towary.recordset
    .filter((t) => kodJestTokenemLokalizacji(t.tw_Pole1, kodUp) || kodJestTokenemLokalizacji(t.tw_Pole8, kodUp))
    .slice(0, limit);
  if (lista.length === 0) return [];

  const stanyMap = await pobierzStanyGt(lista.map((t) => t.tw_Id));
  return lista.map((t) => ({
    artykul_gt_id: String(t.tw_Id),
    symbol: t.tw_Symbol,
    nazwa: t.tw_Nazwa,
    ean: t.tw_PodstKodKresk || null,
    stany_gt: stanyMap.get(String(t.tw_Id)),
  }));
}

// Mapa "kod lokalizacji (forma gola) -> towary, ktore GT opisuje na tym miejscu".
// Odwrotnosc szukajPoLokalizacjiGt: tamta odpowiada na "co lezy na TEJ polce", ta robi jeden
// przebieg po calej kartotece - do przegladu zajetosci, ktory pyta o 2000 lokalizacji naraz
// (2000 zapytan punktowych bylo by nie do przyjecia).
//
// Ten sam filtr co w szukajPoLokalizacjiGt - tw_Rodzaj=1 i stan K4/K4G > 0 - i z tego samego
// powodu: w innych kategoriach (ksiazki, meble) tw_Pole1 znaczy autora/pomieszczenie, wiec bez
// filtra "ma stan na naszym magazynie" do mapy wpadaja nazwiska i "OPRAWA: BROSZUROWA".
// Stan > 0 niesie tez sens biznesowy: "GT twierdzi, ze COS tam LEZY". Wpis wskazujacy slot przy
// stanie 0 to pusty dom w GT - miejsce fizycznie wolne, wiec nie ma go blokowac.
async function pobierzLokalizacjeZPolGt() {
  const { recordset } = await query(`
    SELECT t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk, t.tw_Pole1, t.tw_Pole8,
           COALESCE(k4.st_Stan, 0) AS stan_k4, COALESCE(k4g.st_Stan, 0) AS stan_k4g
    FROM tw__Towar t
    LEFT JOIN tw_Stan k4  ON k4.st_TowId  = t.tw_Id AND k4.st_MagId  = @magK4
    LEFT JOIN tw_Stan k4g ON k4g.st_TowId = t.tw_Id AND k4g.st_MagId = @magK4g
    WHERE t.tw_Rodzaj = 1
      AND (LEN(ISNULL(t.tw_Pole1, '')) > 0 OR LEN(ISNULL(t.tw_Pole8, '')) > 0)
      AND (COALESCE(k4.st_Stan, 0) > 0 OR COALESCE(k4g.st_Stan, 0) > 0)
  `, { magK4: MAGAZYN_GT_ID.K4, magK4g: MAGAZYN_GT_ID.K4G });

  // tw_Pole1 opisuje K4, tw_Pole8 - K4G. Wpis liczy sie tylko wtedy, gdy towar ma stan
  // na TYM magazynie: adres K4 przy pustym K4 (a stanie na gorze) nie zajmuje polki na dole.
  const mapa = new Map();
  for (const t of recordset) {
    const pola = [
      { pole: t.tw_Pole1, magazyn: 'K4', stan: Number(t.stan_k4) },
      { pole: t.tw_Pole8, magazyn: 'K4G', stan: Number(t.stan_k4g) },
    ];
    for (const { pole, magazyn, stan } of pola) {
      if (!pole || stan <= 0) continue;
      for (const kod of new Set(tokenyLokalizacjiZPola(pole))) {
        if (!mapa.has(kod)) mapa.set(kod, []);
        mapa.get(kod).push({
          artykul_gt_id: String(t.tw_Id),
          symbol: t.tw_Symbol,
          nazwa: t.tw_Nazwa,
          ean: t.tw_PodstKodKresk || null,
          magazyn,
          stan,
        });
      }
    }
  }
  return mapa;
}

function sumaStanow(stanyGt) {
  return Object.values(stanyGt).reduce((suma, w) => suma + w.ilosc, 0);
}

// Ile sztuk artykulu mozna wyprowadzic z magazynu wg GT: stan minus rezerwacje
// (st_StanRez). Rezerwacje blokuja MM - patrz CLAUDE.md zasada 6. Zwraca
// { stan, rezerwacja, dostepne }. Rzuca, gdy baza GT jest niedostepna.
async function dostepneWGt(artykul_gt_id, magazyn) {
  const stany = await pobierzStanyGt([artykul_gt_id]);
  const w = stany.get(String(artykul_gt_id))?.[magazyn] ?? { ilosc: 0, rezerwacja: 0 };
  return { stan: w.ilosc, rezerwacja: w.rezerwacja, dostepne: w.ilosc - w.rezerwacja };
}

// Czy towar jest ZESTAWEM (tw_Rodzaj = 8) - jedno pytanie do GT, uzywane przez endpointy
// ruchow jako straznik "zestaw nie dostaje miejsca w WMS" (zob. routes/ruchy.js).
//
// Zwraca `null`, gdy GT nie odpowiada - swiadomie, zeby wywolujacy PRZEPUSCIL ruch.
// Bilans bledow jest niesymetryczny: przepuszczony zestaw to jeden wiersz do skasowania
// (zdarzylo sie 5 razy w 5 tygodni), a zablokowany ruch przy padnietym GT zatrzymuje
// odkladanie CALEGO magazynu. Tozsamosc towaru nie jest tez inwariantem stanu - przed
// nadpisaniem stanow chronia osobne, twarde warunki (deficyt, rezerwacje), ktore i tak
// wymagaja GT i same zwracaja 503.
async function czyZestaw(artykulGtId) {
  const id = Number(artykulGtId);
  if (!Number.isInteger(id)) return null;
  try {
    const { recordset } = await query('SELECT tw_Rodzaj FROM tw__Towar WHERE tw_Id = @id', { id });
    if (!recordset.length) return null;      // towaru nie ma w GT - nie nam o tym rozstrzygac
    return Number(recordset[0].tw_Rodzaj) === RODZAJ_ZESTAW;
  } catch (err) {
    return null;
  }
}

// Ile sztuk mozna wyprowadzic z magazynu: stan minus rezerwacja. Ta sama definicja, co
// w dostepneWGt (zasada 6 - rezerwacje blokuja MM), tylko na gotowym wpisie stany_gt.
// Rezerwacja jest wlasnoscia PARY (artykul, magazyn), wiec nie wolno jej sumowac miedzy
// magazynami: 10 szt. na K4 w calosci zarezerwowanych i 10 wolnych na MAG to nie jest
// "10 dostepnych na K4".
function dostepneWMagazynie(wpis) {
  return (wpis?.ilosc ?? 0) - (wpis?.rezerwacja ?? 0);
}

// === Sortowanie/agregacja dla listujProdukty i pobierzProduktyZUniwersum ===

// Wyrazenie SQL sumujace stan (st_Stan) dla danego magazynu w obrebie GROUP BY
// po tw_Id - uzywane w SELECT/HAVING/ORDER BY zapytania agregujacego.
function wyrazenieStanu(kodMagazynu) {
  return `COALESCE(SUM(CASE WHEN m.mag_Symbol = '${kodMagazynu}' THEN s.st_Stan END), 0)`;
}

// Jak wyzej, ale dla rezerwacji (st_StanRez) - uzywane w HAVING filtra
// "tylko z rezerwacja".
function wyrazenieRez(kodMagazynu) {
  return `COALESCE(SUM(CASE WHEN m.mag_Symbol = '${kodMagazynu}' THEN s.st_StanRez END), 0)`;
}

// Dozwolone klucze sortowania (i HAVING dla magazynow) - wspolne dla trybu
// katalogowego (SQL) i trybu "zbior WMS" (Node, zob. wartoscSortowania).
// Klucze per magazyn generujemy z configu, a NIE wypisujemy recznie. Powod jest twardy:
// routes/produkty.js waliduje ?magazyn= przeciw KODY_MAGAZYNOW (te same MAGAZYNY), wiec kod
// wpisany tylko w configu przechodzi walidacje, a potem MAGAZYNY_WYRAZENIA[kod] daje undefined
// i do SQL leci literalne "(undefined > 0)" -> blad skladni, 500. Reczna lista rozjezdza sie
// z kontraktem API w momencie dopisania linii do configu, zanim ktokolwiek dotknie frontu.
const SORT_WYRAZENIA = {
  sku: 't.tw_Symbol',
  nazwa: 't.tw_Nazwa',
  ean: 't.tw_PodstKodKresk',
  razem: `(${MAGAZYNY_RAZEM.map((kod) => wyrazenieStanu(kod)).join(' + ')})`,
  ...Object.fromEntries(MAGAZYNY.map((m) => [m.kod.toLowerCase(), wyrazenieStanu(m.kod)])),
};
const SORT_KLUCZE = Object.keys(SORT_WYRAZENIA);
const MAGAZYNY_WYRAZENIA = Object.fromEntries(MAGAZYNY.map((m) => [m.kod, wyrazenieStanu(m.kod)]));
const REZ_WYRAZENIA = Object.fromEntries(MAGAZYNY.map((m) => [m.kod, wyrazenieRez(m.kod)]));

// Kolumny stan_<kod>/rez_<kod> dla listujProdukty - ten sam powod co wyzej: stanyGtZWiersza
// czyta row[`stan_${kod}`] dla KAZDEGO magazynu z configu, wiec brak kolumny nie wybucha,
// tylko cicho daje {ilosc: undefined} w stany_gt.
const KOLUMNY_STANOW = MAGAZYNY.map((m) => {
  const k = m.kod.toLowerCase();
  return `${wyrazenieStanu(m.kod)} AS stan_${k}, ${wyrazenieRez(m.kod)} AS rez_${k}`;
}).join(',\n      ');

// --- Zestawienia (desktop) - gotowe pytania "co przywiezc / czego brakuje" ---
//
// Kazde to WARUNEK HAVING na tych samych agregatach, co listujProdukty. Skladamy je z
// SORT_WYRAZENIA/REZ_WYRAZENIA zamiast pisac czwarty wariant SQL-a - dzieki temu definicja
// "Razem" (K4+K4G+MAG+LS, bez BRK) jest jedna dla calego systemu.
//
// Prog Leszna w .env, bo to liczba biznesowa, nie stala techniczna. Na dzis daje 0 wierszy:
// LS ma tylko 4 SKU, a kazde ma na K4+K4G 137-1184 szt. To lista OBSERWACYJNA - zapali sie,
// gdy hala zejdzie nisko, i o to chodzi.
const PROG_LESZNO = Number(process.env.WMS_PROG_LESZNO) || 50;

// Rezerwacje sumujemy po tych samych magazynach co "Razem" - bez BRK (towar niepelnowartosciowy)
// i bez K4R (reklamacje; 385 szt. rezerwacji, ale to inny proces, nie sprzedaz z polki).
// Inaczej nadsprzedaz mieszalaby dwa nieporownywalne swiaty.
const REZ_RAZEM = `(${MAGAZYNY_RAZEM.map((kod) => REZ_WYRAZENIA[kod]).join(' + ')})`;

// NADSPRZEDAZ liczy rezerwacje z POZYCJI otwartych ZK, a NIE z tw_Stan.st_StanRez - bo
// st_StanRez to licznik zbiorczy BEZ DATY, a nadsprzedaz ma dotyczyc swiezych zamowien.
// Na zywej bazie (OKITRADE) otwarte ZK to w wiekszosci zombie: 2408 szt. z dokumentow
// starszych niz ROK, przy 377 szt. z ostatnich 30 dni. Bez okna zestawienie pokazywalo 15
// pozycji, z ktorych zadna nie byla realnym, aktualnym problemem.
//
// Rownowaznosc "suma pozycji otwartych ZK = st_StanRez" jest potwierdzona na zywej bazie
// (zob. pobierzZkRezerwujaceK4 w gt-dokumenty.js), wiec bez okna oba rachunki daja to samo.
//
// ZK sklepu MAG (klienci Kajtka) sie nie licza - MAGAZYNY_ZK_NADSPRZEDAZ, flaga zkDoNadsprzedazy w configu.
const ZK_TYP = 16;
const ZK_STATUS_OTWARTE = 7;
const NADSPRZEDAZ_DNI = Number(process.env.WMS_NADSPRZEDAZ_DNI) || 30;

// ob_TowId = t.tw_Id koreluje po zgrupowanej kolumnie, wiec dziala i w SELECT, i w HAVING.
const REZ_ZK_SWIEZE = `ISNULL((
  SELECT SUM(o.ob_Ilosc)
  FROM dok_Pozycja o
  JOIN dok__Dokument d ON d.dok_Id = o.ob_DokHanId
  JOIN sl_Magazyn g ON g.mag_Id = o.ob_MagId
  WHERE d.dok_Typ = ${ZK_TYP} AND d.dok_Status = ${ZK_STATUS_OTWARTE}
    AND o.ob_TowId = t.tw_Id
    AND g.mag_Symbol IN (${MAGAZYNY_ZK_NADSPRZEDAZ.map((k) => `'${k}'`).join(', ')})
    AND d.dok_DataWyst >= DATEADD(day, -${NADSPRZEDAZ_DNI}, GETDATE())
), 0)`;

const WARUNKI_ZESTAWIEN = {
  // Do przywiezienia z MAG: sprzedane wiecej, niz mamy w hali, a zapas lezy na MAG.
  przywozka: `${REZ_WYRAZENIA.K4} > 0`
    + ` AND ${REZ_WYRAZENIA.K4} > ${SORT_WYRAZENIA.k4} + ${SORT_WYRAZENIA.k4g}`
    + ` AND ${SORT_WYRAZENIA.mag} > 0`,
  // Do przywiezienia z Leszna: hala schodzi ponizej progu, a w LS jest zapas.
  leszno: `${SORT_WYRAZENIA.k4} + ${SORT_WYRAZENIA.k4g} < ${PROG_LESZNO} AND ${SORT_WYRAZENIA.ls} > 0`,
  // Nadsprzedaz: jest SWIEZE zamowienie, a wszystkie rezerwacje razem przekraczaja stan Razem
  // (2026-12-06). Dawniej `swieze > Razem` - nie widzialo sztuki, ktora lezy, ale trzyma ja STARSZE
  // ZK (albo ZK sklepu MAG): LEG4070 - K4 0, MAG 1 zarezerwowana przez ZK 64610/2025 sprzed roku,
  // Allegro z 05.12 na K4 bez towaru, a warunek mowil 1 > 1 = nie. Swieze ZK nadal jest warunkiem
  // (same zombie ZK bez nowego zamowienia nie wchodza - tak jak przed zmiana), ale podaz dla niego
  // to Razem MINUS starsze rezerwacje. Ile brakuje: zestawienieNadsprzedazy.
  nadsprzedaz: `${REZ_ZK_SWIEZE} > 0 AND ${REZ_RAZEM} > ${SORT_WYRAZENIA.razem}`,
};

// Kolumny wiersza "Nadsprzedaz": swieze ZK (popyt), starsze rezerwacje (ZK sprzed okna i ZK sklepu MAG -
// trzymaja sztuki, ktorych swieze zamowienie nie dostanie) i ile brakuje = swieze - (Razem - starsze),
// najwyzej tyle, ile swiezych. Liczby z tego samego zapytania co warunek, wiec wiersz i kolumny sie zgadzaja.
function zestawienieNadsprzedazy(swieze, rezRazem, razem) {
  const s = Math.max(Number(swieze) || 0, 0);
  const starsze = Math.max((Number(rezRazem) || 0) - s, 0);
  const wolne = Math.max((Number(razem) || 0) - starsze, 0);
  return { rezerwacja_swieza: s, rezerwacja_starsza: starsze, brakuje: Math.max(s - wolne, 0) };
}

// Wartosc danego "klucza sortowania" dla produktu zlozonego w JS - uzywane w
// trybie "zbior WMS" (pobierzProduktyZUniwersum), gdzie sortowanie/filtrowanie
// dzieje sie w Node, a nie w SQL.
// Klucze niemagazynowe wypisane, magazynowe rozwiazywane z configu - inaczej sort po nowym
// magazynie cicho degraduje do `default` (sortowanie po symbolu) zamiast zadzialac.
const SORTY_NIEMAGAZYNOWE = {
  sku: (p) => p.symbol,
  nazwa: (p) => p.nazwa,
  ean: (p) => p.ean || '',
  razem: (p) => p.razem,
};
function wartoscSortowania(p, klucz) {
  const staly = SORTY_NIEMAGAZYNOWE[klucz];
  if (staly) return staly(p);
  const mag = MAGAZYNY.find((m) => m.kod.toLowerCase() === klucz);
  if (mag) return p.stany_gt[mag.kod]?.ilosc ?? 0;
  return p.symbol;
}

// Mapuje wiersz wyniku zapytania agregujacego (kolumny stan_k4/rez_k4/...) na
// stany_gt w ksztalcie budujStanyGt.
function stanyGtZWiersza(row) {
  const stany_gt = {};
  for (const m of MAGAZYNY) {
    const k = m.kod.toLowerCase();
    stany_gt[m.kod] = { ilosc: row[`stan_${k}`], rezerwacja: row[`rez_${k}`] };
  }
  return stany_gt;
}

// Suma "Razem" = K4+K4G+MAG+LS (bez BRK, zob. MAGAZYNY_RAZEM). Musi byc spojna
// z wyrazeniem SQL SORT_WYRAZENIA.razem uzywanym w trybie katalogowym.
function sumaRazem(stany_gt) {
  return MAGAZYNY_RAZEM.reduce((suma, kod) => suma + (stany_gt[kod]?.ilosc ?? 0), 0);
}

// Suma zapasu, ktory uzasadnia trzymanie slotu na K4 = K4+K4G+LS (bez MAG - zob.
// MAGAZYNY_ZAPAS_K4). Osobna od sumaRazem, bo odpowiada na INNE pytanie: nie "ile mam",
// tylko "czy ten towar ma jeszcze wrocic na regal zbioru". Uzywa sciezka "Czysc zera".
function sumaZapasK4(stany_gt) {
  return MAGAZYNY_ZAPAS_K4.reduce((suma, kod) => suma + (stany_gt[kod]?.ilosc ?? 0), 0);
}

// Paginowana lista towarow z GT - do tabeli kontrolnej "Produkty" (desktop).
// q opcjonalne: puste = caly katalog, niepuste = dopasowanie po prefiksie
// symbolu/EAN albo po slowach z nazwy (jak szukajProdukty). Stany per magazyn
// (K4/K4G/MAG/LS) i "razem" liczone w jednym zapytaniu agregujacym (JOIN
// tw_Stan/sl_Magazyn + GROUP BY) - bez osobnego wywolania pobierzStanyGt.
// sort/dir - kolumna i kierunek sortowania (zob. SORT_KLUCZE). magazyny -
// filtr "produkt ma stan > 0 w ktoryms z wybranych magazynow" (HAVING).
// pokazZablokowane - jesli false (domyslnie), wyklucza tw_Zablokowany=1
// (stare/wylaczone produkty).
// Zwraca {produkty, total} - total to liczba wszystkich wynikow (bez limitu),
// do wyswietlenia "X-Y z Z" i obliczenia czy jest nastepna strona.
// zestawienie - klucz z WARUNKI_ZESTAWIEN ('przywozka'|'leszno'|'nadsprzedaz'). Doklada gotowy
// warunek HAVING i zawezenie do tw_Rodzaj=1 (tylko towary - zestawy/komplety rodzaju 8 nie maja
// fizycznego stanu na polce, wiec w zestawieniach "co przywiezc" byly by szumem).
// tylkoIdy - opcjonalna lista tw_Id do zawezenia wynikow (filtr stref w routes/produkty.js:
// strefa nie jest kolumna w GT, wiec zbior liczy Node i podaje gotowe id). Pusta TABLICA
// znaczy "nic nie pasuje" i musi dac 0 wynikow - dlatego rozrozniamy ja od null ("bez filtru").
async function listujProdukty({ q, limit = 50, offset = 0, sort = 'sku', dir = 'asc', magazyny = [], zRezerwacja = false, dostepne = false, pokazZablokowane = false, zestawienie = null, tylkoIdy = null } = {}) {
  const parametry = { limit, offset };
  let where = '1=1';
  if (zestawienie && !WARUNKI_ZESTAWIEN[zestawienie]) {
    throw new Error(`Nieznane zestawienie: ${zestawienie}`);
  }

  const fraza = (q ?? '').trim();
  if (fraza) {
    const slowa = podzielNaSlowa(fraza);
    const warunkiSlow = slowa.map((slowo, i) => {
      parametry[`prefiks${i}`] = `${slowo}%`;
      parametry[`wSrodku${i}`] = `% ${slowo}%`;
      return `(t.tw_Nazwa LIKE @prefiks${i} ESCAPE '\\' OR t.tw_Nazwa LIKE @wSrodku${i} ESCAPE '\\')`;
    }).join(' AND ');
    parametry.symbolFraza = `${escapeLike(fraza)}%`;
    parametry.eanFraza = `${escapeLike(fraza)}%`;
    parametry.lokFraza = `%${escapeLike(fraza)}%`; // kod lokalizacji w polach GT (tw_Pole1/Pole8)
    // Druga ortografia kodu: wpisane "A1-P1" ma znalezc tez towary opisane w GT jako "A1P1"
    // (i odwrotnie) - pola GT sa pisane recznie, myslnik bywa lub nie. Dla fraz, ktore nie
    // sa kodem (nazwa, symbol), goly wariant jest rowny frazie, wiec warunek nic nie zmienia.
    parametry.lokFrazaGola = `%${escapeLike(golyKod(fraza))}%`;
    // Match po lokalizacji GT tylko dla towarow ze stanem K4/K4G - inaczej zlapaloby inne
    // kategorie, gdzie tw_Pole1/8 = autor/pomieszczenie.
    const lokWarunek = `((t.tw_Pole1 LIKE @lokFraza ESCAPE '\\' OR t.tw_Pole8 LIKE @lokFraza ESCAPE '\\'`
      + `   OR t.tw_Pole1 LIKE @lokFrazaGola ESCAPE '\\' OR t.tw_Pole8 LIKE @lokFrazaGola ESCAPE '\\')`
      + ` AND EXISTS (SELECT 1 FROM tw_Stan sl JOIN sl_Magazyn ml ON ml.mag_Id = sl.st_MagId`
      + `   WHERE sl.st_TowId = t.tw_Id AND ml.mag_Symbol IN ('K4', 'K4G') AND sl.st_Stan > 0))`;
    where = `(t.tw_Symbol LIKE @symbolFraza ESCAPE '\\' OR t.tw_PodstKodKresk LIKE @eanFraza ESCAPE '\\' OR ${lokWarunek} OR (${warunkiSlow}))`;
  }

  if (!pokazZablokowane) {
    where += ' AND t.tw_Zablokowany = 0';
  }
  // MUSI byc po bloku `fraza` - tamten NADPISUJE `where`, a nie doklada, wiec warunek
  // postawiony wyzej wyparowalby przy niepustym q.
  if (zestawienie) where += ' AND t.tw_Rodzaj = 1';

  // Filtr stref: zbior tw_Id policzony w Node (patrz tylkoIdy wyzej). Pusta tablica =
  // "zaden produkt nie ma wybranej strefy" -> 0 wynikow, a nie "pokaz wszystko".
  if (Array.isArray(tylkoIdy)) {
    if (tylkoIdy.length === 0) {
      where += ' AND 1=0';
    } else {
      const idPlaceholders = tylkoIdy.map((id, i) => {
        parametry[`id${i}`] = Number(id);
        return `@id${i}`;
      }).join(', ');
      where += ` AND t.tw_Id IN (${idPlaceholders})`;
    }
  }

  // Filtr magazynowy (stan > 0) i "z rezerwacja" (st_StanRez > 0) lacza sie przez
  // AND; oba w obrebie wybranych magazynow (lub wszystkich, gdy filtr magazynu pusty).
  const warunkiHaving = [];
  if (zestawienie) warunkiHaving.push(`(${WARUNKI_ZESTAWIEN[zestawienie]})`);
  if (magazyny.length > 0) {
    warunkiHaving.push(`(${magazyny.map((m) => `${MAGAZYNY_WYRAZENIA[m]} > 0`).join(' OR ')})`);
  }
  if (zRezerwacja) {
    const kody = magazyny.length > 0 ? magazyny : MAGAZYNY.map((m) => m.kod);
    warunkiHaving.push(`(${kody.map((m) => `${REZ_WYRAZENIA[m]} > 0`).join(' OR ')})`);
  }
  if (dostepne) {
    const kody = magazyny.length > 0 ? magazyny : MAGAZYNY.map((m) => m.kod);
    warunkiHaving.push(`(${kody.map((m) => `(${MAGAZYNY_WYRAZENIA[m]} - ${REZ_WYRAZENIA[m]}) > 0`).join(' OR ')})`);
  }
  const having = warunkiHaving.length > 0 ? `HAVING ${warunkiHaving.join(' AND ')}` : '';

  const wyrazenieSort = SORT_WYRAZENIA[sort];
  const kierunek = dir === 'desc' ? 'DESC' : 'ASC';

  const polaczenie = `
    FROM tw__Towar t
    LEFT JOIN tw_Stan s ON s.st_TowId = t.tw_Id
    LEFT JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
    WHERE ${where}
  `;

  const { recordset: [{ total }] } = await query(`
    SELECT COUNT(*) AS total FROM (
      SELECT t.tw_Id ${polaczenie}
      GROUP BY t.tw_Id
      ${having}
    ) x
  `, parametry);

  const { recordset: lista } = await query(`
    SELECT
      t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk,
      ${KOLUMNY_STANOW}
      ${zestawienie === 'nadsprzedaz' ? `, ${REZ_ZK_SWIEZE} AS rez_zk_swieze, ${REZ_RAZEM} AS rez_razem` : ''}
    ${polaczenie}
    GROUP BY t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk
    ${having}
    ORDER BY ${wyrazenieSort} ${kierunek}, t.tw_Id ASC
    OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
  `, parametry);

  const produkty = lista.map((row) => {
    const stany_gt = stanyGtZWiersza(row);
    return {
      artykul_gt_id: String(row.tw_Id),
      symbol: row.tw_Symbol,
      nazwa: row.tw_Nazwa,
      ean: row.tw_PodstKodKresk || null,
      stany_gt,
      razem: sumaRazem(stany_gt),
      // rezerwacja ze SWIEZYCH ZK - tylko dla nadsprzedazy. Musi jechac na front, bo to ona
      // wpuscila wiersz na liste; pokazanie zamiast niej st_StanRez (ktore liczy takze zombie
      // ZK sprzed roku) kazaloby patrzec na inna liczbe niz ta, ktora decyduje.
      ...(row.rez_zk_swieze !== undefined
        ? zestawienieNadsprzedazy(Number(row.rez_zk_swieze), Number(row.rez_razem), sumaRazem(stany_gt))
        : {}),
    };
  });

  return { produkty, total };
}

// Sciezka "Ostatnie sztuki" (Faza 6): towary z niskim stanem GT w K4 (min..max szt.),
// ktore MAJA lokalizacje K4 (tw_Pole1 niepuste - obchod idzie po lokalizacjach) I ktorych
// LACZNY stan (Razem = K4+K4G+MAG+LS, bez BRK) <= maxRazem. Warunek Razem odsiewa towary
// z niskim K4, ale z zapasem na innych magazynach (np. setki na K4G - to kandydat do
// uzupelnienia, nie do liczenia "ostatnich sztuk"). GT = master stanow, wiec prog liczymy
// po st_Stan, nie po WMS stany_lokalizacji. Tylko tw_Rodzaj=1 (towary) - wycina zestawy/komplety
// (rodzaj 8: bundle bez wlasnego fizycznego stanu na polce, np. "Nerf ... + celownik + strzalki")
// i uslugi. Filtr po RODZAJU, nie po nazwie - tysiace zwyklych towarow ma "zestaw" w nazwie
// ("Zestaw klockow") i te zostaja. Sort po tw_Pole1 = kolejnosc zbierania.
// Zwraca [{artykul_gt_id, symbol, nazwa, ean, lokalizacja_kod, stan_k4, rez_k4, razem}].
async function pobierzK4NiskieStany({ min = 1, max = 5, maxRazem = 5 } = {}) {
  const k4 = wyrazenieStanu('K4');
  const rezK4 = wyrazenieRez('K4');
  const razem = MAGAZYNY_RAZEM.map((kod) => wyrazenieStanu(kod)).join(' + ');

  const { recordset } = await query(`
    SELECT t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk,
           LTRIM(RTRIM(t.tw_Pole1)) AS lokalizacja,
           ${k4} AS stan_k4, ${rezK4} AS rez_k4, ${razem} AS razem
    FROM tw__Towar t
    JOIN tw_Stan s ON s.st_TowId = t.tw_Id
    JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
    WHERE t.tw_Zablokowany = 0 AND LTRIM(RTRIM(t.tw_Pole1)) <> ''
      AND t.tw_Rodzaj = 1
    GROUP BY t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk, LTRIM(RTRIM(t.tw_Pole1))
    HAVING ${k4} >= @min AND ${k4} <= @max AND ${razem} <= @maxRazem
    ORDER BY LTRIM(RTRIM(t.tw_Pole1)), t.tw_Symbol
  `, { min, max, maxRazem });

  // tw_Pole1 to pole CZLOWIEKA, nie czysty kod: job stref dokleja do niego "+StD20" (ile sztuk
  // czeka poza polka). Tu uzywamy go jako ADRESU (sort obchodu, klucz pary artykul+lokalizacja
  // w audycie sprawdzen i pominiec), wiec dopisek MUSI zejsc - CLAUDE.md, "Adnotacja stref".
  // Bez tego: (a) adres skakal przy kazdej zmianie strefy, wiec pominiecie/sprawdzenie zapisane
  // pod starym kluczem przestawalo pasowac, (b) pozycja z SAMYM dopiskiem ("+StP1", pusty adres
  // w GT) sortowala sie na sam POCZATEK obchodu. Pusty adres po zdjeciu dopisku = SKU bez
  // miejsca w K4 - wypada z listy tak samo, jak wypadalo przed istnieniem dopiskow (warunek
  // tw_Pole1 <> '' w SQL wyzej).
  return recordset.map((r) => ({
    artykul_gt_id: String(r.tw_Id),
    symbol: r.tw_Symbol,
    nazwa: r.tw_Nazwa,
    ean: r.tw_PodstKodKresk || null,
    lokalizacja_kod: bezAdnotacjiStref(r.lokalizacja),
    stan_k4: r.stan_k4,
    rez_k4: r.rez_k4,
    razem: r.razem,
  })).filter((t) => t.lokalizacja_kod);
}

// Z listy symboli zwraca Set tych, ktore sa egzemplarzem poprezentacyjnym/uszkodzonym: symbol
// konczy sie na 'p'/'u' I istnieje jego symbol BAZOWY jako towar (rodzaj 1) w GT. Uzywa sciezka
// "Ostatnie sztuki" do spychania takich pozycji na koniec obchodu.
//
// Samo zakonczenie na p/u NIE wystarcza - kolory ("870BLU"=niebieski), kody jezyka ("1696HU"
// =wegierski) i zwykle symbole ("F2713P") tez tak wygladaja. Istnienie bazy odsiewa je: na
// zywym Z_KAJTEK z 165 symboli zakonczonych na u/p wsrod kandydatow "Ostatnich sztuk" baza
// wykluczyla dokladnie te 4 falszywe, zostawiajac realne warianty (test empiryczny 2026-07-24).
// bazySymboluWariantu daje kandydatow na symbol bazowy (goly i - gdy jest separator - bez
// separatora); jedno zapytanie IN sprawdza, ktore z nich istnieja. Rzuca przy niedostepnym GT -
// wolajacy traktuje to best-effort (obchod ma dzialac takze bez wyroznienia p/u).
async function oznaczWariantyPU(symbols) {
  const kandydaci = [];
  for (const s of new Set(symbols)) {
    const bazy = bazySymboluWariantu(s);
    if (bazy.length) kandydaci.push({ symbol: s, bazy });
  }
  if (kandydaci.length === 0) return new Set();

  const bazy = [...new Set(kandydaci.flatMap((k) => k.bazy))];
  const istnieje = new Set();
  await Promise.all(naCzesci(bazy, 1000).map(async (paczka) => {
    const parametry = {};
    const warunki = paczka.map((b, i) => { parametry[`b${i}`] = b; return `@b${i}`; }).join(', ');
    const { recordset } = await query(
      `SELECT tw_Symbol FROM tw__Towar WHERE tw_Rodzaj = 1 AND tw_Symbol IN (${warunki})`,
      parametry
    );
    // GT porownuje symbole bez wzgledu na wielkosc liter i trailing spacje; normalizujemy tak
    // samo po stronie Node, zeby dopasowanie kandydata do bazy sie zgadzalo.
    for (const r of recordset) istnieje.add(String(r.tw_Symbol).trim().toUpperCase());
  }));

  const wynik = new Set();
  for (const k of kandydaci) {
    if (k.bazy.some((b) => istnieje.has(String(b).trim().toUpperCase()))) wynik.add(k.symbol);
  }
  return wynik;
}

// Ekran "Do sprawdzenia" (routes/do-sprawdzenia.js): WSZYSTKIE towary ze stanem GT na K4.
// Kandydaci, nie wynik - ile z tego jest naprawde "do sprawdzenia", liczy dopiero
// rozbijStanK4 (stan - strefy - kopia WMS).
//
// Rozni sie od pobierzK4NiskieStany dwoma rzeczami, i obie sa celowe:
//   - BEZ progu stanu: szukamy rozjazdu wiedzy, nie niskich stanow;
//   - BEZ warunku `tw_Pole1 <> ''`: towar, o ktorym ani WMS, ani GT nie wie, gdzie lezy,
//     jest NAJWAZNIEJSZYM przypadkiem na tej liscie - odsianie go byloby chowaniem problemu.
//     tw_Pole1 sluzy tu tylko za podpowiedz miejsca (`lok_gt`), a nie za filtr.
//
// tw_Rodzaj = 1: tylko towary. Zestawy/komplety (rodzaj 8) nie maja wlasnego fizycznego stanu
// na polce, wiec "gdzie one leza" jest pytaniem bez sensu - ten sam filtr i ten sam powod,
// co w sciezce "Ostatnie sztuki".
//
// Skala na zywej OKITRADE (17.07.2026): ~2842 SKU ze stanem na K4. To zbior KANDYDATOW -
// jedno zapytanie, potem juz tylko Node.
async function pobierzK4StanyDoSprawdzenia() {
  const k4 = wyrazenieStanu('K4');
  const rezK4 = wyrazenieRez('K4');

  const { recordset } = await query(`
    SELECT t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk,
           LTRIM(RTRIM(t.tw_Pole1)) AS lok_gt,
           ${k4} AS stan_k4, ${rezK4} AS rez_k4
    FROM tw__Towar t
    JOIN tw_Stan s ON s.st_TowId = t.tw_Id
    JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
    WHERE t.tw_Zablokowany = 0 AND t.tw_Rodzaj = 1
    GROUP BY t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk, LTRIM(RTRIM(t.tw_Pole1))
    HAVING ${k4} > 0
  `);

  return recordset.map((r) => ({
    artykul_gt_id: String(r.tw_Id),
    symbol: r.tw_Symbol ? String(r.tw_Symbol).trim() : null,
    nazwa: r.tw_Nazwa ? String(r.tw_Nazwa).trim() : null,
    ean: r.tw_PodstKodKresk || null,
    // podpowiedz miejsca z GT. Bywa smieciem ("RB/M2-B37 - sciana /"), wiec front musi umiec
    // sobie poradzic z kodem, ktorego nie da sie rozwiazac - stad to tylko podpowiedz.
    lok_gt: r.lok_gt || null,
    stan_k4: Number(r.stan_k4) || 0,
    rez_k4: Number(r.rez_k4) || 0,
  }));
}

// Sciezka "K4 z pelna rezerwacja": towary, ktore FIZYCZNIE lezą tylko w K4 (nic na
// K4G/MAG/LS) i caly ich stan K4 jest zarezerwowany (rez_k4 >= stan_k4, stan_k4 > 0).
// Czyli towar utknal - jest na miejscu, ale w calosci zablokowany rezerwacjami, a nie
// ma go skad uzupelnic. tw_Rodzaj=1 (tylko towary, nie zestawy/uslugi), tw_Pole1 niepusta.
async function pobierzK4PelnaRezerwacja() {
  const k4 = wyrazenieStanu('K4');
  const rezK4 = wyrazenieRez('K4');
  const inne = ['K4G', 'MAG', 'LS'].map((kod) => wyrazenieStanu(kod)).join(' + ');

  const { recordset } = await query(`
    SELECT t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk,
           LTRIM(RTRIM(t.tw_Pole1)) AS lokalizacja,
           ${k4} AS stan_k4, ${rezK4} AS rez_k4
    FROM tw__Towar t
    JOIN tw_Stan s ON s.st_TowId = t.tw_Id
    JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
    WHERE t.tw_Zablokowany = 0 AND LTRIM(RTRIM(t.tw_Pole1)) <> ''
      AND t.tw_Rodzaj = 1
    GROUP BY t.tw_Id, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk, LTRIM(RTRIM(t.tw_Pole1))
    HAVING ${k4} > 0 AND ${rezK4} >= ${k4} AND (${inne}) = 0
    ORDER BY LTRIM(RTRIM(t.tw_Pole1)), t.tw_Symbol
  `);

  return recordset.map((r) => ({
    artykul_gt_id: String(r.tw_Id),
    symbol: r.tw_Symbol,
    nazwa: r.tw_Nazwa,
    ean: r.tw_PodstKodKresk || null,
    lokalizacja_kod: r.lokalizacja,
    stan_k4: r.stan_k4,
    rez_k4: r.rez_k4,
  }));
}

// Zbior artykulow relevantnych dla Zgodnosci K4/K4G: te, ktore maja stan > 0
// w K4 lub K4G w GT (aktywne, chyba ze pokazZablokowane), w unii z tymi, ktore
// WMS juz ma w SQLite (stany_lokalizacji) - np. towar bez aktualnego stanu w
// GT, ale z historia lokalizacji w WMS. Zwraca tablice id (string), ~2300-2400
// pozycji w praktyce - uzywane jako baza dla pobierzProduktyZUniwersum.
async function pobierzZbiorWmsIds({ pokazZablokowane = false } = {}) {
  let where = `((m.mag_Symbol = 'K4' AND s.st_Stan > 0) OR (m.mag_Symbol = 'K4G' AND s.st_Stan > 0))`;
  if (!pokazZablokowane) where = `t.tw_Zablokowany = 0 AND (${where})`;

  const { recordset } = await query(`
    SELECT DISTINCT t.tw_Id
    FROM tw__Towar t
    JOIN tw_Stan s ON s.st_TowId = t.tw_Id
    JOIN sl_Magazyn m ON m.mag_Id = s.st_MagId
    WHERE ${where}
  `);
  const zGt = recordset.map((r) => String(r.tw_Id));

  const zWms = db.prepare('SELECT DISTINCT artykul_gt_id FROM stany_lokalizacji')
    .all().map((r) => r.artykul_gt_id);

  return [...new Set([...zGt, ...zWms])];
}

// Podstawowe dane (symbol/nazwa/ean/tw_Zablokowany) dla listy id z GT,
// chunkowane po 1000 (zob. naCzesci) - zbior WMS moze przekroczyc limit
// parametrow SQL Server. Zwraca Map<tw_Id jako string, wiersz tw__Towar>.
async function pobierzPodstawoweInfo(ids) {
  const idyNum = [...new Set(ids.map(Number).filter(Number.isInteger))];
  const wynik = new Map();
  await Promise.all(naCzesci(idyNum, 1000).map(async (paczka) => {
    const parametry = {};
    const warunki = paczka.map((id, i) => {
      parametry[`id${i}`] = id;
      return `@id${i}`;
    }).join(', ');
    const { recordset } = await query(
      `SELECT tw_Id, tw_Symbol, tw_Nazwa, tw_PodstKodKresk, tw_Zablokowany FROM tw__Towar WHERE tw_Id IN (${warunki})`,
      parametry
    );
    for (const r of recordset) wynik.set(String(r.tw_Id), r);
  }));
  return wynik;
}

// Tryb "zbior WMS" - uzywany gdy filtr Zgodnosc jest aktywny. Zamiast
// paginowac caly katalog GT, ogranicza sie do "zbioru WMS" (zob.
// pobierzZbiorWmsIds), liczy Zgodnosc dla kazdego artykulu, filtruje,
// sortuje i paginuje w Node. q dziala jako substring (case-insensitive) na
// symbol/nazwa/ean - zbior jest maly, w przeciwienstwie do listujProdukty
// (prefiksowe LIKE na calym katalogu).
//
// Filtr magazyny: produkt zostaje, jesli ma stan > 0 w ktoryms z wybranych
// magazynow (K4/K4G/MAG/LS). Filtr zgodnosc dziala na polu k4/k4g/ogolna -
// ktore pole zalezy od wyboru K4/K4G w magazynach (K4 bez K4G -> k4, K4G bez
// K4 -> k4g, inaczej -> ogolna). Kombinacje dajace zero wynikow (np.
// magazyny=['LS'] + zgodnosc=['NZ']) zwracaja po prostu pusta liste - bez
// specjalnej obslugi, tak jak ustalono (brak automatycznych blokad UI).
async function pobierzProduktyZUniwersum({ q, limit, offset, sort, dir, magazyny, zgodnosc, zRezerwacja, dostepne, pokazZablokowane, tylkoIdy = null }) {
  let ids = await pobierzZbiorWmsIds({ pokazZablokowane });
  // Filtr stref (zob. tylkoIdy w listujProdukty). Zawezamy PRZED pobraniem stanow/przegladu -
  // te zapytania sa najdrozsze w tym trybie, a strefy zwykle tna zbior do kilkuset pozycji.
  if (Array.isArray(tylkoIdy)) {
    const dozwolone = new Set(tylkoIdy.map(String));
    ids = ids.filter((id) => dozwolone.has(String(id)));
  }
  if (ids.length === 0) return { produkty: [], total: 0 };

  const [podstawoweMap, stanyMap, przegladMap] = await Promise.all([
    pobierzPodstawoweInfo(ids),
    pobierzStanyGt(ids),
    pobierzPrzegladLokalizacji(ids),
  ]);

  let produkty = ids
    .filter((id) => {
      const info = podstawoweMap.get(id);
      return info && (pokazZablokowane || !info.tw_Zablokowany);
    })
    .map((id) => {
      const info = podstawoweMap.get(id);
      const stany_gt = stanyMap.get(id);
      const zg = przegladMap.get(id);
      return {
        artykul_gt_id: id,
        symbol: info.tw_Symbol,
        nazwa: info.tw_Nazwa,
        ean: info.tw_PodstKodKresk || null,
        stany_gt,
        razem: sumaRazem(stany_gt),
        zgodnosc: { k4: zg.k4.stan, k4g: zg.k4g.stan, ogolna: zg.ogolna },
        lokalizacja_k4_gt: zg.k4.gt_tekst,
        lokalizacja_k4g_gt: zg.k4g.gt_tekst,
      };
    });

  if (q) {
    const fraza = q.trim().toLowerCase();
    produkty = produkty.filter((p) =>
      p.symbol.toLowerCase().includes(fraza)
      || p.nazwa.toLowerCase().includes(fraza)
      || (p.ean && p.ean.toLowerCase().includes(fraza))
    );
  }

  if (magazyny.length > 0) {
    produkty = produkty.filter((p) => magazyny.some((m) => p.stany_gt[m].ilosc > 0));
  }

  if (zRezerwacja) {
    const kody = magazyny.length > 0 ? magazyny : MAGAZYNY.map((m) => m.kod);
    produkty = produkty.filter((p) => kody.some((m) => p.stany_gt[m].rezerwacja > 0));
  }

  if (dostepne) {
    const kody = magazyny.length > 0 ? magazyny : MAGAZYNY.map((m) => m.kod);
    produkty = produkty.filter((p) => kody.some((m) => dostepneWMagazynie(p.stany_gt[m]) > 0));
  }

  if (zgodnosc.length > 0) {
    // filtr po zgodnosci ogolnej - spojnie z badge na liscie i statusem w modalu
    produkty = produkty.filter((p) => zgodnosc.includes(p.zgodnosc.ogolna));
  }

  const kier = dir === 'desc' ? -1 : 1;
  produkty.sort((a, b) => {
    const va = wartoscSortowania(a, sort);
    const vb = wartoscSortowania(b, sort);
    const cmp = typeof va === 'string' ? va.localeCompare(vb, 'pl') : va - vb;
    return cmp !== 0 ? cmp * kier : a.symbol.localeCompare(b.symbol, 'pl');
  });

  const total = produkty.length;
  return { produkty: produkty.slice(offset, offset + limit), total };
}

// Rozklad statusow zgodnosci GT<->WMS dla calego "zbioru WMS" (~2300-2400 SKU).
// Zwraca liczniki stanow ZGODNOSC (z ZEST wlacznie) po zgodnosci OGOLNEJ (najgorszy z K4/K4G) -
// to samo pole, co badge na liscie Produkty i filtr Zgodnosc. Uzywane przez
// job pulpit-snapshot (Faza 5) - drogie (krzyzuje caly zbior z GT), wiec liczone
// godzinnym jobem, nie na zywo przy otwarciu pulpitu.
async function rozkladZgodnosci() {
  const ids = await pobierzZbiorWmsIds({});
  const licznik = { OK: 0, NZ: 0, t_GT: 0, BD: 0, OF: 0, ZEST: 0 };
  if (ids.length === 0) return { licznik, razem: 0 };

  const [podstawoweMap, przegladMap] = await Promise.all([
    pobierzPodstawoweInfo(ids),
    pobierzPrzegladLokalizacji(ids),
  ]);

  let razem = 0;
  for (const id of ids) {
    const info = podstawoweMap.get(id);
    if (info && info.tw_Zablokowany) continue; // zablokowane pomijamy (jak lista Produkty)
    const zg = przegladMap.get(id);
    if (!zg) continue;
    if (licznik[zg.ogolna] === undefined) continue;
    licznik[zg.ogolna]++;
    razem++;
  }
  return { licznik, razem };
}

module.exports = {
  zestawienieNadsprzedazy,
  pobierzProdukt,
  pobierzWarunkiSklepu,
  znajdzTowarPoKodzie,
  pobierzSymbolPoId,
  pobierzPodstawoweInfo,
  szukajProdukty,
  szukajPoLokalizacjiGt,
  kodJestTokenemLokalizacji,   // re-eksport z lokalizacje-model (czysta funkcja, bez GT/SQLite)
  pobierzLokalizacjeZPolGt,
  listujProdukty,
  pobierzProduktyZUniwersum,
  pobierzK4NiskieStany,
  oznaczWariantyPU,
  pobierzK4PelnaRezerwacja,
  pobierzK4StanyDoSprawdzenia,
  pobierzStanyGt,
  rozkladZgodnosci,
  dostepneWGt,
  czyZestaw,
  sumaRazem,
  sumaZapasK4,
  LIMIT_WYSZUKIWANIA,
  SORT_KLUCZE,
};
