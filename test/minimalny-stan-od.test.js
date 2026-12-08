'use strict';

// Dokument strefy nie rosci sobie wiecej, niz najmniej lezalo na K4 od jego daty
// (rozbicie-stanu: minimalnyStanOd + stan_min_od w rozbijStanK4). Zgloszenie SIM76207, 08.12.2026.

const test = require('node:test');
const assert = require('node:assert/strict');
const { minimalnyStanOd, rozbijStanK4 } = require('../services/rozbicie-stanu');

test('minimalnyStanOd: zero po drodze zeruje roszczenie starszego dokumentu', () => {
  // SIM76207: 30.11 przywozki (+3), sprzedaz do 01.12 -> 0, 08.12 zwrot +1 -> stan 1
  const ruchy = new Map([['2026-11-30', 3], ['2026-12-01', -3], ['2026-12-08', 1]]);
  const min = minimalnyStanOd({ stanTeraz: 1, ruchy, dzis: '2026-12-08', daty: ['2026-11-30', '2026-12-08'] });
  assert.equal(min.get('2026-11-30'), 0);
  assert.equal(min.get('2026-12-08'), 1);
});

test('minimalnyStanOd: bez zejscia ponizej - roszczenie zostaje', () => {
  const ruchy = new Map([['2026-12-01', 2], ['2026-12-03', -1]]);
  const min = minimalnyStanOd({ stanTeraz: 5, ruchy, dzis: '2026-12-05', daty: ['2026-12-01'] });
  assert.equal(min.get('2026-12-01'), 5);  // koniec 01.12: 6, 03.12: 5, dzis 5
});

test('minimalnyStanOd: liczy koniec dnia dokumentu wlacznie i stan biezacy', () => {
  // dzien dokumentu konczy sie na 1 (przyszlo 2, zeszlo 2 przy stanie 1), potem dochodzi 4
  const ruchy = new Map([['2026-12-02', 0], ['2026-12-03', 4]]);
  const min = minimalnyStanOd({ stanTeraz: 5, ruchy, dzis: '2026-12-04', daty: ['2026-12-02', '2026-12-04'] });
  assert.equal(min.get('2026-12-02'), 1);
  assert.equal(min.get('2026-12-04'), 5);
});

test('minimalnyStanOd: ujemny wynik metody liczy sie jak zero, przyszla data = stan biezacy', () => {
  const ruchy = new Map([['2026-12-05', 10]]);
  const min = minimalnyStanOd({ stanTeraz: 3, ruchy, dzis: '2026-12-05', daty: ['2026-12-01', '2026-12-09'] });
  assert.equal(min.get('2026-12-01'), 0);
  assert.equal(min.get('2026-12-09'), 3);
});

test('rozbijStanK4: rozlozony zwrot zostaje na polce, widmowa przywozka nie zabiera sztuki', () => {
  const dok = [
    { rodzaj: 'przywozka', pz_nr: 'MM 526/2026', data: '2026-11-30', ilosc: 1, stan_min_od: 0 },
  ];
  const r = rozbijStanK4(1, 1, dok);
  assert.equal(r.przywozki.length, 0);
  assert.equal(r.polka, 1);
  assert.equal(r.polka_klamie, 0);
});

test('rozbijStanK4: bez historii (stan_min_od brak) zachowanie jak dotad', () => {
  const dok = [{ rodzaj: 'przywozka', pz_nr: 'MM 526/2026', data: '2026-11-30', ilosc: 1 }];
  const r = rozbijStanK4(1, 1, dok);
  assert.equal(r.przywozki.length, 1);
  assert.equal(r.polka, 0);
});

test('rozbijStanK4: czesciowe zejscie przycina roszczenie, nie kasuje go', () => {
  const dok = [{ rodzaj: 'zwrot', pz_nr: 'PZ 1/2026', data: '2026-12-01', ilosc: 3, stan_min_od: 2 }];
  const r = rozbijStanK4(5, 3, dok);
  assert.equal(r.zwroty[0].ilosc, 2);
  assert.equal(r.polka, 3);
});
