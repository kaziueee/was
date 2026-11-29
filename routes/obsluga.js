'use strict';

// Ekran „Obsługa” (desktop) — odczyt db/obsluga.db, którą pisze synchronizacja w workerze WMS-Pricing
// (obsluga/sync-allegro.js). TYLKO ODCZYT: ta trasa nie wysyła wiadomości i nie dotyka Allegro.
// Dostęp: admin + biuro (app.js, auth.wymagajRoli) — także na odczyt, bo to dane osobowe klientów.
// Projekt: docs/obsluga-klienta-allegro.md.
//
//   GET /api/obsluga/podsumowanie   — liczniki per konto + czas ostatniej synchronizacji
//   GET /api/obsluga/watki          — lista (?konto=&widok=czeka|problem|wszystkie&szukaj=&limit=)
//   GET /api/obsluga/watki/:id      — wątek: wiadomości, zamówienia rozmówcy z przesyłkami, sprawy, towar ze stanem

const express = require('express');
const { db, stan } = require('../obsluga/db');

const router = express.Router();

const KONTA = { EKAJTEK: 'ekajtek', NATROPIE: 'NaTropie' };
const LIMIT_MAX = 500;
const json = (s, dom) => { try { return JSON.parse(s); } catch { return dom; } };

router.get('/podsumowanie', (req, res) => {
  const konta = db.prepare(`
    SELECT konto,
           SUM(czeka) AS czeka,
           SUM(czeka = 1 AND typ = 'POST_PURCHASE_ISSUE') AS czeka_problem,
           SUM(typ = 'POST_PURCHASE_ISSUE' AND status = 'OPEN') AS problem_otwarte,
           MIN(CASE WHEN czeka = 1 THEN ostatnia_od_klienta END) AS najstarsze_czeka,
           COUNT(*) AS watki
      FROM watki GROUP BY konto`).all();
  const sprawy = db.prepare(`
    SELECT konto, COUNT(*) AS otwarte, MIN(termin_decyzji) AS najblizszy_termin
      FROM sprawy WHERE status NOT LIKE '%CLOSED%' AND status NOT IN ('CLAIM_ACCEPTED', 'CLAIM_REJECTED')
     GROUP BY konto`).all();
  res.json({
    konta: konta.map((k) => ({ ...k, nazwa: KONTA[k.konto] || k.konto, sprawy: sprawy.find((s) => s.konto === k.konto) || null })),
    synchronizacja: json(stan.get('sync_ostatni'), null),
  });
});

router.get('/watki', (req, res) => {
  const warunki = [];
  const param = [];
  if (KONTA[req.query.konto]) { warunki.push('w.konto = ?'); param.push(req.query.konto); }
  const widok = req.query.widok || 'czeka';
  if (widok === 'czeka') warunki.push('w.czeka = 1');
  else if (widok === 'problem') warunki.push("w.typ = 'POST_PURCHASE_ISSUE'");
  const szukaj = String(req.query.szukaj || '').trim();
  if (szukaj) {
    warunki.push(`(w.rozmowca_login LIKE ? OR w.zamowienie_id = ? OR EXISTS (SELECT 1 FROM wiadomosci x WHERE x.watek_id = w.id AND x.tekst LIKE ?))`);
    param.push(`%${szukaj}%`, szukaj, `%${szukaj}%`);
  }
  const limit = Math.min(LIMIT_MAX, Math.max(1, Number(req.query.limit) || 200));
  // Czekające: najdłużej czekające na górze (ostatnia wiadomość klienta rosnąco). Reszta: najnowsze na górze.
  const kolejnosc = widok === 'czeka' ? 'w.ostatnia_od_klienta ASC' : 'w.ostatnia DESC';
  const wiersze = db.prepare(`
    SELECT w.id, w.konto, w.typ, w.podtyp, w.status, w.czeka, w.ostatni_autor, w.ostatnia, w.ostatnia_od_klienta,
           w.rozmowca_login, w.rozmowca_rola, w.zamowienie_id,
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

router.get('/watki/:id', async (req, res) => {
  const w = db.prepare('SELECT * FROM watki WHERE id = ?').get(req.params.id);
  if (!w) return res.status(404).json({ blad: 'Nie ma takiego wątku (może jeszcze się nie zsynchronizował)' });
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
  const sprawy = w.rozmowca_login ? db.prepare(`SELECT * FROM sprawy WHERE konto = ? AND kupujacy_login = ? ORDER BY otwarto DESC`)
    .all(w.konto, w.rozmowca_login).map((s) => ({ ...s, oczekiwania: json(s.oczekiwania, []) })) : [];
  const oferty = [...zam.flatMap((z) => z.pozycje.map((p) => p.oferta_id)), ...wiadomosci.map((m) => m.oferta_id)];
  const { towary, gt_ok } = await towaryDlaOfert(w.konto, oferty);
  res.json({
    watek: { ...w, konto_nazwa: KONTA[w.konto] || w.konto },
    wiadomosci, zamowienia: zam, sprawy, towary, gt_ok,
    kontekst_pobrano: w.rozmowca_login ? stan.get(`kontekst_${w.konto}_${w.rozmowca_login}`) : null,
  });
});

module.exports = router;
