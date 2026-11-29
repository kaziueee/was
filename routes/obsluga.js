'use strict';

// Ekran „Obsługa” (desktop) — odczyt db/obsluga.db, którą pisze synchronizacja w workerze WMS-Pricing
// (obsluga/sync-allegro.js). Ta trasa nie wysyła wiadomości i nie dotyka Allegro; zapisuje tylko lokalne „załatwione”
// i szkice AI (obsluga/szkic.js — Claude API dostaje treść rozmowy bez loginu, numeru zamówienia i danych adresowych).
// Dostęp: admin + biuro (app.js, auth.wymagajRoli) — także na odczyt, bo to dane osobowe klientów.
// Projekt: docs/obsluga-klienta-allegro.md.
//
//   GET /api/obsluga/liczniki       — liczniki do lewej kolumny (ile czeka w każdym filtrze)
//   GET /api/obsluga/lista          — wiersze tabeli (wątki + sprawy) pod filtr (?filtr=&konto=&szukaj=)
//   GET /api/obsluga/podsumowanie   — liczniki per konto + czas ostatniej synchronizacji
//   GET /api/obsluga/faktura?numer= — PDF faktury z Dropboxa (Faktury\parsed) po numerze FS
//   GET /api/obsluga/watki          — lista (?konto=&widok=czeka|problem|zalatwione|wszystkie&szukaj=&limit=)
//   POST /api/obsluga/watki/:id/zalatwione — ręczne „załatwione” bez wysyłki ({cofnij:true} zdejmuje)
//   POST /api/obsluga/watki/:id/szkic, /sprawy/:id/szkic — szkic odpowiedzi AI ({wskazowka}); tylko tekst do skopiowania
//   GET /api/obsluga/watki/:id      — wątek: wiadomości, zamówienia rozmówcy z przesyłkami, sprawy, towar ze stanem
//   GET /api/obsluga/sprawy         — reklamacje i dyskusje (?konto=&widok=otwarte|wszystkie&szukaj=)
//   GET /api/obsluga/sprawy/:id     — sprawa: rozmowa, zamówienie z przesyłką, towar, wątki tego klienta

const express = require('express');
const { db, stan } = require('../obsluga/db');
const szkice = require('../obsluga/szkic');
const { trescPlatformy } = require('../obsluga/szablony-model');

const router = express.Router();

const KONTA = { EKAJTEK: 'ekajtek', NATROPIE: 'NaTropie', INFO: 'info@', ZAKUPY: 'zakupy@' };
const KANALY = new Set(['allegro', 'amazon', 'kaufland', 'empik', 'mediaexpert', 'emag', 'sklep', 'mail']);

// Kiedy sprawa (reklamacja / dyskusja) naprawdę czeka. `sprawy.czeka` liczy synchronizacja z rozmowy (obsluga/model.js
// stanSprawy), ale bez wieku: po uznaniu reklamacji klient często pisze ostatni („dziękuję”) i czat zostaje otwarty, więc
// takie sprawy wisiałyby latami (produkcja 2026-11-29: 30 z 54 „czekających” miało ostatnią wiadomość sprzed > 30 dni,
// część > 90). Reklamacja złożona czeka zawsze (decyzja z terminem); reszta — tylko gdy rozmowa ruszyła się w
// SPRAWA_CZEKA_DNI. Liczone przy odczycie, więc stare sprawy schodzą same, bez przeliczania bazy.
const SPRAWA_CZEKA_DNI = 14;
// Wątek czeka, dopóki ktoś nie oznaczył go „załatwione” — a oznaczenie traci moc przy nowej wiadomości klienta
// (ISO w obu kolumnach, więc porównanie napisów = porównanie czasu).
const CZEKA_WATEK = `(w.czeka = 1 AND (w.zalatwione IS NULL OR w.ostatnia_od_klienta > w.zalatwione))`;
// „Do obsługi” = czeka i triaż AI nie uznał go za ofertę / spam / powiadomienie / „nie wymaga odpowiedzi”
// (obsluga/triaz-model.js POZA_OBSLUGA — ta sama lista). Odrzucone przez AI są w filtrze „odfiltrowane”.
// COALESCE: wątek jeszcze nieoceniony (triaz NULL) NIE jest odfiltrowany — bez tego `NOT (NULL OR NULL)` = NULL
// wycinało go z „Do obsługi” (złapane na danych testowych 2026-11-29).
const ODFILTROWANY = `(COALESCE(w.triaz, '') IN ('oferta', 'spam', 'powiadomienie') OR COALESCE(w.triaz_odp, 1) = 0)`;
const DO_OBSLUGI_WATEK = `(${CZEKA_WATEK} AND NOT ${ODFILTROWANY})`;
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
    // Allegro: numer oferty w `asin`, rynek = konto. Amazon (wątki pocztowe): SellerSKU w `sku`, dowolny rynek.
    const wiersze = ['EKAJTEK', 'NATROPIE'].includes(konto)
      ? pdb.prepare(`SELECT asin AS klucz, tw_id, symbol_gt FROM oferty
          WHERE platforma = 'allegro' AND rynek = ? AND asin IN (${idy.map(() => '?').join(',')}) AND tw_id IS NOT NULL`).all(konto, ...idy)
      : pdb.prepare(`SELECT sku AS klucz, MAX(tw_id) AS tw_id, MAX(symbol_gt) AS symbol_gt FROM oferty
          WHERE platforma = 'amazon' AND sku IN (${idy.map(() => '?').join(',')}) AND tw_id IS NOT NULL GROUP BY sku`).all(...idy);
    poOfercie = new Map(wiersze.map((w) => [String(w.klucz), w]));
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

// --- Lista pod nową nawigację (filtry po lewej, tabela po prawej) -----------------------------------------------------
// Jeden kształt wiersza dla wątków (Allegro, poczta) i spraw (reklamacje / dyskusje). Filtry:
//   do_obslugi | oczekuje | wszystkie | zalatwione | kanal:<allegro|amazon|kaufland|empik|sklep|mail>
//   | allegro:wiadomosci | allegro:problemy | allegro:reklamacje
const DNI_OCZEKUJE = 14;
const OCZEKUJE_WATEK = `(w.ostatni_autor = 'SELLER' AND w.status <> 'CLOSED' AND w.zalatwione IS NULL
  AND julianday('now') - julianday(w.ostatnia) <= ${DNI_OCZEKUJE})`;
const OCZEKUJE_SPRAWA = `(NOT ${CZEKA_SPRAWA} AND s.ostatni_autor = 'SELLER' AND s.czat_aktywny = 1 AND s.status NOT LIKE '%CLOSED%'
  AND julianday('now') - julianday(s.ostatnia) <= ${DNI_OCZEKUJE})`;

function warunkiFiltra(filtr) {
  // → { watki: SQL|null, sprawy: SQL|null } (null = ta część nie wchodzi do listy)
  if (filtr === 'do_obslugi') return { watki: DO_OBSLUGI_WATEK, sprawy: CZEKA_SPRAWA };
  if (filtr === 'odfiltrowane') return { watki: `${CZEKA_WATEK} AND ${ODFILTROWANY}`, sprawy: null };
  if (filtr === 'oczekuje') return { watki: OCZEKUJE_WATEK, sprawy: OCZEKUJE_SPRAWA };
  if (filtr === 'zalatwione') return { watki: `w.zalatwione IS NOT NULL AND NOT ${CZEKA_WATEK}`, sprawy: null };
  if (filtr === 'wszystkie') return { watki: '1', sprawy: '1' };
  if (filtr === 'allegro:wiadomosci') return { watki: "w.kanal = 'allegro' AND w.typ = 'COMMON'", sprawy: null };
  if (filtr === 'allegro:problemy') return { watki: "w.kanal = 'allegro' AND w.typ = 'POST_PURCHASE_ISSUE'", sprawy: null };
  if (filtr === 'allegro:reklamacje') return { watki: null, sprawy: '1' };
  const m = String(filtr || '').match(/^kanal:(\w+)$/);
  if (m && KANALY.has(m[1])) return { watki: `w.kanal = '${m[1]}'`, sprawy: m[1] === 'allegro' ? '1' : null };
  return { watki: DO_OBSLUGI_WATEK, sprawy: CZEKA_SPRAWA };
}

// Priorytet: wysoki = reklamacja do decyzji, „Problem z zakupem”, Kaufland (48 h na pierwszą odpowiedź) albo czeka > 48 h;
// średni = czeka; niski = reszta.
// Priorytet (poprawka po wdrożeniu poczty: „> 48 h = wysoki” robiło wysokim cały zaległy backlog, spam też):
//   wysoki = reklamacja do decyzji, „Problem z zakupem”, Kaufland (48 h na pierwszą odpowiedź), Amazon „paczka nie
//            dotarła / zwrot pieniędzy” (ryzyko A-to-z) — gdy czeka;
//   średni = czeka klient / kontrahent; niski = reszta (w tym odfiltrowane przez AI). Czas czekania pokazuje „zaległy”.
function priorytet(r) {
  if (!r.czeka) return 'niski';
  if (r.triaz && !['klient', 'kontrahent'].includes(r.triaz)) return 'niski';
  if (r.rodzaj === 'sprawa' && r.status === 'CLAIM_SUBMITTED') return 'wysoki';
  if (r.typ === 'POST_PURCHASE_ISSUE' || r.kanal === 'kaufland') return 'wysoki';
  if (r.kanal === 'amazon' && /nicht angekommen|didn.t arrive|n.est pas arriv|non .arrivato|no ha llegado|niet aangekomen|nie dotar|refund|gutschrift|rembourse|rimborso|reembolso|terugbetal/i.test(r.tytul || '')) return 'wysoki';
  return 'sredni';
}

function ostatnieSzkice(obiekt, idy) {
  if (!idy.length) return new Map();
  return new Map(db.prepare(`SELECT obiekt_id, kategoria, kto FROM szkice WHERE id IN (
      SELECT MAX(id) FROM szkice WHERE obiekt = ? AND blad IS NULL AND obiekt_id IN (${idy.map(() => '?').join(',')}) GROUP BY obiekt_id)`)
    .all(obiekt, ...idy).map((r) => [r.obiekt_id, r]));
}

router.get('/lista', (req, res) => {
  const filtr = String(req.query.filtr || 'do_obslugi');
  const w = warunkiFiltra(filtr);
  const szukaj = String(req.query.szukaj || '').trim();
  const limit = Math.min(LIMIT_MAX, Math.max(1, Number(req.query.limit) || 300));
  // sort: priorytet (domyślnie: czekające, priorytet, najdłużej czekające) | najnowsze | najstarsze — po chwili, w której
  // klient napisał ostatnio (bez jego wiadomości: ostatnia w ogóle), czyli „co właśnie weszło”.
  const sort = ['najnowsze', 'najstarsze'].includes(req.query.sort) ? req.query.sort : 'priorytet';
  const kier = sort === 'najstarsze' ? 'ASC' : 'DESC';
  const wiersze = [];
  if (w.watki) {
    const war = [w.watki]; const par = [];
    if (KONTA[req.query.konto]) { war.push('w.konto = ?'); par.push(req.query.konto); }
    if (szukaj) {
      war.push(`(w.rozmowca_login LIKE ? OR w.zamowienie_id = ? OR w.temat LIKE ? OR EXISTS (SELECT 1 FROM wiadomosci x WHERE x.watek_id = w.id AND x.tekst LIKE ?))`);
      par.push(`%${szukaj}%`, szukaj, `%${szukaj}%`, `%${szukaj}%`);
    }
    const rows = db.prepare(`
      SELECT w.id, w.konto, w.kanal, w.typ, w.podtyp, w.status, w.temat, w.rozmowca_login AS klient, w.zamowienie_id,
             w.ostatnia, w.ostatnia_od_klienta, w.ostatni_autor, w.zalatwione, w.zalatwione_przez, ${CZEKA_WATEK} AS czeka,
             w.triaz, w.triaz_odp, w.triaz_powod,
             COALESCE(w.rynek, (SELECT z.rynek FROM zamowienia z WHERE z.konto = w.konto AND z.kupujacy_login = w.rozmowca_login ORDER BY z.kupiono DESC LIMIT 1)) AS rynek,
             (SELECT substr(x.tekst, 1, 6000) FROM wiadomosci x WHERE x.watek_id = w.id AND x.autor_rola NOT IN ('CHATBOT', 'SYSTEM') ORDER BY x.czas DESC LIMIT 1) AS ostatni_tekst,
             (SELECT substr(x.tekst, 1, 90) FROM wiadomosci x WHERE x.watek_id = w.id AND x.autor_rola IN ('BUYER', 'USER') ORDER BY x.czas ASC LIMIT 1) AS pierwszy_tekst
        FROM watki w WHERE ${war.join(' AND ')}
       ORDER BY ${sort === 'priorytet' ? `${DO_OBSLUGI_WATEK} DESC, ${CZEKA_WATEK} DESC, CASE WHEN ${CZEKA_WATEK} THEN w.ostatnia_od_klienta END ASC, w.ostatnia DESC`
         : `COALESCE(w.ostatnia_od_klienta, w.ostatnia) ${kier}`} LIMIT ?`).all(...par, limit);
    const sz = ostatnieSzkice('watek', rows.map((r) => r.id));
    for (const r of rows) {
      const s = sz.get(r.id);
      wiersze.push({
        rodzaj: 'watek', id: r.id, konto: r.konto, konto_nazwa: KONTA[r.konto] || r.konto, kanal: r.kanal || 'allegro', typ: r.typ, podtyp: r.podtyp,
        rynek: r.rynek, klient: r.klient, tytul: r.temat || r.pierwszy_tekst || '', zamowienie: r.kanal !== 'allegro' ? r.zamowienie_id : null,
        status: r.czeka ? 'do_obslugi' : r.zalatwione ? 'zalatwione' : r.status === 'CLOSED' ? 'zamkniety' : r.ostatni_autor === 'SELLER' ? 'oczekuje' : 'otwarty',
        czeka: r.czeka, czeka_od: r.ostatnia_od_klienta, ostatnia: r.ostatnia, wplynela: r.ostatnia_od_klienta || r.ostatnia,
        // Podgląd: bez szablonu platformy (inaczej każdy wiersz Amazona zaczynał się od „You have received a message”).
        ostatni_tekst: trescPlatformy(r.kanal, r.ostatni_tekst).tekst.replace(/\s+/g, ' ').slice(0, 140), ostatni_autor: r.ostatni_autor,
        kategoria: s?.kategoria || null, agent: r.zalatwione_przez || s?.kto || null,
        triaz: r.triaz, triaz_odp: r.triaz_odp, triaz_powod: r.triaz_powod,
        odfiltrowany: !!(r.triaz && (['oferta', 'spam', 'powiadomienie'].includes(r.triaz) || r.triaz_odp === 0)),
      });
    }
  }
  if (w.sprawy) {
    const war = [w.sprawy]; const par = [];
    if (KONTA[req.query.konto]) { war.push('s.konto = ?'); par.push(req.query.konto); }
    if (szukaj) {
      war.push(`(s.kupujacy_login LIKE ? OR s.zamowienie_id = ? OR s.numer LIKE ? OR EXISTS (SELECT 1 FROM sprawy_wiadomosci x WHERE x.sprawa_id = s.id AND x.tekst LIKE ?))`);
      par.push(`%${szukaj}%`, szukaj, `%${szukaj}%`, `%${szukaj}%`);
    }
    const rows = db.prepare(`
      SELECT s.id, s.konto, s.typ, s.numer, s.status, s.termin_decyzji, s.ostatnia, s.ostatni_autor, s.kupujacy_login AS klient, s.oczekiwania,
             s.powod_opis, ${CZEKA_SPRAWA} AS czeka, (SELECT z.rynek FROM zamowienia z WHERE z.id = s.zamowienie_id) AS rynek,
             (SELECT substr(x.tekst, 1, 140) FROM sprawy_wiadomosci x WHERE x.sprawa_id = s.id AND x.autor_rola <> 'SYSTEM' ORDER BY x.czas DESC LIMIT 1) AS ostatni_tekst
        FROM sprawy s WHERE ${war.join(' AND ')}
       ORDER BY ${sort === 'priorytet' ? `${CZEKA_SPRAWA} DESC, (s.status = 'CLAIM_SUBMITTED') DESC, s.termin_decyzji ASC, s.ostatnia DESC` : `s.ostatnia ${kier}`} LIMIT ?`).all(...par, limit);
    const sz = ostatnieSzkice('sprawa', rows.map((r) => r.id));
    for (const r of rows) {
      const s = sz.get(r.id);
      wiersze.push({
        rodzaj: 'sprawa', id: r.id, konto: r.konto, konto_nazwa: KONTA[r.konto] || r.konto, kanal: 'allegro', typ: r.typ, podtyp: null,
        rynek: r.rynek, klient: r.klient, tytul: `${r.typ === 'DISPUTE' ? 'Dyskusja' : 'Reklamacja'} ${r.numer || ''}${r.powod_opis ? ' — ' + String(r.powod_opis).slice(0, 80) : ''}`,
        oczekiwania: json(r.oczekiwania, []), termin_decyzji: r.status === 'CLAIM_SUBMITTED' ? r.termin_decyzji : null, status_sprawy: r.status,
        status: r.status === 'CLAIM_SUBMITTED' ? 'do_decyzji' : r.czeka ? 'do_obslugi' : r.ostatni_autor === 'SELLER' ? 'oczekuje' : 'zamkniety',
        czeka: r.czeka, czeka_od: r.czeka ? r.ostatnia : null, ostatnia: r.ostatnia, wplynela: r.ostatnia, ostatni_tekst: r.ostatni_tekst, ostatni_autor: r.ostatni_autor,
        kategoria: s?.kategoria || null, agent: s?.kto || null,
      });
    }
  }
  for (const r of wiersze) r.priorytet = priorytet({ ...r, status: r.status_sprawy || r.status });
  // Kolejność: czekające (najdłużej czekające / najbliższy termin) na górze, potem najnowsze.
  // Wiersz odfiltrowany przez AI liczy się przy sortowaniu jak nieczekający (nie wypycha prawdziwych spraw).
  const czekaNaPrawde = (r) => (r.czeka && !r.odfiltrowany ? 1 : 0);
  const RANGA = { wysoki: 2, sredni: 1, niski: 0 };
  const t = (x) => Date.parse(String(x || '').replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(x || '')) ? '' : 'Z')) || 0;
  if (sort !== 'priorytet') wiersze.sort((a, b) => (sort === 'najstarsze' ? 1 : -1) * (t(a.wplynela) - t(b.wplynela)));
  else wiersze.sort((a, b) => (czekaNaPrawde(b) - czekaNaPrawde(a)) || ((RANGA[b.priorytet] || 0) - (RANGA[a.priorytet] || 0)) || (a.czeka ? String(a.termin_decyzji || a.czeka_od || '').localeCompare(String(b.termin_decyzji || b.czeka_od || '')) : String(b.ostatnia || '').localeCompare(String(a.ostatnia || ''))));
  res.json({ filtr, sort, wiersze: wiersze.slice(0, limit) });
});

// Liczniki do lewej kolumny: ile czeka na nas w każdym filtrze (+ ogólne).
router.get('/liczniki', (req, res) => {
  const ile = (sql, ...p) => db.prepare(sql).get(...p)?.n || 0;
  const czekaW = (war = '1') => ile(`SELECT COUNT(*) n FROM watki w WHERE ${DO_OBSLUGI_WATEK} AND ${war}`);
  const czekaS = () => ile(`SELECT COUNT(*) n FROM sprawy s WHERE ${CZEKA_SPRAWA}`);
  const kanaly = {};
  for (const k of KANALY) kanaly[k] = czekaW(`w.kanal = '${k}'`) + (k === 'allegro' ? czekaS() : 0);
  res.json({
    do_obslugi: czekaW() + czekaS(),
    oczekuje: ile(`SELECT COUNT(*) n FROM watki w WHERE ${OCZEKUJE_WATEK}`) + ile(`SELECT COUNT(*) n FROM sprawy s WHERE ${OCZEKUJE_SPRAWA}`),
    zalatwione: ile(`SELECT COUNT(*) n FROM watki w WHERE w.zalatwione IS NOT NULL AND NOT ${CZEKA_WATEK} AND julianday('now') - julianday(w.zalatwione) <= 30`),
    odfiltrowane: ile(`SELECT COUNT(*) n FROM watki w WHERE ${CZEKA_WATEK} AND ${ODFILTROWANY}`),
    do_triazu: ile(`SELECT COUNT(*) n FROM watki w WHERE w.kanal <> 'allegro' AND ${CZEKA_WATEK} AND w.triaz IS NULL`),
    wszystkie: ile('SELECT COUNT(*) n FROM watki') + ile('SELECT COUNT(*) n FROM sprawy'),
    kanaly,
    allegro: {
      wiadomosci: czekaW("w.kanal = 'allegro' AND w.typ = 'COMMON'"),
      problemy: czekaW("w.kanal = 'allegro' AND w.typ = 'POST_PURCHASE_ISSUE'"),
      reklamacje: czekaS(),
      do_decyzji: ile("SELECT COUNT(*) n FROM sprawy s WHERE s.status = 'CLAIM_SUBMITTED'"),
    },
    synchronizacja: json(stan.get('sync_ostatni'), null)?.czas || null,
    poczta: json(stan.get('poczta_ostatni'), null)?.czas || null,
  });
});

// Wysyłka i faktura z indeksu Sellasist (obsluga/sellasist-zamowienia.js) po numerze zamówienia wątku / sprawy.
function wysylkaDla(nr) {
  if (!nr) return null;
  let x = null;
  try { x = require('../obsluga/sellasist-zamowienia').znajdzDlaNumeru(db, nr); } catch { return null; }
  if (!x) return null;
  const sm = require('../obsluga/sellasist-model');
  return { sellasist_id: x.id, zewn_typ: x.zewn_typ, status: x.status, przewoznik: x.przewoznik, numer_listu: x.numer_listu,
    link: sm.linkSledzenia(x.przewoznik, x.numer_listu), faktura: x.faktura, faktura_pdf: !!sm.koncowkaPlikuFaktury(x.faktura), pobrano: x.pobrano };
}

async function zbierzWatek(id) {
  const w = db.prepare(`SELECT w.*, ${CZEKA_WATEK} AS czeka FROM watki w WHERE w.id = ?`).get(id);
  if (!w) return null;
  const wiadomosci = db.prepare(`SELECT id, czas, typ, autor_login, autor_rola, tekst, temat, oferta_id, zamowienie_id, zalaczniki, ma_dodatkowe
      FROM wiadomosci WHERE watek_id = ? ORDER BY czas ASC`).all(w.id)
    .map((m) => {
      // Mail z platformy: sam tekst klienta, bez szablonu (ankiety, linki Seller Central, stopki). Ekran i AI widzą to samo.
      const c = m.typ === 'EMAIL' ? trescPlatformy(w.kanal, m.tekst) : null;
      return { ...m, ...(c ? { tekst: c.tekst, produkty: c.produkty } : {}), zalaczniki: json(m.zalaczniki, []) };
    });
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
    wiadomosci, zamowienia: zam, sprawy, towary, gt_ok, wysylka: wysylkaDla(w.zamowienie_id),
    kontekst_pobrano: w.rozmowca_login ? stan.get(`kontekst_${w.konto}_${w.rozmowca_login}`) : null,
  };
}

router.get('/watki/:id', async (req, res) => {
  const d = await zbierzWatek(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiego wątku (może jeszcze się nie zsynchronizował)' });
  res.json({ ...d, szkic: szkice.ostatniSzkic('watek', d.watek.id), ai: !!process.env.ANTHROPIC_API_KEY,
    tlumaczenia: szkice.tlumaczeniaDla(d.wiadomosci.map((x) => x.id)), do_tlumaczenia: szkice.ileDoTlumaczenia(d.wiadomosci),
    ...szkice.ostatniePodsumowanie('watek', d.watek.id, d.wiadomosci) });
});

// Tłumaczenie wiadomości na polski + podsumowanie (AI). Nic nie wysyła.
router.post('/watki/:id/zrozum', async (req, res) => {
  const d = await zbierzWatek(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiego wątku' });
  await odpowiedzZrozum(req, res, { rodzaj: 'watek', id: d.watek.id, konto: d.watek.konto, watek: d.watek, wiadomosci: d.wiadomosci, zamowienia: d.zamowienia, towary: d.towary, wysylka: d.wysylka });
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
    wiadomosci: d.wiadomosci, zamowienia: d.zamowienia, towary: d.towary, wysylka: d.wysylka });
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

// „Załatwione” hurtem (zaznaczone wiersze) — do sprzątania zaległości. To samo co pojedyncze: tylko w WMS, bez wysyłki.
// Body: { watki: [id, …] } (najwyżej 500).
router.post('/zalatwione-hurt', express.json(), (req, res) => {
  const idy = (Array.isArray(req.body?.watki) ? req.body.watki : []).map(String).slice(0, 500);
  if (!idy.length) return res.status(400).json({ blad: 'Nic nie zaznaczono' });
  const kto = req.uzytkownik?.imie || null;
  const teraz = new Date().toISOString();
  const upd = db.prepare('UPDATE watki SET zalatwione = ?, zalatwione_przez = ? WHERE id = ?');
  let n = 0;
  for (const id of idy) n += upd.run(teraz, kto, id).changes;
  require('../services/audyt').zapisz({ uzytkownik: kto, akcja: 'obsluga_zalatwione', po: { zalatwione: teraz }, szczegoly: { hurtem: n, watki: idy.slice(0, 50) } });
  res.json({ ok: true, zalatwione: n });
});

// PDF faktury z Dropboxa na SRV (Faktury\parsed\<id>_FS_<nr>_K4_<rok>.pdf). Ścieżka budowana WYŁĄCZNIE z numeru,
// który przeszedł wzorzec (sellasist-model.koncowkaPlikuFaktury) — żadnego tekstu z zapytania w ścieżce.
// Lista plików (~175 tys.) czytana asynchronicznie i trzymana 10 min; szukanie to przejście po nazwach (~ms).
const FAKTURY_DIR = process.env.OBSLUGA_FAKTURY_DIR || 'C:\\Users\\Adm\\Dropbox\\Faktury';
let fakturyCache = { czas: 0, pliki: null };
async function plikiFaktur() {
  if (fakturyCache.pliki && Date.now() - fakturyCache.czas < 10 * 60_000) return fakturyCache.pliki;
  const fs = require('fs/promises'); const path = require('path');
  const pliki = [];
  for (const kat of [path.join(FAKTURY_DIR, 'parsed'), FAKTURY_DIR]) {
    try { for (const n of await fs.readdir(kat)) if (n.toLowerCase().endsWith('.pdf')) pliki.push(path.join(kat, n)); } catch { /* brak katalogu */ }
  }
  fakturyCache = { czas: Date.now(), pliki };
  return pliki;
}
router.get('/faktura', async (req, res) => {
  const koncowka = require('../obsluga/sellasist-model').koncowkaPlikuFaktury(req.query.numer);
  if (!koncowka) return res.status(400).json({ blad: 'Nieprawidłowy numer faktury' });
  let plik = (await plikiFaktur()).find((p) => p.endsWith(koncowka));
  if (!plik) { fakturyCache.czas = 0; plik = (await plikiFaktur()).find((p) => p.endsWith(koncowka)); }   // świeża faktura
  if (!plik) return res.status(404).json({ blad: `Nie ma jeszcze PDF faktury ${req.query.numer} w Dropboxie` });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${require('path').basename(plik)}"`);
  require('fs').createReadStream(plik).on('error', () => res.end()).pipe(res);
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
  return { sprawa: { ...s, oczekiwania: json(s.oczekiwania, []), konto_nazwa: KONTA[s.konto] || s.konto }, wiadomosci, zamowienia, towary, gt_ok, watki,
    wysylka: wysylkaDla(s.zamowienie_id) };
}

router.get('/sprawy/:id', async (req, res) => {
  const d = await zbierzSprawe(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiej sprawy (może jeszcze się nie zsynchronizowała)' });
  res.json({ ...d, szkic: szkice.ostatniSzkic('sprawa', d.sprawa.id), ai: !!process.env.ANTHROPIC_API_KEY,
    tlumaczenia: szkice.tlumaczeniaDla(d.wiadomosci.map((x) => x.id)), do_tlumaczenia: szkice.ileDoTlumaczenia(d.wiadomosci),
    ...szkice.ostatniePodsumowanie('sprawa', d.sprawa.id, d.wiadomosci) });
});

router.post('/sprawy/:id/zrozum', async (req, res) => {
  const d = await zbierzSprawe(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiej sprawy' });
  await odpowiedzZrozum(req, res, { rodzaj: 'sprawa', id: d.sprawa.id, konto: d.sprawa.konto, sprawa: d.sprawa, wiadomosci: d.wiadomosci, zamowienia: d.zamowienia, towary: d.towary, wysylka: d.wysylka });
});

router.post('/sprawy/:id/szkic', express.json(), async (req, res) => {
  const d = await zbierzSprawe(req.params.id);
  if (!d) return res.status(404).json({ blad: 'Nie ma takiej sprawy' });
  await odpowiedzSzkicem(req, res, { rodzaj: 'sprawa', id: d.sprawa.id, konto: d.sprawa.konto, sprawa: d.sprawa,
    wiadomosci: d.wiadomosci, zamowienia: d.zamowienia, towary: d.towary, wysylka: d.wysylka });
});

module.exports = router;
