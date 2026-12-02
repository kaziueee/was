const express = require('express');
const gtProdukty = require('../services/gt-produkty');
const gtDokumenty = require('../services/gt-dokumenty');
const doRozlozenia = require('../services/do-rozlozenia');
const gtZestawy = require('../services/gt-zestawy');
const montaz = require('../services/montaz');
const auth = require('../services/auth');

const router = express.Router();

// Zestawienia (desktop) - gotowe pytania "co przywiezc / czego brakuje". Czysty ODCZYT z GT,
// zadnych ruchow: kazda akcja idzie przez kartę produktu (modal), czyli tam, gdzie i tak sa
// wszystkie inwarianty.
//
// Zakladka "Przywozka" ma DWIE tabele, bo odpowiadaja na dwa rozne pytania:
//   1. co JUZ przyjechalo i lezy w strefie przyjec (nierozlozone MM z MAG/LS) - rozbite na
//      zrodlo, bo "przywiezione z Leszna" i "z MAG" to dla magazyniera dwie rozne rzeczy;
//   2. co DOPIERO trzeba przywiezc z MAG (rezerwacja na K4 przekracza stan hali, a zapas jest).

// GET /api/zestawienia/przywozka - obie tabele w jednym wywolaniu (jeden ekran = jedno pytanie
// do serwera; front nie musi ich synchronizowac).
//
// Tabela 2 obejmuje tez SKLADNIKI zestawow, ktorych automat nie zmontowal (2026-12-02): ZK rezerwuje
// zestaw, nie skladnik, wiec warunek na rezerwacji skladnika ich nie widzi. Ile przywiezc - z planu
// montazu (gt-zestawy.pobierzSkladnikiDoPrzywiezienia: K4 -> K4G -> MAG). To samo liczy zestawienie
// SQL „Przywozka” w Subiekcie (docs/subiekt-zestawienia/przywozka.sql). Pad samego planu nie gasi
// tabeli - wraca bez skladnikow i z flaga `zestawy_blad`.
router.get('/przywozka', async (req, res) => {
  let strefa, doPrzywiezienia, skladniki;
  let zestawyBlad = false;
  try {
    [strefa, doPrzywiezienia, skladniki] = await Promise.all([
      gtDokumenty.pobierzTowaryZPrzywozkamiK4().then((k) => doRozlozenia.zbierz(k, 'przywozki')),
      gtProdukty.listujProdukty({ zestawienie: 'przywozka', limit: 500, sort: 'razem', dir: 'desc' }),
      gtZestawy.pobierzSkladnikiDoPrzywiezienia('MAG').catch((err) => {
        console.error('[zestawienia] skladniki zestawow do przywiezienia:', err.message);
        zestawyBlad = true;
        return [];
      }),
    ]);
  } catch (err) {
    return res.status(503).json({ blad: 'Nie mozna pobrac danych z GT (baza niedostepna). Sprobuj ponownie.' });
  }

  const produkty = doPrzywiezienia.produkty;
  let razem = doPrzywiezienia.total;
  const naZestawy = new Map(skladniki.map((s) => [Number(s.id), s]));
  const juzSa = new Set(produkty.map((p) => Number(p.artykul_gt_id)));
  const brakujace = [...naZestawy.keys()].filter((id) => !juzSa.has(id));
  if (brakujace.length) {
    try {
      const dodatkowe = await gtProdukty.listujProdukty({ tylkoIdy: brakujace, limit: 500, sort: 'sku', dir: 'asc' });
      produkty.push(...dodatkowe.produkty);
      razem += dodatkowe.produkty.length;
    } catch (err) {
      console.error('[zestawienia] karty skladnikow zestawow:', err.message);
      zestawyBlad = true;
    }
  }
  for (const p of produkty) {
    const s = naZestawy.get(Number(p.artykul_gt_id));
    if (s) p.na_zestawy = { szt: s.szt, zestawy: s.zestawy };
  }

  res.json({
    strefa: strefa.sort(doRozlozenia.wgLokalizacji),
    do_przywiezienia: produkty,
    razem_strefa: strefa.length,
    razem_do_przywiezienia: razem,
    zestawy_blad: zestawyBlad,
  });
});

// GET /api/zestawienia/przywozka/strefa - sama tabela 1, dla Zebry. Osobno, bo Zebra rozklada
// towar i nie potrzebuje listy "co przywiezc" - a to drugie zapytanie do GT.
router.get('/przywozka/strefa', async (req, res) => {
  try {
    const kandydaci = await gtDokumenty.pobierzTowaryZPrzywozkamiK4();
    const pozycje = (await doRozlozenia.zbierz(kandydaci, 'przywozki')).sort(doRozlozenia.wgLokalizacji);
    res.json({ pozycje, razem: pozycje.length });
  } catch (err) {
    res.status(503).json({ blad: 'Nie mozna pobrac przywozek z GT (baza niedostepna). Sprobuj ponownie.' });
  }
});

// GET /api/zestawienia/przyjecia-wewn/strefa - PW (przyjecia wewnetrzne) dla Zebry. Analog
// przywozka/strefa: magazynier bierze z szuflady przyjec i odklada na regal (LOK, cel K4).
router.get('/przyjecia-wewn/strefa', async (req, res) => {
  try {
    const kandydaci = await gtDokumenty.pobierzTowaryZPrzyjeciamiWewnK4();
    const pozycje = (await doRozlozenia.zbierz(kandydaci, 'przyjecia')).sort(doRozlozenia.wgLokalizacji);
    res.json({ pozycje, razem: pozycje.length });
  } catch (err) {
    res.status(503).json({ blad: 'Nie mozna pobrac przyjec wewnetrznych z GT (baza niedostepna). Sprobuj ponownie.' });
  }
});

// GET /api/zestawienia/leszno - hala ponizej progu, a w LS jest zapas.
router.get('/leszno', async (req, res) => {
  try {
    const r = await gtProdukty.listujProdukty({ zestawienie: 'leszno', limit: 500, sort: 'razem', dir: 'asc' });
    res.json({ produkty: r.produkty, razem: r.total });
  } catch (err) {
    res.status(503).json({ blad: 'Nie mozna pobrac danych z GT (baza niedostepna). Sprobuj ponownie.' });
  }
});

// GET /api/zestawienia/nadsprzedaz - obiecane wiecej, niz mamy gdziekolwiek.
router.get('/nadsprzedaz', async (req, res) => {
  try {
    const r = await gtProdukty.listujProdukty({ zestawienie: 'nadsprzedaz', limit: 500, sort: 'razem', dir: 'asc' });
    res.json({ produkty: r.produkty, razem: r.total });
  } catch (err) {
    res.status(503).json({ blad: 'Nie mozna pobrac danych z GT (baza niedostepna). Sprobuj ponownie.' });
  }
});

// GET /api/zestawienia/zestawy-do-zmontowania - zestawy, ktore ZK zarezerwowalo na K4, a automat ich nie
// zmontowal (brak skladnikow w chwili przebiegu - do takiego ZK juz nie wraca). Plan montazu
// z zestawami w zestawach: services/zestawy-model.js (planMontazu).
router.get('/zestawy-do-zmontowania', async (req, res) => {
  try {
    const pozycje = await gtZestawy.pobierzDoZmontowania();
    res.json({ pozycje, razem: pozycje.length });
  } catch (err) {
    res.status(503).json({ blad: 'Nie mozna pobrac zestawow do zmontowania z GT (baza niedostepna). Sprobuj ponownie.' });
  }
});

// POST /api/zestawienia/zmontuj {tw_id, ilosc?, podglad?} - montaz zestawu przez most (RW skladnikow +
// PW zestawu). JEDYNY zapis w tym routerze, wiec sesja i blokada ucznia stoja na samej trasie (router
// jest zamontowany bez sesji, bo reszta to czysty odczyt). Limity (ile z K4, rezerwacje) liczy
// services/montaz.js od nowa z GT - front tylko podpowiada.
router.post('/zmontuj', auth.wymagajSesji, auth.blokujUcznia(), async (req, res) => {
  const { tw_id, ilosc, podglad, operator } = req.body ?? {};
  try {
    res.json(await montaz.zmontuj({ twId: tw_id, ilosc, operator, podglad: podglad === true }));
  } catch (err) {
    if (err instanceof montaz.BladMontazu) return res.status(err.status).json({ blad: err.message, ...(err.szczegoly || {}) });
    res.status(500).json({ blad: `Montaz nie powiodl sie: ${err.message}` });
  }
});

module.exports = router;
