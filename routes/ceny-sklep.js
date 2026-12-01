'use strict';

// Ceny → „Cena sklepu” (2026-12-01): cena SPECJALNA w Subiekcie (poziom 3) = cena sklepu poszukiwaczefrajdy.pl.
// Montowane w routes/ceny.js pod /api/ceny/sklep — TYLKO ADMIN (decyzja usera 2026-12-01), także odczyt (koszt zakupu).
//
//   GET  /api/ceny/sklep                gotowa lista z workera WMS-Pricing (pricing/cena-sklepu.js) albo { brak: true }
//   POST /api/ceny/sklep/odswiez        prośba o świeży przebieg (worker podchwyci w ≤ 1 min)
//   GET  /api/ceny/sklep/podglad        ?tw_id=&cena= albo ?tw_id=&marza= — wycena na świeżych danych z GT, bez zapisu
//   POST /api/ceny/sklep/cena           { zmiany: [{ tw_id, cena, oczekiwana }], potwierdz?, podglad? }
//
// Zapis WYŁĄCZNIE przez most (Sfera, POST /api/towar/cena) — nigdy SQL-em: na tw_Cena wisi zaszyfrowany trigger InsERT,
// a GT trzyma przy poziomie też netto/zysk/narzut/marżę, które Sfera przelicza jak ręczna edycja (test Z_KAJTEK
// 2026-12-01). Reguły (backend jest autorytatywny, zasada 5):
//   - cenę i stan GT czytamy na nowo przy każdym zapisie; `oczekiwana` ≠ cena w GT = 409 (ktoś zmienił w Subiekcie),
//     a most sprawdza to jeszcze raz tuż przed Zapisz;
//   - ostrzeżenia (strata, marża < 30%, skok > 30%, brak kosztu) nie blokują, ale bez `potwierdz: true` = 409;
//   - pozycja, której nie da się zmienić, nie zatrzymuje reszty — wraca z `blad`; zapis po kolei (most ma jeden wątek).

const express = require('express');
const auth = require('../services/auth');
const audyt = require('../services/audyt');
const bridge = require('../services/gt-bridge');
const { query } = require('../services/gt-sql');
const { wycenaHurtem } = require('../services/cennik');
const { stan } = require('../pricing/db');
const job = require('../pricing/cena-sklepu');
const model = require('../services/cena-sklepu-model');

const MAX_NA_RAZ = 50;

module.exports = function cenaSklepuRouter({ asyncH }) {
  const router = express.Router();
  router.use(auth.wymagajRoli('admin'));

  router.get('/', (req, res) => {
    const w = stan.get('cena_sklepu');
    const blad = stan.get('blad_cena_sklepu')?.wartosc || null;
    const zlecone = stan.get('cena_sklepu_zlec')?.wartosc === '1';
    if (!w?.wartosc) return res.json({ brak: true, blad, zlecone });
    res.type('application/json').send(`{"blad":${JSON.stringify(blad)},"zlecone":${zlecone},"wynik":${w.wartosc}}`);
  });

  router.post('/odswiez', (req, res) => {
    stan.set('cena_sklepu_zlec', '1');
    res.json({ ok: true });
  });

  // Świeże dane z GT: towar + koszt → wiersz jak na liście (bez konkurencji — ta jest w liście z workera).
  async function swieze(twIds) {
    let towary, wyceny;
    try {
      towary = await job.towaryPoId(query, twIds);
      wyceny = await wycenaHurtem([...towary.keys()]);
    } catch (e) {
      const err = new Error(`Subiekt nie odpowiada: ${e.message}`);
      err.status = 503;
      throw err;
    }
    const m = new Map();
    for (const [id, t] of towary) m.set(id, job.wiersz(t, wyceny.get(id), null, null));
    return m;
  }

  // GT padnięte = 503 z powodem (globalny handler dałby 500 „błąd serwera”). null = odpowiedź już wysłana.
  async function swiezeLub503(res, twIds) {
    try { return await swieze(twIds); } catch (e) {
      if (e.status !== 503) throw e;
      res.status(503).json({ blad: e.message });
      return null;
    }
  }

  router.get('/podglad', asyncH(async (req, res) => {
    const twId = Number(req.query.tw_id);
    if (!Number.isInteger(twId) || twId <= 0) return res.status(400).json({ blad: 'tw_id musi być liczbą całkowitą' });
    const m = await swiezeLub503(res, [twId]);
    if (!m) return;
    const w = m.get(twId);
    if (!w) return res.status(404).json({ blad: `Nie ma towaru tw_Id=${twId}` });
    let cena = null;
    if (req.query.marza != null && req.query.marza !== '') {
      const marza = Number(String(req.query.marza).replace(',', '.'));
      if (!Number.isFinite(marza) || marza <= -100 || marza >= 100) return res.status(400).json({ blad: 'Marża musi być liczbą od −99 do 99' });
      cena = model.cenaDlaMarzy(w.koszt, marza, w.vat);
      if (cena == null) return res.status(400).json({ blad: 'Koszt zakupu nieznany — ceny z marży nie da się policzyć', wiersz: w });
    } else if (req.query.cena != null && req.query.cena !== '') {
      const c = model.walidujCene(req.query.cena);
      if (c.blad) return res.status(400).json({ blad: c.blad, wiersz: w });
      cena = c.cena;
    }
    const ocena = cena != null ? model.ocenReczna({ brutto: cena, teraz: w.teraz, koszt: w.koszt, vat: w.vat }) : null;
    res.json({ wiersz: w, cena, ocena });
  }));

  router.post('/cena', asyncH(async (req, res) => {
    const b = req.body || {};
    const zmiany = Array.isArray(b.zmiany) ? b.zmiany : [];
    if (!zmiany.length) return res.status(400).json({ blad: 'Podaj zmiany: [{ tw_id, cena, oczekiwana }]' });
    if (zmiany.length > MAX_NA_RAZ) return res.status(400).json({ blad: `Najwyżej ${MAX_NA_RAZ} towarów naraz` });
    const kto = b.operator || null;
    const podglad = b.podglad === true;

    // 1. Walidacja wejścia i świeży odczyt GT dla wszystkich pozycji naraz.
    const pozycje = zmiany.map((z) => {
      const twId = Number(z?.tw_id);
      if (!Number.isInteger(twId) || twId <= 0) return { tw_id: z?.tw_id ?? null, blad: 'tw_id musi być liczbą całkowitą' };
      const c = model.walidujCene(z.cena);
      if (c.blad) return { tw_id: twId, blad: c.blad };
      const oczekiwana = z.oczekiwana == null || z.oczekiwana === '' ? null : Number(z.oczekiwana);
      if (oczekiwana == null || !Number.isFinite(oczekiwana) || oczekiwana < 0) return { tw_id: twId, blad: 'Brak ceny, którą widziałeś przed zmianą (oczekiwana)' };
      return { tw_id: twId, cena: c.cena, oczekiwana };
    });
    if (new Set(pozycje.map((p) => p.tw_id)).size !== pozycje.length) return res.status(400).json({ blad: 'Ten sam towar dwa razy na liście' });
    const gt = await swiezeLub503(res, pozycje.filter((p) => !p.blad).map((p) => p.tw_id));
    if (!gt) return;

    for (const p of pozycje) {
      if (p.blad) continue;
      const w = gt.get(p.tw_id);
      if (!w) { p.blad = `Nie ma towaru tw_Id=${p.tw_id}`; continue; }
      p.symbol = w.symbol;
      p.nazwa = w.nazwa;
      p.teraz = w.teraz;
      if (Math.abs(w.teraz - p.oczekiwana) > 0.005) { p.blad = `Cena w Subiekcie to ${model.zl(w.teraz)}, a nie ${model.zl(p.oczekiwana)} — ktoś ją zmienił, odśwież widok`; p.zmieniona = true; continue; }
      if (Math.abs(w.teraz - p.cena) < 0.005) { p.blad = `${model.zl(p.cena)} to już obecna cena`; continue; }
      p.ocena = model.ocenReczna({ brutto: p.cena, teraz: w.teraz, koszt: w.koszt, vat: w.vat });
      p.przed = model.wycena(w.teraz, w.koszt, w.vat);
      p.koszt = w.koszt;
    }

    const doZapisu = pozycje.filter((p) => !p.blad);
    const ostrzezenia = doZapisu.filter((p) => p.ocena.ostrzezenia.length);
    if (podglad || (ostrzezenia.length && b.potwierdz !== true)) {
      const status = podglad ? 200 : 409;
      return res.status(status).json({
        podglad: true, potwierdzenie: !podglad && ostrzezenia.length > 0,
        blad: !podglad ? `${ostrzezenia.length} z ${doZapisu.length} cen wymaga potwierdzenia` : undefined,
        pozycje,
      });
    }

    // 2. Zapis po kolei przez most. Odmowa jednej pozycji nie zatrzymuje reszty; awaria mostu (brak połączenia)
    //    zatrzymuje — kolejne próby skończyłyby się tak samo.
    let zapisane = 0;
    for (const p of doZapisu) {
      const r = await bridge.ustawCene({ tw_id: p.tw_id, poziom: model.POZIOM_SKLEPU, brutto: p.cena, oczekiwana_brutto: p.teraz });
      if (!r.ok) {
        p.blad = r.dane?.blad || r.blad || `most odpowiedział ${r.status}`;
        if (r.status === 0) { for (const q of doZapisu) if (!q.blad && !q.zapisano) q.blad = 'pominięte — most niedostępny'; break; }
        continue;
      }
      p.zapisano = true;
      zapisane++;
      p.netto = r.dane?.nowa_netto ?? p.ocena.netto;
      audyt.zapisz({
        uzytkownik: kto, akcja: 'cena_sklepu', artykul_gt_id: p.tw_id, artykul_symbol: p.symbol,
        przed: { specjalna: p.teraz, marza: p.przed.marza }, po: { specjalna: p.cena, netto: p.netto, marza: p.ocena.marza },
        wynik: 'ok', szczegoly: { koszt: p.koszt, ostrzezenia: p.ocena.ostrzezenia.map((x) => x.kod) },
      });
      console.log(new Date().toISOString(), `[ceny] cena sklepu ${p.symbol}: ${p.teraz} → ${p.cena} (${kto || '?'})`);
    }
    if (zapisane) stan.set('cena_sklepu_zlec', '1');   // lista przeliczy się w ≤ 1 min; front łata swoje wiersze od razu

    // Świeże wiersze zapisanych towarów (do podmiany na ekranie bez czekania na worker).
    let wiersze = [];
    if (zapisane) {
      try { wiersze = [...(await swieze(doZapisu.filter((p) => p.zapisano).map((p) => p.tw_id))).values()]; } catch { /* lista z workera */ }
    }
    // 200 = wszystko zapisane; 207 = część; 409 = nic do zapisu (same odmowy walidacji); 502 = most odrzucił wszystko.
    const status = zapisane === pozycje.length ? 200 : zapisane ? 207 : doZapisu.length ? 502 : 409;
    res.status(status).json({ zapisane, pozycje, wiersze });
  }));

  return router;
};
