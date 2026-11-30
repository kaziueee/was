'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MAGAZYNY_RAZEM, MAGAZYNY_ZK_NADSPRZEDAZ } = require('../config/magazyny');

test('nadsprzedaż: ZK sklepu MAG się nie liczą, reszta Razem tak', () => {
  assert.deepEqual(MAGAZYNY_ZK_NADSPRZEDAZ, MAGAZYNY_RAZEM.filter((k) => k !== 'MAG'));
  assert.ok(MAGAZYNY_RAZEM.includes('MAG'));               // stan MAG dalej w porównaniu
});
