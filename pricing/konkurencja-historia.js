'use strict';

// Historia konkurencji Allegro (od 2026-12-09, prośba usera): przy każdym sprawdzeniu Niezbędnika zapisujemy, co się
// zmieniło u konkurentów (oferta nowa / cena / stan / popularność / zniknęła) i jeden wiersz przeglądu (ilu konkurentów,
// suma ich stanu, najniższa cena). Po co: spadek liczby konkurentów i ich stanu to sygnał do podniesienia ceny,
// a „słaba ręka” (1–2 szt.) potwierdza się dopiero, gdy widać, że naprawdę schodzi (yupiPL na HASF8107: 1 szt. → oferta
// nieaktywna). allegro_konkurencja trzyma tylko OSTATNI wynik, więc bez tego nie było jak tego sprawdzić.
//
// Zapisujemy ZMIANY, nie pełne listy: ~10 tys. sprawdzeń dziennie × ~20 ofert to za dużo na pełne kopie. Pierwsze
// sprawdzenie EAN-u (brak poprzedniego wyniku) zapisuje stan wyjściowy (zdarzenie „start”). Naszych ofert nie
// zapisujemy — znamy je z oferty i decyzji.
//
// Wynik Niezbędnika ma najwyżej 60 ofert (wszystkich > długości listy = lista ucięta). Oferta, która zniknęła z uciętej
// listy, a była droższa od najdroższej w nowej liście, mogła po prostu z niej wypaść — zdarzenie „poza_lista”, nie „znikla”.

const TRZYMAJ_DNI = 90;

const czyNasza = (c, nasze) => nasze.has(String(c.sprzedawca)) || nasze.has(String(c.login || '').toLowerCase());
const kluczOferty = (c) => String(c.oferta ?? `${c.login}|${c.cena}`);
const liczba = (v) => (v == null ? null : Number(v));

// stare / nowe — oferty w kształcie zWyniku (stare = null: pierwszy wynik EAN-u). Zwraca listę zdarzeń.
function zmianyOfert(stare, nowe, nasze, { wszystkich = null } = {}) {
  const teraz = (nowe || []).filter((c) => !czyNasza(c, nasze));
  if (stare == null) return teraz.map((c) => ({ zdarzenie: 'start', ...pola(c) }));
  const przed = new Map(stare.filter((c) => !czyNasza(c, nasze)).map((c) => [kluczOferty(c), c]));
  const wynik = [];
  for (const c of teraz) {
    const s = przed.get(kluczOferty(c));
    przed.delete(kluczOferty(c));
    if (!s) { wynik.push({ zdarzenie: 'nowa', ...pola(c) }); continue; }
    if (liczba(s.cena) !== liczba(c.cena) || liczba(s.stan) !== liczba(c.stan) || liczba(s.popularnosc) !== liczba(c.popularnosc)) {
      wynik.push({ zdarzenie: 'zmiana', ...pola(c), cena_przed: liczba(s.cena), stan_przed: liczba(s.stan) });
    }
  }
  const ucieta = wszystkich != null && wszystkich > (nowe || []).length;
  const maxNowa = Math.max(...(nowe || []).map((c) => Number(c.cena) || 0), 0);
  for (const s of przed.values()) {
    const wypadla = ucieta && Number(s.cena) >= maxNowa;
    wynik.push({ zdarzenie: wypadla ? 'poza_lista' : 'znikla', ...pola(s), cena: null, stan: null, popularnosc: null,
      cena_przed: liczba(s.cena), stan_przed: liczba(s.stan) });
  }
  return wynik;
}
const pola = (c) => ({ oferta: c.oferta == null ? null : String(c.oferta), sprzedawca: c.sprzedawca == null ? null : String(c.sprzedawca),
  login: c.login ?? null, cena: liczba(c.cena), stan: liczba(c.stan), popularnosc: liczba(c.popularnosc), firma: c.firma == null ? null : (c.firma ? 1 : 0) });

// Jeden wiersz na sprawdzenie. konk — wynik konkurenci() (te oferty, które liczy repricer: firma, stan ≥ minStan).
function przeglad(oferty, nasze, konk, wszystkich = null) {
  const obce = (oferty || []).filter((c) => !czyNasza(c, nasze));
  const ceny = obce.map((c) => Number(c.cena)).filter((v) => v > 0);
  return {
    ofert: obce.length,
    ofert_repricer: konk.lista.length,
    stan_suma: obce.reduce((a, c) => a + (Number(c.stan) || 0), 0),
    stan_repricer: konk.lista.reduce((a, c) => a + (Number(c.stan) || 0), 0),
    min_cena: ceny.length ? Math.min(...ceny) : null,
    min_repricer: konk.lista.length ? konk.lista[0].cena : null,
    wszystkich,
  };
}

function przygotuj(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS allegro_konk_hist (
    id          INTEGER PRIMARY KEY,
    klucz       TEXT NOT NULL,              -- jak allegro_konkurencja.ean (PL goły EAN, zagranica „cz:…”)
    czas        TEXT NOT NULL,              -- czas sprawdzenia (UTC)
    zdarzenie   TEXT NOT NULL,              -- start | nowa | zmiana | znikla | poza_lista
    oferta      TEXT, sprzedawca TEXT, login TEXT,
    cena        REAL, stan INTEGER, popularnosc INTEGER, firma INTEGER,
    cena_przed  REAL, stan_przed INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_konk_hist_klucz ON allegro_konk_hist (klucz, czas)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_konk_hist_login ON allegro_konk_hist (login, czas)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_konk_hist_czas ON allegro_konk_hist (czas)');
  db.exec(`CREATE TABLE IF NOT EXISTS allegro_konk_przeglad (
    klucz          TEXT NOT NULL,
    czas           TEXT NOT NULL,
    ofert          INTEGER,                 -- oferty innych sprzedawców w wyniku
    ofert_repricer INTEGER,                 -- z tego liczone przez repricer (firma, stan ≥ minStan)
    stan_suma      INTEGER,
    stan_repricer  INTEGER,
    min_cena       REAL,
    min_repricer   REAL,
    wszystkich     INTEGER,                 -- ile ofert znalazło Allegro (wynik ma ≤ 60)
    zmian          INTEGER,                 -- ile zdarzeń zapisano w allegro_konk_hist
    PRIMARY KEY (klucz, czas)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_konk_przeglad_czas ON allegro_konk_przeglad (czas)');
  const hist = db.prepare(`INSERT INTO allegro_konk_hist (klucz, czas, zdarzenie, oferta, sprzedawca, login, cena, stan, popularnosc, firma, cena_przed, stan_przed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const prz = db.prepare(`INSERT OR REPLACE INTO allegro_konk_przeglad (klucz, czas, ofert, ofert_repricer, stan_suma, stan_repricer, min_cena, min_repricer, wszystkich, zmian)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  return {
    // Wołane w transakcji odbioru raportu. stareJson — allegro_konkurencja.oferty sprzed nadpisania (null = brak).
    zapisz(klucz, czas, stareJson, nowe, nasze, konk, wszystkich) {
      let stare = null;
      if (stareJson) { try { stare = JSON.parse(stareJson); } catch { stare = null; } }
      const z = zmianyOfert(stare, nowe, nasze, { wszystkich });
      for (const e of z) hist.run(klucz, czas, e.zdarzenie, e.oferta, e.sprzedawca, e.login, e.cena, e.stan, e.popularnosc, e.firma, e.cena_przed ?? null, e.stan_przed ?? null);
      const p = przeglad(nowe, nasze, konk, wszystkich);
      prz.run(klucz, czas, p.ofert, p.ofert_repricer, p.stan_suma, p.stan_repricer, p.min_cena, p.min_repricer, p.wszystkich, z.length);
      return z.length;
    },
    sprzataj(dni = TRZYMAJ_DNI) {
      db.prepare("DELETE FROM allegro_konk_hist WHERE czas < datetime('now', ?)").run(`-${dni} days`);
      db.prepare("DELETE FROM allegro_konk_przeglad WHERE czas < datetime('now', ?)").run(`-${dni} days`);
    },
  };
}

module.exports = { zmianyOfert, przeglad, przygotuj, TRZYMAJ_DNI };
