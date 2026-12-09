'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { DatabaseSync } = require('node:sqlite');
const h = require('../pricing/konkurencja-historia');

const NASZE = new Set(['21818279', 'ekajtek_pl']);
const kon = (login, cena, o = {}) => ({ oferta: `o-${login}`, sprzedawca: `id-${login}`, login, cena, dostawa: 0, stan: 10, popularnosc: 6, firma: true, ...o });
const konk = (lista) => ({ lista: lista.filter((c) => c.stan >= 3).sort((a, b) => a.cena - b.cena) });

test('pierwszy wynik EAN-u = stan wyjściowy, bez naszych ofert', () => {
  const z = h.zmianyOfert(null, [kon('a', 10), kon('ekajtek_pl', 9, { sprzedawca: '21818279' })], NASZE);
  assert.deepStrictEqual(z.map((e) => [e.zdarzenie, e.login]), [['start', 'a']]);
});

test('bez zmian = brak zdarzeń; zmiana ceny / stanu / popularności, nowa i zniknięta oferta', () => {
  const stare = [kon('a', 10), kon('b', 12, { stan: 1 }), kon('c', 15), kon('d', 20)];
  assert.deepStrictEqual(h.zmianyOfert(stare, stare, NASZE), []);
  const nowe = [kon('a', 9.99), kon('c', 15, { popularnosc: 11 }), kon('d', 20, { stan: 7 }), kon('e', 30)];
  const z = h.zmianyOfert(stare, nowe, NASZE, { wszystkich: 4 });
  const po = Object.fromEntries(z.map((e) => [e.login, e]));
  assert.deepStrictEqual(z.map((e) => e.zdarzenie).sort(), ['nowa', 'zmiana', 'zmiana', 'zmiana', 'znikla']);
  assert.strictEqual(po.a.cena_przed, 10); assert.strictEqual(po.a.cena, 9.99);
  assert.strictEqual(po.d.stan_przed, 10); assert.strictEqual(po.d.stan, 7);
  // b (1 szt.) zniknęła — tego szukamy: słaba ręka się wyprzedała
  assert.deepStrictEqual([po.b.zdarzenie, po.b.stan_przed, po.b.cena_przed, po.b.stan], ['znikla', 1, 12, null]);
});

test('lista ucięta: droższa od najdroższej w nowej liście = poza_lista, tańsza = znikla', () => {
  const stare = [kon('a', 10), kon('b', 50), kon('c', 99)];
  const z = h.zmianyOfert(stare, [kon('a', 10), kon('x', 60)], NASZE, { wszystkich: 70 });
  const po = Object.fromEntries(z.map((e) => [e.login, e.zdarzenie]));
  assert.deepStrictEqual(po, { x: 'nowa', b: 'znikla', c: 'poza_lista' });
});

test('przegląd: liczba i stan konkurentów, osobno to, co liczy repricer', () => {
  const oferty = [kon('a', 10, { stan: 1 }), kon('b', 12, { stan: 5 }), kon('ekajtek_pl', 8, { sprzedawca: '21818279' }), kon('c', 14, { stan: null })];
  const p = h.przeglad(oferty, NASZE, konk(oferty.filter((c) => c.login !== 'ekajtek_pl')), 4);
  assert.deepStrictEqual(p, { ofert: 3, ofert_repricer: 1, stan_suma: 6, stan_repricer: 5, min_cena: 10, min_repricer: 12, wszystkich: 4 });
});

test('zapis do bazy: zdarzenia + przegląd; uszkodzony poprzedni wynik = stan wyjściowy', () => {
  const db = new DatabaseSync(':memory:');
  const hist = h.przygotuj(db);
  const n1 = hist.zapisz('5901', '2026-12-09 10:00:00', JSON.stringify([kon('a', 10), kon('b', 11, { stan: 1 })]), [kon('a', 10)], NASZE, konk([kon('a', 10)]), 1);
  assert.strictEqual(n1, 1);
  assert.strictEqual(hist.zapisz('cz:5901', '2026-12-09 10:00:00', '{zepsute', [kon('a', 10)], NASZE, konk([kon('a', 10)]), 1), 1);
  const z = db.prepare('SELECT klucz, zdarzenie, login, stan_przed FROM allegro_konk_hist ORDER BY id').all().map((r) => ({ ...r }));
  assert.deepStrictEqual(z, [{ klucz: '5901', zdarzenie: 'znikla', login: 'b', stan_przed: 1 }, { klucz: 'cz:5901', zdarzenie: 'start', login: 'a', stan_przed: null }]);
  const p = { ...db.prepare("SELECT ofert, stan_suma, zmian FROM allegro_konk_przeglad WHERE klucz = '5901'").get() };
  assert.deepStrictEqual(p, { ofert: 1, stan_suma: 10, zmian: 1 });
  hist.sprzataj(0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM allegro_konk_hist').get().n, 0);
});
