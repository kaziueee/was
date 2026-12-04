'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { planMontazu } = require('../services/zestawy-model');

const T = (wpisy) => new Map(wpisy);

test('wszystko na K4: status K4, brak listy brakujących', () => {
  const towary = T([
    [100, { symbol: 'ZEST', rodzaj: 8, stan_k4: 2 }],
    [1, { symbol: 'A', rodzaj: 1, K4: 10 }],
    [2, { symbol: 'B', rodzaj: 1, K4: 9 }],
  ]);
  const sklady = new Map([[100, [{ skladnik: 1, liczba: 1 }, { skladnik: 2, liczba: 3 }]]]);
  const [p] = planMontazu({ zestawy: [{ id: 100, zamowione: 5, zk: [] }], towary, sklady });
  assert.strictEqual(p.do_zmontowania, 3);
  assert.strictEqual(p.status, 'K4');
  assert.deepStrictEqual(p.brakujace, []);
});

test('zestaw w pełni zmontowany nie trafia na listę', () => {
  const towary = T([[100, { rodzaj: 8, stan_k4: 4 }]]);
  assert.deepStrictEqual(planMontazu({ zestawy: [{ id: 100, zamowione: 4, zk: [] }], towary, sklady: new Map() }), []);
});

test('kolejność dowozu: K4G pierwsze, MAG dopiero gdy K4G nie starcza, potem LS', () => {
  const towary = T([[100, { rodzaj: 8, stan_k4: 0 }], [1, { symbol: 'A', rodzaj: 1, K4: 1, K4G: 2, MAG: 5, LS: 5 }], [2, { symbol: 'B', rodzaj: 1, K4: 50 }]]);
  const sklady = new Map([[100, [{ skladnik: 1, liczba: 1 }, { skladnik: 2, liczba: 1 }]]]);
  const [p] = planMontazu({ zestawy: [{ id: 100, zamowione: 5, zk: [] }], towary, sklady });
  assert.deepStrictEqual(p.z, { K4: 1, K4G: 2, MAG: 2, LS: 0 });
  assert.strictEqual(p.status, 'MAG');
  // tylko brakujący składnik, B ma komplet na K4
  assert.deepStrictEqual(p.brakujace.map((s) => [s.symbol, s.brakuje, s.skad, s.nigdzie]),
    [['A', 4, [{ mag: 'K4G', szt: 2 }, { mag: 'MAG', szt: 2 }], 0]]);
});

test('brak składników gdziekolwiek = status brak, z liczbą „nigdzie”', () => {
  const towary = T([[100, { rodzaj: 8, stan_k4: 0 }], [1, { symbol: 'A', rodzaj: 1, K4: 1, K4G: 1 }]]);
  const sklady = new Map([[100, [{ skladnik: 1, liczba: 1 }]]]);
  const [p] = planMontazu({ zestawy: [{ id: 100, zamowione: 4, zk: [] }], towary, sklady });
  assert.deepStrictEqual([p.z.K4, p.z.K4G, p.brak, p.status], [1, 1, 2, 'brak']);
  assert.strictEqual(p.brakujace[0].nigdzie, 2);
});

test('wspólny składnik: najstarsze ZK bierze pierwsze, młodsze widzi brak', () => {
  const towary = T([
    [100, { symbol: 'NOWY', rodzaj: 8, stan_k4: 0 }], [200, { symbol: 'STARY', rodzaj: 8, stan_k4: 0 }],
    [1, { symbol: 'A', rodzaj: 1, K4: 1, K4G: 1 }],
  ]);
  const sklady = new Map([[100, [{ skladnik: 1, liczba: 1 }]], [200, [{ skladnik: 1, liczba: 1 }]]]);
  const w = planMontazu({
    zestawy: [{ id: 100, zamowione: 1, zk: [{ data: '2026-12-01' }] }, { id: 200, zamowione: 1, zk: [{ data: '2026-11-30' }] }],
    towary, sklady,
  });
  assert.deepStrictEqual(w.map((p) => [p.symbol, p.status, p.brakujace.length]), [['STARY', 'K4', 0], ['NOWY', 'K4G', 1]]);
});

test('sztuka nieudana nie zjada składników (montaż po sztuce, transakcyjnie)', () => {
  const towary = T([
    [100, { rodzaj: 8, stan_k4: 0 }], [200, { rodzaj: 8, stan_k4: 0 }],
    [1, { rodzaj: 1, K4: 2 }], [2, { rodzaj: 1, K4: 1 }],
  ]);
  const sklady = new Map([[100, [{ skladnik: 1, liczba: 1 }, { skladnik: 2, liczba: 1 }]], [200, [{ skladnik: 1, liczba: 1 }]]]);
  const w = planMontazu({
    zestawy: [{ id: 100, zamowione: 2, zk: [{ data: '2026-11-01' }] }, { id: 200, zamowione: 1, zk: [{ data: '2026-11-02' }] }],
    towary, sklady,
  });
  assert.deepStrictEqual(w.map((p) => p.z.K4), [1, 1]);
});

test('2 poziomy: podzestaw najpierw ze zmontowanych sztuk, brakujące montujemy z jego składników', () => {
  const towary = T([
    [100, { rodzaj: 8, stan_k4: 0 }],
    [50, { symbol: 'POD', rodzaj: 8, K4: 1 }],      // 1 zmontowany podzestaw na K4
    [1, { symbol: 'X', rodzaj: 1, K4: 3, K4G: 10 }],
    [2, { symbol: 'Y', rodzaj: 1, K4: 3 }],
  ]);
  const sklady = new Map([
    [100, [{ skladnik: 50, liczba: 1 }, { skladnik: 2, liczba: 1 }]],
    [50, [{ skladnik: 1, liczba: 2 }]],
  ]);
  const [p] = planMontazu({ zestawy: [{ id: 100, zamowione: 3, zk: [] }], towary, sklady });
  // sztuka 1: POD z półki; sztuka 2: POD z 2×X (K4); sztuka 3: X z K4G
  assert.deepStrictEqual(p.z, { K4: 2, K4G: 1, MAG: 0, LS: 0 });
  assert.deepStrictEqual(p.brakujace.map((s) => [s.symbol, s.zestaw, s.do_zmontowania]), [['POD', true, 2]]);
  assert.deepStrictEqual(p.brakujace[0].skladniki.map((s) => [s.symbol, s.potrzeba, s.brakuje, s.poziom]), [['X', 4, 1, 2]]);
});

test('3. poziom nie jest rozwijany (pętla w składzie nie zawiesza)', () => {
  const towary = T([[100, { rodzaj: 8, stan_k4: 0 }], [50, { rodzaj: 8 }], [60, { rodzaj: 8 }]]);
  const sklady = new Map([[100, [{ skladnik: 50, liczba: 1 }]], [50, [{ skladnik: 60, liczba: 1 }]], [60, [{ skladnik: 50, liczba: 1 }]]]);
  const [p] = planMontazu({ zestawy: [{ id: 100, zamowione: 1, zk: [] }], towary, sklady });
  assert.strictEqual(p.status, 'brak');
  assert.strictEqual(p.brakujace[0].skladniki[0].za_gleboko, true);
});

test('zestaw bez składu w GT i ZK młodsze niż automat', () => {
  const towary = T([[100, { rodzaj: 8, stan_k4: 0 }]]);
  const [p] = planMontazu({
    zestawy: [{ id: 100, zamowione: 3, zk: [{ ilosc: 1, po_automacie: false }, { ilosc: 2, po_automacie: true }] }],
    towary, sklady: new Map(),
  });
  assert.strictEqual(p.status, 'bez_skladu');
  assert.strictEqual(p.czeka_na_automat, 2);
});

const { rozpiszMontaz } = require('../services/zestawy-model');

test('rozpisanie: jedna para RW składników + PW zestawu, ilości razy liczba kompletów', () => {
  const towary = T([[100, { rodzaj: 8 }], [1, { rodzaj: 1, K4: 9 }], [2, { rodzaj: 1, K4: 9 }]]);
  const sklady = new Map([[100, [{ skladnik: 1, liczba: 1 }, { skladnik: 2, liczba: 3 }]]]);
  assert.deepStrictEqual(rozpiszMontaz(100, 2, { towary, sklady }),
    [{ zestaw: 100, ilosc: 2, skladniki: [{ tw_id: 1, ilosc: 2 }, { tw_id: 2, ilosc: 6 }] }]);
});

test('rozpisanie: podzestaw z półki, brakujące sztuki osobną parą PRZED zestawem głównym', () => {
  const towary = T([[100, { rodzaj: 8 }], [50, { rodzaj: 8, K4: 1 }], [1, { rodzaj: 1, K4: 10 }], [2, { rodzaj: 1, K4: 10 }]]);
  const sklady = new Map([[100, [{ skladnik: 50, liczba: 1 }, { skladnik: 2, liczba: 1 }]], [50, [{ skladnik: 1, liczba: 2 }]]]);
  assert.deepStrictEqual(rozpiszMontaz(100, 3, { towary, sklady }), [
    { zestaw: 50, ilosc: 2, skladniki: [{ tw_id: 1, ilosc: 4 }] },
    { zestaw: 100, ilosc: 3, skladniki: [{ tw_id: 50, ilosc: 3 }, { tw_id: 2, ilosc: 3 }] },
  ]);
});

test('rozpisanie: brak składu = null (nie zgadujemy)', () => {
  assert.strictEqual(rozpiszMontaz(100, 1, { towary: T([[100, { rodzaj: 8 }]]), sklady: new Map() }), null);
});

const { skladnikiZMagazynu } = require('../services/zestawy-model');

test('do przywiezienia z MAG: tylko sztuki, które plan bierze z MAG, sumowane po zestawach', () => {
  const towary = T([
    [100, { symbol: 'Z1', rodzaj: 8, stan_k4: 0 }],
    [200, { symbol: 'Z2', rodzaj: 8, stan_k4: 0 }],
    [1, { symbol: 'A', rodzaj: 1, K4: 1, K4G: 1, MAG: 10 }],   // 1 z K4, 1 z K4G, reszta z MAG
    [2, { symbol: 'B', rodzaj: 1, K4: 0, K4G: 5 }],            // K4G starcza — MAG nie
    [3, { symbol: 'C', rodzaj: 1, K4: 0, LS: 5 }],             // tylko LS — nie do MAG
  ]);
  const sklady = new Map([
    [100, [{ skladnik: 1, liczba: 1 }, { skladnik: 2, liczba: 1 }]],
    [200, [{ skladnik: 1, liczba: 2 }, { skladnik: 3, liczba: 1 }]],
  ]);
  const plan = planMontazu({ zestawy: [{ id: 100, zamowione: 3, zk: [] }, { id: 200, zamowione: 1, zk: [] }], towary, sklady });
  // Z1: A potrzeba 3 → K4 1, K4G 1, MAG 1. Z2 widzi już pule po Z1: A potrzeba 2 → MAG 2. B z K4G, C z LS.
  assert.deepStrictEqual(skladnikiZMagazynu(plan, towary, 'MAG'), [{ id: 1, symbol: 'A', szt: 3, zestawy: ['Z1', 'Z2'], wg_zestawu: [[100, 1], [200, 2]] }]);
});

test('do przywiezienia z MAG: suma ścięta do dostępnych na MAG, podzestaw rozwijany do składników', () => {
  const towary = T([
    [100, { symbol: 'Z1', rodzaj: 8, stan_k4: 0 }],
    [200, { symbol: 'Z2', rodzaj: 8, stan_k4: 0 }],
    [50, { symbol: 'POD', rodzaj: 8, K4: 0 }],
    [1, { symbol: 'A', rodzaj: 1, MAG: 3 }],
  ]);
  const sklady = new Map([
    [100, [{ skladnik: 1, liczba: 2 }]],
    [200, [{ skladnik: 50, liczba: 1 }]],
    [50, [{ skladnik: 1, liczba: 2 }]],
  ]);
  const plan = planMontazu({ zestawy: [{ id: 100, zamowione: 1, zk: [] }, { id: 200, zamowione: 1, zk: [] }], towary, sklady });
  // każdy zestaw osobno chce 2 szt. A z MAG (razem 4), na MAG są 3
  assert.deepStrictEqual(skladnikiZMagazynu(plan, towary, 'MAG'), [{ id: 1, symbol: 'A', szt: 3, zestawy: ['Z1', 'Z2'], wg_zestawu: [[100, 2], [200, 1]] }]);
});

test('zawieraSkladnik: wprost, w podzestawie, nie głębiej niż MAX_POZIOM_MONTAZU', () => {
  const { zawieraSkladnik } = require('../services/zestawy-model');
  const sklady = new Map([
    [1, [{ skladnik: 10, liczba: 1 }, { skladnik: 2, liczba: 1 }]],   // zestaw 1 = towar 10 + podzestaw 2
    [2, [{ skladnik: 20, liczba: 2 }, { skladnik: 3, liczba: 1 }]],   // podzestaw 2 = towar 20 + podzestaw 3
    [3, [{ skladnik: 30, liczba: 1 }]],
  ]);
  assert.equal(zawieraSkladnik(1, 10, sklady), true);
  assert.equal(zawieraSkladnik(1, '20', sklady), true, 'w podzestawie, id jako tekst');
  assert.equal(zawieraSkladnik(1, 30, sklady), false, 'trzeci poziom plan montażu liczy jak towar');
  assert.equal(zawieraSkladnik(1, 99, sklady), false);
  assert.equal(zawieraSkladnik(7, 10, sklady), false, 'zestaw bez składu');
});

test('rozdzielNaKanaly: proporcjonalnie do kurierów ZK, suma zawsze równa, bez kanałów = nieklasyfikowane', () => {
  const { rozdzielNaKanaly } = require('../services/zestawy-model');
  assert.deepStrictEqual(rozdzielNaKanaly(16, { InPost: 2 }), { InPost: 16 });
  const r = rozdzielNaKanaly(10, { InPost: 2, DPD: 1 });
  assert.strictEqual(r.InPost + r.DPD, 10);
  assert.deepStrictEqual(r, { InPost: 7, DPD: 3 });
  assert.deepStrictEqual(rozdzielNaKanaly(5, {}), { nieklasyfikowane: 5 });
  assert.deepStrictEqual(rozdzielNaKanaly(0, { InPost: 1 }), {});
});
