'use strict';

// /api/przerzuty - przerzuty towaru z K4/K4G do sklepu (MAG). Strona sklepu: /sklep/ (katalog,
// koszyk, zamowienia); zbiorka i wysylka MM: Zebra (public/zebra/przerzuty.js).
// Logika: services/przerzuty.js (+ czysty services/przerzuty-model.js).
//
// Role (zamkiem jest backend, nie widocznosc ekranu - zasada 5):
//   SKLEP - przeglad katalogu, skladanie i anulowanie zamowien: sklep, admin, biuro, magazynier,
//   HALA  - zbiorka i wysylka MM: admin, magazynier, biuro (uczen nie wystawia MM, sklep nie
//           zbiera z hali),
//   CENY  - zmiana ceny Detalicznej ze strony sklepu: admin, biuro, sklep (M.ROLE_CENY).

const express = require('express');
const auth = require('../services/auth');
const przerzuty = require('../services/przerzuty');
const katalog = require('../services/przerzuty-katalog');
const cenaDet = require('../services/przerzuty-cena');
const przywozka = require('../services/przywozka-sklep');
const M = require('../services/przerzuty-model');
const { dzisLokalnie } = require('../services/sprzedaz-model');

const router = express.Router();
const SKLEP = auth.wymagajRoli('admin', 'biuro', 'magazynier', 'sklep');
const HALA = auth.wymagajRoli('admin', 'biuro', 'magazynier');
const CENY = auth.wymagajRoli(...M.ROLE_CENY);

// Bledy serwisu niosa wlasny kod HTTP (BladPrzerzutu); reszta idzie do globalnego handlera.
const obsluz = (fn) => async (req, res, next) => {
  try {
    const wynik = await fn(req, res);
    if (!res.headersSent) res.json(wynik ?? { ok: true });
  } catch (e) {
    if (e instanceof przerzuty.BladPrzerzutu) return res.status(e.kod).json({ blad: e.message, ...(e.dane || {}) });
    next(e);
  }
};
const kto = (req) => req.uzytkownik?.imie ?? null;

// --- sklep ---

router.get('/slowniki', SKLEP, (req, res) => {
  res.json({ widoki: M.WIDOKI, statusy: M.STATUSY, nowosci_dni: M.NOWOSCI_DNI, hit_min: M.HIT_MIN_SZT });
});

// GET /katalog?widok=nowosci|sklep|hity|wszystko&q=&grupa=&brakMag=1&dni=30&sort=&offset=&limit=&odswiez=1
router.get('/katalog', SKLEP, obsluz(async (req) => {
  let k;
  try {
    k = await katalog.katalog({ odswiez: req.query.odswiez === '1' });
  } catch (e) {
    throw new przerzuty.BladPrzerzutu(503, 'Subiekt nie odpowiada — katalog niedostępny. Spróbuj za chwilę.');
  }
  const dni = Math.min(Math.max(Number(req.query.dni) || M.NOWOSCI_DNI, 1), 120);
  const wynik = M.filtrujKatalog(k.pozycje, {
    widok: req.query.widok, q: req.query.q, grupa: req.query.grupa, brakMag: req.query.brakMag === '1',
    dni, dzis: dzisLokalnie(), sort: req.query.sort, offset: req.query.offset, limit: req.query.limit,
  });
  // ile juz jest w otwartych zamowieniach - zeby sklep nie zamawial drugi raz
  const pozycje = wynik.pozycje.map(({ koszt, ...p }) => {   // koszt zakupu nie wychodzi do przegladarki - tylko marza
    const w = k.wZam.get(String(p.tw_id));
    return w ? { ...p, w_zamowieniu: w } : p;
  });
  // przycisk edycji ceny: rola z prawem do cen i most, ktory umie zapisac Detaliczna (backend i tak sprawdza oba)
  const cena_edycja = M.ROLE_CENY.includes(req.uzytkownik?.rola) && await cenaDet.mostUmie();
  return { ...wynik, pozycje, cena_edycja, stan_na: new Date(k.czas).toISOString(), sprzedaz_na: k.sprzedaz_na, dni };
}));

// POST /cena-detaliczna { tw_id, cena, oczekiwana, potwierdz? } - cena Detaliczna (poziom 1) przez Sfere
router.post('/cena-detaliczna', CENY, obsluz(async (req) => cenaDet.ustawDetaliczna(req.body || {}, kto(req))));

// --- przywozka ze sklepu na K4 (MAG -> K4) - services/przywozka-sklep.js ---
// GET  /przywozka                lista do skompletowania (to, co K4 potrzebuje z MAG)
// POST /przywozka/skan {kod}     kod ze skanera -> tw_Id wg GT
// POST /przywozka/wyslij         { pozycje: [{tw_id, potrzeba, ilosc, reczne}], uwagi } -> MM MAG -> K4 (pelne albo niepelne)
// GET  /przywozka/historia       ostatnie wysylki z numerami MM (stan: wyslana | niewyslana | anulowana)
// POST /przywozka/:id/ponow       niewyslana -> jeszcze raz do mostu (job ponawiania przywozek nie rusza)
// POST /przywozka/:id/anuluj      niewyslana -> usun z kolejki (np. towar pojechal recznym MM w Subiekcie)
router.get('/przywozka', SKLEP, obsluz(async () => przywozka.lista()));
router.post('/przywozka/skan', SKLEP, obsluz(async (req) => przywozka.skan(req.body?.kod)));
router.post('/przywozka/wyslij', SKLEP, obsluz(async (req, res) => {
  const w = await przywozka.wyslij(req.body || {}, kto(req));
  res.status(201);
  return w;
}));
router.get('/przywozka/historia', SKLEP, obsluz(async (req) => ({ przywozki: przywozka.historia({ limit: req.query.limit }) })));
router.post('/przywozka/:id/ponow', SKLEP, obsluz(async (req) => przywozka.ponow(req.params.id, kto(req))));
router.post('/przywozka/:id/anuluj', SKLEP, obsluz(async (req) => przywozka.anuluj(req.params.id, kto(req))));

// GET /?status=otwarte|wyslane|wszystkie
router.get('/', SKLEP, obsluz(async (req) => {
  const s = req.query.status;
  const statusy = s === 'otwarte' ? M.OTWARTE : s === 'wyslane' ? ['wyslane'] : null;
  return { zamowienia: przerzuty.lista({ statusy, limit: req.query.limit }) };
}));

// POST / { pozycje: [{tw_id, ilosc}], uwagi?, mag_cel? }
router.post('/', SKLEP, obsluz(async (req, res) => {
  const id = await przerzuty.utworz({ ...req.body, kto: kto(req) });
  res.status(201);
  return { id };
}));

router.get('/:id', SKLEP, obsluz(async (req) => przerzuty.szczegoly(req.params.id, { gt: req.query.gt === '1' })));

// POST /:id/anuluj - sklep: tylko 'nowe'; magazyn (rola HALA): takze w zbiorce, dopoki nic nie pojechalo
// POST /:id/anuluj { zbiorka? } - „Usuń” ze strony sklepu (i z Zebry). Zamówienie w zbiórce tylko z jawnym
// zbiorka:true (front pyta: magazynier musi odłożyć pobrany towar) - zasada 5, nie sam ekran. Wysłanego nie da się.
router.post('/:id/anuluj', SKLEP, obsluz(async (req) => {
  przerzuty.anuluj(req.params.id, kto(req), { tezWZbiorce: req.body?.zbiorka === true });
}));

// --- hala (Zebra) ---

// POST /hala - nowy przerzut zalozony na Zebrze (od razu w zbiorce tej osoby) → { id }
router.post('/hala', HALA, obsluz(async (req, res) => {
  res.status(201);
  return { id: przerzuty.utworzZHali(kto(req)) };
}));

// POST /polacz { ids: [..] } - scal zamowienia sklepu w najstarsze i zacznij je zbierac → { id }
router.post('/polacz', HALA, obsluz(async (req) => ({ id: przerzuty.polacz(req.body?.ids, kto(req)) })));

// POST /:id/hala-skan { kod } | { tw_id } - skan (albo wybor z listy po lokalizacji / nazwie) w przerzucie z hali:
// pozycja istniejaca albo nowa → { pozycja_id }. Nieznany kod → 404 z nieznany_kod:true (Zebra szuka wtedy
// lokalizacji / nazwy przez /api/lokalizacje/skan).
router.post('/:id/hala-skan', HALA, obsluz(async (req) => ({ pozycja_id: await przerzuty.pozycjaZeSkanu(req.params.id, req.body || {}, kto(req)) })));

router.post('/:id/zbiorka', HALA, obsluz(async (req) => {
  przerzuty.rozpocznij(req.params.id, kto(req), { przejmij: !!req.body?.przejmij });
  return przerzuty.szczegoly(req.params.id, { gt: true });
}));

router.post('/:id/skan', HALA, obsluz(async (req) => {
  if (!req.body?.kod) throw new przerzuty.BladPrzerzutu(400, 'Brak kodu');
  return { pozycja_id: await przerzuty.znajdzPozycjePoKodzie(req.params.id, req.body.kod) };
}));

router.get('/:id/pozycje/:pid/zrodla', HALA, obsluz(async (req) => przerzuty.zrodlaPozycji(req.params.id, req.params.pid)));

// POST /:id/pozycje/:pid/pobranie { klucz, ilosc }
router.post('/:id/pozycje/:pid/pobranie', HALA, obsluz(async (req) => {
  await przerzuty.dodajPobranie(req.params.id, req.params.pid, req.body || {}, kto(req));
  return przerzuty.zrodlaPozycji(req.params.id, req.params.pid);
}));

router.delete('/:id/pobrania/:bid', HALA, obsluz(async (req) => {
  przerzuty.cofnijPobranie(req.params.id, req.params.bid, kto(req));
}));

// POST /:id/pozycje/:pid/brak { brak: true|false }
router.post('/:id/pozycje/:pid/brak', HALA, obsluz(async (req) => {
  przerzuty.ustawBrak(req.params.id, req.params.pid, req.body?.brak !== false, kto(req));
}));

router.post('/:id/wyslij', HALA, obsluz(async (req) => przerzuty.wyslij(req.params.id, kto(req))));

module.exports = router;
