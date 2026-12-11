'use strict';

// Zwroty Allegro — podgląd paczki zwrotnej na Zebrze (etap 1, docs/zwroty-allegro.md). TYLKO ODCZYT.
// Montowane w app.js za wymagajRoli('admin', 'biuro', 'magazynier'): to dane zamówień klientów (bez loginu,
// e-maila i adresu — tych nie wysyłamy), a w następnych etapach z tego ekranu pójdą zwroty pieniędzy.

const express = require('express');
const zwroty = require('../services/zwroty-allegro');
const M = require('../services/zwroty-allegro-model');
const akcje = require('../services/zwroty-allegro-akcje');
const auth = require('../services/auth');
const audyt = require('../services/audyt');

// Przyciski z pieniędzmi i dokumentami — tylko biuro i admin (decyzja usera 08.12: „na razie biuro desktop”).
// Odczyt zostaje dla magazyniera (Zebra).
const tylkoBiuro = auth.wymagajRoli('admin', 'biuro');
// Co WMS już zrobił przy zwrocie (tabela zwroty_allegro) — dokładane do każdej karty.
const zAkcja = (k) => (k && k.id ? { ...k, akcja: akcje.opisAkcji(akcje.wiersz(k.id)) } : k);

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
      return res.json({ kod, karty: karty.map(zAkcja) });
    }
    res.json({ kod, karty: [], lista: trafienia.map((t) => M.skrotZwrotu(t.konto, t.zwrot)) });
  } catch (e) { blad(res, e); }
});

// GET /lista — zwroty „dostarczone do nas”, „w drodze” i „nadane” z obu kont (60 dni).
// ?szczegoly=1 (desktop): dostarczone z pełną kartą (FS, KFS, zwroty wpłat) — kilka sekund.
router.get('/lista', async (req, res) => {
  try {
    const l = await zwroty.lista(undefined, { szczegoly: req.query.szczegoly === '1' });
    for (const z of l.zwroty) { if (z.karta) z.karta = zAkcja(z.karta); z.akcja = akcje.opisAkcji(akcje.wiersz(z.id)); }
    res.json(l);
  } catch (e) { blad(res, e); }
});

// GET /:konto/:id — karta jednego zwrotu (wejście z listy).
router.get('/:konto/:id', async (req, res) => {
  try {
    const konto = String(req.params.konto).toUpperCase();
    const zwrot = await zwroty.zwrotPoId(konto, req.params.id);
    res.json({ karty: [zAkcja(await zwroty.karta(konto, zwrot))] });
  } catch (e) { blad(res, e); }
});

// POST /:konto/:id/u-nas — „Paczka jest u nas” dla paczki nieodebranej, gdy śledzenie nie pokazuje powrotu.
// Magazynier też (paczkę ma w ręku on). Zapis w Logu zmian; zwraca odświeżoną kartę.
router.post('/:konto/:id/u-nas', async (req, res) => {
  try {
    const konto = String(req.params.konto).toUpperCase();
    const kto = req.uzytkownik?.imie || null;
    const { zwrot, juz_bylo } = await zwroty.oznaczUNas(konto, req.params.id, kto);
    if (!juz_bylo) audyt.zapisz({ uzytkownik: kto, akcja: 'zwrot_allegro_u_nas', wynik: 'ok', szczegoly: { konto, zamowienie_id: zwrot.orderId } });
    res.json({ juz_bylo, karty: [zAkcja(await zwroty.karta(konto, zwrot))] });
  } catch (e) { blad(res, e); }
});

// GET /:konto/:id/plan?z_dostawa=1&ilosci={"<line_item_id>":n} (co przyszło w paczce, gdy mniej niż zgłoszono) — co zrobi przycisk: kwota zwrotu, pozycje KFS, karta, podgląd KFS w Sferze.
// Bez zapisu (podgląd KFS = zamknięty bez zapisu). Okno potwierdzenia na desktopie.
router.get('/:konto/:id/plan', tylkoBiuro, async (req, res) => {
  try {
    const konto = String(req.params.konto).toUpperCase();
    let ilosci = null;
    try { ilosci = req.query.ilosci ? JSON.parse(String(req.query.ilosci)) : null; } catch { return res.status(400).json({ blad: 'Złe ilości w paczce.' }); }
    const w = await akcje.przygotuj(konto, req.params.id, { zDostawa: req.query.z_dostawa === '1', ilosci });
    res.json({ karta: zAkcja(w.karta), plan: w.plan, podglad: w.podglad, zapis_wlaczony: w.zapis_wlaczony });
  } catch (e) { blad(res, e); }
});

// POST /:konto/:id/obsluz {z_dostawa, oczekiwana_kwota} — zwrot wpłaty w Allegro + wnioski o prowizję + KFS.
router.post('/:konto/:id/obsluz', tylkoBiuro, async (req, res) => {
  try {
    const konto = String(req.params.konto).toUpperCase();
    const wynik = await akcje.obsluz(konto, req.params.id, {
      zDostawa: req.body?.z_dostawa === true, ilosci: req.body?.ilosci && typeof req.body.ilosci === 'object' ? req.body.ilosci : null,
      oczekiwanaKwota: req.body?.oczekiwana_kwota, kto: req.uzytkownik?.imie || null,
    });
    res.json(wynik);
  } catch (e) { res.status(e.wms ? e.status : 502).json({ blad: e.message, ...(e.dane || {}) }); }
});

// POST /:konto/:id/kfs — „Ponów KFS”, gdy pieniądze już poszły, a korekta nie powstała.
router.post('/:konto/:id/kfs', tylkoBiuro, async (req, res) => {
  try { res.json(await akcje.ponowKfs(req.params.id, req.uzytkownik?.imie || null)); } catch (e) { blad(res, e); }
});

// Co dalej z towarem po KFS (services/zwroty-allegro-decyzje.js): wariant U/P albo reklamacja na K4R. Biuro.
// GET  /:konto/:id/decyzja/:tw  — okno: baza, oba warianty (istnieją? podpowiedź ceny), koszt i VAT do marży.
// POST /:konto/:id/wariant {tw_id, sufiks: 'U'|'P', cena}  — towar-wariant + RW/PW + zamknięcie strefy zwrotu.
// POST /:konto/:id/reklamacja {tw_id}                        — MM K4 → K4R.
// POST /:konto/:id/rozmontuj {tw_id}                         — zestaw: RW zestawu → PW składników (składniki na wózek).
// Błąd oddaje też `kroki` — co zdążyło się zrobić (zasada: zawsze wyraźny sukces albo błąd z przyczyną).
const decyzje = require('../services/zwroty-allegro-decyzje');
const zKrokami = (res, e) => res.status(e.wms ? e.status : 502).json({ blad: e.message, ...(e.dane || {}) });
router.get('/:konto/:id/decyzja/:tw', tylkoBiuro, async (req, res) => {
  try { res.json(await decyzje.plan(String(req.params.konto).toUpperCase(), req.params.id, Number(req.params.tw))); } catch (e) { zKrokami(res, e); }
});
router.post('/:konto/:id/wariant', tylkoBiuro, async (req, res) => {
  try {
    res.json(await decyzje.wariant(String(req.params.konto).toUpperCase(), req.params.id, {
      twId: Number(req.body?.tw_id), sufiks: String(req.body?.sufiks || ''), cena: req.body?.cena, kto: req.uzytkownik?.imie || null,
    }));
  } catch (e) { zKrokami(res, e); }
});
router.post('/:konto/:id/reklamacja', tylkoBiuro, async (req, res) => {
  try {
    res.json(await decyzje.reklamacja(String(req.params.konto).toUpperCase(), req.params.id, { twId: Number(req.body?.tw_id), kto: req.uzytkownik?.imie || null }));
  } catch (e) { zKrokami(res, e); }
});
router.post('/:konto/:id/rozmontuj', tylkoBiuro, async (req, res) => {
  try {
    res.json(await decyzje.rozmontuj(String(req.params.konto).toUpperCase(), req.params.id, { twId: Number(req.body?.tw_id), kto: req.uzytkownik?.imie || null }));
  } catch (e) { zKrokami(res, e); }
});

module.exports = router;
