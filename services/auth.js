'use strict';

// Logowanie/sesje (Faza A#4). PIN opcjonalny (hasz scrypt + sol). "Kto" wyprowadzany
// z tokenu sesji, nie z pola tekstowego (backend = zrodlo prawdy, CLAUDE.md zasada 5).

const crypto = require('crypto');
const db = require('../db/database');
const awarie = require('./awarie');

const WAZNOSC_MS = 12 * 60 * 60 * 1000; // sesja wygasa po 12h bezczynnosci

// --- PIN ---

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return { hash, salt };
}

function sprawdzPin(pin, hash, salt) {
  if (!hash || !salt) return false;
  const wyliczony = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  const a = Buffer.from(wyliczony, 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// --- sesje ---

function utworzSesje(uzytkownik) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sesje (token, uzytkownik_id, imie, rola) VALUES (?, ?, ?, ?)')
    .run(token, uzytkownik.id, uzytkownik.imie, uzytkownik.rola);
  return token;
}

function usunSesje(token) {
  db.prepare('DELETE FROM sesje WHERE token = ?').run(token);
}

// Zwraca sesje dla tokenu albo null. Odswieza ostatnia_aktywnosc; wygasa po WAZNOSC_MS.
function sesjaZTokenu(token) {
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sesje WHERE token = ?').get(token);
  if (!s) return null;
  if (Date.now() - new Date(s.ostatnia_aktywnosc + 'Z').getTime() > WAZNOSC_MS) {
    db.prepare('DELETE FROM sesje WHERE token = ?').run(token);
    return null;
  }
  db.prepare("UPDATE sesje SET ostatnia_aktywnosc = CURRENT_TIMESTAMP WHERE token = ?").run(token);
  return s;
}

function tokenZadania(req) {
  return req.get('x-wms-token') || (req.body && req.body.token) || null;
}

// --- middleware ---

// Rozwiazuje sesje (jesli jest) i dokleja req.uzytkownik. Nie blokuje.
function opcjonalnaSesja(req, res, next) {
  req.uzytkownik = sesjaZTokenu(tokenZadania(req)) || null;
  next();
}

// Wymaga zalogowania. Dla metod zmieniajacych dane WSTRZYKUJE operatora z sesji do
// req.body.operator (nadpisuje to, co przyslal klient) - dzieki temu "kto" jest
// wiarygodne, a istniejace handlery (routes/*) nie musza byc zmieniane.
function wymagajSesji(req, res, next) {
  const s = sesjaZTokenu(tokenZadania(req));
  if (!s) return res.status(401).json({ blad: 'Wymagane logowanie (wybierz profil)' });
  req.uzytkownik = s;
  if (req.body && typeof req.body === 'object') req.body.operator = s.imie;
  next();
}

// Jak wyzej, ale tylko dla metod zmieniajacych stan (POST/PUT/DELETE/PATCH); GET przepuszcza.
function wymagajSesjiNaZapisie(req, res, next) {
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) return wymagajSesji(req, res, next);
  return opcjonalnaSesja(req, res, next);
}

function wymagajAdmin(req, res, next) {
  const s = sesjaZTokenu(tokenZadania(req));
  if (!s) return res.status(401).json({ blad: 'Wymagane logowanie' });
  if (s.rola !== 'admin') return res.status(403).json({ blad: 'Ta operacja wymaga uprawnien administratora' });
  req.uzytkownik = s;
  next();
}

// Dostep tylko dla wymienionych rol - takze ODCZYT (inaczej niz wymagajSesjiNaZapisie).
// Uzycie: wymagajRoli('admin', 'biuro'). Rola 'biuro' = ceny i sprzedaz (Cennik, Zadanie
// sprzedazowe); poza tym dziala jak magazynier. Ukrycie zakladki na desktopie to tylko UX -
// zamkiem jest ten middleware (CLAUDE.md zasada 5).
function wymagajRoli(...role) {
  return function (req, res, next) {
    const s = sesjaZTokenu(tokenZadania(req));
    if (!s) return res.status(401).json({ blad: 'Wymagane logowanie' });
    if (!role.includes(s.rola)) return res.status(403).json({ blad: 'Brak uprawnień (wymagana rola: ' + role.join(' / ') + ')' });
    req.uzytkownik = s;
    if (req.body && typeof req.body === 'object') req.body.operator = s.imie;
    next();
  };
}

// Rola 'uczen' = Sciezki + zwroty. Zwrot to tez obchod z checklista (wozek zamiast alejki),
// dlatego kafel Zwroty siedzi w menu Sciezek na Zebrze, a nie w menu glownym.
//
// UWAGA - blokuje TAKZE odczyty, wbrew temu co mowil tu wczesniejszy komentarz. Na GET
// wymagajSesjiNaZapisie woła opcjonalnaSesja, a ta USTAWIA req.uzytkownik, wiec zalogowany
// uczen jest tu widoczny rowniez na GET. Zostawiamy to tak (domyslnie zamkniete) i po prostu
// przepuszczamy imiennie te odczyty, ktorych uczen potrzebuje do pracy.
//
// Uzycie: blokujUcznia() - cala trasa zamknieta; blokujUcznia(['/rozloz']) - wymieniona
// podsciezka przepuszczona; blokujUcznia(['GET /skan']) - przepuszczona TYLKO ta metoda.
// Dopasowanie dokladne albo prefiksowe, wiec '/kod' lapie tez '/kod/M2-J14-P2'. req.path jest
// liczony WZGLEDEM MOUNTA (app.use strzyga prefiks), wiec podajemy '/rozloz', a nie
// '/api/ruchy/rozloz'.
//
// Forma z metoda jest dla przepustek czysto ODCZYTOWYCH (sprawdzarka na Zebrze): gdy ktos
// kiedys dopisze POST-a pod tym samym prefiksem, uczen nie dostanie go w pakiecie z odczytem.
// Bez tego uprawnienie znaczyloby „ta podsciezka", a chcemy, by znaczylo „podglad".
//
// Przepuszczona trasa MUSI sama dociagnac regule, jesli obsluguje wiecej niz jeden przypadek
// - patrz POST /ruchy/rozloz, gdzie uczen moze rozlozyc WYLACZNIE kubelek 'zwrot'.
function blokujUcznia(przepusc = []) {
  const wzorce = przepusc.map((wpis) => {
    const czesci = String(wpis).trim().split(/\s+/);
    return czesci.length > 1
      ? { metoda: czesci[0].toUpperCase(), sciezka: czesci[1] }
      : { metoda: null, sciezka: czesci[0] };
  });
  return function (req, res, next) {
    if (!req.uzytkownik || req.uzytkownik.rola !== 'uczen') return next();
    const sciezka = req.path.replace(/\/+$/, '') || '/';
    const wolno = wzorce.some((w) => (!w.metoda || w.metoda === req.method)
      && (sciezka === w.sciezka || sciezka.startsWith(w.sciezka + '/')));
    if (wolno) return next();
    return res.status(403).json({ blad: 'Rola „uczen" ma dostep tylko do Sciezek, zwrotow i podgladu' });
  };
}

// Rola 'sklep' (pracownik sklepu stacjonarnego, strona /sklep/) = przeglad towaru i zamowienia
// przerzutow do sklepu. Zapisy (POST/PUT/DELETE/PATCH) wolno jej WYLACZNIE pod wymienionymi
// prefiksami - reszta API to robota hali (ruchy, MM, lokalizacje), a wymagajSesjiNaZapisie
// przepuszcza kazdego zalogowanego. Allow-lista, wiec nowa trasa jest dla sklepu domyslnie zamknieta.
// Odczyty zostaja otwarte jak dla kazdego (stany, zdjecia); koszt zakupu i tak stoi za wymagajRoli.
function ograniczSklep(przepusc = []) {
  return function (req, res, next) {
    if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) return next();
    const t = tokenZadania(req);
    if (!t) return next();
    const s = sesjaZTokenu(t);
    if (!s || s.rola !== 'sklep') return next();
    const sciezka = req.path.replace(/\/+$/, '') || '/';
    if (przepusc.some((p) => sciezka === p || sciezka.startsWith(p + '/'))) return next();
    return res.status(403).json({ blad: 'Rola „sklep" może tylko składać zamówienia do sklepu' });
  };
}

// sprzatanie wygaslych sesji (wolane z joba)
function sprzatnijSesje() {
  try {
    const prog = new Date(Date.now() - WAZNOSC_MS).toISOString().slice(0, 19).replace('T', ' ');
    db.prepare('DELETE FROM sesje WHERE ostatnia_aktywnosc < ?').run(prog);
  } catch (e) {
    awarie.blad('auth', `sprzatanie sesji: ${e.message}`);
  }
}

module.exports = {
  hashPin, sprawdzPin, utworzSesje, usunSesje, sesjaZTokenu, tokenZadania,
  opcjonalnaSesja, wymagajSesji, wymagajSesjiNaZapisie, wymagajAdmin, wymagajRoli, blokujUcznia, ograniczSklep, sprzatnijSesje,
};
