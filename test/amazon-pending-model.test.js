'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../services/amazon-pending-model');

const NR1 = '302-1111111-1111111';
const NR2 = '405-2222222-2222222';
const tw = new Map([['HASG0501', 101], ['MGA540304', 102], ['MATJGB52', 103]]);
const teraz = Date.parse('2026-11-30T12:00:00Z');
const nasze = (nad = {}) => ({ dok_id: 7001, nr: NR1, numer: 'ZK 1/2026', otwarte: true, ma_fs: false, utworzono: '2026-11-30T00:00:00Z', ...nad });
const baza = (nad = {}) => ({ pending: [], nasze: [], zIntegracji: new Set(), statusy: new Map(), twIdPoSymbolu: tw, teraz, ...nad });

test('klucz i numer z uwag — tylko nasze ZK', () => {
  assert.equal(m.klucz(NR1), `WMS-AMZ-PENDING:${NR1}`);
  assert.equal(m.numerZKlucza(`WMS-AMZ-PENDING:${NR1} rezerwacja`), NR1);
  assert.equal(m.numerZKlucza(`Am${NR1}-1 zamówienie Amazon`), null);     // ZK integracji
  assert.equal(m.numerZKlucza(null), null);
});

test('pozycje: sumuje ten sam towar, nieznane SKU wypada do raportu, cena 0', () => {
  const r = m.pozycjeZk([{ sku: 'HASG0501', ilosc: 1 }, { sku: 'HASG0501', ilosc: 2 }, { sku: 'HASF6231-F6732-1', ilosc: 1 }, { sku: 'MGA540304', ilosc: 0 }], tw);
  assert.deepEqual(r.pozycje, [{ tw_id: 101, ilosc: 3, cena_netto: 0 }]);
  assert.deepEqual(r.nieznane, ['HASF6231-F6732-1']);
});

test('nowe Pending → załóż ZK', () => {
  const d = m.decyzje(baza({ pending: [{ nr: NR1, pozycje: [{ sku: 'MGA540304', ilosc: 2 }] }] }));
  assert.deepEqual(d.zaloz, [{ nr: NR1, pozycje: [{ tw_id: 102, ilosc: 2, cena_netto: 0 }] }]);
  assert.equal(d.usun.length, 0);
});

test('Pending, które już trzymamy → nic', () => {
  const d = m.decyzje(baza({ pending: [{ nr: NR1, pozycje: [{ sku: 'HASG0501', ilosc: 1 }] }], nasze: [nasze()] }));
  assert.deepEqual([d.zaloz, d.usun, d.doSprawdzenia], [[], [], []]);
});

test('Pending z samymi nieznanymi SKU → bez ZK, w pominiętych', () => {
  const d = m.decyzje(baza({ pending: [{ nr: NR1, pozycje: [{ sku: 'XXX', ilosc: 1 }] }] }));
  assert.equal(d.zaloz.length, 0);
  assert.match(d.pominiete[0].powod, /XXX/);
});

test('cena z GT: pozycja dostaje cenę netto, bez ceny wypada (OKITRADE odmawia ZK z ceną 0)', () => {
  const ceny = new Map([[101, 12.5], [102, 0]]);
  const r = m.pozycjeZk([{ sku: 'HASG0501', ilosc: 1 }, { sku: 'MGA540304', ilosc: 1 }], tw, ceny);
  assert.deepEqual(r.pozycje, [{ tw_id: 101, ilosc: 1, cena_netto: 12.5 }]);
  assert.deepEqual(r.nieznane, ['MGA540304 (brak ceny w GT)']);
  const d = m.decyzje(baza({ pending: [{ nr: NR1, pozycje: [{ sku: 'HASG0501', ilosc: 2 }] }], cenaNetto: ceny }));
  assert.deepEqual(d.zaloz[0].pozycje, [{ tw_id: 101, ilosc: 2, cena_netto: 12.5 }]);
});

test('Pending, dla którego integracja ma już ZK → nie zakładamy drugiego', () => {
  const d = m.decyzje(baza({ pending: [{ nr: NR1, pozycje: [{ sku: 'HASG0501', ilosc: 1 }] }], zIntegracji: new Set([NR1]) }));
  assert.equal(d.zaloz.length, 0);
});

test('opłacone i jest ZK integracji → usuń nasze (także gdy Amazon dalej mówi Pending)', () => {
  const d = m.decyzje(baza({ nasze: [nasze()], zIntegracji: new Set([NR1]) }));
  assert.deepEqual(d.usun, [{ dok_id: 7001, nr: NR1, powod: 'jest ZK integracji' }]);
  const d2 = m.decyzje(baza({ nasze: [nasze()], zIntegracji: new Set([NR1]), pending: [{ nr: NR1, pozycje: [] }] }));
  assert.equal(d2.usun.length, 1);
});

test('anulowane na Amazonie → usuń', () => {
  const d = m.decyzje(baza({ nasze: [nasze()], statusy: new Map([[NR1, 'Canceled']]) }));
  assert.deepEqual(d.usun, [{ dok_id: 7001, nr: NR1, powod: 'anulowane na Amazonie' }]);
});

test('opłacone bez ZK integracji → czekamy, po 72 h do sprawdzenia', () => {
  const swieze = m.decyzje(baza({ nasze: [nasze()], statusy: new Map([[NR1, 'Unshipped']]) }));
  assert.deepEqual([swieze.usun, swieze.doSprawdzenia], [[], []]);
  const stare = m.decyzje(baza({ nasze: [nasze({ utworzono: '2026-11-26T00:00:00Z' })], statusy: new Map([[NR1, 'Shipped']]) }));
  assert.equal(stare.usun.length, 0);
  assert.match(stare.doSprawdzenia[0].powod, /Shipped/);
});

test('status nieznany (API padło) → rezerwacja zostaje, nawet stara', () => {
  const d = m.decyzje(baza({ nasze: [nasze({ utworzono: '2026-11-01T00:00:00Z' })] }));
  assert.deepEqual([d.usun, d.doSprawdzenia], [[], []]);
});

test('nasze ZK zrealizowane albo z FS → nie ruszamy, do sprawdzenia', () => {
  for (const z of [nasze({ otwarte: false }), nasze({ ma_fs: true })]) {
    const d = m.decyzje(baza({ nasze: [z], statusy: new Map([[NR1, 'Canceled']]), zIntegracji: new Set([NR1]) }));
    assert.equal(d.usun.length, 0);
    assert.equal(d.doSprawdzenia.length, 1);
  }
});

test('dwa nasze ZK na jedno zamówienie → żadnego nie usuwamy, do sprawdzenia', () => {
  const d = m.decyzje(baza({ nasze: [nasze(), nasze({ dok_id: 7002 })], statusy: new Map([[NR1, 'Canceled']]) }));
  assert.equal(d.usun.length, 0);
  assert.match(d.doSprawdzenia[0].powod, /2 nasze ZK/);
});

test('różne zamówienia w jednym przebiegu', () => {
  const d = m.decyzje(baza({
    pending: [{ nr: NR2, pozycje: [{ sku: 'MATJGB52', ilosc: 1 }] }],
    nasze: [nasze()], statusy: new Map([[NR1, 'Canceled']]),
  }));
  assert.equal(d.zaloz[0].nr, NR2);
  assert.equal(d.usun[0].nr, NR1);
});

test('numer oryginału: otwarte nasze ZK bez numeru Amazona → do uzupełnienia; usuwane i z numerem — nie', () => {
  const d = m.decyzje(baza({ nasze: [nasze({ oryg: '' }), nasze({ dok_id: 7002, nr: NR2, oryg: NR2 })], pending: [{ nr: NR1, pozycje: [] }, { nr: NR2, pozycje: [] }] }));
  assert.deepEqual(d.numer, [{ dok_id: 7001, nr: NR1 }]);
  const anul = m.decyzje(baza({ nasze: [nasze({ oryg: '' })], statusy: new Map([[NR1, 'Canceled']]) }));
  assert.deepEqual(anul.numer, []);
  const integr = m.decyzje(baza({ nasze: [nasze({ oryg: '' })], zIntegracji: new Set([NR1]) }));
  assert.deepEqual(integr.numer, []);
  const bezPola = m.decyzje(baza({ nasze: [nasze()], pending: [{ nr: NR1, pozycje: [] }] }));   // stary wywołujący bez oryg
  assert.deepEqual(bezPola.numer, []);
});
