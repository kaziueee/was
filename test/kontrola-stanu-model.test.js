'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sprawdz, ofertaErli, mapaWystawien } = require('../pricing/kontrola-stanu-model');

const TERAZ = Date.parse('2026-12-01T12:00:00Z');
const gt = new Map([
  [1, { dostepne: 0, symbol: 'NER0314' }],
  [2, { dostepne: 1, symbol: 'NER11603' }],
  [3, { dostepne: 5956, symbol: 'MAGI008324' }],
  [4, { dostepne: -1, symbol: 'ZEST', zestaw: true }],
  [5, { dostepne: 40, symbol: 'OK40' }],
]);
const o = (x) => ({ platforma: 'kaufland', rynek: 'DE', aktywna: 1, ...x });

test('aktywna oferta z ilością przy zerze w GT = zero', () => {
  const w = sprawdz({ oferty: [o({ sku: 'NER0314', tw_id: 1, ilosc: 3 })], gt, teraz: TERAZ });
  assert.equal(w.lista.length, 1);
  assert.equal(w.lista[0].rodzaj, 'zero');
  assert.equal(w.lista[0].nadwyzka, 3);
  assert.equal(w.liczniki.zero, 1);
});

test('ujemne dostępne (rezerwacje ponad stan) też jest zerem, nadwyżka liczona od zera', () => {
  const w = sprawdz({ oferty: [o({ sku: 'ZEST', tw_id: 4, ilosc: 5 })], gt, teraz: TERAZ });
  assert.equal(w.lista[0].rodzaj, 'zero');
  assert.equal(w.lista[0].nadwyzka, 5);
  assert.equal(w.lista[0].zestaw, true);
});

test('oferta z ilością 0, nieaktywna, FBA, Allegro zagranica i bez dopasowania — pomijane', () => {
  const w = sprawdz({
    oferty: [
      o({ sku: 'NER0314', tw_id: 1, ilosc: 0 }),
      o({ sku: 'NER0314', tw_id: 1, ilosc: 2, aktywna: 0 }),
      o({ platforma: 'amazon', rynek: 'DE', sku: 'NER0314', tw_id: 1, ilosc: 2, kanal: 'AMAZON_EU' }),
      o({ platforma: 'allegro_zagr', rynek: 'EKAJTEK_CZ', sku: 'NER0314', tw_id: 1, ilosc: 2 }),
      o({ sku: 'OBCY', tw_id: null, ilosc: 2 }),
      o({ sku: 'NIEZNANY', tw_id: 999, ilosc: 2 }),
    ],
    gt, teraz: TERAZ,
  });
  assert.equal(w.lista.length, 0);
  assert.equal(w.sprawdzone, 0);
});

test('wystawiona z WMS, ilość bez zmian od ponad doby i inna niż w GT = zamrożona', () => {
  const w = sprawdz({
    oferty: [o({ sku: 'MAGI008324', tw_id: 3, ilosc: 7680 })],
    wystawienia: [{ platforma: 'kaufland', rynek: 'DE', sku: 'MAGI008324', ilosc: 7680, czas: '2026-11-09 21:10:38', status: 'widoczna' }],
    gt, teraz: TERAZ,
  });
  assert.equal(w.lista.length, 1);
  assert.equal(w.lista[0].rodzaj, 'zamrozona');
  assert.equal(w.lista[0].nadwyzka, 7680 - 5956);
});

test('świeże wystawienie (< doby) jeszcze nie jest zamrożone', () => {
  const w = sprawdz({
    oferty: [o({ sku: 'MAGI008324', tw_id: 3, ilosc: 7680 })],
    wystawienia: [{ platforma: 'kaufland', rynek: 'DE', sku: 'MAGI008324', ilosc: 7680, czas: '2026-12-01 01:00:00', status: 'widoczna' }],
    gt, teraz: TERAZ,
  });
  assert.equal(w.lista.length, 0);
});

test('ilość równa GT, poniżej GT albo zmieniona od wystawienia — nie jest zamrożeniem', () => {
  const w = sprawdz({
    oferty: [o({ sku: 'OK40', tw_id: 5, ilosc: 40 }), o({ sku: 'MAGI008324', tw_id: 3, ilosc: 6000 }), o({ platforma: 'erli', rynek: 'PL', sku: 'OK40', tw_id: 5, ilosc: 30 })],
    wystawienia: [
      { platforma: 'kaufland', rynek: 'DE', sku: 'OK40', ilosc: 40, czas: '2026-11-09 21:10:38', status: 'widoczna' },
      { platforma: 'kaufland', rynek: 'DE', sku: 'MAGI008324', ilosc: 7680, czas: '2026-11-09 21:10:38', status: 'widoczna' },
      // stoi na ilości z wystawienia, ale poniżej GT (BaseLinker liczy stan inaczej) — nie grozi nadsprzedażą
      { platforma: 'erli', rynek: 'PL', sku: 'OK40', ilosc: 30, czas: '2026-11-26 10:00:00', status: 'wyslane' },
    ],
    gt, teraz: TERAZ,
  });
  assert.equal(w.lista.length, 0);
  assert.equal(w.sprawdzone, 3);
});

test('zero i zamrożenie naraz: rodzaj zero z flagą, zera na początku listy', () => {
  const w = sprawdz({
    oferty: [
      o({ sku: 'MAGI008324', tw_id: 3, ilosc: 7680 }),
      o({ platforma: 'erli', rynek: 'PL', sku: 'NER0314', tw_id: 1, ilosc: 32 }),
    ],
    wystawienia: [
      { platforma: 'kaufland', rynek: 'DE', sku: 'MAGI008324', ilosc: 7680, czas: '2026-11-09 21:10:38', status: 'widoczna' },
      { platforma: 'erli', rynek: 'PL', sku: 'ner0314', ilosc: 32, czas: '2026-11-27 07:02:52', status: 'wyslane' },
    ],
    gt, teraz: TERAZ,
  });
  assert.deepEqual(w.lista.map((x) => [x.sku, x.rodzaj, x.zamrozona]), [['NER0314', 'zero', true], ['MAGI008324', 'zamrozona', true]]);
  assert.deepEqual(w.liczniki.platformy, { erli: { zero: 1, zamrozona: 0 }, kaufland: { zero: 0, zamrozona: 1 } });
});

test('wystawienia: odrzucone się nie liczą, z kilku wygrywa najnowsze', () => {
  const m = mapaWystawien([
    { platforma: 'erli', rynek: 'PL', sku: 'A', ilosc: 5, czas: '2026-11-01 10:00:00', status: 'wyslane' },
    { platforma: 'erli', rynek: 'PL', sku: 'A', ilosc: 9, czas: '2026-11-02 10:00:00', status: 'wyslane' },
    { platforma: 'erli', rynek: 'PL', sku: 'B', ilosc: 9, czas: '2026-11-02 10:00:00', status: 'odrzucone' },
  ]);
  assert.equal(m.get('erli|PL|A').ilosc, 9);
  assert.equal(m.has('erli|PL|B'), false);
});

test('produkt Erli → oferta: aktywny tylko active i nie zarchiwizowany, tw_id po symbolu', () => {
  const sym = new Map([['NER11603', 2]]);
  assert.deepEqual(ofertaErli({ externalId: 17890, sku: 'NER11603', stock: 48, status: 'active' }, sym, 'T'),
    { platforma: 'erli', rynek: 'PL', sku: 'NER11603', tw_id: 2, asin: '17890', dopasowanie: 'wprost', ilosc: 48, aktywna: true, widziana: 'T' });
  assert.equal(ofertaErli({ sku: 'NER11603', stock: 48, status: 'inactive' }, sym).aktywna, false);
  assert.equal(ofertaErli({ sku: 'NER11603', stock: 48, status: 'active', archived: true }, sym).aktywna, false);
  assert.equal(ofertaErli({ sku: 'X', stock: 1, status: 'active' }, sym).tw_id, null);
});

test('oferta Media Expert (OF21) → wiersz kontroli: SKU = symbol GT, numer oferty w asin, lista na żywo', () => {
  const sym = new Map([['XSH36656', 94175]]);
  const w = require('../pricing/kontrola-stanu-model').ofertaMediaExpert(
    { offer_id: 5756147, shop_sku: 'XSH36656 ', active: true, quantity: 1 }, sym, '2026-12-06T12:00:00.000Z');
  assert.deepEqual(w, { platforma: 'mediaexpert', rynek: 'PL', sku: 'XSH36656', tw_id: 94175, asin: '5756147', dopasowanie: 'wprost',
    ilosc: 1, aktywna: true, widziana: '2026-12-06T12:00:00.000Z' });
  const z = require('../pricing/kontrola-stanu-model').sprawdz({ oferty: [w], gt: new Map([[94175, { dostepne: -1 }]]) });
  assert.equal(z.lista[0].rodzaj, 'zero');
  assert.equal(z.liczniki.platformy.mediaexpert.zero, 1);
});

test('oferta Von Halsky → wiersz kontroli: SKU = symbol GT, UUID oferty w asin, aktywna = PUBLISHED', () => {
  const m = require('../pricing/kontrola-stanu-model');
  const o = require('../pricing/vonhalsky-stan').plaska({ id: '08c5e1e3-0bf5-4c14-9c9b-59fbf3aec0bf', status: 'PUBLISHED',
    stock: { quantity: 6, unit: 'UNIT' }, product: { sku: 'FPHNC10', ean: '194735136742' }, updatedAt: '2026-11-16T08:20:43.786Z' });
  const w = m.ofertaVonHalsky(o, new Map([['FPHNC10', 84988]]), '2026-12-10T00:30:00.000Z');
  assert.deepEqual(w, { platforma: 'vonhalsky', rynek: 'PL', sku: 'FPHNC10', tw_id: 84988, asin: '08c5e1e3-0bf5-4c14-9c9b-59fbf3aec0bf',
    dopasowanie: 'wprost', ilosc: 6, aktywna: true, widziana: '2026-12-10T00:30:00.000Z' });
  const z = m.sprawdz({ oferty: [w], gt: new Map([[84988, { dostepne: -3 }]]) });
  assert.equal(z.lista[0].rodzaj, 'zero');
  assert.equal(m.ofertaVonHalsky({ ...o, status: 'SOLDOUT' }, new Map(), 'x').aktywna, false);
});
