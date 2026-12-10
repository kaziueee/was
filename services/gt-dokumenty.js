'use strict';

// Odczyt dokumentow MM z GT (SQL, tylko-do-odczytu) - do gwarancji numeru MM (Faza A#3).
//
// UWAGA: dok__Dokument.dok_NrPelny NIE jest unikalny - numeracja MM resetuje sie per
// magazyn/rok (np. "MM 181/2026" istnieje 2x, rozne towary/magazyny). Dlatego dokument
// namierzamy po numerze PELNYM + tw_Id pozycji, a jednoznaczny uchwyt to dok_Id (PK).
//
// Schemat GT: naglowki dok__Dokument (dok_Id, dok_NrPelny, dok_Typ=9=MM), pozycje
// dok_Pozycja (klucz ob_DokMagId = dok_Id, ob_TowId, ob_Ilosc).

const { query, naCzesci } = require('./gt-sql');
const db = require('../db/database');
const { MAGAZYNY_ZEWNETRZNE, MAGAZYNY_SKLEPY, MAGAZYN_GT_ID } = require('../config/magazyny');
// Czysta logika rozbicia stanu + rejestr rodzajow stref zyja w osobnym module BEZ zaleznosci
// od SQLite/GT, zeby dalo sie je testowac bez otwierania bazy (patrz naglowek rozbicie-stanu).
// Tu doklejamy im to, co siega do GT: `kandydaci` w RODZAJE_STREF i bazodanowy licznik do
// rozbijStanK4. Publiczne API gt-dokumenty (rozbijStanK4, RODZAJE_STREF, PRIORYTET_PRZYDZIALU,
// przydzielZwroty) zostaje bez zmian.
const rozbicieStanu = require('./rozbicie-stanu');
const rozlozoneDokumenty = require('./rozlozone-dokumenty');
const { PREFIKS_ROZMONTOWANIA } = require('./zwroty-allegro-model');
const { KUBELKI_STREF, PRIORYTET_PRZYDZIALU, przydzielZwroty, przydzielWydaniaSklepu, minimalnyStanOd } = rozbicieStanu;

// Uwagi dokumentu MM (Faza A#3): Node buduje tu cala tresc, ktora most C# wpisuje do
// dok_Uwagi wystawianego dokumentu. Sklada sie z klucza idempotencji + kto + kiedy:
//   "WMS-RUCH:<id> | <operator> | <czas ruchu, strefa PL>"
// Dzieki temu dokument jest samoopisowy: (a) przy ponowieniu ruchu (gdy poprzednia odpowiedz
// HTTP zaginela) odnajdujemy go po kluczu zamiast wystawiac drugi MM; (b) w Subiekcie widac
// kto i kiedy zrobil przesuniecie. Format zna TYLKO Node - most jedynie zapisuje gotowy tekst.
const KLUCZ_PREFIX = 'WMS-RUCH:';
function kluczRuchu(ruchId) { return `${KLUCZ_PREFIX}${ruchId}`; }

// Odczytuje id ruchu WMS z Uwag dokumentu ("WMS-RUCH:5500 | Lukasz Glapa | ..." -> 5500).
// null, gdy Uwagi nie sa nasze (dokument wystawiony recznie w Subiekcie albo przez kogos innego).
function idRuchuZUwag(uwagi) {
  const m = String(uwagi ?? '').match(/WMS-RUCH:(\d+)/);
  return m ? Number(m[1]) : null;
}

// Formatuje czas ruchu (data_ruchu z SQLite jest w UTC bez znacznika strefy) na czas
// scienny w Polsce, np. "02.07.2026 11:45". Niezalezne od strefy serwera Node.
function formatCzasPL(dbTimestamp) {
  if (!dbTimestamp) return '';
  const d = new Date(String(dbTimestamp).replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return String(dbTimestamp);
  return new Intl.DateTimeFormat('pl-PL', {
    timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  }).format(d).replace(',', '');
}

// Buduje tresc Uwag dokumentu MM (klucz + kto + kiedy). Czas bierzemy z data_ruchu (moment,
// w ktorym magazynier zatwierdzil ruch), a NIE z chwili wystawienia - dzieki temu przy MM
// ponowionym po godzinach dokument pokazuje realny czas przesuniecia, nie czas retry.
// dopisek (opcjonalny) idzie na koniec - np. "Przerzut #12 do MAG" dla MM ze zbiorki dla sklepu,
// zeby w Subiekcie bylo widac, ktore MM nalezy do jednego zamowienia sklepu. Klucz zostaje na
// poczatku, wiec znajdzMMpoKluczu ("WMS-RUCH:<id> |%") dziala bez zmian.
function budujUwagiMM(ruchId, operator, dataRuchu, dopisek = null) {
  const kto = (operator && String(operator).trim()) || 'WMS';
  const kiedy = formatCzasPL(dataRuchu);
  const czlony = [kluczRuchu(ruchId), kto];
  if (kiedy) czlony.push(kiedy);
  if (dopisek) czlony.push(String(dopisek));
  return czlony.join(' | ');
}

// Szuka dokumentu MM wystawionego dla danego ruchu WMS (po kluczu w dok_Uwagi). Zwraca
// { dok_Id, dok_NrPelny, ilosc } (najnowszy, gdyby klucz sie powtorzyl), null (brak) albo
// { blad } gdy GT SQL niedostepny. NIGDY nie rzuca - wywolujacy decyduje (prewencja duplikatu).
// Dopasowanie po prefiksie "WMS-RUCH:<id> |" - separator " |" po numerze odcina falszywe
// trafienia (WMS-RUCH:12 nie zlapie WMS-RUCH:123). Id to liczba, wiec brak znakow LIKE.
async function znajdzMMpoKluczu(ruchId) {
  try {
    const { recordset } = await query(
      `SELECT TOP 1 d.dok_Id, d.dok_NrPelny,
              (SELECT SUM(p.ob_Ilosc) FROM dok_Pozycja p WHERE p.ob_DokMagId = d.dok_Id) AS ilosc
       FROM dok__Dokument d
       WHERE d.dok_Uwagi LIKE @wzorzec
       ORDER BY d.dok_Id DESC`,
      { wzorzec: `${kluczRuchu(ruchId)} |%` }
    );
    if (!recordset.length) return null;
    return { dok_Id: recordset[0].dok_Id, dok_NrPelny: recordset[0].dok_NrPelny, ilosc: Number(recordset[0].ilosc) };
  } catch (err) {
    return { blad: err.message };
  }
}

// Szuka w GT dokumentow MM, ktore moga byc RECZNYM POWTORZENIEM danego ruchu: ten sam towar,
// ten sam magazyn zrodlowy, ta sama ilosc, wystawione przez WMS (maja nasz klucz w Uwagach),
// ale przypisane do INNEGO ruchu. Zwraca [{ dok_Id, dok_NrPelny, ruchId }], [] (brak) albo
// { blad } gdy GT SQL niedostepny - NIGDY nie rzuca (wywolujacy decyduje).
//
// To tylko PRZESIEW po stronie GT (tanie, indeksowalne warunki). O tym, czy kandydat naprawde
// zastepuje nasz ruch, decyduje services/ruchy-kolejka.js na danych z SQLite - tam sprawdzamy
// kierunek, status i okno czasowe. Podzial jest celowy: regula "co jest duplikatem" ma byc
// testowalna bez bazy GT.
//
// dok_MagId to magazyn ZRODLOWY dokumentu MM (magazyn docelowy nie ma wlasnej kolumny w
// dok__Dokument - kierunek domykamy przez powiazany ruch WMS). dok_DataWyst jest data bez
// godziny, wiec bierzemy od DNIA ruchu z doba zapasu (data_ruchu jest w UTC, dokument
// dostaje date scienna) - precyzyjne okno liczymy i tak na czasach ruchow z SQLite.
async function znajdzPowtorzeniaMM({ ruchId, artykulGtId, magZrodloId, ilosc, dataRuchu }) {
  const odDnia = new Date(String(dataRuchu).replace(' ', 'T') + 'Z');
  if (isNaN(odDnia.getTime())) return [];
  odDnia.setUTCDate(odDnia.getUTCDate() - 1);
  try {
    const { recordset } = await query(
      `SELECT TOP 20 d.dok_Id, d.dok_NrPelny, d.dok_Uwagi
       FROM dok__Dokument d
       WHERE d.dok_Typ = @typ AND d.dok_MagId = @mag AND d.dok_DataWyst >= @odDnia
         AND d.dok_Uwagi LIKE @wzorzecNasz AND d.dok_Uwagi NOT LIKE @wzorzecWlasny
         AND EXISTS (SELECT 1 FROM dok_Pozycja p
                     WHERE p.ob_DokMagId = d.dok_Id AND p.ob_TowId = @tw AND p.ob_Ilosc = @ilosc)
       ORDER BY d.dok_Id DESC`,
      {
        typ: MM_TYP,
        mag: Number(magZrodloId),
        tw: Number(artykulGtId),
        ilosc: Number(ilosc),
        odDnia: odDnia.toISOString().slice(0, 10),
        wzorzecNasz: `${KLUCZ_PREFIX}%`,
        wzorzecWlasny: `${kluczRuchu(ruchId)} |%`,
      }
    );
    return recordset
      .map((r) => ({ dok_Id: r.dok_Id, dok_NrPelny: r.dok_NrPelny, ruchId: idRuchuZUwag(r.dok_Uwagi) }))
      .filter((r) => r.ruchId && r.ruchId !== Number(ruchId));
  } catch (err) {
    return { blad: err.message };
  }
}

// Namierza dokument MM po numerze pelnym + tw_Id. Zwraca { dok_Id, ilosc } (najnowszy,
// gdy numer sie powtarza) albo null (brak), albo { blad } gdy GT SQL niedostepny.
// NIGDY nie rzuca - wywolujacy decyduje co zrobic (numer i tak juz mamy).
async function znajdzMM(nrPelny, twId) {
  try {
    const { recordset } = await query(
      `SELECT d.dok_Id, SUM(p.ob_Ilosc) AS ilosc
       FROM dok__Dokument d
       JOIN dok_Pozycja p ON p.ob_DokMagId = d.dok_Id
       WHERE d.dok_NrPelny = @nr AND p.ob_TowId = @tw
       GROUP BY d.dok_Id
       ORDER BY d.dok_Id DESC`,
      { nr: nrPelny, tw: Number(twId) }
    );
    if (!recordset.length) return null;
    return { dok_Id: recordset[0].dok_Id, ilosc: Number(recordset[0].ilosc) };
  } catch (err) {
    return { blad: err.message };
  }
}

// Otwarte ZK (zamowienia klienta) rezerwujace dany towar na K4. Rezerwacja GT
// (tw_Stan.st_StanRez) na K4 = suma pozycji otwartych ZK (dok_Typ=16,
// dok_Status=7) na tym magazynie - potwierdzone na zywej bazie: suma pozycji =
// st_StanRez. Ten sam wzorzec co uzupelnienia.js/kanaly.js, tylko per jeden
// towar i ze zwrotem numerow dokumentow (do podgladu "z czego wynika rezerwacja").
//
// ob_TowId = @tow odsiewa pozycje bez towaru (uslugi/notatki maja ob_TowId NULL).
// SUM(ob_Ilosc) per dokument - ten sam towar moze byc w kilku liniach jednego ZK.
// Sort: najnowsze na gorze (data wystawienia malejaco).
//
// dok_NrPelny (np. "ZK 15123/2026") to stabilny numer dokumentu; dok_NrPelnyOryg
// bywa smieciem (reczne ZK maja tam opis typu "NIEZGODNOSCI BRAKI") - dlatego
// oba pola oddajemy, front pokazuje NrPelny jako glowny identyfikator.
//
// Rzuca gdy GT SQL niedostepny - wywolujacy (endpoint) mapuje na 503.
const ZK_TYP = 16;
const ZK_STATUS_OTWARTE = 7;
const MAG_K4 = 4;

async function pobierzZkRezerwujaceK4(twId) {
  const { recordset } = await query(
    `SELECT d.dok_Id, d.dok_NrPelny, d.dok_NrPelnyOryg AS oryg,
            d.dok_DataWyst AS data, SUM(o.ob_Ilosc) AS ilosc
     FROM dok_Pozycja o
     JOIN dok__Dokument d ON d.dok_Id = o.ob_DokHanId
     WHERE d.dok_Typ = @typ AND d.dok_Status = @status
       AND o.ob_TowId = @tow AND o.ob_MagId = @mag
     GROUP BY d.dok_Id, d.dok_NrPelny, d.dok_NrPelnyOryg, d.dok_DataWyst
     ORDER BY d.dok_DataWyst DESC`,
    { typ: ZK_TYP, status: ZK_STATUS_OTWARTE, tow: Number(twId), mag: MAG_K4 }
  );
  return recordset.map((r) => ({
    dok_id: r.dok_Id,
    nr_pelny: r.dok_NrPelny ? String(r.dok_NrPelny).trim() : null,
    oryg: r.oryg ? String(r.oryg).trim() : null,
    data: r.data instanceof Date ? r.data.toISOString().slice(0, 10) : null,
    ilosc: Number(r.ilosc) || 0,
  }));
}

// Nierozlozony towar przyjety na K4 - trzy zrodla, kazde z innym dokumentem w GT:
//   PZ <- FZ  (dok_Typ=1)  = DOSTAWA    - paleta od dostawcy, jedzie w calosci na gore
//   PZ <- KFS (dok_Typ=6)  = ZWROT      - sztuka od klienta, lezy w strefie zwrotow
//   MM z magazynu zewn.    = PRZYWOZKA  - towar przywieziony z MAG/LS, lezy w strefie przywozki
//
// PZ nie oznacza dostawy - rozroznia je dokument ZRODLOWY (dok_DoDokId). Skala na zywej bazie
// (90 dni, mag 4): FZ = 24 dok./168 069 szt. (srednio 715); KFS = 947 dok./1 162 szt.
// (srednio 1,1). Czyli 97% PZ-tow to zwroty, ale 99,3% sztuk to dostawy - dlatego filtr po
// rodzaju dokumentu zrodlowego, a nie po samym PZ.
//
// MM: kierunek czytamy z dok_MagId (ZRODLO) + dok_OdbiorcaId (CEL). To NIE jest kontrahent,
// mimo nazwy - przy MM Subiekt trzyma tam mag_Id magazynu docelowego (potwierdzone na wlasnych
// dokumentach WMS, gdzie kierunek znamy z klucza WMS-RUCH w uwagach; join do kh__Kontrahent
// daje bzdury typu "SPOLEM" - to przypadkowa kolizja id).
//
// Wlasne MM (uwagi zaczynaja sie od WMS-RUCH:) POMIJAMY: przyjecie z MAG/LS przez WMS
// (/ruchy/przyjecie) od razu zapisuje lokalizacje, wiec nie ma czego rozkladac - a wliczone
// psulyby atrybucje kubelka (nie maja zrodlo_dok, wiec wygladalyby na nierozlozone).
//
// Okno liczymy po dacie dokumentu magazynowego (dok_DataWyst = dok_DataMag = data przyjecia),
// a NIE po dacie FZ: faktura bywa starsza od przyjecia (na zywej bazie do 35 dni), bo PZ
// powstaje dopiero przy wywolaniu dostawy. Dokument zrodlowy daje wylacznie podpis.
//
// Kontrahent TYLKO przy dostawie: tam to firma (kh_Symbol, np. "YIWUCHI"). Przy zwrocie
// kontrahentem jest KLIENT DETALICZNY - czyli dane osobowe osoby prywatnej, bezuzyteczne
// dla magazyniera. Zwrot podpisujemy samym numerem KFS, ktory wystarcza do presledzenia.
//
// Rzuca, gdy GT SQL niedostepny - wywolujacy decyduje (dolaczDaneGt tlumi i oddaje payload
// bez dostaw, bo brak GT nie moze blokowac podstawowych funkcji WMS).
const PZ_TYP = 10;
const FZ_TYP = 1;
const KFS_TYP = 6;
const MM_TYP = 9;
const PW_TYP = 12;   // Przyjecie Wewnetrzne - przychod bez dokumentu zrodlowego (korekta, inwentura)
// Automatyczna kompletacja zestawow tez wystawia PW, ale WYLACZNIE na zestawach (rodzaj 8) -
// zmierzone 2026-07-18: 4570 dok automatu, wszystkie rodzaj 8; rodzaj 1 rusza tylko czlowiek.
// Filtr tw_Rodzaj=1 sam ja wycina, ale odrzucamy tez po koncie - obrona przed dniem, w ktorym
// automat zacznie skladac cos rodzaju 1.
const KONTO_KOMPLETACJI = 'Automatyczna Kompletacja';

// ROZMONTOWANIE ZESTAWU (zweryfikowane na RW/PW 2284/2026, baza Kajtek Idea):
//   RW (typ 13) na zestaw rodzaj 8  +  PW (typ 12) na skladniki rodzaj 1, oba na K4,
//   wzajemnie zlinkowane przez dok_DoDokId. Pozycje OBU przez ob_DokMagId (nie HanId!).
// UWAGA: RW to typ 13, NIE 11 - typ 11 to WZ (zmierzone na calej bazie).
const RW_TYP = 13;
const TW_RODZAJ_ZESTAW = 8;

// Dwa rozne okna, bo to dwa rozne zjawiska:
//   DOSTAWA (24 dok./kwartal, srednio 715 szt.) - duza i rzadka, potrafi poczekac dzien-dwa
//     na rozlozenie, a data FZ bywa starsza od przyjecia nawet o 35 dni -> szerokie okno.
//   ZWROT / PRZYWOZKA (947 + 141 dok./kwartal, srednio 1-2 szt.) - drobne i codzienne,
//     odnoszone na regal tego samego dnia. Przy oknie 90 dni kazdy deficyt sciagalby na ekran
//     zwroty sprzed trzech miesiecy (dawno odlozone, bo pula jest WYLICZANA - dokument
//     rozlozony przed wdrozeniem tej funkcji nie ma ruchu, wiec wygladalby na nierozlozony).
//     Krotkie okno tnie ten falszywy alarm i zalew ekranu na starcie.
const OKNO_DOSTAWY_DNI = 90;
const OKNO_ZWROTY_PRZYWOZKI_DNI = Number(process.env.WMS_OKNO_DROBNICA_DNI) || 14;
// Okno, w ktorym szukamy KFS na ROZMONTOWANYM zestawie - decyduje, czy skladniki leza na
// WOZKU ZWROTOW (zadanie do rozwiezienia) czy zostaly w obrebie K4. To samo okno co zwroty.
const OKNO_ROZMONTOWANIE_KFS_DNI = OKNO_ZWROTY_PRZYWOZKI_DNI;

// DATA ODCIECIA - dokumenty starsze NIE licza sie do stref. Ustaw na dzien wdrozenia
// (WMS_DOKUMENTY_OD w .env).
//
// Po co: przed wdrozeniem palety byly rozkladane POZA nowym obiegiem - albo MM-em w Subiekcie,
// albo DWUKROKIEM (/ruchy/lok przypisuje cala dostawe na lokalizacje -> /ruchy/mm wywozi ja na
// gore). Zaden z tych ruchow nie ma podpisu dokumentem (ruchy.zrodlo_dok), wiec dla naszego
// rachunku takie dostawy wygladaja na NIEROZLOZONE - a po zmianie na cap stanem zjadalyby caly
// stan K4 i wypychaly polke do zera. Pomiar na zywej OKITRADE (17.07.2026): 189 z 231 pozycji
// dostaw (82%) pokazaloby sie jako widmo - wiersz "Rozloz 94 000 szt." przy 2 825 na magazynie.
//
// Dlaczego zwykla data, a nie sprytniejszy mechanizm: te dostawy sa NIEROZSTRZYGALNE - nie mamy
// po nich sladu i miec nie bedziemy. A po wdrozeniu zrodlo widm zamyka sie STRUKTURALNIE:
// /ruchy/rozloz podpisuje ruch dokumentem, a regula "cala ilosc bez wDrodze" w /ruchy/lok
// blokuje dwukrok. To brak drogi, nie kwestia dyscypliny. (Rozwazany wariant "licz wywozke
// zrobiona Subiektem" upadl: widma robi nasz wlasny WMS, a liczenie wszystkich MM z GT
// podwojnie liczyloby rozlozenia przez /rozloz - maja i dokument w GT, i zrodlo_dok.)
//
// KOSZT, przyjety swiadomie: ~8 palet przyjetych tuz przed wdrozeniem jest naprawde otwartych
// i straci wiersz "Rozloz" - wpadna do "do sprawdzenia" i magazynier obsluzy je przez "Dalej".
//
// STALA WYGASA: okno dostaw to 90 dni, wiec ~90 dni po wdrozeniu nie ma juz dokumentow
// starszych od odciecia i te linie mozna usunac razem z warunkiem w zapytaniach.
//
// DOMYSLNIE BRAK ODCIECIA - i to jest swiadomy wybor miedzy dwoma zlymi domyslnymi:
//   brak odciecia   -> pokaza sie widma (paleta 94 000 szt., ktorej nie ma). ZLE, ale GLOSNE:
//                      widac je na pierwszym ekranie i od razu wiadomo, ze trzeba ustawic date.
//   odciecie "na oko"-> gdy trafi w przyszlosc, KAZDY dokument jest od niego starszy i
//                      WSZYSTKIE listy sa puste. To jest cicha porazka: system wyglada na
//                      dzialajacy, tylko "nic nie przychodzi" - i nikt nie wie dlaczego.
// Pierwsza wersja miala tu na sztywno '2026-07-18' (jutro wzgledem dnia pisania) i dokladnie
// to zrobila: user dodal FZ, MM i KFS, a w WMS nie pojawilo sie nic.
const DOKUMENTY_OD = process.env.WMS_DOKUMENTY_OD ? new Date(process.env.WMS_DOKUMENTY_OD) : null;

// WYJATKI: konkretne dokumenty magazynowe (numery jak w GT: "PZ 3123/2026", po przecinku),
// ktore liczymy do stref BEZ WZGLEDU na date - i odciecie, i okno rodzaju.
//
// Po co osobna lista zamiast cofniecia daty: odciecie jest TEPE - cofniecie go o jeden dzien
// wpuszcza wszystko z tego dnia, a tam siedza wlasnie widma, przed ktorymi ma chronic. Realny
// przypadek (11.08.2026): FZ 156/K4/2026 od CPATRADING = PZ 3123/2026 z 01.07, czyli 18 dni
// przed odcieciem - 20 z 29 SKU tej palety do dzis nie ma lokalizacji w WMS i stoi na K4.
// Cofniecie odciecia na 01.07 wpuscilo by razem z nia FZ 158 i FZ 159 (33 tys. szt.), dawno
// rozlozone poza WMS-em - czyli dokladnie te widma. Wyjatek jest waski i nazwany po numerze.
//
// SPRZATANIE: wpis zostaje az czlowiek go usunie - dokument rozlozony schodzi z ekranow sam
// (pula jest capowana nieprzypisanym stanem K4, wiec po rozlozeniu daje zero), ale nie zaszkodzi
// wyczyscic .env po fakcie. Numer nieistniejacy w GT jest bezkarny: nic nie dopasuje.
const DOKUMENTY_WYJATKI = (process.env.WMS_DOKUMENTY_WYJATKI || '')
  .split(',').map((s) => s.trim()).filter(Boolean);

// Zla konfiguracja tej stalej wygasza cala funkcje, wiec musi krzyczec przy starcie - inaczej
// objawem jest "puste listy" bez zadnej wskazowki, co je opustoszylo.
(function ostrzezOKonfiguracji() {
  const kiedy = new Date().toISOString().slice(0, 19).replace('T', ' ');
  // Wyjatek omija odciecie, wiec nie moze byc cichy - inaczej za pol roku nikt nie bedzie
  // wiedzial, czemu jedna stara paleta uparcie wisi na liscie.
  if (DOKUMENTY_WYJATKI.length) {
    console.log(`${kiedy} [gt-dokumenty] INFO: WMS_DOKUMENTY_WYJATKI - dokumenty liczone mimo `
      + `daty: ${DOKUMENTY_WYJATKI.join(', ')}`);
  }
  if (!DOKUMENTY_OD) {
    console.log(`${kiedy} [gt-dokumenty] INFO: WMS_DOKUMENTY_OD nie ustawione - brak odciecia. `
      + 'Dostawy rozlozone przed wdrozeniem (MM w Subiekcie / dwukrok /lok+/mm) pokaza sie jako '
      + 'widma. Ustaw na dzien wdrozenia w .env, gdy bedziesz wdrazal.');
    return;
  }
  if (Number.isNaN(DOKUMENTY_OD.getTime())) {
    console.error(`${kiedy} [gt-dokumenty] BLAD: WMS_DOKUMENTY_OD="${process.env.WMS_DOKUMENTY_OD}" `
      + 'to nie jest data. Oczekiwany format: RRRR-MM-DD.');
    return;
  }
  if (DOKUMENTY_OD > new Date()) {
    console.error(`${kiedy} [gt-dokumenty] BLAD: WMS_DOKUMENTY_OD=${DOKUMENTY_OD.toISOString().slice(0, 10)} `
      + 'jest W PRZYSZLOSCI - kazdy dokument jest od niego starszy, wiec dostawy, zwroty '
      + 'i przywozki BEDA PUSTE. Ustaw date wdrozenia (przeszla).');
  }
})();

// Poczatek okna = pozniejsza z dwoch dat: okno rodzaju albo data odciecia (gdy ustawiona).
function odKiedy(dni) {
  const zOkna = new Date(Date.now() - dni * 24 * 60 * 60 * 1000);
  if (!DOKUMENTY_OD || Number.isNaN(DOKUMENTY_OD.getTime())) return zOkna;
  return zOkna > DOKUMENTY_OD ? zOkna : DOKUMENTY_OD;
}

// "Dokument miesci sie w oknie ALBO jest na liscie wyjatkow" - jedno miejsce, bo warunek daty
// musi byc IDENTYCZNY w zapytaniu o kandydatow i w zapytaniu o kubelki (patrz komentarz przy
// pobierzDostawyK4): rozjazd daje kandydata, dla ktorego rozbicie nie znajduje dokumentu.
// `warunekDaty` bywa CASE-em (okno zalezne od typu zrodla), stad gotowe wyrazenie SQL zamiast
// nazwy parametru. `alias` to alias dokumentu MAGAZYNOWEGO (PZ/PW/MM) - wyjatki nazywaja
// dokument magazynowy, nie zrodlowy (numer FZ nie wystarczy: jedna FZ moze miec kilka PZ).
function zWyjatkami(warunekDaty, alias, parametry) {
  if (!DOKUMENTY_WYJATKI.length) return warunekDaty;
  const placeholders = DOKUMENTY_WYJATKI.map((nr, i) => {
    parametry[`wyj${i}`] = nr;
    return `@wyj${i}`;
  }).join(', ');
  return `(${warunekDaty} OR ${alias}.dok_NrPelny IN (${placeholders}))`;
}

// "Ta przywozka nie jest korekta stanu" - MM na K4, ktoremu TEGO SAMEGO DNIA odpowiada RW z K4
// na ten sam towar i te sama ilosc, to wyrownanie stanow w papierach, nie przyjazd towaru.
// FPHFX93-JGF95 (29.09): MM 98/2026 BRK -> K4 8 szt. "wyrownanie stanow z hdy64" + RW 13943
// 8 szt. "wyrownanie stanow". Rozbicie nie odejmuje rozchodow od dokumentow (zejscie bierze
// polka), wiec RW zbilo stan do 1 szt. lezacej NA POLCE, a ta sztuka trafila do kubelka
// przywozki: wiersz "Rozloz 1" wracal po kazdym rozlozeniu, a +StP1 wisialo w tw_Pole1.
//
// Tylko RW BEZ dok_DoDokId i nie z montazu WMS (przycisk „Zmontuj z K4”: RW skladnikow bez
// powiazania, bo Sfera nie pozwala go ustawic - rozpoznajemy po kluczu "WMS-MONTAZ:" w uwagach).
// RW powiazane z PW to kompletacja zestawu (MAG -> K4 i od razu do
// zestawu, 6 takich par od 19.07) - swiadomie zostawione na pozniej (decyzja usera 2026-10-06).
// Ilosc co do sztuki: czesciowe RW to juz inna historia (np. czesc przyjechala uszkodzona).
// `alias`/`aliasPoz` - dokument MM i jego pozycja w zapytaniu wolajacym. Jedno miejsce, bo
// warunek musi byc IDENTYCZNY w zapytaniu o kandydatow i o kubelki (patrz zWyjatkami).
function bezKorektyRw(alias, aliasPoz, parametry) {
  parametry.korRwTyp = RW_TYP;
  parametry.korMag = MAG_K4;
  return `NOT EXISTS (
        SELECT 1 FROM dok__Dokument rw
        JOIN dok_Pozycja rp ON rp.ob_DokMagId = rw.dok_Id
        WHERE rw.dok_Typ = @korRwTyp AND rw.dok_MagId = @korMag AND rw.dok_DoDokId IS NULL
          AND rw.dok_Uwagi NOT LIKE 'WMS-MONTAZ:%'
          AND rw.dok_DataWyst = ${alias}.dok_DataWyst AND rp.ob_TowId = ${aliasPoz}.ob_TowId
        HAVING SUM(rp.ob_Ilosc) = ${aliasPoz}.ob_Ilosc)`;
}

// Zapytanie ODWROTNE do pobierzDostawyK4: tam pytamy "co przyszlo na TE towary", tu "ktore
// towary maja w ogole zwrot na K4". Potrzebne do listy zwrotow, ktora nie zna z gory zbioru
// SKU (karta produktu zna - stad tamten kierunek).
//
// Zwraca sam ZBIOR KANDYDATOW (tw_Id + dane towaru do wyswietlenia), a NIE ilosci do rozlozenia.
// Ile realnie zostalo, liczy dopiero rozbijStanK4 na stanie GT - jedno zrodlo prawdy dla
// karty produktu i listy. Druga implementacja licznika rozjechalaby oba ekrany.
//
// tw_Rodzaj = 1: tylko towary (wycina zestawy/komplety rodzaju 8 i uslugi) - ten sam filtr,
// co w sciezce "Ostatnie sztuki", z tego samego powodu: zestaw nie ma fizycznego stanu na polce.
const TW_RODZAJ_TOWAR = 1;

// zrodloTyp: KFS_TYP = zwroty (okno krotkie), FZ_TYP = dostawy (okno dlugie). Okno idzie w parze
// z typem, bo to dwa rozne zjawiska - patrz komentarz przy OKNO_* wyzej.
async function pobierzTowaryZeZrodlemK4(zrodloTyp) {
  const od = odKiedy(zrodloTyp === FZ_TYP ? OKNO_DOSTAWY_DNI : OKNO_ZWROTY_PRZYWOZKI_DNI);
  const parametry = { pzTyp: PZ_TYP, zrodloTyp, mag: MAG_K4, od, rodzaj: TW_RODZAJ_TOWAR };
  const { recordset } = await query(`
    SELECT DISTINCT o.ob_TowId AS tw_id, t.tw_Symbol AS symbol, t.tw_Nazwa AS nazwa,
           t.tw_PodstKodKresk AS ean, t.tw_Pole1 AS lok_gt
    FROM dok__Dokument pz
    JOIN dok_Pozycja o ON o.ob_DokMagId = pz.dok_Id
    JOIN dok__Dokument zr ON zr.dok_Id = pz.dok_DoDokId AND zr.dok_Typ = @zrodloTyp
    JOIN tw__Towar t ON t.tw_Id = o.ob_TowId AND t.tw_Rodzaj = @rodzaj
    WHERE pz.dok_Typ = @pzTyp AND o.ob_MagId = @mag
      AND ${zWyjatkami('pz.dok_DataWyst >= @od', 'pz', parametry)}
  `, parametry);

  return recordset.map((r) => ({
    artykul_gt_id: String(r.tw_id),
    symbol: r.symbol ? String(r.symbol).trim() : null,
    nazwa: r.nazwa ? String(r.nazwa).trim() : null,
    // EAN z GT, nie z kopii WMS: stany_lokalizacji.artykul_ean bywa puste (wypelnia sie
    // dopiero przy ruchu), a na Zebrze skanuje sie kod kreskowy, nie symbol
    ean: r.ean ? String(r.ean).trim() : null,
    // podpowiedz miejsca na polce, gdy WMS nie zna lokalizacji tego SKU
    lok_gt: r.lok_gt ? String(r.lok_gt).trim() : null,
  }));
}

const pobierzTowaryZDostawamiK4 = () => pobierzTowaryZeZrodlemK4(FZ_TYP);

// Fragment SQL rozpoznajacy ROZMONTOWANIE: PW --dok_DoDokId--> RW(13) z pozycja rodzaju 8.
// Uzywany w dwoch miejscach (klasyfikacja + kandydaci), wiec jeden tekst - inaczej rozjadą sie
// warunki i kandydat nie mialby dokumentu w rozbiciu (albo odwrotnie).
const ROZMONTOWANIE_JOIN = `
  JOIN dok__Dokument rw ON rw.dok_Id = pw.dok_DoDokId AND rw.dok_Typ = @rwTyp
  CROSS APPLY (
    SELECT TOP 1 zt.tw_Id AS zestaw_id, zt.tw_Symbol AS zestaw_symbol
    FROM dok_Pozycja rwp
    JOIN tw__Towar zt ON zt.tw_Id = rwp.ob_TowId AND zt.tw_Rodzaj = @rodzajZestaw
    WHERE rwp.ob_DokMagId = rw.dok_Id
  ) zest`;

// Czy rozmontowany zestaw wrocil na KFS tuz przed rozmontowaniem = skladniki sa na WOZKU
// ZWROTOW. KFS to dokument HANDLOWY -> pozycje przez ob_DokHanId (nie MagId!).
const ROZMONTOWANIE_Z_ZWROTU = `
  EXISTS (
    SELECT 1 FROM dok__Dokument kfs
    JOIN dok_Pozycja kp ON kp.ob_DokHanId = kfs.dok_Id
    WHERE kfs.dok_Typ = @kfsTyp AND kp.ob_TowId = zest.zestaw_id
      AND kfs.dok_DataWyst >= DATEADD(day, -@oknoKfs, pw.dok_DataWyst)
      AND kfs.dok_DataWyst <= pw.dok_DataWyst
  )`;

// przydzielZwroty (PRZYDZIAL ILOSCIOWY zwrotow do rozmontowan) mieszka teraz w rozbicie-stanu -
// czysta funkcja, testowana bez GT/SQLite. Tu jest importowana (patrz gora pliku). Wywolania
// wstrzykuja realne okno KFS jako 3. argument (OKNO_ROZMONTOWANIE_KFS_DNI).

// Wczytuje WSZYSTKIE rozmontowania podanych zestawow + ich zwroty i robi przydzial.
// Zwraca Map<pw_nr, { zestaw_id, zestaw_symbol, data, zestawow, z_zwrotu }>.
//
// Czemu wszystkie, a nie tylko te "widoczne": przydzial musi dac ten sam wynik niezaleznie od
// tego, czyj ekran o niego pyta. Liczac tylko po widocznych, ten sam PW raz bylby zwrotem,
// a raz nie. Stad tez margines czasowy - rozmontowanie sprzed `od` tez zuzylo swoja sztuke.
async function przydzielDlaZestawow(zestawIds, od) {
  const wynik = new Map();
  if (!zestawIds.length) return wynik;

  const oknoMs = OKNO_ROZMONTOWANIE_KFS_DNI * 24 * 3600 * 1000;
  const odRozm = new Date(od.getTime() - oknoMs);       // rozmontowania, ktore juz zjadly pule
  const odZwrot = new Date(od.getTime() - 2 * oknoMs);  // zwroty widziane przez tamte

  const parametry = { pwTyp: PW_TYP, rwTyp: RW_TYP, kfsTyp: KFS_TYP, mag: MAG_K4,
    rodzajZestaw: TW_RODZAJ_ZESTAW, odRozm, odZwrot };
  const inZest = zestawIds.map((id, i) => { parametry[`z${i}`] = Number(id); return `@z${i}`; }).join(', ');

  const [rozm, zwr] = await Promise.all([
    query(`
      SELECT pw.dok_NrPelny AS pw_nr, pw.dok_DataWyst AS data,
             zest.zestaw_id, zest.zestaw_symbol, SUM(rwp2.ob_Ilosc) AS zestawow
      FROM dok__Dokument pw
      ${ROZMONTOWANIE_JOIN}
      JOIN dok_Pozycja rwp2 ON rwp2.ob_DokMagId = rw.dok_Id AND rwp2.ob_TowId = zest.zestaw_id
      WHERE pw.dok_Typ = @pwTyp AND pw.dok_DataWyst >= @odRozm
        AND zest.zestaw_id IN (${inZest})
      GROUP BY pw.dok_NrPelny, pw.dok_DataWyst, zest.zestaw_id, zest.zestaw_symbol
    `, parametry),
    query(`
      SELECT kp.ob_TowId AS zestaw_id, kfs.dok_DataWyst AS data, SUM(kp.ob_Ilosc) AS ilosc
      FROM dok__Dokument kfs
      JOIN dok_Pozycja kp ON kp.ob_DokHanId = kfs.dok_Id
      WHERE kfs.dok_Typ = @kfsTyp AND kfs.dok_DataWyst >= @odZwrot
        AND kp.ob_TowId IN (${inZest})
      GROUP BY kp.ob_TowId, kfs.dok_DataWyst
    `, parametry),
  ]);

  const przydzielone = przydzielZwroty(
    rozm.recordset.map((r) => ({
      pw_nr: String(r.pw_nr).trim(), data: r.data, zestaw_id: r.zestaw_id,
      zestaw_symbol: r.zestaw_symbol ? String(r.zestaw_symbol).trim() : null,
      zestawow: Number(r.zestawow) || 0,
    })),
    zwr.recordset.map((z) => ({ zestaw_id: z.zestaw_id, data: z.data, ilosc: Number(z.ilosc) || 0 })),
    OKNO_ROZMONTOWANIE_KFS_DNI,
  );
  for (const r of przydzielone) wynik.set(r.pw_nr, r);
  return wynik;
}

// Klasyfikuje PW-ki rozmontowaniowe dla podanych towarow. Zwraca
// Map<`${twId}|${pwNr}`, { zestaw_symbol, z_zwrotu }>. Bez wpisu = PW to NIE rozmontowanie.
async function pobierzRozmontowaniaK4(twIds, od) {
  const wynik = new Map();
  if (!twIds || twIds.length === 0) return wynik;

  // 1) ktore PW (rozmontowania z Subiekta, powiazane z RW) dotykaja tych towarow i jakich zestawow dotycza
  const pary = [];
  const zestawIds = new Set();
  await Promise.all(naCzesci([...new Set(twIds.map(String))], 1000).map(async (paczka) => {
    const parametry = { pwTyp: PW_TYP, rwTyp: RW_TYP, mag: MAG_K4, rodzajZestaw: TW_RODZAJ_ZESTAW, od };
    const placeholders = paczka.map((id, i) => { parametry[`t${i}`] = Number(id); return `@t${i}`; }).join(', ');
    const { recordset } = await query(`
      SELECT DISTINCT o.ob_TowId AS tw_id, pw.dok_NrPelny AS pw_nr, zest.zestaw_id
      FROM dok__Dokument pw
      ${ROZMONTOWANIE_JOIN}
      JOIN dok_Pozycja o ON o.ob_DokMagId = pw.dok_Id
      WHERE pw.dok_Typ = @pwTyp AND o.ob_MagId = @mag
        AND pw.dok_DataWyst >= @od AND o.ob_TowId IN (${placeholders})
    `, parametry);
    for (const r of recordset) {
      pary.push({ tw_id: r.tw_id, pw_nr: String(r.pw_nr).trim() });
      zestawIds.add(r.zestaw_id);
    }
  }));

  // 2) przydzial liczony po CALYM obrazie tych zestawow
  if (pary.length) {
    const przydzial = await przydzielDlaZestawow([...zestawIds], od);
    for (const p of pary) {
      const r = przydzial.get(p.pw_nr);
      if (r) wynik.set(`${p.tw_id}|${p.pw_nr}`, { zestaw_symbol: r.zestaw_symbol, z_zwrotu: r.z_zwrotu });
    }
  }

  // 3) rozmontowania zestawow ZE ZWROTU zrobione z karty zwrotu Allegro (most: RW zestawu -> PW skladnikow).
  // Sfera nie ustawia dok_DoDokId, wiec ROZMONTOWANIE_JOIN ich nie widzi - rozpoznajemy je po kluczu w uwagach.
  // Zawsze "ze zwrotu": WMS robi je wylacznie dla zestawu, ktory wrocil na KFS i ma isc na wozek.
  for (const p of await pwRozmontowanZwrotow(twIds, od)) {
    wynik.set(`${p.tw_id}|${p.pw_nr}`, { zestaw_symbol: null, z_zwrotu: true });
  }
  return wynik;
}

// PW skladnikow z rozmontowania zwrotu przez WMS (klucz PREFIKS_ROZMONTOWANIA w uwagach). twIds = null -> wszystkie.
async function pwRozmontowanZwrotow(twIds, od) {
  const ids = twIds ? [...new Set(twIds.map(String))] : [null];
  const wynik = [];
  await Promise.all(naCzesci(ids, 1000).map(async (paczka) => {
    const parametry = { pwTyp: PW_TYP, mag: MAG_K4, od, klucz: `${PREFIKS_ROZMONTOWANIA}%`, rodzaj: TW_RODZAJ_TOWAR };
    const filtr = twIds
      ? `AND o.ob_TowId IN (${paczka.map((id, i) => { parametry[`t${i}`] = Number(id); return `@t${i}`; }).join(', ')})`
      : '';
    const { recordset } = await query(`
      SELECT DISTINCT o.ob_TowId AS tw_id, pw.dok_NrPelny AS pw_nr, t.tw_Symbol AS symbol, t.tw_Nazwa AS nazwa,
             t.tw_PodstKodKresk AS ean, t.tw_Pole1 AS lok_gt
      FROM dok__Dokument pw
      JOIN dok_Pozycja o ON o.ob_DokMagId = pw.dok_Id
      JOIN tw__Towar t ON t.tw_Id = o.ob_TowId AND t.tw_Rodzaj = @rodzaj
      WHERE pw.dok_Typ = @pwTyp AND o.ob_MagId = @mag AND pw.dok_DataWyst >= @od
        AND pw.dok_Uwagi LIKE @klucz ${filtr}
    `, parametry);
    for (const r of recordset) wynik.push({ ...r, pw_nr: String(r.pw_nr).trim() });
  }));
  return wynik;
}

// Skladniki z rozmontowan "ZE STANU" (zestaw NIE wrocil na KFS) od podanej daty - wejscie dla
// auto-dopisu do polki. Nie znamy z gory zbioru towarow, wiec to zapytanie odwrotne.
// UWAGA: wywolujacy MUSI podac date odciecia (dzien wdrozenia) - rozmontowania sa w GT od 2019 r.
// i bez odciecia auto-dopis wrzucilby na polki ponad 150 tys. sztuk historycznych.
async function pobierzRozmontowaniaZeStanuOd(od) {
  if (!od) throw new Error('pobierzRozmontowaniaZeStanuOd wymaga daty odciecia');

  // Wszystkie skladniki rozmontowan od odciecia - bez klasyfikacji, ta idzie z przydzialu nizej
  // (ten sam rachunek, co widzi ekran; osobny warunek SQL rozjechalby job z lista).
  const { recordset } = await query(`
    SELECT o.ob_TowId AS tw_id, t.tw_Symbol AS symbol, t.tw_Nazwa AS nazwa,
           t.tw_PodstKodKresk AS ean, pw.dok_NrPelny AS pw_nr, pw.dok_Id AS pw_id, pw.dok_DataWyst AS data,
           zest.zestaw_id, zest.zestaw_symbol, SUM(o.ob_Ilosc) AS ilosc
    FROM dok__Dokument pw
    ${ROZMONTOWANIE_JOIN}
    JOIN dok_Pozycja o ON o.ob_DokMagId = pw.dok_Id
    JOIN tw__Towar t ON t.tw_Id = o.ob_TowId AND t.tw_Rodzaj = @rodzaj
    WHERE pw.dok_Typ = @pwTyp AND o.ob_MagId = @mag AND pw.dok_DataWyst >= @od
    GROUP BY o.ob_TowId, t.tw_Symbol, t.tw_Nazwa, t.tw_PodstKodKresk,
             pw.dok_NrPelny, pw.dok_Id, pw.dok_DataWyst, zest.zestaw_id, zest.zestaw_symbol
    ORDER BY pw.dok_DataWyst
  `, { pwTyp: PW_TYP, rwTyp: RW_TYP, mag: MAG_K4, od,
       rodzaj: TW_RODZAJ_TOWAR, rodzajZestaw: TW_RODZAJ_ZESTAW });
  if (recordset.length === 0) return [];

  const przydzial = await przydzielDlaZestawow([...new Set(recordset.map((r) => r.zestaw_id))], od);

  return recordset
    .filter((r) => przydzial.get(String(r.pw_nr).trim())?.z_zwrotu === false)
    .map((r) => ({
      artykul_gt_id: String(r.tw_id),
      symbol: r.symbol ? String(r.symbol).trim() : null,
      nazwa: r.nazwa ? String(r.nazwa).trim() : null,
      ean: r.ean ? String(r.ean).trim() : null,
      pw_nr: String(r.pw_nr).trim(),
      pw_id: r.pw_id != null ? Number(r.pw_id) : null,
      zestaw_symbol: r.zestaw_symbol ? String(r.zestaw_symbol).trim() : null,
      data: r.data instanceof Date ? r.data.toISOString().slice(0, 10) : null,
      ilosc: Number(r.ilosc) || 0,
    }));
}

// Kandydaci ZWROTOW = zwykle zwroty (PZ<-KFS) + skladniki z rozmontowania zwroconego zestawu.
// Te drugie maja PW, nie PZ, wiec same by tu nie trafily - a fizycznie leza na wozku zwrotow
// i wymagaja rozwiezienia dokladnie tak samo jak kazdy inny zwrot.
//
// UWAGA: tu zostaje permisywny EXISTS (czy zestaw ma jakikolwiek KFS w oknie), a nie przydzial
// ilosciowy z przydzielZwroty. To CELOWE i bezpieczne: kandydaci to tylko wstepne sito, a
// o zawartosci kubelka decyduje pobierzDostawyK4 (juz z przydzialem). EXISTS jest szerszy, wiec
// kandydaci sa NADZBIOREM - SKU bez wpisu w kubelku po prostu nie wygeneruje wiersza. Zwezenie
// tego warunku do przydzialu wymagaloby liczenia go dwa razy, a pomylka w druga strone (sito
// wezsze niz kubelek) UKRYLABY zwroty. Nie "naprawiac" bez przeczytania tego akapitu.
async function pobierzTowaryZeZwrotamiK4() {
  const od = odKiedy(OKNO_ZWROTY_PRZYWOZKI_DNI);
  const [zwykle, zRozmontowan] = await Promise.all([
    pobierzTowaryZeZrodlemK4(KFS_TYP),
    (async () => {
      const { recordset } = await query(`
        SELECT DISTINCT o.ob_TowId AS tw_id, t.tw_Symbol AS symbol, t.tw_Nazwa AS nazwa,
               t.tw_PodstKodKresk AS ean, t.tw_Pole1 AS lok_gt
        FROM dok__Dokument pw
        ${ROZMONTOWANIE_JOIN}
        JOIN dok_Pozycja o ON o.ob_DokMagId = pw.dok_Id
        JOIN tw__Towar t ON t.tw_Id = o.ob_TowId AND t.tw_Rodzaj = @rodzaj
        WHERE pw.dok_Typ = @pwTyp AND o.ob_MagId = @mag AND pw.dok_DataWyst >= @od
          AND ${ROZMONTOWANIE_Z_ZWROTU}
      `, { pwTyp: PW_TYP, rwTyp: RW_TYP, kfsTyp: KFS_TYP, mag: MAG_K4, od,
           rodzaj: TW_RODZAJ_TOWAR, rodzajZestaw: TW_RODZAJ_ZESTAW, oknoKfs: OKNO_ROZMONTOWANIE_KFS_DNI });
      return recordset.map((r) => ({
        artykul_gt_id: String(r.tw_id),
        symbol: r.symbol ? String(r.symbol).trim() : null,
        nazwa: r.nazwa ? String(r.nazwa).trim() : null,
        ean: r.ean ? String(r.ean).trim() : null,
        lok_gt: r.lok_gt ? String(r.lok_gt).trim() : null,
      }));
    })(),
  ]);

  // skladniki zestawow rozmontowanych z karty zwrotu Allegro (PW z kluczem - patrz pwRozmontowanZwrotow)
  const zKarty = (await pwRozmontowanZwrotow(null, od)).map((r) => ({
    artykul_gt_id: String(r.tw_id),
    symbol: r.symbol ? String(r.symbol).trim() : null,
    nazwa: r.nazwa ? String(r.nazwa).trim() : null,
    ean: r.ean ? String(r.ean).trim() : null,
    lok_gt: r.lok_gt ? String(r.lok_gt).trim() : null,
  }));

  // dedup po artykule - SKU moze miec i zwykly zwrot, i rozmontowanie
  const poId = new Map();
  for (const k of [...zwykle, ...zRozmontowan, ...zKarty]) if (!poId.has(k.artykul_gt_id)) poId.set(k.artykul_gt_id, k);
  return [...poId.values()];
}

// JEDNA mapa rodzajow stref: rodzaj -> kubelek z rozbijStanK4 + zapytanie odwrotne
// ("ktore SKU maja w ogole taki dokument", gdy nie znamy zbioru z gory).
//
// Po co mapa zamiast trzech wywolan w kazdym konsumencie: nowy rodzaj wypadal juz CZTERY razy
// po cichu (raz z /ruchy/rozloz, raz z reguly "cala ilosc" w /lok, raz z audytu, raz z Historii
// ruchow) - za kazdym razem dlatego, ze ktos skladal liste rodzajow recznie. Dopisujac czwarty
// rodzaj dopisz go TUTAJ, a konsumenci (filtr stref w /produkty, listy) zobacza go sami.
// kandydaci = zapytanie odwrotne ("ktore SKU maja w ogole taki dokument", gdy nie znamy zbioru
// z gory) - siega do GT, wiec zyje tu, nie w rozbicie-stanu. Doklejamy je do kanonicznej listy
// rodzajow (KUBELKI_STREF). Mapa laczy sie PO KUBELKI_STREF, wiec nowy rodzaj dodany tam MUSI
// dostac tu kandydata (inaczej jasny blad przy budowie modulu), a nie zniknie po cichu.
const KANDYDACI_STREF = {
  dostawa:        pobierzTowaryZDostawamiK4,
  zwrot:          pobierzTowaryZeZwrotamiK4,
  przywozka:      pobierzTowaryZPrzywozkamiK4,
  przyjecie_wewn: () => pobierzTowaryZPrzyjeciamiWewnK4(),
};
const RODZAJE_STREF = Object.fromEntries(
  Object.entries(KUBELKI_STREF).map(([rodzaj, kubelek]) => {
    const kandydaci = KANDYDACI_STREF[rodzaj];
    if (!kandydaci) throw new Error(`RODZAJE_STREF: rodzaj "${rodzaj}" bez funkcji kandydaci`);
    return [rodzaj, { kubelek, kandydaci }];
  })
);

// Kandydaci z PRZYJECIA WEWNETRZNEGO: PW (typ 12) na K4, rodzaj 1, NIE z automatu kompletacji.
// To przychod BEZ dokumentu zrodlowego - korekta stanu, inwentura, reczne dolozenie. Sam PW
// jest dokumentem (jak przywozka). Do 2026-07-18 nie lapany, przez co "nieznany przychod" na
// karcie byl anonimowy; teraz ma nazwe i numer PW. Okno drobne (14 dni) - to drobne, czeste
// przyjecia, jak zwroty/przywozki.
async function pobierzTowaryZPrzyjeciamiWewnK4() {
  const od = odKiedy(OKNO_ZWROTY_PRZYWOZKI_DNI);
  const parametry = { pwTyp: PW_TYP, mag: MAG_K4, od, rodzaj: TW_RODZAJ_TOWAR, automat: KONTO_KOMPLETACJI };
  const { recordset } = await query(`
    SELECT DISTINCT o.ob_TowId AS tw_id, t.tw_Symbol AS symbol, t.tw_Nazwa AS nazwa,
           t.tw_PodstKodKresk AS ean, t.tw_Pole1 AS lok_gt
    FROM dok__Dokument dok
    JOIN dok_Pozycja o ON o.ob_DokMagId = dok.dok_Id
    JOIN tw__Towar t ON t.tw_Id = o.ob_TowId AND t.tw_Rodzaj = @rodzaj
    WHERE dok.dok_Typ = @pwTyp AND o.ob_MagId = @mag
      AND ISNULL(dok.dok_Wystawil, '') <> @automat
      AND ${zWyjatkami('dok.dok_DataWyst >= @od', 'dok', parametry)}
  `, parametry);

  return recordset.map((r) => ({
    artykul_gt_id: String(r.tw_id),
    symbol: r.symbol ? String(r.symbol).trim() : null,
    nazwa: r.nazwa ? String(r.nazwa).trim() : null,
    ean: r.ean ? String(r.ean).trim() : null,
    lok_gt: r.lok_gt ? String(r.lok_gt).trim() : null,
  }));
}

// Kandydaci z PRZYWOZKA: MM z magazynu zewnetrznego na K4, wystawione POZA WMS. Osobne
// zapytanie, bo przywozka nie ma dokumentu zrodlowego (dok_DoDokId) - sama jest dokumentem,
// a kierunek czytamy z dok_MagId (zrodlo) + dok_OdbiorcaId (cel). Warunki takie same jak w
// galezi UNION w pobierzDostawyK4 - musza zostac spojne, inaczej lista pokaze kandydata,
// dla ktorego rozbicie nie znajdzie dokumentu (i odwrotnie).
// Przywozki: MM spoza WMS ALBO przywozka wyslana ze strony sklepu (klucz 'WMS-RUCH:PRZYW<nr>-MAG',
// przerzuty-model.grupaPrzywozki). Ta druga przyjezdza na K4 bez polki - ma trafic do strefy przywozek
// i czekac na rozlozenie jak kazda inna, a nie zniknac razem z MM z /ruchy/przyjecie (te od razu na polke).
const OBCE_ALBO_PRZYWOZKA_SKLEPU = "(ISNULL(dok.dok_Uwagi, '') NOT LIKE 'WMS-RUCH:%' OR dok.dok_Uwagi LIKE 'WMS-RUCH:PRZYW%')";

async function pobierzTowaryZPrzywozkamiK4() {
  const od = odKiedy(OKNO_ZWROTY_PRZYWOZKI_DNI);
  const zewnGtIds = MAGAZYNY_ZEWNETRZNE.map((k) => MAGAZYN_GT_ID[k]).filter(Boolean);
  if (!zewnGtIds.length) return [];

  const parametry = { mmTyp: MM_TYP, mag: MAG_K4, od, rodzaj: TW_RODZAJ_TOWAR };
  const zewnPlaceholders = zewnGtIds.map((id, i) => {
    parametry[`z${i}`] = id;
    return `@z${i}`;
  }).join(', ');

  const { recordset } = await query(`
    SELECT DISTINCT o.ob_TowId AS tw_id, t.tw_Symbol AS symbol, t.tw_Nazwa AS nazwa,
           t.tw_PodstKodKresk AS ean, t.tw_Pole1 AS lok_gt
    FROM dok__Dokument dok
    JOIN dok_Pozycja o ON o.ob_DokMagId = dok.dok_Id
    JOIN tw__Towar t ON t.tw_Id = o.ob_TowId AND t.tw_Rodzaj = @rodzaj
    WHERE dok.dok_Typ = @mmTyp AND dok.dok_OdbiorcaId = @mag
      AND dok.dok_MagId IN (${zewnPlaceholders})
      AND ${OBCE_ALBO_PRZYWOZKA_SKLEPU}
      AND ${zWyjatkami('dok.dok_DataWyst >= @od', 'dok', parametry)}
      AND ${bezKorektyRw('dok', 'o', parametry)}
  `, parametry);

  return recordset.map((r) => ({
    artykul_gt_id: String(r.tw_id),
    symbol: r.symbol ? String(r.symbol).trim() : null,
    nazwa: r.nazwa ? String(r.nazwa).trim() : null,
    ean: r.ean ? String(r.ean).trim() : null,
    lok_gt: r.lok_gt ? String(r.lok_gt).trim() : null,
  }));
}

// Historia stanu K4 dla towarow paczki: stan teraz + suma ruchow dzien po dniu od `od`.
// Zasila minimalnyStanOd (rozbicie-stanu) - "ile najmniej lezalo na K4 od daty dokumentu".
// Te same typy i znaki co odtworzBezStanu w analizie (PZ/PW +, WZ/RW -, MM po kierunku;
// tylko dokumenty zrealizowane), ograniczone do K4. Dni jako tekst z SQL (CONVERT 23), zeby
// nie mieszac stref czasowych z data dokumentu.
async function historiaStanuK4(paczka, od) {
  const parametry = { mag: MAG_K4, od };
  const placeholders = paczka.map((id, i) => {
    parametry[`h${i}`] = Number(id);
    return `@h${i}`;
  }).join(', ');
  const [{ recordset: ruchy }, { recordset: stany }] = await Promise.all([
    query(`
      WITH r AS (
        -- Kierunek daje TYP dokumentu, nie ob_Znak: PZ ze zwrotu klienta (z KFS) ma ob_Znak = -1,
        -- a towar wraca na stan (WZ z KFZ tak samo: -1, a schodzi). Pomiar OKITRADE 08.12: ilosc zawsze > 0.
        SELECT p.ob_TowId tw, CONVERT(char(10), m.dok_DataWyst, 23) dzien,
               CASE WHEN m.dok_Typ IN (10, 12) THEN 1 ELSE -1 END * p.ob_Ilosc il
          FROM dok_Pozycja p JOIN dok__Dokument m ON m.dok_Id = p.ob_DokMagId
         WHERE m.dok_Typ IN (10, 11, 12, 13) AND m.dok_Status = 1 AND m.dok_MagId = @mag
           AND m.dok_DataWyst >= @od AND p.ob_TowId IN (${placeholders})
        UNION ALL
        SELECT p.ob_TowId, CONVERT(char(10), m.dok_DataWyst, 23), -p.ob_Ilosc
          FROM dok_Pozycja p JOIN dok__Dokument m ON m.dok_Id = p.ob_DokMagId
         WHERE m.dok_Typ = 9 AND m.dok_Status = 1 AND m.dok_MagId = @mag
           AND m.dok_DataWyst >= @od AND p.ob_TowId IN (${placeholders})
        UNION ALL
        SELECT p.ob_TowId, CONVERT(char(10), m.dok_DataWyst, 23), p.ob_Ilosc
          FROM dok_Pozycja p JOIN dok__Dokument m ON m.dok_Id = p.ob_DokMagId
         WHERE m.dok_Typ = 9 AND m.dok_Status = 1 AND m.dok_OdbiorcaId = @mag
           AND m.dok_DataWyst >= @od AND p.ob_TowId IN (${placeholders})
      )
      SELECT tw, dzien, SUM(il) il FROM r GROUP BY tw, dzien`, parametry),
    query(`SELECT st_TowId tw, st_Stan stan FROM tw_Stan
            WHERE st_MagId = @mag AND st_TowId IN (${placeholders})`, parametry),
  ]);
  const wynik = new Map();
  for (const s of stany) wynik.set(String(s.tw), { stan: Number(s.stan) || 0, ruchy: new Map() });
  for (const r of ruchy) {
    const k = String(r.tw);
    if (!wynik.has(k)) wynik.set(k, { stan: 0, ruchy: new Map() });
    wynik.get(k).ruchy.set(String(r.dzien).trim(), Number(r.il) || 0);
  }
  return wynik;
}

const dzisLokalnie = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });

async function pobierzDostawyK4(twIds) {
  const wynik = new Map();
  if (!twIds || twIds.length === 0) return wynik;

  // Te same okna i ta sama data odciecia, co w zapytaniach odwrotnych (pobierzTowaryZ*) -
  // rozjazd dalby kandydata, dla ktorego rozbicie nie znajdzie dokumentu, i odwrotnie.
  const od = odKiedy(OKNO_DOSTAWY_DNI);
  const odDrobne = odKiedy(OKNO_ZWROTY_PRZYWOZKI_DNI);

  // magazyny zewnetrzne (MAG/LS/BRK) jako mag_Id GT - zrodla przywozek
  const zewnGtIds = MAGAZYNY_ZEWNETRZNE.map((k) => MAGAZYN_GT_ID[k]).filter(Boolean);
  // sklepy (MAG/LS) - cele wydan nowosci z dostawy, patrz zapytanie o wydania nizej
  const sklepGtIds = MAGAZYNY_SKLEPY.map((k) => MAGAZYN_GT_ID[k]).filter(Boolean);
  const wydania = new Map();

  // Ktore z tych PW to rozmontowanie zestawu ZE ZWROTU - takie skladniki leza na wozku
  // zwrotow, wiec ida do kubelka "zwrot", a nie "przyjecie_wewn". To samo okno co PW nizej.
  const rozmontowania = await pobierzRozmontowaniaK4(twIds, odDrobne);

  await Promise.all(naCzesci([...new Set(twIds.map(String))], 1000).map(async (paczka) => {
    const parametry = { pzTyp: PZ_TYP, fzTyp: FZ_TYP, kfsTyp: KFS_TYP, mmTyp: MM_TYP,
      pwTyp: PW_TYP, rodzajTow: TW_RODZAJ_TOWAR, automat: KONTO_KOMPLETACJI, mag: MAG_K4, od, odDrobne };
    const placeholders = paczka.map((id, i) => {
      parametry[`t${i}`] = Number(id);
      return `@t${i}`;
    }).join(', ');
    const zewnPlaceholders = zewnGtIds.map((id, i) => {
      parametry[`z${i}`] = id;
      return `@z${i}`;
    }).join(', ');

    const { recordset } = await query(`
      SELECT o.ob_TowId, dok.dok_NrPelny AS dok_nr,
             zr.dok_Typ AS zrodlo_typ, zr.dok_NrPelny AS zrodlo_nr, kh.kh_Symbol AS kontrahent,
             NULL AS zrodlo_mag, dok.dok_DataWyst AS data, SUM(o.ob_Ilosc) AS ilosc, dok.dok_Id AS dok_id
      FROM dok__Dokument dok
      JOIN dok_Pozycja o ON o.ob_DokMagId = dok.dok_Id
      JOIN dok__Dokument zr ON zr.dok_Id = dok.dok_DoDokId AND zr.dok_Typ IN (@fzTyp, @kfsTyp)
      LEFT JOIN kh__Kontrahent kh ON kh.kh_Id = dok.dok_PlatnikId
      WHERE dok.dok_Typ = @pzTyp AND o.ob_MagId = @mag
        AND ${zWyjatkami('dok.dok_DataWyst >= CASE WHEN zr.dok_Typ = @fzTyp THEN @od ELSE @odDrobne END', 'dok', parametry)}
        AND o.ob_TowId IN (${placeholders})
      GROUP BY o.ob_TowId, dok.dok_Id, dok.dok_NrPelny, zr.dok_Typ, zr.dok_NrPelny, kh.kh_Symbol, dok.dok_DataWyst

      UNION ALL

      -- PRZYWOZKI: MM z magazynu zewnetrznego na K4, wystawione POZA WMS.
      -- Kierunek: dok_MagId = zrodlo, dok_OdbiorcaId = cel (przy MM to mag_Id, nie kontrahent).
      SELECT o.ob_TowId, dok.dok_NrPelny AS dok_nr,
             NULL AS zrodlo_typ, NULL AS zrodlo_nr, NULL AS kontrahent,
             mz.mag_Symbol AS zrodlo_mag, dok.dok_DataWyst AS data, SUM(o.ob_Ilosc) AS ilosc, dok.dok_Id AS dok_id
      FROM dok__Dokument dok
      JOIN dok_Pozycja o ON o.ob_DokMagId = dok.dok_Id
      JOIN sl_Magazyn mz ON mz.mag_Id = dok.dok_MagId
      WHERE dok.dok_Typ = @mmTyp AND dok.dok_OdbiorcaId = @mag
        AND dok.dok_MagId IN (${zewnPlaceholders})
        AND ${OBCE_ALBO_PRZYWOZKA_SKLEPU}
        AND ${zWyjatkami('dok.dok_DataWyst >= @odDrobne', 'dok', parametry)}
        AND ${bezKorektyRw('dok', 'o', parametry)}
        AND o.ob_TowId IN (${placeholders})
      GROUP BY o.ob_TowId, dok.dok_Id, dok.dok_NrPelny, mz.mag_Symbol, dok.dok_DataWyst

      UNION ALL

      -- PRZYJECIA WEWNETRZNE: PW na K4, rodzaj 1, poza automatem kompletacji. Przychod bez
      -- dokumentu zrodlowego - sam PW jest dokumentem (jak przywozka). Zrodlo_typ=PW rozpoznaje
      -- rodzaj nizej.
      SELECT o.ob_TowId, dok.dok_NrPelny AS dok_nr,
             @pwTyp AS zrodlo_typ, dok.dok_NrPelny AS zrodlo_nr, NULL AS kontrahent,
             NULL AS zrodlo_mag, dok.dok_DataWyst AS data, SUM(o.ob_Ilosc) AS ilosc, dok.dok_Id AS dok_id
      FROM dok__Dokument dok
      JOIN dok_Pozycja o ON o.ob_DokMagId = dok.dok_Id
      JOIN tw__Towar t ON t.tw_Id = o.ob_TowId AND t.tw_Rodzaj = @rodzajTow
      WHERE dok.dok_Typ = @pwTyp AND o.ob_MagId = @mag
        AND ISNULL(dok.dok_Wystawil, '') <> @automat
        AND ${zWyjatkami('dok.dok_DataWyst >= @odDrobne', 'dok', parametry)}
        AND o.ob_TowId IN (${placeholders})
      GROUP BY o.ob_TowId, dok.dok_Id, dok.dok_NrPelny, dok.dok_DataWyst

      ORDER BY data DESC, dok_id DESC
    `, parametry);

    // WYDANIA DO SKLEPU: reczne MM z K4 do MAG/LS (poza WMS - nasze MM ida z polki, nie
    // z palety). Same w sobie nie sa kubelkiem; pomniejszaja dostawe, z ktorej wyjechaly
    // (rozbicie-stanu: przydzielWydaniaSklepu + wydaneZPalety). Tylko dokumenty zrealizowane
    // (dok_Status = 1): MM bez skutku magazynowego (status 3, np. odwieszony po edycji FZ)
    // nie zbil stanu K4, wiec odjety od dostawy zrobilby z niej "do sprawdzenia".
    const sklepPlaceholders = sklepGtIds.map((id, i) => {
      parametry[`s${i}`] = id;
      return `@s${i}`;
    }).join(', ');
    if (sklepPlaceholders) {
      const { recordset: wyd } = await query(`
        SELECT o.ob_TowId, dok.dok_NrPelny AS dok_nr, dok.dok_DataWyst AS data, SUM(o.ob_Ilosc) AS ilosc
        FROM dok__Dokument dok
        JOIN dok_Pozycja o ON o.ob_DokMagId = dok.dok_Id
        WHERE dok.dok_Typ = @mmTyp AND dok.dok_MagId = @mag AND dok.dok_Status = 1
          AND dok.dok_OdbiorcaId IN (${sklepPlaceholders})
          AND ISNULL(dok.dok_Uwagi, '') NOT LIKE 'WMS-RUCH:%'
          AND dok.dok_DataWyst >= @od
          AND o.ob_TowId IN (${placeholders})
        GROUP BY o.ob_TowId, dok.dok_Id, dok.dok_NrPelny, dok.dok_DataWyst
      `, parametry);
      for (const r of wyd) {
        const klucz = String(r.ob_TowId);
        if (!wydania.has(klucz)) wydania.set(klucz, []);
        wydania.get(klucz).push({
          nr: r.dok_nr ? String(r.dok_nr).trim() : null,
          data: r.data instanceof Date ? r.data.toISOString().slice(0, 10) : null,
          ilosc: Number(r.ilosc) || 0,
        });
      }
    }

    for (const r of recordset) {
      const klucz = String(r.ob_TowId);
      if (!wynik.has(klucz)) wynik.set(klucz, []);
      const pwNr = r.dok_nr ? String(r.dok_nr).trim() : '';
      const rozm = r.zrodlo_typ === PW_TYP ? rozmontowania.get(`${r.ob_TowId}|${pwNr}`) : null;

      // Rozmontowanie ZE STANU nie jest zadaniem dla nikogo: skladniki zostaly tam, gdzie stal
      // zestaw. Albo dopisze je job (services/rozmontowania.js, gdy SKU ma jedna lokalizacje K4),
      // albo - gdy WMS nie zna miejsca - maja spasc do "do zlokalizowania" razem z reszta stanu
      // bez dokumentu. Zostawienie ich w kubelku PW robilo z 1 szt. rozmontowania zadanie
      // ciagnace CALY nieprzypisany stan SKU (3212 szt. przy NEROPA200) - czysty szum.
      if (rozm && !rozm.z_zwrotu) continue;

      const rodzaj = r.zrodlo_mag ? 'przywozka'
        : r.zrodlo_typ === FZ_TYP ? 'dostawa'
        // PW z rozmontowania zwroconego zestawu = skladniki na wozku zwrotow -> kubelek zwrotu
        : r.zrodlo_typ === PW_TYP ? (rozm?.z_zwrotu ? 'zwrot' : 'przyjecie_wewn')
        : 'zwrot';
      wynik.get(klucz).push({
        rodzaj,
        // dokument magazynowy - klucz atrybucji (ruchy.zrodlo_dok)
        pz_nr: r.dok_nr ? String(r.dok_nr).trim() : null,
        // dok_Id dokumentu magazynowego - WLASCIWY klucz atrybucji (ruchy.zrodlo_dok_id). Numer
        // potrafi sie zmienic (przenumerowanie PZ po zmianie daty FZ), id nie.
        dok_id: r.dok_id != null ? Number(r.dok_id) : null,
        // podpis na ekranie: dostawa/zwrot maja dokument zrodlowy (FZ/KFS), przywozka jest
        // sama dla siebie dokumentem (MM), wiec podpisujemy ja wlasnym numerem
        fz_nr: (r.zrodlo_nr ? String(r.zrodlo_nr).trim() : null) ?? (r.dok_nr ? String(r.dok_nr).trim() : null),
        zrodlo_mag: r.zrodlo_mag ? String(r.zrodlo_mag).trim() : null,
        // przy zwrocie kontrahentem jest klient detaliczny (dane osobowe) - nie wynosimy go
        // na ekran magazynu; numer KFS wystarcza do presledzenia
        kontrahent: rodzaj === 'dostawa' && r.kontrahent ? String(r.kontrahent).trim() : null,
        data: r.data instanceof Date ? r.data.toISOString().slice(0, 10) : null,
        ilosc: Number(r.ilosc) || 0,
      });
    }

    // Najnizszy stan K4 od daty kazdego dokumentu (rozbicie-stanu: minimalnyStanOd) - dokument
    // nie rosci sobie sztuk, ktorych po drodze na K4 juz nie bylo. Pad zapytania = brak
    // ograniczenia, czyli zachowanie sprzed zmiany (lepsze widmo niz pusta lista).
    const zDokumentami = paczka.filter((id) => wynik.get(id)?.length);
    if (zDokumentami.length) {
      const daty = zDokumentami.flatMap((id) => wynik.get(id).map((d) => d.data)).filter(Boolean);
      const najstarsza = daty.reduce((a, b) => (a < b ? a : b), daty[0]);
      try {
        const historia = await historiaStanuK4(zDokumentami, new Date(`${najstarsza}T00:00:00Z`));
        const dzis = dzisLokalnie();
        for (const id of zDokumentami) {
          const h = historia.get(id) || { stan: 0, ruchy: new Map() };
          const lista = wynik.get(id);
          const min = minimalnyStanOd({ stanTeraz: h.stan, ruchy: h.ruchy, dzis, daty: lista.map((d) => d.data) });
          for (const d of lista) if (min.has(d.data)) d.stan_min_od = min.get(d.data);
        }
      } catch (err) {
        console.error(`${new Date().toISOString()} [gt-dokumenty] historia stanu K4: ${err.message} - bez ograniczenia`);
      }
    }
  }));

  // Od najnowszej: nierozlozona jest zwykle ta swieza, starsze zdazyly pojsc na gore.
  // Paczki wracaja rownolegle, wiec sortujemy po scaleniu, nie polegamy na ORDER BY.
  for (const [klucz, lista] of wynik) {
    lista.sort((a, b) => String(b.data).localeCompare(String(a.data)));
    // wydania do sklepu doklejamy do dostaw jako `wydane_sklep` - nie nowy rodzaj dokumentu,
    // wiec zaden konsument listy nie musi o nich wiedziec (lekcja z fan-outu rodzajow)
    const wyd = wydania.get(klucz);
    if (wyd?.length) przydzielWydaniaSklepu(lista.filter((d) => d.rodzaj === 'dostawa'), wyd);
  }
  return wynik;
}

// Ile z KONKRETNEGO dokumentu (PZ dostawy albo zwrotu) juz rozlozono - suma naszych
// wlasnych ruchow z puli, podpisanych tym dokumentem (ruchy.zrodlo_dok_id, a dla starych
// ruchow bez id - numerem ruchy.zrodlo_dok). Logika i powod klucza po id:
// services/rozlozone-dokumenty.js.
//
// Po co per dokument, a nie sumarycznie: SKU moze miec naraz dostawe (paleta) i zwrot
// (sztuka w strefie). Gdybysmy liczyli lacznie, rozlozenie palety zjadaloby licznik zwrotu
// i wiersz "Zwrot" znikalby, mimo ze sztuka dalej lezy w strefie.
//
// Liczymy z ruchow, a nie z osobnej tabeli, bo /ruchy/rozloz to JEDYNA droga wyprowadzenia
// towaru z puli. Przypisanie starego stanu idzie przez /ruchy/lok (bez mag_zrodlo_pula),
// wiec go nie liczy - i slusznie, bo to inny kubelek.
function iloscRozlozonaZDokumentu(artykulGtId, magazyn, dokNr, dokId = null) {
  return rozlozoneDokumenty.iloscRozlozona(db, artykulGtId, magazyn, dokNr, dokId);
}

// rozbijStanK4, kolejnosc zjadania (PRIORYTET_PRZYDZIALU) i cala arytmetyka kubelkow zyja teraz
// w rozbicie-stanu - czyste, testowane bez GT/SQLite (test/rozbij-stan-k4). Tu zostaje cienki
// wrapper, ktory wstrzykuje bazodanowy licznik "ile z dokumentu juz rozlozono"
// (iloscRozlozonaZDokumentu, siega do SQLite przez ruchy). Dzieki temu 9 istniejacych wywolan
// rozbijStanK4(stan, wms, dok, { artykul_gt_id, magazyn }) dziala bez zmian.
function rozbijStanK4(stanGt, sumaWms, dokumenty, opcje = {}) {
  return rozbicieStanu.rozbijStanK4(stanGt, sumaWms, dokumenty, {
    iloscRozlozona: iloscRozlozonaZDokumentu,
    pierwszeRozlozenie: (art, mag, nr, id) => rozlozoneDokumenty.pierwszeRozlozenie(db, art, mag, nr, id),
    ...opcje,
  });
}

module.exports = {
  znajdzMM, znajdzMMpoKluczu, znajdzPowtorzeniaMM, kluczRuchu, idRuchuZUwag, budujUwagiMM, pobierzZkRezerwujaceK4,
  pobierzDostawyK4, pobierzTowaryZeZwrotamiK4, pobierzTowaryZDostawamiK4,
  pobierzTowaryZPrzywozkamiK4, pobierzTowaryZPrzyjeciamiWewnK4, rozbijStanK4, iloscRozlozonaZDokumentu,
  pobierzRozmontowaniaK4, pobierzRozmontowaniaZeStanuOd, przydzielDlaZestawow, przydzielZwroty,
  RODZAJE_STREF, PRIORYTET_PRZYDZIALU, DOKUMENTY_OD,
};
