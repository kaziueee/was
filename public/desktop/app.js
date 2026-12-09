'use strict';

function el(id) {
  return document.getElementById(id);
}

// --- komunikaty ---

let komunikatTimeout = null;

function pokazKomunikat(tekst, typ = 'info') {
  const k = el('komunikat');
  k.textContent = tekst;
  k.className = `komunikat ${typ}`;
  if (komunikatTimeout) clearTimeout(komunikatTimeout);
  if (typ !== 'blad') {
    komunikatTimeout = setTimeout(() => { k.className = 'komunikat hidden'; }, 4000);
  }
}

// --- operator: teraz z zalogowanego profilu (Faza A#4). Stare wolne pole ukryte;
// backend i tak wymusza operatora z tokenu, wiec ta wartosc jest tylko pomocnicza (UI). ---

const inputOperator = el('input-operator');
if (inputOperator) inputOperator.style.display = 'none';

function operator() {
  return (window.WMS && WMS.user() && WMS.user().imie) || null;
}

// --- fetch helper ---

async function api(url, opts) {
  const r = await fetch(url, opts);
  let dane = null;
  try {
    dane = await r.json();
  } catch {
    // brak body (np. 204 No Content)
  }
  if (!r.ok) {
    throw Object.assign(new Error(dane?.blad ?? `Błąd ${r.status}`), { status: r.status, dane });
  }
  return dane;
}

// Czas z bazy -> czas LOKALNY (zegar na ścianie magazynu).
//
// SQLite pisze `CURRENT_TIMESTAMP` w UTC ("2026-08-05 14:48:37"), a my drukowaliśmy ten napis
// dosłownie (`s.slice(0,16)`) - więc każda godzina w panelu była o 2 h za mała latem i o 1 h
// zimą. Doklejamy 'Z' (jawnie: to jest UTC) i formatujemy w strefie przeglądarki. String bez
// 'Z' NIE wystarczy: `new Date("2026-08-05 14:48")` przeglądarka czyta jako czas lokalny,
// czyli błąd zostałby ten sam, tylko mniej widoczny.
function dataZBazy(s) {
  if (!s) return null;
  const dt = new Date(String(s).replace(' ', 'T') + 'Z');
  return isNaN(dt.getTime()) ? null : dt;
}

function formatDatetime(s) {
  if (!s) return '–';
  const dt = dataZBazy(s);
  if (!dt) return String(s).slice(0, 16);   // nieznany format - pokaż jak jest
  const dwie = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${dwie(dt.getMonth() + 1)}-${dwie(dt.getDate())} `
    + `${dwie(dt.getHours())}:${dwie(dt.getMinutes())}`;
}

// Sama godzina z tego samego znacznika (kafle: "stan na 14:48"). Przez dataZBazy, a nie
// wlasnym new Date() - inaczej wrocilby blad z 2026-08-05 (godziny o 2 h za male).
function formatGodzine(s) {
  const dt = dataZBazy(s);
  return dt ? dt.toLocaleTimeString('pl', { hour: '2-digit', minute: '2-digit' }) : '–';
}

const BADGE_KLASY = {
  nowy: 'badge-warn',
  otwarta: 'badge-warn',
  pending: 'badge-warn',
  wstrzymany: 'badge-warn',      // job juz go nie ponawia - czeka na czlowieka
  duplikat: 'badge-neutral',     // zamkniety: to przesuniecie wykonal inny dokument
  wyjasniony: 'badge-ok',
  zamknieta: 'badge-neutral',
  ok: 'badge-ok',
};

function badge(status) {
  return `<span class="badge ${BADGE_KLASY[status] ?? 'badge-neutral'}">${status}</span>`;
}

// --- zakladki ---

const panele = {
  pulpit: { sekcja: 'panel-pulpit', zaladowano: false, odswiez: odswiezPulpit },
  produkty: { sekcja: 'panel-produkty', zaladowano: false, odswiez: odswiezProdukty },
  rozjazdy: { sekcja: 'panel-rozjazdy', zaladowano: false, odswiez: odswiezRozjazdy },
  lokalizacje: { sekcja: 'panel-lokalizacje', zaladowano: false, odswiez: odswiezLokalizacje },
  zajetosc: { sekcja: 'panel-zajetosc', zaladowano: false, odswiez: odswiezZajetosc },
  mm: { sekcja: 'panel-mm', zaladowano: false, odswiez: () => {} },
  uzupelnienia: { sekcja: 'panel-uzupelnienia', zaladowano: false, odswiez: odswiezUzupelnienia },
  zwroty: { sekcja: 'panel-zwroty', zaladowano: false, odswiez: odswiezZwroty },
  'zwroty-allegro': { sekcja: 'panel-zwroty-allegro', zaladowano: false, odswiez: () => odswiezZwrotyAllegro() },   // zwroty-allegro.js
  dostawy: { sekcja: 'panel-dostawy', zaladowano: false, odswiez: odswiezDostawy },
  'do-sprawdzenia': { sekcja: 'panel-do-sprawdzenia', zaladowano: false, odswiez: odswiezDoSprawdzenia },
  zestawienia: { sekcja: 'panel-zestawienia', zaladowano: false, odswiez: odswiezZestawienia },
  sciezki: { sekcja: 'panel-sciezki', zaladowano: false, odswiez: odswiezRaporty },
  log: { sekcja: 'panel-log', zaladowano: false, odswiez: odswiezLog },
  uzytkownicy: { sekcja: 'panel-uzytkownicy', zaladowano: false, odswiez: odswiezUzytkownicy },
  kartony: { sekcja: 'panel-kartony', zaladowano: false, odswiez: odswiezKartony },
  cennik: { sekcja: 'panel-cennik', zaladowano: false, odswiez: odswiezCennik },
  sprzedaz: { sekcja: 'panel-sprzedaz-dzien', zaladowano: false, odswiez: () => odswiezSprzedazDzien() },   // sprzedaz-dzien.js
  'sprzedaz-trendy': { sekcja: 'panel-sprzedaz-trendy', zaladowano: false, odswiez: () => odswiezSprzedazTrendy() },   // sprzedaz-trendy.js
  'sprzedaz-live': { sekcja: 'panel-sprzedaz-live', zaladowano: false, odswiez: () => odswiezSprzedazLive() },   // sprzedaz-live.js
  'sprzedaz-stan': { sekcja: 'panel-sprzedaz-stan', zaladowano: false, odswiez: () => odswiezSprzedazStan() },   // sprzedaz-stan.js
  'sprzedaz-zadanie': { sekcja: 'panel-sprzedaz', zaladowano: false, odswiez: odswiezSprzedaz },
  ceny: { sekcja: 'panel-ceny', zaladowano: false, odswiez: () => odswiezCeny() },
  obsluga: { sekcja: 'panel-obsluga', zaladowano: false, odswiez: () => odswiezObsluge() },   // obsluga.js
};

// Grupa "Ruchy" - jedna pozycja w nawigacji, cztery osobne panele pod spodem. Trzymamy je
// jako oddzielne sekcje (a nie jeden panel z przelaczana trescia), bo istnialy wczesniej i
// kazdy ma swoj stan; grupa dokłada tylko warstwe nawigacji.
// Kolejnosc = kolejnosc podzakladek w index.html, od najczestszej pracy do najrzadszej;
// pierwszy jest domyslny (wejscie na sam #ruchy).
// Grupa 'lokalizacje' ma panel o tej samej nazwie co ona sama - to celowe: #lokalizacje
// ma dalej prowadzic tam, gdzie prowadzilo (linki, zakladki przegladarki, kafle pulpitu),
// a "Wolne miejsca" dokladaja sie jako druga podzakladka pod ta sama glowna zakladka.
const GRUPY = {
  ruchy: { domyslny: 'uzupelnienia', panele: ['uzupelnienia', 'dostawy', 'do-sprawdzenia', 'rozjazdy', 'mm'] },
  lokalizacje: { domyslny: 'lokalizacje', panele: ['lokalizacje', 'zajetosc'] },
  // Zwroty: #zwroty jak dotad (rozkladanie korekt), paczki zwrotne Allegro jako druga podzakladka
  zwroty: { domyslny: 'zwroty', panele: ['zwroty', 'zwroty-allegro'] },
  // Sprzedaz: #sprzedaz = analiza dnia (domyslna), trendy i zadanie sprzedazowe jako podzakladki
  sprzedaz: { domyslny: 'sprzedaz', panele: ['sprzedaz', 'sprzedaz-live', 'sprzedaz-trendy', 'sprzedaz-stan', 'sprzedaz-zadanie'] },
};

// panel -> grupa, do zaznaczania wlasciwej zakladki glownej i pokazania paska podzakladek
const GRUPA_PANELU = Object.fromEntries(
  Object.entries(GRUPY).flatMap(([g, def]) => def.panele.map((p) => [p, g]))
);

function pokazPanel(nazwa, pod) {
  if (!panele[nazwa]) nazwa = 'pulpit';
  // wejscie na sama grupe (#ruchy) - pokaz jej domyslny panel
  if (GRUPY[nazwa]) nazwa = GRUPY[nazwa].domyslny;

  for (const [klucz, p] of Object.entries(panele)) {
    el(p.sekcja).classList.toggle('hidden', klucz !== nazwa);
  }

  // Zakladka glowna: dla panelu w grupie podswietlamy GRUPE, nie panel (panel nie ma
  // wlasnej pozycji w nawigacji).
  const glowna = GRUPA_PANELU[nazwa] ?? nazwa;
  document.querySelectorAll('.tab-link').forEach((btn) => {
    btn.classList.toggle('aktywny', btn.dataset.panel === glowna);
  });

  // Paski podzakladek - kazda grupa ma swoj <nav id="podzakladki-<grupa>">, widoczny tylko
  // wewnatrz tej grupy. Petla po GRUPY, a nie po nazwie na sztywno: druga grupa (Lokalizacje)
  // inaczej dolozylaby drugi prawie identyczny kawalek kodu.
  for (const grupa of Object.keys(GRUPY)) {
    const pasek = el(`podzakladki-${grupa}`);
    if (!pasek) continue;
    pasek.classList.toggle('hidden', GRUPA_PANELU[nazwa] !== grupa);
    pasek.querySelectorAll('.podzakladka').forEach((a) => {
      a.classList.toggle('aktywna', a.dataset.pod === nazwa);
    });
  }

  // Zestawienia to jedna strona - adres #zestawienia/<raport> nie przelacza tresci, tylko
  // wskazuje sekcje do przewiniecia. Zapamietujemy ja tu, bo przewijac mozna dopiero PO
  // zaladowaniu danych (puste tabele maja inne pozycje niz wypelnione).
  if (nazwa === 'zestawienia') zestKotwica = pod ?? null;

  const panel = panele[nazwa];
  if (!panel.zaladowano) {
    panel.zaladowano = true;
    panel.odswiez();                                  // async - przewija samo odswiezZestawienia
  } else if (nazwa === 'zestawienia') {
    przewinDoZestawienia();                           // dane juz sa, przewijamy od razu
  }
}

// Routing po hashu. Format: #panel albo #panel/podzakladka (np. #ruchy/mm, #zestawienia/leszno).
// Zakladki i podzakladki to <a href="#...">, wiec prawy/srodkowy/Cmd-klik otwiera je w nowej
// karcie - a dzieki podzakladce w adresie karta otwiera sie DOKLADNIE tam, gdzie klikales.
function zHasha() {
  const h = decodeURIComponent(location.hash.replace(/^#/, ''));
  const [glowna, pod] = h.split('/');
  // panel w grupie adresujemy przez grupe (#ruchy/mm), ale bezposredni #mm tez ma dzialac -
  // stare linki i zakladki przegladarki nie moga sie psuc
  if (GRUPY[glowna]) {
    const cel = GRUPY[glowna].panele.includes(pod) ? pod : GRUPY[glowna].domyslny;
    return { nazwa: cel, pod: null };
  }
  return { nazwa: panele[glowna] ? glowna : 'pulpit', pod: pod || null };
}

function przejdzZHasha() {
  const { nazwa, pod } = zHasha();
  pokazPanel(nazwa, pod);
}

window.addEventListener('hashchange', przejdzZHasha);

// === PULPIT (Faza 5) ===

// Buduje kafel. wariant -> klasa koloru (red/amber/blue/neutral/ok).
// onKlik opcjonalny: kafel klikalny (kursor + skok do panelu/filtra).
function pulpitKafel({ etykieta, wartosc, podpis, wariant, onKlik }) {
  const div = document.createElement('div');
  div.className = 'kafel' + (wariant ? ' kafel-' + wariant : '') + (onKlik ? ' kafel-klik' : '');
  div.innerHTML = `<div class="kafel-wartosc">${wartosc}</div>`
    + `<div class="kafel-etykieta">${etykieta}</div>`
    + (podpis ? `<div class="kafel-podpis">${podpis}</div>` : '');
  if (onKlik) div.addEventListener('click', onKlik);
  return div;
}

function pulpitWiek(dni) {
  if (dni == null) return '';
  return dni === 0 ? 'najstarszy: dziś' : `najstarszy: ${dni} dni`;
}

// przejscie do Produktow z ustawionym filtrem zgodnosci (BD/t_GT/NZ) i odswiezeniem
function pulpitSkokZgodnosc(kod) {
  document.querySelectorAll('.prod-zgodnosc').forEach((c) => { c.checked = c.value === kod; });
  prodOffset = 0;
  panele.produkty.zaladowano = true; // nie dubluj odswiezenia z pokazPanel
  location.hash = '#produkty';
  odswiezProdukty();
}

function pulpitSkokLog() {
  panele.log.zaladowano = true;
  location.hash = '#log';
  odswiezLog();
}

// przejscie do Logu z ustawionym filtrem calej sciezki (ta sama wartosc "sciezka:<klucz>",
// co grupa w dropdownie Logu - zob. SCIEZKI_AUDYT / dodajFiltrSciezek)
function pulpitSkokLogSciezka(klucz) {
  const sel = el('log-akcja');
  if (sel) sel.value = `sciezka:${klucz}`;
  panele.log.zaladowano = true;
  location.hash = '#log';
  odswiezLog();
}

function renderujPulpitKolejke(d) {
  const cont = el('pulpit-kolejka');
  cont.innerHTML = '';
  const z = d.zaleglosci;
  const kafle = [];

  kafle.push(pulpitKafel({
    etykieta: 'Rozjazdy do wyjaśnienia', wartosc: z.rozjazdy_nowe,
    podpis: z.rozjazdy_nowe ? pulpitWiek(z.rozjazdy_wiek_dni) : 'brak',
    wariant: z.rozjazdy_nowe ? 'amber' : 'ok', onKlik: () => { location.hash = '#rozjazdy'; },
  }));

  // statusy zgodnosci ze snapshotu (moga byc null, gdy job jeszcze nie policzyl / brak GT)
  const s = d.statusy;
  if (s && s.licznik) {
    const L = s.licznik;
    kafle.push(pulpitKafel({ etykieta: 'Do zlokalizowania (t_GT)', wartosc: L.t_GT,
      wariant: L.t_GT ? 'blue' : 'ok', onKlik: () => pulpitSkokZgodnosc('t_GT') }));
    kafle.push(pulpitKafel({ etykieta: 'Niezgodne (NZ)', wartosc: L.NZ,
      wariant: L.NZ ? 'red' : 'ok', onKlik: () => pulpitSkokZgodnosc('NZ') }));
    kafle.push(pulpitKafel({ etykieta: 'Brak danych (BD)', wartosc: L.BD,
      wariant: 'neutral', onKlik: () => pulpitSkokZgodnosc('BD') }));
  } else {
    kafle.push(pulpitKafel({ etykieta: 'Statusy zgodności', wartosc: '…',
      podpis: 'jeszcze nie policzone', wariant: 'neutral' }));
  }

  // Kafle "do zrobienia" ze snapshotu (jak statusy - licza sie z GT raz na godzine).
  // Kazdy klika sie na ZYWA liste, wiec licznik jest wskazowka "czy jest co robic",
  // a nie zrodlem prawdy - ta jest na liscie.
  //
  // null = snapshot nie policzyl (brak GT / job jeszcze nie chodzil) -> "—", NIE zero.
  // Zero znaczy "sprawdzone, nic nie ma" i to zupelnie inna informacja niz "nie wiem".
  const k = d.kafle;
  const kafelZadania = (etykieta, wartosc, hash, wariantGdyJest) => pulpitKafel({
    etykieta,
    wartosc: wartosc == null ? '—' : wartosc,
    podpis: wartosc == null ? 'brak danych' : (wartosc ? 'SKU' : 'nic do zrobienia'),
    wariant: wartosc == null ? 'neutral' : (wartosc ? wariantGdyJest : 'ok'),
    onKlik: () => { location.hash = hash; },
  });
  if (k) {
    kafle.push(kafelZadania('Nadsprzedaż', k.nadsprzedaz, '#zestawienia/nadsprzedaz', 'red'));
    kafle.push(kafelZadania('Dostawy do rozłożenia', k.dostawy, '#ruchy/dostawy', 'amber'));
    kafle.push(kafelZadania('Przywózka do rozłożenia', k.przywozka, '#zestawienia/przywozka', 'amber'));
    kafle.push(kafelZadania('Zwroty do rozłożenia', k.zwroty, '#zwroty', 'amber'));
    // Tylko "nieznany przychod", nie cale "do sprawdzenia" (patrz pulpit-snapshot.js): backlog
    // migracyjny to osobny kafel "Do zlokalizowania (t_GT)" wyzej. Ekran otwiera sie domyslnie
    // na tej samej zakladce, wiec liczba z kafla zgadza sie z tym, co user zobaczy po kliknieciu.
    kafle.push(kafelZadania('Przychód poza obiegiem (PW i bez dok.)', k.do_sprawdzenia, '#ruchy/do-sprawdzenia', 'amber'));
    kafle.push(kafelZadania('Do przywiezienia z Leszna', k.leszno, '#zestawienia/leszno', 'blue'));
  }

  kafle.push(pulpitKafel({ etykieta: 'Uzupełnienia K4', wartosc: '→',
    wariant: 'neutral', onKlik: () => { location.hash = '#uzupelnienia'; } }));

  // Stan kolejki technicznej na KONIEC: to diagnostyka ("czy cos sie zacielo"), a nie praca
  // do zrobienia. W normalny dzien oba sa zerem, wiec na poczatku zajmowaly najlepsze miejsce
  // i spychaly w dol kafle, ktore realnie mowia, co robic.
  kafle.push(pulpitKafel({
    etykieta: 'Ruchy z błędem', wartosc: z.ruchy_error,
    podpis: z.ruchy_error ? pulpitWiek(z.ruchy_error_wiek_dni) : 'brak',
    wariant: z.ruchy_error ? 'red' : 'ok', onKlik: pulpitSkokLog,
  }));
  kafle.push(pulpitKafel({
    etykieta: 'Ruchy oczekujące', wartosc: z.ruchy_pending,
    podpis: z.ruchy_pending ? pulpitWiek(z.ruchy_pending_wiek_dni) : 'brak',
    wariant: z.ruchy_pending ? 'amber' : 'ok', onKlik: pulpitSkokLog,
  }));

  kafle.forEach((x) => cont.appendChild(x));
}

// Kafel zajetosci pokazuje liczby ZWERYFIKOWANE w GT (ze snapshotu, `zrodlo:'gt'`) - te
// same, co ekran "Wolne miejsca". Bez weryfikacji kafel potrafil pokazac "25% zajete" tam,
// gdzie ekran mowil 0 wolnych, bo wszystkie puste w WMS sloty mialy towar opisany wylacznie
// w polach GT. Gdy snapshotu jeszcze nie ma (pierwsze minuty po starcie, padniety Subiekt),
// backend schodzi na rachunek z samej wms.db - i wtedy MOWIMY to wprost, zamiast podawac
// niesprawdzona liczbe jako pewna.
function renderujPulpitStan(zajetosc) {
  const cont = el('pulpit-stan');
  cont.innerHTML = '';
  // Zweryfikowane w GT liczby przychodza w `grupy` - wolne miejsce w rozbiciu na rodzaje
  // (K4 Góra / K4 półka / K4). To JEDNO miejsce, w ktorym stoi ta liczba: ekran "Wolne miejsca"
  // liczy ja tym samym modelem, wiec kafel i ekran nie moga sie rozjechac.
  if (zajetosc?.grupy) {
    for (const g of zajetosc.grupy) cont.appendChild(kafelWolnegoMiejsca(g));
    return;
  }
  renderujPulpitStanPerMagazyn(zajetosc?.magazyny ?? []);
}

// Kafel jednego rodzaju miejsca. Wartosc = wolne (wolne + nigdy nietkniete, bo oba znacza
// "da sie tu cos polozyc"), a zastrzezenie o nietknietych stoi w podpisie - ta sama liczba,
// co zakladka "Nigdy nietkniete" na ekranie.
function kafelWolnegoMiejsca(g, onKlik) {
  const czesci = [`z ${g.slotow} · zajęte ${g.procent}%`];
  if (g.nietknietych) czesci.push(`w tym ${g.nietknietych} nigdy nietkniętych`);
  if (g.obliczono) czesci.push(`stan na ${formatGodzine(g.obliczono)}`);
  const kafel = pulpitKafel({
    etykieta: `Wolne — ${g.nazwa}`,
    wartosc: g.wolnych,
    podpis: czesci.join(' · '),
    wariant: g.procent >= 95 ? 'red' : (g.procent >= 85 ? 'amber' : 'ok'),
    onKlik: onKlik ?? (() => { zajGrupaZadana = g.kod; location.hash = '#lokalizacje/zajetosc'; }),
  });
  kafel.title = g.opis || '';
  kafel.insertAdjacentHTML('beforeend',
    `<div class="kafel-pasek"><span style="width:${g.procent}%"></span></div>`);
  return kafel;
}

// Widok awaryjny: bez snapshotu nie znamy rodzajow miejsc (patrz routes/pulpit.js), wiec
// pokazujemy to, co da sie policzyc z samej wms.db - i mowimy, ze nie jest zweryfikowane.
function renderujPulpitStanPerMagazyn(zajetosc) {
  const cont = el('pulpit-stan');
  const NAZWY = { K4: 'K4 Hala', K4G: 'K4 Góra' };
  for (const m of zajetosc || []) {
    // Ten widok dostaje dane albo z samej wms.db (zrodlo 'wms'), albo ze snapshotu sprzed
    // rozbicia na rodzaje miejsc (zrodlo 'gt', bez `grupy`). Podpis idzie ZA zrodlem, a nie
    // na sztywno - inaczej kafel opisywalby zweryfikowane w GT liczby jako niesprawdzone,
    // czyli klamalby w te sama strone, co przed poprawka ze snapshotem.
    const zGt = m.zrodlo !== 'wms';
    const pasek = `<div class="kafel-pasek"><span style="width:${m.procent}%"></span></div>`;
    const czesci = [`${zGt ? 'wolne' : 'wolne wg WMS'} ${m.wolnych} z ${m.magazynowych}`];
    if (m.zajeta) czesci.push(`zajęte ${m.zajeta}`);
    if (m.pusta_polka) czesci.push(`wolne do sprawdzenia ${m.pusta_polka}`);
    if (m.poza_analiza) czesci.push(`poza analizą ${m.poza_analiza}`);
    czesci.push(zGt
      ? (m.obliczono ? `stan na ${formatGodzine(m.obliczono)}` : 'sprawdzone w GT')
      : 'bez weryfikacji w GT');

    const kafel = pulpitKafel({
      etykieta: `${NAZWY[m.magazyn] || m.magazyn} — zajętość`,
      wartosc: `${m.procent}%`,
      podpis: czesci.join(' · '),
      wariant: m.procent >= 90 ? 'red' : (m.procent >= 75 ? 'amber' : 'ok'),
      onKlik: () => { location.hash = '#lokalizacje/zajetosc'; },
    });
    kafel.insertAdjacentHTML('beforeend', pasek);
    cont.appendChild(kafel);
  }
}

function renderujPulpitTrendy(t) {
  const cont = el('pulpit-trendy');
  cont.innerHTML = '';
  if (!t) return;
  cont.appendChild(pulpitKafel({ etykieta: 'Przesunięcia MM', wartosc: t.d7.mm,
    podpis: `dziś ${t.d1.mm} · 30d ${t.d30.mm}`, wariant: 'neutral' }));
  cont.appendChild(pulpitKafel({ etykieta: 'Lokalizowania', wartosc: t.d7.lok,
    podpis: `dziś ${t.d1.lok} · 30d ${t.d30.lok}`, wariant: 'neutral' }));
  cont.appendChild(pulpitKafel({ etykieta: 'Nowe SKU na K4 (7d)', wartosc: t.d7.nowe_sku_k4,
    podpis: `30d ${t.d30.nowe_sku_k4}`, wariant: 'blue' }));
  cont.appendChild(pulpitKafel({ etykieta: 'Napływ do BRK (7d)', wartosc: `${t.d7.brk.szt} szt.`,
    podpis: `30d ${t.d30.brk.szt} szt.`, wariant: t.d7.brk.szt > 0 ? 'amber' : 'ok' }));
}

// Rozbicie aktywnosci po sciezkach obchodu. Backend daje liczniki per akcja (aktywnosc_akcje);
// tu sumujemy akcje kazdej sciezki wg SCIEZKI_AUDYT (jedno zrodlo z Logiem zmian). Kafel klika
// sie w Log z filtrem tej sciezki. Kolejnosc kafli = kolejnosc w SCIEZKI_AUDYT.
function renderujPulpitSciezki(aktywnoscAkcje) {
  const cont = el('pulpit-sciezki');
  if (!cont) return;
  cont.innerHTML = '';
  const mapa = new Map((aktywnoscAkcje || []).map((a) => [a.akcja, a]));
  for (const [klucz, grupa] of Object.entries(SCIEZKI_AUDYT)) {
    let d1 = 0, d7 = 0, d30 = 0;
    for (const a of grupa.akcje) {
      const r = mapa.get(a.kod);
      if (r) { d1 += r.d1; d7 += r.d7; d30 += r.d30; }
    }
    cont.appendChild(pulpitKafel({
      etykieta: grupa.label,
      wartosc: d7,
      podpis: `dziś ${d1} · 30d ${d30}`,
      wariant: d7 > 0 ? 'blue' : 'neutral',
      onKlik: () => pulpitSkokLogSciezka(klucz),
    }));
  }
}

function renderujPulpitLudzie(ludzie) {
  const tbody = el('pulpit-ludzie-tbody');
  tbody.innerHTML = '';
  el('pulpit-ludzie-brak').classList.toggle('hidden', (ludzie || []).length > 0);
  for (const u of ludzie || []) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><strong>${u.uzytkownik}</strong></td><td>${u.dzis}</td><td>${u.d7}</td>`
      + `<td>${u.mm7}</td><td>${u.lok7}</td><td>${formatDatetime(u.ostatnia)}</td>`;
    tbody.appendChild(tr);
  }
}

// kafel "Twoja aktywnosc" dla zalogowanego uzytkownika (z listy ludzie)
function renderujPulpitMoje(ludzie) {
  const cont = el('pulpit-moje');
  cont.innerHTML = '';
  const imie = (window.WMS && WMS.user() && WMS.user().imie) || null;
  if (!imie) return;
  const moj = (ludzie || []).find((u) => u.uzytkownik === imie);
  cont.appendChild(pulpitKafel({
    etykieta: `Twoja aktywność — ${imie}`,
    wartosc: moj ? moj.dzis : 0,
    podpis: moj ? `operacji dziś · ${moj.d7} w 7 dni` : 'brak operacji dziś',
    wariant: 'blue',
  }));
}

async function odswiezPulpit() {
  const admin = !(window.WMS) || WMS.jestAdmin();
  document.querySelectorAll('.pulpit-admin').forEach((e) => e.classList.toggle('hidden', !admin));

  let d;
  try {
    d = await api('/api/pulpit');
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
    return;
  }

  const czas = el('pulpit-czas');
  const podpisy = [];
  if (d.teraz) podpisy.push('odświeżono ' + new Date(d.teraz).toLocaleTimeString('pl'));
  if (d.statusy && d.statusy.obliczono) {
    podpisy.push('statusy: stan na ' + formatGodzine(d.statusy.obliczono));
  }
  czas.textContent = podpisy.join(' · ');

  renderujPulpitMoje(d.ludzie);
  renderujPulpitKolejke(d);
  renderujPulpitStan(d.zajetosc);
  renderujPulpitTrendy(d.trendy);
  renderujPulpitSciezki(d.aktywnosc_akcje);
  renderujPulpitLudzie(d.ludzie);
}

el('btn-pulpit-odswiez').addEventListener('click', odswiezPulpit);
// przeliczaj role/pulpit po zalogowaniu (badge admina moze przyjsc po pierwszym renderze)
window.addEventListener('wms-zalogowano', () => { if (panele.pulpit.zaladowano) odswiezPulpit(); });

// === PRODUKTY ===

const ZGODNOSC_BADGE = {
  OK: 'badge-ok',
  OF: 'badge-ok',
  t_GT: 'badge-info',
  NZ: 'badge-err',
  BD: 'badge-neutral',
  ZEST: 'badge-neutral',   // zestaw - "nie dotyczy", nie zadanie
};

const PROD_LIMIT = 50;
let prodOffset = 0;

function zaznaczoneWartosci(selector) {
  return Array.from(document.querySelectorAll(selector))
    .filter((el) => el.checked)
    .map((el) => el.value);
}

async function odswiezProdukty() {
  const q = el('prod-q').value.trim();
  const params = new URLSearchParams({
    limit: PROD_LIMIT,
    offset: prodOffset,
    sort: el('prod-sort').value,
    dir: el('prod-dir').value,
  });
  if (q) params.set('q', q);

  const magazyny = zaznaczoneWartosci('.prod-magazyn');
  if (magazyny.length > 0) params.set('magazyn', magazyny.join(','));

  const zgodnosc = zaznaczoneWartosci('.prod-zgodnosc');
  if (zgodnosc.length > 0) params.set('zgodnosc', zgodnosc.join(','));

  const strefy = zaznaczoneWartosci('.prod-strefa');
  if (strefy.length > 0) params.set('strefa', strefy.join(','));

  if (el('prod-rezerwacja').checked) params.set('z_rezerwacja', '1');
  if (el('prod-dostepne').checked) params.set('dostepne', '1');
  if (el('prod-zablokowane').checked) params.set('pokaz_zablokowane', '1');

  try {
    renderujProdukty(await api(`/api/produkty?${params}`));
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

function ilg(stanyGt, magazyn) {
  return stanyGt?.[magazyn]?.ilosc ?? 0;
}

// Pola lokalizacyjne GT to wpisy sklejone "; " (np. "A(1); B(2)"). Renderujemy
// kazdy wpis w osobnej linii (nie zawijamy w srodku wpisu) - oszczedza szerokosc.
function komorkaLok(tekst) {
  if (!tekst) return '–';
  return tekst.split('; ').map((w) => `<span class="lok-wpis">${w}</span>`).join('');
}

// Komorka stanu magazynu: stan, a gdy jest rezerwacja (st_StanRez) - druga
// linijka "rez N". Druga linijka pojawia sie tylko gdy rezerwacja != 0,
// zeby nie zasmiecac kolumn (rezerwacje w praktyce ma garstka towarow).
function komorkaStan(stanyGt, magazyn) {
  const stan = stanyGt?.[magazyn]?.ilosc ?? 0;
  const rez = stanyGt?.[magazyn]?.rezerwacja ?? 0;
  if (!rez) return String(stan);
  return `${stan}<br><span class="rez">rez ${rez}</span>`;
}

// Komorka "Strefa": co z K4 lezy POZA polka pickowa. Skroty jak na Zebrze/w decyzji usera:
// P=przywozka, D=dostawa, Z=zwrot, NP=nieznany przychod (WMS zna miejsce, stan urosl poza
// naszym obiegiem). Zerowe skladowe pomijamy; pusta strefa = "–". NP dostaje klase, bo to
// jedyna skladowa, ktorej nie widac NIGDZIE indziej (zgodnosc K4 swieci jej OK).
function komorkaStrefa(strefa) {
  if (!strefa) return '–';
  const czesci = [];
  if (strefa.P) czesci.push(`P:${strefa.P}`);
  if (strefa.D) czesci.push(`D:${strefa.D}`);
  if (strefa.Z) czesci.push(`Z:${strefa.Z}`);
  // PW = przyjecie wewnetrzne (przychod Z dokumentem PW). Wyroznione jak dawne NP, bo tez
  // niewidoczne nigdzie indziej - zgodnosc K4 swieci mu OK.
  if (strefa.PW) czesci.push(`<span class="strefa-np">PW:${strefa.PW}</span>`);
  // NP zostaje tylko dla reszty BEZ dokumentu (zwykle 0 - w Subiekcie nie ma zmiany bez dok).
  if (strefa.NP) czesci.push(`<span class="strefa-np" title="reszta bez dokumentu - sprawdz">NP:${strefa.NP}</span>`);
  return czesci.length ? czesci.join(' ') : '–';
}

function renderujProdukty({ produkty, total, limit, offset, tryb }) {
  const tbody = el('prod-tbody');
  tbody.innerHTML = '';
  el('prod-brak').classList.toggle('hidden', produkty.length > 0);

  for (const p of produkty) {
    const wmsK4 = p.wms_k4 ? `${p.wms_k4.kod} (${p.wms_k4.ilosc})` : '–';
    const wmsK4g = p.wms_k4g.length > 0
      ? p.wms_k4g.map((l) => `<span class="lok-wpis">${l.kod}: ${l.ilosc}</span>`).join('')
      : '–';
    const z = p.zgodnosc;
    // Badge zawsze = ogolna (najgorszy przypadek K4/K4G) - spojnie z modalem i filtrem.
    const stanZg = z.ogolna;
    const klasa = ZGODNOSC_BADGE[stanZg] ?? 'badge-neutral';
    const tytul = `K4: ${z.k4} | K4G: ${z.k4g}`;

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${p.symbol}</strong></td>
      <td>${p.nazwa}</td>
      <td>${p.ean ?? '–'}</td>
      <td>${komorkaStan(p.stany_gt, 'K4')}</td>
      <td>${komorkaStan(p.stany_gt, 'K4G')}</td>
      <td>${komorkaStan(p.stany_gt, 'MAG')}</td>
      <td>${komorkaStan(p.stany_gt, 'LS')}</td>
      <td>${komorkaStan(p.stany_gt, 'BRK')}</td>
      <td>${komorkaStan(p.stany_gt, 'K4R')}</td>
      <td>${p.razem}</td>
      <td>${p.w_zestawach > 0 ? p.w_zestawach : '–'}</td>
      <td class="kol-lok">${wmsK4}</td>
      <td class="kol-strefa">${komorkaStrefa(p.strefa_k4)}</td>
      <td class="kol-lok">${wmsK4g}</td>
      <td>${p.k4g_razem}</td>
      <td><span class="badge ${klasa}" title="${tytul}">${stanZg}</span></td>
      <td class="kol-lok">${komorkaLok(p.lokalizacja_k4_gt)}</td>
      <td class="kol-lok">${komorkaLok(p.lokalizacja_k4g_gt)}</td>
      <td class="td-akcja"><button class="btn btn-small btn-prod-edytuj" type="button">Edytuj</button></td>
    `;
    tr.querySelector('.btn-prod-edytuj').addEventListener('click', () => otworzModalProdukt(p));
    tbody.appendChild(tr);
  }

  const od = total === 0 ? 0 : offset + 1;
  const doIdx = Math.min(offset + limit, total);
  const sufiks = tryb === 'zbior_wms' ? ' (zbiór WMS)' : '';
  el('prod-zakres').textContent = `${od}–${doIdx} z ${total}${sufiks}`;
  el('btn-prod-prev').disabled = offset <= 0;
  el('btn-prod-next').disabled = offset + limit >= total;
}

el('btn-prod-szukaj').addEventListener('click', () => {
  prodOffset = 0;
  odswiezProdukty();
});
el('prod-q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    prodOffset = 0;
    odswiezProdukty();
  }
});
el('btn-prod-odswiez').addEventListener('click', odswiezProdukty);
el('btn-prod-prev').addEventListener('click', () => {
  prodOffset = Math.max(prodOffset - PROD_LIMIT, 0);
  odswiezProdukty();
});
el('btn-prod-next').addEventListener('click', () => {
  prodOffset += PROD_LIMIT;
  odswiezProdukty();
});

el('prod-zablokowane').addEventListener('change', () => {
  prodOffset = 0;
  odswiezProdukty();
});
el('prod-rezerwacja').addEventListener('change', () => {
  prodOffset = 0;
  odswiezProdukty();
});
el('prod-dostepne').addEventListener('change', () => {
  prodOffset = 0;
  odswiezProdukty();
});
document.querySelectorAll('.prod-magazyn, .prod-zgodnosc, .prod-strefa').forEach((cb) => {
  cb.addEventListener('change', () => {
    prodOffset = 0;
    odswiezProdukty();
  });
});
el('prod-sort').addEventListener('change', () => {
  prodOffset = 0;
  odswiezProdukty();
});
el('prod-dir').addEventListener('change', () => {
  prodOffset = 0;
  odswiezProdukty();
});

// === ROZJAZDY ===

async function odswiezRozjazdy() {
  const status = el('rozjazdy-status').value;
  const magazyn = el('rozjazdy-magazyn').value;
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (magazyn) params.set('magazyn', magazyn);

  try {
    renderujRozjazdy(await api(`/api/rozjazdy?${params}`));
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

function renderujRozjazdy(lista) {
  const tbody = el('rozjazdy-tbody');
  tbody.innerHTML = '';
  el('rozjazdy-brak').classList.toggle('hidden', lista.length > 0);

  for (const r of lista) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${r.artykul_symbol}</strong></td>
      <td>${r.magazyn}</td>
      <td>${r.ilosc_gt}</td>
      <td>${r.ilosc_wms}</td>
      <td>${r.roznica > 0 ? '+' : ''}${r.roznica}</td>
      <td>${badge(r.status)}</td>
      <td>${formatDatetime(r.wykryty)}</td>
      <td class="opis">${r.opis ?? ''}</td>
      <td></td>
    `;
    if (r.status === 'nowy' && r.magazyn === 'K4G') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-small';
      btn.textContent = 'Rozwiąż';
      btn.addEventListener('click', () => otworzRozwiazanie(r, tr));
      tr.lastElementChild.appendChild(btn);
    }
    tbody.appendChild(tr);
  }
}

// Formularz korekt K4G: dla kazdej lokalizacji K4G z zapasem artykulu pokazuje
// "ilosc po korekcie" (domyslnie = obecna ilosc, czyli brak zmiany). Suma odjec
// (obecna - po) musi rownac sie wymaganej redukcji (ilosc_wms - ilosc_gt), zgodnie
// z walidacja w POST /api/rozjazdy/:id/resolve.
async function otworzRozwiazanie(rozjazd, tr) {
  const istniejacy = tr.nextElementSibling;
  if (istniejacy?.classList.contains('wiersz-rozwiazanie')) {
    istniejacy.remove();
    return;
  }
  document.querySelectorAll('.wiersz-rozwiazanie').forEach((w) => w.remove());

  let dane;
  try {
    // po tw_Id, nie po symbolu - symbol w wierszu rozjazdu to kopia kartoteki GT (services/kartoteka.js)
    dane = await api(`/api/lokalizacje/artykul-id/${encodeURIComponent(rozjazd.artykul_gt_id)}`);
  } catch (err) {
    pokazKomunikat(`Rozjazd może być już nieaktualny (${err.message}) - użyj "Wykryj teraz".`, 'info');
    return;
  }

  const lokK4G = dane.lokalizacje.filter((l) => l.magazyn === 'K4G');
  const wymaganaRedukcja = rozjazd.ilosc_wms - rozjazd.ilosc_gt;

  if (lokK4G.length === 0 || wymaganaRedukcja <= 0) {
    pokazKomunikat('Brak aktualnego zapasu K4G dla tego artykułu - rozjazd może być już nieaktualny. Użyj "Wykryj teraz".', 'info');
    return;
  }

  const wiersz = document.createElement('tr');
  wiersz.className = 'wiersz-rozwiazanie';
  const td = document.createElement('td');
  td.colSpan = 9;

  const naglowek = document.createElement('p');
  naglowek.className = 'hint';
  naglowek.textContent = `Do odjęcia razem: ${wymaganaRedukcja} szt. Wpisz ilość PO korekcie dla każdej lokalizacji.`;
  td.appendChild(naglowek);

  const lista = document.createElement('div');
  lista.className = 'korekty-lista';
  for (const l of lokK4G) {
    const wierszKorekty = document.createElement('div');
    wierszKorekty.className = 'korekta';
    wierszKorekty.innerHTML = `
      <span class="kod">${l.kod}</span>
      <span class="obecna">obecnie: ${l.ilosc}</span>
      <label>po korekcie:
        <input type="number" min="0" max="${l.ilosc}" step="any" value="${l.ilosc}" data-lokalizacja-id="${l.lokalizacja_id}" data-obecna="${l.ilosc}">
      </label>
    `;
    lista.appendChild(wierszKorekty);
  }
  td.appendChild(lista);

  const podsumowanie = document.createElement('p');
  podsumowanie.className = 'hint korekty-suma';
  td.appendChild(podsumowanie);

  const btnZapisz = document.createElement('button');
  btnZapisz.type = 'button';
  btnZapisz.className = 'btn btn-primary';
  btnZapisz.textContent = 'Zapisz korekty';

  function przelicz() {
    let suma = 0;
    let poprawne = true;
    for (const input of lista.querySelectorAll('input')) {
      const obecna = Number(input.dataset.obecna);
      const po = Number(input.value);
      if (!Number.isFinite(po) || po < 0 || po > obecna) poprawne = false;
      else suma += obecna - po;
    }
    podsumowanie.textContent = `Suma korekt: ${suma} / ${wymaganaRedukcja} wymagane`;
    btnZapisz.disabled = !poprawne || suma !== wymaganaRedukcja;
    return poprawne;
  }
  lista.addEventListener('input', przelicz);
  przelicz();

  btnZapisz.addEventListener('click', async () => {
    if (!przelicz()) return;
    const korekty = [...lista.querySelectorAll('input')].map((input) => ({
      lokalizacja_id: Number(input.dataset.lokalizacjaId),
      ilosc_po: Number(input.value),
    }));
    btnZapisz.disabled = true;
    try {
      const wynik = await api(`/api/rozjazdy/${rozjazd.id}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ korekty, operator: operator() }),
      });
      pokazKomunikat(
        wynik.wynik === 'juz_rozwiazany' ? 'Rozjazd ustąpił w międzyczasie.' : 'Rozjazd rozwiązany.',
        'ok'
      );
      odswiezRozjazdy();
    } catch (err) {
      pokazKomunikat(err.message, 'blad');
      btnZapisz.disabled = false;
    }
  });

  const btnAnuluj = document.createElement('button');
  btnAnuluj.type = 'button';
  btnAnuluj.className = 'btn';
  btnAnuluj.textContent = 'Anuluj';
  btnAnuluj.addEventListener('click', () => wiersz.remove());

  const akcje = document.createElement('div');
  akcje.className = 'korekty-akcje';
  akcje.appendChild(btnZapisz);
  akcje.appendChild(btnAnuluj);
  td.appendChild(akcje);

  wiersz.appendChild(td);
  tr.after(wiersz);
}

el('btn-rozjazdy-odswiez').addEventListener('click', odswiezRozjazdy);
el('rozjazdy-status').addEventListener('change', odswiezRozjazdy);
el('rozjazdy-magazyn').addEventListener('change', odswiezRozjazdy);

el('btn-rozjazdy-detekcja').addEventListener('click', async () => {
  try {
    const w = await api('/api/rozjazdy/detekcja', { method: 'POST' });
    pokazKomunikat(
      `Detekcja: sprawdzono ${w.sprawdzone}, korekty K4: ${w.korekty_k4}, `
      + `nowe K4G: ${w.rozjazdy_k4g_nowe}, zaktualizowane K4G: ${w.rozjazdy_k4g_zaktualizowane}, `
      + `wyjaśnione K4G: ${w.rozjazdy_k4g_wyjasnione}`,
      'ok'
    );
    odswiezRozjazdy();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
});

// === LOG biznesowy (audyt: kto/co/gdzie/kiedy) ===

const AKCJA_ETYKIETA = {
  MM: 'MM', LOK: 'Zmiana lok.', przypisanie: 'Przypisanie', przyjecie: 'Przyjęcie', rozlozenie: 'Rozłożenie',
  'MM-zewn': 'MM zewn.', Uzupelnienie: 'Uzupełnienie', usuniecie_ruchu: 'Usunięcie ruchu',
  lokalizacja_nowa: 'Nowa lok.', lokalizacja_edycja: 'Edycja lok.', lokalizacja_usuniecie: 'Usunięcie lok.',
  zapas_k4: 'Zapas K4', plan_lok: 'Plan lok.', import_lokalizacji: 'Import lok.',
  // atrybuty_zapis (wazenie) i pozostale akcje sciezek maja etykiety w SCIEZKI_AUDYT ponizej -
  // renderowane jako "Sciezka · Krotka" przez etykietaAkcja().
  // Akcje AUTOMATOW (uzytkownik 'system:<job>'). Domyslnie ukryte w logu - widac je po
  // wybraniu "U+A" albo tej konkretnej akcji. Etykieta mowi wprost, ze to job, zeby nikt
  // nie szukal winnego czlowieka.
  korekta_auto: 'Korekta auto (job)',
  waga_gab_przeliczona: 'Waga gab. przeliczona (job)',
  waga_gab_karton_przeliczona: 'Waga gab. z kartonu przeliczona (job)',
  karton_dodany: 'Karton dodany', karton_zmieniony: 'Karton zmieniony', karton_usuniety: 'Karton usunięty',
  karton_kolejnosc: 'Kartony — kolejność',
};

// Sciezki obchodu (menu "Sciezki" na Zebrze + Zwroty) zebrane do Logu zmian. Kazda sciezka to
// KOMPLET akcji audytu (sprawdzenie/niezgodne/zamkniete/pominiete itd.). Definicja w JEDNYM
// miejscu buduje oba widoki: pozycje filtra "Sciezka: X" (jeden wybor = caly komplet naraz,
// rozwijany w odswiezLog i wysylany po przecinku do backendu) oraz etykiete kolumny "Akcja"
// ("Ostatnie sztuki · Sprawdzenie stanu"). Akcja spoza sciezek leci przez AKCJA_ETYKIETA jak
// dotad. Dopisanie akcji do sciezki = jeden wpis tutaj (filtr i etykieta ida za tym same).
const SCIEZKI_AUDYT = {
  ostatnie_sztuki: { label: 'Ostatnie sztuki', akcje: [
    { kod: 'sprawdzenie_stanu', krotka: 'Sprawdzenie stanu' },
    { kod: 'sprawdzenie_niezgodne', krotka: 'Niezgodność stanu' },
    { kod: 'sprawdzenie_zamkniete', krotka: 'Zamknięcie niezgodności' },
    { kod: 'sprawdzenie_pominiete', krotka: 'Pominięto' },
  ] },
  k4_rezerwacja: { label: 'K4 pełna rezerwacja', akcje: [
    { kod: 'sprawdzenie_rez', krotka: 'Sprawdzenie stanu' },
    { kod: 'sprawdzenie_rez_niezgodne', krotka: 'Niezgodność stanu' },
    { kod: 'sprawdzenie_rez_zamkniete', krotka: 'Zamknięcie niezgodności' },
    { kod: 'sprawdzenie_rez_pominiete', krotka: 'Pominięto' },
  ] },
  czysc_zera: { label: 'Czyść zera', akcje: [
    { kod: 'zero_zwolnione', krotka: 'Zwolnienie slotu' },
    { kod: 'zero_niezgodne', krotka: 'Niezgodność (coś leży)' },
    { kod: 'zero_zamkniete', krotka: 'Zamknięcie niezgodności' },
    { kod: 'zero_pominiete', krotka: 'Pominięto' },
  ] },
  wazenie: { label: 'Ważenie', akcje: [
    { kod: 'atrybuty_zapis', krotka: 'Zapis parametrów' },
    { kod: 'parametry_pominiete', krotka: 'Pominięto' },
  ] },
  zwroty: { label: 'Zwroty', akcje: [
    { kod: 'wozek_utworzony', krotka: 'Wózek utworzony' },
    { kod: 'wozek_dolozono', krotka: 'Dołożono na wózek' },
    { kod: 'wozek_zdjeto', krotka: 'Zdjęto z wózka' },
    { kod: 'wozek_zamkniety', krotka: 'Wózek zamknięty' },
    { kod: 'zwrot_nieznaleziony', krotka: 'Nie znaleziono na wózku' },
    { kod: 'zwrot_brak_zamkniety', krotka: 'Zamknięto (brak na wózku)' },
  ] },
};
// kod akcji -> {sciezka, krotka} - do etykiety wiersza. Zbudowane z mapy wyzej (jedno zrodlo).
const SCIEZKA_AKCJI = {};
for (const [klucz, grupa] of Object.entries(SCIEZKI_AUDYT))
  for (const a of grupa.akcje) SCIEZKA_AKCJI[a.kod] = { sciezka: grupa.label, krotka: a.krotka, klucz };

// Etykieta kolumny "Akcja": akcja ze sciezki -> "Sciezka · Krotka", inaczej AKCJA_ETYKIETA.
function etykietaAkcja(kod) {
  const s = SCIEZKA_AKCJI[kod];
  return s ? `${s.sciezka} · ${s.krotka}` : (AKCJA_ETYKIETA[kod] ?? kod);
}

// "przed"/"po" sa JSON-em (lub null) - kompaktowy zapis "k:v, k:v"
function jsonKomp(s) {
  if (!s) return null;
  try { return Object.entries(JSON.parse(s)).map(([k, v]) => `${k}:${v}`).join(', '); }
  catch { return s; }
}
function zmianaTekst(przed, po) {
  const p = jsonKomp(przed), q = jsonKomp(po);
  if (p && q) return `${p} → ${q}`;
  return q || p || '–';
}

// Zmiana dla wazenia (atrybuty_zapis). "po" zawiera tez pola WYLICZANE serwerowo (waga
// gabarytowa, karton_*) - w logu to szum. Pokazujemy tylko pola, ktore czlowiek wpisuje
// (wymiary, waga), i tylko te, ktore BYLY czescia tego zapisu (klucz obecny w "po") i sie
// zmienily. Np. z "wymiary:39x22x8, waga:null, ... → wymiary:39x22x8, waga:0,64, karton..."
// zostaje "waga: — → 0,64". Display-only, wiec porzadkuje tez stare wpisy.
const ATRYBUTY_ISTOTNE = [['wymiary', 'wymiary'], ['waga', 'waga']];
function zmianaAtrybuty(przed, po) {
  let p = {}, q = {};
  try { p = JSON.parse(przed) || {}; } catch { /* brak/uszkodzony przed */ }
  try { q = JSON.parse(po) || {}; } catch { /* brak/uszkodzony po */ }
  const norm = (v) => (v == null || v === '' ? null : v);
  const czesci = [];
  for (const [klucz, etykieta] of ATRYBUTY_ISTOTNE) {
    if (!(klucz in q)) continue;                 // pole nie bylo czescia tego zapisu
    const pv = norm(p[klucz]), qv = norm(q[klucz]);
    if (pv === qv) continue;                      // bez zmiany
    czesci.push(przed == null ? `${etykieta}: ${qv}` : `${etykieta}: ${pv ?? '—'} → ${qv ?? '—'}`);
  }
  return czesci.length ? czesci.join(', ') : '–';
}

// Kolumna "Zmiana": wazenie ma wlasny, odchudzony widok; reszta - generyczny diff k:v.
function zmianaOpis(r) {
  return r.akcja === 'atrybuty_zapis' ? zmianaAtrybuty(r.przed, r.po) : zmianaTekst(r.przed, r.po);
}

// Przycisk "Ponów" dla ruchu pending (przeniesione z dawnej zakladki Ruchy).
function przyciskPonowRuch(ruchId) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-small';
  btn.textContent = 'Ponów';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const wynik = await api(`/api/ruchy/${ruchId}/retry`, { method: 'POST' });
      pokazKomunikat(
        wynik.status === 'ok' ? `Ruch #${ruchId} zrealizowany.` : `Ruch #${ruchId}: ${wynik.blad_opis ?? 'wciąż oczekuje'}`,
        wynik.status === 'ok' ? 'ok' : 'info'
      );
      odswiezLog();
    } catch (err) {
      pokazKomunikat(err.message, 'blad');
      btn.disabled = false;
    }
  });
  return btn;
}

// Przycisk "Usuń" dla ruchu pending (cofa zmiane stanu WMS; tylko bez dokumentu GT).
function przyciskUsunRuch(ruchId) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-small btn-danger';
  btn.style.marginLeft = '4px';
  btn.textContent = 'Usuń';
  btn.title = 'Usuń ruch z kolejki i cofnij zmianę stanu WMS (tylko gdy GT nie wystawił dokumentu)';
  btn.addEventListener('click', async () => {
    if (!confirm(`Usunąć ruch #${ruchId}? Stan WMS zostanie cofnięty do stanu sprzed ruchu.`)) return;
    btn.disabled = true;
    try {
      await api(`/api/ruchy/${ruchId}`, { method: 'DELETE' });
      pokazKomunikat(`Ruch #${ruchId} usunięty, stan WMS cofnięty.`, 'ok');
      odswiezLog();
    } catch (err) {
      pokazKomunikat(err.message, 'blad');
      btn.disabled = false;
    }
  });
  return btn;
}

function wierszLog(r, { zKolumnamiSku }) {
  const tr = document.createElement('tr');
  const sku = zKolumnamiSku ? `<td>${r.artykul_symbol ? `<strong>${r.artykul_symbol}</strong>` : '–'}</td>` : '';
  const dok = zKolumnamiSku ? `<td>${r.dok_gt_numer ?? '–'}</td>` : '';
  // Status: dla wpisow RUCHOWYCH (ruch_id ustawione) bierzemy ZYWY status z tabeli ruchy;
  // gdy ruch znikl z kolejki (usuniety) join daje null -> "anulowany" zamiast mylacego,
  // zamrozonego "pending" z chwili utworzenia. Dla akcji nie-ruchowych - zapisany wynik.
  const wynik = r.ruch_id != null ? (r.ruch_status ?? 'anulowany') : r.wynik;
  tr.innerHTML = `
    <td>${formatDatetime(r.czas)}</td>
    <td>${etykietaAkcja(r.akcja)}</td>
    ${sku}
    <td>${r.magazyn ?? '–'}</td>
    <td>${r.lokalizacja ?? '–'}</td>
    <td>${r.ilosc ?? ''}</td>
    <td class="opis">${zmianaOpis(r)}</td>
    <td>${wynik ? badge(wynik) : '–'}</td>
    ${dok}
    <td>${r.uzytkownik ?? '–'}</td>`;
  // kolumna Akcje tylko w glownym Logu (nie w modalu historii). "Ponow" ma sens dla ruchu, ktory
  // wciaz moze przejsc (pending / wstrzymany po limicie odmow). Duplikat dostaje samo "Usun" -
  // ponowienie zrobiloby MM drugi raz, ale gdyby wykrycie bylo falszywe, trzeba miec czym cofnac.
  if (zKolumnamiSku) {
    const tdAkcje = document.createElement('td');
    if (r.ruch_id && (r.ruch_status === 'pending' || r.ruch_status === 'wstrzymany')) {
      tdAkcje.appendChild(przyciskPonowRuch(r.ruch_id));
      tdAkcje.appendChild(przyciskUsunRuch(r.ruch_id));
    } else if (r.ruch_id && r.ruch_status === 'duplikat') {
      tdAkcje.appendChild(przyciskUsunRuch(r.ruch_id));
    }
    tr.appendChild(tdAkcje);
  }
  return tr;
}

// Opcje dropdownu "uzytkownik" bierzemy WPROST z audytu (kto ma wpisy), nie z tabeli
// uzytkownikow - dzieki temu w filtrze sa tez operatorzy juz zdezaktywowani, ktorych slad w
// logu zostaje. Automaty (system:<job>) tu nie wchodza. Budujemy raz; przy bledzie zostaje
// samo "Wszyscy uzytkownicy". Nie awaitowane w odswiezLog - opcje sa na nastepna interakcje,
// a sam log ma sie odswiezyc od razu.
let logFiltrUzytkownikowGotowy = false;
async function zaladujFiltrUzytkownikow() {
  if (logFiltrUzytkownikowGotowy) return;
  try {
    const lista = await api('/api/audyt/uzytkownicy');
    const sel = el('log-uzytkownik');
    const wybrany = sel.value;
    for (const u of lista) {
      const o = document.createElement('option');
      o.value = u; o.textContent = u;
      sel.appendChild(o);
    }
    sel.value = wybrany;
    logFiltrUzytkownikowGotowy = true;
  } catch { /* brak listy - dropdown zostaje z samym "Wszyscy uzytkownicy" */ }
}

async function odswiezLog() {
  zaladujFiltrUzytkownikow();
  const params = new URLSearchParams();
  const q = el('log-q').value.trim();
  const akcja = el('log-akcja').value;
  const uzytkownik = el('log-uzytkownik').value;
  if (q) params.set('q', q);
  if (uzytkownik) params.set('uzytkownik', uzytkownik);
  // '__ua' to nie akcja, tylko przelacznik zakresu: dolacz prace automatow (jobow) do pracy
  // czlowieka. Domyslnie backend je chowa - zob. routes/audyt.js.
  // 'sciezka:<klucz>' to nie akcja, tylko cala sciezka: rozwijamy ja na komplet akcji z
  // SCIEZKI_AUDYT i wysylamy po przecinku (backend przyjmuje liste w ?akcja=).
  if (akcja === '__ua') params.set('automaty', '1');
  else if (akcja.startsWith('sciezka:')) {
    const grupa = SCIEZKI_AUDYT[akcja.slice('sciezka:'.length)];
    if (grupa) params.set('akcja', grupa.akcje.map((a) => a.kod).join(','));
  } else if (akcja) params.set('akcja', akcja);
  try {
    const { wiersze, total } = await api(`/api/audyt?${params.toString()}`);
    const tbody = el('log-tbody');
    tbody.innerHTML = '';
    el('log-brak').classList.toggle('hidden', wiersze.length > 0);
    el('log-licznik').textContent = total != null ? `${wiersze.length} z ${total}` : '';
    for (const r of wiersze) tbody.appendChild(wierszLog(r, { zKolumnamiSku: true }));
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

el('btn-log-odswiez').addEventListener('click', odswiezLog);
el('log-akcja').addEventListener('change', odswiezLog);
el('log-uzytkownik').addEventListener('change', odswiezLog);
el('log-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') odswiezLog(); });

// Doklada do filtra grupe "Sciezki (cala sciezka)" - jedna pozycja = caly komplet akcji danej
// sciezki (wartosc "sciezka:<klucz>", rozwijana w odswiezLog). Budowane z SCIEZKI_AUDYT, wiec
// nowa sciezka pojawia sie w filtrze sama. Wstawiane przed pierwsza statyczna grupe opcji.
(function dodajFiltrSciezek() {
  const sel = el('log-akcja');
  if (!sel) return;
  const grupa = document.createElement('optgroup');
  grupa.label = 'Ścieżki (cała ścieżka)';
  for (const [klucz, g] of Object.entries(SCIEZKI_AUDYT)) {
    const o = document.createElement('option');
    o.value = `sciezka:${klucz}`;
    o.textContent = g.label;
    grupa.appendChild(o);
  }
  sel.insertBefore(grupa, sel.querySelector('optgroup'));
})();

// historia pojedynczego SKU (zakladka "Historia" w modalu produktu). Lazy-load
// przy pierwszym wejsciu na zakladke (zob. modalPokazTab).
async function renderModalHistoria() {
  const tbody = el('modal-hist-tbody');
  tbody.innerHTML = '';
  try {
    const { wiersze } = await api(`/api/audyt?artykul_gt_id=${encodeURIComponent(modalProdukt.artykul_gt_id)}&limit=500`);
    el('modal-hist-brak').classList.toggle('hidden', wiersze.length > 0);
    for (const r of wiersze) tbody.appendChild(wierszLog(r, { zKolumnamiSku: false }));
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

// === SPRAWY (otwarte niezgodnosci ze sciezek - triaz + reczne "Zalatwione") ===
// Zrodlo: raporty obu sciezek (services/routes/sciezki.js). Panel laczy oba w jedna
// liste, sortuje po lokalizacji (kolejnosc obchodu), pozwala domknac sprawe recznie
// ("Zalatwione" - wpis audytu, backend usuwa pare z raportu). NIE robi ruchu WMS.

// Zrodla otwartych spraw. Nie tylko sciezki: zwroty maja ten sam wzorzec zgloszenia i
// domkniecia (/raport + /niezgodnosc/zamknij), wiec siedza w tej samej tabeli zamiast we
// wlasnym, osobnym ekranie do recznego pilnowania.
const SCIEZKI_RAPORTOW = [
  { klucz: 'ostatnie-sztuki', nazwa: 'Ostatnie sztuki', baza: '/api/sciezki/ostatnie-sztuki' },
  { klucz: 'k4-rezerwacja', nazwa: 'K4 pełna rezerwacja', baza: '/api/sciezki/k4-rezerwacja' },
  { klucz: 'zwroty', nazwa: 'Nie znaleziono na wózku', baza: '/api/zwroty' },
];

let raportyDane = [];

function dniTemu(czas) {
  if (!czas) return '';
  const dt = new Date(String(czas).replace(' ', 'T') + 'Z');
  if (isNaN(dt.getTime())) return '';
  const dni = Math.floor((Date.now() - dt.getTime()) / 86400000);
  if (dni <= 0) return 'dziś';
  if (dni === 1) return 'wczoraj';
  return `${dni} dni temu`;
}

async function odswiezRaporty() {
  el('raporty-tbody').innerHTML = '';
  // kazde zrodlo osobno: padniete (np. GT chwilowo niedostepny) nie moze wygasic calej tabeli
  // i zabrac widoku spraw, ktore odpowiedzialy
  const bledy = [];
  const wyniki = await Promise.all(SCIEZKI_RAPORTOW.map(async (s) => {
    try {
      const { pozycje } = await api(`${s.baza}/raport`);
      return (pozycje || []).map((p) => ({ ...p, sciezka: s.klucz, sciezka_nazwa: s.nazwa, sciezka_baza: s.baza }));
    } catch (err) {
      bledy.push(`${s.nazwa}: ${err.message}`);
      return [];
    }
  }));
  raportyDane = wyniki.flat();
  renderujRaporty();
  if (bledy.length) pokazKomunikat(bledy.join(' · '), 'blad');
}

function renderujRaporty() {
  const filtr = el('raporty-sciezka').value;
  const lista = (filtr ? raportyDane.filter((s) => s.sciezka === filtr) : raportyDane)
    .slice()
    .sort((a, b) => (a.lokalizacja_kod || '').localeCompare(b.lokalizacja_kod || '')
      || (a.artykul_symbol || '').localeCompare(b.artykul_symbol || ''));
  const tbody = el('raporty-tbody');
  tbody.innerHTML = '';
  el('raporty-brak').classList.toggle('hidden', lista.length > 0);
  el('raporty-licznik').textContent = lista.length ? `${lista.length} otwartych` : '';
  for (const w of lista) {
    const roznica = (w.policzone != null && w.stan != null) ? (w.policzone - w.stan) : null;
    const roznicaTxt = roznica != null ? `${roznica > 0 ? '+' : ''}${roznica}` : '—';
    const tr = document.createElement('tr');
    // dokument dopisany pod symbolem: przy zwrotach to on identyfikuje sprawe (jeden SKU moze
    // miec kilka korekt), a osobna kolumna byla by pusta dla wszystkich pozostalych zrodel
    const dokTxt = w.zrodlo_dok ? `<br><span class="hint-inline">${w.zrodlo_dok}</span>` : '';
    tr.innerHTML =
        `<td><strong>${w.artykul_symbol || w.artykul_gt_id || '—'}</strong>${dokTxt}</td>`
      + `<td>${w.lokalizacja_kod || '—'}</td>`
      + `<td>${w.sciezka_nazwa}</td>`
      + `<td>${w.stan ?? '—'}</td>`
      + `<td>${w.policzone ?? '—'}</td>`
      + `<td class="${roznica ? 'sprawy-roznica' : ''}">${roznicaTxt}</td>`
      // rezerwacja z GT na zywo: mowi, czy braku pilnuje jakies otwarte ZK. null = GT nie
      // odpowiedzial (raport dziala dalej), 0 = nikt nie czeka - to dwie rozne rzeczy
      + `<td class="${w.rezerwacja ? 'sprawy-rez' : ''}">${w.rezerwacja == null ? '—' : w.rezerwacja}</td>`
      + `<td>${w.uzytkownik || '—'}</td>`
      + `<td>${dniTemu(w.czas)}</td>`
      + `<td class="td-akcja"></td>`;
    const tdAkcja = tr.querySelector('.td-akcja');
    const bZal = document.createElement('button');
    bZal.className = 'btn btn-small btn-sprawy-zalatw';
    bZal.textContent = '✓ Załatwione';
    bZal.addEventListener('click', () => zalatwSprawe(w, tr));
    const bOtw = document.createElement('button');
    bOtw.className = 'btn btn-small';
    bOtw.textContent = 'Edytuj';
    bOtw.addEventListener('click', () => otworzProduktPoSymbolu(w));
    tdAkcja.append(bZal, bOtw);
    tbody.appendChild(tr);
  }
}

async function zalatwSprawe(w, tr) {
  if (!confirm(`Oznaczyć jako załatwione?\n${w.artykul_symbol || w.artykul_gt_id} @ ${w.lokalizacja_kod}`)) return;
  try {
    await api(`${w.sciezka_baza}/niezgodnosc/zamknij`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artykul_gt_id: w.artykul_gt_id,
        artykul_symbol: w.artykul_symbol,
        lokalizacja_kod: w.lokalizacja_kod,
        // klucz sprawy zalezy od zrodla: sciezki domykaja pare (artykul+lokalizacja), zwroty
        // (artykul+dokument). Wysylamy oba - kazdy endpoint czyta swoje, nadmiar ignoruje.
        zrodlo_dok: w.zrodlo_dok,
        wozek_id: w.wozek_id,
      }),
    });
    raportyDane = raportyDane.filter((s) => s !== w);
    tr.remove();
    renderujRaporty();
    pokazKomunikat('Sprawa oznaczona jako załatwiona.', 'ok');
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

// Otwiera kartę produktu dla wiersza z DOWOLNEJ listy (Raporty / Zwroty / Zestawienia).
// Dociaga pelny obiekt z /api/produkty, bo modal potrzebuje danych WMS (lokalizacje, zgodnosc),
// ktorych listy nie niosa - one maja tylko stany GT.
async function otworzProduktPoSymbolu(w) {
  try {
    const { produkty } = await api(`/api/produkty?q=${encodeURIComponent(w.artykul_symbol || w.artykul_gt_id)}&limit=10`);
    const p = produkty.find((x) => String(x.artykul_gt_id) === String(w.artykul_gt_id)) || produkty[0];
    if (p) otworzModalProdukt(p);
    else pokazKomunikat('Nie znaleziono produktu w GT.', 'blad');
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

el('btn-raporty-odswiez').addEventListener('click', odswiezRaporty);
el('raporty-sciezka').addEventListener('change', renderujRaporty);

// === ZWROTY (PZ <- KFS na K4) + wozki ===
//
// Lista jest liczona na zywo w backendzie (kubelek "zwrot" z rozbijStanK4). Front NIE liczy
// nic sam - zaznacza tylko, ktore pozycje ida na wozek. Backend i tak przelicza wybor u siebie
// (zasada 5: front to UX, nie autorytet).

let zwrotyDane = [];
let zwrotyWozki = [];            // wozki w obiegu - pasek filtrow (z backendu, nie zgadywane)
let zwrotyAktywny = null;        // wozek, na ktory ida kolejne pozycje (null = trzeba zalozyc)
let zwrotyNastepnyNumer = 1;
let zwrotyFiltr = 'wszystkie';   // 'wszystkie' | 'wolne' | id wozka
const zaznaczone = new Set();
const kluczZwrotu = (z) => `${z.artykul_gt_id}|${z.zrodlo_dok}`;
const wolnaPozycja = (z) => !z.wozek;
// dopelniacz do zdan "dodaj do ...", "zdjete z ..." - lowercase samej etykiety dawal
// "dodaj do wozek 5"
const doWozka = (w) => `wózka ${w.numer ?? w.id}`;

async function odswiezZwroty() {
  try {
    const dane = await api('/api/zwroty');
    zwrotyDane = dane.pozycje || [];
    zwrotyWozki = dane.wozki || [];
    zwrotyAktywny = dane.aktywny_wozek || null;
    zwrotyNastepnyNumer = dane.nastepny_numer || 1;
    // zaznaczenia pozycji, ktorych juz nie ma (ktos rozlozyl albo dolozyl na wozek w
    // miedzyczasie), musza zniknac - inaczej "Dodaj do wozka" wyslalby duchy i dostal 409
    for (const k of [...zaznaczone]) {
      if (!zwrotyDane.some((z) => kluczZwrotu(z) === k && wolnaPozycja(z))) zaznaczone.delete(k);
    }
    // filtr wskazujacy wozek, ktory wypadl z obiegu (rozlozony) - pokazalby pusta tabele bez
    // wyjasnienia
    if (typeof zwrotyFiltr === 'number' && !zwrotyWozki.some((w) => w.id === zwrotyFiltr)) {
      zwrotyFiltr = 'wszystkie';
    }
    renderujZwroty();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

function pozycjeWidoczne() {
  if (zwrotyFiltr === 'wolne') return zwrotyDane.filter(wolnaPozycja);
  if (zwrotyFiltr === 'braki') return zwrotyDane.filter((z) => z.brak);
  if (typeof zwrotyFiltr === 'number') return zwrotyDane.filter((z) => z.wozek?.id === zwrotyFiltr);
  return zwrotyDane;
}

function renderujZwroty() {
  renderujPasekWozkow();
  const widoczne = pozycjeWidoczne();
  const tbody = el('zwroty-tbody');
  tbody.innerHTML = '';
  el('zwroty-brak').classList.toggle('hidden', widoczne.length > 0);
  // pusta tabela znaczy co innego przy kazdym filtrze - "brak zwrotow" przy filtrze wozka
  // bylby nieprawda
  el('zwroty-brak').textContent = !zwrotyDane.length ? 'Brak zwrotów do rozłożenia. 🎉'
    : zwrotyFiltr === 'wolne' ? 'Wszystko leży już na wózkach.'
    : typeof zwrotyFiltr === 'number' ? 'Ten wózek nie ma już nic do rozłożenia.'
    : 'Brak zwrotów do rozłożenia. 🎉';

  const naWozkach = zwrotyDane.length - zwrotyDane.filter(wolnaPozycja).length;
  el('zwroty-licznik').textContent = zwrotyDane.length
    ? `${zwrotyDane.length} do rozłożenia${naWozkach ? ` · ${naWozkach} na wózkach` : ''}`
    : '';

  for (const z of widoczne) {
    const tr = document.createElement('tr');
    tr.classList.toggle('na-wozku', !wolnaPozycja(z));
    // lokalizacja z GT (tw_Pole1) to tylko podpowiedz - WMS jej nie potwierdza, wiec oznaczamy
    const lokTxt = z.lokalizacja_kod
      ? `${z.lokalizacja_kod}${z.lok_zrodlo === 'GT' ? ' <span class="hint-inline">(z GT)</span>' : ''}`
      : '<span class="hint-inline">nieznana</span>';
    // czesciowo rozlozona pozycja wozka: pokazujemy, ile ZOSTALO, ze snapshotem w tle
    const zostalo = z.zostalo ?? z.ilosc;
    const iloscTxt = zostalo !== z.ilosc ? `${zostalo} <span class="hint-inline">z ${z.ilosc}</span>` : `${zostalo}`;
    // "nie znaleziono na wozku" - zgloszone z Zebry, pozycja spadla z wozka i czeka na
    // wyjasnienie. Bez tej chorągiewki wygladalaby jak zwykly zwrot do rozlozenia.
    const brakTxt = z.brak
      ? ` <span class="znacznik-brak" title="Zgłoszone z Zebry: nie znaleziono na wózku${
          z.brak.wozek_numer ? ` ${z.brak.wozek_numer}` : ''}${z.brak.uzytkownik ? ` · ${z.brak.uzytkownik}` : ''}">nie znaleziono</span>`
      : '';
    tr.innerHTML =
        `<td class="kol-zazn"></td>`
      + `<td><strong>${z.symbol || z.artykul_gt_id}</strong>${brakTxt}<br><span class="hint-inline">${z.nazwa || ''}</span></td>`
      + `<td>${z.dok_zrodlowy || '—'}</td>`
      + `<td>${z.data || '—'}</td>`
      + `<td>${iloscTxt}</td>`
      + `<td>${lokTxt}</td>`
      + `<td>${z.stan_k4 ?? '—'}</td>`
      + `<td>${z.wozek ? z.wozek.etykieta : '<span class="hint-inline">—</span>'}</td>`
      + `<td class="td-akcja"></td>`;

    // zaznaczyc mozna tylko WOLNA pozycje - lezacej juz na wozku nie ma gdzie dokladac
    if (wolnaPozycja(z)) {
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = zaznaczone.has(kluczZwrotu(z));
      chk.addEventListener('change', () => {
        if (chk.checked) zaznaczone.add(kluczZwrotu(z)); else zaznaczone.delete(kluczZwrotu(z));
        odswiezPrzyciskWozka();
      });
      tr.querySelector('.kol-zazn').appendChild(chk);
    }

    const tdAkcja = tr.querySelector('.td-akcja');
    if (wolnaPozycja(z)) {
      const bUsun = document.createElement('button');
      bUsun.className = 'btn btn-small';
      bUsun.textContent = 'Usuń ze zwrotów';
      bUsun.title = 'Odkłada na lokalizację podstawową - pozycja znika z listy zwrotów';
      bUsun.addEventListener('click', () => usunZeZwrotow(z, bUsun));
      tdAkcja.appendChild(bUsun);
    } else {
      const bZdejmij = document.createElement('button');
      bZdejmij.className = 'btn btn-small';
      bZdejmij.textContent = 'Zdejmij z wózka';
      bZdejmij.title = 'To nie miało tu trafić - pozycja wraca na listę wolnych zwrotów';
      bZdejmij.addEventListener('click', () => zdejmijZWozka(z, bZdejmij));
      tdAkcja.appendChild(bZdejmij);
    }
    // Zgloszony brak domyka sie sam, gdy ktos pozycje rozlozy. "Załatwione" jest dla drugiego
    // przypadku: towaru naprawde nie ma (zniszczony, poszedl na K4R/BRK z karty) i nikt go juz
    // nie rozlozy - bez tego chorągiewka wisialaby w nieskonczonosc.
    if (z.brak) {
      const bZalatw = document.createElement('button');
      bZalatw.className = 'btn btn-small btn-sprawy-zalatw';
      bZalatw.textContent = 'Załatwione';
      bZalatw.title = 'Zamyka zgłoszenie "nie znaleziono" - znacznik znika';
      bZalatw.addEventListener('click', () => zalatwBrakZwrotu(z, bZalatw));
      tdAkcja.appendChild(bZalatw);
    }
    const bProd = document.createElement('button');
    bProd.className = 'btn btn-small';
    bProd.textContent = 'Edytuj';
    bProd.title = 'Otwiera kartę - stąd zrobisz normalną operację, np. przeniesienie na K4R/BRK';
    bProd.addEventListener('click', () => otworzProduktPoSymbolu({ artykul_gt_id: z.artykul_gt_id, artykul_symbol: z.symbol }));
    tdAkcja.appendChild(bProd);
    tbody.appendChild(tr);
  }
  odswiezPrzyciskWozka();
  const wolneWidoczne = widoczne.filter(wolnaPozycja);
  el('zwroty-zazn-wszystkie').checked = wolneWidoczne.length > 0
    && wolneWidoczne.every((z) => zaznaczone.has(kluczZwrotu(z)));
}

// Pasek wozkow = filtr ("pokaz, co lezy na Wozku 2") + akcje wozka. Zastapil osobna tabele:
// wozek nie jest bytem do przegladania, tylko przegroda na tej samej liscie zwrotow.
function renderujPasekWozkow() {
  const pasek = el('zwroty-wozki-pasek');
  pasek.innerHTML = '';
  // otwarty najpierw - to na niego ida kolejne zwroty
  const wozki = [...zwrotyWozki].sort((a, b) =>
    (a.status === 'otwarty' ? 0 : 1) - (b.status === 'otwarty' ? 0 : 1)
    || (a.numer ?? a.id) - (b.numer ?? b.id));
  const wolnych = zwrotyDane.filter(wolnaPozycja).length;

  const chip = (klucz, tekst, licznik, klasa) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `wozek-chip${klasa ? ` ${klasa}` : ''}${zwrotyFiltr === klucz ? ' aktywny' : ''}`;
    b.innerHTML = `${tekst} <span class="wozek-chip__licznik">${licznik}</span>`;
    b.addEventListener('click', () => { zwrotyFiltr = klucz; renderujZwroty(); });
    return b;
  };

  pasek.append(chip('wszystkie', 'Wszystkie', zwrotyDane.length));
  pasek.append(chip('wolne', 'Wolne', wolnych));
  // chip pokazuje sie tylko, gdy jest co pokazac - pusty "Nie znaleziono 0" bylby szumem
  const braki = zwrotyDane.filter((z) => z.brak).length;
  if (braki) pasek.append(chip('braki', 'Nie znaleziono', braki, 'brak'));
  for (const w of wozki) {
    const grupa = document.createElement('span');
    grupa.className = 'wozek-grupa';
    grupa.appendChild(chip(w.id, w.etykieta, w.pozycji, w.status === 'otwarty' ? 'otwarty' : ''));
    if (w.status === 'otwarty') {
      const bZamknij = document.createElement('button');
      bZamknij.type = 'button';
      bZamknij.className = 'btn wozek-zamknij';
      bZamknij.textContent = 'Zamknij';
      bZamknij.title = 'Odwożę ten wózek - kolejne zwroty pójdą na następny';
      bZamknij.addEventListener('click', () => zamknijWozek(w));
      grupa.appendChild(bZamknij);
    }
    pasek.appendChild(grupa);
  }
}

// Przycisk mowi WPROST, dokad pojdzie towar - inaczej "z automatu na otwarty wozek" jest
// niewidoczne i wyglada jak zgubione zaznaczenie.
function odswiezPrzyciskWozka() {
  const b = el('btn-zwroty-wozek');
  b.disabled = zaznaczone.size === 0;
  const cel = zwrotyAktywny ? `do ${doWozka(zwrotyAktywny)}` : `na nowy wózek ${zwrotyNastepnyNumer}`;
  b.textContent = zaznaczone.size ? `Dodaj ${cel} (${zaznaczone.size})` : `Dodaj ${cel}`;
}

async function zamknijWozek(w) {
  if (!confirm(`Zamknąć ${w.etykieta}?\n\nKolejne zwroty pójdą na następny wózek.`)) return;
  try {
    await api(`/api/zwroty/wozki/${w.id}/zamknij`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    odswiezZwroty();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

async function zalatwBrakZwrotu(z, btn) {
  if (!confirm(`Zamknąć zgłoszenie „nie znaleziono"?\n${z.symbol} · ${z.zrodlo_dok}`)) return;
  btn.disabled = true;
  try {
    await api('/api/zwroty/niezgodnosc/zamknij', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artykul_gt_id: z.artykul_gt_id,
        artykul_symbol: z.symbol,
        zrodlo_dok: z.zrodlo_dok,
        wozek_id: z.brak?.wozek_id ?? null,
      }),
    });
    pokazKomunikat(`${z.symbol}: zgłoszenie zamknięte.`, 'ok');
    odswiezZwroty();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
    btn.disabled = false;
  }
}

async function zdejmijZWozka(z, btn) {
  btn.disabled = true;
  try {
    await api(`/api/zwroty/wozki/${z.wozek.id}/zdejmij`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ artykul_gt_id: z.artykul_gt_id, zrodlo_dok: z.zrodlo_dok }),
    });
    pokazKomunikat(`${z.symbol}: zdjęte z ${doWozka(z.wozek)}.`, 'ok');
    odswiezZwroty();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
    btn.disabled = false;
  }
}

// "Usun ze zwrotow" = POST /ruchy/rozloz z celem = lokalizacja podstawowa. NIE jest to osobny
// endpoint ani wlasny stan: to normalne rozlozenie, tyle ze z pominieciem wozka. Dzieki temu
// licznik dokumentu (ruchy.zrodlo_dok) zdejmuje pozycje tak samo, jak rozlozenie z wozka.
//
// Lokalizacje podpowiadamy (WMS -> tw_Pole1 -> puste), ale operator moze nadpisac - bywa, ze
// WMS nie zna miejsca tego SKU, a on wie, gdzie towar odklada.
async function usunZeZwrotow(z, btn) {
  const kod = prompt(
    `Usuń ze zwrotów: ${z.symbol} (${z.ilosc} szt.)\n\n`
    + `Na jaką lokalizację odkładasz?`,
    z.lokalizacja_kod || ''
  );
  if (kod === null) return;
  const kodTrim = String(kod).trim();
  if (!kodTrim) { pokazKomunikat('Podaj lokalizację.', 'blad'); return; }

  btn.disabled = true;
  try {
    const lok = await api(`/api/lokalizacje/kod/${encodeURIComponent(kodTrim)}`);
    await api('/api/ruchy/rozloz', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artykul_gt_id: z.artykul_gt_id,
        mag_zrodlo_pula: 'K4',
        zrodlo_dok: z.zrodlo_dok,
        lok_cel_id: lok.id,
        ilosc: z.ilosc,
        artykul_symbol: z.symbol,
        artykul_nazwa: z.nazwa,
        artykul_ean: z.ean,
      }),
    });
    pokazKomunikat(`${z.symbol}: ${z.ilosc} szt. odłożone na ${lok.kod}.`, 'ok');
    odswiezZwroty();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
    btn.disabled = false;
  }
}

// Bez pytania o nazwe: wozek nazywa sie numerem fizycznego wozka, a backend sam wybiera cel
// (aktywny wozek albo nowy). Zaznaczam -> klikam -> towar lezy na wozku.
async function dodajDoWozka() {
  const wybor = zwrotyDane.filter((z) => wolnaPozycja(z) && zaznaczone.has(kluczZwrotu(z)));
  if (!wybor.length) return;
  try {
    const r = await api('/api/zwroty/wozki', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        wozek_id: zwrotyAktywny?.id ?? null,
        pozycje: wybor.map((z) => ({ artykul_gt_id: z.artykul_gt_id, zrodlo_dok: z.zrodlo_dok })),
      }),
    });
    zaznaczone.clear();
    const odrzucone = (r.odrzucone || []).length;
    pokazKomunikat(
      `${r.etykieta}: ${r.utworzony ? 'założony, ' : ''}+${r.dodane} SKU (razem ${r.pozycji}).`
      + (odrzucone ? ` ${odrzucone} pominięto (rozłożone w międzyczasie).` : ''),
      'ok'
    );
    odswiezZwroty();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

// === DOSTAWY (PZ <- FZ) - faktury -> towary ===

let dostawyFaktura = null;   // otwarta faktura albo null = poziom listy faktur

async function odswiezDostawy() {
  if (dostawyFaktura) return wczytajTowaryFaktury(dostawyFaktura.zrodlo_dok);
  el('dostawy-faktury-widok').classList.remove('hidden');
  el('dostawy-towary-widok').classList.add('hidden');
  el('btn-dostawy-wstecz').classList.add('hidden');
  el('dostawy-naglowek').textContent = 'Dostawy do rozłożenia';
  try {
    const { faktury, razem } = await api('/api/dostawy');
    const tbody = el('dostawy-faktury-tbody');
    tbody.innerHTML = '';
    el('dostawy-faktury-brak').classList.toggle('hidden', faktury.length > 0);
    el('dostawy-licznik').textContent = razem ? `${razem} do rozłożenia` : '';
    for (const f of faktury) {
      const tr = document.createElement('tr');
      tr.innerHTML =
          `<td><strong>${f.dok_zrodlowy || '—'}</strong></td>`
        + `<td>${f.kontrahent || '—'}</td>`
        + `<td>${f.zrodlo_dok}</td>`
        + `<td>${f.data || '—'}</td>`
        + `<td>${f.sku}</td>`
        + `<td>${f.sztuk}</td>`
        + `<td class="td-akcja"><button class="btn btn-small" type="button">Towary</button></td>`;
      tr.querySelector('button').addEventListener('click', () => {
        dostawyFaktura = f;
        wczytajTowaryFaktury(f.zrodlo_dok);
      });
      tbody.appendChild(tr);
    }
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

async function wczytajTowaryFaktury(dok) {
  el('dostawy-faktury-widok').classList.add('hidden');
  el('dostawy-towary-widok').classList.remove('hidden');
  el('btn-dostawy-wstecz').classList.remove('hidden');
  try {
    const dane = await api(`/api/dostawy/${encodeURIComponent(dok)}`);
    // numer FZ i kontrahent backend czyta z POZYCJI, wiec po rozlozeniu ostatniego SKU sa null -
    // trzymamy podpis z listy faktur, zeby naglowek nie zdegradowal sie w chwili sukcesu
    const podpis = [dane.dok_zrodlowy ?? dostawyFaktura?.dok_zrodlowy, dane.kontrahent ?? dostawyFaktura?.kontrahent]
      .filter(Boolean).join(' · ');
    el('dostawy-naglowek').textContent = podpis ? `${podpis} (${dok})` : dok;
    el('dostawy-licznik').textContent = dane.razem ? `${dane.razem} SKU do rozłożenia` : '';
    const tbody = el('dostawy-towary-tbody');
    tbody.innerHTML = '';
    el('dostawy-towary-brak').classList.toggle('hidden', dane.pozycje.length > 0);
    for (const p of dane.pozycje) {
      const tr = document.createElement('tr');
      tr.innerHTML =
          `<td><strong>${p.symbol || p.artykul_gt_id}</strong></td>`
        + `<td>${p.nazwa || ''}</td>`
        + `<td>${p.ilosc}</td>`
        + `<td>${p.lokalizacja_kod || '<span class="hint-inline">nieznana</span>'}`
        + `${p.lok_zrodlo === 'GT' ? ' <span class="hint-inline">(z GT)</span>' : ''}</td>`
        + `<td>${p.stan_k4 ?? '—'}</td>`
        + `<td class="${p.rezerwacja ? 'sprawy-rez' : ''}">${p.rezerwacja ?? 0}</td>`
        + `<td class="td-akcja"><button class="btn btn-small" type="button">Edytuj</button></td>`;
      tr.querySelector('button').addEventListener('click', () =>
        otworzProduktPoSymbolu({ artykul_gt_id: p.artykul_gt_id, artykul_symbol: p.symbol }));
      tbody.appendChild(tr);
    }
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

el('btn-dostawy-odswiez').addEventListener('click', odswiezDostawy);
el('btn-dostawy-wstecz').addEventListener('click', () => { dostawyFaktura = null; odswiezDostawy(); });

// === ZESTAWIENIA (jedna strona: MAG / nadsprzedaz / Leszno / strefa przyjec) ===

// Sekcja z adresu #zestawienia/<raport>, do przewiniecia po zaladowaniu danych.
let zestKotwica = null;

// Wiersz "katalogowy" - ten sam zestaw kolumn co tabela Produktow (stan + rezerwacja w jednej
// komorce przez komorkaStan), zeby czytalo sie tak samo w calym panelu.
function wierszKatalogowy(p, dodatkowe = '') {
  const tr = document.createElement('tr');
  tr.innerHTML =
      `<td><strong>${p.symbol}</strong></td>`
    + `<td>${p.nazwa || ''}</td>`
    + `<td>${p.ean ?? '—'}</td>`
    + `<td>${komorkaStan(p.stany_gt, 'K4')}</td>`
    + `<td>${komorkaStan(p.stany_gt, 'K4G')}</td>`
    + `<td>${komorkaStan(p.stany_gt, 'MAG')}</td>`
    + `<td>${komorkaStan(p.stany_gt, 'LS')}</td>`
    + `<td>${p.razem}</td>`
    + dodatkowe
    + `<td class="td-akcja"><button class="btn btn-small" type="button">Edytuj</button></td>`;
  tr.querySelector('button').addEventListener('click', () =>
    otworzProduktPoSymbolu({ artykul_gt_id: p.artykul_gt_id, artykul_symbol: p.symbol }));
  return tr;
}

function wypelnijKatalog(tbodyId, brakId, produkty, dodatkowe) {
  const tbody = el(tbodyId);
  tbody.innerHTML = '';
  el(brakId).classList.toggle('hidden', produkty.length > 0);
  for (const p of produkty) tbody.appendChild(wierszKatalogowy(p, dodatkowe ? dodatkowe(p) : ''));
}

// === DO SPRAWDZENIA (podzakladka Ruchow) ===
//
// Towar, ktory GT widzi na K4, a WMS nie wie gdzie. Lista jest BACKLOGIEM (~2000 wierszy na
// starcie), wiec paginujemy i domyslnie sortujemy po ilosci - najpierw to, co najbardziej
// zaklamuje stan. Backend liczy `reszta` tym samym rozbiciem, co karta produktu.
const DOSP_LIMIT = 50;
let dospOffset = 0;
// Domyslnie NIEZNANY PRZYCHOD (decyzja usera): "do zlokalizowania" to backlog migracyjny na
// miesiace, a to jest to, co wydarzylo sie wczoraj - i JEDYNE miejsce w systemie, gdzie w ogole
// widac taki towar (zgodnosc K4 porownuje tylko tekst lokalizacji, wiec swieci mu OK).
// '' = wszystko.
let dospRodzaj = 'przyjecie_wewn';

// Opis pod przelacznikiem. Kazdy rodzaj to inna praca i inne "czemu to tu jest" - bez tego
// magazynier widzi liczby i nie wie, ktora go dotyczy.
const DOSP_OPISY = {
  '': 'GT widzi ten towar na K4, ale WMS nie wie, gdzie leży cały jego stan. '
    + 'Nie dopisujemy go do półki automatycznie: automat nie odróżniłby go od niewidzianej palety, '
    + 'a wpisanie palety na półkę zrównuje GT z WMS i job rozjazdów już nigdy tego nie wykryje.',
  przyjecie_wewn: 'Ktoś dołożył towar poza naszym obiegiem — z dokumentem PW (korekta stanu, '
    + 'inwentura, ręczne przyjęcie) ALBO bez żadnego dokumentu. Jedno i drugie znaczy to samo przy '
    + 'regale: odłóż na miejsce. WMS zna miejsce SKU, więc to domknięcie. Tych pozycji NIE widać '
    + 'nigdzie indziej — zgodność K4 porównuje tylko tekst lokalizacji, więc taki towar świeci OK '
    + 'mimo nadwyżki. Zakładka obok zawęża do samych bezdokumentowych.',
  nieznany_przychod: 'Nadwyżka BEZ dokumentu — stan GT większy, niż WMS i wszystkie dokumenty '
    + 'tłumaczą. W Subiekcie nie ma zmiany stanu bez dokumentu, więc to rzadkość: coś sprzed okna '
    + 'czasowego albo starzejąca się kopia WMS. Warte sprawdzenia ręcznie.',
  do_zlokalizowania: 'WMS nie zna tego towaru na K4 w ogóle — nigdy nie dostał miejsca. '
    + 'To backlog migracyjny: zjedzie do zera, gdy go zlokalizujesz. Widać go też w Produktach '
    + 'jako status t_GT (albo BD, gdy GT też nie ma wpisanej lokalizacji).',
};

// Komunikat pustki per filtr - musi mówić prawdę o TYM podzbiorze, a nie o całej liście.
const DOSP_PUSTO = {
  '': 'Nic do sprawdzenia — WMS wie o całym stanie K4. 🎉',
  przyjecie_wewn: 'Nic nie przyszło poza obiegiem — ani z PW, ani bez dokumentu. 🎉',
  nieznany_przychod: 'Każda nadwyżka ma dokument. 🎉',
  do_zlokalizowania: 'Każdy towar ze stanem na K4 ma miejsce w WMS. 🎉',
};

async function odswiezDoSprawdzenia() {
  const params = new URLSearchParams({
    sort: el('dosp-sort').value,
    limit: String(DOSP_LIMIT),
    offset: String(dospOffset),
  });
  if (dospRodzaj) params.set('rodzaj', dospRodzaj);
  try {
    renderujDoSprawdzenia(await api(`/api/do-sprawdzenia?${params}`));
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

function renderujDoSprawdzenia(dane) {
  const { pozycje, razem, sztuk, offset, limit, liczniki } = dane;
  const tbody = el('dosp-tbody');
  tbody.innerHTML = '';
  el('dosp-brak').classList.toggle('hidden', razem > 0);
  // Komunikat pustki MUSI zalezec od filtru. Przy aktywnym "Nieznany przychód" zdanie
  // "WMS wie o calym stanie K4" bylo klamstwem - obok stalo 2325 pozycji do zlokalizowania.
  el('dosp-brak').textContent = DOSP_PUSTO[dospRodzaj] ?? DOSP_PUSTO[''];
  el('dosp-licznik').textContent = razem > 0
    ? `${razem} SKU · ${sztuk} szt. do przypisania`
    : '';
  el('dosp-opis').textContent = DOSP_OPISY[dospRodzaj] ?? '';

  // Liczniki w etykietach przelacznika - ida z PELNEGO zbioru, wiec sa widoczne takze przy
  // aktywnym filtrze (patrz routes/do-sprawdzenia.js).
  if (liczniki) {
    const etykiety = {
      // "Wszystko" z backendu, NIE suma zakladek - PW obejmuje bezdokumentowe, wiec zakladki
      // sie nakladaja i suma liczylaby je dwa razy.
      '': `Wszystko (${liczniki[''].razem})`,
      przyjecie_wewn: `Poza obiegiem — PW i bez dok. (${liczniki.przyjecie_wewn.razem})`,
      nieznany_przychod: `w tym: bez dokumentu (${liczniki.nieznany_przychod.razem})`,
      do_zlokalizowania: `Do zlokalizowania (${liczniki.do_zlokalizowania.razem})`,
    };
    el('dosp-rodzaje').querySelectorAll('.podzakladka').forEach((a) => {
      a.textContent = etykiety[a.dataset.rodzaj] ?? a.textContent;
      a.classList.toggle('aktywna', a.dataset.rodzaj === dospRodzaj);
    });
  }

  for (const p of pozycje) {
    const tr = document.createElement('tr');
    // "Zna WMS" pokazuje, czy dokladamy do istniejacego miejsca, czy szukamy nowego -
    // to zupelnie inna robota dla magazyniera.
    const znaWms = p.polka_wms > 0 ? `${p.polka_wms} szt.` : '<span class="opis">nie zna</span>';
    // Miejsce z GT to tylko PODPOWIEDZ - tw_Pole1 bywa smieciem ("RB/M2-B37 - sciana /"),
    // wiec oznaczamy zrodlo, zeby magazynier wiedzial, czemu ma nie ufac.
    const miejsce = p.lokalizacja_kod
      ? `${p.lokalizacja_kod}${p.lok_zrodlo === 'GT' ? ' <span class="opis">(z GT)</span>' : ''}`
      : '<span class="opis">brak — zeskanuj</span>';
    tr.innerHTML = `<td><strong>${p.symbol ?? p.artykul_gt_id}</strong></td>`
      + `<td>${p.nazwa ?? ''}</td>`
      + `<td><strong>${p.ilosc}</strong></td>`
      + `<td>${p.stan_k4}</td>`
      + `<td>${znaWms}</td>`
      + `<td>${p.w_strefach > 0 ? p.w_strefach : '–'}</td>`
      + `<td class="kol-lok">${miejsce}</td>`
      + `<td class="td-akcja"><button class="btn btn-small" type="button">Otwórz</button></td>`;
    tr.querySelector('button').addEventListener('click', () =>
      otworzProduktPoSymbolu({ artykul_gt_id: p.artykul_gt_id, artykul_symbol: p.symbol }));
    tbody.appendChild(tr);
  }

  const od = razem === 0 ? 0 : offset + 1;
  const doPoz = Math.min(offset + limit, razem);
  el('dosp-zakres').textContent = razem === 0 ? '–' : `${od}–${doPoz} z ${razem}`;
  el('btn-dosp-prev').disabled = offset === 0;
  el('btn-dosp-next').disabled = doPoz >= razem;
}

el('btn-dosp-odswiez').addEventListener('click', () => { dospOffset = 0; odswiezDoSprawdzenia(); });
el('dosp-sort').addEventListener('change', () => { dospOffset = 0; odswiezDoSprawdzenia(); });
// Przelacznik rodzaju: to filtr WEWNATRZ panelu, nie osobny adres - dlatego preventDefault
// (href jest tylko po to, zeby wygladalo i zachowywalo sie jak podzakladki obok).
el('dosp-rodzaje').addEventListener('click', (e) => {
  const a = e.target.closest('.podzakladka');
  if (!a) return;
  e.preventDefault();
  dospRodzaj = a.dataset.rodzaj;
  dospOffset = 0;
  odswiezDoSprawdzenia();
});
el('btn-dosp-prev').addEventListener('click', () => {
  dospOffset = Math.max(0, dospOffset - DOSP_LIMIT);
  odswiezDoSprawdzenia();
});
el('btn-dosp-next').addEventListener('click', () => {
  dospOffset += DOSP_LIMIT;
  odswiezDoSprawdzenia();
});

// Licznik przy naglowku sekcji. Pusto zamiast "0", bo pod spodem stoi juz komunikat "Nic do
// przywiezienia 🎉" - dwa razy to samo w dwoch miejscach tylko szumi.
function licznikSekcji(id, n) {
  el(id).textContent = n ? `(${n})` : '';
}

function wypelnijStrefe(pozycje) {
  const tbody = el('zest-strefa-tbody');
  tbody.innerHTML = '';
  el('zest-strefa-brak').classList.toggle('hidden', pozycje.length > 0);
  for (const p of pozycje) {
    const tr = document.createElement('tr');
    tr.innerHTML =
        `<td><strong>${p.symbol || p.artykul_gt_id}</strong></td>`
      + `<td>${p.nazwa || ''}</td>`
      + `<td>${p.zrodlo_mag || '—'}</td>`
      + `<td>${p.ilosc}</td>`
      + `<td>${p.lokalizacja_kod || '<span class="hint-inline">nieznana</span>'}</td>`
      + `<td>${p.stan_k4 ?? '—'}</td>`
      + `<td class="${p.rezerwacja ? 'sprawy-rez' : ''}">${p.rezerwacja ?? 0}</td>`
      + `<td class="td-akcja"><button class="btn btn-small" type="button">Edytuj</button></td>`;
    tr.querySelector('button').addEventListener('click', () =>
      otworzProduktPoSymbolu({ artykul_gt_id: p.artykul_gt_id, artykul_symbol: p.symbol }));
    tbody.appendChild(tr);
  }
}

// Zestawy do zmontowania: wiersz zestawu, a pod nim TYLKO brakujace skladniki i skad je dowiezc
// (K4G pierwsze, MAG gdy K4G nie starcza, Leszno na koncu - kolejnosc liczy backend).
const ZEST_MONTAZ_STATUSY = {
  K4: ['badge-ok', 'Zmontuj z K4'],
  K4G: ['badge-info', 'Do ściągnięcia z K4G'],
  MAG: ['badge-warn', 'Dowieź z MAG'],
  LS: ['badge-warn', 'Dowieź z Leszna'],
  brak: ['badge-err', 'Brak składników'],
  bez_skladu: ['badge-neutral', 'Brak składu w GT'],
};

function dataKrotka(d) {
  return d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '';
}

function htmlBrakujacych(lista) {
  const li = lista.map((s) => {
    const nazwa = `<strong>${escSprz(s.symbol)}</strong> ${escSprz(s.nazwa)}`;
    if (s.zestaw) {
      const pod = s.sklad_nieokreslony ? ' <span class="hint-inline">(bez składu w GT)</span>'
        : s.skladniki.length ? htmlBrakujacych(s.skladniki) : ' <span class="hint-inline">(składniki na K4)</span>';
      return `<li>${nazwa} — <strong>zmontuj ${s.do_zmontowania}</strong>${pod}</li>`;
    }
    const skad = s.skad.map((x) => `${x.mag} ${x.szt}`);
    if (s.nigdzie) skad.push(`<span class="sprawy-rez">nie ma ${s.nigdzie}</span>`);
    return `<li>${nazwa} — brakuje <strong>${s.brakuje}</strong> na K4 → ${skad.join(' · ')}</li>`;
  }).join('');
  return `<ul class="zest-montaz-sklad">${li}</ul>`;
}

function wypelnijZestawyDoZmontowania(pozycje) {
  const tbody = el('zest-zestawy-tbody');
  tbody.innerHTML = '';
  el('zest-zestawy-brak').classList.toggle('hidden', pozycje.length > 0);
  for (const p of pozycje) {
    const [klasa, etykieta] = ZEST_MONTAZ_STATUSY[p.status] || ['badge-neutral', p.status];
    const odRazu = p.z.K4 > 0 && p.status !== 'K4' ? ` <span class="hint-inline">${p.z.K4} od razu z K4</span>` : '';
    const czeka = p.czeka_na_automat > 0
      ? `<div class="hint-inline">${p.czeka_na_automat} z nowych ZK — automat mógł ich jeszcze nie widzieć</div>` : '';
    const zk = p.zk || [];
    const tr = document.createElement('tr');
    // „Zmontuj z K4” jest od razu przyciskiem: most wystawia RW składników + PW zestawu (services/montaz.js).
    const status = p.status === 'K4'
      ? `<button type="button" class="btn btn-small btn-primary zest-zmontuj">Zmontuj z K4</button>`
      : `<span class="badge ${klasa}">${etykieta}</span>`;
    tr.innerHTML =
        `<td><strong>${escSprz(p.symbol)}</strong></td>`
      + `<td>${escSprz(p.nazwa)}</td>`
      + `<td class="sprawy-roznica">${p.do_zmontowania}</td>`
      + `<td>${status}${odRazu}${czeka}</td>`
      + `<td title="${escSprz(zk.map((k) => `${k.nr} (${dataKrotka(k.data)}${k.nr_oryg ? `, ${k.nr_oryg}` : ''}) × ${k.ilosc}`).join('\n'))}">`
      + `${zk.length ? `${zk.length} · od ${dataKrotka(zk[0].data)}` : '—'}</td>`;
    tr.querySelector('.zest-zmontuj')?.addEventListener('click', (e) => zmontujZestaw(p, e.currentTarget));
    tbody.appendChild(tr);
    if (p.brakujace.length) {
      const trSklad = document.createElement('tr');
      trSklad.className = 'zest-montaz-wiersz';
      trSklad.innerHTML = `<td></td><td colspan="4">${htmlBrakujacych(p.brakujace)}</td>`;
      tbody.appendChild(trSklad);
    }
  }
}

// Montaz z ekranu: potwierdzenie -> POST /api/zestawienia/zmontuj. Ile i z czego liczy backend od nowa
// (moze odmowic, gdy w miedzyczasie ktos zabral skladniki) - tu tylko pytamy i pokazujemy numery dokumentow.
async function zmontujZestaw(p, przycisk) {
  const n = p.z.K4;
  if (!confirm(`Zmontować ${p.symbol} × ${n}?\n\nW Subiekcie powstanie RW składników i PW zestawu na K4.`)) return;
  przycisk.disabled = true;
  przycisk.textContent = 'Montuję…';
  try {
    const w = await api('/api/zestawienia/zmontuj', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tw_id: p.id, ilosc: n }),
    });
    const dok = w.pary.map((x) => `${x.symbol} ×${x.ilosc}: ${x.rw_numer} + ${x.pw_numer}`).join('; ');
    const ostrz = w.pary.flatMap((x) => x.ostrzezenia || []);
    pokazKomunikat(`Zmontowano ${dok}${ostrz.length ? ` (uwaga: ${ostrz.join('; ')})` : ''}`, ostrz.length ? 'info' : 'ok');
    // Gdy odświeżenie tabeli padnie (GT, deadlock), wiersz zostaje — niech nie wisi na „Montuję…”.
    przycisk.textContent = 'Zmontowano ✓';
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
    przycisk.disabled = false;
    przycisk.textContent = 'Zmontuj z K4';
  }
  odswiezZestawienia();
}

// Wszystkie raporty naraz - strona pokazuje je jednoczesnie, wiec i pobieramy jednoczesnie.
// allSettled, a NIE all: raporty sa niezalezne, wiec jeden padniety endpoint ma zabrac swoja
// sekcje, a nie wygasic cala strone.
async function odswiezZestawienia() {
  const [przywozka, nadsprzedaz, leszno, zestawy] = await Promise.allSettled([
    api('/api/zestawienia/przywozka'),
    api('/api/zestawienia/nadsprzedaz'),
    api('/api/zestawienia/leszno'),
    api('/api/zestawienia/zestawy-do-zmontowania'),
  ]);

  if (przywozka.status === 'fulfilled') {
    const d = przywozka.value;
    wypelnijStrefe(d.strefa);
    licznikSekcji('zest-licznik-strefa', d.razem_strefa);
    // Skladniki zestawow, ktorych automat nie zmontowal: ile z MAG idzie na zestawy i na ktore.
    wypelnijKatalog('zest-doprzywiezienia-tbody', 'zest-doprzywiezienia-brak', d.do_przywiezienia,
      (p) => (p.na_zestawy
        ? `<td title="${p.na_zestawy.zestawy.join(', ')}"><strong>${p.na_zestawy.szt}</strong> → ${p.na_zestawy.zestawy.slice(0, 2).join(', ')}${p.na_zestawy.zestawy.length > 2 ? ` (+${p.na_zestawy.zestawy.length - 2})` : ''}</td>`
        : '<td class="hint-inline">—</td>'));
    if (d.zestawy_blad) pokazKomunikat('Do przywiezienia z MAG: nie udało się policzyć składników zestawów — lista może być niepełna.', 'info');
    licznikSekcji('zest-licznik-mag', d.razem_do_przywiezienia);
  }
  if (nadsprzedaz.status === 'fulfilled') {
    const d = nadsprzedaz.value;
    // Kolumny liczy backend z tego samego zapytania co warunek (gt-produkty zestawienieNadsprzedazy):
    // nowe ZK (okno WMS_NADSPRZEDAZ_DNI), starsze rezerwacje (stare ZK, ZK sklepu) i ile brakuje.
    wypelnijKatalog('zest-nadsprzedaz-tbody', 'zest-nadsprzedaz-brak', d.produkty,
      (p) => `<td class="sprawy-rez">${p.rezerwacja_swieza ?? '—'}</td>`
           + `<td class="sprawy-rez" title="Sztuki trzymane przez starsze ZK albo ZK sklepu MAG">${p.rezerwacja_starsza || '—'}</td>`
           + `<td class="sprawy-roznica">${p.brakuje ?? '—'}</td>`);
    licznikSekcji('zest-licznik-nadsprzedaz', d.razem);
  }
  if (leszno.status === 'fulfilled') {
    const d = leszno.value;
    wypelnijKatalog('zest-leszno-tbody', 'zest-leszno-brak', d.produkty);
    licznikSekcji('zest-licznik-leszno', d.razem);
  }

  if (zestawy.status === 'fulfilled') {
    wypelnijZestawyDoZmontowania(zestawy.value.pozycje);
    licznikSekcji('zest-licznik-zestawy', zestawy.value.razem);
  }

  const bledy = [przywozka, nadsprzedaz, leszno, zestawy].filter((r) => r.status === 'rejected');
  if (bledy.length) pokazKomunikat(bledy[0].reason.message, 'blad');

  przewinDoZestawienia();
}

// Adres #zestawienia/<raport> nie przelacza juz tresci - przewija do sekcji. Dzieki temu kafle
// Pulpitu ("Nadsprzedaż 5" -> #zestawienia/nadsprzedaz) dalej laduja na konkretnym raporcie,
// a zakladki zapisane w przegladarce nie prowadza donikad.
const ZEST_KOTWICE = {
  przywozka: 'zest-sekcja-strefa',        // stara nazwa podzakladki = strefa przyjec
  strefa: 'zest-sekcja-strefa',
  mag: 'zest-sekcja-mag',
  nadsprzedaz: 'zest-sekcja-nadsprzedaz',
  zestawy: 'zest-sekcja-zestawy',
  leszno: 'zest-sekcja-leszno',
};

function przewinDoZestawienia() {
  const id = ZEST_KOTWICE[zestKotwica];
  zestKotwica = null;                                 // jednorazowe - nie przewijaj przy Odswiez
  // Skok, a NIE `behavior:'smooth'`: to wejscie z ZEWNATRZ (kafel Pulpitu, zakladka w
  // przegladarce), wiec ma dzialac jak zwykla kotwica - raport od razu pod reka, bez animacji
  // przez pol strony. Animacje da sie tez zgubic, gdy cos przewinie strone w tym samym takcie.
  if (id) el(id).scrollIntoView({ block: 'start' });
}
el('btn-zest-odswiez').addEventListener('click', odswiezZestawienia);

el('btn-zwroty-odswiez').addEventListener('click', odswiezZwroty);
el('btn-zwroty-wozek').addEventListener('click', dodajDoWozka);
// "zaznacz wszystkie" dotyczy tego, co WIDAC i da sie dolozyc - inaczej przy filtrze wozka
// zaznaczaloby pozycje spoza ekranu
el('zwroty-zazn-wszystkie').addEventListener('change', (e) => {
  zaznaczone.clear();
  if (e.target.checked) {
    for (const z of pozycjeWidoczne()) if (wolnaPozycja(z)) zaznaczone.add(kluczZwrotu(z));
  }
  renderujZwroty();
});

// === UZYTKOWNICY (zakladka tylko dla admina) ===

function pokazZakladkeAdmina() {
  const admin = !!(window.WMS && WMS.jestAdmin());
  for (const id of ['tab-uzytkownicy', 'tab-kartony', 'ceny-chip-sklep']) {   // Cena sklepu: tylko admin (zamek: routes/ceny-sklep.js)
    const tab = el(id);
    if (tab) tab.style.display = admin ? '' : 'none';
  }
  // Cennik, sprzedaz, ceny (repricer, od 2026-10-16) i obsługa klienta (2026-11-29): admin + biuro. Zamkiem jest backend (auth.wymagajRoli) - tu tylko UX.
  const rola = (window.WMS?.user() || {}).rola;
  const biuro = !window.WMS || rola === 'admin' || rola === 'biuro';
  for (const id of ['tab-cennik', 'tab-sprzedaz', 'tab-ceny', 'tab-obsluga']) {
    const tab = el(id);
    if (tab) tab.style.display = biuro ? '' : 'none';
  }
  // Sprzedaż → Dzień i Trendy (analiza: zysk, marża, koszt) tylko admin (decyzja usera 2026-10-21; zamek: /api/analiza
  // w app.js). Biuro wchodzi w Sprzedaż prosto na zadanie sprzedażowe.
  const analiza = !window.WMS || rola === 'admin';
  for (const pod of ['sprzedaz', 'sprzedaz-live', 'sprzedaz-trendy', 'sprzedaz-stan']) {
    const a = document.querySelector(`#podzakladki-sprzedaz [data-pod="${pod}"]`);
    if (a) a.style.display = analiza ? '' : 'none';
  }
  GRUPY.sprzedaz.domyslny = analiza ? 'sprzedaz' : 'sprzedaz-zadanie';
  // panel mógł się narysować przed rozpoznaniem roli — biuro na analizie przenosimy na zadanie (zamek: backend)
  const [glowna, pod] = decodeURIComponent(location.hash.replace(/^#/, '')).split('/');
  if (!analiza && ((glowna === 'sprzedaz' && pod !== 'sprzedaz-zadanie') || glowna === 'sprzedaz-trendy' || glowna === 'sprzedaz-stan')) location.hash = '#sprzedaz/sprzedaz-zadanie';
}
if (window.WMS) WMS.gotowe.then(pokazZakladkeAdmina);
window.addEventListener('wms-zalogowano', pokazZakladkeAdmina);

// Rola „uczen" pracuje na Zebrze - panel desktopowy nie jest dla niej.
// To ZASLONA, nie zamek: desktop leci przez express.static, a token siedzi w localStorage
// i doklejamy go tylko do /api/, wiec samo wejscie na strone nie niesie tozsamosci i serwer
// nie ma czego sprawdzic. Realna ochrona zostaje w backendzie (auth.blokujUcznia -> 403 na
// kazdym zapisie); tutaj tylko zdejmujemy panel z oczu, zeby nikt nie klikal w cos, co i tak
// odbije bledem. Odwracalna (zdejmujemy przy innej roli) i wpieta w OBA sygnaly - gotowe to
// Promise rozwiazywany RAZ, a wylogowanie nie przeladowuje strony, wiec po zmianie profilu
// zaslona inaczej zostalaby na ekranie magazyniera.
function zaslonPanelUczniowi() {
  const uczen = (window.WMS?.user() || {}).rola === 'uczen';
  const istniejaca = el('wms-uczen-zaslona');
  if (!uczen) { istniejaca?.remove(); return; }
  if (istniejaca) return;
  const ov = document.createElement('div');
  ov.id = 'wms-uczen-zaslona';
  ov.innerHTML = `<div>
    <h2>Panel dla magazynierów</h2>
    <p>Twoja rola pracuje na kolektorze — otwórz <a href="/zebra/ruch.html">ekran Zebry</a>.</p>
    <button type="button" id="wms-uczen-wyloguj">Zaloguj się jako kto inny</button>
  </div>`;
  document.body.appendChild(ov);
  el('wms-uczen-wyloguj').addEventListener('click', () => window.WMS?.wyloguj());
}
if (window.WMS) WMS.gotowe.then(zaslonPanelUczniowi);
window.addEventListener('wms-zalogowano', zaslonPanelUczniowi);

async function odswiezUzytkownicy() {
  try { renderujUzytkownicy(await api('/api/uzytkownicy')); }
  catch (err) { pokazKomunikat(err.message, 'blad'); }
}

function przyciskUser(tekst, kl, fn) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'btn ' + kl; b.style.marginLeft = '4px'; b.textContent = tekst;
  b.addEventListener('click', fn);
  return b;
}

async function zapiszUser(id, patch) {
  try {
    await api(`/api/uzytkownicy/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    odswiezUzytkownicy();
  } catch (err) { pokazKomunikat(err.message, 'blad'); }
}

function renderujUzytkownicy(lista) {
  const tbody = el('user-tbody'); tbody.innerHTML = '';
  el('user-brak').classList.toggle('hidden', lista.length > 0);
  for (const u of lista) {
    const tr = document.createElement('tr');
    if (!u.aktywny) tr.style.opacity = '0.5';
    tr.innerHTML = `<td><strong>${u.imie}</strong></td><td>${u.rola}</td><td>${u.maPin ? 'tak' : '–'}</td><td>${u.aktywny ? 'aktywny' : 'nieaktywny'}</td><td></td>`;
    const akc = tr.lastElementChild;
    akc.appendChild(przyciskUser('Ustaw PIN', 'btn-small', async () => {
      const pin = prompt(`Nowy PIN dla ${u.imie} (4-8 cyfr):`);
      if (pin) await zapiszUser(u.id, { pin });
    }));
    if (u.maPin) akc.appendChild(przyciskUser('Bez PIN', 'btn-small', () => zapiszUser(u.id, { usunPin: true })));
    const selRola = document.createElement('select');
    selRola.className = 'btn-small';
    for (const [val, txt] of [['magazynier', 'Magazynier'], ['biuro', 'Biuro'], ['admin', 'Admin'], ['uczen', 'Uczeń'], ['sklep', 'Sklep']]) {
      const o = document.createElement('option'); o.value = val; o.textContent = txt; if (u.rola === val) o.selected = true; selRola.appendChild(o);
    }
    selRola.addEventListener('change', () => zapiszUser(u.id, { rola: selRola.value }));
    akc.appendChild(selRola);
    akc.appendChild(przyciskUser(u.aktywny ? 'Dezaktywuj' : 'Aktywuj', u.aktywny ? 'btn-small btn-danger' : 'btn-small', () => {
      if (u.aktywny && !confirm(`Dezaktywować ${u.imie}?`)) return;
      zapiszUser(u.id, { aktywny: u.aktywny ? 0 : 1 });
    }));
    tbody.appendChild(tr);
  }
}

el('form-nowy-user').addEventListener('submit', async (e) => {
  e.preventDefault();
  const imie = el('nowy-user-imie').value.trim();
  const pin = el('nowy-user-pin').value.trim();
  if (!imie) return;
  try {
    await api('/api/uzytkownicy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ imie, pin: pin || undefined, rola: el('nowy-user-rola').value }) });
    el('nowy-user-imie').value = ''; el('nowy-user-pin').value = '';
    pokazKomunikat(`Dodano ${imie}`, 'ok');
    odswiezUzytkownicy();
  } catch (err) { pokazKomunikat(err.message, 'blad'); }
});

// === SPRZEDAZ (zadanie sprzedazowe: SKU -> sztuki z FS w GT) ===

function escSprz(t) {
  return String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

async function odswiezSprzedaz() {
  try { renderujSprzedaz(await api('/api/sprzedaz/zadania')); }
  catch (err) { pokazKomunikat(err.message, 'blad'); }
}

function renderujSprzedaz(d) {
  const info = el('sprzedaz-info');
  info.textContent = d.gt_ok ? '' : 'Subiekt GT nie odpowiada — lista bez liczb sprzedaży.';
  info.classList.toggle('hidden', d.gt_ok);
  const tbody = el('sprzedaz-tbody'); tbody.innerHTML = '';
  el('sprzedaz-brak').classList.toggle('hidden', d.zadania.length > 0);
  const liczba = (v) => (v == null ? '—' : String(v).replace('.', ','));
  for (const z of d.zadania) {
    const tr = document.createElement('tr');
    // wzrost = ostatnie 7 dni ponad srednia tygodniowa sprzed startu
    const wzrost = d.gt_ok && z.ostatnie_7_dni > z.przed_tygodniowo;
    tr.innerHTML = `<td><strong>${escSprz(z.symbol)}</strong></td><td>${escSprz(z.nazwa)}</td><td>${escSprz(z.od_dnia)}</td>
      <td style="text-align:right">${liczba(z.przed_tygodniowo)}</td>
      <td style="text-align:right"><strong>${liczba(z.od_startu)}</strong></td>
      <td style="text-align:right${wzrost ? ';color:#1a7f37;font-weight:600' : ''}">${liczba(z.ostatnie_7_dni)}${wzrost ? ' ▲' : ''}</td>
      <td>${escSprz(z.dodal || '')}</td><td></td>`;
    const usun = document.createElement('button');
    usun.type = 'button'; usun.className = 'btn btn-small btn-danger'; usun.textContent = 'Usuń';
    usun.addEventListener('click', async () => {
      if (!confirm(`Usunąć ${z.symbol} z listy?`)) return;
      try { await api(`/api/sprzedaz/zadania/${z.id}`, { method: 'DELETE' }); odswiezSprzedaz(); }
      catch (err) { pokazKomunikat(err.message, 'blad'); }
    });
    tr.lastElementChild.appendChild(usun);
    tbody.appendChild(tr);
  }
}

el('form-sprzedaz').addEventListener('submit', async (e) => {
  e.preventDefault();
  const kod = el('sprzedaz-kod').value.trim();
  if (!kod) return;
  const od = el('sprzedaz-od').value;
  try {
    const t = await api('/api/sprzedaz/zadania', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kod, od_dnia: od || undefined }),
    });
    el('sprzedaz-kod').value = '';
    pokazKomunikat(`Dodano ${t.symbol}`, 'ok');
    odswiezSprzedaz();
  } catch (err) { pokazKomunikat(err.message, 'blad'); }
});
el('sprzedaz-odswiez').addEventListener('click', odswiezSprzedaz);

// === CENNIK (kalkulator cen: SKU -> koszt zakupu z GT -> ceny per rynek) ===
const CENNIK_EDYT = ['Allegro', 'Amazon DE'];   // rynki z edytowalną ceną (ręczna kotwica)
let cennikAnchor = null;                          // { nazwa, cena } gdy cena wpisana ręcznie; null = baza

function fmtCennik(n, d = 2) {
  return Number(n || 0).toLocaleString('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d });
}

// uzyjWagi=false (nowe SKU): waga liczona z GT (gab. karton DHL). true (zmiana pola): waga ręczna.
async function pobierzCennik(uzyjWagi) {
  const sku = el('cennik-sku').value.trim();
  if (!sku) return;
  const q = new URLSearchParams();
  if (uzyjWagi) { const w = el('cennik-waga').value; if (w !== '') q.set('waga', w); }
  const tryb = el('cennik-tryb').value;
  if (tryb && tryb !== 'marza') q.set('tryb', tryb);
  if (tryb === 'kotwica') { const b = el('cennik-bufor').value; if (b !== '') q.set('bufor', b); }
  if (el('cennik-docinanie').checked) q.set('docinanieOn', '1'); // docinanie: cały cennik DHL −1 próg
  if (cennikAnchor) { q.set('anchor', cennikAnchor.nazwa); q.set('anchorCena', cennikAnchor.cena); } // ręczna cena
  const qs = q.toString();
  const url = `/api/cennik/${encodeURIComponent(sku)}${qs ? `?${qs}` : ''}`;
  try {
    renderCennik(await api(url));
  } catch (err) {
    el('cennik-info').classList.add('hidden');
    el('cennik-tbody').innerHTML = '';
    const brak = el('cennik-brak');
    brak.textContent = err.message || 'Błąd';
    brak.classList.remove('hidden');
  }
}

function renderCennik(d) {
  const SYM = { PLN: 'zł', EUR: '€', RON: 'lei' };
  el('cennik-waga').value = d.waga;   // waga rozliczeniowa z GT (gab. karton DHL), edytowalna
  const wagaOpis = !d.wagaZnana ? 'brak wymiarów w GT — domyślna, popraw ręcznie'
    : d.kartonWlasny ? 'karton własny — gab. zwykła z GT'
    : 'auto z GT (gab. karton DHL)';
  const trybOpis = d.tryb === 'kotwica'
    ? ` · tryb <strong>Kotwica DE</strong> (FR/IT/ES/NL → zysk Amazon DE + ${fmtCennik(d.bufor, 0)} zł bufor)`
    : '';
  const docinanieOpis = d.docinanieAktywne ? ' · <strong>docięcie</strong>: cały cennik DHL −1 próg' : '';
  el('cennik-info').innerHTML =
    `<strong>${d.sku}</strong> — ${d.nazwa || ''} · koszt zakupu <strong>${fmtCennik(d.koszt)} zł</strong>${kosztZestawuOpis(d)} · waga rozliczeniowa <strong>${fmtCennik(d.waga, 2)} kg</strong> <span class="opis">(${wagaOpis})</span>${trybOpis}${docinanieOpis}`;
  el('cennik-info').classList.remove('hidden');
  const tbody = el('cennik-tbody'); tbody.innerHTML = '';
  for (const r of d.rynki) {
    const tr = document.createElement('tr');
    const ety = r.nazwa + (r.kraj && r.kraj !== 'PL' ? ' · ' + r.kraj : '') + (r.kotwica ? ' ⚓' : '');
    if (r.blad) {
      tr.innerHTML = `<td><strong>${ety}</strong></td><td colspan="4" class="opis">${r.blad}</td>`;
    } else {
      const sym = SYM[r.waluta] || r.waluta;
      // Allegro i Amazon DE: cena edytowalna (ręczna kotwica) - [−] cena [+]. Reszta: ta sama siatka,
      // puste sloty po bokach, żeby wszystkie ceny stały w jednej linii (wyrównanie kolumny).
      const cenaCell = CENNIK_EDYT.includes(r.nazwa)
        ? `<span class="cennik-cena-box">` +
          `<button type="button" class="cennik-step" data-step="-1" data-rynek="${r.nazwa}" aria-label="Taniej o 1">−</button>` +
          `<span class="cennik-cena-val"><input type="number" step="any" min="0" class="cennik-cena" data-rynek="${r.nazwa}" value="${(+r.cena).toFixed(2)}" aria-label="Cena ${r.nazwa}"><span class="cennik-cena-sym">${sym}</span></span>` +
          `<button type="button" class="cennik-step" data-step="1" data-rynek="${r.nazwa}" aria-label="Drożej o 1">+</button>` +
          `</span>`
        : `<span class="cennik-cena-box"><span class="cennik-cena-val"><strong>${fmtCennik(r.cena)}</strong><span class="cennik-cena-sym">${sym}</span></span></span>`;
      let kolor = r.status === 'warn' ? '#8a5a00' : r.status === 'bad' ? '#a11d1d' : '#127a3e';
      let txt = r.status === 'warn' ? 'podbite do progu' : 'OK';
      if (r.reczna) { kolor = '#2563eb'; txt = 'ręczna ✎'; }
      else if (r.dopasowane) { kolor = '#5b6676'; txt = 'dopasowane'; }
      tr.innerHTML =
        `<td><strong>${ety}</strong></td>` +
        `<td style="text-align:right">${cenaCell}</td>` +
        `<td style="text-align:right">${fmtCennik(r.zysk)} zł</td>` +
        `<td style="text-align:right">${fmtCennik(r.marza, 1)}%</td>` +
        `<td style="color:${kolor};font-weight:600">${txt}</td>`;
    }
    tbody.appendChild(tr);
  }
  // wpisanie/kliknięcie ceny na Allegro/Amazon DE -> ta cena jest kotwicą, reszta łapie jej zysk netto
  const ustawReczna = (nazwa, cena) => { if (cena > 0) { cennikAnchor = { nazwa, cena: +cena.toFixed(2) }; pobierzCennik(true); } };
  tbody.querySelectorAll('.cennik-cena').forEach((inp) => {
    inp.addEventListener('focus', () => inp.select());                               // klik = od razu nadpisujesz
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } }); // Enter zatwierdza
    inp.addEventListener('change', () => ustawReczna(inp.dataset.rynek, +inp.value));
  });
  tbody.querySelectorAll('.cennik-step').forEach((btn) => {                          // − taniej / + drożej o 1
    btn.addEventListener('click', () => {
      const inp = btn.parentElement.querySelector('.cennik-cena');
      ustawReczna(btn.dataset.rynek, Math.max(0, (+inp.value || 0) + Number(btn.dataset.step)));
    });
  });
  el('cennik-baza').hidden = !cennikAnchor;   // "Wróć do bazy" tylko przy aktywnej ręcznej cenie
  el('cennik-brak').classList.add('hidden');
}

function odswiezCennik() {
  el('form-cennik').addEventListener('submit', (e) => { e.preventDefault(); cennikAnchor = null; pobierzCennik(false); }); // nowe SKU -> waga z GT, czyść ręczną cenę
  el('cennik-waga').addEventListener('change', () => { if (el('cennik-sku').value.trim()) pobierzCennik(true); }); // ręczna korekta wagi
  el('cennik-tryb').addEventListener('change', () => {
    el('cennik-bufor').hidden = el('cennik-tryb').value !== 'kotwica'; // bufor tylko przy kotwicy
    cennikAnchor = null;                                               // zmiana trybu = powrót do wyceny z kosztu
    if (el('cennik-sku').value.trim()) pobierzCennik(true);
  });
  el('cennik-bufor').addEventListener('change', () => { if (el('cennik-sku').value.trim()) pobierzCennik(true); });
  el('cennik-docinanie').addEventListener('change', () => { if (el('cennik-sku').value.trim()) pobierzCennik(true); }); // docinanie
  el('cennik-baza').addEventListener('click', () => { cennikAnchor = null; if (el('cennik-sku').value.trim()) pobierzCennik(true); }); // wróć do bazy
  setTimeout(() => el('cennik-sku').focus(), 50);
}

// === KARTONY (zakladka tylko dla admina) ===

// Waga gabarytowa kartonu [kg] - podglad w tabeli. Wzor jak w backendzie (config/kartony):
// objetosc / 4000, minimum 0,01. Display-only; autorytatywne liczenie jest po stronie serwera.
function wagaKartonu(k) {
  return Math.max((k.wysokosc * k.szerokosc * k.dlugosc) / 4000, 0.01).toFixed(2).replace('.', ',');
}

async function odswiezKartony() {
  try { renderujKartony(await api('/api/kartony')); }
  catch (err) { pokazKomunikat(err.message, 'blad'); }
}

async function zapiszKarton(id, patch) {
  try {
    await api(`/api/kartony/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    odswiezKartony();
  } catch (err) { pokazKomunikat(err.message, 'blad'); }
}

async function usunKarton(k) {
  if (!confirm(`Usunąć karton „${k.kod}”?`)) return;
  try {
    await api(`/api/kartony/${k.id}`, { method: 'DELETE' });
    pokazKomunikat(`Usunięto karton ${k.kod}`, 'ok');
    odswiezKartony();
  } catch (err) { pokazKomunikat(err.message, 'blad'); }
}

// Wiersz w trybie EDYCJI: kod + 3 wymiary + Zapisz/Anuluj. Osobny tryb (a nie zawsze-edytowalny),
// zeby lista ~32 kartonow zostala skanowalna. Reuzywa przyciskUser (generyczny builder przyciskow).
function edytujWierszKartonu(tr, k) {
  tr.draggable = false;   // podczas edycji wiersza nie przeciagamy
  tr.innerHTML = `
    <td style="text-align:center;color:#ccc">⠿</td>
    <td><input type="text" class="kart-e-kod" value="${k.kod}" style="width:7em"></td>
    <td>
      <input type="number" class="kart-e-wys" value="${k.wysokosc}" min="0" step="any" style="width:4.5em"> ×
      <input type="number" class="kart-e-szer" value="${k.szerokosc}" min="0" step="any" style="width:4.5em"> ×
      <input type="number" class="kart-e-dl" value="${k.dlugosc}" min="0" step="any" style="width:4.5em">
    </td>
    <td colspan="2" class="opis">cm (wys × szer × dł)</td>
    <td></td>`;
  const akc = tr.lastElementChild;
  akc.appendChild(przyciskUser('Zapisz', 'btn-small btn-primary', () => {
    zapiszKarton(k.id, {
      kod: tr.querySelector('.kart-e-kod').value.trim(),
      wysokosc: tr.querySelector('.kart-e-wys').value,
      szerokosc: tr.querySelector('.kart-e-szer').value,
      dlugosc: tr.querySelector('.kart-e-dl').value,
    });
  }));
  akc.appendChild(przyciskUser('Anuluj', 'btn-small', odswiezKartony));
}

let kartonDragId = null;

function renderujKartony(lista) {
  const tbody = el('kartony-tbody'); tbody.innerHTML = '';
  el('kartony-brak').classList.toggle('hidden', lista.length > 0);
  for (const k of lista) {
    const tr = document.createElement('tr');
    tr.dataset.id = k.id;
    tr.dataset.aktywny = k.aktywny ? '1' : '0';
    tr.draggable = true;
    if (!k.aktywny) tr.style.opacity = '0.5';
    tr.innerHTML = `<td class="kart-uchwyt" title="Przeciągnij, aby zmienić kolejność" style="cursor:grab;color:#999;text-align:center;user-select:none">⠿</td>
      <td><strong>${k.kod}</strong></td>
      <td>${k.wysokosc} × ${k.szerokosc} × ${k.dlugosc}</td>
      <td>${wagaKartonu(k)} kg</td>
      <td>${k.aktywny ? 'aktywny' : 'wyłączony'}</td>
      <td></td>`;
    const akc = tr.lastElementChild;
    akc.appendChild(przyciskUser('Edytuj', 'btn-small', () => edytujWierszKartonu(tr, k)));
    akc.appendChild(przyciskUser(k.aktywny ? 'Wyłącz' : 'Włącz', k.aktywny ? 'btn-small btn-danger' : 'btn-small', () => zapiszKarton(k.id, { aktywny: k.aktywny ? 0 : 1 })));
    akc.appendChild(przyciskUser('Usuń', 'btn-small btn-danger', () => usunKarton(k)));
    wiazDnDKartonu(tr);
    tbody.appendChild(tr);
  }
}

// Drag&drop wiersza: przeciagnij karton w inne miejsce listy. Po upuszczeniu zapisujemy NOWA
// kolejnosc id (PUT /api/kartony/kolejnosc) i odswiezamy. Sluzy do wsuniecia nowego kartonu
// (dodawany na koniec) miedzy podobne. Kolejnosc jest tez remisem przy rownej objetosci (dobor).
function wiazDnDKartonu(tr) {
  tr.addEventListener('dragstart', (e) => {
    kartonDragId = Number(tr.dataset.id);
    e.dataTransfer.effectAllowed = 'move';
    tr.style.opacity = '0.35';
  });
  tr.addEventListener('dragend', () => {
    tr.style.opacity = tr.dataset.aktywny === '0' ? '0.5' : '';
    kartonDragId = null;
  });
  tr.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
  tr.addEventListener('drop', (e) => {
    e.preventDefault();
    const doId = Number(tr.dataset.id);
    if (!kartonDragId || kartonDragId === doId) return;
    przeniesKarton(kartonDragId, doId);
  });
}

function przeniesKarton(zId, doId) {
  const tbody = el('kartony-tbody');
  const src = tbody.querySelector(`tr[data-id="${zId}"]`);
  const tgt = tbody.querySelector(`tr[data-id="${doId}"]`);
  if (!src || !tgt) return;
  const rows = [...tbody.children];
  // wstaw przed/za targetem zaleznie od kierunku - naturalne zachowanie przeciagania
  if (rows.indexOf(src) < rows.indexOf(tgt)) tgt.after(src); else tgt.before(src);
  zapiszKolejnosc([...tbody.children].map((r) => Number(r.dataset.id)));
}

async function zapiszKolejnosc(idy) {
  try {
    await api('/api/kartony/kolejnosc', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kolejnosc: idy }) });
    odswiezKartony();
  } catch (err) { pokazKomunikat(err.message, 'blad'); odswiezKartony(); }
}

el('form-nowy-karton').addEventListener('submit', async (e) => {
  e.preventDefault();
  const kod = el('nowy-karton-kod').value.trim();
  if (!kod) return;
  try {
    await api('/api/kartony', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kod,
        wysokosc: el('nowy-karton-wys').value,
        szerokosc: el('nowy-karton-szer').value,
        dlugosc: el('nowy-karton-dl').value,
      }),
    });
    el('form-nowy-karton').reset();
    pokazKomunikat(`Dodano karton ${kod}`, 'ok');
    odswiezKartony();
  } catch (err) { pokazKomunikat(err.message, 'blad'); }
});

// === LOKALIZACJE ===

// Slowniki (typy, przeznaczenia, statusy) przychodza z backendu i sa cache'owane na czas
// zycia strony. Front ich nie powtarza u siebie - inaczej dopisanie przeznaczenia w
// services/lokalizacje-model.js wymagaloby pamietania o drugim pliku, w innym jezyku.
let slownikiLok = null;
async function slowniki() {
  if (!slownikiLok) slownikiLok = await api('/api/lokalizacje/slowniki');
  return slownikiLok;
}

async function odswiezLokalizacje() {
  const magazyn = el('lok-magazyn').value;
  const q = el('lok-q').value.trim();
  const params = new URLSearchParams();
  if (magazyn) params.set('magazyn', magazyn);
  if (q) params.set('q', q);

  try {
    await slowniki();
    renderujLokalizacje(await api(`/api/lokalizacje?${params}`));
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

const MAGAZYNY_LOK = ['K4', 'K4G'];

// Staly, widoczny dropdown typu w kolumnie Typ - zmiana = PUT {typ} (reczne nadpisanie
// reguly). Kolor selecta odzwierciedla wybrany typ. Zapis w miejscu (bez przeladowania
// calej listy), z revertem przy bledzie.
function budujSelectTypu(l) {
  const sel = document.createElement('select');
  const koloruj = () => { sel.className = `lok-typ-select${sel.value ? ` lok-typ-${sel.value}` : ''}`; };
  for (const t of slownikiLok.typy) {
    const o = document.createElement('option');
    o.value = t; o.textContent = t;
    if (t === l.typ) o.selected = true;
    sel.appendChild(o);
  }
  koloruj();
  sel.title = 'Zmień typ lokalizacji';

  let obecny = l.typ;
  sel.addEventListener('change', async () => {
    if (sel.value === obecny) return;
    sel.disabled = true;
    try {
      await api(`/api/lokalizacje/${l.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ typ: sel.value }),
      });
      obecny = sel.value; l.typ = sel.value;
      koloruj();
      pokazKomunikat(`Typ ${l.kod} zmieniony na „${sel.value}".`, 'ok');
    } catch (err) {
      sel.value = obecny; koloruj();
      pokazKomunikat(err.message, 'blad');
    } finally {
      sel.disabled = false;
    }
  });
  return sel;
}

// Dropdown przeznaczenia - po co ten slot jest (towar / kartony / strefa przyjec / inne).
// To NIE jest blokada: na strefie przyjec wolno polozyc biezaca dostawe i backend tego nie
// odrzuca. Przeznaczenie wycina slot wylacznie z rachunku "ile mam wolnego miejsca na towar",
// bo pusta strefa przyjec nie jest wolnym miejscem - jest pusta strefa przyjec.
function budujSelectPrzeznaczenia(l, poZmianie) {
  const sel = document.createElement('select');
  sel.className = 'lok-mag-select';
  for (const p of slownikiLok.przeznaczenia) {
    const o = document.createElement('option');
    o.value = p.kod; o.textContent = p.nazwa;
    if (p.kod === (l.przeznaczenie || 'towar')) o.selected = true;
    sel.appendChild(o);
  }
  sel.title = 'Do czego sluzy ta lokalizacja (nie blokuje odkladania towaru)';

  let obecne = l.przeznaczenie || 'towar';
  sel.addEventListener('change', async () => {
    if (sel.value === obecne) return;
    sel.disabled = true;
    try {
      await api(`/api/lokalizacje/${l.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ przeznaczenie: sel.value }),
      });
      obecne = sel.value; l.przeznaczenie = sel.value;
      pokazKomunikat(`${l.kod}: przeznaczenie „${sel.selectedOptions[0].textContent}".`, 'ok');
      if (poZmianie) poZmianie();
    } catch (err) {
      sel.value = obecne;
      pokazKomunikat(err.message, 'blad');
    } finally {
      sel.disabled = false;
    }
  });
  return sel;
}

// Dropdown magazynu w kolumnie Magazyn - zmiana = PUT {magazyn}. Sluzy do poprawiania
// pomylki przy zakladaniu (K4 zamiast K4G); backend odrzuca zmiane, gdy lokalizacja ma
// przypisany towar. Zapis w miejscu, revert przy bledzie - jak przy typie.
function budujSelectMagazynu(l) {
  const sel = document.createElement('select');
  sel.className = 'lok-mag-select';
  for (const m of MAGAZYNY_LOK) {
    const o = document.createElement('option');
    o.value = m; o.textContent = m;
    if (m === l.magazyn) o.selected = true;
    sel.appendChild(o);
  }
  sel.title = 'Zmień magazyn lokalizacji (tylko gdy jest pusta)';

  let obecny = l.magazyn;
  sel.addEventListener('change', async () => {
    if (sel.value === obecny) return;
    sel.disabled = true;
    try {
      const zapisana = await api(`/api/lokalizacje/${l.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ magazyn: sel.value }),
      });
      obecny = sel.value; l.magazyn = sel.value;
      pokazKomunikat(`Magazyn ${l.kod} zmieniony na ${sel.value}.`, 'ok');
      // magazyn wspoltworzy typ (K4G -> zawsze paleta), wiec lista musi sie przerysowac
      odswiezLokalizacje();
      return zapisana;
    } catch (err) {
      sel.value = obecny;
      pokazKomunikat(err.message, 'blad');
    } finally {
      sel.disabled = false;
    }
  });
  return sel;
}

function renderujLokalizacje(lista) {
  const tbody = el('lok-tbody');
  tbody.innerHTML = '';
  el('lok-brak').classList.toggle('hidden', lista.length > 0);

  for (const l of lista) {
    const tr = document.createElement('tr');
    const alejkaStr = l.alejka ? `${l.alejka}${l.strona ?? ''}` : '–';
    tr.innerHTML = `
      <td><strong>${l.kod}</strong></td>
      <td></td>
      <td></td>
      <td></td>
      <td>${l.hala ?? '–'}</td>
      <td>${alejkaStr}</td>
      <td>${l.aktywna ? 'tak' : 'nie'}</td>
      <td></td>
    `;
    const akcje = tr.lastElementChild;

    // Magazyn, typ i przeznaczenie = stale, widoczne dropdowny (kazda z tych rzeczy bywa
    // do poprawienia, a wejscie w tryb edycji dla jednego pola bylo by drozsze niz zysk)
    tr.children[1].appendChild(budujSelectMagazynu(l));
    tr.children[2].appendChild(budujSelectTypu(l));
    tr.children[3].appendChild(budujSelectPrzeznaczenia(l));

    const btnZawartosc = document.createElement('button');
    btnZawartosc.type = 'button';
    btnZawartosc.className = 'btn btn-small';
    btnZawartosc.textContent = 'Zawartość';
    btnZawartosc.addEventListener('click', () => przelaczZawartosc(l, tr));
    akcje.appendChild(btnZawartosc);

    const btnAktywnosc = document.createElement('button');
    btnAktywnosc.type = 'button';
    btnAktywnosc.className = 'btn btn-small';
    btnAktywnosc.textContent = l.aktywna ? 'Dezaktywuj' : 'Aktywuj';
    btnAktywnosc.addEventListener('click', async () => {
      btnAktywnosc.disabled = true;
      try {
        await api(`/api/lokalizacje/${l.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ aktywna: l.aktywna ? 0 : 1 }),
        });
        odswiezLokalizacje();
      } catch (err) {
        pokazKomunikat(err.message, 'blad');
        btnAktywnosc.disabled = false;
      }
    });
    akcje.appendChild(btnAktywnosc);

    const btnUsun = document.createElement('button');
    btnUsun.type = 'button';
    btnUsun.className = 'btn btn-small';
    btnUsun.textContent = 'Usuń';
    btnUsun.addEventListener('click', async () => {
      if (!confirm(`Usunąć lokalizację ${l.kod}?`)) return;
      try {
        await api(`/api/lokalizacje/${l.id}`, { method: 'DELETE' });
        pokazKomunikat(`Lokalizacja ${l.kod} usunięta.`, 'ok');
        odswiezLokalizacje();
      } catch (err) {
        pokazKomunikat(err.message, 'blad');
      }
    });
    akcje.appendChild(btnUsun);

    tbody.appendChild(tr);
  }
}

async function przelaczZawartosc(lokalizacja, tr) {
  const istniejacy = tr.nextElementSibling;
  if (istniejacy?.classList.contains('wiersz-zawartosc')) {
    istniejacy.remove();
    return;
  }
  document.querySelectorAll('.wiersz-zawartosc').forEach((w) => w.remove());

  let dane;
  try {
    dane = await api(`/api/lokalizacje/${lokalizacja.id}`);
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
    return;
  }

  const wiersz = document.createElement('tr');
  wiersz.className = 'wiersz-zawartosc';
  const td = document.createElement('td');
  td.colSpan = 8;

  if (dane.zawartosc.length === 0) {
    td.innerHTML = '<p class="hint">Lokalizacja jest pusta.</p>';
  } else {
    td.innerHTML = `<table class="tabela tabela-zagniezdzona">
      <thead><tr><th>Symbol</th><th>Nazwa</th><th>Ilość</th></tr></thead>
      <tbody>${dane.zawartosc.map((z) => `
        <tr><td>${z.artykul_symbol}</td><td>${z.artykul_nazwa}</td><td>${z.ilosc}</td></tr>
      `).join('')}</tbody>
    </table>`;
  }

  wiersz.appendChild(td);
  tr.after(wiersz);
}

el('btn-lok-odswiez').addEventListener('click', odswiezLokalizacje);
el('lok-magazyn').addEventListener('change', odswiezLokalizacje);
el('lok-q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') odswiezLokalizacje();
});

el('form-nowa-lokalizacja').addEventListener('submit', async (e) => {
  e.preventDefault();
  const kod = el('nowa-lok-kod').value.trim();
  const magazyn = el('nowa-lok-magazyn').value;
  if (!kod) return;
  try {
    await api('/api/lokalizacje', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kod, magazyn }),
    });
    el('nowa-lok-kod').value = '';
    pokazKomunikat(`Lokalizacja ${kod} dodana.`, 'ok');
    odswiezLokalizacje();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
});

// --- import zbiorczy lokalizacji (wklejona kolumna kodow) ---

// Buduje payload {lokalizacje:[{kod,magazyn}]} z tekstu (jedna linia = jeden kod)
function importBudujPayload() {
  const magazyn = el('import-magazyn').value;
  const kody = el('import-tekst').value
    .split('\n')
    .map((w) => w.trim())
    .filter((w) => w.length > 0);
  return { lokalizacje: kody.map((kod) => ({ kod, magazyn })) };
}

// Importuj aktywne dopiero po udanym podgladzie; kazda zmiana tekstu/magazynu
// wymusza ponowny podglad (zeby nie zapisac czegos innego niz zobaczyl user)
function importResetuj() {
  el('btn-import-wykonaj').disabled = true;
  el('import-wynik').classList.add('hidden');
}
el('import-tekst').addEventListener('input', importResetuj);
el('import-magazyn').addEventListener('change', importResetuj);

el('btn-import-podglad').addEventListener('click', async () => {
  const payload = importBudujPayload();
  if (payload.lokalizacje.length === 0) {
    pokazKomunikatEl('import-wynik', 'Wklej najpierw kody lokalizacji.', 'blad');
    el('import-wynik').classList.remove('hidden');
    return;
  }
  try {
    const w = await api('/api/lokalizacje/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, podglad: true }),
    });
    const czesci = [`Do dodania: ${w.do_dodania}`, `pominięte (już są): ${w.pominiete}`];
    if (w.bledy.length) czesci.push(`błędne: ${w.bledy.length}`);
    let tekst = czesci.join(' · ');
    if (w.typy && Object.keys(w.typy).length) {
      tekst += '\ntypy: ' + Object.entries(w.typy).map(([t, n]) => `${t} ${n}`).join(', ');
    }
    if (w.bledy.length) {
      tekst += '\n' + w.bledy.slice(0, 8).map((b) => `• ${b.kod || '(pusty)'} — ${b.powod}`).join('\n');
    }
    pokazKomunikatEl('import-wynik', tekst, w.do_dodania > 0 ? 'ok' : 'info');
    el('import-wynik').style.whiteSpace = 'pre-line';
    el('import-wynik').classList.remove('hidden');
    el('btn-import-wykonaj').disabled = w.do_dodania === 0;
  } catch (err) {
    pokazKomunikatEl('import-wynik', err.message, 'blad');
    el('import-wynik').classList.remove('hidden');
  }
});

el('btn-import-wykonaj').addEventListener('click', async () => {
  const payload = importBudujPayload();
  el('btn-import-wykonaj').disabled = true;
  try {
    const w = await api('/api/lokalizacje/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    pokazKomunikat(`Import: dodano ${w.dodane}, pominięto ${w.pominiete}${w.bledy.length ? `, błędnych ${w.bledy.length}` : ''}.`, 'ok');
    el('import-tekst').value = '';
    el('import-wynik').classList.add('hidden');
    odswiezLokalizacje();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
    el('btn-import-wykonaj').disabled = false;
  }
});

// === WOLNE MIEJSCA (przeglad zajetosci) ===
//
// Ekran odpowiada na pytanie "gdzie moge to polozyc". Statusy liczy backend
// (services/zajetosc-model.js) - front tylko filtruje gotowy zbior i pozwala go oznaczac.
// Caly zbior (~2 tys. wierszy) siedzi w pamieci, bo przelaczanie zakladek i regalow ma byc
// natychmiastowe, a jedno pytanie do GT na wejscie wystarcza.

let zajDane = null;                   // { pozycje, podsumowanie } z ostatniego pobrania
let zajStatus = '';                   // aktywna zakladka statusu ('' = wszystkie)
let zajPodsumowanieStale = false;     // oznaczono przeznaczenie -> kafle sa sprzed zmiany
let zajGrupaZadana = null;            // rodzaj miejsca wybrany kaflem (z pulpitu albo z ekranu)
const zajZaznaczone = new Set();      // id lokalizacji zaznaczonych do oznaczenia hurtem

const ZAJ_WARIANT = {                 // kolor znacznika statusu (klasy .badge-*)
  zajeta: 'neutral', pusta_polka: 'info', tylko_gt: 'warn', wolna: 'ok', nietknieta: 'ok',
};

function zajOpisStatusu(kod) {
  return (slownikiLok?.statusy ?? []).find((s) => s.kod === kod) ?? { kod, nazwa: kod, opis: '' };
}

// Czy wiersz nalezy do aktywnej zakladki. Zakladka pokazuje statusy ze swojego `obejmuje`
// (z backendu) - "Wolne" obejmuje takze "nigdy nietkniete", zeby liczba na kaflu i lista pod
// nia znaczyly to samo. Pusty `zajStatus` = zakladka "Wszystkie".
function zajStatusPasuje(status) {
  if (!zajStatus) return true;
  const def = zajOpisStatusu(zajStatus);
  return (def.obejmuje ?? [def.kod]).includes(status);
}

async function odswiezZajetosc() {
  el('zaj-czas').textContent = 'Liczę zajętość (pytam też GT o pola lokalizacyjne)...';
  try {
    await slowniki();
    zajDane = await api('/api/lokalizacje/zajetosc');
    zajZaznaczone.clear();
    zajPodsumowanieStale = false;
    el('zaj-czas').textContent = `Stan na ${new Date().toLocaleTimeString('pl')} · `
      + `${zajDane.pozycje.length} aktywnych lokalizacji`;
    zajWypelnijFiltry();
    renderujZajetosc();
  } catch (err) {
    zajDane = null;
    el('zaj-tbody').innerHTML = '';
    el('zaj-kafle').innerHTML = '';
    el('zaj-zakladki').innerHTML = '';
    el('zaj-czas').textContent = '';
    pokazKomunikat(err.message, 'blad');
  }
}

// Regaly, poziomy i przeznaczenia do selectow - z DANYCH, nie z listy w kodzie: regaly bywaja
// dokladane, a poziom zalezy od rodzaju regalu (P1-P6 na polkach, brak na paletach).
function zajWypelnijFiltry() {
  const regaly = [...new Set(zajDane.pozycje.map((p) => p.regal).filter(Boolean))].sort();
  const poziomy = [...new Set(zajDane.pozycje.map((p) => p.poziom).filter((x) => x != null))].sort((a, b) => a - b);

  const ustaw = (id, opcje, etykietaPusta) => {
    const sel = el(id);
    const wybrane = sel.value;
    sel.innerHTML = `<option value="">${etykietaPusta}</option>`
      + opcje.map((o) => `<option value="${o.wartosc}">${o.nazwa}</option>`).join('');
    sel.value = wybrane;                       // filtr przezywa odswiezenie
  };

  ustaw('zaj-grupa', (zajDane.wolne_grupy ?? []).map((g) => ({ wartosc: g.kod, nazwa: g.nazwa })),
    'Każdy rodzaj miejsca');
  // rodzaj wybrany kaflem (takze tym z pulpitu) wchodzi dopiero teraz - select musial istniec
  if (zajGrupaZadana) {
    el('zaj-grupa').value = zajGrupaZadana;
    zajStatus = 'wolna';
    zajGrupaZadana = null;
  }
  ustaw('zaj-regal', regaly.map((r) => ({ wartosc: r, nazwa: `Regał ${r}` })), 'Wszystkie regały');
  ustaw('zaj-poziom', poziomy.map((p) => ({ wartosc: p, nazwa: `Poziom P${p}` })), 'Wszystkie poziomy');
  ustaw('zaj-przeznaczenie', slownikiLok.przeznaczenia.map((p) => ({ wartosc: p.kod, nazwa: p.nazwa })), 'Każde przeznaczenie');

  // Wybor w pasku zaznaczenia tez ma przezyc odswiezenie - oznaczanie strefy to seria
  // zmian pod rzad, a kazda konczy sie przeliczeniem listy.
  const selZazn = el('zaj-zazn-przeznaczenie');
  const wybraneZazn = selZazn.value;
  selZazn.innerHTML = slownikiLok.przeznaczenia.map((p) => `<option value="${p.kod}">${p.nazwa}</option>`).join('');
  if (wybraneZazn) selZazn.value = wybraneZazn;
}

// Filtry poza statusem - na tym zbiorze liczymy liczniki zakladek, zeby zakladka pokazywala
// "ile tego jest TUTAJ", a nie w calym magazynie.
function zajFiltrujBezStatusu() {
  if (!zajDane) return [];
  const magazyn = el('zaj-magazyn').value;
  const grupa = el('zaj-grupa').value;
  const regal = el('zaj-regal').value;
  const poziom = el('zaj-poziom').value;
  const przezn = el('zaj-przeznaczenie').value;
  const q = el('zaj-q').value.trim().toUpperCase();

  return zajDane.pozycje.filter((p) => {
    if (magazyn && p.magazyn !== magazyn) return false;
    if (grupa && p.grupa !== grupa) return false;
    if (regal && p.regal !== regal) return false;
    if (poziom && String(p.poziom) !== poziom) return false;
    if (przezn && (p.przeznaczenie || 'towar') !== przezn) return false;
    if (q) {
      const wKodzie = p.kod.toUpperCase().includes(q);
      const wTowarach = [...p.towary, ...p.gt].some((t) =>
        String(t.artykul_symbol ?? t.symbol ?? '').toUpperCase().includes(q)
        || String(t.artykul_nazwa ?? t.nazwa ?? '').toUpperCase().includes(q));
      if (!wKodzie && !wTowarach) return false;
    }
    return true;
  });
}

function renderujZajetosc() {
  if (!zajDane) return;
  const widoczneBezStatusu = zajFiltrujBezStatusu();
  const widoczne = widoczneBezStatusu.filter((p) => zajStatusPasuje(p.status));

  zajRenderKafle();
  zajRenderZakladki(widoczneBezStatusu);
  zajRenderTabele(widoczne);
  zajRenderZaznaczenie();
}

// Kafle = wolne miejsce w rozbiciu na RODZAJE (K4 Góra / K4 półka / K4), bo "ile mam wolnego"
// bez tego rozbicia nie mowi, czy zmiesci sie paleta. Te same trzy liczby stoja na pulpicie -
// jeden model (zajetosc-model.podsumujWolne), wiec nie maja jak sie rozjechac.
// Klikniecie kafla filtruje tabele do tego rodzaju i pokazuje wolne; ile z nich jest "nigdy
// nietknietych", widac w podpisie i w zakladce obok.
function zajRenderKafle() {
  const cont = el('zaj-kafle');
  cont.innerHTML = '';
  for (const g of zajDane.wolne_grupy ?? []) {
    cont.appendChild(kafelWolnegoMiejsca(g, () => {
      el('zaj-grupa').value = g.kod;
      el('zaj-magazyn').value = '';
      zajStatus = 'wolna';
      renderujZajetosc();
    }));
  }
  if (zajPodsumowanieStale) {
    cont.insertAdjacentHTML('beforeend',
      '<div class="kafel kafel-amber"><div class="kafel-etykieta">Podsumowanie sprzed zmiany'
      + ' przeznaczenia</div><div class="kafel-podpis">Kliknij „Odśwież", żeby przeliczyć.</div></div>');
  }
}

function zajRenderZakladki(zbior) {
  const cont = el('zaj-zakladki');
  cont.innerHTML = '';
  const pozycje = [{ kod: '', nazwa: 'Wszystkie', opis: 'Wszystkie aktywne lokalizacje po filtrach' },
    ...(slownikiLok.statusy ?? [])];

  for (const s of pozycje) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'podzakladka' + (zajStatus === s.kod ? ' aktywna' : '');
    const ile = s.kod ? zbior.filter((p) => (s.obejmuje ?? [s.kod]).includes(p.status)).length : zbior.length;
    btn.textContent = `${s.nazwa} (${ile})`;
    btn.title = s.opis;
    btn.addEventListener('click', () => { zajStatus = s.kod; renderujZajetosc(); });
    cont.appendChild(btn);
  }
}

function zajRenderTabele(widoczne) {
  const tbody = el('zaj-tbody');
  tbody.innerHTML = '';
  el('zaj-brak').classList.toggle('hidden', widoczne.length > 0);
  el('zaj-zazn-wszystkie').checked = widoczne.length > 0 && widoczne.every((p) => zajZaznaczone.has(p.id));

  // Limit rysowania: przy "Wszystkie" bez filtrow to ponad 2 tys. wierszy z selectami w kazdym.
  // Pokazujemy pierwsze LIMIT i mowimy wprost, ze reszta czeka na filtr - to szybsze niz
  // paginacja, a ekran i tak sluzy do pracy na wycinku (regal, poziom, status).
  const LIMIT = 300;
  const rysowane = widoczne.slice(0, LIMIT);

  // Sloty poza analiza (kartony, strefa przyjec) zostaja NA LISCIE - inaczej nie dalo by sie
  // ich odtagowac - ale sa wyraznie oznaczone, zeby nikt nie szukal roznicy miedzy licznikiem
  // zakladki (wszystko, co widac) a kaflem (tylko sloty na towar).
  const magazynowe = new Set(slownikiLok.przeznaczenia.filter((x) => x.liczDoWolnych).map((x) => x.kod));

  for (const p of rysowane) {
    const tr = document.createElement('tr');
    const opis = zajOpisStatusu(p.status);
    const poza = !magazynowe.has(p.przeznaczenie || 'towar');
    if (poza) tr.classList.add('zaj-poza');
    tr.innerHTML = `
      <td></td>
      <td><strong>${p.kod}</strong></td>
      <td>${p.magazyn}</td>
      <td><span class="lok-typ lok-typ-${p.typ}">${p.typ}</span></td>
      <td></td>
      <td><span class="badge badge-${ZAJ_WARIANT[p.status] ?? 'neutral'}" title="${opis.opis}">${opis.nazwa}</span>`
      + (poza ? ' <span class="badge badge-neutral" title="Nie liczy się do wolnego miejsca na towar">poza analizą</span>' : '')
      + `</td>
      <td>${zajOpisZawartosci(p)}</td>
      <td></td>
    `;

    const zazn = document.createElement('input');
    zazn.type = 'checkbox';
    zazn.checked = zajZaznaczone.has(p.id);
    zazn.addEventListener('change', () => {
      if (zazn.checked) zajZaznaczone.add(p.id); else zajZaznaczone.delete(p.id);
      zajRenderZaznaczenie();
    });
    tr.children[0].appendChild(zazn);

    // Zmiana przeznaczenia przesuwa slot do/z analizy, wiec kafle robia sie nieaktualne.
    // NIE przeladowujemy jednak calego przegladu: to kolejny przebieg po kartotece GT, a
    // oznaczanie strefy to zwykle seria zmian pod rzad. Kafle same mowia, ze sa nieswieze.
    tr.children[4].appendChild(budujSelectPrzeznaczenia(p, () => {
      zajPodsumowanieStale = true;
      renderujZajetosc();
    }));

    if (p.gt.length > 0) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-small';
      btn.textContent = 'Przypisz';
      btn.addEventListener('click', () => zajPrzelaczSzczegoly(p, tr));
      tr.lastElementChild.appendChild(btn);
    }
    tbody.appendChild(tr);
  }

  if (widoczne.length > LIMIT) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="8" class="hint">Pokazano ${LIMIT} z ${widoczne.length} — zawęź filtrem (magazyn, regał, poziom, status).</td>`;
    tbody.appendChild(tr);
  }
}

// Krotki opis "co tu leży": z WMS, gdy wie, a z GT, gdy to jedyne zrodlo.
function zajOpisZawartosci(p) {
  if (p.towary.length > 0) {
    const pierwszy = p.towary[0];
    const reszta = p.towary.length > 1 ? ` +${p.towary.length - 1}` : '';
    return `<span class="opis">${pierwszy.artykul_symbol} · ${pierwszy.ilosc} szt.${reszta}</span>`;
  }
  if (p.gt.length > 0) {
    const symbole = p.gt.slice(0, 3).map((t) => t.symbol).join(', ');
    const reszta = p.gt.length > 3 ? ` +${p.gt.length - 3}` : '';
    return `<span class="opis">wg GT: ${symbole}${reszta}</span>`;
  }
  return '<span class="hint">—</span>';
}

// Rozwiniecie wiersza "tylko GT": co GT widzi na tym miejscu i ile z tego nie ma jeszcze
// lokalizacji w WMS. Przypisanie idzie normalna sciezka LOK bez zrodla (POST /api/ruchy/lok) -
// backend sam pilnuje limitu "ilosc <= stan GT - suma WMS" i reguly 1 SKU = 1 lokalizacja na K4.
function zajPrzelaczSzczegoly(p, tr) {
  const istniejacy = tr.nextElementSibling;
  if (istniejacy?.classList.contains('wiersz-szczegoly')) { istniejacy.remove(); return; }
  document.querySelectorAll('#zaj-tbody .wiersz-szczegoly').forEach((w) => w.remove());

  const wiersz = document.createElement('tr');
  wiersz.className = 'wiersz-szczegoly';
  const td = document.createElement('td');
  td.colSpan = 8;

  const tabela = document.createElement('table');
  tabela.className = 'tabela tabela-zagniezdzona';
  tabela.innerHTML = '<thead><tr><th>Symbol</th><th>Nazwa</th><th>Stan GT</th>'
    + '<th>Nieprzypisane</th><th>Ile tutaj</th><th></th></tr></thead><tbody></tbody>';
  const tbody = tabela.querySelector('tbody');

  for (const t of p.gt) {
    const wt = document.createElement('tr');
    const ostrzezenie = t.zgodny_magazyn ? ''
      : ` <span class="badge badge-warn" title="Kod tej lokalizacji należy do ${p.magazyn}, a GT opisuje go w polu magazynu ${t.magazyn} — do sprawdzenia">pole ${t.magazyn}</span>`;
    wt.innerHTML = `<td><strong>${t.symbol}</strong>${ostrzezenie}</td><td>${t.nazwa}</td>`
      + `<td>${t.stan} (${t.magazyn})</td><td>${t.nieprzypisane}</td><td></td><td></td>`;

    const ilosc = document.createElement('input');
    ilosc.type = 'number';
    ilosc.min = '1';
    ilosc.value = t.nieprzypisane > 0 ? t.nieprzypisane : '';
    ilosc.style.width = '6rem';
    wt.children[4].appendChild(ilosc);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-small btn-primary';
    btn.textContent = 'Przypisz tutaj';
    btn.disabled = t.nieprzypisane <= 0;
    btn.title = t.nieprzypisane > 0 ? `Przypisz do ${p.kod}` : 'Cały stan GT jest już rozłożony w WMS';
    btn.addEventListener('click', () => zajPrzypisz(p, t, Number(ilosc.value), btn));
    wt.children[5].appendChild(btn);

    const btnKarta = document.createElement('button');
    btnKarta.type = 'button';
    btnKarta.className = 'btn btn-small';
    btnKarta.textContent = 'Karta';
    btnKarta.addEventListener('click', () =>
      otworzProduktPoSymbolu({ artykul_symbol: t.symbol, artykul_gt_id: t.artykul_gt_id }));
    wt.children[5].appendChild(btnKarta);

    tbody.appendChild(wt);
  }

  td.appendChild(tabela);
  wiersz.appendChild(td);
  tr.after(wiersz);
}

async function zajPrzypisz(p, t, ilosc, btn) {
  if (!Number.isFinite(ilosc) || ilosc <= 0) {
    pokazKomunikat('Podaj ilość większą od zera.', 'blad');
    return;
  }
  btn.disabled = true;
  try {
    const wynik = await api('/api/ruchy/lok', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artykul_gt_id: t.artykul_gt_id, artykul_symbol: t.symbol, artykul_nazwa: t.nazwa,
        artykul_ean: t.ean, lok_cel_id: p.id, ilosc, operator: operator(),
      }),
    });
    pokazKomunikat(wynik.status === 'ok'
      ? `${t.symbol}: ${ilosc} szt. przypisane do ${p.kod}.`
      : `Zapisano, oczekuje: ${wynik.blad_opis ?? ''}`, wynik.status === 'ok' ? 'ok' : 'info');
    odswiezZajetosc();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
    btn.disabled = false;
  }
}

function zajRenderZaznaczenie() {
  const pasek = el('zaj-zaznaczenie');
  pasek.classList.toggle('hidden', zajZaznaczone.size === 0);
  el('zaj-zazn-licznik').textContent = `Zaznaczono ${zajZaznaczone.size}`;
}

// Oznaczenie hurtem. Strefy to zwykle cale rzedy albo poziomy (kartony siedza na P5-P6),
// wiec klikanie ich po jednym gwarantowaloby, ze nikt tego nie otaguje do konca.
async function zajZapiszZaznaczenie() {
  const przeznaczenie = el('zaj-zazn-przeznaczenie').value;
  const ids = [...zajZaznaczone];
  if (ids.length === 0) return;
  const nazwa = slownikiLok.przeznaczenia.find((p) => p.kod === przeznaczenie)?.nazwa ?? przeznaczenie;
  if (!confirm(`Oznaczyć ${ids.length} lokalizacji jako „${nazwa}"?`)) return;

  el('btn-zaj-zazn-zapisz').disabled = true;
  try {
    const w = await api('/api/lokalizacje/przeznaczenie', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, przeznaczenie, operator: operator() }),
    });
    pokazKomunikat(`Zmieniono przeznaczenie: ${w.zmienionych} z ${ids.length}.`, 'ok');
    await odswiezZajetosc();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  } finally {
    el('btn-zaj-zazn-zapisz').disabled = false;
  }
}

el('btn-zaj-odswiez').addEventListener('click', odswiezZajetosc);
el('btn-zaj-zazn-zapisz').addEventListener('click', zajZapiszZaznaczenie);
el('btn-zaj-zazn-wyczysc').addEventListener('click', () => {
  zajZaznaczone.clear();
  renderujZajetosc();
});
el('zaj-zazn-wszystkie').addEventListener('change', (e) => {
  const widoczne = zajFiltrujBezStatusu().filter((p) => zajStatusPasuje(p.status));
  for (const p of widoczne) {
    if (e.target.checked) zajZaznaczone.add(p.id); else zajZaznaczone.delete(p.id);
  }
  renderujZajetosc();
});
for (const id of ['zaj-magazyn', 'zaj-grupa', 'zaj-regal', 'zaj-poziom', 'zaj-przeznaczenie']) {
  el(id).addEventListener('change', renderujZajetosc);
}
el('zaj-q').addEventListener('input', renderujZajetosc);

// === MM PANEL ===

function mmCzyWms(mag) {
  return mag === 'K4' || mag === 'K4G';
}

function mmParsujKierunek(val) {
  const [zrodlo, cel] = val.split(':');
  return { zrodlo, cel };
}

// Pola lokalizacji to combo (input + datalist) - przy dziesiatkach lokalizacji
// pozwala wpisywac i zawezac liste. Mapa kod->id per pole (do odczytu wybranego id).
const lokMapy = {};
// Mapa kod->stan (ilosc na lokalizacji zrodlowej) per pole - do "pozostanie na lokalizacji"
const lokStany = {};

function ustawDatalist(inputEl, opcje, czyscWartosc = true) {
  // opcje: [{id, kod, hint?, stan?}]. czyscWartosc=false przy typeahead (nie kasujemy
  // tego, co user wpisuje) - tylko odswiezamy podpowiedzi i mape kod->id.
  const dl = el(`${inputEl.id}-list`);
  dl.innerHTML = '';
  const mapa = new Map();
  const stany = new Map();
  for (const o of opcje) {
    mapa.set(o.kod, o.id);
    if (o.stan !== undefined) stany.set(o.kod, o.stan);
    const opt = document.createElement('option');
    opt.value = o.kod;
    if (o.hint) opt.label = `${o.kod} — ${o.hint}`;
    dl.appendChild(opt);
  }
  lokMapy[inputEl.id] = mapa;
  lokStany[inputEl.id] = stany;
  if (czyscWartosc) inputEl.value = '';
}

// Cache lokalizacji per magazyn (do podpowiedzi bez fetcha na kazdy znak). Rozgrzewany przy
// aktywacji pola (mmZaladujLokCache w mmZaladujLokCel) - dzieki temu filtr ponizej jest
// SYNCHRONICZNY, a natywny <datalist> od razu pokazuje dopasowania. Async doladowanie opcji
// (poprzednia wersja: fetch po 250ms) NIE odswieza juz otwartej listy w Chrome -> "nie proponuje".
const lokMagData = {}; // mag -> [{id, kod}] gotowe do filtrowania; null = fetch w toku
function mmZaladujLokCache(mag) {
  if (!mag || lokMagData[mag] !== undefined) return; // juz jest albo w toku
  lokMagData[mag] = null;
  api(`/api/lokalizacje?magazyn=${encodeURIComponent(mag)}&aktywna=1`)
    .then((lista) => { lokMagData[mag] = Array.isArray(lista) ? lista.map((l) => ({ id: l.id, kod: l.kod })) : []; })
    .catch(() => { lokMagData[mag] = []; });
}

// Podpowiedzi lokalizacji po 3 znakach - filtr LOKALNY z cache (synchroniczny). Skan/wpis
// dokladnego kodu dziala niezaleznie (lokComboIdRozwiaz dopyta bazy, gdy kodu nie ma w cache).
function podlaczTypeaheadLok(inputEl) {
  inputEl.addEventListener('input', () => {
    const mag = inputEl.dataset.mag;
    const val = inputEl.value.trim().toUpperCase();
    if (!mag || val.length < 3) { ustawDatalist(inputEl, [], false); return; }
    const lista = lokMagData[mag];
    if (!lista) { mmZaladujLokCache(mag); return; } // jeszcze sie laduje - pokaze przy nastepnym znaku
    const dopasowane = lista.filter((l) => l.kod.toUpperCase().includes(val)).slice(0, 50);
    ustawDatalist(inputEl, dopasowane, false);
  });
  blokujAutofillHasel(inputEl); // patrz nizej - zeby menedzer hasel Chrome nie zaslanial <datalist>
}

// Chrome pokazuje "Zarzadzaj haslami" (zapisane haslo dla domeny z logowania PIN-em) na polach
// tekstowych i ZASLANIA nim natywny <datalist> - autocomplete="off" jest ignorowane. Pole
// readonly Chrome pomija przy autofillu; zdejmujemy readonly na fokus (klik) -> pole edytowalne
// i mozna pisac/skanowac, a popup hasel sie nie pojawia. Przywracamy na blur (re-arm).
function blokujAutofillHasel(inputEl) {
  if (inputEl.dataset.antiautofill) return; // idempotentne (pola statyczne + dynamiczne)
  inputEl.dataset.antiautofill = '1';
  inputEl.readOnly = true;
  inputEl.addEventListener('focus', () => { inputEl.readOnly = false; });
  inputEl.addEventListener('blur', () => { inputEl.readOnly = true; });
}

// Rozwiazuje kod lokalizacji -> id: najpierw z lokalnej mapy podpowiedzi, a gdy nie ma
// (typeahead trzyma tylko ostatnie dopasowania) - zapytaniem do bazy po dokladnym kodzie.
async function lokComboIdRozwiaz(inputEl, mag) {
  const id = lokComboId(inputEl);
  if (id) return id;
  const kod = inputEl.value.trim();
  if (!kod) return null;
  try {
    const lok = await api(`/api/lokalizacje/kod/${encodeURIComponent(kod)}`);
    if (lok && lok.magazyn === mag && lok.aktywna === 1) return lok.id;
  } catch { /* 404 - kod nie istnieje */ }
  return null;
}

// Pokazuje "pozostanie na lokalizacji" = stan zrodla - wpisana ilosc. Dynamicznie
// przy zmianie zrodla lub ilosci. Ukryte gdy zrodlo bez znanego stanu (MAG/LS / puste).
function aktualizujPozostanie(srcId, qtyId, spanId) {
  const span = el(spanId);
  const src = el(srcId);
  const kod = src.value.trim();
  const stan = lokStany[srcId]?.get(kod);
  if (stan === undefined || src.classList.contains('hidden')) {
    span.classList.add('hidden');
    return;
  }
  const qty = Number(el(qtyId).value);
  const pozostanie = stan - (Number.isFinite(qty) ? qty : 0);
  span.textContent = `Na lokalizacji: ${stan} → pozostanie: ${pozostanie}`;
  span.classList.toggle('pozostanie-blad', pozostanie < 0);
  span.classList.remove('hidden');
}

// Zwraca id lokalizacji dla aktualnie wpisanego kodu, lub null gdy nie pasuje do listy
function lokComboId(inputEl) {
  const mapa = lokMapy[inputEl.id];
  if (!mapa) return null;
  return mapa.get(inputEl.value.trim()) ?? null;
}

async function mmZaladujLokZrodlo(inputEl, brakEl, mag, produkt) {
  if (!mmCzyWms(mag)) {
    inputEl.classList.add('hidden');
    if (brakEl) brakEl.classList.remove('hidden');
    ustawDatalist(inputEl, []);
    return;
  }
  inputEl.classList.remove('hidden');
  if (brakEl) brakEl.classList.add('hidden');
  try {
    const dane = await api(`/api/lokalizacje/artykul-id/${encodeURIComponent(produkt.artykul_gt_id)}`);
    if (mag === 'K4') {
      // K4 = 1 SKU = 1 lokalizacja; stan zrodla ZAWSZE z GT (Subiekt = master), nie z kopii
      // WMS (ta bywa nieaktualna). Dostepne do MM = stan GT - rezerwacja.
      const dost = Math.max((produkt.stany_gt?.K4?.ilosc ?? 0) - (produkt.stany_gt?.K4?.rezerwacja ?? 0), 0);
      const k4 = dane.lokalizacje.filter((l) => l.magazyn === 'K4');
      ustawDatalist(inputEl, k4.map((l) => ({ id: l.lokalizacja_id, kod: l.kod, hint: `${dost} szt. wg GT`, stan: dost })));
      if (k4.length === 1) inputEl.value = k4[0].kod;
    } else {
      // K4G: stan per-lokalizacja jest tylko w WMS (GT nie zna rozbicia na polki)
      const loki = dane.lokalizacje.filter((l) => l.magazyn === mag && l.ilosc > 0);
      ustawDatalist(inputEl, loki.map((l) => ({ id: l.lokalizacja_id, kod: l.kod, hint: `${l.ilosc} szt.`, stan: l.ilosc })));
      if (loki.length === 1) inputEl.value = loki[0].kod;
    }
  } catch { ustawDatalist(inputEl, []); }
}

// Gdy cel = K4 (1 SKU = 1 lokalizacja): podpowiedz stale miejsce K4 artykulu
// (tez puste, ilosc 0) z mozliwoscia zmiany + info o stanie i rezerwacji GT.
async function mmUstawCelK4(celInputEl, infoSpanId, mag, produkt) {
  const span = infoSpanId ? el(infoSpanId) : null;
  if (mag !== 'K4') { if (span) span.classList.add('hidden'); return; }
  if (span) {
    const il = produkt.stany_gt?.K4?.ilosc ?? 0;
    const rez = produkt.stany_gt?.K4?.rezerwacja ?? 0;
    span.textContent = `Na K4: ${il}${rez ? ` (rez ${rez})` : ''}`;
    span.classList.remove('hidden');
  }
  try {
    const dom = await api(`/api/lokalizacje/k4-dom/${produkt.artykul_gt_id}`);
    if (dom && dom.kod) celInputEl.value = dom.kod;
  } catch { /* brak stalego miejsca - uzytkownik wybierze */ }
}

async function mmZaladujLokCel(inputEl, brakEl, mag) {
  if (!mmCzyWms(mag)) {
    inputEl.classList.add('hidden');
    if (brakEl) brakEl.classList.remove('hidden');
    inputEl.dataset.mag = '';
    ustawDatalist(inputEl, []);
    return;
  }
  inputEl.classList.remove('hidden');
  if (brakEl) brakEl.classList.add('hidden');
  // Zapamietujemy magazyn + rozgrzewamy cache lokalizacji, zeby typeahead po 3 znakach
  // filtrowal lokalnie i synchronicznie (natywny datalist od razu pokazuje dopasowania).
  inputEl.dataset.mag = mag;
  mmZaladujLokCache(mag);
  ustawDatalist(inputEl, []);
}

function mmBudujPayload({ artykul_gt_id, symbol, nazwa, ean, zrodloMag, celMag, lokZrodloId, lokCelId, ilosc }) {
  const wmsZ = mmCzyWms(zrodloMag);
  const wmsC = mmCzyWms(celMag);
  if (wmsZ && wmsC) {
    return { url: '/api/ruchy/mm', body: { artykul_gt_id, lok_zrodlo_id: lokZrodloId, lok_cel_id: lokCelId, ilosc, operator: operator() } };
  } else if (wmsZ && !wmsC) {
    return { url: '/api/ruchy/mm', body: { artykul_gt_id, lok_zrodlo_id: lokZrodloId, mag_cel_zewnetrzny: celMag, ilosc, operator: operator() } };
  } else if (!wmsZ && wmsC) {
    return { url: '/api/ruchy/przyjecie', body: { artykul_gt_id, mag_zrodlo_zewnetrzny: zrodloMag, lok_cel_id: lokCelId, ilosc, artykul_symbol: symbol, artykul_nazwa: nazwa, artykul_ean: ean, operator: operator() } };
  } else {
    return { url: '/api/ruchy/mm-zewnetrzny', body: { artykul_gt_id, mag_zrodlo: zrodloMag, mag_cel: celMag, ilosc, artykul_symbol: symbol, operator: operator() } };
  }
}

function pokazKomunikatEl(elId, tekst, typ) {
  const k = el(elId);
  k.textContent = tekst;
  k.className = `komunikat ${typ}`;
}

// --- lista staging ---

let mmLista = [];
let mmWybranyProdukt = null;

function mmRenderujTabele() {
  const tbody = el('mm-tbody');
  tbody.innerHTML = '';
  el('mm-brak').classList.toggle('hidden', mmLista.length > 0);
  el('mm-footer').classList.toggle('hidden', mmLista.length === 0);
  el('mm-liczba').textContent = mmLista.length;

  for (let i = 0; i < mmLista.length; i++) {
    const p = mmLista[i];
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${p.symbol}</strong></td>
      <td>${p.nazwa}</td>
      <td>${p.lokZrodloKod ?? p.zrodloMag}</td>
      <td>${p.ilosc}</td>
      <td>${p.lokCelKod ?? p.celMag}</td>
      <td><button type="button" class="btn btn-small btn-danger" data-idx="${i}">✕</button></td>
    `;
    tbody.appendChild(tr);
  }
  tbody.querySelectorAll('[data-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      mmLista.splice(Number(btn.dataset.idx), 1);
      mmRenderujTabele();
    });
  });
}

// --- wyszukiwanie ---

el('btn-mm-szukaj').addEventListener('click', mmSzukaj);
el('mm-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') mmSzukaj(); });

async function mmSzukaj() {
  const q = el('mm-q').value.trim();
  const wyniki = el('mm-szukaj-wyniki');
  if (!q) return;
  wyniki.innerHTML = '<p class="hint">Szukam…</p>';
  wyniki.classList.remove('hidden');
  try {
    const { produkty } = await api(`/api/produkty?q=${encodeURIComponent(q)}&limit=20`);
    wyniki.innerHTML = '';
    if (produkty.length === 0) { wyniki.innerHTML = '<p class="hint">Brak wyników.</p>'; return; }
    for (const p of produkty) {
      const stany = Object.entries(p.stany_gt ?? {}).map(([m, s]) => `${m}:${s.ilosc}`).join(' ');
      const wiersz = document.createElement('div');
      wiersz.className = 'mm-szukaj-wiersz';
      wiersz.innerHTML = `
        <span class="mm-sku">${p.symbol}</span>
        <span class="mm-nazwa">${p.nazwa}</span>
        <span class="mm-stany">${stany}</span>
      `;
      wiersz.addEventListener('click', () => mmWybierzProdukt(p));
      wyniki.appendChild(wiersz);
    }
  } catch (err) {
    wyniki.innerHTML = `<p class="hint">Błąd: ${err.message}</p>`;
  }
}

async function mmWybierzProdukt(p) {
  mmWybranyProdukt = p;
  el('mm-szukaj-wyniki').classList.add('hidden');
  el('mm-q').value = '';
  el('mm-f-sku').textContent = p.symbol;
  el('mm-f-nazwa').textContent = p.nazwa;
  el('mm-f-stany').textContent = Object.entries(p.stany_gt ?? {}).map(([m, s]) => `${m}:${s.ilosc}`).join(' | ');
  el('mm-f-ilosc').value = 1;
  el('mm-formularz').classList.remove('hidden');
  await mmOdswiezLokFormularz();
}

async function mmOdswiezLokFormularz() {
  if (!mmWybranyProdukt) return;
  const { zrodlo, cel } = mmParsujKierunek(el('mm-kierunek').value);
  await Promise.all([
    mmZaladujLokZrodlo(el('mm-f-zrodlo'), el('mm-f-zrodlo-brak'), zrodlo, mmWybranyProdukt),
    mmZaladujLokCel(el('mm-f-cel'), el('mm-f-cel-brak'), cel),
  ]);
  await mmUstawCelK4(el('mm-f-cel'), 'mm-f-cel-info', cel, mmWybranyProdukt);
  aktualizujPozostanie('mm-f-zrodlo', 'mm-f-ilosc', 'mm-f-pozostanie');
}

el('mm-kierunek').addEventListener('change', mmOdswiezLokFormularz);
el('mm-f-zrodlo').addEventListener('input', () => aktualizujPozostanie('mm-f-zrodlo', 'mm-f-ilosc', 'mm-f-pozostanie'));
el('mm-f-ilosc').addEventListener('input', () => aktualizujPozostanie('mm-f-zrodlo', 'mm-f-ilosc', 'mm-f-pozostanie'));
podlaczTypeaheadLok(el('mm-f-cel')); // podpowiedzi lokalizacji celu po 3 znakach
blokujAutofillHasel(el('mm-f-zrodlo')); // zrodlo nie ma typeahead, ale tez blokujemy popup hasel

el('btn-mm-anuluj').addEventListener('click', () => {
  el('mm-formularz').classList.add('hidden');
  mmWybranyProdukt = null;
});

el('btn-mm-dodaj').addEventListener('click', async () => {
  if (!mmWybranyProdukt) return;
  const { zrodlo, cel } = mmParsujKierunek(el('mm-kierunek').value);
  const ilosc = Number(el('mm-f-ilosc').value);
  if (!ilosc || ilosc <= 0) return;

  let lokZrodloId = null, lokZrodloKod = null;
  let lokCelId = null, lokCelKod = null;

  if (mmCzyWms(zrodlo)) {
    const id = lokComboId(el('mm-f-zrodlo'));
    if (!id) { alert('Wybierz prawidłową lokalizację źródłową z listy.'); return; }
    lokZrodloId = id;
    lokZrodloKod = el('mm-f-zrodlo').value.trim();
  }
  if (mmCzyWms(cel)) {
    const id = await lokComboIdRozwiaz(el('mm-f-cel'), cel);
    if (!id) { alert('Wybierz prawidłową lokalizację docelową z listy.'); return; }
    lokCelId = id;
    lokCelKod = el('mm-f-cel').value.trim();
  }

  mmLista.push({
    artykul_gt_id: mmWybranyProdukt.artykul_gt_id,
    symbol: mmWybranyProdukt.symbol,
    nazwa: mmWybranyProdukt.nazwa,
    ean: mmWybranyProdukt.ean ?? null,
    zrodloMag: zrodlo,
    celMag: cel,
    lokZrodloId,
    lokZrodloKod,
    lokCelId,
    lokCelKod,
    ilosc,
  });
  mmRenderujTabele();
  el('mm-formularz').classList.add('hidden');
  mmWybranyProdukt = null;
});

el('btn-mm-wyczysc').addEventListener('click', () => {
  mmLista = [];
  mmRenderujTabele();
  el('mm-wyniki-wysylki').innerHTML = '';
});

el('btn-mm-wyslij').addEventListener('click', async () => {
  if (mmLista.length === 0) return;
  const btnWyslij = el('btn-mm-wyslij');
  btnWyslij.disabled = true;

  const listaDiv = el('mm-wyniki-wysylki');
  listaDiv.innerHTML = '<div class="mm-wyniki-lista"></div>';
  const listaEl = listaDiv.firstChild;

  const kopia = [...mmLista];
  const wynikWiersze = kopia.map((p, i) => {
    const div = document.createElement('div');
    div.className = 'mm-wynik-wiersz pending';
    div.textContent = `[${i + 1}] ${p.symbol} × ${p.ilosc} (${p.zrodloMag} → ${p.celMag}) – oczekuje…`;
    listaEl.appendChild(div);
    return div;
  });

  let bledy = 0;
  for (let i = 0; i < kopia.length; i++) {
    const p = kopia[i];
    const { url, body } = mmBudujPayload({
      artykul_gt_id: p.artykul_gt_id, symbol: p.symbol, nazwa: p.nazwa, ean: p.ean,
      zrodloMag: p.zrodloMag, celMag: p.celMag, lokZrodloId: p.lokZrodloId, lokCelId: p.lokCelId, ilosc: p.ilosc,
    });
    try {
      const wynik = await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const stan = wynik.status === 'ok' ? 'ok' : 'pending';
      wynikWiersze[i].className = `mm-wynik-wiersz ${stan}`;
      wynikWiersze[i].textContent = `[${i + 1}] ${p.symbol} × ${p.ilosc} – ${stan === 'ok' ? `OK (${wynik.dok_gt_numer ?? 'brak nr dok.'})` : `oczekuje: ${wynik.blad_opis ?? ''}` }`;
      if (stan !== 'ok') bledy++;
    } catch (err) {
      wynikWiersze[i].className = 'mm-wynik-wiersz blad';
      wynikWiersze[i].textContent = `[${i + 1}] ${p.symbol} × ${p.ilosc} – BŁĄD: ${err.message}`;
      bledy++;
    }
  }

  mmLista = [];
  mmRenderujTabele();
  btnWyslij.disabled = false;
  if (bledy === 0) pokazKomunikat('Wszystkie ruchy wysłane pomyślnie.', 'ok');
  else pokazKomunikat(`${bledy} z ${kopia.length} ruchów wymaga uwagi (pending/błąd).`, 'info');
});

// === MODAL PRODUKTU (edytowalny rozklad po magazynach) ===

const MAG_LABEL = { K4: 'K4 Hala', K4G: 'K4 Góra', MAG: 'Kajtek (MAG)', LS: 'Leszno (LS)', BRK: 'Braki (BRK)', K4R: 'Reklamacje (K4R)' };

let modalProdukt = null;
let modalAkcjaCtx = null;
// Lokalizacje K4G (kod+ilosc) zapamietane przy renderze rozkladu - dla panelu "Na K4G
// juz lezy" w oknie akcji. otworzAkcje nie ma dostepu do `loki`, a nie chcemy 2. fetcha.
let modalLokiK4g = [];

let modalHeartbeat = null;
// Zakladki modalu ladowane leniwie - flagi resetowane przy kazdym otwarciu produktu.
let modalZkZaladowane = false;
let modalHistZaladowane = false;
let modalParametryZaladowane = false;

// Przelacza zakladke w modalu produktu i doczytuje jej tresc przy pierwszym wejsciu.
// Historia = szeroka tabela (8 kolumn) -> poszerzamy modal na czas tej zakladki.
function modalPokazTab(nazwa) {
  document.querySelectorAll('#modal-produkt .modal-tab').forEach((b) => b.classList.toggle('aktywny', b.dataset.mtab === nazwa));
  document.querySelectorAll('#modal-produkt .modal-tab-panel').forEach((p) => p.classList.toggle('hidden', p.dataset.mpanel !== nazwa));
  el('modal-produkt').querySelector('.modal-box').classList.toggle('modal-szeroki', nazwa === 'historia');
  if (nazwa === 'parametry' && !modalParametryZaladowane) { modalParametryZaladowane = true; renderModalParametry(); }
  if (nazwa === 'zamowienia' && !modalZkZaladowane) { modalZkZaladowane = true; renderModalZk(); }
  if (nazwa === 'historia' && !modalHistZaladowane) { modalHistZaladowane = true; renderModalHistoria(); }
}

function fmtDataZk(iso) {
  if (!iso) return '—';
  const [r, m, d] = String(iso).split('-');
  return d && m && r ? `${d}.${m}.${r}` : iso;
}

// Zakladka "Zamowienia": otwarte ZK rezerwujace towar na K4 - odpowiedz na "z czego
// wynika rezerwacja". Ten sam endpoint co Zebra (GET /api/produkty/:id/rezerwacje),
// tylko gdy jest rezerwacja na K4 (st_StanRez z GT, master). Stopka domyka sume ZK
// z rezerwacja GT - rozbieznosc = zolta (rozjazd do wyjasnienia).
async function renderModalZk() {
  const cont = el('modal-prod-zk');
  const rezK4 = modalProdukt.stany_gt?.K4?.rezerwacja ?? 0;
  if (rezK4 <= 0) { cont.innerHTML = '<div class="modal-zk__stan">Brak rezerwacji na K4.</div>'; return; }
  cont.innerHTML = '<div class="modal-zk__stan">Ładowanie…</div>';
  try {
    const { zk, suma } = await api(`/api/produkty/${encodeURIComponent(modalProdukt.artykul_gt_id)}/rezerwacje`);
    if (!zk.length) { cont.innerHTML = '<div class="modal-zk__stan">Brak otwartych ZK na K4.</div>'; return; }
    const wiersze = zk.map((z) => `<tr>`
      + `<td><strong>${z.nr_pelny || '—'}</strong></td>`
      + `<td>${z.oryg || '—'}</td>`
      + `<td>${fmtDataZk(z.data)}</td>`
      + `<td class="zk-ilosc">${z.ilosc}</td></tr>`).join('');
    const zgodne = suma === rezK4;
    const foot = zgodne ? `Σ ${suma} szt = rezerwacja K4` : `Σ ${suma} szt · rezerwacja K4: ${rezK4}`;
    cont.innerHTML = `<div class="tabela-wrapper"><table class="tabela">`
      + `<thead><tr><th>Nr ZK</th><th>Oryginał</th><th>Data</th><th>Ilość</th></tr></thead>`
      + `<tbody>${wiersze}</tbody></table></div>`
      + `<div class="modal-zk__foot${zgodne ? '' : ' modal-zk__foot--rozjazd'}">${foot}</div>`;
  } catch (err) {
    cont.innerHTML = '<div class="modal-zk__stan">GT niedostępny — nie można odczytać rezerwacji ZK.</div>';
  }
}

// Zdjecie produktu w naglowku modalu - ten sam endpoint co Zebra (/api/produkty/:tw_Id/zdjecie,
// symbol swiezo z GT -> Sellasist, zob. services/zdjecia.js). Podglad, nie dane: dopoki obraz
// sie nie wczyta, ramki nie ma, a brak zdjecia / sieci zostawia naglowek jak przed zdjeciami.
function pokazZdjecieModalu(artykulGtId) {
  const img = el('modal-prod-zdj');
  img.classList.add('hidden');
  img.onload = () => img.classList.remove('hidden');
  img.onerror = () => img.classList.add('hidden');
  img.onclick = () => pokazZdjecieDuze(artykulGtId);
  img.src = `/api/produkty/${encodeURIComponent(artykulGtId)}/zdjecie`;
}

function pokazZdjecieDuze(artykulGtId) {
  document.querySelector('.zdj-podglad')?.remove();
  const nakladka = document.createElement('div');
  nakladka.className = 'zdj-podglad';
  nakladka.innerHTML = '<span class="zdj-podglad-hint">Wczytuję zdjęcie…</span>'
    + `<img src="/api/produkty/${encodeURIComponent(artykulGtId)}/zdjecie?rozmiar=duze" alt="">`
    + '<span class="zdj-podglad-zamknij">Kliknij albo Esc, aby zamknąć</span>';
  const img = nakladka.querySelector('img');
  const hint = nakladka.querySelector('.zdj-podglad-hint');
  img.addEventListener('load', () => hint.remove());
  img.addEventListener('error', () => { hint.textContent = 'Zdjęcie niedostępne'; img.remove(); });
  const zamknij = () => { nakladka.remove(); document.removeEventListener('keydown', naEsc, true); };
  // capture + stopPropagation: Esc ma zamknac tylko podglad, nie modal produktu pod nim
  const naEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); zamknij(); } };
  nakladka.addEventListener('click', zamknij);
  document.addEventListener('keydown', naEsc, true);
  document.body.appendChild(nakladka);
}

async function otworzModalProdukt(p) {
  // TWARDA BLOKADA: zajmij lock edycji produktu. 409 = edytuje kto inny -> nie otwieramy.
  try {
    await api(`/api/blokady/${encodeURIComponent(p.artykul_gt_id)}/zajmij`, { method: 'POST' });
  } catch (err) {
    if (err.status === 409) {
      pokazKomunikat(`Produkt ${p.symbol} edytuje ${err.dane?.przez ?? 'ktoś inny'} — spróbuj później.`, 'blad');
      return;
    }
    // inny blad (np. sesja wygasla) - pokaz i nie otwieraj
    pokazKomunikat(err.message, 'blad');
    return;
  }
  modalProdukt = p;
  el('modal-produkt').classList.remove('hidden');
  el('modal-prod-sku').textContent = p.symbol;
  el('modal-prod-nazwa').textContent = p.nazwa;
  pokazZdjecieModalu(p.artykul_gt_id);
  zamknijAkcje();
  el('modal-komunikat').className = 'komunikat hidden';
  renderModalRozklad();
  // zakladki: start na "Edycja", tresc pozostalych doczytywana leniwie przy wejsciu
  modalZkZaladowane = false;
  modalHistZaladowane = false;
  modalParametryZaladowane = false;
  modalPokazTab('edycja');
  // odswiezaj lock co 30s, dopoki modal otwarty
  modalHeartbeat = setInterval(() => {
    api(`/api/blokady/${encodeURIComponent(p.artykul_gt_id)}/heartbeat`, { method: 'POST' }).catch(() => {});
  }, 30000);
}

// --- Zakladka "Parametry" w modalu produktu -------------------------------------------
// Wymiary i waga produktu w polach wlasnych GT. Waga gabarytowa jest TYLKO do odczytu:
// liczy ja backend z wymiarow (PUT /api/produkty/:id/atrybuty ignoruje ta wartosc od
// klienta), a podglad tutaj uzywa tego samego wzoru wylacznie po to, zeby bylo widac
// skutek wpisu przed zapisem. Modal trzyma juz lock edycji produktu, wiec dwie osoby
// nie nadpisza sobie parametrow.
const PAR_DZIELNIK_DHL = 4000;
const PAR_WAGA_GAB_MIN = 0.01;

function parLiczba(v) {
  const t = String(v ?? '').trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function parOdswiezWageGab() {
  const d = parLiczba(el('mpar-dlugosc').value);
  const s = parLiczba(el('mpar-szerokosc').value);
  const w = parLiczba(el('mpar-wysokosc').value);
  const komplet = [d, s, w].every((n) => n !== null && n > 0);
  el('mpar-waga-gab').textContent = komplet
    ? `${Math.max((d * s * w) / PAR_DZIELNIK_DHL, PAR_WAGA_GAB_MIN).toFixed(2).replace('.', ',')} kg`
    : '—';
}

// Podglad wagi gabarytowej "z kartonu" - liczy BACKEND (/api/kartony/dobierz), bo lista kartonow
// jest edytowalna i nie da sie jej trzymac na sztywno we froncie (regula #5). Debounced, zeby nie
// strzelac zapytaniem na kazdy znak. Best-effort: blad podgladu nie blokuje edycji parametrow.
let mparKartonTimer = null;
// `docinka` (backend, config/kartony.ocenDocinkeZListy): gdy potrzebna, dopisujemy polecenie dla
// pakujacego i wage PO docieciu - to ona decyduje o progu DHL.
function pokazWageGabKarton(waga, kod, zrodlo, docinka) {
  el('mpar-waga-gab-karton').textContent = waga ? `${waga} kg` : '—';
  const opis = el('mpar-karton-opis');
  if (!opis) return;
  const dotnij = waga && docinka?.potrzebna;
  opis.classList.toggle('tekst-ostrzezenie', !!dotnij);
  opis.textContent = !waga ? ''
    : zrodlo === 'wlasny' ? '— własny karton (op. zbiorcze = 1): waga samego produktu, bez kartonu dodatkowego'
    : dotnij ? `— ✂ dotnij ${docinka.karton_kod} do ${docinka.wymiary} → ${String(docinka.kg_po.toFixed(2)).replace('.', ',')} kg`
      + (docinka.oszczednosc_zl ? ` (−${String(docinka.oszczednosc_zl.toFixed(2)).replace('.', ',')} zł/paczka ${docinka.rynek})` : ' (poza progiem 31,5 kg)')
    : zrodlo === 'karton' ? `— karton ${kod}` : '— brak pasującego kartonu, z wymiarów';
}
function parOdswiezWageGabKarton() {
  const d = parLiczba(el('mpar-dlugosc').value);
  const s = parLiczba(el('mpar-szerokosc').value);
  const w = parLiczba(el('mpar-wysokosc').value);
  if (![d, s, w].every((n) => n !== null && n > 0)) { pokazWageGabKarton(null); return; }
  clearTimeout(mparKartonTimer);
  mparKartonTimer = setTimeout(async () => {
    try {
      const q = new URLSearchParams({ dlugosc: d, szerokosc: s, wysokosc: w });
      // Waga rzeczywista wchodzi do docinki (waga rozliczeniowa = max z rzeczywistej i gabarytowej).
      const waga = parLiczba(el('mpar-waga').value);
      if (waga !== null && waga > 0) q.set('waga', waga);
      // "Ilosc w op. zbiorczym" nie jest edytowalna w modalu - z kartoteki (renderModalParametry).
      if (modalProdukt?.ilosc_zbiorcze != null) q.set('zbiorcze', modalProdukt.ilosc_zbiorcze);
      const r = await api(`/api/kartony/dobierz?${q}`);
      pokazWageGabKarton(r.waga_gabarytowa_karton, r.karton_kod, r.zrodlo, r.docinka);
    } catch { /* podglad best-effort - nie przeszkadza w zapisie */ }
  }, 300);
}

async function renderModalParametry() {
  if (!modalProdukt) return;
  for (const id of ['mpar-dlugosc', 'mpar-szerokosc', 'mpar-wysokosc', 'mpar-waga']) el(id).value = '';
  el('mpar-waga-gab').textContent = '—';
  try {
    const d = await api(`/api/produkty/${encodeURIComponent(modalProdukt.artykul_gt_id)}/atrybuty`);
    modalProdukt.ilosc_zbiorcze = d.ilosc_zbiorcze ?? null;
    if (d.dlugosc !== null) el('mpar-dlugosc').value = d.dlugosc;
    if (d.szerokosc !== null) el('mpar-szerokosc').value = d.szerokosc;
    if (d.wysokosc !== null) el('mpar-wysokosc').value = d.wysokosc;
    if (d.waga !== null) el('mpar-waga').value = String(d.waga).replace(',', '.');
    parOdswiezWageGab();
    pokazWageGabKarton(d.waga_gabarytowa_karton, d.karton_kod, d.karton_zrodlo, d.docinka);
  } catch (err) {
    pokazKomunikatEl('modal-komunikat', err.message, 'blad');
  }
}

async function zapiszModalParametry() {
  if (!modalProdukt) return;
  const d = parLiczba(el('mpar-dlugosc').value);
  const s = parLiczba(el('mpar-szerokosc').value);
  const w = parLiczba(el('mpar-wysokosc').value);
  const waga = parLiczba(el('mpar-waga').value);

  const cialo = { artykul_symbol: modalProdukt.symbol };
  if ([d, s, w].some((n) => n !== null)) {
    // Walidacja tu jest tylko dla UX - autorytatywna jest ta w routes/produkty.js.
    if ([d, s, w].some((n) => n === null || n <= 0)) {
      return pokazKomunikatEl('modal-komunikat', 'Podaj wszystkie trzy wymiary, każdy większy od zera.', 'blad');
    }
    cialo.wymiary = { dlugosc: d, szerokosc: s, wysokosc: w };
  }
  if (waga !== null) cialo.waga = waga;
  if (!('wymiary' in cialo) && !('waga' in cialo)) {
    return pokazKomunikatEl('modal-komunikat', 'Wpisz wymiary lub wagę.', 'blad');
  }

  el('btn-mpar-zapisz').disabled = true;
  try {
    const dane = await api(`/api/produkty/${encodeURIComponent(modalProdukt.artykul_gt_id)}/atrybuty`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cialo),
    });
    if (dane.waga_gabarytowa) el('mpar-waga-gab').textContent = `${dane.waga_gabarytowa} kg`;
    pokazWageGabKarton(dane.waga_gabarytowa_karton, dane.karton_kod, dane.karton_zrodlo);
    parOdswiezWageGabKarton(); // docinka zalezy tez od wagi - podglad z backendu, z aktualnymi polami
    const ostrz = (dane.ostrzezenia || []).join(' ');
    pokazKomunikatEl('modal-komunikat', ostrz ? `Zapisano parametry — ${ostrz}` : 'Zapisano parametry.', ostrz ? 'info' : 'ok');
  } catch (err) {
    pokazKomunikatEl('modal-komunikat', err.message, 'blad');
  } finally {
    el('btn-mpar-zapisz').disabled = false;
  }
}

el('btn-mpar-zapisz').addEventListener('click', zapiszModalParametry);
for (const id of ['mpar-dlugosc', 'mpar-szerokosc', 'mpar-wysokosc']) {
  el(id).addEventListener('input', () => { parOdswiezWageGab(); parOdswiezWageGabKarton(); });
}
el('mpar-waga').addEventListener('input', parOdswiezWageGabKarton);

function zamknijModal() {
  if (modalHeartbeat) { clearInterval(modalHeartbeat); modalHeartbeat = null; }
  if (modalProdukt) {
    api(`/api/blokady/${encodeURIComponent(modalProdukt.artykul_gt_id)}/zwolnij`, { method: 'POST' }).catch(() => {});
  }
  el('modal-produkt').classList.add('hidden');
  modalProdukt = null;
}

el('btn-modal-zamknij').addEventListener('click', zamknijModal);
document.querySelectorAll('#modal-produkt .modal-tab').forEach((b) => {
  b.addEventListener('click', () => modalPokazTab(b.dataset.mtab));
});
el('modal-produkt').addEventListener('click', (e) => {
  if (e.target === el('modal-produkt')) zamknijModal();
});

function modalAktualizujStany() {
  const st = modalProdukt.zgodnosc?.ogolna ?? '–';
  el('modal-prod-stany').innerHTML = `Status: <span class="badge ${ZGODNOSC_BADGE[st] ?? 'badge-neutral'}">${st}</span>`;
}

// Odswiezenie danych produktu z API (stany GT moga sie zmienic po MM)
async function odswiezModalProdukt() {
  try {
    const { produkty } = await api(`/api/produkty?q=${encodeURIComponent(modalProdukt.symbol)}&limit=10`);
    const p = produkty.find((x) => String(x.artykul_gt_id) === String(modalProdukt.artykul_gt_id));
    if (p) modalProdukt = p;
  } catch { /* zostaw stare dane */ }
}

async function renderModalRozklad() {
  if (!modalProdukt) return;
  const cont = el('modal-rozklad');
  cont.innerHTML = '<p class="hint">Ładuję…</p>';

  await odswiezModalProdukt();
  modalAktualizujStany();

  // lokalizacje WMS z zapasem + stale miejsce K4 (tez puste, ilosc 0) + zapas_kod
  let loki = [];
  try {
    const dane = await api(`/api/lokalizacje/artykul-id/${encodeURIComponent(modalProdukt.artykul_gt_id)}`);
    loki = dane.lokalizacje;
  } catch { loki = []; }
  let k4Zapas = null;
  try {
    const dom = await api(`/api/lokalizacje/k4-dom/${modalProdukt.artykul_gt_id}`);
    if (dom && dom.kod) {
      k4Zapas = dom.zapas_kod ?? null;
      if (!loki.some((l) => l.magazyn === 'K4' && l.kod === dom.kod)) {
        loki.push({ lokalizacja_id: dom.lokalizacja_id, kod: dom.kod, magazyn: 'K4', ilosc: dom.ilosc, ostatnia_zmiana: dom.ostatnia_zmiana });
      }
    }
  } catch { /* brak stalego miejsca */ }

  // lista lokalizacji K4 do podpowiedzi w polu "zapas" (mozna tez wpisac wlasna)
  try {
    const k4all = await api('/api/lokalizacje?magazyn=K4&aktywna=1');
    const dl = el('zapas-lok-list');
    dl.innerHTML = '';
    for (const lk of k4all) {
      const o = document.createElement('option');
      o.value = lk.kod;
      dl.appendChild(o);
    }
  } catch { /* podpowiedzi opcjonalne */ }

  // Snapshot lokalizacji K4G (kod+ilosc) dla panelu "Na K4G juz lezy" w oknie akcji.
  // K4G = 1 SKU = N lokalizacji, wiec jest co pokazac przy wyborze docelowej polki.
  modalLokiK4g = loki
    .filter((l) => l.magazyn === 'K4G' && l.ilosc > 0)
    .sort((a, b) => porownajKodLok(a.kod, b.kod))
    .map((l) => ({ kod: l.kod, ilosc: l.ilosc }));

  // Plan lokalizacji z GT (K4 i K4G) - zachowany do pelnego przypisania (zeby przy
  // rozkladaniu np. 3 lokalizacji nie zgubic pozostalych po nadpisaniu pola GT).
  const planK4 = await pobierzPlan('K4', loki);
  const planK4g = await pobierzPlan('K4G', loki);

  const tabela = document.createElement('table');
  tabela.className = 'tabela tabela-zagniezdzona rozklad-tabela';
  tabela.innerHTML = '<thead><tr><th>Magazyn</th><th>Stan</th><th>Lokalizacja</th><th>Zapas</th><th></th><th>Ost. edycja</th></tr></thead>';
  const tbody = document.createElement('tbody');

  dodajMagWms(tbody, 'K4', loki, k4Zapas, planK4);
  dodajMagWms(tbody, 'K4G', loki, k4Zapas, planK4g);
  // BRK i K4R to towar niepelnowartosciowy - maja wlasny wiersz i MM w obie strony,
  // wypadaja tylko z sumy "Razem" (config/magazyny.js: liczDoRazem: false).
  for (const mag of ['MAG', 'LS', 'BRK', 'K4R']) dodajMagZewn(tbody, mag);

  // podsumowania na dole. Lista = MAGAZYNY_RAZEM z config/magazyny.js (bez BRK i K4R) -
  // gdyby doszedl kolejny magazyn liczony do "Razem", trzeba ja tu dopisac.
  const rezRazem = ['K4', 'K4G', 'MAG', 'LS'].reduce((s, m) => s + (modalProdukt.stany_gt?.[m]?.rezerwacja ?? 0), 0);
  tbody.appendChild(wierszPodsumowania('Razem', modalProdukt.razem ?? '', 'rozklad-total'));
  if (rezRazem > 0) tbody.appendChild(wierszPodsumowania('Rezerwacje', rezRazem, 'rozklad-total'));
  // "W zestawach" = sztuki tego SKU zamrozone w zestawach zmontowanych na K4 (fizycznie na
  // polce, zaksiegowane pod SKU zestawu). Zob. services/gt-zestawy.js. Tylko gdy > 0.
  const wZest = modalProdukt.w_zestawach ?? 0;
  if (wZest > 0) tbody.appendChild(wierszPodsumowania('W zestawach', wZest, 'rozklad-total'));

  tabela.appendChild(tbody);
  cont.innerHTML = '';
  cont.appendChild(tabela);
}

function przyciskAkcji(label, onClick, primary) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-small' + (primary ? ' btn-primary' : '');
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

// Plan lokalizacji z GT (K4/K4G): gdy cos jest nieprzypisane - przy pierwszym
// otwarciu (zanim WMS nadpisze pole GT) zapamietujemy oryginalny tekst lokalizacji
// GT i pokazujemy go jako sciage. Gdy wszystko zlokalizowane - czyscimy plan.
async function pobierzPlan(mag, loki) {
  const id = modalProdukt.artykul_gt_id;
  const gtStan = modalProdukt.stany_gt?.[mag]?.ilosc ?? 0;
  const wmsSum = loki.filter((l) => l.magazyn === mag).reduce((s, l) => s + l.ilosc, 0);
  const niezlok = Math.max(gtStan - wmsSum, 0);
  const tekstGt = mag === 'K4' ? modalProdukt.lokalizacja_k4_gt : modalProdukt.lokalizacja_k4g_gt;
  try {
    if (niezlok <= 0) {
      await api(`/api/lokalizacje/plan/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ magazyn: mag, tekst: '' }) });
      return null;
    }
    const plan = await api(`/api/lokalizacje/plan/${id}?magazyn=${mag}`);
    if (plan && plan.tekst) return plan.tekst;
    if (tekstGt) {
      await api(`/api/lokalizacje/plan/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ magazyn: mag, tekst: tekstGt }) });
      return tekstGt;
    }
  } catch { /* plan opcjonalny */ }
  return null;
}

function komorka(tekst, cls) {
  const td = document.createElement('td');
  if (tekst !== undefined && tekst !== null && tekst !== '') td.textContent = tekst;
  if (cls) td.className = cls;
  return td;
}

function wierszPodsumowania(etykieta, wartosc, cls) {
  const tr = document.createElement('tr');
  tr.className = cls;
  tr.appendChild(komorka(etykieta));
  tr.appendChild(komorka(wartosc));
  const reszta = document.createElement('td');
  reszta.colSpan = 4;
  tr.appendChild(reszta);
  return tr;
}

function dataEdycji(s) {
  return s ? s.slice(0, 10) : '';
}

// Klucz naturalnej kolejnosci kodu lokalizacji (jak w pliku mapy): hala (1 przed M2),
// regal A..L, kolumna NUMERYCZNIE, poziom. Kody spoza wzorca (RB, BIURO) na koniec.
function kluczKoduLok(kod) {
  const m = String(kod ?? '').toUpperCase().match(/^(M2-)?([A-L])(\d{1,2})(?:-P([1-6]))?$/);
  if (!m) return [2, '', 0, 0, String(kod ?? '')]; // "inny" (RB, BIURO) na koniec
  return [m[1] ? 1 : 0, m[2], Number(m[3]), m[4] ? Number(m[4]) : 0, ''];
}
function porownajKodLok(a, b) {
  const ka = kluczKoduLok(a), kb = kluczKoduLok(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] < kb[i]) return -1;
    if (ka[i] > kb[i]) return 1;
  }
  return 0;
}

// Podpisy pozycji do rozlozenia (parytet z Zebra). Dostawa czeka na palecie i idzie zwykle
// na gore; zwrot i przywozka leza w swoich strefach i wracaja na regal.
const RODZAJE_DOK = {
  dostawa:        { etykieta: 'Dostawa',        strefa: null,                akcja: 'Rozłóż',  zadanie: 'do rozłożenia',            domyslnyCel: 'K4G' },
  zwrot:          { etykieta: 'Zwrot',          strefa: 'Strefa zwrotów',    akcja: 'Odnieś',  zadanie: 'do odniesienia na regał',  domyslnyCel: 'K4' },
  przywozka:      { etykieta: 'Przywózka',      strefa: 'Strefa przywózki',  akcja: 'Odnieś',  zadanie: 'do odniesienia na regał',  domyslnyCel: 'K4' },
  przyjecie_wewn: { etykieta: 'Przyjęcie (PW)', strefa: null,                akcja: 'Odnieś',  zadanie: 'do odłożenia na regał',    domyslnyCel: 'K4' },
};

function dodajMagWms(tbody, mag, loki, k4Zapas, planTekst) {
  const gt = modalProdukt.stany_gt?.[mag] ?? { ilosc: 0, rezerwacja: 0 };
  const wmsLoki = loki.filter((l) => l.magazyn === mag).sort((a, b) => porownajKodLok(a.kod, b.kod));
  const wmsSum = wmsLoki.reduce((s, l) => s + l.ilosc, 0);
  const niezlok = Math.max(gt.ilosc - wmsSum, 0);
  let rezPokazana = false;

  // Dostawy (PZ<-FZ) i zwroty (PZ<-KFS) - NAD lokalizacjami, bo to jedyne wiersze z realnym
  // zadaniem (paleta stoi, zwrot lezy w strefie); reszta to tylko stan. Akcja idzie w
  // /ruchy/rozloz: cel dowolny (dol/gora) i w dowolnych porcjach, bez pompowania polki
  // pickowej po drodze - zob. routes/ruchy.js POST /rozloz.
  // JEDNA lista pozycji do rozlozenia (backend: rozbicie.wszystkie, payload: wszystkie_k4),
  // juz w kolejnosci dostawa -> drobnica. Bez recznego sklejania pol per rodzaj - tak gubil
  // sie PW (i wczesniej przywozka). Nowy rodzaj wpada tu sam.
  const doRozlozenia = mag === 'K4' ? (modalProdukt.wszystkie_k4 || []) : [];
  for (const d of doRozlozenia) {
    const r = RODZAJE_DOK[d.rodzaj] || RODZAJE_DOK.dostawa;
    const tr = document.createElement('tr');
    tr.className = 'rozklad-dostawa';
    tr.appendChild(komorka(mag));
    tr.appendChild(komorka(d.ilosc));
    const tdLok = document.createElement('td');
    tdLok.textContent = `${r.etykieta} ${d.fz_nr || d.pz_nr || ''}`.trim();
    const p = document.createElement('div');
    p.className = 'rozklad-plan';
    // przy zwrocie kontrahentem jest klient detaliczny - backend go nie oddaje (dane osobowe)
    const zrodloMag = d.zrodlo_mag ? (MAG_LABEL[d.zrodlo_mag] ?? d.zrodlo_mag) : null;
    p.textContent = [r.strefa, zrodloMag, d.kontrahent, d.data].filter(Boolean).join(' · ');
    p.title = `Przyjęte ${d.pz_nr || ''} — ${r.zadanie}`;
    tdLok.appendChild(p);
    tr.appendChild(tdLok);
    tr.appendChild(komorka());
    const tdA = document.createElement('td');
    tdA.appendChild(przyciskAkcji(r.akcja, () => otworzAkcje({
      typ: 'pula', zrodloMag: mag, zrodloLokId: null, zrodloKod: null, dostepne: d.ilosc, dostawa: d,
    }), true));
    tr.appendChild(tdA);
    tr.appendChild(komorka());
    tbody.appendChild(tr);
  }

  for (const l of wmsLoki) {
    const tr = document.createElement('tr');
    tr.appendChild(komorka(mag));

    // stan z rezerwacja (na poziomie magazynu) - pokazana raz, przy pierwszym wierszu.
    // K4 = 1 SKU = 1 lokalizacja: pokazujemy PRAWDZIWA polke (polka_k4 = min(kopia WMS, stan
    // GT - strefy)), nie surowa kopie WMS, ktora klamie w gore do czasu auto-korekty joba
    // rozjazdow. W zdrowym stanie obie liczby sa rowne. Tylko wyswietlanie - l.ilosc (edycja
    // lokalizacji, disable przycisku, subtotal) zostaje surowa kopia.
    const iloscPolka = mag === 'K4' && wmsLoki.length === 1 && modalProdukt.polka_k4 != null
      ? modalProdukt.polka_k4
      : l.ilosc;
    const stanTxt = (!rezPokazana && gt.rezerwacja) ? `${iloscPolka}(${gt.rezerwacja})` : String(iloscPolka);
    rezPokazana = true;
    tr.appendChild(komorka(stanTxt));

    // Lokalizacja - klik = inline zmiana lokalizacji (LOK, cala ilosc, ten sam magazyn)
    const tdLok = komorka(l.kod);
    if (l.ilosc > 0) {
      tdLok.classList.add('rozklad-lok-edyt');
      tdLok.title = 'Kliknij, aby zmienić lokalizację (przenosi całą ilość)';
      tdLok.addEventListener('click', () => edytujLokalizacjeInline(tdLok, l, mag));
    }
    tr.appendChild(tdLok);

    // kolumna Zapas - edytowalna tylko dla K4 (decyzja A); inaczej pusto
    const tdZapas = document.createElement('td');
    if (mag === 'K4') {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'rozklad-zapas-input';
      inp.setAttribute('list', 'zapas-lok-list');
      inp.autocomplete = 'off';
      inp.value = k4Zapas ?? '';
      inp.placeholder = '—';
      inp.title = 'Nadmiar w innym miejscu na K4 (w GT zapis jako zbiór/zapas)';
      inp.addEventListener('change', () => zapiszZapas(inp.value));
      tdZapas.appendChild(inp);
    }
    tr.appendChild(tdZapas);

    const tdA = document.createElement('td');
    // K4 = 1 SKU = 1 lokalizacja: ile mozna przeniesc bierzemy z GT (stan - rez), nie z kopii
    // WMS. K4G: per-lokalizacja jest tylko w WMS (GT nie zna rozbicia).
    const dostepne = mag === 'K4' ? Math.max(gt.ilosc - gt.rezerwacja, 0) : l.ilosc;
    const btn = przyciskAkcji('Przenieś', () => otworzAkcje({ typ: 'wms', zrodloMag: mag, zrodloLokId: l.lokalizacja_id, zrodloKod: l.kod, dostepne }));
    btn.disabled = l.ilosc <= 0;
    tdA.appendChild(btn);
    tr.appendChild(tdA);

    tr.appendChild(komorka(dataEdycji(l.ostatnia_zmiana)));
    tbody.appendChild(tr);
  }

  // Reszta deficytu (stary stan) - stara zasada 1 SKU = 1 lokalizacja, calosc na miejsce.
  // Backend ustawia nieprzypisane_k4 ZAWSZE, gdy rozbicie sie udalo (dostawa/zwrot/przywozka
  // maja swoje wiersze wyzej), wiec sama obecnosc pola wystarczy. Gdy GT padl - caly deficyt.
  const nieprzypisane = (mag === 'K4' && modalProdukt.nieprzypisane_k4 != null)
    ? modalProdukt.nieprzypisane_k4
    : niezlok;
  if (nieprzypisane > 0) {
    const tr = document.createElement('tr');
    tr.className = 'rozklad-nieprzypisano';
    tr.appendChild(komorka(mag));
    tr.appendChild(komorka(nieprzypisane));
    // Lokalizacja: "(nieprzypisano)" + plan z GT (sciaga gdzie rozlozyc), gdy jest
    const tdLok = document.createElement('td');
    tdLok.textContent = '(nieprzypisano)';
    if (planTekst) {
      const p = document.createElement('div');
      p.className = 'rozklad-plan';
      p.textContent = `wg GT: ${planTekst}`;
      p.title = 'Plan lokalizacji z GT - zachowany do pełnego przypisania';
      tdLok.appendChild(p);
    }
    tr.appendChild(tdLok);
    tr.appendChild(komorka());
    const tdA = document.createElement('td');
    tdA.appendChild(przyciskAkcji('Przypisz', () => otworzAkcje({ typ: 'gt', zrodloMag: mag, zrodloLokId: null, zrodloKod: null, dostepne: nieprzypisane }), true));
    tr.appendChild(tdA);
    tr.appendChild(komorka());
    tbody.appendChild(tr);
  }

  if (wmsLoki.length === 0 && niezlok === 0) {
    const tr = document.createElement('tr');
    tr.appendChild(komorka(mag));
    tr.appendChild(komorka(0));
    const reszta = document.createElement('td');
    reszta.colSpan = 4;
    reszta.className = 'rozklad-puste';
    reszta.textContent = 'brak stanu';
    tr.appendChild(reszta);
    tbody.appendChild(tr);
  }

  // podsumowanie magazynu (gdy >1 lokalizacja albo jest niezlokalizowany zapas)
  if (wmsLoki.length > 1 || niezlok > 0) {
    const tr = document.createElement('tr');
    tr.className = 'rozklad-subtotal';
    tr.appendChild(komorka(`${mag} razem`));
    const tdSum = komorka(wmsSum);
    if (wmsSum !== gt.ilosc) { tdSum.classList.add('rozklad-niezg'); tdSum.textContent = `${wmsSum}/${gt.ilosc}`; }
    tr.appendChild(tdSum);
    const reszta = document.createElement('td');
    reszta.colSpan = 4;
    tr.appendChild(reszta);
    tbody.appendChild(tr);
  }
}

function dodajMagZewn(tbody, mag) {
  const gt = modalProdukt.stany_gt?.[mag] ?? { ilosc: 0, rezerwacja: 0 };
  const tr = document.createElement('tr');
  tr.appendChild(komorka(mag));
  tr.appendChild(komorka(gt.rezerwacja ? `${gt.ilosc}(${gt.rezerwacja})` : String(gt.ilosc)));
  const tdInfo = komorka('magazyn zewnętrzny', 'rozklad-puste');
  tdInfo.colSpan = 2;
  tr.appendChild(tdInfo);
  const tdA = document.createElement('td');
  if (gt.ilosc > 0) tdA.appendChild(przyciskAkcji('Przenieś', () => otworzAkcje({ typ: 'ext', zrodloMag: mag, zrodloLokId: null, zrodloKod: null, dostepne: gt.ilosc })));
  tr.appendChild(tdA);
  tr.appendChild(komorka());
  tbody.appendChild(tr);
}

// Inline zmiana lokalizacji w tabeli rozkladu: klik w komorke -> combo z lokalizacjami
// tego samego magazynu -> wybor -> LOK (cala ilosc wiersza ze starej na nowa lokalizacje).
function edytujLokalizacjeInline(td, l, mag) {
  td.classList.remove('rozklad-lok-edyt');
  td.textContent = '';
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.id = 'inline-lok';
  inp.className = 'lok-combo rozklad-lok-input';
  inp.setAttribute('list', 'inline-lok-list');
  inp.autocomplete = 'off';
  td.appendChild(inp);
  podlaczTypeaheadLok(inp); // podpowiedzi po 3 znakach (jak w MM / modalu akcji)

  mmZaladujLokCel(inp, null, mag).then(() => { inp.value = l.kod; inp.focus(); });

  let zakonczone = false;
  const zakoncz = async (zatwierdz) => {
    if (zakonczone) return;
    if (zatwierdz) {
      const wpisane = inp.value.trim();
      const nowyId = await lokComboIdRozwiaz(inp, mag);
      if (nowyId && nowyId !== l.lokalizacja_id) {
        zakonczone = true;
        await wykonajZmianeLok(l, nowyId);
        return;
      }
      // wpisano kod, ktorego nie ma na liscie lokalizacji (i to nie jest obecna)
      if (wpisane && wpisane !== l.kod && !nowyId) {
        zakonczone = true;
        pokazKomunikatEl('modal-komunikat', `Lokalizacja „${wpisane}" nie istnieje w systemie — dodaj ją w panelu Lokalizacje.`, 'blad');
        await renderModalRozklad();
        return;
      }
    }
    renderModalRozklad(); // brak zmiany / anulowanie -> przywroc widok
  };
  inp.addEventListener('change', () => zakoncz(true));
  inp.addEventListener('blur', () => setTimeout(() => zakoncz(true), 150));
  inp.addEventListener('keydown', (e) => { if (e.key === 'Escape') zakoncz(false); });
}

async function wykonajZmianeLok(l, lokCelId) {
  try {
    const wynik = await api('/api/ruchy/lok', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artykul_gt_id: modalProdukt.artykul_gt_id, lok_zrodlo_id: l.lokalizacja_id, lok_cel_id: lokCelId,
        ilosc: l.ilosc, operator: operator(), artykul_symbol: modalProdukt.symbol, artykul_nazwa: modalProdukt.nazwa,
      }),
    });
    const ok = wynik.status === 'ok';
    pokazKomunikatEl('modal-komunikat', ok ? 'Lokalizacja zmieniona.' : `Zapisano, oczekuje: ${wynik.blad_opis ?? ''}`, ok ? 'ok' : 'info');
  } catch (err) {
    pokazKomunikatEl('modal-komunikat', err.message, 'blad');
  }
  await renderModalRozklad();
  odswiezProdukty();
}

// Zapis adnotacji "zapas" K4 (decyzja A) - PUT, potem odswiezenie
async function zapiszZapas(val) {
  if (!modalProdukt) return;
  try {
    await api(`/api/lokalizacje/k4-zapas/${modalProdukt.artykul_gt_id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zapas_kod: val }),
    });
    pokazKomunikatEl('modal-komunikat', 'Zapisano zapas K4.', 'ok');
    await renderModalRozklad();
    odswiezProdukty();
  } catch (err) {
    pokazKomunikatEl('modal-komunikat', err.message, 'blad');
  }
}

// --- panel akcji (przenies / zmien lok / przypisz) ---

function otworzAkcje(ctx) {
  modalAkcjaCtx = ctx;
  el('modal-akcja-komunikat').className = 'komunikat hidden';
  el('modal-akcja-overlay').classList.remove('hidden');

  // naglowek: typ akcji + (SKU nazwa — z zrodlo)
  const rodzajCtx = ctx.typ === 'pula' ? (RODZAJE_DOK[ctx.dostawa?.rodzaj] || RODZAJE_DOK.dostawa) : null;
  el('modal-akcja-typ').textContent = ctx.typ === 'gt' ? 'Przypisz'
    : ctx.typ === 'pula' ? (rodzajCtx.strefa ? `${rodzajCtx.akcja} — ${rodzajCtx.etykieta.toLowerCase()}` : 'Rozłóż')
    : 'Przenieś';
  let zrodloTxt;
  if (ctx.typ === 'gt') zrodloTxt = `z puli „nieprzypisano" (${MAG_LABEL[ctx.zrodloMag]})`;
  else if (ctx.typ === 'pula') {
    const d = ctx.dostawa || {};
    zrodloTxt = rodzajCtx.strefa
      ? `${rodzajCtx.etykieta.toLowerCase()} ${d.fz_nr || d.pz_nr || ''} — ${rodzajCtx.strefa.toLowerCase()}`
      : `dostawa ${d.fz_nr || d.pz_nr || ''}${d.kontrahent ? ' · ' + d.kontrahent : ''} (${MAG_LABEL[ctx.zrodloMag]})`;
  }
  else if (ctx.typ === 'ext') zrodloTxt = `z ${MAG_LABEL[ctx.zrodloMag]}`;
  else zrodloTxt = `z ${ctx.zrodloKod} (${MAG_LABEL[ctx.zrodloMag]})`;
  el('modal-akcja-tytul').innerHTML = `<strong>${modalProdukt.symbol}</strong> ${modalProdukt.nazwa} <span class="modal-akcja-zrodlo">${zrodloTxt}</span>`;

  el('modal-akcja-ile').value = ctx.dostepne || 1;

  const magSel = el('modal-akcja-magazyn');

  // Rozlozenie dostawy dotyczy wylacznie magazynow WMS (K4/K4G) - zewnetrzne nie maja
  // lokalizacji, a backend i tak by je odrzucil. Chowamy je, zeby select nie prowadzil
  // w slepy zaulek. Dla pozostalych akcji pelna lista wraca.
  for (const opt of magSel.options) {
    opt.hidden = ctx.typ === 'pula' && !mmCzyWms(opt.value);
    opt.disabled = opt.hidden;
  }

  if (ctx.typ === 'gt') {
    // przypisanie tylko w obrębie tego samego magazynu WMS
    magSel.value = ctx.zrodloMag;
    magSel.disabled = true;
  } else if (ctx.typ === 'pula') {
    // Rozkladanie dostawy/zwrotu/przywozki: cel DOWOLNY i w dowolnych porcjach - czesc moze
    // zostac na dole (K4, wtedy samo przypisanie), reszta jedzie na gore (K4G, wtedy MM).
    // Backend rozpoznaje operacje po magazynie celu. Domysl bez blokady: dostawa najczesciej
    // idzie na gore, drobnica ze stref wraca na regal.
    magSel.disabled = false;
    magSel.value = rodzajCtx.domyslnyCel;
  } else {
    magSel.disabled = false;
    // domyslny cel: przesuniecie miedzy K4 a K4G (uzupelnianie/odkladanie).
    // z K4 -> K4G, z K4G -> K4, z zewnetrznego -> K4G.
    if (ctx.typ === 'ext') magSel.value = 'K4G';
    else magSel.value = ctx.zrodloMag === 'K4' ? 'K4G' : 'K4';
  }

  akcjaOdswiezCel();
}

function zamknijAkcje() {
  modalAkcjaCtx = null;
  el('modal-akcja-overlay').classList.add('hidden');
  const k = el('modal-akcja-k4g');
  if (k) { k.classList.add('hidden'); k.innerHTML = ''; }
}

// Panel "Na K4G juz lezy" w oknie akcji: pokazuje, gdzie SKU juz siedzi na K4G, gdy cel =
// K4G (przypisanie/rozlozenie/przeniesienie na gore). Dzieki temu okno akcji nie zaslania
// juz tej informacji - decyzja o docelowej polce zapada bez zamykania okna. Czysto
// informacyjny: zadnego ruchu nie robi. Zrodlo: snapshot stanow WMS (modalLokiK4g),
// fallback na tekst K4G z GT (tw_Pole8) gdy WMS nie zna rozbicia.
function akcjaRenderK4gRef(celMag) {
  const box = el('modal-akcja-k4g');
  if (!box) return;
  const ukryj = () => { box.classList.add('hidden'); box.innerHTML = ''; };
  if (celMag !== 'K4G') { ukryj(); return; }

  const loki = modalLokiK4g || [];
  if (loki.length > 0) {
    const suma = loki.reduce((s, l) => s + l.ilosc, 0);
    const gtK4g = modalProdukt?.stany_gt?.K4G?.ilosc ?? 0;
    const deficyt = Math.max(gtK4g - suma, 0);
    const wiersze = loki.map((l) =>
      `<div class="k4g-ref__row"><span class="k4g-ref__kod">${l.kod}</span>`
      + `<span class="k4g-ref__ile">${l.ilosc} szt</span></div>`).join('');
    const foot = deficyt > 0
      ? `<span>źródło: WMS</span><span class="k4g-ref__df">deficyt ${deficyt} do rozłożenia</span>`
      : `<span>źródło: WMS</span><span>Σ ${suma} szt = stan GT</span>`;
    box.innerHTML = '<div class="k4g-ref__h"><span>Na K4G już leży</span>'
      + `<span class="k4g-ref__badge">${loki.length} · ${suma} szt</span></div>`
      + wiersze + `<div class="k4g-ref__foot">${foot}</div>`;
    box.classList.remove('hidden');
    return;
  }

  // WMS nie zna rozbicia K4G - pokaz surowy tekst z pola GT (tw_Pole8), jak jest.
  const gtTekst = modalProdukt?.lokalizacja_k4g_gt;
  if (gtTekst) {
    box.innerHTML = '<div class="k4g-ref__h"><span>Na K4G już leży</span>'
      + '<span class="k4g-ref__badge">wg GT</span></div>'
      + `<div class="k4g-ref__row"><span class="k4g-ref__gt">${gtTekst}</span></div>`
      + '<div class="k4g-ref__foot"><span>źródło: GT · tw_Pole8</span>'
      + '<span>WMS nie zna rozbicia</span></div>';
    box.classList.remove('hidden');
    return;
  }

  ukryj(); // nic do pokazania (pierwsza lokalizacja K4G)
}

el('btn-modal-akcja-x').addEventListener('click', zamknijAkcje);
el('modal-akcja-overlay').addEventListener('click', (e) => {
  if (e.target === el('modal-akcja-overlay')) zamknijAkcje();
});

async function akcjaOdswiezCel() {
  if (!modalAkcjaCtx) return;
  const celMag = el('modal-akcja-magazyn').value;
  akcjaRenderK4gRef(celMag); // panel "Na K4G juz lezy" - od razu, bez czekania na fetch
  await mmZaladujLokCel(el('modal-akcja-lok'), el('modal-akcja-lok-brak'), celMag);
  if (mmCzyWms(celMag)) await mmUstawCelK4(el('modal-akcja-lok'), null, celMag, modalProdukt);
  akcjaPozostanie();
}

function akcjaPozostanie() {
  const span = el('modal-akcja-pozostanie');
  const stan = modalAkcjaCtx?.dostepne ?? 0;
  const ile = Number(el('modal-akcja-ile').value);
  const pozostanie = stan - (Number.isFinite(ile) ? ile : 0);
  span.textContent = `Na źródle: ${stan} → pozostanie: ${pozostanie}`;
  span.classList.toggle('pozostanie-blad', pozostanie < 0);
  span.classList.remove('hidden');
}

el('modal-akcja-magazyn').addEventListener('change', akcjaOdswiezCel);
el('modal-akcja-ile').addEventListener('input', akcjaPozostanie);
podlaczTypeaheadLok(el('modal-akcja-lok')); // podpowiedzi lokalizacji celu po 3 znakach
el('btn-modal-akcja-anuluj').addEventListener('click', zamknijAkcje);

el('btn-modal-akcja-wykonaj').addEventListener('click', async () => {
  if (!modalAkcjaCtx || !modalProdukt) return;
  const ctx = modalAkcjaCtx;
  const celMag = el('modal-akcja-magazyn').value;
  const ile = Number(el('modal-akcja-ile').value);
  if (!ile || ile <= 0) return;
  if (ile > ctx.dostepne) { pokazKomunikatEl('modal-akcja-komunikat', `Najwyżej ${ctx.dostepne} szt. dostępne na źródle.`, 'blad'); return; }
  if (ctx.typ === 'ext' && celMag === ctx.zrodloMag) { pokazKomunikatEl('modal-akcja-komunikat', 'Wybierz inny magazyn docelowy.', 'blad'); return; }

  // lokalizacja docelowa (gdy cel jest magazynem WMS)
  let lokCelId = null;
  if (mmCzyWms(celMag)) {
    lokCelId = await lokComboIdRozwiaz(el('modal-akcja-lok'), celMag);
    if (!lokCelId) { pokazKomunikatEl('modal-akcja-komunikat', 'Wybierz prawidłową lokalizację docelową z listy.', 'blad'); return; }
  }
  if (ctx.typ === 'wms' && celMag === ctx.zrodloMag && lokCelId === ctx.zrodloLokId) {
    pokazKomunikatEl('modal-akcja-komunikat', 'Lokalizacja docelowa jest taka sama jak źródłowa.', 'blad'); return;
  }

  // dobór operacji: w obrębie magazynu WMS / przypisanie z GT -> LOK; między magazynami -> MM
  let url, body;
  if (ctx.typ === 'pula') {
    // MM prosto z nieprzypisanej puli - polka pickowa nie jest po drodze pompowana.
    // zrodlo_dok = ktory dokument rozkladamy; backend go weryfikuje i po nim rozlicza kubelek.
    url = '/api/ruchy/rozloz';
    body = { artykul_gt_id: modalProdukt.artykul_gt_id, mag_zrodlo_pula: ctx.zrodloMag,
             zrodlo_dok: ctx.dostawa?.pz_nr ?? null, lok_cel_id: lokCelId, ilosc: ile,
             operator: operator(), artykul_symbol: modalProdukt.symbol, artykul_nazwa: modalProdukt.nazwa, artykul_ean: modalProdukt.ean ?? null };
  } else if (ctx.typ === 'gt') {
    url = '/api/ruchy/lok';
    body = { artykul_gt_id: modalProdukt.artykul_gt_id, lok_zrodlo_id: null, lok_cel_id: lokCelId, ilosc: ile,
             operator: operator(), artykul_symbol: modalProdukt.symbol, artykul_nazwa: modalProdukt.nazwa };
  } else if (ctx.typ === 'wms' && celMag === ctx.zrodloMag) {
    url = '/api/ruchy/lok';
    body = { artykul_gt_id: modalProdukt.artykul_gt_id, lok_zrodlo_id: ctx.zrodloLokId, lok_cel_id: lokCelId, ilosc: ile,
             operator: operator(), artykul_symbol: modalProdukt.symbol, artykul_nazwa: modalProdukt.nazwa };
  } else {
    ({ url, body } = mmBudujPayload({
      artykul_gt_id: modalProdukt.artykul_gt_id, symbol: modalProdukt.symbol, nazwa: modalProdukt.nazwa, ean: modalProdukt.ean ?? null,
      zrodloMag: ctx.zrodloMag, celMag, lokZrodloId: ctx.zrodloLokId, lokCelId, ilosc: ile,
    }));
  }

  const btn = el('btn-modal-akcja-wykonaj');
  btn.disabled = true;
  try {
    const wynik = await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const ok = wynik.status === 'ok';
    pokazKomunikatEl('modal-komunikat', ok ? `Wykonano${wynik.dok_gt_numer ? ` (${wynik.dok_gt_numer})` : ''}.` : `Zapisano, oczekuje GT: ${wynik.blad_opis ?? ''}`, ok ? 'ok' : 'info');
    zamknijAkcje();
    await renderModalRozklad();
    odswiezProdukty();
  } catch (err) {
    pokazKomunikatEl('modal-akcja-komunikat', err.message, 'blad');
  } finally {
    btn.disabled = false;
  }
});

// === UZUPELNIENIA K4 ===

// Kolejnosc kanalow spojna z serwerem (services/kanaly.js).
const UZUP_KANALY = [
  'DHL Connect', 'InPost', 'DPD', 'DHL', 'UPS', 'One',
  'Orlen Paczka', 'Poczta Polska', 'Packeta', 'Emag', 'nieklasyfikowane',
];

let uzupDane = []; // ostatnio pobrana lista (filtr kanalu dziala bez ponownego fetcha)

// Wypelnia select kanalu raz (opcje poza domyslnym "Wszystkie").
function uzupWypelnijKanaly() {
  const sel = el('uzup-kanal');
  if (sel.options.length > 1) return;
  for (const k of UZUP_KANALY) {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = k;
    sel.appendChild(opt);
  }
}

async function odswiezUzupelnienia() {
  uzupWypelnijKanaly();
  try {
    const { pozycje } = await api('/api/uzupelnienia');
    uzupDane = pozycje;
    renderujUzupelnienia();
  } catch (err) {
    pokazKomunikat(err.message, 'blad');
  }
}

// Renderuje liste z biezacym filtrem kanalu (klient-side na uzupDane).
function renderujUzupelnienia() {
  const kanal = el('uzup-kanal').value;
  let lista = uzupDane;
  if (kanal) {
    // tylko towary z rezerwacja w wybranym kanale; najpilniejsze (najwiecej w kanale) na gorze
    lista = uzupDane.filter((p) => (p.kanaly[kanal] || 0) > 0)
      .sort((a, b) => (b.kanaly[kanal] || 0) - (a.kanaly[kanal] || 0));
  }

  const tbody = el('uzup-tbody');
  tbody.innerHTML = '';
  el('uzup-brak').classList.toggle('hidden', lista.length > 0);
  el('uzup-licznik').textContent = kanal
    ? `${lista.length} towarów w kanale „${kanal}"`
    : `${lista.length} towarów do uzupełnienia`;

  for (const p of lista) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${p.symbol}</strong></td>
      <td class="opis">${p.nazwa ?? ''}</td>
      <td>${p.lokalizacja_gora ?? '–'}</td>
      <td>${p.lokalizacja_k4 ?? '–'}</td>
      <td>${p.stan_gora}</td>
      <td>${p.stan_k4}</td>
      <td><strong>${p.rezerwacje}</strong></td>
      <td>${p.dostepnosc}</td>
      <td>${uzupChipsKanalow(p.kanaly, kanal)}</td>
      <td class="td-akcja"><button class="btn btn-small uzup-edytuj" type="button">Edytuj</button></td>
    `;
    // ten sam modal co w Produktach (rozklad lokalizacji + akcje); modal sam dociaga
    // pelny produkt (stany_gt/zgodnosc) przez odswiezModalProdukt po artykul_gt_id
    tr.querySelector('.uzup-edytuj').addEventListener('click', () => otworzModalProdukt(p));
    tbody.appendChild(tr);
  }
}

// Chipy "kanal: ilosc" posortowane malejaco; wybrany kanal wyrozniony, reszta przygaszona.
function uzupChipsKanalow(kanaly, wybrany) {
  const wpisy = Object.entries(kanaly).sort((a, b) => b[1] - a[1]);
  if (wpisy.length === 0) return '<span class="opis">–</span>';
  return wpisy.map(([k, ilosc]) => {
    let klasa = k === 'nieklasyfikowane' ? 'badge-neutral' : 'badge-info';
    if (wybrany && k === wybrany) klasa = 'badge-ok';
    return `<span class="badge ${klasa}" style="margin:0 .2rem .2rem 0">${k}: ${ilosc}</span>`;
  }).join('');
}

el('btn-uzup-odswiez').addEventListener('click', odswiezUzupelnienia);
el('uzup-kanal').addEventListener('change', renderujUzupelnienia);

// --- stan polaczen w pasku (baza / most) + pasek instrukcji, gdy cos padnie ---
//
// /api/status jest PUBLICZNY i lekki (DB_NAME() + jeden fetch do mostu), wiec mozemy
// odpytywac go co 20 s bez obciazenia. Kropka pokazuje stan ambientowo; dopiero awaria
// rozwija pasek z konkretna instrukcja "co zrobic" - most naprawia sam operator przyciskiem
// MOST-RESTART (zob. naprawmost.ps1), wiec ta instrukcja go tam kieruje.
(function statusSrodowiska() {
  const cluster = el('status-srodowiska');
  const chipBaza = el('stat-baza');
  const chipMost = el('stat-most');
  const alert = el('srod-alert');
  if (!cluster || !chipBaza || !chipMost || !alert) return;

  const ICO = '<svg class="srod-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
    + 'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M12 9v4"/><path d="M12 17h.01"/>'
    + '<path d="M10.3 3.9 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>';

  function ustawChip(chip, ok) {
    chip.classList.toggle('ok', ok === true);
    chip.classList.toggle('bad', ok === false);
    chip.title = ok === false ? 'brak połączenia' : ok === true ? 'połączono' : 'sprawdzam…';
  }

  function pokazAlarm(s) {
    // Baza pierwsza - bez niej nie dziala nic. Instrukcja inna niz przy moscie:
    // to nie jest do naprawienia przyciskiem, wiec kierujemy do serwera GT / telefonu.
    if (!s.gt) {
      alert.innerHTML = ICO + '<div class="srod-tresc"><b>Brak połączenia z bazą Subiekta (GT).</b> '
        + 'Panel pokazuje ostatnie znane dane, ale nie odświeży stanów ani nie wystawi dokumentów. '
        + 'Zwykle wraca samo; jeśli nie — sprawdź, czy serwer Subiekta działa, albo zadzwoń po pomoc.</div>';
      alert.classList.remove('hidden');
      return;
    }
    if (!s.most) {
      alert.innerHTML = ICO + '<div class="srod-tresc"><b>Most GT nie odpowiada</b> — przesunięcia MM '
        + 'nie zaksięgują się w Subiekcie (zostaną jako niewysłane).<br>'
        + 'Na pececie (konto <b>Adm</b>): dwuklik <code>MOST-RESTART</code> na pulpicie → poczekaj do minuty → '
        + 'sprawdź, czy „Most" tu na górze zapali się na zielono.</div>';
      alert.classList.remove('hidden');
      return;
    }
    // Most odpowiada, ale OSTATNIA operacja Sfery skonczyla sie bledem - dla magazyniera to
    // to samo co "most nie dziala" (MM nie przejda), tylko z konkretna trescia. Osobny przypadek,
    // bo wczesniej ten stan byl NIEWIDOCZNY: proces zyje, wiec kropka byla zielona (2026-08-05).
    if (s.sfera?.stan === 'blad') {
      const kiedy = s.sfera.czas ? new Date(s.sfera.czas).toLocaleTimeString('pl-PL') : '—';
      alert.innerHTML = ICO + '<div class="srod-tresc"><b>Most odpowiada, ale Sfera zgłosiła błąd</b> '
        + `(${kiedy}): <code>${s.sfera.komunikat || 'bez treści'}</code>.<br>`
        + 'Jeśli to nie jest zwykłe „brak towaru na magazynie źródłowym”, przesunięcia MM będą wisieć jako niewysłane. '
        + 'Na pececie (konto <b>Adm</b>): dwuklik <code>MOST-RESTART</code> na pulpicie.</div>';
      alert.classList.remove('hidden');
      return;
    }
    alert.classList.add('hidden');
    alert.innerHTML = '';
  }

  async function odswiez() {
    try {
      const s = await api('/api/status');
      // Kropka mostu odpowiada na pytanie "czy MM przejdzie", a nie "czy proces zyje" - stad
      // blad Sfery gasi ja tak samo jak brak procesu (tresc bledu jest w pasku nizej).
      const mostOk = s.most && s.sfera?.stan !== 'blad';
      ustawChip(chipBaza, s.gt);
      ustawChip(chipMost, mostOk);
      cluster.classList.toggle('ma-awarie', !s.gt || !mostOk);
      pokazAlarm(s);
    } catch {
      // /api/status samo nie odpowiada (Node down / restart) - nie zgadujemy stanu mostu:
      // kropki na "nieznany", bez faltszywego alarmu o moscie.
      ustawChip(chipBaza, null);
      ustawChip(chipMost, null);
      cluster.classList.remove('ma-awarie');
      alert.classList.add('hidden');
    }
  }

  odswiez();
  setInterval(odswiez, 20000);
  window.addEventListener('wms-zalogowano', odswiez);
})();

// === CENY (repricer: Amazon + eMAG RO/HU/BG + Empik + Kaufland DE; Allegro — tylko odczyt) ===
// Dane liczy osobny proces (pricing/worker.js) do db/pricing.db; tu tylko odczyt + włącz/wyłącz
// automat. Backend: routes/ceny.js (na czas testów tylko admin). Nigdy nie włączamy automatu na cały katalog —
// tylko wskazane oferty (komórka) albo wszystkie rynki jednego towaru (przełącznik przy SKU).

const CENY_ZMIANY = ['podwyzka', 'podwyzka_limit', 'bez_konk_podwyzka', 'bez_konk_podwyzka_limit', 'ponad_max', 'ponad_max_limit', 'obnizka', 'obnizka_limit', 'na_min', 'na_min_limit', 'pod_min', 'cofniecie', 'szukaj_bb', 'szukaj_bb_limit', 'szukaj_bb_ponow', 'szukaj_bb_ponow_limit', 'szukaj_bb_skok', 'bb_powrot'];
const CENY_KOD_OPIS = {
  podwyzka: 'podwyżka', podwyzka_limit: 'podwyżka (schodek)', obnizka: 'obniżka', obnizka_limit: 'obniżka (schodek)',
  na_min: 'na minimum', na_min_limit: 'w stronę minimum', pod_min: 'od razu na minimum', top: 'mamy BB — bez zmiany',
  top_bez_konkurencji: 'jedyna oferta', bez_konk_podwyzka: 'jedyna oferta — podwyżka +3% (raz na dobę)', bez_konk_podwyzka_limit: 'jedyna oferta — podwyżka +3%', bez_konk_czeka: 'jedyna oferta — następne +3% za dobę', ponad_max: 'mamy BB, konkurent daleko — podwyżka +3% ponad maksimum (raz na dobę)', ponad_max_limit: 'mamy BB, konkurent daleko — podwyżka +3% ponad maksimum', ponad_max_czeka: 'mamy BB, konkurent daleko — następne +3% za dobę', top_sufit: 'mamy BB — wyżej straciliśmy BB w ostatnich 7 dniach, stoi', top_konk_nieznana: 'mamy BB — cen konkurencji eMAG nie podaje', cofniecie: 'cofnięcie podwyżki (utrata BB)', top_blokada: 'mamy BB — podwyżki wstrzymane', wojna_cenowa: 'wojna o grosze — obniżki wstrzymane na dobę', sonda: 'szukamy ceny konkurenta (+3%)', sonda_limit: 'szukamy ceny konkurenta (+3%)', bb_nasza_inna: 'BB ma nasza inna oferta — stoi', remis_fba: 'remis z FBA — stoi', remis_rotacja: 'remis, Buy Box na zmianę z konkurentem — stoi', pod_podloga: 'BB pod naszą podłogą — stoi',
  szukaj_bb: 'nikt nie ma BB — szukamy go w dół (−2%)', szukaj_bb_limit: 'nikt nie ma BB — szukamy go w dół (schodek)', szukaj_bb_ponow: 'nikt nie ma BB — ponowne wysłanie ceny', szukaj_bb_ponow_limit: 'nikt nie ma BB — ponowne wysłanie ceny', szukaj_bb_skok: 'nikt nie ma BB — powrót do ceny, przy której BB był nasz (doba)',
  szukaj_czeka: 'nikt nie ma BB — czekamy, aż Amazon pokaże cenę', bb_powrot: 'szukanie BB do minimum bez skutku — powrót', szukaj_pauza: 'nikt nie ma BB — przerwa po nieudanym szukaniu', szukaj_na_min: 'nikt nie ma BB — cena na minimum',
  przegrana_nie_cena: 'tańsi, a bez BB', brak_danych: 'brak danych o BB', brak_ceny: 'brak naszej ceny', brak_pasa: 'brak min/max',
  bez_konkurencji: 'w pasie (konkurencji nie widać)', top_raport: 'cena OK (raport)', korekta: 'ręczna zmiana ceny',
};
const CENY_AKCJE = {
  automat_wl: 'włączył automat', automat_wyl: 'wyłączył automat',
  strategia_nowa: 'utworzył strategię (podgląd)', strategia_zmiana: 'zmienił strategię', strategia_aktywna: 'AKTYWOWAŁ strategię',
  strategia_podglad: 'przełączył strategię na podgląd', strategia_usun: 'usunął strategię', strategia_przypisz: 'przypisał strategię',
  strategia_zdejmij: 'zdjął strategię', strategia_koniec: 'koniec strategii',
  powiazanie: 'powiązał z innym towarem GT', powiazanie_potw: 'potwierdził powiązanie z GT', powiazanie_usun: 'usunął powiązanie z GT',
  wysylanie_wl: 'włączył WYSYŁANIE cen na Amazona', wysylanie_wyl: 'wyłączył wysyłanie cen',
  korekta_ceny: 'zmienił cenę ręcznie', granice: 'zmienił granice automatu',
  konkurencja: 'zmienił sprawdzanie konkurencji', scisk: 'zmienił ścisk (śledzenie sprzedawcy)', przebicie: 'zmienił przebicie automatu', raport_top_allegro: 'wgrał raport Top ofert Allegro',
};
// Wybrany kanał (marketplace) pamiętamy w przeglądarce — wygoda jednego stanowiska, nie stan systemu.
let cenyKanalWybor = (() => { try { return localStorage.getItem('wms-ceny-kanal') || ''; } catch { return ''; } })();
let cenySort = (() => { try { return localStorage.getItem('wms-ceny-sort') || ''; } catch { return ''; } })();
let cenyNrZapytania = 0;
let cenyStrona = 1, cenyKluczFiltrow = '';
let cenyZakres = 'automat', cenySytuacja = 'wszystkie', cenyWidok = 'pulpit', cenySzukajTimer = null, cenyDane = null, cenyKartaTw = null, cenyKartaRynek = null;

// Waluta kanału przychodzi z backendu (pricing/kolumny.js); kod rynku tylko dla starych odpowiedzi/logu.
const cenyWaluta = (o) => (o && typeof o === 'object' ? o.waluta || cenyWaluta(o.rynek) : o === 'PL' ? 'zł' : o === 'RO' ? 'RON' : '€');
const cenyKanal = (o) => o.kanal_nazwa || `Amazon ${o.rynek}`;
// Cena docelowa, gdy pierwszy krok jest krótszy (schodek −5% / +10% na przebieg).
const cenyMaCel = (o) => o.cena_cel != null && Math.abs(o.cena_cel - o.cena_nowa) >= 0.005;
function cenyCelHtml(o, w) {
  if (!cenyMaCel(o)) return '';
  return `<div class="ceny-cel" title="Dokąd automat zmierza schodkami">cel ${cenyLiczba(o.cena_cel)} ${w}${o.zysk_cel != null ? ` · zysk ${cenyLiczba(o.zysk_cel)} zł` : ''}</div>`;
}
// Niewysłana decyzja: na górze cena, do której automat dojdzie, pod nią drobno najbliższy schodek.
// Było odwrotnie — schodek stał pierwszy z dopiskiem „podpowiedź:” i czytało się go jak cenę do
// ustawienia (user 2026-10-18: „podpowiedź ▼ 37,04 €” przy celu 34,58 €).
const cenyPropozycja = (o) => (cenyMaCel(o) ? { cena: o.cena_cel, zysk: o.zysk_cel, krok: true } : { cena: o.cena_nowa, zysk: o.zysk_nowa, krok: false });
const cenyPropozycjaEtykieta = (o, p) => (o.auto ? (p.krok ? 'cel ' : '') : 'podpowiedź: ');
function cenyKrokHtml(o, w) {
  return `<div class="ceny-krok" title="Automat zmienia cenę schodkami (zwykle najwyżej −5% / +10% na przebieg) — to cena w najbliższym przebiegu">1. krok ${cenyLiczba(o.cena_nowa)} ${w}${o.zysk_nowa != null ? ` · zysk ${cenyLiczba(o.zysk_nowa)} zł` : ''}</div>`;
}

// Stan z GT pod nazwą towaru: Razem (K4+K4G+MAG+LS, bez BRK) i półka zbioru K4 z rezerwacją.
// tylkoRazem — w macierzy sam stan „razem” (decyzja usera 2026-10-15); K4 z rezerwacją zostaje na karcie SKU.
// Koszt: średnia dostaw na stanie, zestaw — suma składników (services/zestawy-model.js); obok cena z kartoteki,
// gdy się różni.
function kosztZestawuOpis(w) {
  const zl = (x) => Number(x || 0).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (w.kosztZrodlo === 'skladniki') return ` <span class="hint" title="Zestaw: suma kosztów składników (średnia dostaw na stanie) × ilość w zestawie">ze składników · kartoteka zestawu ${zl(w.kosztKartoteka)} zł</span>`;
  if (w.kosztZrodlo === 'dostawy' && Math.abs((w.kosztKartoteka || 0) - (w.koszt || 0)) >= 0.01) return ` <span class="hint" title="Średnia ważona dostaw, które leżą na stanie (K4+K4G+MAG+LS)">średnia dostaw · kartoteka ${zl(w.kosztKartoteka)} zł</span>`;
  if (w.kosztUwaga) return ` <span class="hint">z kartoteki zestawu (${w.kosztUwaga})</span>`;
  return '';
}

function cenyStanTekst(s, { tylkoRazem = false } = {}) {
  if (s === undefined) return '';                    // backend bez pola (przed restartem WMS)
  if (!s) return 'stan: — <span class="hint">(GT nie odpowiada)</span>';
  // Zestaw: stan = ile kompletów da się złożyć ze składników (tak liczy Sellasist), nie stan GT zestawu.
  const zest = !s.zestaw ? '' : s.sklad_nieokreslony
    ? ' <span class="hint" title="Zestaw bez składu w GT — pokazany własny stan zestawu">zestaw?</span>'
    : ` <span class="hint" title="Zestaw: tyle kompletów da się złożyć ze składników (stan − rezerwacje na K4+K4G+MAG+LS) — tyle samo Sellasist wystawia na platformy${s.zmontowane ? `; zmontowanych w GT: ${s.zmontowane}` : ''}">zestaw</span>`;
  if (tylkoRazem) return `stan: <b>${s.razem}</b>${zest}`;
  if (s.zestaw) return `stan: <b>${s.razem}</b>${zest} do złożenia${s.zmontowane ? ` · zmontowanych ${s.zmontowane}` : ''}`;
  return `stan: <b>${s.razem}</b> razem · K4 <b>${s.k4}</b>${s.k4_rez ? ` (rez. ${s.k4_rez})` : ''}`;
}

// Godzina (dziś) albo data z godziną — czas z bazy jest w UTC, dataZBazy przelicza na lokalny.
function cenyGodzina(s) {
  const d = dataZBazy(s);
  if (!d) return '—';
  const g = d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? g : `${d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' })} ${g}`;
}
const cenyLiczba = (v, d = 2) => (v == null ? '—' : Number(v).toLocaleString('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d }));
const cenyEsc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Allegro PL i rynki CZ/SK/HU tej samej oferty (platforma 'allegro_zagr', pricing/allegro-zagranica.js) — konkurencja
// z Niezbędnika pokazuje się tak samo; raport Top ofert jest tylko dla PL.
const cenyAllegro = (o) => o.platforma === 'allegro' || o.platforma === 'allegro_zagr';

async function odswiezCeny() {
  if (cenyWidok === 'pulpit') return odswiezCenyPulpit();   // public/desktop/ceny-pulpit.js
  if (cenyWidok === 'strategie') return odswiezCenyStrategie();   // public/desktop/ceny-strategie.js
  if (cenyWidok === 'wystawianie') return odswiezCenyWystawianie();   // public/desktop/ceny-wystawianie.js
  if (cenyWidok === 'sciezka') return odswiezCenySciezka();   // public/desktop/ceny-sciezka.js
  if (cenyWidok === 'kontrola') return odswiezCenyKontrola();   // public/desktop/ceny-kontrola.js
  if (cenyWidok === 'sklep') return odswiezCenySklep();   // public/desktop/ceny-sklep.js
  if (cenyWidok === 'log') return odswiezCenyLog();
  if (cenyWidok === 'karta') return odswiezCenyKarta();
  if (cenyWidok === 'powiazania') return odswiezCenyPowiazania();
  const q = el('ceny-szukaj').value.trim();
  // Strona macierzy: zmiana zakresu, sytuacji, kanału, sortu albo wyszukiwania wraca na pierwszą;
  // „Odśwież” i powrót z karty SKU zostają na tej, na której się było.
  const klucz = JSON.stringify([cenyZakres, cenySytuacja, q, cenyKanalWybor, cenySort]);
  if (klucz !== cenyKluczFiltrow) { cenyKluczFiltrow = klucz; cenyStrona = 1; }
  const qs = new URLSearchParams({ zakres: cenyZakres, sytuacja: cenySytuacja, ...(q ? { q } : {}), ...(cenyKanalWybor ? { kanal: cenyKanalWybor } : {}), ...(cenySort ? { sort: cenySort } : {}), ...(cenyStrona > 1 ? { strona: cenyStrona } : {}) });
  // Szybkie klikanie chipów: spóźniona odpowiedź starszego zapytania nie nadpisuje nowszego widoku.
  const nr = ++cenyNrZapytania;
  try {
    const d = await api(`/api/ceny/macierz?${qs}`);
    if (nr !== cenyNrZapytania) return;
    if (d.strona) cenyStrona = d.strona;   // backend przycina stronę spoza zakresu do ostatniej
    cenyDane = d; renderujCeny(d);
  } catch (err) { if (nr === cenyNrZapytania) pokazKomunikat(err.message, 'blad'); }
}

// Strony macierzy — układ jak w Produktach (← Poprzednia · zakres · Następna →), nad tabelą i pod nią.
// Stary backend (bez `stron`) — pasków nie ma, zostaje wiersz „Pokazano X z Y” w tabeli.
function cenyRenderujStrony(d) {
  const jest = d.stron > 1;
  const od = ((d.strona || 1) - 1) * (d.na_strone || 0) + 1;
  for (const id of ['ceny-strony-gora', 'ceny-strony-dol']) {
    const box = el(id);
    box.classList.toggle('hidden', !jest);
    box.innerHTML = !jest ? ''
      : `<button type="button" class="btn btn-small" data-ceny-strona="${d.strona - 1}"${d.strona <= 1 ? ' disabled' : ''}>← Poprzednia</button>`
      + `<span>towary ${od}–${od + d.wiersze.length - 1} z ${d.razem} · strona ${d.strona} z ${d.stron}</span>`
      + `<button type="button" class="btn btn-small" data-ceny-strona="${d.strona + 1}"${d.strona >= d.stron ? ' disabled' : ''}>Następna →</button>`;
  }
}

// Niezbędnik (ceny konkurencji Allegro dla ofert z automatem): pakiet, ostatni raport, błąd nowszy od raportu.
function cenyNiezbednikTekst(n) {
  if (!n || (!n.pakiet && !n.ostatni && !n.blad)) return '';
  const pak = n.pakiet ? `zostało ${cenyLiczba(n.pakiet.remaining, 0)} sprawdzeń${n.pakiet.valid_until ? ` do ${new Date(n.pakiet.valid_until).toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', timeZone: 'UTC' })}` : ''}` : '';
  const ost = n.trwa ? 'raport w toku' : n.ostatni ? `raport ${cenyGodzina(n.ostatni.czas)} (${n.ostatni.eanow} EAN)` : '';
  const bl = n.blad && (!n.ostatni || n.blad.czas > n.ostatni.czas) ? ` <span class="ceny-blad">${cenyEsc(n.blad.wartosc)}</span>` : '';
  return ` · <span title="Ceny konkurencji Allegro z Niezbędnika — tylko oferty z automatem, w godzinach ${n.okno ? n.okno.join('–') : '7–23'}">Niezbędnik ${[pak, ost].filter(Boolean).join(' · ')}</span>${bl}`;
}

function renderujCeny(d) {
  const przebieg = d.przebieg ? `ostatni przebieg ${formatDatetime(d.przebieg.czas)}` : 'repricer jeszcze nie ruszył';
  const pelna = d.obserwacja_pelna ? ` · pełna obserwacja katalogu ${formatDatetime(d.obserwacja_pelna.czas)}` : '';
  const blad = d.blad && (!d.przebieg || d.blad.czas > d.przebieg.czas) ? ` · <span class="ceny-blad">błąd: ${cenyEsc(d.blad.wartosc)}</span>` : '';
  // Platformy z własną synchronizacją listy: godzina ostatniej albo błąd, jeśli przyszedł po niej.
  const platforma = (nazwa, x = {}) => (x.blad && (!x.sync || x.blad.czas > x.sync.czas) ? ` · <span class="ceny-blad">${nazwa}: ${cenyEsc(x.blad.wartosc)}</span>`
    : x.sync ? ` · ${nazwa} ${cenyGodzina(x.sync.czas)}` : '');
  el('ceny-stan').innerHTML = przebieg + pelna + blad + platforma('eMAG', d.emag) + platforma('Empik', d.empik) + platforma('Allegro', d.allegro) + platforma('Kaufland', d.kaufland)
    + cenyNiezbednikTekst(d.niezbednik);
  cenyRenderujFiltry(d);
  cenyRenderujSort(d);
  el('ceny-hamulec').classList.toggle('hidden', d.wysylanie !== false);
  cenyRenderujKanaly(d);

  const kolumny = d.kolumny || d.rynki.map((r) => ({ klucz: r, nazwa: `Amazon ${r}` }));
  // Kolumny bez żadnej oferty w tym widoku (np. IT/ES/NL przy „Z automatem”) chowamy — przy 7 rynkach
  // macierz nie mieściła się na ekranie. Pusty widok = wszystkie kolumny (nagłówek ma sens dalej).
  const zOfertami = kolumny.filter((k) => d.wiersze.some((t) => t.rynki[k.klucz]));
  const widoczne = zOfertami.length ? zOfertami : kolumny;
  const ukryte = kolumny.filter((k) => !widoczne.includes(k));
  el('ceny-ukryte').textContent = ukryte.length ? `Ukryte kolumny bez ofert w tym widoku: ${ukryte.map((k) => k.nazwa).join(', ')}` : '';
  el('ceny-thead').innerHTML = `<tr><th>Towar</th>${widoczne.map((k) => `<th>${cenyEsc(k.nazwa)}${k.tylko_odczyt ? ' <span class="ceny-odczyt" title="Tylko odczyt — repricer obserwuje, cen nie zmienia" aria-label="tylko odczyt">👁</span>' : ''}${k.wysylka_wstrzymana ? ' <span class="ceny-odczyt" title="Automat da się włączyć i liczy ceny, ale wysyłka cen na ten kanał jest wstrzymana do decyzji" aria-label="wysyłka wstrzymana">⏸</span>' : ''}</th>`).join('')}</tr>`;
  const tbody = el('ceny-tbody');
  tbody.innerHTML = '';
  const brak = el('ceny-brak');
  brak.classList.toggle('hidden', d.wiersze.length > 0);
  brak.textContent = el('ceny-szukaj').value.trim() ? 'Nic nie pasuje do wyszukiwania.'
    : cenyZakres === 'automat' && kolumny.every((k) => k.tylko_odczyt) ? 'Na tym kanale repricer tylko obserwuje — automatu nie da się włączyć. Wybierz zakres „Wszystkie ze stanem”.'
    : cenyZakres === 'automat' && cenySytuacja === 'wszystkie' ? 'Automat nie jest jeszcze włączony dla żadnej oferty. Wyszukaj SKU albo wybierz „Wszystkie ze stanem” i włącz przełącznik w komórce.'
      : 'Brak ofert w tym zakresie i sytuacji.';
  for (const t of d.wiersze) tbody.appendChild(cenyWiersz(t, widoczne.map((k) => k.klucz)));
  // licznik zakładki „Do powiązania" — widoczny od razu, nie dopiero po wejściu w nią
  api('/api/ceny/powiazania').then((p) => { el('ceny-l-powiazania').textContent = p.bez.length + p.do_potwierdzenia.length || ''; }).catch(() => {});
  cenyRenderujStrony(d);
  if (d.razem > d.wiersze.length && !d.stron) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="${widoczne.length + 1}" class="hint">Pokazano ${d.wiersze.length} z ${d.razem} — zawęź wyszukiwaniem.</td>`;
    tbody.appendChild(tr);
  }
}

// Kolejność wierszy (Domyślnie / Stan ↓) — lista z backendu (pricing/filtry-cen.js SORTY), wybór pamiętany
// na tym komputerze. Stary backend (bez pola) = brak przełącznika.
function cenyRenderujSort(d) {
  const box = el('ceny-sort');
  if (!d.sorty) { box.innerHTML = ''; return; }
  cenySort = d.sort || '';
  box.innerHTML = '<span class="hint">Sortuj:</span>' + d.sorty.map((k) => `<button type="button" class="ceny-chip${k.klucz === cenySort ? ' aktywny' : ''}"
    data-ceny-sort="${cenyEsc(k.klucz)}" title="${cenyEsc(k.opis)}">${cenyEsc(k.nazwa)}</button>`).join('');
  box.querySelectorAll('[data-ceny-sort]').forEach((b) => b.addEventListener('click', () => {
    cenySort = b.dataset.cenySort;
    try { localStorage.setItem('wms-ceny-sort', cenySort); } catch { /* bez pamięci — trudno */ }
    odswiezCeny();
  }));
}

// Chipy zakresu (Z automatem / Ręczne / Wszystkie) i sytuacji — nazwy, opisy i liczniki z backendu
// (pricing/filtry-cen.js), żeby lista sytuacji żyła w jednym miejscu. Stary backend (bez pól) = pusto.
function cenyRenderujFiltry(d) {
  const rysuj = (box, lista, wybor, atr, ustaw) => {
    if (!lista) { box.innerHTML = ''; return; }
    box.innerHTML = lista.map((k) => `<button type="button" class="ceny-chip${k.klucz === wybor ? ' aktywny' : ''}${k.n || k.klucz === wybor ? '' : ' zero'}"
      data-${atr}="${cenyEsc(k.klucz)}"${k.opis ? ` title="${cenyEsc(k.opis)}"` : ''}>${cenyEsc(k.nazwa)} <b>${k.n}</b></button>`).join('');
    box.querySelectorAll(`[data-${atr}]`).forEach((b) => b.addEventListener('click', () => { ustaw(b.getAttribute(`data-${atr}`)); odswiezCeny(); }));
  };
  if (d.zakres) cenyZakres = d.zakres;
  if (d.sytuacja) cenySytuacja = d.sytuacja;
  rysuj(el('ceny-zakresy'), d.zakresy, cenyZakres, 'ceny-zakres', (k) => { cenyZakres = k; });
  rysuj(el('ceny-sytuacje'), d.sytuacje, cenySytuacja, 'ceny-sytuacja', (k) => { cenySytuacja = k; });
}

// Chipy kanałów: Wszystkie · Amazon — wszystkie · DE FR IT ES NL PL · eMAG RO. Liczba = ile towarów
// w kanale przechodzi bieżący filtr. Backend bez pola (przed restartem WMS) = brak paska.
function cenyRenderujKanaly(d) {
  const box = el('ceny-kanaly');
  if (!d.kanaly) { box.innerHTML = ''; return; }
  if ((d.kanal || '') !== cenyKanalWybor) cenyKanalWybor = d.kanal || '';   // nieznany kanał → wszystkie
  box.innerHTML = d.kanaly.map((k) => `<button type="button" class="ceny-chip ceny-kanal${k.rynek ? ' rynek' : ''}${k.klucz === cenyKanalWybor ? ' aktywny' : ''}${k.n ? '' : ' zero'}"
    data-ceny-kanal="${cenyEsc(k.klucz)}">${cenyEsc(k.nazwa)} <b>${k.n}</b></button>`).join('');
  box.querySelectorAll('[data-ceny-kanal]').forEach((b) => b.addEventListener('click', () => {
    cenyKanalWybor = b.dataset.cenyKanal;
    try { localStorage.setItem('wms-ceny-kanal', cenyKanalWybor); } catch { /* bez pamięci — trudno */ }
    odswiezCeny();
  }));
}

// Wszystkie oferty towaru, także z wierszy dodatkowych (druga oferta tego samego SKU na rynku).
const cenyOfertyTowaru = (t) => [t.rynki, ...(t.dodatkowe || [])].flatMap(Object.values);

function cenyWiersz(t, rynki) {
  const tr = document.createElement('tr');
  const oferty = cenyOfertyTowaru(t).filter((o) => !o.tylko_odczyt);   // automat tylko tam, gdzie wolno
  const wl = oferty.filter((o) => o.auto).length;
  const td0 = document.createElement('td');
  td0.className = 'ceny-towar';
  // Miniatura z tego samego źródła co Zebra (/api/produkty/:tw_Id/zdjecie — Sellasist po SKU, cache na
  // dysku). To podgląd: brak zdjęcia albo błąd = ramka znika, wiersz wygląda jak dawniej. Klik = karta SKU
  // (decyzja usera 2026-10-19; wcześniej otwierał duże zdjęcie w nowej karcie przeglądarki).
  td0.innerHTML = `<div class="ceny-towar-flex"><button type="button" class="ceny-miniatura" title="Karta SKU">`
    + `<img src="/api/produkty/${Number(t.tw_id)}/zdjecie?rozmiar=mini" alt="" loading="lazy" onerror="this.parentElement.remove()"></button>`
    + `<div class="ceny-towar-tresc"><button type="button" class="ceny-symbol ceny-link-karta" title="Karta SKU">${cenyEsc(t.symbol)}</button><div class="ceny-nazwa" title="${cenyEsc(t.nazwa)}">${cenyEsc(t.nazwa)}</div></div></div>`;
  const tresc = td0.querySelector('.ceny-towar-tresc');
  td0.querySelectorAll('.ceny-link-karta, .ceny-miniatura').forEach((b) => b.addEventListener('click', () => cenyOtworzKarte(t.tw_id)));
  tresc.insertAdjacentHTML('beforeend', `<div class="ceny-stan" title="Razem = K4 + K4G + MAG + LS (bez BRK)">${cenyStanTekst(t.stan_gt, { tylkoRazem: true })}</div>`);
  if (oferty.length) {
    const lbl = document.createElement('label');
    lbl.className = 'ceny-auto-wiersz';
    lbl.appendChild(cenyPrzelacznik(wl === oferty.length ? 'on' : wl ? 'czesc' : '', `Automat dla wszystkich rynków ${t.symbol}`,
      () => cenyUstawAutomat(oferty, wl !== oferty.length)));
    lbl.append(` automat ${wl}/${oferty.length}`);
    tresc.appendChild(lbl);
  }
  tr.appendChild(td0);
  for (const r of rynki) tr.appendChild(cenyKomorka(t.rynki[r], r));
  if (!t.dodatkowe?.length) return tr;
  // Druga i kolejna oferta tego towaru na tym samym rynku — osobny wiersz pod towarem (decyzja usera 2026-10-20),
  // inaczej jej cena, decyzja i automat nie byłyby nigdzie w macierzy widoczne.
  const fr = document.createDocumentFragment();
  fr.appendChild(tr);
  t.dodatkowe.forEach((rzad, i) => {
    const wiersze = rynki.filter((r) => rzad[r]);
    if (!wiersze.length) return;
    const d = document.createElement('tr');
    d.className = 'ceny-dodatkowy';
    const td = document.createElement('td');
    td.className = 'ceny-towar';
    const sku = [...new Set(wiersze.map((r) => rzad[r].sku))];
    td.innerHTML = `<div class="ceny-dodatkowa-et">↳ ${i ? `${i + 2}. oferta` : 'druga oferta'} ${cenyEsc(t.symbol)}</div>`
      + `<div class="hint" title="${cenyEsc(sku.join(', '))}">${cenyEsc(sku.join(', '))}</div>`;
    d.appendChild(td);
    for (const r of rynki) d.appendChild(cenyKomorka(rzad[r], r));
    fr.appendChild(d);
  });
  return fr;
}

// Wysłana decyzja nowsza niż obserwacja = Amazon przyjął cenę, ale jeszcze jej nie widzieliśmy.
// Pokazujemy ją od razu jako obecną (z marżą i zyskiem przy nowej cenie), z dopiskiem
// „czeka na potwierdzenie”; worker sprawdza ofertę ponownie kilka minut po wysłaniu.
function cenyPoWyslaniu(o) {
  if (!o.wyslano || !o.dec_czas || (o.obs_czas && o.obs_czas > o.dec_czas)) return o;
  return { ...o, cena: o.cena_nowa, marza: o.marza_nowa, zysk: o.zysk_nowa, kod: 'wyslano', kod_dec: o.kod, czeka: true };
}

// Platforma wstrzymała ofertę: eMAG „Invalid price” / produkt Blocked / Draft, Kaufland — cena do sprawdzenia. Oferta
// eMAG wstrzymana (`wstrzymana`) wypada z automatu i obserwacji do czasu, aż eMAG ją zwolni — stąd dopisek.
const cenyPowodBlokady = (b) => (/^Blocked/.test(b) ? 'produkt zablokowany — powód w panelu eMAG'
  : /^Draft/.test(b) ? 'produkt w szkicu — brak zdjęcia lub opisu'
  : /too low/i.test(b) ? 'cena zbyt niska' : /price_check_needed/.test(b) ? 'cena do sprawdzenia' : 'cena odrzucona');
const cenyBlokadaHtml = (o) => (o.blokada ? `<div class="ceny-dec dol" title="${cenyEsc([o.blokada, o.walidacja].filter(Boolean).join('\n'))}">⚠ ${o.platforma === 'emag' ? 'eMAG' : o.platforma === 'kaufland' ? 'Kaufland' : 'platforma'} wstrzymał ofertę: ${cenyPowodBlokady(o.blokada)}${o.wstrzymana ? ' · automat stoi, dopóki nie zwolni' : ''}</div>` : '');

// Allegro: cena Top oferty z raportu „Czynniki Top oferty” (wgrywany z ekranu, pricing/allegro-top.js).
// Różnicę liczymy od naszej ceny TERAZ: cena Top to cena konkurenta, nasza mogła się od raportu zmienić.
function cenyTopTekst(o, w) {
  const t = o.top;
  // Cena Top = cena naszej drugiej oferty tego towaru → Top ma nasze konto (worker: bb_nasza_inna), nie schodzimy.
  if (t.cena != null && o.bb_nasza_inna) return { cel: false, tekst: `Top ${cenyLiczba(t.cena)} ${w} — nasza druga oferta` };
  if (t.cena != null) {
    const r = o.cena > 0 ? o.cena - t.cena : null;
    return { cel: true, tekst: `Top ${cenyLiczba(t.cena)} ${w}${r == null ? '' : r > 0.005 ? ` (−${cenyLiczba(r)})` : ' (my już nie drożej)'}` };
  }
  if (/odpowiedni/i.test(t.ocena || '')) {
    const inna = o.cena > 0 && t.cena_nasza != null && Math.abs(o.cena - t.cena_nasza) >= 0.005;
    return { cel: false, tekst: inna ? `cena OK (raport) przy ${cenyLiczba(t.cena_nasza)} ${w}` : 'cena OK (raport)' };
  }
  return { cel: false, tekst: `Top: ${t.ocena || 'brak oceny ceny'}` };
}
function cenyTopTytul(o, w) {
  const t = o.top;
  return `Raport „Czynniki Top oferty” z ${formatDatetime(t.czas)}${t.aktualny ? '' : ` — starszy niż ${t.waznosc_h} h, repricer go już nie używa`}`
    + `; nasza cena wtedy ${t.cena_nasza != null ? `${cenyLiczba(t.cena_nasza)} ${w}` : '—'}, różnica w cenie ${t.roznica != null ? cenyLiczba(t.roznica) : '—'}`
    + (t.do_poprawy.length ? `; poza ceną do poprawy: ${t.do_poprawy.join(', ')}` : '');
}
function cenyTopKartaHtml(o, w) {
  const t = o.top, tt = cenyTopTekst(o, w);
  const r = t.cena != null && o.cena > 0 && !o.bb_nasza_inna ? o.cena - t.cena : null;
  return `<span>${t.cena != null ? `Top oferta: <b>${cenyLiczba(t.cena)} ${w}</b>${o.bb_nasza_inna ? ' — ta sama cena co nasza druga oferta: Top ma najpewniej ona, nie schodzimy' : ''}` : `<b>${cenyEsc(tt.tekst)}</b>`}</span>
      ${r != null ? `<span class="ceny-m">do Top: ${r > 0.005 ? `−${cenyLiczba(r)} ${w}` : 'nasza cena już nie wyżej'}</span>` : ''}
      <span class="ceny-m${t.aktualny ? '' : ' ceny-blad'}">raport z ${cenyGodzina(t.czas)}${t.aktualny ? '' : ` — nieaktualny (ponad ${t.waznosc_h} h), repricer go nie używa`}</span>
      ${t.do_poprawy.length ? `<span class="ceny-m">poza ceną do poprawy: ${cenyEsc(t.do_poprawy.join(', '))}</span>` : ''}
      <span class="hint">z raportu Allegro Analytics — przez API Allegro cen innych sprzedawców nie podaje</span>`;
}

// Allegro + Niezbędnik: najtańszy konkurent po filtrach (Smart, nowe, firmy, stan ≥ 3, ze sprzedażą; bez naszych kont).
function cenyKonkKomorka(o, w) {
  const k = o.konkurencja.wynik;
  const naj = k.lista[0];
  const tyt = `Niezbędnik ${formatDatetime(k.czas)}: ${k.konkurentow} konkurentów po filtrach z ${k.wszystkich ?? '?'} ofert${k.aktualny ? '' : ' — wynik nieaktualny, repricer go nie używa'}`;
  if (!naj) return `<div class="ceny-m${k.aktualny ? '' : ' ceny-nieaktualne'}" title="${cenyEsc(tyt)}">konkurencji brak · ${cenyGodzina(k.czas)}</div>`;
  const r = o.cena > 0 ? o.cena - naj.cena : null;
  return `<div class="ceny-bb${k.aktualny ? '' : ' ceny-nieaktualne'}" title="${cenyEsc(tyt)}">konk. ${cenyLiczba(naj.cena)} ${w}${r != null && r > 0.005 ? ` (−${cenyLiczba(r)})` : ''} · ${cenyGodzina(k.czas)}</div>`;
}
const cenyPrzebicieTekst = (p) => (p === 0 ? 'remis' : p === 0.01 ? '1 gr' : `${cenyLiczba(p)} zł`);
function cenyKonkKartaHtml(o, w) {
  const k = o.konkurencja?.wynik;
  if (!k || !k.czas) {
    return k?.zlecono ? `<span class="hint">sprawdzenie w Niezbędniku zlecone ${cenyGodzina(k.zlecono)} — wynik w najbliższym przebiegu</span>` : '';
  }
  const pom = Object.entries({ nasze: 'nasze', stan: 'stan < 3', prywatne: 'prywatne' })
    .filter(([x]) => k.pomin[x]).map(([x, n]) => `${n}: ${k.pomin[x]}`).join(', ');
  const sl = String(o.sledz || '').toLowerCase();
  const wiersze = k.lista.map((c) => `<tr${sl && String(c.login || '').toLowerCase() === sl ? ' class="ceny-scisk" title="Śledzony sprzedawca (ścisk)"' : ''}><td>${sl && String(c.login || '').toLowerCase() === sl ? '🎯 ' : ''}${cenyEsc(c.login || '?')}${c.ss ? ' <span class="hint" title="Super Sprzedawca">SS</span>' : ''}</td><td><b>${cenyLiczba(c.cena)}</b></td><td>${c.stan ?? '—'}</td><td>${c.popularnosc ?? '—'}</td></tr>`).join('');
  const nasza = k.nasze.find((x) => String(x.oferta) === String(o.asin));
  const inneNasze = k.nasze.filter((x) => String(x.oferta) !== String(o.asin));
  return `<span class="ceny-m${k.aktualny ? '' : ' ceny-blad'}">Niezbędnik ${cenyGodzina(k.czas)}${k.aktualny ? '' : ' — nieaktualne, repricer tego nie używa'} · ${k.konkurentow} konkurentów z ${k.wszystkich ?? '?'} ofert${pom ? ` (pominięte: ${pom})` : ''}</span>
      ${k.blad ? `<span class="ceny-m ceny-blad">ostatnie sprawdzenie nieudane: ${cenyEsc(k.blad)}</span>` : ''}
      ${wiersze ? `<table class="tabela ceny-tab-konk"><thead><tr><th>Sprzedawca</th><th>Cena ${w}</th><th>Stan</th><th title="Popularność w wynikach Allegro (kupione ostatnio)">Sprz.</th></tr></thead><tbody>${wiersze}</tbody></table>` : '<span class="hint">nikt inny nie sprzedaje tego EAN-u (po filtrach)</span>'}
      <span class="${k.nasze.length ? 'hint' : 'ceny-m ceny-blad'}">${nasza ? `nasza oferta w wynikach: ${cenyLiczba(nasza.cena)} ${w}` : k.nasze.length ? 'tej oferty nie ma w wynikach (jest inna nasza)' : 'wyszukiwanie po EAN nie znalazło żadnej naszej oferty — repricer pomija ten wynik (brak danych)'}</span>
      ${inneNasze.length ? `<span class="ceny-m" title="Nasze konta nie są konkurencją — repricer ich nie przebija">nasze inne oferty: ${inneNasze.map((x) => `${cenyEsc(x.login || '?')} ${cenyLiczba(x.cena)} ${w}`).join(', ')} — nie konkurujemy</span>` : ''}`;
}
function cenyKonkUstawieniaHtml(o) {
  const k = o.konkurencja;
  if (!k) return '';
  const kw = ![0, 0.01].includes(k.przebicie);
  return `<form class="ceny-konk-ust" data-ceny-konk="${o.id}" novalidate><span class="ceny-et">Konkurencja (Niezbędnik)</span>
      <div class="ceny-reczne-wiersz">sprawdzaj co <select name="co_h" aria-label="Jak często sprawdzać konkurencję">${[1, 2, 3, 4].map((h) => `<option value="${h}"${h === k.co_h ? ' selected' : ''}>${h} h${h === 4 ? ' (domyślnie)' : ''}</option>`).join('')}</select>
        przebicie <select name="tryb" aria-label="O ile przebijać konkurenta"><option value="0"${k.przebicie === 0 ? ' selected' : ''}>remis</option><option value="0.01"${k.przebicie === 0.01 ? ' selected' : ''}>1 gr (domyślnie)</option><option value="kwota"${kw ? ' selected' : ''}>kwota…</option></select>
        <input type="text" inputmode="decimal" name="kwota" autocomplete="off" class="${kw ? '' : 'hidden'}" value="${kw ? cenyLiczba(k.przebicie) : ''}" placeholder="0,50" aria-label="Kwota przebicia"> <span class="${kw ? '' : 'hidden'}" data-zl>zł</span>
        <button class="btn btn-small">Zapisz</button></div>
      ${o.platforma === 'allegro' ? `<div class="ceny-reczne-wiersz" data-ceny-scisk>🎯 ścisk — śledź sprzedawcę <input type="text" name="sledz" autocomplete="off" value="${cenyEsc(o.sledz || '')}" placeholder="login Allegro" aria-label="Login śledzonego sprzedawcy" title="Cena równo z tym sprzedawcą, podłoga marża 0%. Puste = zwykły automat."> <button type="button" class="btn btn-small" data-scisk-zapisz>${o.sledz ? 'Zmień' : 'Włącz'}</button>${o.sledz ? ' <button type="button" class="btn btn-small" data-scisk-wyl>Wyłącz</button>' : ''}</div>` : ''}
      <span class="ceny-m">${o.auto ? `sprawdzamy w godzinach ${k.okno.join('–')}${k.rytm?.powod ? ` · teraz co ${k.rytm.h} h (${cenyEsc(k.rytm.powod)})` : ''}` : 'sprawdzamy tylko oferty z włączonym automatem'}${k.ean ? ` · EAN ${cenyEsc(k.ean)}${k.ean_zrodlo === 'allegro' ? ' (produkt w katalogu Allegro)' : k.ean_zrodlo === 'gt' ? ' (z Subiekta — oferta bez produktu w katalogu Allegro)' : ''}` : o.auto ? ' · brak EAN (ani w katalogu Allegro, ani w Subiekcie) — Niezbędnik nie sprawdzi' : ''}</span></form>`;
}
function cenyPodepnijKonk(f, o) {
  if (!f || !o) return;
  const sc = f.querySelector('[data-ceny-scisk]');
  if (sc) {
    const zapisz = async (login, btn) => {
      btn.disabled = true;
      try {
        const r = await cenyPost('/api/ceny/sledz', { oferta_id: o.id, login });
        pokazKomunikat(`${cenyKanal(o)} ${o.sku}: ${r.sledz ? `ścisk — śledzimy ${r.sledz} (równo z nim, podłoga marża 0%)` : 'ścisk wyłączony — zwykły automat'}. Repricer użyje tego w najbliższym przebiegu.`, 'ok');
        odswiezCenyKarta();
      } catch (err) { pokazKomunikat(err.message, 'blad'); }
      finally { btn.disabled = false; }
    };
    sc.querySelector('[data-scisk-zapisz]').addEventListener('click', (e) => {
      const login = sc.querySelector('[name=sledz]').value.trim();
      if (!login) { pokazKomunikat('Wpisz login sprzedawcy Allegro', 'blad'); return; }
      zapisz(login, e.currentTarget);
    });
    sc.querySelector('[data-scisk-wyl]')?.addEventListener('click', (e) => zapisz('', e.currentTarget));
    // Enter w polu loginu = Włącz/Zmień (nie zapis ustawień konkurencji całego formularza)
    sc.querySelector('[name=sledz]').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sc.querySelector('[data-scisk-zapisz]').click(); } });
  }
  const tryb = f.querySelector('[name=tryb]'), pole = f.querySelector('[name=kwota]'), zl = f.querySelector('[data-zl]');
  tryb.addEventListener('change', () => { const kw = tryb.value === 'kwota'; pole.classList.toggle('hidden', !kw); zl.classList.toggle('hidden', !kw); if (kw) pole.focus(); });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button');
    btn.disabled = true;
    try {
      const przebicie = tryb.value === 'kwota' ? pole.value.trim() : tryb.value;
      if (tryb.value === 'kwota' && !przebicie) throw new Error('Wpisz kwotę przebicia');
      const co = Number(f.querySelector('[name=co_h]').value);
      const r = await cenyPost('/api/ceny/konkurencja', { oferta_id: o.id, co_h: co === 4 ? null : co, przebicie: przebicie === '0.01' ? null : przebicie });
      pokazKomunikat(`${cenyKanal(o)} ${o.sku}: konkurencja co ${r.co_h} h, przebicie ${cenyPrzebicieTekst(r.przebicie)}. Repricer użyje tego w najbliższym przebiegu.`, 'ok');
      odswiezCenyKarta();
    } catch (err) { pokazKomunikat(err.message, 'blad'); }
    finally { btn.disabled = false; }
  });
}

function cenyKomorka(o, rynek) {
  const td = document.createElement('td');
  if (!o) { td.innerHTML = '<span class="hint">—</span>'; return td; }
  o = cenyPoWyslaniu(o);
  td.className = `ceny-kom${o.bb_nasz ? ' bb' : ''}${o.auto ? '' : ' off'}${o.trafienie ? ' trafienie' : ''}`;
  const w = cenyWaluta(o);
  let pod = '';
  if (o.czeka) {
    pod = `<div class="ceny-dec wyslano">✓ ${o.kod_dec === 'korekta' ? 'ręcznie · ' : ''}wysłano ${cenyGodzina(o.dec_czas)} · czeka na potwierdzenie z platformy</div>`;
  } else if (o.kod === 'korekta') {
    pod = o.wyslano ? `<div class="ceny-dec" title="${cenyEsc(o.powod)}">ręcznie ${cenyLiczba(o.cena_nowa)} ${w} · ${cenyGodzina(o.dec_czas)}</div>`
      : `<div class="ceny-dec dol" title="${cenyEsc(o.dec_blad)}">✗ ręczna zmiana na ${cenyLiczba(o.cena_nowa)} ${w} odrzucona</div>`;
  } else if (CENY_ZMIANY.includes(o.kod)) {
    const p = cenyPropozycja(o);
    const gora = p.cena > o.cena;
    // Wysłana decyzja ≠ propozycja: cena już poszła na Amazona, a obserwacja w komórce jest
    // sprzed wysłania — Amazon pokazuje zmianę po kilku minutach, my zobaczymy ją w następnym przebiegu.
    pod = o.wyslano
      ? `<div class="ceny-dec wyslano" title="${cenyEsc(o.powod)}">✓ wysłano ${cenyLiczba(o.cena_nowa)} ${w} · ${cenyGodzina(o.dec_czas)}</div>`
      : `<div class="ceny-dec ${gora ? 'gora' : 'dol'}" title="${cenyEsc(o.powod)}">${cenyPropozycjaEtykieta(o, p)}${gora ? '▲' : '▼'} ${cenyLiczba(p.cena)} ${w}`
        + `${p.zysk != null ? ` · zysk ${cenyLiczba(p.zysk)} zł` : ''}</div>${p.krok ? cenyKrokHtml(o, w) : ''}`;
    if (o.dec_blad) pod += `<div class="ceny-dec dol" title="${cenyEsc(o.dec_blad)}">✗ nie wysłano</div>`;
  } else if (o.kod) {
    pod = `<div class="ceny-dec" title="${cenyEsc(o.powod)}">${cenyEsc(CENY_KOD_OPIS[o.kod] || o.kod)}</div>`;
  }
  // obs_widziana = ostatni przebieg, który widział ten sam stan (eMAG nie dopisuje wiersza bez zmian).
  const wys = (o.obs_czas ? `<div class="ceny-czas" title="Ceny w komórce to stan z ostatniej obserwacji">stan z ${cenyGodzina(o.obs_widziana || o.obs_czas)}</div>` : '');
  const konkW = cenyAllegro(o) ? o.konkurencja?.wynik : null;
  // Wynik Niezbędnika bez naszej oferty = wyszukiwanie nie znalazło produktu — repricer go nie używa (brak danych).
  const konkNowsza = konkW?.czas && konkW.nasze?.length > 0 && (!o.top || dataZBazy(konkW.czas) > dataZBazy(o.top.czas));
  const topT = o.platforma === 'allegro' && o.top && !konkNowsza ? cenyTopTekst(o, w) : null;
  const bb = cenyAllegro(o)
    ? (konkNowsza ? cenyKonkKomorka(o, w)
      : topT ? `<div class="${topT.cel ? 'ceny-bb' : 'ceny-m'}${o.top.aktualny ? '' : ' ceny-nieaktualne'}" title="${cenyEsc(cenyTopTytul(o, w))}">${cenyEsc(topT.tekst)}</div>` : '')
    : !o.bb_nasz && o.bb_cena != null ? `<div class="ceny-bb">BB ${cenyLiczba(o.bb_cena)} ${w}${o.bb_fba ? ' (FBA)' : ''}${['emag', 'empik'].includes(o.platforma) ? '' : ' z wys.'}</div>` : '';
  // eMAG: Genius zmienia koszt (opłata za zamówienie, tańsza wysyłka) — pokazujemy, który profil liczy kalkulator.
  const gen = o.genius == null ? '' : `<div class="ceny-m" title="${o.genius ? 'Genius aktywny: opłata Genius 3–8 RON, dostawa do automatu' : 'Bez Genius: kurier do domu, klient płaci 25 RON za dostawę'}">${o.genius ? 'Genius' : 'bez Genius'}</div>`;
  const div = document.createElement('div');
  div.className = 'ceny-tresc';
  div.title = `${o.sku}${o.inne_oferty ? ` (ten towar ma tu ${o.inne_oferty + 1} oferty — każda w osobnym wierszu)` : ''} · stan ${o.ilosc} · obserwacja ${formatDatetime(o.obs_widziana || o.obs_czas)}`;
  div.innerHTML = o.obs_czas == null || o.cena == null
    ? `<div class="ceny-m ceny-zawijaj">${o.obs_czas == null ? 'jeszcze nie obserwowana' : 'brak naszej oferty w odpowiedzi'}</div><div class="ceny-m">stan ${o.ilosc}</div>`
    : `<div class="ceny-cena">${cenyLiczba(o.cena)} ${w}${o.wysylka ? ` <small>+${cenyLiczba(o.wysylka)}</small>` : ''}</div>`
    + (o.cena == null ? '' : `<div class="ceny-m">marża ${o.marza != null ? cenyLiczba(o.marza, 1) + '%' : '—'}</div>`)
    + (o.cena == null ? '' : `<div class="ceny-m">zysk ${o.zysk != null ? cenyLiczba(o.zysk) + ' zł' : '—'}</div>${gen}${bb}${pod}${wys}`)
    + cenyBlokadaHtml(o)
    + (o.sledz ? `<div class="ceny-m ceny-scisk" title="Ścisk: cena równo z tym sprzedawcą, podłoga marża 0% (gdy go nie ma w wyniku Niezbędnika — zwykły automat). Zmiana na karcie SKU.">🎯 ścisk: ${cenyEsc(o.sledz)}</div>` : '')
    + (o.min_reczne != null || o.max_reczne != null ? `<div class="ceny-m ceny-recznie" title="Automat liczy z ręcznych granic, nie z kalkulatora — karta SKU">granice ręczne${o.min_reczne != null ? ` · min ${cenyLiczba(o.min_reczne)}` : ''}${o.max_reczne != null ? ` · max ${cenyLiczba(o.max_reczne)}` : ''}</div>` : '');
  div.addEventListener('click', () => cenyOtworzKarte(o.tw_id, rynek));
  const wrap = document.createElement('div');
  wrap.className = 'ceny-kom-wrap';
  wrap.appendChild(div);
  const boki = document.createElement('div');
  boki.className = 'ceny-boki';
  if (!o.tylko_odczyt) boki.appendChild(cenyPrzelacznikOferty(o, cenyKanal(o)));
  if (o.linki) boki.insertAdjacentHTML('beforeend', `<a class="ceny-ext" href="${cenyEsc(o.linki.produkt)}" target="_blank" rel="noopener" title="Otwórz ofertę na ${cenyEsc(cenyKanal(o))}">↗</a>`);
  wrap.appendChild(boki);
  td.appendChild(wrap);
  return td;
}

// Dopasowanie pewne = SKU równe symbolowi GT, SKU z końcówką -<cyfry> (pricing/powiazania.js) albo potwierdzone ręcznie.
// Przy innym automatu nie włączymy (backend odmawia: routes/ceny.js) — przełącznik prowadzi wtedy do zakładki „Do powiązania".
const CENY_PEWNE = ['wprost', 'sufiks', 'reczne'];
// opcje — przekazywane do cenyUstawAutomat (karta w Trendach). Tam przełącznik niepewnego dopasowania nie prowadzi do
// „Do powiązania” (to zakładka pod kartą), tylko mówi, co zrobić.
function cenyPrzelacznikOferty(o, rynek, opcje) {
  if (!o.auto && !CENY_PEWNE.includes(o.dopasowanie)) {
    const b = cenyPrzelacznik('', `Automat ${rynek} ${o.sku}`, opcje
      ? () => opcje.komunikat?.(`${rynek} ${o.sku}: dopasowanie do towaru GT niepotwierdzone — potwierdź je w Ceny → Do powiązania, zanim włączysz automat.`, 'blad')
      : () => { cenyPokazWidok('powiazania'); odswiezCeny(); });
    b.classList.add('niepewne');
    b.title = `Dopasowanie do towaru GT niepotwierdzone (${o.sku} → ${o.symbol_gt || '?'}) — potwierdź w zakładce „Do powiązania”`;
    return b;
  }
  return cenyPrzelacznik(o.auto ? 'on' : '', `Automat ${rynek} ${o.sku}`, () => cenyUstawAutomat([o], !o.auto, opcje));
}

function cenyPrzelacznik(stan, etykieta, onKlik) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `ceny-przel ${stan}`;
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-checked', stan === 'on' ? 'true' : stan === 'czesc' ? 'mixed' : 'false');
  b.setAttribute('aria-label', etykieta);
  b.title = stan === 'on' ? 'Wyłącz automat' : 'Włącz automat';
  b.innerHTML = '<span></span>';
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onKlik(); });
  return b;
}

// Potwierdzenie włączenia automatu — własne okno zamiast confirm(): tabela „co automat zrobi
// w najbliższym przebiegu" (z ostatniej decyzji; dla ofert ręcznych to podpowiedź sprzed najwyżej
// kilku godzin). Oferty POD MINIMUM na górze i z ostrzeżeniem: automat podniesie je od razu do
// minimum (2026-10-13 włączenie automatu na takich ofertach dało 7 podwyżek naraz, o których ekran
// nie uprzedzał). Zwraca Promise<boolean>; Esc / klik w tło / Anuluj = false.
function cenyPotwierdzWlaczenie(oferty) {
  const podMin = (o) => o.cena != null && o.min != null && o.cena < o.min - 0.005;
  const posort = [...oferty.filter(podMin), ...oferty.filter((o) => !podMin(o))];
  const nPod = oferty.filter(podMin).length;
  el('mca-tytul').textContent = `Włączyć automat dla ${oferty.length} ${oferty.length === 1 ? 'oferty' : 'ofert'}?`;
  const ostrz = el('mca-ostrzezenie');
  const nWstrz = oferty.filter((o) => o.wysylka_wstrzymana).length;
  ostrz.classList.toggle('hidden', !nPod && !nWstrz);
  ostrz.textContent = [nPod ? `⚠ ${nPod} z ${oferty.length} poniżej minimum (marża 20%) — automat podniesie je OD RAZU do minimum. Utrata Buy Boxa tego nie cofnie.` : '',
    nWstrz ? `⏸ ${nWstrz} z ${oferty.length} na kanale z wstrzymaną wysyłką (Allegro): automat sprawdzi konkurencję i policzy ceny, ale ich nie wyśle.` : ''].filter(Boolean).join(' ');
  el('mca-tbody').innerHTML = posort.map((o) => {
    const w = cenyWaluta(o);
    const zm = CENY_ZMIANY.includes(o.kod);
    let krok, cel = '—', zysk = o.zysk != null ? `${cenyLiczba(o.zysk)} zł` : '—', klasa = '';
    if (o.cena == null) krok = '<span class="hint">brak obserwacji — decyzja w przebiegu</span>';
    else if (podMin(o)) {
      klasa = 'mca-podmin';
      krok = `<b class="ceny-gora">▲ ${cenyLiczba(o.min)} ${w}</b> <span class="hint">minimum</span>`;
      cel = `${cenyLiczba(o.min)} ${w}`;
      if (o.zysk != null && o.zysk_cel != null && o.kod === 'pod_min') zysk = `${cenyLiczba(o.zysk)} → <b>${cenyLiczba(o.zysk_cel)}</b> zł`;
    } else if (zm) {
      const gora = o.cena_nowa > o.cena;
      krok = `<b class="${gora ? 'ceny-gora' : 'ceny-dol'}">${gora ? '▲' : '▼'} ${cenyLiczba(o.cena_nowa)} ${w}</b>`;
      cel = o.cena_cel != null ? `${cenyLiczba(o.cena_cel)} ${w}` : `${cenyLiczba(o.cena_nowa)} ${w}`;
      const zc = o.zysk_cel ?? o.zysk_nowa;
      if (o.zysk != null && zc != null) zysk = `${cenyLiczba(o.zysk)} → <b>${cenyLiczba(zc)}</b> zł`;
    } else {
      krok = `<span class="hint">bez zmiany — ${cenyEsc(CENY_KOD_OPIS[o.kod] || o.kod || 'brak decyzji')}</span>`;
    }
    return `<tr class="${klasa}"><td><b>${o.rynek}</b> <span class="ceny-sku">${cenyEsc(o.sku)}</span></td>
      <td>${o.cena != null ? `${cenyLiczba(o.cena)} ${w}` : '—'}</td><td>${krok}</td><td>${cel}</td><td>${zysk}</td></tr>`;
  }).join('');

  const modal = el('modal-ceny-auto');
  modal.classList.remove('hidden');
  el('mca-anuluj').focus();
  return new Promise((resolve) => {
    const koniec = (wynik) => {
      modal.classList.add('hidden');
      el('mca-wlacz').removeEventListener('click', tak);
      el('mca-anuluj').removeEventListener('click', nie);
      modal.removeEventListener('click', tlo);
      document.removeEventListener('keydown', esc, true);
      resolve(wynik);
    };
    const tak = () => koniec(true);
    const nie = () => koniec(false);
    const tlo = (e) => { if (e.target === modal) koniec(false); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); koniec(false); } };
    el('mca-wlacz').addEventListener('click', tak);
    el('mca-anuluj').addEventListener('click', nie);
    modal.addEventListener('click', tlo);
    document.addEventListener('keydown', esc, true);
  });
}

// poZmianie / komunikat — dla karty produktu w Sprzedaż → Trendy (public/desktop/sprzedaz-trendy.js), która leży
// nad panelem: odświeża siebie i pokazuje komunikat u siebie. Zwraca true, gdy backend przyjął zmianę.
async function cenyUstawAutomat(oferty, auto, { poZmianie = odswiezCeny, komunikat = pokazKomunikat } = {}) {
  const ids = oferty.map((o) => o.id);
  // Automat = prawdziwe zmiany cen na Amazonie — włączenie potwierdzamy, z tabelą tego, co zrobi.
  if (auto && !(await cenyPotwierdzWlaczenie(oferty))) return false;
  try {
    const r = await api('/api/ceny/automat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, auto, operator: operator() }),
    });
    const pomin = r.pominiete.length ? ` Pominięte ${r.pominiete.length}: ${r.pominiete.slice(0, 3).map((p) => `${p.sku || p.id} — ${p.powod}`).join('; ')}${r.pominiete.length > 3 ? '…' : ''}` : '';
    const przel = r.przelicznik ? ` Allegro CZ/SK/HU: na ${r.przelicznik} ofertach wraca reguła przelicznika (cena znów idzie za PL; wynik w logu zmian).` : '';
    komunikat(`Automat ${auto ? 'włączony' : 'wyłączony'}: ${r.zmienione} ofert.${auto && r.zmienione ? ' Pierwsza zmiana ceny przy najbliższym przebiegu (do 30 min).' : ''}${przel}${pomin}`, r.pominiete.length ? 'blad' : 'ok');
    poZmianie();
    return true;
  } catch (err) { komunikat(err.message, 'blad'); return false; }
}

function cenyPokazWidok(widok) {
  cenyWidok = widok;
  el('panel-ceny').dataset.widok = widok;     // pulpit chowa filtry macierzy (style.css)
  document.querySelectorAll('[data-ceny-widok]').forEach((x) => x.classList.toggle('aktywny', x.dataset.cenyWidok === widok));
  for (const v of ['pulpit', 'macierz', 'karta', 'strategie', 'wystawianie', 'sciezka', 'kontrola', 'sklep', 'log', 'powiazania']) el(`ceny-widok-${v}`).classList.toggle('hidden', widok !== v);
  el('ceny-filtry').classList.toggle('hidden', widok !== 'macierz');
  el('ceny-kanaly').classList.toggle('hidden', widok !== 'macierz');
  el('ceny-sytuacje').classList.toggle('hidden', widok !== 'macierz');
}

function cenyOtworzKarte(twId, rynek = null) {
  cenyKartaTw = twId;
  cenyKartaRynek = rynek;
  cenyPokazWidok('karta');
  odswiezCenyKarta();
}

// Strategia towaru na karcie SKU (routes/ceny.js /towar → pricing/strategie-dane.js). Starszy backend bez pola = nic.
function cenyStrategiaKartyHtml(d) {
  if (d.strategia === undefined) return '';
  const s = d.strategia;
  if (!s) return '<span>Strategia <b>All marża 20</b> <span class="hint-inline">(domyślna)</span></span>';
  const stan = s.dziala ? 'aktywna' : s.aktywna ? 'zakończona' : 'podgląd — granic jeszcze nie zmienia';
  return `<span title="${cenyEsc(s.opis)}">Strategia <b>${cenyEsc(s.nazwa)}</b> <span class="cs-status ${s.dziala ? 'aktywna' : 'podglad'}">${cenyEsc(stan)}</span>${s.do ? ` do ${cenyEsc(s.do)}` : ''}</span>`;
}

// Wykres 'my vs Buy Box' z obserwacji (ceny z wysyłką). Prosty SVG, bez biblioteki.
function cenyWykres(obs) {
  const pkt = obs.filter((o) => o.cena != null);
  if (pkt.length < 2) return '<div class="hint">Za mało obserwacji na wykres.</div>';
  const my = pkt.map((o) => o.cena + (o.wysylka || 0));
  const bb = pkt.map((o) => o.bb_cena);
  const wsz = [...my, ...bb.filter((v) => v != null)];
  const lo = Math.min(...wsz), hi = Math.max(...wsz), W = 240, H = 44;
  const x = (i) => (i / (pkt.length - 1)) * W;
  const y = (v) => H - 4 - ((v - lo) / (hi - lo || 1)) * (H - 8);
  const linia = (arr) => arr.map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean).join(' ');
  return `<svg class="ceny-wykres" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Nasza cena i Buy Box w czasie">
    <polyline points="${linia(bb)}" class="bb"/><polyline points="${linia(my)}" class="my"/></svg>
    <div class="hint">${formatDatetime(pkt[0].czas)} – ${formatDatetime(pkt[pkt.length - 1].czas)} · ciągła = my, przerywana = Buy Box (z wysyłką)</div>`;
}

async function odswiezCenyKarta() {
  const box = el('ceny-karta');
  if (!cenyKartaTw) return;
  try {
    const d = await api(`/api/ceny/towar/${cenyKartaTw}`);
    const zyskO = (o) => (o.zysk == null ? -Infinity : o.zysk);
    const oferty = [...d.oferty].sort((a, b) => zyskO(b) - zyskO(a));
    const zeStanem = oferty.filter((o) => o.ilosc > 0 && !o.tylko_odczyt);
    const wl = zeStanem.filter((o) => o.auto).length;
    const fakty = d.gt_ok
      ? `<span>Koszt zakupu (GT) <b>${cenyLiczba(d.gt.koszt)} zł</b>${kosztZestawuOpis(d.gt)}</span><span>Waga rozliczeniowa <b>${cenyLiczba(d.gt.waga, 2)} kg</b>${d.gt.wagaZnana ? '' : ' (domyślna — brak wymiarów)'}</span><span>Docinanie <b>${d.gt.docinalny ? 'tak' : 'nie'}</b></span>`
      : '<span class="ceny-blad">Subiekt nie odpowiada — bez kosztu i wagi</span>';
    box.innerHTML = `<div class="ceny-karta-gora">
        <div><button type="button" class="btn btn-small" id="ceny-karta-wroc">← Macierz</button></div>
        <div class="ceny-karta-tyt"><h3>${cenyEsc(d.symbol)}</h3><div class="ceny-nazwa-pelna">${cenyEsc(d.nazwa)}</div><div class="ceny-fakty"><span>${cenyStanTekst(d.stan_gt)}</span>${fakty}${cenyStrategiaKartyHtml(d)}</div></div>
        <label class="ceny-auto-wiersz duzy" id="ceny-karta-auto"></label>
      </div>
      <div id="ceny-karta-sklep" hidden></div>
      <p class="hint">Rynki od największego zysku na sztuce. Zielone tło = mamy Buy Box, szare = ręczny (automat wyłączony). Włączony automat zmienia ceny na platformie (Amazon, eMAG RO, HU i BG, Empik, Kaufland DE — każdy rynek z własnym minimum).</p>
      <div class="ceny-rynki">${oferty.map(cenyKartaRynekHtml).join('')}</div>`;
    const lbl = el('ceny-karta-auto');
    if (zeStanem.length) {
      lbl.appendChild(cenyPrzelacznik(wl === zeStanem.length ? 'on' : wl ? 'czesc' : '', `Automat dla wszystkich rynków ${d.symbol}`,
        () => cenyUstawAutomat(zeStanem, wl !== zeStanem.length)));
      lbl.append(` automat ${wl}/${zeStanem.length} — wszystkie rynki ze stanem`);
    }
    box.querySelectorAll('[data-ceny-auto]').forEach((slot) => {
      const o = oferty.find((x) => String(x.id) === slot.dataset.cenyAuto);
      slot.prepend(cenyPrzelacznikOferty(o, o.rynek));
    });
    box.querySelectorAll('[data-ceny-reczne]').forEach((sek) => cenyPodepnijReczne(sek, oferty.find((x) => String(x.id) === sek.dataset.cenyReczne)));
    box.querySelectorAll('[data-ceny-konk]').forEach((f) => cenyPodepnijKonk(f, oferty.find((x) => String(x.id) === f.dataset.cenyKonk)));
    box.querySelectorAll('[data-ceny-przeb]').forEach((f) => cenyPodepnijPrzebicie(f, oferty.find((x) => String(x.id) === f.dataset.cenyPrzeb)));
    el('ceny-karta-wroc').addEventListener('click', () => { cenyPokazWidok('macierz'); odswiezCeny(); });
    // Cena sklepu (Specjalna w Subiekcie) — public/shared/cena-sklepu-blok.js; trasa tylko dla admina, biuro jej nie widzi.
    if (window.CenaSklepuBlok) CenaSklepuBlok.wstaw(el('ceny-karta-sklep'), cenyKartaTw, { komunikat: pokazKomunikat, potwierdz: cenyPotwierdzSklep });
    if (cenyKartaRynek) box.querySelector(`[data-ceny-rynek="${cenyKartaRynek}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    box.innerHTML = `<p class="hint">${cenyEsc(err.message)}</p>`;
  }
}

// Karta SKU: ta sama kolejność co w komórce macierzy — cel pogrubiony, pod nim drobno pierwszy schodek.
function cenyKartaPropozycjaHtml(o, w) {
  const p = cenyPropozycja(o);
  const gora = p.cena > o.cena;
  return `<b class="${gora ? 'ceny-gora' : 'ceny-dol'}">${cenyPropozycjaEtykieta(o, p)}${gora ? '▲' : '▼'} ${cenyLiczba(p.cena)} ${w}</b>`
    + `${p.zysk != null ? ` → zysk ${cenyLiczba(p.zysk)} zł` : ''}<br>${p.krok ? cenyKrokHtml(o, w) : ''}`;
}

function cenyKartaRynekHtml(o) {
  o = cenyPoWyslaniu(o);
  const w = cenyWaluta(o);
  const obs = o.obs_czas != null && o.cena != null;
  const stanBb = !obs ? (o.obs_czas == null ? 'jeszcze nie obserwowana' : `${cenyKanal(o)} nie zwrócił naszej oferty`)
    : o.bb_nasz ? 'mamy Buy Box' : o.bb_nasza_inna ? 'Buy Box ma nasza INNA oferta tego produktu' : o.bb_cena != null ? `Buy Box ma ${o.bb_fba ? 'oferta FBA' : 'inny sprzedawca'}`
    : o.bez_konkurencji ? 'kto ma najlepszą ofertę — nie wiadomo (API tego nie podaje)' : 'brak Buy Boxa';
  const kw = o.konkurencja?.wynik;
  const stan = o.platforma === 'allegro' && o.bb_nasza_inna && obs ? 'Top ma nasza druga oferta tego towaru — nie konkurujemy'
    : cenyAllegro(o) && kw?.czas && kw.aktualny && kw.nasze?.length > 0 && obs && (!o.top || dataZBazy(kw.czas) > dataZBazy(o.top.czas))
    ? (kw.lista.length ? (o.cena <= kw.lista[0].cena + 0.005 ? 'najtańsi wśród konkurentów (Niezbędnik)' : `najtańszy konkurent ${cenyEsc(kw.lista[0].login || '?')}`) : 'bez konkurencji po filtrach (Niezbędnik)')
    : o.platforma === 'allegro' && o.top && obs
    ? (!o.top.aktualny ? 'raport Top ofert nieaktualny' : o.top.cena != null ? 'Top ofertę ma inny sprzedawca (raport)' : 'cena OK (raport) — Top prawdopodobnie nasz')
    : stanBb;
  const zmiana = CENY_ZMIANY.includes(o.kod);
  const dec = o.czeka ? `<b class="ceny-wyslano">✓ ${o.kod_dec === 'korekta' ? 'ręcznie ' : ''}wysłano ${cenyLiczba(o.cena_nowa)} ${w} o ${cenyGodzina(o.dec_czas)}</b><br><span class="hint">${cenyEsc(cenyKanal(o))} przyjął zmianę; potwierdzimy ją kilka minut po wysłaniu${o.propagacja ? ` (${cenyEsc(o.propagacja)})` : ''}. ${cenyEsc(o.powod)}</span>`
    : !o.kod ? '<span class="hint">brak decyzji</span>'
    : o.kod === 'korekta' ? (o.wyslano ? `<b>ręcznie ${cenyLiczba(o.cena_nowa)} ${w}</b><br><span class="hint">${cenyEsc(o.powod)} · ${cenyGodzina(o.dec_czas)} — automat liczy od nowa w najbliższym przebiegu</span>`
      : `<span class="ceny-blad">✗ ręczna zmiana na ${cenyLiczba(o.cena_nowa)} ${w} odrzucona: ${cenyEsc(o.dec_blad)}</span><br><span class="hint">${cenyEsc(o.powod)} · ${cenyGodzina(o.dec_czas)}</span>`)
    : `${!zmiana ? `<b>${cenyEsc(CENY_KOD_OPIS[o.kod] || o.kod)}</b><br>`
      : o.wyslano ? `<b class="ceny-wyslano">✓ wysłano ${cenyLiczba(o.cena_nowa)} ${w}</b>${o.zysk_nowa != null ? ` → zysk ${cenyLiczba(o.zysk_nowa)} zł` : ''}<br>${cenyCelHtml(o, w)}`
      : cenyKartaPropozycjaHtml(o, w)}
       ${o.dec_blad ? `<span class="ceny-blad">✗ nie wysłano: ${cenyEsc(o.dec_blad)}</span><br>` : ''}
       <span class="hint">${cenyEsc(o.powod)} · decyzja ${cenyGodzina(o.dec_czas)}</span>`;
  const linki = o.linki ? `<a href="${cenyEsc(o.linki.produkt)}" target="_blank" rel="noopener">produkt ↗</a>${o.linki.oferty ? ` · <a href="${cenyEsc(o.linki.oferty)}" target="_blank" rel="noopener">wszystkie oferty ↗</a>` : ''}` : '';
  const histDec = o.decyzje.length ? `<table class="tabela ceny-tab-hist"><thead><tr><th>Czas</th><th>Cena</th><th>Decyzja</th><th>Min / max</th><th>Zysk</th><th>Powód</th></tr></thead><tbody>
      ${o.decyzje.map((x) => `<tr><td>${formatDatetime(x.czas)}</td><td>${cenyLiczba(x.cena_przed)}</td>
        <td>${x.cena_nowa !== x.cena_przed ? `<b>→ ${cenyLiczba(x.cena_nowa)}</b>${x.cena_cel != null && Math.abs(x.cena_cel - x.cena_nowa) >= 0.005 ? ` <span class="hint">(cel ${cenyLiczba(x.cena_cel)})</span>` : ''}` : '—'}${x.wyslano ? ' ✓ wysłano' : ''}${x.blad ? ` <span class="ceny-blad" title="${cenyEsc(x.blad)}">✗ nie wysłano</span>` : ''}</td>
        <td>${cenyLiczba(x.min)} / ${cenyLiczba(x.max)}</td><td>${cenyLiczba(x.zysk)}${x.zysk_nowa != null && x.zysk_nowa !== x.zysk ? ` → ${cenyLiczba(x.zysk_nowa)}` : ''}</td>
        <td>${cenyEsc(x.powod)}${x.auto ? '' : ' <span class="hint">(automat wył.)</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="hint">Brak decyzji.</p>';
  const zmiany = o.zmiany.length ? `<p class="hint">${o.zmiany.map((z) => `${formatDatetime(z.czas)} ${cenyEsc(z.kto || '?')}: ${cenyEsc(CENY_AKCJE[z.akcja] || z.akcja)}`).join(' · ')}</p>` : '';
  return `<section class="ceny-rynek${o.bb_nasz ? ' bb' : ''}${o.auto ? '' : ' off'}" data-ceny-rynek="${o.kolumna || o.rynek}">
    <div class="ceny-k-rynek"><h4>${cenyEsc(cenyKanal(o))}</h4><div class="ceny-sku">${cenyEsc(o.sku)} · stan ${o.ilosc}</div>${cenyBlokadaHtml(o)}
      <div class="ceny-m">${stan}</div>
      ${o.genius == null ? '' : `<div class="ceny-m">${o.genius ? 'Genius aktywny — opłata Genius, dostawa do automatu' : 'bez Genius — kurier do domu, klient płaci 25 RON'}</div>`}
      ${o.platforma === 'empik' ? `<div class="ceny-m" title="${cenyEsc(o.kategoria || '')}">kategoria Empik: ${o.kategoria_nazwa ? cenyEsc(o.kategoria_nazwa) : '—'} · prowizja ${o.prowizja ? cenyLiczba(o.prowizja, 1) + '%' : 'średnia 10,55%'}</div>` : ''}
      ${o.platforma === 'allegro' ? `<div class="ceny-m" title="kategoria Allegro ${cenyEsc(o.kategoria || '?')} — stawka z podglądu opłat Allegro dla tej oferty i ceny">prowizja Allegro ${o.prowizja ? cenyLiczba(o.prowizja, 2) + '%' : 'średnia 13,3% (stawka oferty jeszcze niepobrana)'} · koszt netto po odliczeniu VAT</div>` : ''}
      ${o.tylko_odczyt ? '<div class="hint">tylko odczyt — repricer nie zmienia tu cen</div>'
        : o.ilosc > 0 ? `<label class="ceny-auto-wiersz" data-ceny-auto="${o.id}"> automat</label>` : '<div class="hint">bez stanu — automat nie działa</div>'}
      ${o.wysylka_wstrzymana ? '<div class="hint">⏸ automat liczy ceny, ale wysyłka na ten kanał jest wstrzymana do decyzji</div>' : ''}
      <div class="ceny-linki">${linki}</div></div>
    <div class="ceny-k-cena"><span class="ceny-et">${o.czeka ? `Cena · wysłana ${cenyGodzina(o.dec_czas)}` : `Cena · stan z ${cenyGodzina(o.obs_czas)}`}</span>${obs ? `<b class="ceny-duza">${cenyLiczba(o.cena)} ${w}</b>
      <span class="ceny-m">${o.platforma === 'emag' ? (o.genius ? 'dostawę do automatu opłaca klient w eMAG' : 'kurier do domu: klient płaci 25 RON') : cenyAllegro(o) ? `dostawa wg cennika oferty (kalkulator: dopłata Smart${o.platforma === 'allegro_zagr' ? ' rynku' : ''})` : o.platforma === 'empik' ? 'Empik wybiera ofertę po cenie towaru, bez dostawy' : o.wysylka ? `+ wysyłka ${cenyLiczba(o.wysylka)} ${w}` : 'wysyłka gratis'}</span>
      <span class="ceny-m">marża ${o.marza != null ? cenyLiczba(o.marza, 1) + '%' : '—'}</span><span class="ceny-m">zysk ${o.zysk != null ? cenyLiczba(o.zysk) + ' zł' : '—'}</span>` : '<span class="hint">—</span>'}</div>
    <div class="ceny-k-konk"><span class="ceny-et">Konkurencja (${['emag', 'allegro', 'allegro_zagr', 'empik'].includes(o.platforma) ? 'cena towaru' : 'z wysyłką'})</span>
      ${cenyAllegro(o) && (o.top || o.konkurencja?.wynik) ? `${cenyKonkKartaHtml(o, w)}${o.top ? cenyTopKartaHtml(o, w) : ''}`
        : o.bez_konkurencji ? `<span class="hint">${cenyEsc(cenyKanal(o))} nie podaje przez API cen innych sprzedawców — repricer pilnuje tylko minimum</span>`
        : `<span>Buy Box: <b>${o.bb_cena != null ? `${cenyLiczba(o.bb_cena)} ${w}` : '—'}</b>${o.bb_cena != null ? (o.bb_nasz ? ' (my)' : o.bb_fba ? ' (FBA)' : '') : ''}</span>
      <span class="ceny-m">najtańsza inna: ${o.najtansza_inna != null ? `${cenyLiczba(o.najtansza_inna)} ${w}` : '—'}</span>
      <span class="ceny-m">ofert: ${o.ofert ?? '—'}</span>`}
      <span class="ceny-m">pas: ${cenyPasTekst(o)}</span></div>
    <div class="ceny-k-auto"><span class="ceny-et">Co zrobiłby automat</span>${dec}</div>
    <div class="ceny-k-wykres">${cenyWykres(o.obserwacje)}</div>
    ${cenyReczneHtml(o)}
    ${cenyKonkUstawieniaHtml(o)}
    <details class="ceny-k-hist"><summary>Historia decyzji (${o.decyzje.length})</summary>${zmiany}${histDec}</details>
  </section>`;
}

// --- Ręczna cena i ręczne granice (karta SKU) ---------------------------------------------------
// Backend (routes/ceny.js + pricing/granice.js) liczy zysk, pilnuje granic i odrzuca cenę z ostrzeżeniami
// bez potwierdzenia — tu tylko podgląd i okno. Ręczna cena wyłącza automat na ofercie (decyzja usera 2026-10-16).
const CENY_AKCJE_Z_OPISEM = ['korekta_ceny', 'granice', 'automat_wyl', 'przebicie', 'scisk',   // automat_wyl: „ręczna zmiana ceny”
  'strategia_nowa', 'strategia_zmiana', 'strategia_aktywna', 'strategia_podglad', 'strategia_usun', 'strategia_przypisz', 'strategia_zdejmij', 'strategia_koniec'];
const cenyZrodlo = (z) => (z === 'reczne' ? 'ręczne' : z === 'z_min' ? 'ręczne min × 1,5' : z === 'strategia' ? 'strategia' : 'kalkulator');
const cenyDoPola = (v) => (v == null ? '' : String(v).replace('.', ','));

// Pas na teraz (koszt z GT + ręczne granice); bez danych z trasy /towar — z ostatniej decyzji.
function cenyPasTekst(o) {
  const g = o.granice;
  if (!g) return o.min != null ? `${cenyLiczba(o.min)} – ${cenyLiczba(o.max)} ${cenyWaluta(o)}` : 'brak (kalkulator nie zna rynku)';
  if (g.min == null) return g.gt_ok === false ? 'nieznany — Subiekt nie odpowiada' : 'brak (kalkulator nie zna rynku — ustaw ręczne minimum)';
  const tekst = `${cenyLiczba(g.min)}${g.zrodlo_min !== 'kalkulator' ? ` <b>(${cenyZrodlo(g.zrodlo_min)})</b>` : ''} – ${cenyLiczba(g.max)}${g.zrodlo_max !== 'kalkulator' ? ` <b>(${cenyZrodlo(g.zrodlo_max)})</b>` : ''} ${cenyWaluta(o)}`;
  return g.blad ? `${tekst} <span class="ceny-blad">${cenyEsc(g.blad)}</span>` : tekst;
}

function cenyReczneHtml(o) {
  const w = cenyWaluta(o);
  const g = o.granice || {};
  const reczne = g.min_reczne != null || g.max_reczne != null;
  // Aktywna strategia towaru: puste pola = granice strategii; ręczne granice to odstępstwo od niej.
  const kalk = g.strategia && g.kalk_min != null ? `strategia „${cenyEsc(g.strategia.nazwa)}” ${cenyLiczba(g.kalk_min)} – ${cenyLiczba(g.kalk_max)} ${w}${g.bazowy ? ` (bez strategii ${cenyLiczba(g.bazowy.min)} – ${cenyLiczba(g.bazowy.max)})` : ''}${reczne ? ' · <b>odstępstwo od strategii</b>' : ''}`
    : g.kalk_min != null ? `kalkulator ${cenyLiczba(g.kalk_min)} – ${cenyLiczba(g.kalk_max)} ${w}` : g.gt_ok === false ? 'kalkulator: Subiekt nie odpowiada' : 'kalkulator nie zna tego rynku';
  const cena = o.reczna_cena
    ? `<form class="ceny-reczna-cena" novalidate><span class="ceny-et">Ręczna cena</span>
        <div class="ceny-reczne-wiersz"><input type="text" inputmode="decimal" name="cena" autocomplete="off" placeholder="${o.cena != null ? cenyLiczba(o.cena) : ''}" aria-label="Nowa cena ${cenyEsc(cenyKanal(o))}"> ${w}
          <button class="btn btn-small btn-primary">Wyślij…</button></div>
        <span class="ceny-m ceny-reczna-podglad">${o.auto ? 'Ręczna zmiana wyłączy automat na tej ofercie.' : 'Wpisz cenę — przed wysłaniem pokażemy marżę i zysk.'}</span></form>`
    : `<div><span class="ceny-et">Ręczna cena</span><div class="hint">z ekranu jeszcze niedostępna dla ${cenyEsc(cenyKanal(o))}</div></div>`;
  return `<div class="ceny-k-reczne" data-ceny-reczne="${o.id}">${cena}
    <form class="ceny-granice" novalidate><span class="ceny-et">Granice automatu${reczne ? ' · <b>ręczne</b>' : ''}</span>
      <div class="ceny-reczne-wiersz">min <input type="text" inputmode="decimal" name="min" autocomplete="off" value="${cenyDoPola(g.min_reczne)}" placeholder="${g.kalk_min != null ? cenyLiczba(g.kalk_min) : '—'}" aria-label="Ręczne minimum">
        max <input type="text" inputmode="decimal" name="max" autocomplete="off" value="${cenyDoPola(g.max_reczne)}" placeholder="${g.kalk_max != null ? cenyLiczba(g.kalk_max) : '—'}" aria-label="Ręczne maksimum"> ${w}
        <button class="btn btn-small">Zapisz</button>${reczne ? '<button type="button" class="btn btn-small" data-ceny-kalk title="Usuń ręczne granice — min i max z kalkulatora">↺ z kalkulatora</button>' : ''}</div>
      <span class="ceny-m">Puste pole = ${kalk}.</span></form>${cenyPrzebicieHtml(o)}</div>`;
}

// Przebicie automatu przy ofercie (decyzja usera 2026-10-26: „czy o ile przebijać, czy remisować — wygrywaj o zero”),
// każdy kanał poza tylko-odczyt; to samo co na karcie produktu w Sprzedaży (POST /api/ceny/przebicie). Allegro ma to
// pole w ustawieniach Niezbędnika (cenyKonkUstawieniaHtml, ta sama kolumna) — tam zostaje, bez drugiego formularza.
const cenyPrzebicieOpis = (x, dom, w) => {
  const dz = w === 'Ft' ? 0 : 2;
  return x == null ? `domyślne (o ${cenyLiczba(dom, dz)} ${w})` : x === 0 ? 'remis — ta sama cena co konkurent' : `o ${cenyLiczba(x, dz)} ${w}`;
};
function cenyPrzebicieHtml(o) {
  const p = o.przebicie;
  if (!p || o.tylko_odczyt || o.platforma === 'allegro') return '';
  const w = cenyWaluta(o), dz = w === 'Ft' ? 0 : 2, x = p.wlasne, kw = x != null && x !== 0;
  return `<form class="ceny-przebicie" data-ceny-przeb="${o.id}" novalidate><span class="ceny-et">Przebicie automatu${x != null ? ' · <b>własne</b>' : ''}</span>
      <div class="ceny-reczne-wiersz"><select name="tryb" aria-label="O ile automat przebija konkurenta ${cenyEsc(cenyKanal(o))}">
        <option value=""${x == null ? ' selected' : ''}>o ${cenyLiczba(p.domyslne, dz)} ${w} (domyślnie)</option>
        <option value="0"${x === 0 ? ' selected' : ''}>remis — wygrywaj o zero</option>
        <option value="kwota"${kw ? ' selected' : ''}>kwota…</option></select>
        <input type="text" inputmode="decimal" name="kwota" autocomplete="off" class="${kw ? '' : 'hidden'}" value="${kw ? cenyLiczba(x, dz) : ''}" placeholder="0,50" aria-label="Kwota przebicia"> <span class="${kw ? '' : 'hidden'}" data-wal>${w}</span>
        <button class="btn btn-small">Zapisz</button></div>
      <span class="ceny-m">Pod zwycięzcę Buy Boxa i pod następnego konkurenta przy podwyżce; remis = ta sama cena.</span></form>`;
}
function cenyPodepnijPrzebicie(f, o) {
  if (!f || !o) return;
  const tryb = f.querySelector('[name=tryb]'), pole = f.querySelector('[name=kwota]'), wal = f.querySelector('[data-wal]');
  tryb.addEventListener('change', () => { const kw = tryb.value === 'kwota'; pole.classList.toggle('hidden', !kw); wal.classList.toggle('hidden', !kw); if (kw) pole.focus(); });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button');
    btn.disabled = true;
    try {
      const przebicie = tryb.value === 'kwota' ? pole.value.trim() : tryb.value;
      if (tryb.value === 'kwota' && !przebicie) throw new Error('Wpisz kwotę przebicia');
      const r = await cenyPost('/api/ceny/przebicie', { oferta_id: o.id, przebicie });
      pokazKomunikat(`${cenyKanal(o)} ${o.sku}: przebicie ${cenyPrzebicieOpis(r.przebicie.wlasne, r.przebicie.domyslne, cenyWaluta(o))}. Automat użyje go w najbliższym przebiegu.`, 'ok');
      odswiezCenyKarta();
    } catch (err) { pokazKomunikat(err.message, 'blad'); }
    finally { btn.disabled = false; }
  });
}

const cenyPost = (url, body) => api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, operator: operator() }) });

function cenyPodepnijReczne(sek, o) {
  if (!sek || !o) return;
  const w = cenyWaluta(o);
  const fc = sek.querySelector('.ceny-reczna-cena');
  if (fc) {
    const pole = fc.querySelector('[name=cena]');
    const podglad = fc.querySelector('.ceny-reczna-podglad');
    let timer = null, nr = 0;
    pole.addEventListener('input', () => {
      clearTimeout(timer);
      const cena = pole.value.trim();
      if (!cena) { podglad.textContent = o.auto ? 'Ręczna zmiana wyłączy automat na tej ofercie.' : ''; podglad.classList.remove('ceny-blad'); return; }
      timer = setTimeout(async () => {
        const moj = ++nr;
        try {
          const p = await api(`/api/ceny/cena/podglad?${new URLSearchParams({ oferta_id: o.id, cena })}`);
          if (moj !== nr) return;
          podglad.classList.toggle('ceny-blad', p.ostrzezenia.length > 0);
          podglad.textContent = `marża ${p.marza != null ? cenyLiczba(p.marza, 1) + '%' : '—'} · zysk ${p.zysk != null ? cenyLiczba(p.zysk) + ' zł' : '—'}`
            + (p.ostrzezenia.length ? ` · ⚠ ${p.ostrzezenia.map((x) => x.tekst).join('; ')}` : '');
        } catch (err) { if (moj === nr) { podglad.classList.add('ceny-blad'); podglad.textContent = err.message; } }
      }, 350);
    });
    fc.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearTimeout(timer);
      const btn = fc.querySelector('button');
      btn.disabled = true;
      try { if (await cenyWyslijRecznaCene(o, pole.value.trim())) odswiezCenyKarta(); }
      finally { btn.disabled = false; }
    });
  }
  const fg = sek.querySelector('.ceny-granice');
  const zapisz = async (min, max) => {
    const body = { oferta_id: o.id, min, max };
    try {
      let r;
      try { r = await cenyPost('/api/ceny/granice', body); }
      catch (err) {
        if (err.status !== 409 || !err.dane?.ostrzezenia) throw err;
        const tak = await cenyOknoPotwierdzenia({
          tytul: `Ustawić granice ${cenyKanal(o)} ${o.sku}?`,
          tresc: `<p>min <b>${min ? `${cenyEsc(min)} ${w}` : 'z kalkulatora'}</b> · max <b>${max ? `${cenyEsc(max)} ${w}` : 'z kalkulatora'}</b></p>`,
          ostrzezenia: err.dane.ostrzezenia,
          uwaga: 'Automat użyje tych granic w najbliższym przebiegu.',
          przycisk: 'Zapisz granice',
        });
        if (!tak) return;
        r = await cenyPost('/api/ceny/granice', { ...body, potwierdz: true });
      }
      const g = r.granice;
      pokazKomunikat(`${cenyKanal(o)} ${o.sku}: granice ${g.min_reczne == null && g.max_reczne == null ? 'z kalkulatora' : 'zapisane'} — min ${cenyLiczba(g.min)}, max ${cenyLiczba(g.max)} ${w}. Automat użyje ich w najbliższym przebiegu.`, 'ok');
      odswiezCenyKarta();
    } catch (err) { pokazKomunikat(err.message, 'blad'); }
  };
  fg.addEventListener('submit', (e) => { e.preventDefault(); zapisz(fg.querySelector('[name=min]').value.trim(), fg.querySelector('[name=max]').value.trim()); });
  fg.querySelector('[data-ceny-kalk]')?.addEventListener('click', () => zapisz('', ''));
}

// Ręczna cena jednej oferty: podgląd z backendu → okno potwierdzenia (teraz / nowa, granice, ostrzeżenia) → wysyłka.
// Wspólne dla karty SKU w Cenach i karty produktu w Sprzedaż → Trendy (tam `komunikat` pokazuje wynik na karcie,
// bo pasek komunikatów leży pod nią). Zwraca true, gdy platforma przyjęła cenę.
async function cenyWyslijRecznaCene(o, cena, { komunikat = pokazKomunikat } = {}) {
  const w = cenyWaluta(o);
  try {
    const p = await api(`/api/ceny/cena/podglad?${new URLSearchParams({ oferta_id: o.id, cena })}`);
    const g = p.granice || {};
    const zm = p.teraz ? ` <span class="${p.cena > p.teraz ? 'ceny-gora' : 'ceny-dol'}">(${p.cena > p.teraz ? '+' : ''}${cenyLiczba(((p.cena - p.teraz) / p.teraz) * 100, 1)}%)</span>` : '';
    const tak = await cenyOknoPotwierdzenia({
      tytul: `Zmienić cenę ${p.kanal_nazwa} ${p.sku}?`,
      tresc: `<table class="tabela mca-tabela"><thead><tr><th></th><th>Cena</th><th>Marża</th><th>Zysk/szt.</th></tr></thead><tbody>
          <tr><td>Teraz</td><td>${p.teraz != null ? `${cenyLiczba(p.teraz)} ${w}` : '—'}</td><td>${p.marza_teraz != null ? cenyLiczba(p.marza_teraz, 1) + '%' : '—'}</td><td>${p.zysk_teraz != null ? cenyLiczba(p.zysk_teraz) + ' zł' : '—'}</td></tr>
          <tr><td><b>Nowa</b></td><td><b>${cenyLiczba(p.cena)} ${w}</b>${zm}</td><td><b>${p.marza != null ? cenyLiczba(p.marza, 1) + '%' : '—'}</b></td><td><b>${p.zysk != null ? cenyLiczba(p.zysk) + ' zł' : '—'}</b></td></tr>
        </tbody></table>
        <p class="hint">Granice automatu: ${g.min != null ? `min ${cenyLiczba(g.min)} (${cenyZrodlo(g.zrodlo_min)}) · max ${cenyLiczba(g.max)} (${cenyZrodlo(g.zrodlo_max)}) ${w}` : 'brak'}</p>`,
      ostrzezenia: p.ostrzezenia,
      uwaga: `${p.auto ? '<b>Automat na tej ofercie zostanie wyłączony</b> — włączysz go z powrotem przełącznikiem. ' : ''}Cena idzie od razu na platformę. ${cenyEsc(p.propagacja || '')}.`,
      przycisk: 'Wyślij na platformę',
    });
    if (!tak) return false;
    const r = await cenyPost('/api/ceny/cena', { oferta_id: o.id, cena: p.cena, ...(p.ostrzezenia.length ? { potwierdz: true } : {}) });
    komunikat(`${p.kanal_nazwa} ${p.sku}: wysłano ${cenyLiczba(r.cena)} ${w}.${r.automat_wylaczony ? ' Automat na tej ofercie wyłączony.' : ''} Potwierdzenie z platformy pojawi się po kilku minutach.`, 'ok');
    return true;
  } catch (err) { komunikat(err.message, 'blad'); return false; }
}

// Potwierdzenie zmiany ceny sklepu (blok public/shared/cena-sklepu-blok.js) w tym samym oknie co ręczna cena.
const cenyPotwierdzSklep = ({ tytul, tresc, ostrzezenia }) => cenyOknoPotwierdzenia({ tytul, tresc, ostrzezenia, przycisk: 'Zapisz w Subiekcie' });

// Okno potwierdzenia ręcznej ceny / granic. Ostrzeżenia (pod minimum, strata, skok…) nie blokują, ale
// przycisk działa dopiero po zaznaczeniu „rozumiem” — backend i tak odrzuci bez `potwierdz`.
// Zwraca Promise<boolean>; Esc / klik w tło / Anuluj = false.
// szeroki — tabela kilku ofert (zbiorcza zmiana ceny na karcie produktu w Trendach).
function cenyOknoPotwierdzenia({ tytul, tresc, ostrzezenia = [], uwaga = '', przycisk, szeroki = false }) {
  el('modal-ceny-reczna').querySelector('.mcr-box').classList.toggle('mcr-szeroki', szeroki);
  el('mcr-tytul').textContent = tytul;
  el('mcr-tresc').innerHTML = tresc;
  const ostrz = el('mcr-ostrzezenia');
  ostrz.classList.toggle('hidden', !ostrzezenia.length);
  ostrz.innerHTML = ostrzezenia.map((x) => `<div>⚠ ${cenyEsc(x.tekst)}</div>`).join('');
  const zgoda = el('mcr-zgoda');
  zgoda.checked = false;
  el('mcr-zgoda-wiersz').classList.toggle('hidden', !ostrzezenia.length);
  el('mcr-uwaga').innerHTML = uwaga;
  const ok = el('mcr-ok');
  ok.textContent = przycisk;
  ok.disabled = ostrzezenia.length > 0;
  const modal = el('modal-ceny-reczna');
  modal.classList.remove('hidden');
  el('mcr-anuluj').focus();
  return new Promise((resolve) => {
    const zmiana = () => { ok.disabled = !zgoda.checked; };
    const koniec = (wynik) => {
      modal.classList.add('hidden');
      ok.removeEventListener('click', tak);
      el('mcr-anuluj').removeEventListener('click', nie);
      zgoda.removeEventListener('change', zmiana);
      modal.removeEventListener('click', tlo);
      document.removeEventListener('keydown', esc, true);
      resolve(wynik);
    };
    const tak = () => koniec(true);
    const nie = () => koniec(false);
    const tlo = (e) => { if (e.target === modal) koniec(false); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); koniec(false); } };
    ok.addEventListener('click', tak);
    el('mcr-anuluj').addEventListener('click', nie);
    if (ostrzezenia.length) zgoda.addEventListener('change', zmiana);
    modal.addEventListener('click', tlo);
    document.addEventListener('keydown', esc, true);
  });
}

async function odswiezCenyPowiazania() {
  try {
    const d = await api('/api/ceny/powiazania');
    el('ceny-l-powiazania').textContent = d.bez.length + d.do_potwierdzenia.length || '';
    el('cp-l-bez').textContent = d.bez.length;
    el('cp-l-potw').textContent = d.do_potwierdzenia.length;
    el('cp-l-reczne').textContent = d.reczne.length;
    const link = (w) => (w.linki ? ` <a class="ceny-ext" href="${cenyEsc(w.linki.produkt)}" target="_blank" rel="noopener" title="Oferta na Amazonie">↗</a>` : '');
    const pole = (sku) => `<form class="cp-form" data-sku="${cenyEsc(sku)}"><input type="text" placeholder="symbol GT lub EAN" aria-label="Towar GT dla ${cenyEsc(sku)}" required><button class="btn btn-small btn-primary">Powiąż</button></form>`;
    el('cp-bez').innerHTML = d.bez.length ? d.bez.map((w) => `<tr><td class="ceny-sku">${cenyEsc(w.sku)}${link(w)}</td><td>${cenyEsc(w.rynki)}</td>
      <td class="cp-nazwa" title="${cenyEsc(w.nazwa)}">${cenyEsc(w.nazwa)}</td><td>${w.ilosc ?? '—'}</td><td>${pole(w.sku)}</td></tr>`).join('')
      : '<tr><td colspan="5" class="hint">Wszystkie oferty mają towar GT.</td></tr>';
    el('cp-potw').innerHTML = d.do_potwierdzenia.length ? d.do_potwierdzenia.map((w) => `<tr><td class="ceny-sku">${cenyEsc(w.sku)}${link(w)}</td><td>${cenyEsc(w.rynki)}</td>
      <td class="cp-nazwa" title="${cenyEsc(w.nazwa)}">${cenyEsc(w.nazwa)}</td><td>${w.ilosc ?? '—'}</td><td><b>${cenyEsc(w.symbol_gt)}</b></td>
      <td><button type="button" class="btn btn-small" data-cp-potw="${cenyEsc(w.sku)}">✓ Potwierdź</button> ${pole(w.sku).replace('Powiąż', 'Inny towar')}</td></tr>`).join('')
      : '<tr><td colspan="6" class="hint">Nic do potwierdzenia.</td></tr>';
    el('cp-reczne').innerHTML = d.reczne.length ? d.reczne.map((w) => `<tr><td class="ceny-sku">${cenyEsc(w.sku)}</td><td>${cenyEsc(w.rynki || '')}</td>
      <td><b>${cenyEsc(w.symbol_gt)}</b></td><td>${cenyEsc(w.kto || '?')} · ${formatDatetime(w.czas)}</td>
      <td><button type="button" class="btn btn-small btn-danger" data-cp-usun="${cenyEsc(w.sku)}">Usuń</button></td></tr>`).join('')
      : '<tr><td colspan="5" class="hint">Brak ręcznych powiązań.</td></tr>';
    const wyslij = async (url, body, opis) => {
      try { await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, operator: operator() }) }); pokazKomunikat(opis, 'ok'); odswiezCenyPowiazania(); }
      catch (err) { pokazKomunikat(err.message, 'blad'); }
    };
    document.querySelectorAll('#ceny-widok-powiazania .cp-form').forEach((f) => f.addEventListener('submit', (e) => {
      e.preventDefault();
      const kod = f.querySelector('input').value.trim();
      wyslij('/api/ceny/powiaz', { sku: f.dataset.sku, kod }, `${f.dataset.sku} → ${kod}: powiązane. Zmiana towaru wyłącza automat na tej ofercie.`);
    }));
    document.querySelectorAll('[data-cp-potw]').forEach((b) => b.addEventListener('click', () =>
      wyslij('/api/ceny/powiaz/potwierdz', { sku: b.dataset.cpPotw }, `${b.dataset.cpPotw}: dopasowanie potwierdzone — automat można włączyć.`)));
    document.querySelectorAll('[data-cp-usun]').forEach((b) => b.addEventListener('click', () => {
      if (!confirm(`Usunąć ręczne powiązanie ${b.dataset.cpUsun}? Oferta wróci do dopasowania automatycznego, automat zostanie wyłączony.`)) return;
      wyslij('/api/ceny/powiaz/usun', { sku: b.dataset.cpUsun }, `${b.dataset.cpUsun}: powiązanie usunięte.`);
    }));
  } catch (err) { pokazKomunikat(err.message, 'blad'); }
}

async function odswiezCenyLog() {
  try {
    const d = await api('/api/ceny/log');
    const tbody = el('ceny-log-tbody');
    tbody.innerHTML = d.wpisy.length ? d.wpisy.map((x) => {
      // Kanał i waluta z backendu (kolumny.js) — sam kod rynku nie odróżnia Amazon DE od Kaufland DE,
      // a waluty HU/Allegro zgadywał jako €. Stary backend (bez pól) = kod rynku jak dawniej.
      const w = cenyWaluta(x);
      const zmiana = x.typ === 'decyzja'
        ? `${cenyLiczba(x.cena_przed)} → <strong>${cenyLiczba(x.cena_nowa)}</strong> ${w}${x.wyslano ? ' ✓' : ' <span class="hint">(nie wysłano)</span>'}`
        : cenyEsc(CENY_AKCJE[x.kod] || x.kod);
      return `<tr><td>${formatDatetime(x.czas)}</td><td>${cenyEsc(x.kanal_nazwa || x.rynek || '')}</td><td>${cenyEsc(x.symbol_gt || x.sku)}</td><td>${zmiana}</td>
        <td>${x.typ === 'decyzja' || CENY_AKCJE_Z_OPISEM.includes(x.kod) ? cenyEsc(x.powod) : ''}</td><td>${cenyEsc(x.kto || (x.typ === 'decyzja' ? 'system:ceny' : ''))}</td></tr>`;
    }).join('') : '<tr><td colspan="6" class="hint">Brak wpisów.</td></tr>';
  } catch (err) { pokazKomunikat(err.message, 'blad'); }
}

document.querySelectorAll('[data-ceny-widok]').forEach((b) => b.addEventListener('click', () => { cenyPokazWidok(b.dataset.cenyWidok); odswiezCeny(); }));
el('ceny-szukaj').addEventListener('input', () => { clearTimeout(cenySzukajTimer); cenySzukajTimer = setTimeout(odswiezCeny, 300); });
// Enter w wyszukiwarce: jeden pasujący towar → od razu karta SKU.
el('ceny-szukaj').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  clearTimeout(cenySzukajTimer);
  await odswiezCeny();
  if (cenyDane && cenyDane.wiersze.length === 1) cenyOtworzKarte(cenyDane.wiersze[0].tw_id);
});
el('ceny-odswiez').addEventListener('click', () => odswiezCeny());
// Zmiana strony: nowa strona od pierwszego wiersza, a pasek nad tabelą na ekranie (klik w dolny pasek
// zostawiałby widok na końcu strony, której już nie ma).
for (const id of ['ceny-strony-gora', 'ceny-strony-dol']) el(id).addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ceny-strona]');
  if (!b || b.disabled) return;
  cenyStrona = Number(b.dataset.cenyStrona);
  await odswiezCeny();
  document.querySelector('#ceny-widok-macierz .ceny-wrap').scrollTop = 0;
  el('ceny-strony-gora').scrollIntoView({ block: 'nearest' });
});
// Raport Allegro Analytics „Czynniki Top oferty” (xlsx) — surowy plik w treści, backend rozpoznaje konto z raportu.
el('ceny-allegro-top').addEventListener('click', () => el('ceny-allegro-top-plik').click());
el('ceny-allegro-top-plik').addEventListener('change', async (e) => {
  const plik = e.target.files[0];
  e.target.value = '';
  if (!plik) return;
  const btn = el('ceny-allegro-top');
  btn.disabled = true;
  try {
    const d = await api('/api/ceny/allegro-top', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: plik });
    pokazKomunikat(`Raport Top ofert ${d.konto}${d.kategoria ? ` (${d.kategoria})` : ''}: ${d.wierszy} ofert, rozpoznanych ${d.dopasowane}. `
      + `Cena za wysoka: ${d.za_wysoka} (Top nad naszym minimum: ${d.szanse}, pod minimum: ${d.ponizej_min}), cena OK: ${d.odpowiednia}. `
      + 'Repricer przelicza Allegro w ciągu ok. 1–2 min (gdy akurat trwa pełny przebieg — zaraz po nim); potem „Odśwież” i filtr „Szansa na Buy Box”.', 'ok');
    odswiezCeny();
  } catch (err) { pokazKomunikat(err.message, 'blad'); } finally { btn.disabled = false; }
});
// Macierz przewija się we własnym okienku na wysokość ekranu (style.css .ceny-wrap). Kółko w dół nad nią
// najpierw dosuwa stronę, aż okienko wypełni ekran — inaczej przewijałyby się wiersze w okienku do połowy
// schowanym pod dolną krawędzią, razem z poziomym paskiem. W górę: przeglądarka sama oddaje stronie.
document.querySelector('#ceny-widok-macierz .ceny-wrap').addEventListener('wheel', (e) => {
  const wrap = e.currentTarget;
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? innerHeight : e.deltaY;
  const top = wrap.getBoundingClientRect().top;
  const stronaNaDole = scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
  if (dy <= 0 || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || top <= 1 || stronaNaDole
    || wrap.scrollHeight <= wrap.clientHeight) return;
  e.preventDefault();
  window.scrollBy(0, Math.min(dy, top));
}, { passive: false });

// --- init ---

przejdzZHasha();
