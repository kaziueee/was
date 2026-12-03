'use strict';

// Zerowanie ofert przy zerze w GT (2026-12-03) — czysta logika, bez bazy, GT i API (testy: test/zerowanie-model.test.js).
//
// Kontrola stanów (pricing/kontrola-stanu.js) znajduje aktywne oferty z ilością, choć w GT dostępne ≤ 0 — każda
// sprzedaż z nich kończy się anulowaniem. Dotąd ekran tylko je pokazywał. Teraz WMS umie je zamknąć: przycisk
// „Wyzeruj” (człowiek) i automat w workerze po każdym przebiegu kontroli (prośba usera 2026-12-03: „najlepiej
// auto zamykanie”). Wykonanie: pricing/zerowanie.js.
//
// Zabezpieczenia automatu (ręczny przycisk przechodzi tylko przez dwa ostatnie — człowiek patrzy na listę):
//   1. Tylko rodzaj `zero` — zamrożona przy stanie w GT > 0 to sprawa ilości, nie zamknięcia.
//   2. Tylko pewne powiązanie SKU z towarem GT (pricing/powiazania.js) — inaczej nie wiemy, czy zero dotyczy TEGO towaru.
//   3. Zero musi się utrzymać przez dwa przebiegi kontroli (≥ MIN_ZERO_MIN) — chwilowe zero w GT (MM w toku, dostawa
//      przed zaksięgowaniem) nie zamyka oferty.
//   4. Lista starsza niż nasz ostatni odczyt oferty (Amazon i Empik synchronizują listę raz na dobę) = pomijamy.
//      Najwyżej raz na LIMIT_AUTO_DNI na ofertę: gdy po naszym zerowaniu ilość wraca, a GT dalej 0, to oferta jest
//      powiązana z integracją (BaseLinker / Sellasist), która liczy inaczej — kolejne zerowania byłyby przeciąganiem
//      liny co 30 min. Taka oferta zostaje człowiekowi z dopiskiem „integracja przywraca”.
//   5. Najwyżej NA_PRZEBIEG zapisów na przebieg — błąd w danych nie zamknie hurtem połowy asortymentu.
//   6. Tuż przed zapisem: świeży stan GT (dostępne ≤ 0) i świeży odczyt oferty na rynku (aktywna, ilość > 0).
//
// Empik: brak — Mirakl zmienia ilość tylko pełną aktualizacją oferty (OF24 zeruje pola niewysłane, OF01 to cała
// oferta), a stan Empiku trzyma BaseLinker. Zamyka się ręcznie w panelu.

const MIN_ZERO_MIN = 25;        // dwa przebiegi co 30 min, z zapasem na rozjazd zegara przebiegu
const LIMIT_AUTO_DNI = 7;
const NA_PRZEBIEG = 20;

const kluczZerowania = (x) => `${x.platforma}|${x.rynek}|${String(x.sku || '').trim().toUpperCase()}`;

function czasMs(t) {
  if (!t) return NaN;
  const s = String(t);
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
}

// Pamięć „od kiedy widzimy zero” — nowa mapa dla bieżącej listy (klucz zniknął z listy = zapominamy go).
function zeraOd(lista, poprzednie = {}, teraz = Date.now()) {
  const m = {};
  for (const x of lista || []) {
    if (x.rodzaj !== 'zero') continue;
    const k = kluczZerowania(x);
    m[k] = poprzednie[k] && Number.isFinite(czasMs(poprzednie[k])) ? poprzednie[k] : new Date(teraz).toISOString();
  }
  return m;
}

// Ostatnie zerowanie o podanym statusie per klucz: domyślnie udane (ok); z ODCZYTY — także „już zero”, czyli każdy
// nasz świeży odczyt oferty, który mówił, że jej ilość = 0.
const ODCZYTY = ['ok', 'juz_zero'];
function ostatnieZerowania(historia, statusy = ['ok']) {
  const m = new Map();
  for (const z of historia || []) {
    if (!statusy.includes(z.status)) continue;
    const k = kluczZerowania(z);
    const byl = m.get(k);
    if (!byl || czasMs(z.czas) > czasMs(byl.czas)) m.set(k, z);
  }
  return m;
}

// Czy automat zeruje pozycję z listy kontroli. obslugiwane: Set platform, na których automat działa (env).
// → { zeruj: true } albo { zeruj: false, powod }
function decyzjaAuto(x, { obslugiwane, zeroOd, ostatnie, odczyty, pewna, teraz = Date.now() }) {
  if (x.rodzaj !== 'zero') return { zeruj: false, powod: 'nie zero w GT' };
  if (!obslugiwane.has(x.platforma)) return { zeruj: false, powod: 'automat na tym rynku wyłączony' };
  if (!pewna) return { zeruj: false, powod: 'niepewne powiązanie SKU z towarem GT' };
  const od = czasMs(zeroOd?.[kluczZerowania(x)]);
  if (!Number.isFinite(od) || teraz - od < MIN_ZERO_MIN * 60e3) return { zeruj: false, powod: 'czeka na drugi przebieg' };
  // Lista kontroli bierze ilość z ostatniej synchronizacji listy (Amazon i Empik raz na dobę). Gdy nasz świeży odczyt
  // (zerowanie albo „już zero”) jest nowszy niż te dane, lista jest po prostu stara — bez tego automat co 30 min
  // pytałby rynek o ofertę, którą sam wyzerował rano.
  const odczyt = odczyty?.get(kluczZerowania(x));
  const widziana = czasMs(x.widziana);
  if (odczyt && (!Number.isFinite(widziana) || widziana <= czasMs(odczyt.czas))) return { zeruj: false, powod: 'dane rynku sprzed naszego odczytu (0 szt.)' };
  // Dane rynku NOWSZE niż nasze zerowanie, a ilość wróciła: integracja (BaseLinker / Sellasist) ją przywraca.
  const z = ostatnie?.get(kluczZerowania(x));
  if (z && teraz - czasMs(z.czas) < LIMIT_AUTO_DNI * 864e5) return { zeruj: false, powod: 'integracja przywraca', przywraca: true };
  return { zeruj: true };
}

// Wybór pozycji do automatu w jednym przebiegu: decyzje dla wszystkich, zapis najwyżej dla NA_PRZEBIEG.
function planAuto(lista, opcje) {
  const zerowac = [], pominiete = [];
  for (const x of lista || []) {
    if (x.rodzaj !== 'zero') continue;
    const d = decyzjaAuto(x, { ...opcje, pewna: opcje.pewne?.(x) });
    if (d.zeruj && zerowac.length < (opcje.limit ?? NA_PRZEBIEG)) zerowac.push(x);
    else pominiete.push({ ...x, powod: d.zeruj ? 'limit przebiegu' : d.powod, przywraca: !!d.przywraca });
  }
  return { zerowac, pominiete };
}

// Ostatnia kontrola tuż przed zapisem. gt: dostępne teraz (null = GT nic nie powiedziało),
// rynek: { aktywna, ilosc } ze świeżego odczytu (null = oferty nie ma). → { zapis: true } | { status, opis }
function przedZapisem({ gt, rynek }) {
  if (gt == null || !Number.isFinite(Number(gt))) return { status: 'blad', opis: 'GT nie podało stanu — nie zerujemy na ślepo' };
  if (Number(gt) > 0) return { status: 'gt_ma_stan', opis: `w GT jest już ${gt} szt. dostępne — oferta zostaje` };
  if (!rynek) return { status: 'juz_zero', opis: 'oferty nie ma już wśród aktywnych na rynku' };
  if (!rynek.aktywna) return { status: 'juz_zero', opis: 'oferta już nieaktywna' };
  if (!(Number(rynek.ilosc) > 0)) return { status: 'juz_zero', opis: 'na rynku już 0 szt.' };
  return { zapis: true };
}

module.exports = {
  MIN_ZERO_MIN, LIMIT_AUTO_DNI, NA_PRZEBIEG, ODCZYTY,
  kluczZerowania, zeraOd, ostatnieZerowania, decyzjaAuto, planAuto, przedZapisem, czasMs,
};
