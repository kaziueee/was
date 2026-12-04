const express = require('express');
const { pobierzUzupelnienia } = require('../services/uzupelnienia');
const montaz = require('../services/montaz');

const router = express.Router();

// GET /api/uzupelnienia - lista "Uzupelnienia K4" (towary do sciagniecia z K4 Gora
// na K4) z rozbiciem rezerwacji na kanaly wysylki. GT-centryczne - blad polaczenia
// z GT propagujemy jako 500 (bez danych z GT lista nie ma sensu).
router.get('/', async (req, res, next) => {
  try {
    const pozycje = await pobierzUzupelnienia();
    res.json({ pozycje, total: pozycje.length });
  } catch (err) {
    next(err);
  }
});

// POST /api/uzupelnienia/montaz {artykul_gt_id, operator} - po sciagnieciu skladnika z K4G na K4 montuje
// zestawy, ktore da sie juz zmontowac z K4 (services/montaz.js zmontujPoUzupelnieniu - plan od nowa z GT,
// limity jak "Zmontuj z K4"). Sesja i blokada ucznia: router zamontowany z wymagajSesjiNaZapisie + blokujUcznia.
router.post('/montaz', async (req, res) => {
  const { artykul_gt_id, operator } = req.body ?? {};
  try {
    res.json(await montaz.zmontujPoUzupelnieniu({ skladnikId: artykul_gt_id, operator }));
  } catch (err) {
    if (err instanceof montaz.BladMontazu) return res.status(err.status).json({ blad: err.message });
    res.status(500).json({ blad: `Montaz nie powiodl sie: ${err.message}` });
  }
});

module.exports = router;
