'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../pricing/zerowanie-model');

const TERAZ = Date.parse('2026-12-03T22:00:00Z');
const iso = (minTemu) => new Date(TERAZ - minTemu * 60e3).toISOString();
const x = (o) => ({ rodzaj: 'zero', platforma: 'emag', rynek: 'RO', sku: 'PLA71952', tw_id: 1, ilosc: 302, dostepne: 0, ...o });
const opcje = (o = {}) => ({ obslugiwane: new Set(['emag', 'kaufland']), zeroOd: { 'emag|RO|PLA71952': iso(31) }, ostatnie: new Map(),
  pewna: true, teraz: TERAZ, ...o });

test('zero widziane od dwóch przebiegów, pewne powiązanie, rynek włączony → zeruj', () => {
  assert.deepEqual(m.decyzjaAuto(x(), opcje()), { zeruj: true });
});

test('pierwszy przebieg z zerem → czeka (chwilowe zero w GT nie zamyka oferty)', () => {
  const d = m.decyzjaAuto(x(), opcje({ zeroOd: { 'emag|RO|PLA71952': iso(1) } }));
  assert.equal(d.zeruj, false);
  assert.match(d.powod, /drugi przebieg/);
});

test('zamrożona przy stanie w GT, rynek wyłączony, niepewne powiązanie → nie', () => {
  assert.equal(m.decyzjaAuto(x({ rodzaj: 'zamrozona' }), opcje()).zeruj, false);
  assert.equal(m.decyzjaAuto(x({ platforma: 'amazon', rynek: 'DE' }), opcje()).zeruj, false);
  assert.equal(m.decyzjaAuto(x(), opcje({ pewna: false })).zeruj, false);
});

test('po udanym zerowaniu w ciągu 7 dni oferta wróciła → integracja przywraca, automat odpuszcza', () => {
  const ostatnie = m.ostatnieZerowania([{ platforma: 'emag', rynek: 'RO', sku: 'pla71952', status: 'ok', czas: '2026-12-02 10:00:00' }]);
  const d = m.decyzjaAuto(x(), opcje({ ostatnie }));
  assert.equal(d.zeruj, false);
  assert.equal(d.przywraca, true);
});

test('nieudane zerowanie nie blokuje kolejnej próby, stare (> 7 dni) też nie', () => {
  const ostatnie = m.ostatnieZerowania([
    { platforma: 'emag', rynek: 'RO', sku: 'PLA71952', status: 'blad', czas: '2026-12-03 21:00:00' },
    { platforma: 'emag', rynek: 'RO', sku: 'PLA71952', status: 'ok', czas: '2026-11-20 10:00:00' },
  ]);
  assert.equal(m.decyzjaAuto(x(), opcje({ ostatnie })).zeruj, true);
});

test('plan: limit zapisów na przebieg, reszta z powodem', () => {
  const lista = Array.from({ length: 5 }, (_, i) => x({ sku: `S${i}` }));
  const zeroOd = Object.fromEntries(lista.map((p) => [m.kluczZerowania(p), iso(40)]));
  const { zerowac, pominiete } = m.planAuto(lista, { ...opcje({ zeroOd }), pewne: () => true, limit: 3 });
  assert.equal(zerowac.length, 3);
  assert.equal(pominiete.length, 2);
  assert.equal(pominiete[0].powod, 'limit przebiegu');
});

test('pamięć zer: zachowuje pierwsze zobaczenie, zapomina klucze spoza listy, pomija zamrożone', () => {
  const pop = { 'emag|RO|PLA71952': '2026-12-03T20:00:00.000Z', 'emag|RO|STARY': '2026-12-01T00:00:00.000Z' };
  const z = m.zeraOd([x(), x({ sku: 'NOWY' }), x({ sku: 'ZAMR', rodzaj: 'zamrozona' })], pop, TERAZ);
  assert.equal(z['emag|RO|PLA71952'], '2026-12-03T20:00:00.000Z');
  assert.equal(z['emag|RO|NOWY'], new Date(TERAZ).toISOString());
  assert.equal(z['emag|RO|STARY'], undefined);
  assert.equal(z['emag|RO|ZAMR'], undefined);
});

test('przed zapisem: GT musi być ≤ 0 i znane, oferta aktywna z ilością', () => {
  assert.deepEqual(m.przedZapisem({ gt: 0, rynek: { aktywna: true, ilosc: 5 } }), { zapis: true });
  assert.deepEqual(m.przedZapisem({ gt: -2, rynek: { aktywna: true, ilosc: 1 } }), { zapis: true });
  assert.equal(m.przedZapisem({ gt: 3, rynek: { aktywna: true, ilosc: 5 } }).status, 'gt_ma_stan');
  assert.equal(m.przedZapisem({ gt: null, rynek: { aktywna: true, ilosc: 5 } }).status, 'blad');
  assert.equal(m.przedZapisem({ gt: 0, rynek: null }).status, 'juz_zero');
  assert.equal(m.przedZapisem({ gt: 0, rynek: { aktywna: false, ilosc: 5 } }).status, 'juz_zero');
  assert.equal(m.przedZapisem({ gt: 0, rynek: { aktywna: true, ilosc: 0 } }).status, 'juz_zero');
});
