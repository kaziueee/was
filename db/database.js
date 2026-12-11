const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = path.join(__dirname, 'wms.db');
const INIT_SQL_PATH = path.join(__dirname, '001_init.sql');

const db = new DatabaseSync(DB_PATH);
// Bazę otwiera nie tylko WMS-Node: skrypty (np. scripts/analiza-wczytaj.js przez wycenę → kartony) i równoległe
// pliki testów. Bez czasu oczekiwania drugi proces dostaje „database is locked” od razu — już przy tym PRAGMA —
// i pada (złapane 2026-10-20 w testach). Tak samo jak pricing.db i sprzedaz.db.
db.exec('PRAGMA busy_timeout = 15000');
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

const schemaExists = db.prepare(
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'lokalizacje'"
).get();

if (!schemaExists) {
  const initSql = fs.readFileSync(INIT_SQL_PATH, 'utf8');
  db.exec(initSql);
  console.log('Baza zainicjalizowana z 001_init.sql');
}

// migracja: dodaj artykul_ean do stany_lokalizacji jesli brak (szukanie po EAN)
const kolumnyStanow = db.prepare("PRAGMA table_info(stany_lokalizacji)").all();
if (!kolumnyStanow.some((k) => k.name === 'artykul_ean')) {
  db.exec('ALTER TABLE stany_lokalizacji ADD COLUMN artykul_ean TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_stany_ean ON stany_lokalizacji(artykul_ean)');
  console.log('Migracja: dodano kolumne artykul_ean do stany_lokalizacji');
}

// migracja: dodaj mag_zrodlo_zewnetrzny do ruchy (przyjecie towaru z zewnatrz)
const kolumnyRuchow = db.prepare("PRAGMA table_info(ruchy)").all();
if (!kolumnyRuchow.some((k) => k.name === 'mag_zrodlo_zewnetrzny')) {
  db.exec('ALTER TABLE ruchy ADD COLUMN mag_zrodlo_zewnetrzny TEXT');
  console.log('Migracja: dodano kolumne mag_zrodlo_zewnetrzny do ruchy');
}

// migracja: dodaj mag_zrodlo_pula do ruchy - MM z NIEPRZYPISANEJ puli magazynu WMS
// (dostawa stoi na K4 wg GT, ale nie ma jeszcze lokalizacji WMS - jedzie prosto na K4G).
// Osobna kolumna, a NIE mag_zrodlo_zewnetrzny: to drugie znaczy "przyjecie z MAG/LS" i jest
// czytane przez Sciezki jako "swiezo dolozony stan, pomin przez 30 dni" (services/sciezki.js).
// Wpisanie tam 'K4' zatrulo by tamten filtr.
if (!kolumnyRuchow.some((k) => k.name === 'mag_zrodlo_pula')) {
  db.exec('ALTER TABLE ruchy ADD COLUMN mag_zrodlo_pula TEXT');
  console.log('Migracja: dodano kolumne mag_zrodlo_pula do ruchy');
}

// migracja: dodaj zrodlo_dok do ruchy - numer dokumentu GT, z ktorego pochodzi rozkladana
// pula (PZ dostawy albo PZ zwrotu). Bez tego "ile z tej dostawy juz rozlozono" trzeba by
// zgadywac heurystyka po sumie ruchow z mag_zrodlo_pula - a gdy SKU ma naraz dostawe i zwrot,
// nie da sie ich rozroznic i rozlozenie jednego zjadaloby licznik drugiego.
if (!kolumnyRuchow.some((k) => k.name === 'zrodlo_dok')) {
  db.exec('ALTER TABLE ruchy ADD COLUMN zrodlo_dok TEXT');
  console.log('Migracja: dodano kolumne zrodlo_dok do ruchy');
}

// migracja: dodaj zrodlo_dok_id (dok_Id dokumentu GT rozkladanej puli) do ruchy. Numer w
// zrodlo_dok nie jest stalym kluczem: zmiana daty FZ w Subiekcie przenumerowuje jej PZ
// (incydent Intek 2026-11-18, PZ 3954/2026 -> PZ 4099/2026), a wtedy rozlozenia podpisane
// starym numerem przestaja pasowac i cala dostawa wraca jako nierozlozona. Numer zostaje
// zapisem historycznym; licznik kubelka idzie po id (services/rozlozone-dokumenty.js).
// Uzupelnienie starych ruchow: scripts/zrodlo-dok-id.js.
if (!kolumnyRuchow.some((k) => k.name === 'zrodlo_dok_id')) {
  db.exec('ALTER TABLE ruchy ADD COLUMN zrodlo_dok_id INTEGER');
  console.log('Migracja: dodano kolumne zrodlo_dok_id do ruchy');
}

// migracja: dodaj dok_gt_id (PK dokumentu GT) do ruchy. dok_NrPelny NIE jest unikalny
// (numeracja MM resetuje sie per magazyn/rok), wiec sam numer nie identyfikuje dokumentu
// jednoznacznie - dok_Id (PK sl. dok__Dokument) domyka gwarancje zgodnosci numeru WMS<->GT.
if (!kolumnyRuchow.some((k) => k.name === 'dok_gt_id')) {
  db.exec('ALTER TABLE ruchy ADD COLUMN dok_gt_id INTEGER');
  console.log('Migracja: dodano kolumne dok_gt_id do ruchy');
}

// migracja: licznik prob wystawienia MM (Faza A#3 - prewencja duplikatow). Rosnie o 1
// tuz przed kazdym wywolaniem mostu. Gdy > 0, ruch byl juz probowany - przy ponowieniu
// najpierw szukamy w GT dokumentu z kluczem WMS-RUCH:<id> (odpowiedz HTTP mogla zaginac),
// zamiast wystawiac drugi MM. Na happy-path (proba 1) pre-check pomijamy (brak skanu GT).
if (!kolumnyRuchow.some((k) => k.name === 'mm_proby')) {
  db.exec('ALTER TABLE ruchy ADD COLUMN mm_proby INTEGER NOT NULL DEFAULT 0');
  console.log('Migracja: dodano kolumne mm_proby do ruchy');
}

// migracja: licznik ODMOW SFERY (osobny od mm_proby). mm_proby liczy kazde wywolanie mostu,
// takze te, ktore nie doszly do Sfery - a limit ponawiania ma reagowac wylacznie na "Sfera
// powiedziala nie" (brak towaru, blad zapisu). Gdy mostu nie ma (restart peceta, aktualizacja),
// ruch ma czekac dowolnie dlugo i dogonic sie sam. Zerowany po udanym doslaniu.
// Patrz services/ruchy-kolejka.js i CLAUDE.md "Kolejka ruchow".
if (!kolumnyRuchow.some((k) => k.name === 'mm_odmowy')) {
  db.exec('ALTER TABLE ruchy ADD COLUMN mm_odmowy INTEGER NOT NULL DEFAULT 0');
  console.log('Migracja: dodano kolumne mm_odmowy do ruchy');
}

// migracja: dodaj zapas_kod do stany_lokalizacji - adnotacja "zapas" dla K4
// (wyjatek: towar w 2 miejscach, np. zbior A1 + nadmiar P5 -> GT tw_Pole1 "A1/P5").
// Decyzja A z PROGRESS.md - nie dzielimy ilosci, to tylko wskaznik.
if (!kolumnyStanow.some((k) => k.name === 'zapas_kod')) {
  db.exec('ALTER TABLE stany_lokalizacji ADD COLUMN zapas_kod TEXT');
  console.log('Migracja: dodano kolumne zapas_kod do stany_lokalizacji');
}

// migracja: cechy strukturalne lokalizacji (hala/regal/alejka/strona/kolumna/poziom/typ).
// Wyliczane z kodu deterministycznie (services/lokalizacje-model) - do filtrowania/
// raportowania na przyszlosc. Istniejace wiersze backfillowane z ich kodu.
const kolumnyLok = db.prepare("PRAGMA table_info(lokalizacje)").all();
if (!kolumnyLok.some((k) => k.name === 'typ')) {
  for (const kol of ['hala TEXT', 'regal TEXT', 'alejka INTEGER', 'strona TEXT', 'kolumna INTEGER', 'typ TEXT']) {
    db.exec(`ALTER TABLE lokalizacje ADD COLUMN ${kol}`);
  }
  const { rozbierzKod } = require('../services/lokalizacje-model');
  const wiersze = db.prepare('SELECT id, kod, magazyn FROM lokalizacje').all();
  const upd = db.prepare('UPDATE lokalizacje SET hala=?, regal=?, alejka=?, strona=?, kolumna=?, typ=? WHERE id=?');
  db.exec('BEGIN');
  for (const w of wiersze) {
    const c = rozbierzKod(w.kod, w.magazyn);
    upd.run(c.hala, c.regal, c.alejka, c.strona, c.kolumna, c.typ, w.id);
  }
  db.exec('COMMIT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_lok_typ ON lokalizacje(typ)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_lok_alejka ON lokalizacje(alejka)');
  console.log(`Migracja: dodano cechy strukturalne lokalizacji (backfill ${wiersze.length} wierszy)`);
}

// migracja: przeznaczenie lokalizacji (do czego ten slot sluzy) - 'towar' domyslnie,
// 'kartony' / 'przyjecia' / 'inne' dla miejsc, ktore NIE sa magazynem towaru. To etykieta
// do analizy wolnego miejsca, a NIE blokada: na strefie przyjec wolno polozyc biezaca
// dostawe i zaden endpoint tego nie odrzuca (decyzja usera 2026-09-18). Patrz
// services/lokalizacje-model.js PRZEZNACZENIA.
if (!kolumnyLok.some((k) => k.name === 'przeznaczenie')) {
  db.exec("ALTER TABLE lokalizacje ADD COLUMN przeznaczenie TEXT NOT NULL DEFAULT 'towar'");
  console.log('Migracja: dodano kolumne przeznaczenie do lokalizacje (domyslnie towar)');
}

// migracja: usun kolumne poziom - wynika wprost z kodu lokalizacji, nie trzymamy osobno
if (kolumnyLok.some((k) => k.name === 'poziom')) {
  db.exec('ALTER TABLE lokalizacje DROP COLUMN poziom');
  console.log('Migracja: usunieto kolumne poziom z lokalizacje (wynika z kodu)');
}

// plan lokalizacji z GT (K4 i K4G) - zachowany do pelnego przypisania. GT trzyma
// planowane lokalizacje (np. 3), ale pierwszy zapis WMS nadpisuje pole GT i reszta
// planu by przepadla. Tu trzymamy oryginalny tekst GT jako sciage, per magazyn,
// dopoki cos jest nieprzypisane.
const planKolumny = db.prepare("PRAGMA table_info(plan_lokalizacji)").all();
if (planKolumny.length > 0 && !planKolumny.some((k) => k.name === 'magazyn')) {
  db.exec('DROP TABLE plan_lokalizacji'); // plan to cache - bezpiecznie odtworzyc
  console.log('Migracja: przebudowa plan_lokalizacji (dodano magazyn)');
}
db.exec(`CREATE TABLE IF NOT EXISTS plan_lokalizacji (
  artykul_gt_id TEXT,
  magazyn TEXT DEFAULT 'K4G',
  tekst TEXT,
  utworzono TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (artykul_gt_id, magazyn)
)`);

// audyt biznesowy "kto/co/gdzie/kiedy" (Faza A#2) - jeden strumien: ruchy + zmiany
// lokalizacji/planu/zapasu. OSOBNY od logu awarii (services/awarie.js, pliki) i od tabeli
// ruchy (operacyjna/kolejka). Append-only. Patrz PROGRESS.md "Specyfikacja: logi + backup".
db.exec(`CREATE TABLE IF NOT EXISTS audyt (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  czas DATETIME DEFAULT CURRENT_TIMESTAMP,
  uzytkownik TEXT,
  akcja TEXT NOT NULL,
  artykul_gt_id TEXT,
  artykul_symbol TEXT,
  magazyn TEXT,
  lokalizacja TEXT,
  przed TEXT,
  po TEXT,
  ilosc DECIMAL,
  wynik TEXT,
  ruch_id INTEGER,
  dok_gt_numer TEXT,
  szczegoly TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_audyt_czas ON audyt(czas)');
db.exec('CREATE INDEX IF NOT EXISTS idx_audyt_artykul ON audyt(artykul_gt_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_audyt_uzytkownik ON audyt(uzytkownik)');

// Wozki zwrotow. Wozek to FIZYCZNY przedmiot: osoba wystawiajaca korekte klade na niego towar
// od reki, a potem go zamyka i odwozi. Dlatego jako jedyna sciezka ma wlasna tabele - reszta
// wystarcza sobie audytem, bo nie modeluje rzeczy z magazynu, tylko zdarzenia.
//
// Wozek powstaje z ZAZNACZENIA na liscie zwrotow (snapshot), nie z jobu pollujacego GT. Powod:
// GT nie odroznia zwrotu sprawnego od uszkodzonego - kazda korekta wchodzi PZ-em na K4
// (zweryfikowane na zywej bazie: 0 pozycji PZ<-KFS na BRK/K4R). Tylko czlowiek trzymajacy
// towar wie, czy jedzie na regal, czy na K4R/BRK - i to on zaznacza.
db.exec(`CREATE TABLE IF NOT EXISTS wozki (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nazwa TEXT,
  status TEXT NOT NULL DEFAULT 'otwarty',
  utworzono DATETIME DEFAULT CURRENT_TIMESTAMP,
  utworzyl TEXT,
  zamkniety DATETIME,
  zamknal TEXT
)`);

// numer = etykieta fizycznego wozka ("Wozek 3"), NIE klucz. Numery sie RECYKLUJA: rozlozony
// wozek oddaje swoj numer do puli, bo fizycznie stoi juz pusty i mozna go zaladowac na nowo.
// Dlatego kluczem w URL-ach i audycie zostaje `id` - numer 3 na przestrzeni miesiaca oznacza
// wiele roznych wozkow. Backfill: stare wozki dostaja numer = id (byly tak wyswietlane).
const kolumnyWozkow = db.prepare('PRAGMA table_info(wozki)').all();
if (!kolumnyWozkow.some((k) => k.name === 'numer')) {
  db.exec('ALTER TABLE wozki ADD COLUMN numer INTEGER');
  db.exec('UPDATE wozki SET numer = id WHERE numer IS NULL');
}

// Pozycja wozka. ilosc = SNAPSHOT z chwili tworzenia, NIE biezacy stan kubelka.
//
// Po co snapshot, skoro wszedzie indziej liczymy na zywo: kubelek zwrotu widzi tylko okno
// WMS_OKNO_DROBNICA_DNI (14 dni). Wozek stojacy dluzej mialby kubelek pusty i wygladalby na
// rozlozony, choc towar dalej na nim lezy. Snapshot jest odporny na okno.
//
// UWAGA: "ile juz rozlozono" NIE jest tu trzymane jako flaga - liczy sie je z ruchow, przez
// iloscRozlozonaZDokumentu(artykul, 'K4', zrodlo_dok). Wlasna flaga "rozlozone" rozjechalaby
// sie z rzeczywistoscia, gdy ktos rozlozy ten sam zwrot z karty produktu (zakladka Ruch).
// Snapshot mowi "ile tego bylo", ruchy mowia "ile zrobiono" - prawda o zrobieniu ma jedno zrodlo.
//
// rozlozono_baza = ile z dokumentu bylo rozlozone W CHWILI dolozenia pozycji na wozek. Nie jest
// to druga prawda o "zrobieniu" (ta wciaz plynie z ruchow), tylko PUNKT ZERO tej pozycji:
// stanPozycjiWozka liczy rozlozenia dopiero OD niego. Bez tego reszta dolozona po czesciowym
// rozlozeniu (snapshot juz pomniejszony) miala odjete to samo rozlozenie drugi raz i znikala z
// listy (BKR1904, 2026-07-20). Patrz services/wozek-model.js.
db.exec(`CREATE TABLE IF NOT EXISTS pozycje_wozka (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wozek_id INTEGER NOT NULL REFERENCES wozki(id) ON DELETE CASCADE,
  artykul_gt_id TEXT NOT NULL,
  artykul_symbol TEXT,
  artykul_nazwa TEXT,
  artykul_ean TEXT,
  zrodlo_dok TEXT NOT NULL,
  ilosc DECIMAL NOT NULL,
  lok_podpowiedz TEXT,
  rozlozono_baza DECIMAL NOT NULL DEFAULT 0,
  UNIQUE (wozek_id, artykul_gt_id, zrodlo_dok)
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_pozycje_wozka_wozek ON pozycje_wozka(wozek_id)');

// migracja: rozlozono_baza dla istniejacych baz (CREATE IF NOT EXISTS wyzej jej nie doda).
// Stare wiersze dostaja 0 = zachowanie sprzed poprawki, poprawne dla pozycji dolozonych, gdy z
// dokumentu nic jeszcze nie zeszlo (najczestszy przypadek). Patrz services/wozek-model.js.
const kolumnyPozWozka = db.prepare('PRAGMA table_info(pozycje_wozka)').all();
if (!kolumnyPozWozka.some((k) => k.name === 'rozlozono_baza')) {
  db.exec('ALTER TABLE pozycje_wozka ADD COLUMN rozlozono_baza DECIMAL NOT NULL DEFAULT 0');
  console.log('Migracja: dodano kolumne rozlozono_baza do pozycje_wozka');
}

// Uzytkownicy + logowanie (Faza A#4). PIN opcjonalny (pin_hash/pin_salt NULL = bez PIN).
// Rola: 'admin' (zarzadza userami) | 'magazynier'. Dezaktywacja (aktywny=0) zamiast
// usuwania - zachowuje slad "kto" w audycie/ruchach.
db.exec(`CREATE TABLE IF NOT EXISTS uzytkownicy (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  imie TEXT NOT NULL UNIQUE,
  pin_hash TEXT,
  pin_salt TEXT,
  rola TEXT NOT NULL DEFAULT 'magazynier',
  aktywny INTEGER NOT NULL DEFAULT 1,
  utworzono DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

// Sesje: token -> uzytkownik. "Kto" wyprowadzany z tokenu (backend = zrodlo prawdy),
// nie z pola tekstowego. ostatnia_aktywnosc do wygaszania nieaktywnych sesji.
db.exec(`CREATE TABLE IF NOT EXISTS sesje (
  token TEXT PRIMARY KEY,
  uzytkownik_id INTEGER NOT NULL REFERENCES uzytkownicy(id),
  imie TEXT NOT NULL,
  rola TEXT NOT NULL,
  utworzono DATETIME DEFAULT CURRENT_TIMESTAMP,
  ostatnia_aktywnosc DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

// Blokady edycji produktu (twarda blokada): 1 wiersz = 1 produkt aktualnie edytowany.
// heartbeat odswiezany przez klienta; lock wygasa po bezczynnosci (patrz services/blokady).
db.exec(`CREATE TABLE IF NOT EXISTS blokady_edycji (
  artykul_gt_id TEXT PRIMARY KEY,
  uzytkownik_id INTEGER,
  imie TEXT,
  token TEXT,
  czas_start DATETIME DEFAULT CURRENT_TIMESTAMP,
  heartbeat DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

// Pulpit (Faza 5): snapshot metryk drogich do policzenia na zywo (rozklad statusow
// zgodnosci GT<->WMS - krzyzuje ~2300 SKU z GT). Klucz-wartosc: wartosc to JSON,
// obliczono = kiedy job policzyl. Pulpit czyta gotowe liczby -> laduje sie natychmiast
// i dziala nawet gdy most GT chwilowo padnie. Odswiezane godzinnym jobem (services/pulpit-snapshot).
db.exec(`CREATE TABLE IF NOT EXISTS pulpit_snapshot (
  klucz TEXT PRIMARY KEY,
  wartosc TEXT,
  obliczono DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

// Kartony wysylkowe - dane referencyjne do doboru kartonu ("w co zapakowac") i do liczenia
// wagi gabarytowej "z kartonu". Lista jest EDYTOWALNA w panelu admina, wiec musi zyc w bazie,
// nie w pliku. config/kartony.js zostaje zrodlem SEEDA + czysta logika dopasowania/wagi.
db.exec(`CREATE TABLE IF NOT EXISTS kartony (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kod TEXT NOT NULL UNIQUE,
  wysokosc REAL NOT NULL,
  szerokosc REAL NOT NULL,
  dlugosc REAL NOT NULL,
  kolejnosc INTEGER,
  aktywny INTEGER NOT NULL DEFAULT 1,
  utworzono DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

// migracja: kolejnosc do RECZNEGO ukladania listy (drag&drop w panelu admina). Tabela sprzed
// 2026-07-23 jej nie ma. Backfill = id zachowuje dotychczasowa kolejnosc (lista czytala ORDER BY id).
const kolumnyKartonow = db.prepare('PRAGMA table_info(kartony)').all();
if (!kolumnyKartonow.some((k) => k.name === 'kolejnosc')) {
  db.exec('ALTER TABLE kartony ADD COLUMN kolejnosc INTEGER');
  db.exec('UPDATE kartony SET kolejnosc = id WHERE kolejnosc IS NULL');
  console.log('Migracja: dodano kolumne kolejnosc do kartony (backfill = id)');
}

// Zadanie sprzedazowe (zakladka desktopu, rola admin/biuro): lista SKU, ktorym chcemy
// podbic sprzedaz. Tozsamosc = tw_Id; symbol/nazwa to kopia do pokazania w razie padu GT.
// Sprzedaz NIE jest tu trzymana - liczy sie z FS w GT przy kazdym otwarciu.
db.exec(`CREATE TABLE IF NOT EXISTS zadania_sprzedazowe (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artykul_gt_id TEXT NOT NULL,
  symbol TEXT,
  nazwa TEXT,
  od_dnia TEXT NOT NULL,
  dodal TEXT,
  dodano DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

// Ścieżka wystawienia (Ceny → „Ścieżka”, services/sciezka-wystawienia.js): ręczne odhaczenie „karta w sklepie
// założona” dla kart, które czekają na powiązanie w BaseLinkerze. Feed sklepu pokazuje kartę dopiero z ceną od Base,
// więc bez tego odhaczenia świeżo założona karta wyglądałaby jak brak karty. Tylko do wyświetlania — nic od niego
// nie zależy. Klucz = tw_Id (tożsamość towaru), symbol to kopia do pokazania.
db.exec(`CREATE TABLE IF NOT EXISTS sklep_karty (
  tw_id INTEGER PRIMARY KEY,
  symbol TEXT,
  karta_id INTEGER,
  kto TEXT,
  czas DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

// Przerzuty do sklepu (MAG): sklep zamawia towar z K4/K4G, magazynier zbiera go Zebra i wysyla
// MM. NIC nie rezerwuje (decyzja usera 2026-12-03) - zamowienie to lista zyczen, a o tym, co
// faktycznie pojedzie, decyduja pobrania z polek i walidacja przy wysylce (services/przerzuty.js).
//   przerzuty          - naglowek: kto zamowil, kto zbiera, status (PRZERZUT_STATUS w przerzuty-model)
//   przerzuty_pozycje  - co zamowiono (tw_Id = tozsamosc; symbol/nazwa = kopia do pokazania)
//   przerzuty_pobrania - co zebrano i SKAD (lokalizacja WMS albo pula magazynu z dokumentem);
//                        jedno pobranie = jeden ruch MM przy wysylce (ruch_id)
db.exec(`CREATE TABLE IF NOT EXISTS przerzuty (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mag_cel TEXT NOT NULL DEFAULT 'MAG',
  status TEXT NOT NULL DEFAULT 'nowe',
  uwagi TEXT,
  utworzyl TEXT,
  utworzono DATETIME DEFAULT CURRENT_TIMESTAMP,
  zbiera TEXT,
  zbiorka_od DATETIME,
  wyslal TEXT,
  wyslano DATETIME,
  anulowal TEXT,
  anulowano DATETIME
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_przerzuty_status ON przerzuty(status)');
// zrodlo: 'sklep' = zamowienie ze strony /sklep/, 'hala' = przerzut zalozony na Zebrze („Do sklepu → Nowy”) -
// pozycje powstaja ze skanow, a zamowiona ilosc to suma pobran
if (!db.prepare('PRAGMA table_info(przerzuty)').all().some((k) => k.name === 'zrodlo')) {
  db.exec("ALTER TABLE przerzuty ADD COLUMN zrodlo TEXT NOT NULL DEFAULT 'sklep'");
}
// polaczone_z: zamowienie scalone na Zebrze z innym (status 'polaczone') - jego pozycje i pobrania przeszly do polaczone_z
if (!db.prepare('PRAGMA table_info(przerzuty)').all().some((k) => k.name === 'polaczone_z')) {
  db.exec('ALTER TABLE przerzuty ADD COLUMN polaczone_z INTEGER');
  db.exec('ALTER TABLE przerzuty ADD COLUMN polaczyl TEXT');
  db.exec('ALTER TABLE przerzuty ADD COLUMN polaczono DATETIME');
}
db.exec(`CREATE TABLE IF NOT EXISTS przerzuty_pozycje (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  przerzut_id INTEGER NOT NULL,
  artykul_gt_id TEXT NOT NULL,
  symbol TEXT,
  nazwa TEXT,
  ean TEXT,
  ilosc INTEGER NOT NULL,
  brak INTEGER NOT NULL DEFAULT 0,
  brak_kto TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_przerzuty_poz ON przerzuty_pozycje(przerzut_id)');
db.exec(`CREATE TABLE IF NOT EXISTS przerzuty_pobrania (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  przerzut_id INTEGER NOT NULL,
  pozycja_id INTEGER NOT NULL,
  artykul_gt_id TEXT NOT NULL,
  klucz TEXT NOT NULL,
  typ TEXT NOT NULL,
  magazyn TEXT NOT NULL,
  lok_id INTEGER,
  lok_kod TEXT,
  zrodlo_dok TEXT,
  zrodlo_dok_id INTEGER,
  opis TEXT,
  ilosc INTEGER NOT NULL,
  ruch_id INTEGER,
  kto TEXT,
  czas DATETIME DEFAULT CURRENT_TIMESTAMP
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_przerzuty_pobr ON przerzuty_pobrania(przerzut_id)');
// pobranie zatwierdzone bez skanu towaru (Zebra, „Pobrane bez skanu”)
if (!db.prepare('PRAGMA table_info(przerzuty_pobrania)').all().some((k) => k.name === 'bez_skanu')) {
  db.exec('ALTER TABLE przerzuty_pobrania ADD COLUMN bez_skanu INTEGER NOT NULL DEFAULT 0');
}
// Przywozka ze sklepu na K4 (MAG -> K4, strona /sklep/, 2026-12-04): wpis powstaje przy WYSYLCE (kompletowanie
// trwa w przegladarce sklepu). Pozycja z ilosc < potrzeba = czegos nie znaleziono (niepelne MM); ruch_id = MM.
db.exec(`CREATE TABLE IF NOT EXISTS przywozki_sklep (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wyslal TEXT,
  wyslano DATETIME DEFAULT CURRENT_TIMESTAMP,
  uwagi TEXT,
  pelna INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'wyslana',   -- wyslana | anulowana (niewyslana = ruch bez dokumentu, liczona z ruchow)
  anulowal TEXT,
  anulowano DATETIME
)`);
db.exec(`CREATE TABLE IF NOT EXISTS przywozki_sklep_pozycje (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  przywozka_id INTEGER NOT NULL REFERENCES przywozki_sklep(id),
  artykul_gt_id TEXT NOT NULL,
  symbol TEXT,
  nazwa TEXT,
  potrzeba INTEGER NOT NULL DEFAULT 0,
  ilosc INTEGER NOT NULL DEFAULT 0,
  reczne INTEGER NOT NULL DEFAULT 0,
  ruch_id INTEGER
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_przywozki_sklep_poz ON przywozki_sklep_pozycje(przywozka_id)');
for (const [kol, typ] of [['status', "TEXT NOT NULL DEFAULT 'wyslana'"], ['anulowal', 'TEXT'], ['anulowano', 'DATETIME']]) {
  if (!db.prepare('PRAGMA table_info(przywozki_sklep)').all().some((k) => k.name === kol)) db.exec(`ALTER TABLE przywozki_sklep ADD COLUMN ${kol} ${typ}`);
}
// ruch MM wystawiony z przerzutu - numer przerzutu idzie do Uwag dokumentu (ruchy-gt / budujUwagiMM)
if (!db.prepare('PRAGMA table_info(ruchy)').all().some((k) => k.name === 'przerzut_id')) {
  db.exec('ALTER TABLE ruchy ADD COLUMN przerzut_id INTEGER');
  console.log('Migracja: dodano kolumne przerzut_id do ruchy');
}
// mm_grupa: ruchy, ktore ida JEDNYM dokumentem MM (przerzut do sklepu: zamowienie + magazyn zrodlowy,
// np. 'PRZ12-K4'). Klucz w Uwagach dokumentu = 'WMS-RUCH:<mm_grupa>' (services/ruchy-gt.js).
if (!db.prepare('PRAGMA table_info(ruchy)').all().some((k) => k.name === 'mm_grupa')) {
  db.exec('ALTER TABLE ruchy ADD COLUMN mm_grupa TEXT');
  console.log('Migracja: dodano kolumne mm_grupa do ruchy');
}

// Seed z config/kartony.KARTONY gdy tabela pusta. kolejnosc = pozycja na liscie (1..N) -
// startowo mniej wiecej wg objetosci jak plik, a admin moze ja przeciagnac gdzie chce.
if (db.prepare('SELECT COUNT(*) AS c FROM kartony').get().c === 0) {
  const { KARTONY } = require('../config/kartony');
  const ins = db.prepare('INSERT INTO kartony (kod, wysokosc, szerokosc, dlugosc, kolejnosc) VALUES (?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  KARTONY.forEach((k, i) => ins.run(k.kod, k.wysokosc, k.szerokosc, k.dlugosc, i + 1));
  db.exec('COMMIT');
  console.log(`Seed: wypelniono tabele kartony z config/kartony.js (${KARTONY.length} kartonow)`);
}

// Zwroty Allegro obsluzone przyciskiem na desktopie (services/zwroty-allegro-akcje.js, 2026-12-08). Jeden wiersz
// na zwrot: zwrot wplaty w Allegro (refund_*), wnioski o prowizje (claims_json) i KFS w GT (kfs_*). Wiersz powstaje
// PRZED wyslaniem zwrotu do Allegro (stan 'start'), wiec przerwany proces zostawia slad, a ponowienie idzie po
// commandId (Allegro nie zrobi drugiego zwrotu) i po kluczu WMS-ZWROT w uwagach KFS.
db.exec(`CREATE TABLE IF NOT EXISTS zwroty_allegro (
  zwrot_id TEXT PRIMARY KEY,
  konto TEXT NOT NULL,
  numer TEXT,
  zamowienie_id TEXT,
  platnosc_id TEXT,
  fs_id INTEGER,
  fs_numer TEXT,
  kwota REAL,
  waluta TEXT,
  z_dostawa INTEGER NOT NULL DEFAULT 0,
  refund_id TEXT,
  refund_status TEXT,
  refund_blad TEXT,
  claims_json TEXT,
  kfs_json TEXT,               -- zaplanowane KFS (body /api/kfs) - ponowienie idzie z niego, nie z nowego planu
  kfs_status TEXT,             -- NULL / ok / blad / do_sprawdzenia
  kfs_numer TEXT,
  kfs_blad TEXT,
  kto TEXT,
  utworzono DATETIME DEFAULT CURRENT_TIMESTAMP,
  zmieniono DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

// PZ zwrotu (Subiekt robi ja sam przy zapisie KFS) i towary zwrotu — do przycisku „Odloz na wozek N” w karcie
// zwrotu (2026-12-08). Kolumny dokladane, bo tabela juz istnieje na produkcji.
// pz_id = dok_Id tej PZ (podpis ruchow zamykajacych kubelek zwrotu), decyzje_json = co biuro zrobilo z kazdym towarem
// po KFS (wariant U/P, reklamacja K4R) — services/zwroty-allegro-decyzje.js.
// brakuje_json = pozycje zgłoszone przez klienta, których nie było w paczce (zwrot częściowy, 7LYN 10.12)
for (const [kol, typ] of [['pz_numer', 'TEXT'], ['towary_json', 'TEXT'], ['pz_id', 'INTEGER'], ['decyzje_json', 'TEXT'], ['brakuje_json', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(zwroty_allegro)').all().some((k) => k.name === kol)) db.exec(`ALTER TABLE zwroty_allegro ADD COLUMN ${kol} ${typ}`);
}

// Nasze wyslane paczki Allegro sledzone pod „zwrot do nadawcy” (paczki nieodebrane, 2026-12-09,
// services/paczki-nieodebrane.js). Wiersz = jedna przesylka; stan: w_drodze / doreczona / zwrocona / wrocila / stara.
// allegro_paczki_zam = zamowienia, o ktorych przesylki juz pytalismy (zeby nie pytac drugi raz).
db.exec(`CREATE TABLE IF NOT EXISTS allegro_paczki (
  konto TEXT NOT NULL,
  waybill TEXT NOT NULL,
  przewoznik TEXT,
  zamowienie_id TEXT NOT NULL,
  wyslana TEXT,
  login TEXT,
  rynek TEXT,
  pozycje_json TEXT,
  stan TEXT NOT NULL DEFAULT 'w_drodze',
  zwrocona TEXT,
  wrocila TEXT,
  sprawdzona TEXT,
  nastepne TEXT,
  PRIMARY KEY (konto, waybill)
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_allegro_paczki_stan ON allegro_paczki (stan, nastepne)');
db.exec('CREATE INDEX IF NOT EXISTS idx_allegro_paczki_zam ON allegro_paczki (zamowienie_id)');
db.exec(`CREATE TABLE IF NOT EXISTS allegro_paczki_zam (
  konto TEXT NOT NULL,
  zamowienie_id TEXT NOT NULL,
  przesylek INTEGER NOT NULL DEFAULT 0,
  proby INTEGER NOT NULL DEFAULT 0,
  sprawdzone TEXT,
  PRIMARY KEY (konto, zamowienie_id)
)`);

// „Paczka jest u nas” (2026-12-09): magazynier / biuro potwierdza, ze nieodebrana paczka wrocila, gdy sledzenie
// przewoznika tego nie pokazuje (InPost, Allegro CZ zostaja na „zwrocona do nadawcy”). Odblokowuje przycisk zwrotu.
db.exec(`CREATE TABLE IF NOT EXISTS allegro_nieodebrane_u_nas (
  konto TEXT NOT NULL,
  zamowienie_id TEXT NOT NULL,
  kiedy TEXT NOT NULL,
  kto TEXT,
  PRIMARY KEY (konto, zamowienie_id)
)`);

// Seed: pierwszy admin, gdy brak uzytkownikow (bez PIN - mozna od razu wejsc i zalozyc reszte).
if (db.prepare('SELECT COUNT(*) AS c FROM uzytkownicy').get().c === 0) {
  db.prepare("INSERT INTO uzytkownicy (imie, rola) VALUES ('Admin', 'admin')").run();
  console.log("Seed: utworzono uzytkownika 'Admin' (rola admin, bez PIN)");
}

module.exports = db;
