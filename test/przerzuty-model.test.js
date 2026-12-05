'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../services/przerzuty-model');

const DZIS = '2026-12-03';
const towar = (o) => ({ tw_id: 1, symbol: 'A1', nazwa: 'Auto', grupa: 'Auta', k4: 5, k4g: 0, mag: 0,
  sklep30: 0, sklep90: 0, net30: 0, dost_data: null, pierwsze: null, ...o });

test('zakładki: nowości po dacie dostawy w oknie', () => {
  assert.equal(M.wWidoku(towar({ dost_data: '2026-11-20' }), 'nowosci', { dzis: DZIS, dni: 30 }), true);
  assert.equal(M.wWidoku(towar({ dost_data: '2026-10-01' }), 'nowosci', { dzis: DZIS, dni: 30 }), false);
  assert.equal(M.wWidoku(towar({ dost_data: null }), 'nowosci', { dzis: DZIS }), false);
});

test('zakładki: sprzedane u nas = sprzedaż sklepu większa niż stan MAG', () => {
  assert.equal(M.wWidoku(towar({ sklep30: 4, mag: 1 }), 'sklep', {}), true);
  assert.equal(M.wWidoku(towar({ sklep30: 4, mag: 4 }), 'sklep', {}), false);
  assert.equal(M.wWidoku(towar({ sklep30: 0, mag: 0 }), 'sklep', {}), false);
  assert.equal(M.wWidoku(towar({ sklep30: 2, mag: -1 }), 'sklep', {}), true, 'ujemny stan MAG liczy się jak zero');
});

test('zakładki: hity = internet ≥ próg i brak na MAG', () => {
  assert.equal(M.wWidoku(towar({ net30: M.HIT_MIN_SZT, mag: 0 }), 'hity', {}), true);
  assert.equal(M.wWidoku(towar({ net30: 50, mag: 1 }), 'hity', {}), false);
  assert.equal(M.wWidoku(towar({ net30: M.HIT_MIN_SZT - 1, mag: 0 }), 'hity', {}), false);
});

test('propozycja: brakująca część sprzedaży sklepu, w granicach K4+K4G', () => {
  assert.equal(M.propozycja(towar({ sklep30: 6, mag: 2, k4: 10 }), 'sklep'), 4);
  assert.equal(M.propozycja(towar({ sklep30: 6, mag: 2, k4: 1, k4g: 2 }), 'sklep'), 3);
  assert.equal(M.propozycja(towar({ sklep30: 2.5, mag: 0, k4: 10 }), 'sklep'), 3, 'w górę do całej sztuki');
  assert.equal(M.propozycja(towar({ k4: 10 }), 'wszystko'), 1);
});

test('filtrujKatalog: fraza bez polskich znaków, brak na MAG, grupy przed filtrem grupy', () => {
  const kat = [
    towar({ tw_id: 1, nazwa: 'Łódź podwodna', grupa: 'Statki', mag: 0 }),
    towar({ tw_id: 2, nazwa: 'Lodz motorowa', grupa: 'Statki', mag: 3 }),
    towar({ tw_id: 3, nazwa: 'Auto', grupa: 'Auta', mag: 0 }),
  ];
  const w = M.filtrujKatalog(kat, { widok: 'wszystko', q: 'lodz', dzis: DZIS });
  assert.deepEqual(w.pozycje.map((p) => p.tw_id).sort(), [1, 2]);
  const b = M.filtrujKatalog(kat, { widok: 'wszystko', brakMag: true, grupa: 'Statki', dzis: DZIS });
  assert.deepEqual(b.pozycje.map((p) => p.tw_id), [1]);
  assert.deepEqual(b.grupy.map((g) => g.nazwa), ['Auta', 'Statki'], 'lista grup nie zwija się do wybranej');
  assert.equal(b.total, 1);
});

test('filtrujKatalog: znaczek "nowy" z pierwszego przyjęcia', () => {
  const w = M.filtrujKatalog([towar({ pierwsze: '2026-11-01' }), towar({ tw_id: 2, pierwsze: '2025-01-01' })], { dzis: DZIS });
  assert.deepEqual(w.pozycje.map((p) => p.nowy), [true, false]);
});

test('stanPozycji i podsumowanie zbiórki', () => {
  const poz = [{ id: 1, ilosc: 3, brak: 0 }, { id: 2, ilosc: 2, brak: 1 }, { id: 3, ilosc: 1, brak: 0 }];
  const pobr = [{ pozycja_id: 1, ilosc: 3 }, { pozycja_id: 2, ilosc: 1 }];
  assert.equal(M.stanPozycji(poz[0], pobr).status, 'zebrane');
  assert.equal(M.stanPozycji(poz[1], pobr).status, 'czesciowo');
  assert.equal(M.stanPozycji(poz[2], pobr).status, 'do_zebrania');
  const s = M.podsumujZbiorke(poz, pobr);
  assert.equal(s.gotowe, false);
  assert.equal(s.otwarte, 1);
  assert.equal(s.szt_zebrane, 4);
  assert.equal(M.podsumujZbiorke(poz.slice(0, 2), pobr).gotowe, true);
});

test('sprawdzPobrania: limit źródła i stan GT − rezerwacja magazynu', () => {
  const zrodla = [{ klucz: 'lok:1', ilosc: 5, etykieta: 'K4 A1' }, { klucz: 'pula:K4G', ilosc: 10 }];
  assert.deepEqual(M.sprawdzPobrania([{ klucz: 'lok:1', magazyn: 'K4', ilosc: 5 }], zrodla, { K4: 5 }), []);
  assert.match(M.sprawdzPobrania([{ klucz: 'lok:1', magazyn: 'K4', ilosc: 3 }, { klucz: 'lok:1', magazyn: 'K4', ilosc: 3 }], zrodla, { K4: 9 })[0], /K4 A1: jest 5/);
  assert.match(M.sprawdzPobrania([{ klucz: 'lok:1', magazyn: 'K4', ilosc: 4 }], zrodla, { K4: 2 })[0], /najwyżej 2/);
  assert.match(M.sprawdzPobrania([{ klucz: 'lok:9', magazyn: 'K4', ilosc: 1 }], zrodla, { K4: 9 })[0], /już nie ma/);
  assert.match(M.sprawdzPobrania([{ klucz: 'lok:1', magazyn: 'K4', ilosc: 1.5 }], zrodla, { K4: 9 })[0], /całkowitą/);
});

test('kolejność zbiórki: K4 po kodzie z numerami, potem K4G, na końcu bez miejsca', () => {
  const p = (kod, magazyn, nazwa = 'x') => ({ nazwa, symbol: nazwa, miejsce: kod ? { kod, magazyn } : null });
  const lista = [p(null, null, 'bez'), p('A10-P1', 'K4'), p('M2-C6-P2', 'K4G'), p('A2-P1', 'K4')];
  lista.sort(M.porownajZbiorke);
  assert.deepEqual(lista.map((x) => x.miejsce?.kod ?? '—'), ['A2-P1', 'A10-P1', 'M2-C6-P2', '—']);
});

test('grupaMM: jeden dokument na zamówienie i magazyn źródłowy, klucz bez znaków LIKE', () => {
  assert.equal(M.grupaMM(12, 'K4'), 'PRZ12-K4');
  assert.equal(M.grupaMM('7', 'k4g'), 'PRZ7-K4G');
  assert.equal(M.grupaMM(3, 'K4%_'), 'PRZ3-K4');
  assert.notEqual(M.grupaMM(1, 'K4'), M.grupaMM(1, 'K4G'));
});

test('przywózka: brak na K4 ponad K4+K4G plus zestawy, nie więcej niż dostępne na MAG', () => {
  const st = (k4, rez, k4g, mag, magRez = 0) => ({ K4: { ilosc: k4, rezerwacja: rez }, K4G: { ilosc: k4g }, MAG: { ilosc: mag, rezerwacja: magRez } });
  assert.equal(M.potrzebaPrzywozki(st(0, 3, 0, 10)).potrzeba, 3);
  assert.equal(M.potrzebaPrzywozki(st(1, 3, 1, 10)).potrzeba, 1, 'K4G pokrywa część — zjedzie z palet');
  assert.equal(M.potrzebaPrzywozki(st(0, 3, 0, 2)).potrzeba, 2, 'najwyżej tyle, ile jest na MAG');
  assert.equal(M.potrzebaPrzywozki(st(0, 3, 0, 5, 4)).potrzeba, 1, 'rezerwacje MAG blokują (zasada 6)');
  assert.equal(M.potrzebaPrzywozki(st(5, 2, 0, 10), 4).potrzeba, 4, 'składnik zestawu bez braku na K4');
  assert.equal(M.potrzebaPrzywozki(st(0, 0, 0, 0)).potrzeba, 0);
  assert.equal(M.grupaPrzywozki(7), 'PRZYW7-MAG');
  assert.ok(!M.grupaMM(12, 'K4').startsWith(M.PREFIKS_PRZYWOZKI), 'klucz przerzutu do sklepu nie łapie się na filtr przywózek');
});

{
  const z = (id, x = {}) => ({ id, status: 'nowe', zrodlo: 'sklep', mag_cel: 'MAG', zbiera: null, ...x });

  test('łączenie: dwa nowe zamówienia sklepu — można', () => {
    assert.equal(M.sprawdzPolaczenie([z(1), z(2)], 'Tomek'), null);
  });
  test('łączenie: własna zbiórka wolno, cudza nie', () => {
    assert.equal(M.sprawdzPolaczenie([z(1, { status: 'w_zbiorce', zbiera: 'Tomek' }), z(2)], 'Tomek'), null);
    assert.match(M.sprawdzPolaczenie([z(1, { status: 'w_zbiorce', zbiera: 'Ania' }), z(2)], 'Tomek'), /zbiera Ania/);
  });
  test('łączenie: odmowy: jedno, wysłane, z hali, różne magazyny', () => {
    assert.match(M.sprawdzPolaczenie([z(1)], 'T'), /co najmniej dwa/);
    assert.match(M.sprawdzPolaczenie([z(1), z(2, { status: 'wyslane' })], 'T'), /wysłane/);
    assert.match(M.sprawdzPolaczenie([z(1), z(2, { zrodlo: 'hala' })], 'T'), /z hali/);
    assert.match(M.sprawdzPolaczenie([z(1), z(2, { mag_cel: 'LS' })], 'T'), /różnych magazynów/);
  });
  test('łączenie: scalPozycje: suma ilości, brak tylko gdy wszędzie brak, kolejność pierwszego wystąpienia', () => {
    const w = M.scalPozycje([
      { id: 10, artykul_gt_id: '5', ilosc: 2, brak: 1 },
      { id: 11, artykul_gt_id: '7', ilosc: 1, brak: 0 },
      { id: 20, artykul_gt_id: '5', ilosc: 3, brak: 0 },
      { id: 21, artykul_gt_id: '7', ilosc: 1, brak: 0 },
      { id: 30, artykul_gt_id: '9', ilosc: 4, brak: 1 },
    ]);
    assert.deepEqual(w, [
      { artykul_gt_id: '5', ilosc: 5, brak: false, ids: [10, 20] },
      { artykul_gt_id: '7', ilosc: 2, brak: false, ids: [11, 21] },
      { artykul_gt_id: '9', ilosc: 4, brak: true, ids: [30] },
    ]);
  });
}
