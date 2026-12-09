const express = require('express');
const path = require('path');

require('./db/database'); // inicjalizacja bazy przy starcie

const lokalizacjeRouter = require('./routes/lokalizacje');
const ruchyRouter = require('./routes/ruchy');
const magazynyRouter = require('./routes/magazyny');
const produktyRouter = require('./routes/produkty');
const rozjazdyRouter = require('./routes/rozjazdy');
const pulpitRouter = require('./routes/pulpit');
const uzupelnieniaRouter = require('./routes/uzupelnienia');
const sciezkiRouter = require('./routes/sciezki');
const zwrotyRouter = require('./routes/zwroty');
const zwrotyAllegroRouter = require('./routes/zwroty-allegro');
const dostawyRouter = require('./routes/dostawy');
const zestawieniaRouter = require('./routes/zestawienia');
const doSprawdzeniaRouter = require('./routes/do-sprawdzenia');
const audytRouter = require('./routes/audyt');
const statusRouter = require('./routes/status');
const uzytkownicyRouter = require('./routes/uzytkownicy');
const kartonyRouter = require('./routes/kartony');
const cennikRouter = require('./routes/cennik');
const sprzedazRouter = require('./routes/sprzedaz');
const analizaRouter = require('./routes/analiza');
const cenyRouter = require('./routes/ceny');
const obslugaRouter = require('./routes/obsluga');
const blokadyRouter = require('./routes/blokady');
const przerzutyRouter = require('./routes/przerzuty');
const blokady = require('./services/blokady');
const auth = require('./services/auth');
const ruchyRetry = require('./services/ruchy-retry');
const rozjazdyJob = require('./services/rozjazdy');
const wagaGabJob = require('./services/waga-gabarytowa-job');
const strefyWGtJob = require('./services/strefy-w-gt-job');
const rozmontowaniaJob = require('./services/rozmontowania');
const montazAutoJob = require('./services/montaz-auto');
const kartotekaJob = require('./services/kartoteka');
const backupJob = require('./services/backup-watek');   // backup w osobnym watku (zasada 7)
const hurtPlnJob = require('./services/sellasist-hurt-pln');   // Hurt_PLN w Sellasist = Hurt EUR × NBP, o 3:00
const paczkiNieodebraneJob = require('./services/paczki-nieodebrane');   // śledzenie wysłanych paczek Allegro pod „zwrot do nadawcy”
const analizaWatek = require('./services/analiza-watek');
const reconciliacjaMM = require('./services/reconciliacja-mm');
const watek = require('./services/watek');
const pomiarPetli = require('./services/pomiar-petli');
const awarie = require('./services/awarie');

// globalne lapanie wyjatkow/odrzuconych obietnic + rotacja logu awarii - jak najwczesniej
awarie.start();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// goly host -> aplikacja Zebry (SPA: menu + Ruch w ruch.html)
app.get('/', (req, res) => res.redirect('/zebra/ruch.html'));

// Cache-Control: no-cache => przegladarka (Chrome na Zebrze) ZAWSZE rewaliduje
// statyki (CSS/JS/HTML). Pliki sa male, siec to LAN, a dzieki temu po edycji
// terminal od razu dostaje swieza wersje - bez tego Chrome serwuje stary app.css
// (tak powstal "duch" kroku wybor na ekranie start po zmianie CSS).
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
}));

// rola „sklep" (strona /sklep/) pisze tylko zamowienia przerzutow i wlasna sesje - przed wszystkimi trasami
app.use('/api', auth.ograniczSklep(['/przerzuty', '/uzytkownicy']));

// logowanie/uzytkownicy (obsluguje wlasny auth) + blokady edycji (wymagaja sesji w routerze)
app.use('/api/uzytkownicy', uzytkownicyRouter);
// kartony: odczyt (GET, /dobierz) otwarty - czyta go podglad na Parametrach; mutacje admin-only
// wewnatrz routera (auth.wymagajAdmin). Stad montaz "goly", jak uzytkownicy.
app.use('/api/kartony', kartonyRouter);
app.use('/api/blokady', blokadyRouter);

// Na zapisach (POST/PUT/DELETE) wymagamy sesji i WSTRZYKUJEMY operatora z tokenu do req.body
// (backend = zrodlo prawdy dla "kto"; handlery w routes/* nie musza byc zmieniane). GET otwarte.
// blokujUcznia(...) to FABRYKA - kazde uzycie musi byc wywolane. Podanie samej funkcji
// (bez nawiasow) przekazaloby Expressowi fabryke jako middleware i trasa sypalaby 500.
// Uczen ma dostep do Sciezek, zwrotow i podgladu. Pierwsze dwa wyjatki to dokladnie to, czego
// wymaga ekran Zwrotow na Zebrze (public/zebra/zwroty.js) - nic ponadto:
//   /lokalizacje/kod/:kod - GET, rozwiazanie zeskanowanego kodu lokalizacji docelowej
//   /ruchy/rozloz         - samo odlozenie; handler dodatkowo zaweza ucznia do kubelka 'zwrot'
// Do tego sprawdzarka (ekran „Sprawdz", public/zebra/sprawdz.js): /lokalizacje/skan i /skan-id
// to czysty odczyt „co tu lezy / gdzie to lezy", wiec uczen ma je otwarte - pytanie o miejsce
// towaru zadaje na hali kazdy, a jedyna droga do odpowiedzi prowadzila dotad przez ekran Ruch,
// czyli przez ekran wystawiajacy MM. Przepustki sa ZAWEZONE DO GET, zeby dopisany kiedys POST
// pod tym prefiksem nie wpadl tu razem z odczytem (zob. blokujUcznia).
app.use('/api/lokalizacje', auth.wymagajSesjiNaZapisie,
  auth.blokujUcznia(['GET /kod', 'GET /skan', 'GET /skan-id']), lokalizacjeRouter);
app.use('/api/ruchy', auth.wymagajSesjiNaZapisie, auth.blokujUcznia(['/rozloz']), blokady.middlewareRuch, ruchyRouter);
app.use('/api/uzupelnienia', auth.wymagajSesjiNaZapisie, auth.blokujUcznia(), uzupelnieniaRouter);
app.use('/api/sciezki', auth.wymagajSesjiNaZapisie, sciezkiRouter);
// Podglad paczki zwrotnej Allegro (Zebra, docs/zwroty-allegro.md): dane zamowien klientow, wiec rola takze na
// odczyt, a uczen poza - z tego ekranu pojda w kolejnych etapach zwroty pieniedzy.
app.use('/api/zwroty-allegro', auth.wymagajRoli('admin', 'biuro', 'magazynier'), zwrotyAllegroRouter);
app.use('/api/zwroty', auth.wymagajSesjiNaZapisie, zwrotyRouter);   // uczen: zwroty to jego robota
app.use('/api/dostawy', auth.wymagajSesjiNaZapisie, auth.blokujUcznia(), dostawyRouter);
app.use('/api/zestawienia', zestawieniaRouter);  // czysty odczyt z GT - bez sesji
app.use('/api/do-sprawdzenia', doSprawdzeniaRouter);  // czysty odczyt (GT + kopia WMS), nie robi ruchow
// Ceny i sprzedaz tylko dla admin/biuro - takze odczyt (koszt zakupu nie jest dla hali).
app.use('/api/cennik', auth.wymagajRoli('admin', 'biuro'), cennikRouter);  // odczyt z GT - koszt zakupu (tc_CenaNetto0) + ceny per rynek
app.use('/api/sprzedaz', auth.wymagajRoli('admin', 'biuro'), sprzedazRouter);  // zadanie sprzedazowe (FS z GT)
// analiza sprzedazy (zysk, marza, koszt): TYLKO admin - decyzja usera 2026-10-21; biuro ma zadanie sprzedazowe wyzej
app.use('/api/analiza', auth.wymagajRoli('admin'), analizaRouter);  // czyta tylko db/sprzedaz.db (docs/analiza-sprzedazy.md)
app.use('/api/ceny', auth.wymagajRoli('admin', 'biuro'), cenyRouter);  // repricer: odczyt db/pricing.db (liczy osobny proces pricing/worker.js); admin + biuro od 2026-10-16 (decyzja usera), także przełączanie automatu
app.use('/api/obsluga', auth.wymagajRoli('admin', 'biuro'), obslugaRouter);  // obsługa klienta Allegro: odczyt db/obsluga.db (pisze worker WMS-Pricing); dane klientów — także odczyt za rolą
// przerzuty K4/K4G -> sklep (MAG): katalog i zamowienia (sklep), zbiorka i MM (Zebra); role w routerze
app.use('/api/przerzuty', przerzutyRouter);
app.use('/api/magazyny', magazynyRouter);
app.use('/api/status', statusRouter); // publiczny - pasek stanu na ekranie logowania
// GET-y to czysty odczyt z GT (skany, wyszukiwanie) - otwarte. PUT /:id/atrybuty zapisuje
// wymiary/wage do pol wlasnych GT, wiec trasa dostaje wymagajSesjiNaZapisie (operator z tokenu).
app.use('/api/produkty', auth.wymagajSesjiNaZapisie, produktyRouter);
app.use('/api/rozjazdy', rozjazdyRouter);
app.use('/api/pulpit', pulpitRouter);
app.use('/api/audyt', audytRouter);

// error-handling middleware MUSI byc po trasach (Express: 4 argumenty = handler bledow)
app.use(awarie.middleware);

app.listen(PORT, () => {
  console.log(`WMS nasluchuje na porcie ${PORT}`);
});

ruchyRetry.start();
rozjazdyJob.start();
wagaGabJob.start();
// joby co 10 min startowały w tej samej sekundzie i ich synchroniczne części się sumowały (sonda SRV 2026-10-21:
// do 871 ms) — rozsunięte o 3 min; pomiar pętli (logs/petla-*.log) po „sekundzie w cyklu” pokazuje, który to job
setTimeout(() => strefyWGtJob.start(), 3 * 60 * 1000).unref();
setTimeout(() => rozmontowaniaJob.start(), 6 * 60 * 1000).unref();
setTimeout(() => montazAutoJob.start(), 9 * 60 * 1000).unref();   // montaż zestawów pominiętych przez automat kompletacji (WMS_MONTAZ_AUTO)
kartotekaJob.start();   // odswiezanie kopii kartoteki GT (symbol/nazwa/EAN) w stany_lokalizacji
backupJob.start();
hurtPlnJob.start();
paczkiNieodebraneJob.start();   // pierwszy przebieg 12 min po starcie, potem co ZWROTY_NIEODEBRANE_MIN (30)
analizaWatek.start();   // analiza sprzedazy w osobnym watku (nie blokuje Zebry): FS/ZK z GT do db/sprzedaz.db co 15 min, nocny przebieg, Trendy
reconciliacjaMM.start();
watek.uruchom(require.resolve('./services/pulpit-snapshot'), 'pulpit');   // migawka pulpitu w osobnym watku (zasada 7)
if (process.env.SCIEZKA_WYSTAWIENIA_WYLACZ !== '1') watek.uruchom(require.resolve('./services/sciezka-wystawienia'), 'sciezka');   // Ceny → „Ścieżka” (GT + feed sklepu + pricing.db) w osobnym watku
pomiarPetli.start();   // opóźnienia głównego wątku > 100 ms → logs/petla-*.log
