'use strict';

// Dobor kartonu i waga gabarytowa "z kartonu". Czyste funkcje - test nie dotyka SQLite ani GT
// (importuje config/kartony, ktore nie ma zaleznosci; services/kartony dodaje tylko zrodlo DB).

const test = require('node:test');
const assert = require('node:assert');

const {
  KARTONY, dobierzKartonZListy, dobierzKarton, liczWageKartonZListy, sprawdzKarton,
} = require('../config/kartony');

// Lista kontrolna (wys/szer/dl, cm). Objetosci: MINI=8, MALY=500, SREDNI=4000, DUZY=24000.
const LISTA = [
  { kod: 'MINI',   wysokosc: 2,  szerokosc: 2,  dlugosc: 2 },
  { kod: 'MALY',   wysokosc: 5,  szerokosc: 10, dlugosc: 10 },
  { kod: 'SREDNI', wysokosc: 10, szerokosc: 20, dlugosc: 20 },
  { kod: 'DUZY',   wysokosc: 20, szerokosc: 30, dlugosc: 40 },
];

// --- dobierzKartonZListy: dopasowanie ---

test('wybiera najmniejszy objetosciowo karton, ktory pomiesci produkt', () => {
  // 12x12x3 nie wchodzi w MALY [10,10,5], wchodzi w SREDNI [20,20,10]
  assert.equal(dobierzKartonZListy(LISTA, { dlugosc: 12, szerokosc: 12, wysokosc: 3 }).kod, 'SREDNI');
  // 3x3x3 wchodzi juz w MALY (MINI [2,2,2] za male)
  assert.equal(dobierzKartonZListy(LISTA, { dlugosc: 3, szerokosc: 3, wysokosc: 3 }).kod, 'MALY');
});

test('rotacja dozwolona - kolejnosc bokow produktu nieistotna', () => {
  const a = dobierzKartonZListy(LISTA, { dlugosc: 20, szerokosc: 3, wysokosc: 12 });
  const b = dobierzKartonZListy(LISTA, { dlugosc: 3, szerokosc: 12, wysokosc: 20 });
  assert.equal(a.kod, 'SREDNI');
  assert.equal(b.kod, 'SREDNI');
});

test('przy rownej objetosci wygrywa wczesniejszy na liscie (stabilny sort)', () => {
  const A = { kod: 'A', wysokosc: 10, szerokosc: 10, dlugosc: 10 }; // vol 1000
  const B = { kod: 'B', wysokosc: 5, szerokosc: 10, dlugosc: 20 };  // vol 1000, inny ksztalt
  const prod = { dlugosc: 4, szerokosc: 4, wysokosc: 4 };           // miesci sie w obu
  assert.equal(dobierzKartonZListy([A, B], prod).kod, 'A');
  assert.equal(dobierzKartonZListy([B, A], prod).kod, 'B');
});

test('produkt wiekszy od kazdego kartonu -> null', () => {
  assert.equal(dobierzKartonZListy(LISTA, { dlugosc: 50, szerokosc: 50, wysokosc: 50 }), null);
});

test('brak/zero/niepoprawne wymiary -> null (bez rzucania na null)', () => {
  assert.equal(dobierzKartonZListy(LISTA, { dlugosc: 0, szerokosc: 20, wysokosc: 5 }), null);
  assert.equal(dobierzKartonZListy(LISTA, {}), null);
  assert.equal(dobierzKartonZListy(LISTA, null), null);
  assert.equal(dobierzKartonZListy(LISTA, { dlugosc: 'abc', szerokosc: 10, wysokosc: 10 }), null);
});

// --- liczWageKartonZListy: waga + zrodlo ---

test('karton pasuje -> waga z kartonu (obj/4000), zrodlo karton', () => {
  // 12x12x3 -> SREDNI (obj 4000) -> 1,00 kg
  assert.deepEqual(
    liczWageKartonZListy(LISTA, { dlugosc: 12, szerokosc: 12, wysokosc: 3 }),
    { waga: '1,00', wagaGt: '1.00', karton_kod: 'SREDNI', zrodlo: 'karton' }
  );
});

test('brak kartonu, ale sa wymiary -> FALLBACK gola waga, zrodlo wymiar', () => {
  // 50x50x50 -> nic nie pasuje -> 125000/4000 = 31,25
  assert.deepEqual(
    liczWageKartonZListy(LISTA, { dlugosc: 50, szerokosc: 50, wysokosc: 50 }),
    { waga: '31,25', wagaGt: '31.25', karton_kod: null, zrodlo: 'wymiar' }
  );
});

test('drobiazg dostaje minimum 0,01 (nie "0,00" = brak danych)', () => {
  // 1x1x1 -> MINI (obj 8) -> 0,002 -> podniesione do 0,01
  assert.equal(liczWageKartonZListy(LISTA, { dlugosc: 1, szerokosc: 1, wysokosc: 1 }).waga, '0,01');
});

test('brak wymiarow -> null', () => {
  assert.equal(liczWageKartonZListy(LISTA, {}), null);
  assert.equal(liczWageKartonZListy(LISTA, null), null);
  assert.equal(liczWageKartonZListy(LISTA, { dlugosc: 0, szerokosc: 5, wysokosc: 5 }), null);
});

test('waga zawsze 2 miejsca po przecinku (przecinek, nie kropka)', () => {
  const r = liczWageKartonZListy(LISTA, { dlugosc: 12, szerokosc: 12, wysokosc: 3 });
  assert.match(r.waga, /^\d+,\d{2}$/);
});

test('wagaGt = KROPKA (do GT/BaseLinkera), waga = PRZECINEK (do wyswietlenia PL)', () => {
  const r = liczWageKartonZListy(LISTA, { dlugosc: 12, szerokosc: 12, wysokosc: 3 });
  assert.equal(r.waga, '1,00');       // ekran Parametry (locale PL)
  assert.equal(r.wagaGt, '1.00');     // pole GT czytane przez BaseLinker
  assert.match(r.wagaGt, /^\d+\.\d{2}$/);
});

// --- sprawdzKarton: walidacja ---

test('poprawny karton przechodzi walidacje', () => {
  const r = sprawdzKarton({ kod: 'B7', wysokosc: 10, szerokosc: 20, dlugosc: 30 });
  assert.deepEqual(r.karton, { kod: 'B7', wysokosc: 10, szerokosc: 20, dlugosc: 30 });
});

test('akceptuje wymiary jako tekst z przecinkiem', () => {
  const r = sprawdzKarton({ kod: 'X', wysokosc: '7,5', szerokosc: '25', dlugosc: '35' });
  assert.equal(r.karton.wysokosc, 7.5);
});

test('pusty kod, zero i wartosc nierealna -> blad', () => {
  assert.ok(sprawdzKarton({ kod: '  ', wysokosc: 10, szerokosc: 10, dlugosc: 10 }).blad);
  assert.ok(sprawdzKarton({ kod: 'X', wysokosc: 0, szerokosc: 10, dlugosc: 10 }).blad);
  assert.ok(sprawdzKarton({ kod: 'X', wysokosc: 10, szerokosc: 10, dlugosc: 1001 }).blad);
});

// --- sanity na realnej liscie seed (config KARTONY) ---

test('realny seed: plaski 30x20x2 -> Foliopak 1,12 kg (goly wymiar dalby 0,30)', () => {
  assert.equal(dobierzKarton({ dlugosc: 30, szerokosc: 20, wysokosc: 2 }).kod, 'Foliopak');
  assert.deepEqual(
    liczWageKartonZListy(KARTONY, { dlugosc: 30, szerokosc: 20, wysokosc: 2 }),
    { waga: '1,12', wagaGt: '1.12', karton_kod: 'Foliopak', zrodlo: 'karton' }
  );
});

// --- ocenDocinkeZListy: docinka do wymiaru produktu + 0,5 cm, tylko od progu 5 kg w gore ---

const { ocenDocinkeZListy, maWlasnyKarton, PROGI_DHL, DOCINKA_TAK } = require('../config/kartony');

test('progi DHL wyprowadzone z umowy, rosnaco', () => {
  assert.deepEqual(PROGI_DHL, [1, 3, 5, 10, 20, 31.5]);
});

test('P0 69,5x35,5x8 (2026-12) trzyma NERF7376 61x29x7 pod 5 kg - bez docinki', () => {
  // Stary P0 70x38x8 = 5,32 kg wymagal docinki; nowy waży 4,93 kg i miesci sie w progu 5.
  const r = ocenDocinkeZListy(KARTONY, { dlugosc: 61, szerokosc: 29, wysokosc: 7 });
  assert.equal(r.karton_kod, 'P0');
  assert.equal(r.kg_przed, 4.93);
  assert.equal(r.potrzebna, false);
});

test('karton podnosi prog: dotnij do wymiaru produktu + zapas (55x30x9 w B5)', () => {
  // B5 57x38x10 = 5,42 kg (prog 10); docięty 56x31x10 = 4,34 kg (prog 5) -> FR -24,13 zl.
  const r = ocenDocinkeZListy(KARTONY, { dlugosc: 55, szerokosc: 30, wysokosc: 9 });
  assert.equal(r.potrzebna, true);
  assert.equal(r.karton_kod, 'B5');
  assert.equal(r.kg_przed, 5.42);
  assert.equal(r.kg_po, 4.34);
  assert.equal(r.rynek, 'FR');
  assert.equal(r.oszczednosc_zl, 24.13);
  assert.equal(r.wymiary, '56x31x10');
  assert.equal(r.polecenie, 'DOTNIJ B5 do 56x31x10');
  assert.equal(r.tekst, 'tak'); // wartosc pola GT "Docinanie kartonu"
});

test('zapas z kazdej strony wycina towar tuz pod progiem (SIM75818 50x26x15)', () => {
  // Na styk 4,88 kg (prog 5), z zapasem 51x27x16 = 5,51 kg -> ten sam prog co karton B4W (10).
  const prod = { dlugosc: 50, szerokosc: 26, wysokosc: 15 };
  assert.equal(ocenDocinkeZListy(KARTONY, prod).potrzebna, false);
  assert.equal(ocenDocinkeZListy(KARTONY, prod, 0, { zapasCm: 0 }).potrzebna, true);
});

test('wymiary z przecinkiem w tekscie polecenia', () => {
  const r = ocenDocinkeZListy(KARTONY, { dlugosc: 35, szerokosc: 25, wysokosc: 20.5 }); // P2 23,33 -> 36x26x21,5
  assert.equal(r.polecenie, 'DOTNIJ P2 do 36x26x21,5');
});

test('ciezki towar: waga rzeczywista trzyma prog, docinka nic nie da', () => {
  const r = ocenDocinkeZListy(KARTONY, { dlugosc: 61, szerokosc: 29, wysokosc: 7 }, '6,2');
  assert.equal(r.potrzebna, false);
  assert.equal(r.tekst, '');
});

test('wlasny karton (op. zbiorcze = 1): bez docinki, nawet gdy karton podnosi prog', () => {
  const prod = { dlugosc: 55, szerokosc: 30, wysokosc: 9 };
  const r = ocenDocinkeZListy(KARTONY, prod, 0, { iloscZbiorcze: '1' });
  assert.equal(r.potrzebna, false);
  assert.equal(r.wlasny_karton, true);
  assert.equal(r.tekst, '');
  assert.equal(ocenDocinkeZListy(KARTONY, prod, 0, { iloscZbiorcze: '2' }).potrzebna, true);
});

test('maWlasnyKarton: tylko jednoznaczne 1 (pole reczne)', () => {
  for (const v of ['1', ' 1 ', '1,0', 1]) assert.equal(maWlasnyKarton(v), true, String(v));
  for (const v of [null, '', '0', '2', '12', 'tak']) assert.equal(maWlasnyKarton(v), false, String(v));
});

test('granica 5 kg: ponizej nigdy nie docinamy, nawet gdy prog spada (3 -> 1 kg)', () => {
  const LISTA_MALA = [{ kod: 'X', wysokosc: 10, szerokosc: 30, dlugosc: 30 }]; // 2,25 kg (prog 3)
  const prod = { dlugosc: 28, szerokosc: 28, wysokosc: 3 };                     // 29x29x4 = 0,84 kg
  const r = ocenDocinkeZListy(LISTA_MALA, prod);
  assert.equal(r.potrzebna, false);
  assert.equal(r.tekst, '');
});

test('granica 5 kg: karton dokladnie 5 kg to jeszcze prog 5 - nie docinamy', () => {
  const L = [{ kod: 'Y', wysokosc: 10, szerokosc: 40, dlugosc: 50 }];          // 5,00 kg
  assert.equal(ocenDocinkeZListy(L, { dlugosc: 20, szerokosc: 20, wysokosc: 5 }).potrzebna, false);
});

test('od 5 kg w gore: docinamy tylko, gdy docięty spada do nizszego progu', () => {
  const L = [{ kod: 'Z', wysokosc: 10, szerokosc: 40, dlugosc: 60 }];          // 6,00 kg (prog 10)
  assert.equal(ocenDocinkeZListy(L, { dlugosc: 50, szerokosc: 35, wysokosc: 9 }).potrzebna, true);  // 51x36x10 = 4,59
  assert.equal(ocenDocinkeZListy(L, { dlugosc: 55, szerokosc: 38, wysokosc: 9 }).potrzebna, false); // 56x39x10 = 5,46
});

test('wyjscie spoza progow (>31,5 kg) zawsze warte docinki', () => {
  const r = ocenDocinkeZListy(KARTONY, { dlugosc: 63, szerokosc: 59, wysokosc: 22 }); // XL 300 kg -> 22,08
  assert.equal(r.potrzebna, true);
  assert.equal(r.karton_kod, 'XL');
  assert.equal(r.oszczednosc_zl, null);
});

test('brak wymiarow albo brak pasujacego kartonu -> null', () => {
  assert.equal(ocenDocinkeZListy(KARTONY, null), null);
  assert.equal(ocenDocinkeZListy(KARTONY, { dlugosc: 500, szerokosc: 500, wysokosc: 500 }), null);
});

test('wartosc pola GT to samo "tak"', () => {
  assert.equal(DOCINKA_TAK, 'tak');
});

test('waga z kartonu dla wlasnego kartonu (op. zbiorcze = 1) = gola waga gabarytowa produktu', () => {
  // HWHJBD90 32x24,5x21: zwykle C2 = 11,70 kg; we wlasnym kartonie 32*24,5*21/4000 = 4,12 kg.
  const prod = { dlugosc: 32, szerokosc: 24.5, wysokosc: 21 };
  const zwykly = liczWageKartonZListy(KARTONY, prod, '2');
  assert.equal(zwykly.zrodlo, 'karton');
  const wlasny = liczWageKartonZListy(KARTONY, prod, '1');
  assert.deepEqual(wlasny, { waga: '4,12', wagaGt: '4.12', karton_kod: null, zrodlo: 'wlasny' });
  assert.equal(liczWageKartonZListy(KARTONY, prod).zrodlo, 'karton'); // brak pola = karton dodatkowy
});
