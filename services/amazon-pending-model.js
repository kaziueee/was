'use strict';

// Rezerwacja zamówień Amazon w statusie Pending (2026-11-30) — CZYSTA logika, bez GT, SP-API i mostu.
//
// Problem: zamówienie Amazona przed autoryzacją płatności (Pending) zbija stan tylko na Amazonie. Integracja
// (Sellasist / BaseLinker) pobiera je dopiero po opłaceniu, więc do tego czasu GT nie ma ZK i SubLinker wysyła na
// pozostałe kanały pełny stan — ostatnia sztuka sprzedaje się drugi raz, a Amazon kończy się anulowaniem
// (Cancellation Rate, negatywy). Pomiar 30.11: 63 zamówienia Pending naraz, ~40 starszych niż 12 h, najstarsze 8 dni.
//
// Rozwiązanie: na każde zamówienie Pending — osobne ZK z rezerwacją na K4, klucz w uwagach. SubLinker odejmuje
// rezerwacje od stanu (potwierdzone przez usera), więc pozostałe kanały widzą mniej.
//
// STANEM jest GT: nasze ZK = te z kluczem w uwagach. Bez własnej tabeli — nie ma czego rozjechać z GT.
// Cykl życia ZK:
//   Pending (nowe)                 → załóż
//   Pending (dalej)                → nic
//   opłacone, jest ZK integracji   → usuń nasze (przez chwilę rezerwacja podwójna — bezpieczny kierunek)
//   opłacone, ZK integracji brak   → czekaj; po LIMIT_H do sprawdzenia przez człowieka
//   Canceled                       → usuń
//   status nieznany (API padło)    → nic — przy niepewności rezerwacja zostaje, nie zgadujemy
//   nasze ZK zrealizowane / z FS   → nie ruszamy, do sprawdzenia (ktoś coś z nim zrobił w Subiekcie)

const PREFIKS = 'WMS-AMZ-PENDING:';
const LIMIT_H = 72;                                  // nasze ZK bez Pending i bez ZK integracji dłużej = do sprawdzenia
const NUMER = /^\d{3}-\d{7}-\d{7}$/;

const klucz = (nr) => `${PREFIKS}${nr}`;

// Numer Amazona z uwag NASZEGO ZK (klucz na początku); null = nie nasze.
function numerZKlucza(uwagi) {
  const s = String(uwagi || '');
  if (!s.startsWith(PREFIKS)) return null;
  const nr = s.slice(PREFIKS.length).match(/^\d{3}-\d{7}-\d{7}/);
  return nr ? nr[0] : null;
}

// Pozycje zamówienia → pozycje ZK. SKU Amazona = symbol GT; nieznane SKU nie zgadujemy (np. „HASF6231-F6732-1”) —
// pozycja wypada i idzie do raportu. Te same towary w kilku pozycjach sumujemy.
// Cena: OKITRADE odmawia zapisu ZK z ceną 0 (Sfera 0x80040F82 przy Zapisz, sprawdzone 30.11 — podgląd przechodzi,
// ta sama pozycja z ceną 9999 się zapisuje; Z_KAJTEK ma inne ustawienia). Amazon przy Pending nie podaje ceny, więc
// bierzemy cenę netto z GT (cenaNetto: tw_Id → cena, Specjalna, a bez niej Detaliczna). Bez ceny pozycja wypada.
function pozycjeZk(pozycje, twIdPoSymbolu, cenaNetto = null) {
  const suma = new Map();
  const nieznane = [];
  for (const p of pozycje || []) {
    const ilosc = Number(p.ilosc) || 0;
    if (ilosc <= 0) continue;
    const twId = twIdPoSymbolu.get(String(p.sku || ''));
    if (!twId) { nieznane.push(String(p.sku || '')); continue; }
    if (cenaNetto && !(cenaNetto.get(twId) > 0)) { nieznane.push(`${p.sku} (brak ceny w GT)`); continue; }
    suma.set(twId, (suma.get(twId) || 0) + ilosc);
  }
  return { pozycje: [...suma].map(([tw_id, ilosc]) => ({ tw_id, ilosc, cena_netto: cenaNetto ? cenaNetto.get(tw_id) : 0 })), nieznane };
}

// Decyzje jednego przebiegu.
//  pending:        [{ nr, kupiono, pozycje: [{ sku, ilosc }] }] — z SP-API, bieżące Pending
//  nasze:          [{ dok_id, nr, numer, otwarte, ma_fs, utworzono, oryg }] — nasze ZK w GT (otwarte = dok_Status 7,
//                  oryg = dok_NrPelnyOryg; numer Amazona trafia tam, żeby szukać ZK w Subiekcie po numerze zamówienia)
//  zIntegracji:    Set numerów Amazona, dla których w GT jest ZK integracji (nie nasze)
//  statusy:        Map nr → OrderStatus z SP-API dla naszych ZK, których nie ma już w Pending (brak wpisu = nieznany)
//  twIdPoSymbolu:  Map symbol → tw_Id
//  cenaNetto:      Map tw_Id → cena netto z GT (opcjonalnie; bez niej cena 0)
// → { zaloz: [{nr, pozycje}], usun: [{dok_id, nr, powod}], numer: [{dok_id, nr}], doSprawdzenia: [...], pominiete: [...] }
//   numer = otwarte nasze ZK bez numeru Amazona w numerze oryginału (założone przed 30.11 14:00) — do uzupełnienia
function decyzje({ pending, nasze, zIntegracji, statusy, twIdPoSymbolu, cenaNetto = null, teraz = Date.now() }) {
  const wynik = { zaloz: [], usun: [], numer: [], doSprawdzenia: [], pominiete: [] };
  const naszePoNr = new Map();
  for (const z of nasze) {
    if (!naszePoNr.has(z.nr)) naszePoNr.set(z.nr, []);
    naszePoNr.get(z.nr).push(z);
  }
  const pendingNr = new Set();

  for (const o of pending) {
    if (!NUMER.test(String(o.nr))) continue;
    pendingNr.add(o.nr);
    if (naszePoNr.has(o.nr)) continue;                          // już trzymamy
    if (zIntegracji.has(o.nr)) continue;                         // integracja już ma ZK (rzadkie: Pending po imporcie)
    const { pozycje, nieznane } = pozycjeZk(o.pozycje, twIdPoSymbolu, cenaNetto);
    if (nieznane.length) wynik.pominiete.push({ nr: o.nr, powod: `pominięte pozycje: ${nieznane.join(', ')}` });
    if (pozycje.length) wynik.zaloz.push({ nr: o.nr, pozycje });
  }

  for (const [nr, lista] of naszePoNr) {
    if (lista.length > 1) wynik.doSprawdzenia.push({ nr, dok_id: lista.map((z) => z.dok_id).join(','), powod: `${lista.length} nasze ZK na jedno zamówienie` });
    for (const z of lista) {
      if (!z.otwarte || z.ma_fs) {
        wynik.doSprawdzenia.push({ nr, dok_id: z.dok_id, powod: 'nasze ZK zrealizowane albo z FS — nie ruszamy' });
        continue;
      }
      if (lista.length > 1) continue;                            // dubel — człowiek, nie automat
      if (zIntegracji.has(nr)) { wynik.usun.push({ dok_id: z.dok_id, nr, powod: 'jest ZK integracji' }); continue; }
      if (z.oryg !== undefined && String(z.oryg || '').trim() !== nr) wynik.numer.push({ dok_id: z.dok_id, nr });
      if (pendingNr.has(nr)) continue;
      const status = statusy.get(nr);
      if (status === 'Canceled') {
        wynik.numer = wynik.numer.filter((x) => x.dok_id !== z.dok_id);   // i tak znika
        wynik.usun.push({ dok_id: z.dok_id, nr, powod: 'anulowane na Amazonie' });
        continue;
      }
      if (!status) continue;                                     // nie wiemy — rezerwacja zostaje
      const wiekH = (teraz - Date.parse(z.utworzono)) / 36e5;
      if (Number.isFinite(wiekH) && wiekH > LIMIT_H) {
        wynik.doSprawdzenia.push({ nr, dok_id: z.dok_id, powod: `status ${status}, brak ZK integracji od ${Math.round(wiekH)} h` });
      }
    }
  }
  return wynik;
}

module.exports = { PREFIKS, LIMIT_H, klucz, numerZKlucza, pozycjeZk, decyzje };
