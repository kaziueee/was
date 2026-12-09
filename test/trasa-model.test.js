'use strict';

// Trasa po magazynie - czyste funkcje, bez SQLite/GT.

const test = require('node:test');
const assert = require('node:assert');

const { porownajTrase, pierwszyKod } = require('../services/trasa-model');

const posortuj = (kody) => [...kody].sort(porownajTrase);

test('alejka parami: obie strony przy tej samej kolumnie, numery jak w regale', () => {
  assert.deepEqual(
    posortuj(['M2-A16', 'M2-B2-P1', 'M2-A10', 'M2-A2', 'M2-B1', 'M2-A1']),
    ['M2-A1', 'M2-B1', 'M2-A2', 'M2-B2-P1', 'M2-A10', 'M2-A16'],
  );
});

test('podstawa przed poziomami tej samej kolumny', () => {
  assert.deepEqual(posortuj(['M2-A3-P1', 'M2-A3']), ['M2-A3', 'M2-A3-P1']);
});

test('M2 wezykiem: A|B w glab, C|D z powrotem, E|F w glab, … K|L z powrotem', () => {
  assert.deepEqual(
    posortuj(['M2-C1', 'M2-A20', 'M2-D20', 'M2-A1', 'M2-E1', 'M2-C20', 'M2-E20', 'M2-L1', 'M2-K30', 'M2-G5', 'M2-H9', 'M2-I1']),
    ['M2-A1', 'M2-A20', 'M2-C20', 'M2-D20', 'M2-C1', 'M2-E1', 'M2-E20', 'M2-H9', 'M2-G5', 'M2-I1', 'M2-K30', 'M2-L1'],
  );
});

test('najpierw cale M2, potem hala 1 od K|L do A|B, kazda alejka od kolumny 1', () => {
  assert.deepEqual(
    posortuj(['A1', 'M2-L1', 'K2', 'L1', 'K1', 'I5-P3', 'J5-P1', 'E3-P2', 'C1-P1', 'B4', 'A12']),
    ['M2-L1', 'K1', 'L1', 'K2', 'I5-P3', 'J5-P1', 'E3-P2', 'C1-P1', 'A1', 'B4', 'A12'],
  );
});

test('na koncu: kody spoza siatki, RB, BIURO, a za nimi pozycje bez adresu', () => {
  assert.deepEqual(
    posortuj([null, 'BIURO', 'RB', 'A1', 'KARINA', 'M2-BIURKO', '', 'M2-A1']),
    ['M2-A1', 'A1', 'KARINA', 'RB', 'BIURO', 'M2-BIURKO', null, ''],
  );
});

test('pola pisane recznie: bez myslnika, z iloscia, z dopiskiem stref, kilka adresow', () => {
  assert.equal(pierwszyKod('M2-A7/C2P3'), 'M2-A7');
  assert.equal(pierwszyKod('A1 / P5'), 'A1');
  assert.equal(pierwszyKod('M2-B27-P4(132); M2-B28-P4(5)'), 'M2-B27-P4');
  assert.equal(pierwszyKod('M2-J14-P2 +StD20 +StZ3'), 'M2-J14-P2');
  assert.equal(pierwszyKod('K4: E11-P3'), 'E11-P3');
  assert.equal(pierwszyKod('+StZ1'), '');
  assert.deepEqual(posortuj(['D6P2', 'M2C6P2(3)', 'RB/A18 /']), ['M2C6P2(3)', 'D6P2', 'RB/A18 /']);
});
