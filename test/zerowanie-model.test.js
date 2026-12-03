'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../pricing/zerowanie-model');

const TERAZ = Date.parse('2026-12-03T22:00:00Z');
const iso = (minTemu) => new Date(TERAZ - minTemu * 60e3).toISOString();
const x = (o) => ({ rodzaj: 'zero', platforma: 'emag', rynek: 'RO', sku: 'PLA71952', tw_id: 1, ilosc: 302, dostepne: 0,
  widziana: '2026-12-03 21:56:33', ...o });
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

test('po udanym zerowaniu w ciągu 7 dni rynek znów pokazuje ilość → integracja przywraca, automat odpuszcza', () => {
  const h = [{ platforma: 'emag', rynek: 'RO', sku: 'pla71952', status: 'ok', czas: '2026-12-02 10:00:00' }];
  const d = m.decyzjaAuto(x(), opcje({ ostatnie: m.ostatnieZerowania(h), odczyty: m.ostatnieZerowania(h, m.ODCZYTY) }));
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

test('lista starsza niż nasze zerowanie albo odczyt „już 0” (Amazon: lista raz na dobę) → pomijamy, bez „przywraca”', () => {
  for (const status of ['ok', 'juz_zero']) {
    const h = [{ platforma: 'amazon', rynek: 'DE', sku: 'HASF3061', status, czas: '2026-12-03 22:04:50' }];
    const p = x({ platforma: 'amazon', rynek: 'DE', sku: 'HASF3061', widziana: '2026-12-03 09:10:37' });
    const d = m.decyzjaAuto(p, opcje({ obslugiwane: new Set(['amazon']), zeroOd: { 'amazon|DE|HASF3061': iso(40) },
      ostatnie: m.ostatnieZerowania(h), odczyty: m.ostatnieZerowania(h, m.ODCZYTY) }));
    assert.equal(d.zeruj, false);
    assert.equal(d.przywraca, undefined);
    assert.match(d.powod, /sprzed naszego odczytu/);
  }
});

test('stare „już 0”, a rynek znów pokazuje ilość (bez naszego zerowania) → zerujemy', () => {
  const h = [{ platforma: 'emag', rynek: 'RO', sku: 'PLA71952', status: 'juz_zero', czas: '2026-12-03 10:00:00' }];
  const d = m.decyzjaAuto(x(), opcje({ ostatnie: m.ostatnieZerowania(h), odczyty: m.ostatnieZerowania(h, m.ODCZYTY) }));
  assert.deepEqual(d, { zeruj: true });
});
