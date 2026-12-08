'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { pominieteDoMontazu } = require('../services/zestawy-model');
const { wybierzDoMontazu, odlozPoBledzie } = require('../services/montaz-auto-model');
const { parsujKursor, kursorPewny } = require('../services/kompletacja-kursor');

const P = (id, doZm, k4, czeka = 0) => ({ id, symbol: `Z${id}`, do_zmontowania: doZm, czeka_na_automat: czeka, z: { K4: k4 } });

test('pominięte: tylko ZK, które automat ma za sobą, i tylko to, co jest na K4', () => {
  assert.strictEqual(pominieteDoMontazu(P(1, 3, 5)), 3);
  assert.strictEqual(pominieteDoMontazu(P(1, 3, 1)), 1);          // składników na 1 szt.
  assert.strictEqual(pominieteDoMontazu(P(1, 3, 5, 2)), 1);       // 2 szt. z ZK, których automat nie widział
  assert.strictEqual(pominieteDoMontazu(P(1, 3, 5, 3)), 0);       // wszystko jeszcze przed automatem
  assert.strictEqual(pominieteDoMontazu(P(1, 3, 0)), 0);          // nic na K4
  assert.strictEqual(pominieteDoMontazu(null), 0);
});

test('wybór: kolejność planu, limit, pomija zestawy bez pominiętych sztuk', () => {
  const plan = [P(1, 1, 1), P(2, 2, 0), P(3, 1, 1, 1), P(4, 2, 2), P(5, 1, 1)];
  assert.deepStrictEqual(wybierzDoMontazu(plan, { limit: 2 }).map((z) => [z.id, z.ilosc]), [[1, 1], [4, 2]]);
  assert.deepStrictEqual(wybierzDoMontazu(plan).map((z) => z.id), [1, 4, 5]);
});

test('odłożenie po błędzie: 10 min, 60 min, potem koniec', () => {
  const t = 1_000_000;
  const o1 = odlozPoBledzie(undefined, t);
  assert.deepStrictEqual(o1, { proby: 1, do: t + 10 * 60 * 1000 });
  const o2 = odlozPoBledzie(o1, t);
  assert.deepStrictEqual(o2, { proby: 2, do: t + 60 * 60 * 1000 });
  const o3 = odlozPoBledzie(o2, t);
  assert.deepStrictEqual(o3, { proby: 3, do: null });

  const plan = [P(1, 1, 1), P(2, 1, 1), P(3, 1, 1)];
  const odlozone = new Map([[1, o1], [2, { proby: 1, do: t - 1 }], [3, o3]]);
  assert.deepStrictEqual(wybierzDoMontazu(plan, { odlozone, teraz: t }).map((z) => z.id), [2]);
});

test('kursor z zk.cfg: ASCII, UTF-16, śmieci', () => {
  assert.strictEqual(parsujKursor(Buffer.from('ZKId=7163231\r\n')), 7163231);
  assert.strictEqual(parsujKursor(Buffer.from('ZKId=42\r\n', 'utf16le')), 42);
  assert.strictEqual(parsujKursor(Buffer.from('cos innego')), null);
  assert.strictEqual(parsujKursor(Buffer.from('ZKId=0')), null);
  assert.strictEqual(parsujKursor(null), null);
});

test('kursor pewny: tylko z zk.cfg i nie świeższy niż minuta', () => {
  const teraz = Date.parse('2026-12-08T14:30:00Z');
  const ok = { kursor: 7163231, zrodlo: 'zk.cfg', zapisany: new Date(teraz - 5 * 60 * 1000) };
  assert.strictEqual(kursorPewny(ok, teraz), true);
  assert.strictEqual(kursorPewny({ ...ok, zapisany: new Date(teraz - 20 * 1000) }, teraz), false);   // automat może być w trakcie
  assert.strictEqual(kursorPewny({ ...ok, zrodlo: 'dokumenty' }, teraz), false);                  // heurystyka nie wystarcza
  assert.strictEqual(kursorPewny({ ...ok, zapisany: null }, teraz), false);
  assert.strictEqual(kursorPewny(null, teraz), false);
});
