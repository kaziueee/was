'use strict';

// Baza obsługi klienta — OSOBNY plik `db/obsluga.db` (OBSLUGA_DB nadpisuje). Trzyma treść wiadomości klientów,
// więc nie miesza się z wms.db (stany) ani pricing.db (ceny): da się ją objąć własną retencją i własnym dostępem.
// Pisze worker WMS-Pricing (synchronizacja, obsluga/sync-allegro.js) i skrypt ręczny; WMS czyta do ekranu.
// Projekt: docs/obsluga-klienta-allegro.md.
//
// Tabele:
//   watki       — wątki Centrum Wiadomości (COMMON / POST_PURCHASE_ISSUE) + kto ma ruch (`czeka`)
//                 + ręczne „załatwione” z ekranu (`zalatwione`, `zalatwione_przez`)
//   wiadomosci  — wiadomości (Allegro oddaje 20 najnowszych na wątek — zbieramy je przy każdej zmianie)
//   sprawy      — dyskusje i reklamacje z /sale/issues (z terminem decyzji) + kto ma ruch w ich rozmowie
//   sprawy_wiadomosci — rozmowa w sprawie (/sale/issues/{id}/chat)
//   zamowienia  — zamówienia rozmówców: tylko pola potrzebne do odpowiedzi (bez adresu, imienia, telefonu)
//   przesylki   — numer przesyłki + ostatni status przewoźnika
//   szkice      — szkice odpowiedzi AI (każda próba, z kosztem i błędem)
//   tlumaczenia, podsumowania — tłumaczenia wiadomości na PL i podsumowania wątków (AI)
//   sellasist   — indeks zamówień Sellasist: numer z platformy → list przewozowy, przewoźnik, faktura FS
//   stan        — znaczniki synchronizacji

const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.OBSLUGA_DB || path.join(__dirname, '..', 'db', 'obsluga.db');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 15000');   // przed WAL — patrz pricing/db.js
db.exec('PRAGMA journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS watki (
  id              TEXT PRIMARY KEY,     -- id wątku Allegro
  konto           TEXT NOT NULL,        -- EKAJTEK | NATROPIE
  typ             TEXT,                 -- COMMON | POST_PURCHASE_ISSUE
  podtyp          TEXT,                 -- PACKAGE_DELAYED, PACKAGE_LOST, … (Problem z zakupem)
  status          TEXT,                 -- OPEN | CLOSED
  przeczytany     INTEGER,              -- flaga „przeczytane w panelu” Allegro (NIE „odpowiedziane”)
  utworzony       TEXT,
  ostatnia        TEXT,                 -- lastMessageDateTime (UTC ISO)
  rozmowca_login  TEXT,
  rozmowca_rola   TEXT,                 -- BUYER | USER
  zamowienie_id   TEXT,                 -- z wątku (Problem z zakupem) albo z wiadomości
  czeka           INTEGER NOT NULL DEFAULT 0,   -- 1 = ostatnia ludzka wiadomość od klienta / obsługi Allegro
  ostatni_autor   TEXT,
  ostatnia_od_klienta TEXT,
  wiadomosci_pobrano TEXT,              -- kiedy ostatnio dociągnięte wiadomości
  pobrano         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_watki_konto_ost ON watki(konto, ostatnia);
CREATE INDEX IF NOT EXISTS idx_watki_czeka ON watki(czeka, ostatnia_od_klienta);
CREATE INDEX IF NOT EXISTS idx_watki_login ON watki(konto, rozmowca_login);

CREATE TABLE IF NOT EXISTS wiadomosci (
  id            TEXT PRIMARY KEY,
  watek_id      TEXT NOT NULL,
  konto         TEXT NOT NULL,
  czas          TEXT,
  typ           TEXT,                   -- MESSAGE_CENTER | MAIL (odpowiedź mailem przez allegromail) | ASK_QUESTION
  status        TEXT,
  autor_login   TEXT,
  autor_rola    TEXT,                   -- BUYER | SELLER | CONSULTANT | CHATBOT | SYSTEM
  tekst         TEXT NOT NULL DEFAULT '',
  temat         TEXT,
  oferta_id     TEXT,
  zamowienie_id TEXT,
  zalaczniki    TEXT NOT NULL DEFAULT '[]',   -- JSON [{id, nazwa, typ, rozmiar}] — same metadane, pliki na żądanie
  ma_dodatkowe  INTEGER NOT NULL DEFAULT 0,
  pobrano       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_wiad_watek ON wiadomosci(watek_id, czas);

CREATE TABLE IF NOT EXISTS sprawy (
  id              TEXT PRIMARY KEY,
  konto           TEXT NOT NULL,
  typ             TEXT,                 -- CLAIM (reklamacja) | DISPUTE (dyskusja)
  numer           TEXT,
  temat           TEXT,
  status          TEXT,                 -- CLAIM_SUBMITTED / _ACCEPTED / _REJECTED, DISPUTE_…
  termin_statusu  TEXT,
  termin_decyzji  TEXT,                 -- decisionDueDate — „pilne” na ekranie
  czat_aktywny    INTEGER NOT NULL DEFAULT 0,
  zwrot_wymagany  INTEGER,
  otwarto         TEXT,
  zamowienie_id   TEXT,
  kupujacy_login  TEXT,
  oferta_id       TEXT,
  ilosc           INTEGER,
  powod           TEXT,
  powod_opis      TEXT,
  oczekiwania     TEXT NOT NULL DEFAULT '[]',
  wiadomosci      INTEGER NOT NULL DEFAULT 0,
  ostatnia        TEXT,
  pobrano         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sprawy_status ON sprawy(konto, status, termin_decyzji);

-- Rozmowa wewnątrz reklamacji / dyskusji (/sale/issues/{id}/chat) — osobny kanał niż Centrum Wiadomości.
CREATE TABLE IF NOT EXISTS sprawy_wiadomosci (
  id            TEXT PRIMARY KEY,
  sprawa_id     TEXT NOT NULL,
  konto         TEXT NOT NULL,
  czas          TEXT,
  autor_login   TEXT,
  autor_rola    TEXT,                   -- BUYER | SELLER | SYSTEM (Allegro)
  tekst         TEXT NOT NULL DEFAULT '',
  zalaczniki    TEXT NOT NULL DEFAULT '[]',   -- JSON [{nazwa}] — adresów plików nie trzymamy
  pobrano       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_spr_wiad ON sprawy_wiadomosci(sprawa_id, czas);

CREATE TABLE IF NOT EXISTS zamowienia (
  id              TEXT PRIMARY KEY,     -- checkout form id
  konto           TEXT NOT NULL,
  kupujacy_login  TEXT,
  status          TEXT,
  realizacja      TEXT,                 -- fulfillment.status (NEW, PROCESSING, SENT, …)
  rynek           TEXT,                 -- allegro-pl / -cz / -sk / -hu → język odpowiedzi
  dostawa         TEXT,
  kwota           REAL,
  waluta          TEXT,
  kupiono         TEXT,
  zmieniono       TEXT,
  pozycje         TEXT NOT NULL DEFAULT '[]',
  pobrano         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_zam_login ON zamowienia(konto, kupujacy_login, kupiono);

CREATE TABLE IF NOT EXISTS przesylki (
  zamowienie_id   TEXT NOT NULL,
  numer           TEXT NOT NULL,        -- waybill
  przewoznik      TEXT,                 -- carrierId (ALLEGRO, INPOST, DHL, PACKETA, …)
  status          TEXT,                 -- ostatni status śledzenia
  status_czas     TEXT,
  status_opis     TEXT,
  sprawdzono      TEXT,
  PRIMARY KEY (zamowienie_id, numer)
);

-- Szkice odpowiedzi AI (obsluga/szkic.js): każda próba, także nieudana (blad), z kosztem — do oceny jakości
-- i do decyzji, które kategorie nadają się kiedyś do automatu.
CREATE TABLE IF NOT EXISTS szkice (
  id          INTEGER PRIMARY KEY,
  obiekt      TEXT NOT NULL,            -- watek | sprawa
  obiekt_id   TEXT NOT NULL,
  konto       TEXT,
  czas        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  kto         TEXT,                     -- kto kliknął „Przygotuj szkic”
  model       TEXT,
  wskazowka   TEXT,                     -- wskazówka pracownika dla AI
  kategoria   TEXT,
  jezyk       TEXT,
  szkic       TEXT,
  szkic_pl    TEXT,
  potrzebuje  TEXT,                     -- JSON [..] — co pracownik musi ustalić przed wysłaniem
  pewnosc     TEXT,
  tokeny_we   INTEGER,
  tokeny_wy   INTEGER,
  koszt_usd   REAL,
  ms          INTEGER,
  blad        TEXT                      -- NULL = szkic powstał
);
CREATE INDEX IF NOT EXISTS idx_szkice_obiekt ON szkice(obiekt, obiekt_id, id);

-- Tłumaczenia wiadomości na polski (obsluga/szkic.js przetlumaczIPodsumuj). '' = wiadomość była po polsku.
CREATE TABLE IF NOT EXISTS tlumaczenia (
  wiadomosc_id TEXT PRIMARY KEY,         -- id z wiadomosci albo sprawy_wiadomosci
  tekst_pl     TEXT NOT NULL DEFAULT '',
  model        TEXT,
  czas         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Podsumowania wątków / spraw (najnowsze wygrywa; ostatnia_wiadomosc mówi, czy jest aktualne).
CREATE TABLE IF NOT EXISTS podsumowania (
  id                 INTEGER PRIMARY KEY,
  obiekt             TEXT NOT NULL,      -- watek | sprawa
  obiekt_id          TEXT NOT NULL,
  czas               TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  kto                TEXT,
  podsumowanie       TEXT,
  otwarte            TEXT NOT NULL DEFAULT '[]',
  uwagi              TEXT NOT NULL DEFAULT '[]',
  ostatnia_wiadomosc TEXT,               -- czas ostatniej wiadomości w chwili podsumowania
  model              TEXT,
  koszt_usd          REAL
);
CREATE INDEX IF NOT EXISTS idx_podsum_obiekt ON podsumowania(obiekt, obiekt_id, id);

-- Indeks zamówień Sellasist (obsluga/sellasist-zamowienia.js): numer z platformy → list przewozowy i faktura.
CREATE TABLE IF NOT EXISTS sellasist (
  id          INTEGER PRIMARY KEY,       -- id zamówienia w Sellasist
  zewn_id     TEXT,                      -- numer zamówienia na platformie (Amazon 028-…, Empik …-A, Kaufland …)
  zewn_typ    TEXT,                      -- amazon | kaufland | empik | … (external_type albo source)
  status      TEXT,
  przewoznik  TEXT,                      -- metoda wysyłki (shipment.name), np. „DHL DE Connect”
  numer_listu TEXT,
  faktura     TEXT,                      -- „FS 135891/K4/2026”
  data        TEXT,
  pobrano     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sellasist_zewn ON sellasist(zewn_id);

CREATE TABLE IF NOT EXISTS stan (
  klucz   TEXT PRIMARY KEY,
  wartosc TEXT,
  czas    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

// Kolumny dołożone po pierwszym wdrożeniu (stara baza nie ma ich w CREATE TABLE).
const kolSpraw = db.prepare('PRAGMA table_info(sprawy)').all().map((k) => k.name);
if (!kolSpraw.includes('czeka')) db.exec('ALTER TABLE sprawy ADD COLUMN czeka INTEGER NOT NULL DEFAULT 0');
if (!kolSpraw.includes('ostatni_autor')) db.exec('ALTER TABLE sprawy ADD COLUMN ostatni_autor TEXT');
if (!kolSpraw.includes('rozmowa_pobrano')) db.exec('ALTER TABLE sprawy ADD COLUMN rozmowa_pobrano TEXT');

// „Załatwione” — ręczne zdjęcie wątku z „Czeka na nas” na ekranie (bez wysyłki do klienta). Pisze WMS-Node
// (routes/obsluga.js), synchronizacja tych kolumn nie dotyka. Działa do następnej wiadomości klienta.
const kolWatkow = db.prepare('PRAGMA table_info(watki)').all().map((k) => k.name);
if (!kolWatkow.includes('zalatwione')) db.exec('ALTER TABLE watki ADD COLUMN zalatwione TEXT');
if (!kolWatkow.includes('zalatwione_przez')) db.exec('ALTER TABLE watki ADD COLUMN zalatwione_przez TEXT');
// Kanały poza Allegro (poczta: obsluga/sync-poczta.js): kanal = allegro | amazon | kaufland | empik | emag | sklep | mail,
// rynek = np. DE (Amazon), temat = temat maila. Wątki pocztowe mają id „mail:…” i konto = skrzynka (INFO / ZAKUPY).
if (!kolWatkow.includes('kanal')) db.exec("ALTER TABLE watki ADD COLUMN kanal TEXT NOT NULL DEFAULT 'allegro'");
if (!kolWatkow.includes('rynek')) db.exec('ALTER TABLE watki ADD COLUMN rynek TEXT');
if (!kolWatkow.includes('temat')) db.exec('ALTER TABLE watki ADD COLUMN temat TEXT');
// Triaż AI wątków pocztowych (obsluga/triaz.js): rodzaj (klient / kontrahent / oferta / spam / powiadomienie),
// czy wymaga odpowiedzi, krótki powód i kiedy oceniono (nowa wiadomość klienta po tej chwili = ocena od nowa).
for (const [k, typ] of [['triaz', 'TEXT'], ['triaz_odp', 'INTEGER'], ['triaz_powod', 'TEXT'], ['triaz_czas', 'TEXT']]) {
  if (!kolWatkow.includes(k)) db.exec(`ALTER TABLE watki ADD COLUMN ${k} ${typ}`);
}

// Zamówienia Amazon (obsluga/amazon-zamowienia.js): termin wysyłki i okno dostawy z SP-API.
const kolZam = db.prepare('PRAGMA table_info(zamowienia)').all().map((k) => k.name);
for (const k of ['termin_wysylki', 'dostawa_od', 'dostawa_do']) if (!kolZam.includes(k)) db.exec(`ALTER TABLE zamowienia ADD COLUMN ${k} TEXT`);

// 2026-11-29: tłumaczenia maili z platform robione przed czyszczeniem szablonów (obsluga/szablony-model.js) zawierały
// przetłumaczone stopki i linki — kasujemy je raz; ekran przetłumaczy czystą treść przy następnym otwarciu.
if (!db.prepare("SELECT 1 FROM stan WHERE klucz = 'tlumaczenia_szablony_v1'").get()) {
  db.exec(`DELETE FROM tlumaczenia WHERE wiadomosc_id IN (SELECT m.id FROM wiadomosci m JOIN watki w ON w.id = m.watek_id
    WHERE m.typ = 'EMAIL' AND w.kanal IN ('amazon', 'kaufland', 'empik', 'mediaexpert'));
    INSERT OR IGNORE INTO stan (klucz, wartosc, czas) VALUES ('tlumaczenia_szablony_v1', '1', CURRENT_TIMESTAMP);`);
}

const stan = {
  get: (k) => db.prepare('SELECT wartosc FROM stan WHERE klucz = ?').get(k)?.wartosc ?? null,
  set: (k, v) => db.prepare(`INSERT INTO stan (klucz, wartosc, czas) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT (klucz) DO UPDATE SET wartosc = excluded.wartosc, czas = CURRENT_TIMESTAMP`).run(k, v == null ? null : String(v)),
};

// Upsert wiersza z obiektu (kolumny = klucze obiektu; `pobrano` zawsze teraz).
function zapisz(tabela, wiersz, klucz = ['id']) {
  const kol = Object.keys(wiersz);
  const aktual = kol.filter((k) => !klucz.includes(k)).map((k) => `${k} = excluded.${k}`);
  const maPobrano = ['watki', 'wiadomosci', 'sprawy', 'sprawy_wiadomosci', 'zamowienia'].includes(tabela);
  const sql = `INSERT INTO ${tabela} (${kol.join(', ')}) VALUES (${kol.map(() => '?').join(', ')})
    ON CONFLICT (${klucz.join(', ')}) DO UPDATE SET ${[...aktual, ...(maPobrano ? ['pobrano = CURRENT_TIMESTAMP'] : [])].join(', ')}`;
  db.prepare(sql).run(...kol.map((k) => wiersz[k]));
}

module.exports = { db, DB_PATH, stan, zapisz };
