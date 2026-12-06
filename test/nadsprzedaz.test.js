'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { zestawienieNadsprzedazy: N } = require('../services/gt-produkty');

test('nadsprzedaż: sztuka trzymana przez starsze ZK nie pokrywa nowego zamówienia (LEG4070)', () => {
  // K4 0 (nowe ZK 1), MAG 1 zarezerwowana przez ZK sprzed roku -> Razem 1, rezerwacje razem 2
  assert.deepEqual(N(1, 2, 1), { rezerwacja_swieza: 1, rezerwacja_starsza: 1, brakuje: 1 });
});

test('nadsprzedaż: klasyczna — nowe ZK ponad cały stan', () => {
  assert.deepEqual(N(5, 5, 3), { rezerwacja_swieza: 5, rezerwacja_starsza: 0, brakuje: 2 });
});

test('nadsprzedaż: starsze rezerwacje ponad stan — brakuje najwyżej tyle, ile nowych', () => {
  assert.deepEqual(N(2, 12, 4), { rezerwacja_swieza: 2, rezerwacja_starsza: 10, brakuje: 2 });
});

test('nadsprzedaż: wolny stan pokrywa nowe ZK — nic nie brakuje', () => {
  assert.equal(N(2, 3, 5).brakuje, 0);
});
