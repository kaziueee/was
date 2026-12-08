'use strict';

// Zwroty Allegro — podgląd paczki zwrotnej na Zebrze (etap 1, docs/zwroty-allegro.md). TYLKO ODCZYT.
// Montowane w app.js za wymagajRoli('admin', 'biuro', 'magazynier'): to dane zamówień klientów (bez loginu,
// e-maila i adresu — tych nie wysyłamy), a w następnych etapach z tego ekranu pójdą zwroty pieniędzy.

const express = require('express');
const zwroty = require('../services/zwroty-allegro');
const M = require('../services/zwroty-allegro-model');

const router = express.Router();

// Status z naszego serwisu (e.wms) przechodzi; błąd Allegro (403 bez uprawnienia, 404, 5xx) to dla
// Zebry 502 — inaczej 403 z Allegro wyglądałby jak brak uprawnień w WMS.
const blad = (res, e) => {
  const status = e.wms ? e.status : 502;
  if (status >= 500) console.warn('[zwroty-allegro]', e.message);
  res.status(status).json({ blad: e.message });
};

// GET /szukaj?kod=… — zeskanowany list (Allegro albo przewoźnika) albo numer zwrotu („5090/2026”).
// Jeden-trzy trafienia dostają od razu pełną kartę; więcej = sama lista (wybór na ekranie).
router.get('/szukaj', async (req, res) => {
  const kod = String(req.query.kod || '').trim();
  if (!kod) return res.status(400).json({ blad: 'Podaj kod paczki' });
  try {
    const trafienia = await zwroty.szukaj(kod);
    if (trafienia.length > 0 && trafienia.length <= 3) {
      const karty = await Promise.all(trafienia.map((t) => zwroty.karta(t.konto, t.zwrot)));
      return res.json({ kod, karty });
    }
    res.json({ kod, karty: [], lista: trafienia.map((t) => M.skrotZwrotu(t.konto, t.zwrot)) });
  } catch (e) { blad(res, e); }
});

// GET /lista — zwroty „dostarczone do nas”, „w drodze” i „nadane” z obu kont (60 dni).
// ?szczegoly=1 (desktop): dostarczone z pełną kartą (FS, KFS, zwroty wpłat) — kilka sekund.
router.get('/lista', async (req, res) => {
  try { res.json(await zwroty.lista(undefined, { szczegoly: req.query.szczegoly === '1' })); } catch (e) { blad(res, e); }
});

// GET /:konto/:id — karta jednego zwrotu (wejście z listy).
router.get('/:konto/:id', async (req, res) => {
  try {
    const konto = String(req.params.konto).toUpperCase();
    const zwrot = await zwroty.zwrotPoId(konto, req.params.id);
    res.json({ karty: [await zwroty.karta(konto, zwrot)] });
  } catch (e) { blad(res, e); }
});

module.exports = router;
