'use strict';

// Ekran „Obsługa” (desktop) — odczyt db/obsluga.db, którą pisze synchronizacja w workerze WMS-Pricing
// (obsluga/sync-allegro.js). Ta trasa nie wysyła wiadomości i nie dotyka Allegro; zapisuje tylko lokalne „załatwione”
// i szkice AI (obsluga/szkic.js — Claude API dostaje treść rozmowy bez loginu, numeru zamówienia i danych adresowych).
// Dostęp: admin + biuro (app.js, auth.wymagajRoli) — także na odczyt, bo to dane osobowe klientów.
// Projekt: docs/obsluga-klienta-allegro.md.
//
//   GET /api/obsluga/podsumowanie   — liczniki per konto + czas ostatniej synchronizacji
//   GET /api/obsluga/watki          — lista (?konto=&widok=czeka|problem|zalatwione|wszystkie&szukaj=&limit=)
//   POST /api/obsluga/watki/:id/zalatwione — ręczne „załatwione” bez wysyłki ({cofnij:true} zdejmuje)
//   POST /api/obsluga/watki/:id/szkic, /sprawy/:id/szkic — szkic odpowiedzi AI ({wskazowka}); tylko tekst do skopiowania
//   GET /api/obsluga/watki/:id      — wątek: wiadomości, zamówienia rozmówcy z przesyłkami, sprawy, towar ze stanem
//   GET /api/obsluga/sprawy         — reklamacje i dyskusje (?konto=&widok=otwarte|wszystkie&szukaj=)
//   GET /api/obsluga/sprawy/:id     — sprawa: rozmowa, zamówienie z przesyłką, towar, wątki tego klienta

const express = require('express');
const { db, stan } = require('../obsluga/db');
const szkice = require('../obsluga/szkic');

const router = express.Router();

const KONTA = { EKAJTEK: 'ekajtek', NATROPIE: 'NaTropie', INFO: 'info@', ZAKUPY: 'zakupy@' };
const KANALY = new Set(['allegro', 'amazon', 'kaufland', 'empik', 'emag', 'sklep', 'mail']);

// Kiedy sprawa (reklamacja / dyskusja) naprawdę czeka. `sprawy.czeka` liczy synchronizacja z rozmowy (obsluga/model.js
// stanSprawy), ale bez wieku: po uznaniu reklamacji klient często pisze ostatni („dziękuję”) i czat zostaje otwarty, więc
// takie sprawy wisiałyby latami (produkcja 2026-11-29: 30 z 54 „czekających” miało ostatnią wiadomość sprzed > 30 dni,
// część > 90). Reklamacja złożona czeka zawsze (decyzja z terminem); reszta — tylko gdy rozmowa ruszyła się w
// SPRAWA_CZEKA_DNI. Liczone przy odczycie, więc stare sprawy schodzą same, bez przeliczania bazy.
const SPRAWA_CZEKA_DNI = 14;
// Wątek czeka, dopóki ktoś nie oznaczył go „załatwione” — a oznaczenie traci moc przy nowej wiadomości klienta
// (ISO w obu kolumnach, więc porównanie napisów = porównanie czasu).
const CZEKA_WATEK = `(w.czeka = 1 AND (w.zalatwione IS NULL OR w.ostatnia_od_klienta > w.zalatwione))`;
const CZEKA_SPRAWA = `(s.czeka = 1 AND (s.status = 'CLAIM_SUBMITTED' OR julianday('now') - julianday(s.ostatnia) <= ${SPRAWA_CZEKA_DNI}))`;
const LIMIT_MAX = 500;
const json = (s, dom) => { try { return JSON.parse(s); } catch { return dom; } };

router.get('/podsumowanie', (req, res) => {
  const konta = db.prepare(`
    SELECT w.konto,
           SUM(${CZEKA_WATEK}) AS czeka,
           SUM(${CZEKA_WATEK} AND w.typ = 'POST_PURCHASE_ISSUE') AS czeka_problem,
           SUM(w.typ = 'POST_PURCHASE_ISSUE' AND w.status = 'OPEN') AS problem_otwarte,
           MIN(CASE WHEN ${CZEKA_WATEK} THEN w.ostatnia_od_klienta END) AS najstarsze_czeka,
           COUNT(*) AS watki
      FROM watki w GROUP BY w.konto`).all();
  const sprawy = db.prepare(`
    SELECT s.konto, SUM(${CZEKA_SPRAWA}) AS czeka, SUM(s.status = 'CLAIM_SUBMITTED') AS do_decyzji,
           MIN(CASE WHEN s.status = 'CLAIM_SUBMITTED' THEN s.termin_decyzji END) AS najblizszy_termin
      FROM sprawy s GROUP BY s.konto`).all();
  res.json({
    konta: konta.map((k) => ({ ...k, nazwa: KONTA[k.konto] || k.konto, sprawy: sprawy.find((s) => s.konto === k.konto) || null })),
    synchronizacja: json(stan.get('sync_ostatni'), null),
  });
});

router.get('/watki', (req, res) => {
  const warunki = [];
  const param = [];
  if (KONTA[req.query.konto]) { warunki.push('w.konto = ?'); param.push(req.query.konto); }
  if (KANALY.has(req.query.kanal)) { warunki.push('w.kanal = ?'); param.push(req.query.kanal); }
  const widok = req.query.widok || 'czeka';
  if (widok === 'czeka') warunki.push(CZEKA_WATEK);
  else if (widok === 'problem') warunki.push("w.typ = 'POST_PURCHASE_ISSUE'");
  else if (widok === 'zalatwione') warunki.push(`w.zalatwione IS NOT NULL AND NOT ${CZEKA_WATEK}`);
  const szukaj = String(req.query.szukaj || '').trim();
  if (szukaj) {
    warunki.push(`(w.rozmowca_login LIKE ? OR w.zamowienie_id = ? OR w.temat LIKE ? OR EXISTS (SELECT 1 FROM wiadomosci x WHERE x.watek_id = w.id AND x.tekst LIKE ?))`);
    param.push(`%${szukaj}%`, szukaj, `%${szukaj}%`, `%${szukaj}%`);
  }
  const limit = Math.min(LIMIT_MAX, Math.max(1, Number(req.query.limit) || 200));
  // Czekające: najdłużej czekające na górze (ostatnia wiadomość klienta rosnąco). Reszta: najnowsze na górze.
  const kolejnosc = widok === 'czeka' ? 'w.ostatnia_od_klienta ASC' : widok === 'zalatwione' ? 'w.zalatwione DESC' : 'w.ostatnia DESC';
  const wiersze = db.prepare(`
    SELECT w.id, w.konto, w.typ, w.podtyp, w.status, ${CZEKA_WATEK} AS czeka, w.zalatwione, w.zalatwione_przez, w.ostatni_autor, w.ostatnia, w.ostatnia_od_klienta,
           w.rozmowca_login, w.rozmowca_rola, w.zamowienie_id, w.kanal, w.rynek AS rynek_watku, w.temat,
           (SELECT COUNT(*) FROM wiadomosci x WHERE x.watek_id = w.id) AS wiadomosci,
           (SELECT substr(x.tekst, 1, 160) FROM wiadomosci x WHERE x.watek_id = w.id AND x.autor_rola NOT IN ('CHATBOT', 'SYSTEM')
             ORDER BY x.czas DESC LIMIT 1) AS ostatni_tekst,
           (SELECT x.typ FROM wiadomosci x WHERE x.watek_id = w.id ORDER BY x.czas DESC LIMIT 1) AS ostatni_typ,
           (SELECT z.rynek FROM zamowienia z WHERE z.konto = w.konto AND z.kupujacy_login = w.rozmowca_login
             ORDER BY z.kupiono DESC LIMIT 1) AS rynek
      FROM watki w
     ${warunki.length ? 'WHERE ' + warunki.join(' AND ') : ''}
     ORDER BY ${kolejnosc}
     LIMIT ?`).all(...param, limit);
  res.json({ watki: wiersze.map((w) => ({ ...w, konto_nazwa: KONTA[w.konto] || w.konto })), limit });
});

// Oferta Allegro → towar w GT: powiązania repricera (pricing.db.oferty, numer oferty w `asin`). Brak bazy
// repricera albo GT = ekran działa dalej, tylko bez stanu (gt_ok: false) — to podpowiedź, nie dane obsługi.
async function towaryDlaOfert(konto, ofertyIdy) {
  const idy = [...new Set(ofertyIdy.filter(Boolean).map(String))];
  if (!idy.length) return { towary: {}, gt_ok: true };
  let poOfercie = new Map();
  try {
    const { db: pdb } = require('../pricing/db');
    const wiersze = pdb.prepare(`SELECT asin, tw_id, symbol_gt FROM oferty
      WHERE platforma = 'allegro' AND rynek = ? AND asin IN (${idy.map(() => '?').join(',')}) AND tw_id IS NOT NULL`).all(konto, ...idy);
    poOfercie = new Map(wiersze.map((w) => [String(w.asin), w]));
  } catch { return { towary: {}, gt_ok: false }; }
  const twIdy = [...new Set([...poOfercie.values()].map((w) => w.tw_id))];
  let stany = new Map(); let gtOk = true;
  if (twIdy.length) {
    try {
      const { pobierzStanyGt } = require('../services/gt-produkty');
      stany = await pobierzStanyGt(twIdy);
    } catch { gtOk = false; }
  }
  const { MAGAZYNY_RAZEM } = require('../config/magazyny');
  const towary = {};
  for (const [oferta, w] of poOfercie) {
    const s = stany.get(String(w.tw_id));
    const dostepne = s ? MAGAZYNY_RAZEM.reduce((n, k) => n + (Number(s[k]?.ilosc) || 0) - (Number(s[k]?.rezerwacja) || 0), 0) : null;
    towary[oferta] = { tw_id: w.tw_id, symbol: w.symbol_gt, dostepne, k4: s ? Number(s.K4?.ilosc) || 0 : null };
  }
  return { towary, gt_ok: gtOk };
}

async function zbierzWatek(id) {
  const w = db.prepare(`SELECT w.*, ${CZEKA_WATEK} AS czeka FROM watki w WHERE w.id = ?`).get(id);
  if (!w) return null;
  const wiadomosci = db.prepare(`SELECT id, czas, typ, autor_login, autor_rola, tekst, temat, oferta_id, zamowienie_id, zalaczniki, ma_dodatkowe
      FROM wiadomosci WHERE watek_id = ? ORDER BY czas ASC`).all(w.id)
    .map((m) => ({ ...m, zalaczniki: json(m.zalaczniki, []) }));
  const zamowienia = w.rozmowca_login ? db.prepare(`SELECT * FROM zamowienia WHERE konto = ? AND kupujacy_login = ?
      ORDER BY kupiono DESC LIMIT 10`).all(w.konto, w.rozmowca_login) : [];
  if (w.zamowienie_id && !zamowienia.some((z) => z.id === w.zamowienie_id)) {
    const z = db.prepare('SELECT * FROM zamowienia WHERE id = ?').get(w.zamowienie_id);
    if (z) zamowienia.unshift(z);
  }
  const przes = db.prepare('SELECT * FROM przesylki WHERE zamowienie_id = ?');
  const zam = zamowienia.map((z) => ({ ...z, pozycje: json(z.pozycje, []), przesylki: przes.all(z.id) }));
  const sprawy = w.rozmowca_login ? db.prepare(`SELECT s.*, ${CZEKA_SPRAWA} AS czeka FROM sprawy s WHERE s.konto = ? AND s.kupujacy_login = ? ORDER BY s.otwarto DESC`)
    .all(w.konto, w.rozmowca_login).map((s) => ({ ...s, oczekiwania: json(s.oczekiwania, []) })) : [];
  const oferty = [...zam.flatMap((z) => z.pozycje.map((p) => p.oferta_id)), ...wiadomosci.map((m) => m.oferta_id)];
  const { towary, gt_ok } = await towaryDlaOfert(w.konto, oferty);
  return {
    watek: { ...w, konto_nazwa: KONTA[w.konto] || w.konto },
    wiadomosci, zamowienia: zam, sprawy, towary, gt_ok,
    kontekst_pobrano: w.rozmowca_login ? stan.get(`kontekst_${w.konto}_${w.rozmowca_login}`) : null,
  };
}

router.get('/watki/:id', async (req, res) => {
  const d = await zbierzWatek(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiego wątku (może jeszcze się nie zsynchronizował)' });
  res.json({ ...d, szkic: szkice.ostatniSzkic('watek', d.watek.id), ai: !!process.env.ANTHROPIC_API_KEY,
    tlumaczenia: szkice.tlumaczeniaDla(d.wiadomosci.map((x) => x.id)), ...szkice.ostatniePodsumowanie('watek', d.watek.id, d.wiadomosci) });
});

// Tłumaczenie wiadomości na polski + podsumowanie (AI). Nic nie wysyła.
router.post('/watki/:id/zrozum', async (req, res) => {
  const d = await zbierzWatek(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiego wątku' });
  await odpowiedzZrozum(req, res, { rodzaj: 'watek', id: d.watek.id, konto: d.watek.konto, watek: d.watek, wiadomosci: d.wiadomosci, zamowienia: d.zamowienia, towary: d.towary });
});

async function odpowiedzZrozum(req, res, kontekst) {
  try {
    res.json({ ok: true, ...(await szkice.przetlumaczIPodsumuj(kontekst, { kto: req.uzytkownik?.imie || null })) });
  } catch (e) {
    res.status(e.status || 502).json({ blad: e.message });
  }
}

// Szkic odpowiedzi AI dla wątku (obsluga/szkic.js). Nic nie wysyła — zwraca tekst do skopiowania.
// Body: { wskazowka?: string } — wskazówka pracownika dla AI.
router.post('/watki/:id/szkic', express.json(), async (req, res) => {
  const d = await zbierzWatek(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiego wątku' });
  await odpowiedzSzkicem(req, res, { rodzaj: 'watek', id: d.watek.id, konto: d.watek.konto, watek: d.watek,
    wiadomosci: d.wiadomosci, zamowienia: d.zamowienia, towary: d.towary });
});

async function odpowiedzSzkicem(req, res, kontekst) {
  const wskazowka = String(req.body?.wskazowka || '').slice(0, 1000);
  const kto = req.uzytkownik?.imie || null;
  try {
    const s = await szkice.przygotujSzkic(kontekst, { wskazowka, kto });
    require('../services/audyt').zapisz({ uzytkownik: kto, akcja: 'obsluga_szkic',
      szczegoly: { obiekt: kontekst.rodzaj, id: kontekst.id, konto: kontekst.konto, kategoria: s.kategoria, model: s.model, koszt_usd: s.koszt_usd } });
    res.json({ ok: true, szkic: s });
  } catch (e) {
    res.status(e.status || 502).json({ blad: e.message });
  }
}

// „Załatwione” — zdejmuje wątek z „Czeka na nas” bez wysyłania czegokolwiek klientowi (np. samo „dziękuję”).
// Zapis tylko w db/obsluga.db + Log zmian. Nowa wiadomość klienta przywraca wątek sama (CZEKA_WATEK).
// Body: { cofnij: true } zdejmuje oznaczenie.
router.post('/watki/:id/zalatwione', express.json(), (req, res) => {
  const w = db.prepare('SELECT id, konto, rozmowca_login, czeka, zalatwione FROM watki WHERE id = ?').get(req.params.id);
  if (!w) return res.status(404).json({ blad: 'Nie ma takiego wątku' });
  const kto = req.uzytkownik?.imie || null;
  const cofnij = req.body?.cofnij === true;
  const teraz = new Date().toISOString();
  db.prepare('UPDATE watki SET zalatwione = ?, zalatwione_przez = ? WHERE id = ?').run(cofnij ? null : teraz, cofnij ? null : kto, w.id);
  require('../services/audyt').zapisz({
    uzytkownik: kto, akcja: cofnij ? 'obsluga_zalatwione_cofniete' : 'obsluga_zalatwione',
    przed: { zalatwione: w.zalatwione }, po: { zalatwione: cofnij ? null : teraz },
    szczegoly: { watek: w.id, konto: w.konto, login: w.rozmowca_login },
  });
  res.json({ ok: true, zalatwione: cofnij ? null : teraz, zalatwione_przez: cofnij ? null : kto });
});

// --- Reklamacje i dyskusje (/sale/issues) — osobny kanał niż Centrum Wiadomości: reklamacja bez wątku w CW byłaby
// inaczej niewidoczna (próba 2026-11-29: 33 z 34 czekających spraw nie miało wątku). Kolejność: reklamacje do decyzji
// (najbliższy termin), potem pozostałe czekające (najdłużej czekające), potem reszta.
router.get('/sprawy', (req, res) => {
  const warunki = [];
  const param = [];
  if (KONTA[req.query.konto]) { warunki.push('s.konto = ?'); param.push(req.query.konto); }
  if ((req.query.widok || 'otwarte') === 'otwarte') warunki.push(`(${CZEKA_SPRAWA} OR (s.status NOT LIKE '%CLOSED%' AND s.status NOT IN ('CLAIM_ACCEPTED', 'CLAIM_REJECTED')))`);
  const szukaj = String(req.query.szukaj || '').trim();
  if (szukaj) {
    warunki.push(`(s.kupujacy_login LIKE ? OR s.zamowienie_id = ? OR s.numer LIKE ? OR EXISTS (SELECT 1 FROM sprawy_wiadomosci x WHERE x.sprawa_id = s.id AND x.tekst LIKE ?))`);
    param.push(`%${szukaj}%`, szukaj, `%${szukaj}%`, `%${szukaj}%`);
  }
  const limit = Math.min(LIMIT_MAX, Math.max(1, Number(req.query.limit) || 200));
  const wiersze = db.prepare(`
    SELECT s.id, s.konto, s.typ, s.numer, s.status, s.termin_decyzji, s.termin_statusu, s.otwarto, s.ostatnia,
           ${CZEKA_SPRAWA} AS czeka,
           s.ostatni_autor, s.kupujacy_login, s.zamowienie_id, s.oczekiwania, s.powod, s.powod_opis, s.wiadomosci,
           (SELECT substr(x.tekst, 1, 160) FROM sprawy_wiadomosci x WHERE x.sprawa_id = s.id AND x.autor_rola <> 'SYSTEM'
             ORDER BY x.czas DESC LIMIT 1) AS ostatni_tekst,
           (SELECT z.rynek FROM zamowienia z WHERE z.id = s.zamowienie_id) AS rynek
      FROM sprawy s
     ${warunki.length ? 'WHERE ' + warunki.join(' AND ') : ''}
     ORDER BY ${CZEKA_SPRAWA} DESC, (s.status = 'CLAIM_SUBMITTED') DESC, s.termin_decyzji ASC, CASE WHEN ${CZEKA_SPRAWA} THEN s.ostatnia END ASC, s.ostatnia DESC
     LIMIT ?`).all(...param, limit);
  res.json({ sprawy: wiersze.map((x) => ({ ...x, oczekiwania: json(x.oczekiwania, []), konto_nazwa: KONTA[x.konto] || x.konto })), limit });
});

async function zbierzSprawe(id) {
  const s = db.prepare(`SELECT s.*, ${CZEKA_SPRAWA} AS czeka FROM sprawy s WHERE s.id = ?`).get(id);
  if (!s) return null;
  const wiadomosci = db.prepare(`SELECT id, czas, autor_login, autor_rola, tekst, zalaczniki FROM sprawy_wiadomosci
      WHERE sprawa_id = ? ORDER BY czas ASC`).all(s.id).map((m) => ({ ...m, zalaczniki: json(m.zalaczniki, []) }));
  const z = s.zamowienie_id ? db.prepare('SELECT * FROM zamowienia WHERE id = ?').get(s.zamowienie_id) : null;
  const zamowienia = z ? [{ ...z, pozycje: json(z.pozycje, []), przesylki: db.prepare('SELECT * FROM przesylki WHERE zamowienie_id = ?').all(z.id) }] : [];
  const oferty = [s.oferta_id, ...zamowienia.flatMap((x) => x.pozycje.map((p) => p.oferta_id))];
  const { towary, gt_ok } = await towaryDlaOfert(s.konto, oferty);
  const watki = s.kupujacy_login ? db.prepare(`SELECT w.id, w.typ, w.podtyp, ${CZEKA_WATEK} AS czeka, w.ostatnia FROM watki w WHERE w.konto = ? AND w.rozmowca_login = ?
      ORDER BY w.ostatnia DESC LIMIT 5`).all(s.konto, s.kupujacy_login) : [];
  return { sprawa: { ...s, oczekiwania: json(s.oczekiwania, []), konto_nazwa: KONTA[s.konto] || s.konto }, wiadomosci, zamowienia, towary, gt_ok, watki };
}

router.get('/sprawy/:id', async (req, res) => {
  const d = await zbierzSprawe(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiej sprawy (może jeszcze się nie zsynchronizowała)' });
  res.json({ ...d, szkic: szkice.ostatniSzkic('sprawa', d.sprawa.id), ai: !!process.env.ANTHROPIC_API_KEY,
    tlumaczenia: szkice.tlumaczeniaDla(d.wiadomosci.map((x) => x.id)), ...szkice.ostatniePodsumowanie('sprawa', d.sprawa.id, d.wiadomosci) });
});

router.post('/sprawy/:id/zrozum', async (req, res) => {
  const d = await zbierzSprawe(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiej sprawy' });
  await odpowiedzZrozum(req, res, { rodzaj: 'sprawa', id: d.sprawa.id, konto: d.sprawa.konto, sprawa: d.sprawa, wiadomosci: d.wiadomosci, zamowienia: d.zamowienia, towary: d.towary });
});

router.post('/sprawy/:id/szkic', express.json(), async (req, res) => {
  const d = await zbierzSprawe(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiej sprawy' });
  await odpowiedzSzkicem(req, res, { rodzaj: 'sprawa', id: d.sprawa.id, konto: d.sprawa.konto, sprawa: d.sprawa,
    wiadomosci: d.wiadomosci, zamowienia: d.zamowienia, towary: d.towary });
});

module.exports = router;
