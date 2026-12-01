'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../services/cena-sklepu-model');

test('wycena zgodna z GT (Z_KAJTEK GLH932019ZW: 21,99 brutto, koszt 14,85, VAT 23)', () => {
  const w = m.wycena(21.99, 14.85, 23);
  assert.equal(w.netto, 17.88);
  assert.equal(w.zysk, 3.03);
  assert.equal(w.marza, 16.95);   // tc_Marza3 po zapisie przez Sferę
});

test('koszt nieznany = marża i zysk null, nie 100%', () => {
  assert.deepEqual(m.wycena(20, 0, 23), { brutto: 20, netto: 16.26, zysk: null, marza: null });
  assert.equal(m.wycena(20, null, 23).marza, null);
});

test('końcówki ,99: w górę dla podłogi, w dół dla konkurencji', () => {
  assert.equal(m.wGoreDo99(20), 20.99);
  assert.equal(m.wGoreDo99(20.99), 20.99);
  assert.equal(m.wGoreDo99(21), 21.99);
  assert.equal(m.wGoreDo99(20.991), 21.99);
  assert.equal(m.wDolDo99(45.5), 44.99);
  assert.equal(m.wDolDo99(45.99), 45.99);
  assert.equal(m.wDolDo99(46), 45.99);
  assert.equal(m.wDolDo99(0.5), null);
});

test('cena dla marży 30% daje co najmniej 30%', () => {
  const c = m.cenaDlaMarzy(14.85, 30, 23);
  assert.equal(c, 26.99);                        // 14,85 / 0,7 × 1,23 = 26,09 → 26,99
  assert.ok(m.wycena(c, 14.85, 23).marza >= 30);
  assert.equal(m.cenaDlaMarzy(0, 30, 23), null);
  assert.equal(m.cenaDlaMarzy(10, 100, 23), null);
  for (const k of [0.4, 3.17, 9.99, 57.3, 412.5]) assert.ok(m.wycena(m.cenaDlaMarzy(k, 30, 23), k, 23).marza >= 30, String(k));
});

test('walidacja ceny z ekranu', () => {
  assert.deepEqual(m.walidujCene('49,99'), { cena: 49.99 });
  assert.deepEqual(m.walidujCene(' 1 299.5 '), { cena: 1299.5 });
  assert.ok(m.walidujCene('0').blad);
  assert.ok(m.walidujCene('-5').blad);
  assert.ok(m.walidujCene('12,999').blad);
  assert.ok(m.walidujCene('abc').blad);
  assert.ok(m.walidujCene('100000').blad);
});

test('ocena ręcznej zmiany: strata, pod podłogą, skok, brak kosztu', () => {
  assert.deepEqual(m.ocenReczna({ brutto: 39.99, teraz: 36.99, koszt: 20, vat: 23 }).ostrzezenia, []);
  assert.deepEqual(m.ocenReczna({ brutto: 19.99, teraz: 21.99, koszt: 20, vat: 23 }).ostrzezenia.map((x) => x.kod), ['strata']);
  assert.deepEqual(m.ocenReczna({ brutto: 29.99, teraz: 29.99, koszt: 20, vat: 23 }).ostrzezenia.map((x) => x.kod), ['pod_podloga']);
  assert.deepEqual(m.ocenReczna({ brutto: 99.99, teraz: 39.99, koszt: 20, vat: 23 }).ostrzezenia.map((x) => x.kod), ['skok']);
  assert.deepEqual(m.ocenReczna({ brutto: 39.99, teraz: 0, koszt: null, vat: 23 }).ostrzezenia.map((x) => x.kod), ['brak_kosztu']);
});

test('status: zero → brak kosztu → strata → pod podłogą → ok', () => {
  assert.equal(m.status({ teraz: 0, koszt: 10, vat: 23 }), 'zero');
  assert.equal(m.status({ teraz: 20, koszt: 0, vat: 23 }), 'brak_kosztu');
  assert.equal(m.status({ teraz: 20, koszt: 17, vat: 23 }), 'strata');
  assert.equal(m.status({ teraz: 20, koszt: 14.85, vat: 23 }), 'pod_podloga');
  assert.equal(m.status({ teraz: 26.99, koszt: 14.85, vat: 23 }), 'ok');
});

test('automat: równo z konkurencją, nie drożej', () => {
  const p = m.propozycjaAutomatu({ teraz: 52.99, koszt: 20, vat: 23, konkurencja: 49.5 });
  assert.deepEqual([p.cena, p.kod], [48.99, 'konkurencja']);
});

test('automat: nigdy poniżej podłogi 30%', () => {
  // podłoga dla kosztu 20 = 20 / 0,7 × 1,23 = 35,14 → 35,99; konkurencja 33 → zostaje 35,99
  const p = m.propozycjaAutomatu({ teraz: 36.99, koszt: 20, vat: 23, konkurencja: 33 });
  assert.deepEqual([p.cena, p.kod], [35.99, 'podloga']);
  assert.ok(m.wycena(p.cena, 20, 23).marza >= 30);
});

test('automat: najwyżej −10% na raz, w górę też ±10%', () => {
  const w = m.propozycjaAutomatu({ teraz: 100, koszt: 10, vat: 23, konkurencja: 60 });
  assert.deepEqual([w.cena, w.kod], [90.99, 'limit_w_dol']);
  const g = m.propozycjaAutomatu({ teraz: 40, koszt: 10, vat: 23, konkurencja: 80 });
  assert.deepEqual([g.cena, g.kod], [43.99, 'limit_w_gore']);
});

test('automat: podniesienie do podłogi od razu, ponad limit +10%', () => {
  // koszt 30 → podłoga 52,71 → 52,99; teraz 39,99 (strata), konkurencja 45 → 52,99 mimo limitu
  const p = m.propozycjaAutomatu({ teraz: 39.99, koszt: 30, vat: 23, konkurencja: 45 });
  assert.deepEqual([p.cena, p.kod], [52.99, 'podloga']);
});

test('automat: bez zmian przy różnicy < 1%, nic przy zerze, bez kosztu i bez konkurencji', () => {
  assert.equal(m.propozycjaAutomatu({ teraz: 48.99, koszt: 20, vat: 23, konkurencja: 49.2 }).kod, 'bez_zmian');
  assert.equal(m.propozycjaAutomatu({ teraz: 0, koszt: 20, vat: 23, konkurencja: 49 }).kod, 'zero');
  assert.equal(m.propozycjaAutomatu({ teraz: 40, koszt: 0, vat: 23, konkurencja: 49 }).kod, 'brak_kosztu');
  assert.equal(m.propozycjaAutomatu({ teraz: 40, koszt: 20, vat: 23, konkurencja: null }).kod, 'brak_konkurencji');
});

test('wyrównanie do Allegro: cena Allegro w dół do ,99 (NERE6600 34,99 → 11,99)', () => {
  const p = m.propozycjaAllegro({ teraz: 34.99, allegro: 12.39, koszt: 2.93, vat: 23 });
  assert.deepEqual([p.cena, p.kod], [11.99, 'jak_allegro']);
});

test('wyrównanie do Allegro: nie poniżej podłogi 30% (TEF08228A: Allegro 19,99 przy koszcie 12,88)', () => {
  const p = m.propozycjaAllegro({ teraz: 49.99, allegro: 19.99, koszt: 12.88, vat: 23 });
  assert.deepEqual([p.cena, p.kod], [22.99, 'do_podlogi']);
  assert.ok(m.wycena(p.cena, 12.88, 23).marza >= 30);
});

test('wyrównanie do Allegro: nic, gdy sklep nie jest droższy o ponad 2%, przy podłodze i bez kosztu', () => {
  assert.equal(m.propozycjaAllegro({ teraz: 20.3, allegro: 19.99, koszt: 5, vat: 23 }), null);
  assert.equal(m.propozycjaAllegro({ teraz: 0, allegro: 19.99, koszt: 5, vat: 23 }), null);
  assert.equal(m.propozycjaAllegro({ teraz: 30, allegro: null, koszt: 5, vat: 23 }), null);
  assert.equal(m.propozycjaAllegro({ teraz: 30.99, allegro: 20, koszt: 20, vat: 23 }).kod, 'na_podlodze');
  assert.equal(m.propozycjaAllegro({ teraz: 30.99, allegro: 20, koszt: 0, vat: 23 }).kod, 'brak_kosztu');
});
