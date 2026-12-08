'use strict';

// Reguła 15 (pricing/model.js): szukanie Buy Boxa, którego Amazon nie daje nikomu. Liczby z testu XSH36875-1 DE
// 07.12.2026: True Toys 28,99 € z darmową wysyłką, my 23,99 + 4,99 wysyłki, BB nikt; BB przyszedł przy 18,49.

const test = require('node:test');
const assert = require('node:assert');

const { decyzja } = require('../pricing/model');

const R = { krok: 0.1, polowaPoPorazce: true, remisRotacjaH: 24, szukajBbPct: 2 };
const pas = { min: 15, max: 35 };
const obs = (o) => ({ cena: 23.99, wysylka: 4.99, bbNasz: null, bbCena: null, bbFba: null, najtanszaInna: 28.99, ...o });

test('wyłączona — nikt nie ma BB, stoimy jak dotąd (brak_danych)', () => {
  const d = decyzja(obs({}), pas, { krok: 0.1 });
  assert.strictEqual(d.kod, 'brak_danych');
  assert.strictEqual(d.zmiana, false);
});

test('pierwszy krok: −2% od obecnej ceny', () => {
  const d = decyzja(obs({}), pas, R, { szukanie: { start: null, cena: null, pauzaOdH: null } });
  assert.strictEqual(d.kod, 'szukaj_bb');
  assert.strictEqual(d.cena, 23.51);
});

test('nad najtańszą inną ofertą — pierwszy krok od razu pod nią (najwyżej −5% na przebieg)', () => {
  // my 34,99 + 4,99 = 39,98 nad 28,99 → cel 28,99 − 0,10 − 4,99 = 23,90, schodek −5% → 33,24
  const d = decyzja(obs({ cena: 34.99 }), pas, R, {});
  assert.strictEqual(d.kod, 'szukaj_bb_limit');
  assert.strictEqual(d.cena, 33.24);
  assert.strictEqual(d.cel, 23.9);
});

test('bez kontekstu (worker nic nie policzył) — też szuka, bez sesji', () => {
  const d = decyzja(obs({}), pas, R);
  assert.strictEqual(d.kod, 'szukaj_bb');
});

test('dotyczy tylko „nikt nie ma BB” — jedyna oferta (brak innych) zostaje brak_danych', () => {
  const d = decyzja(obs({ najtanszaInna: null }), pas, R, {});
  assert.strictEqual(d.kod, 'brak_danych');
});

test('BB ma konkurent — zwykła reguła 3, nie szukanie', () => {
  const d = decyzja(obs({ bbNasz: false, bbCena: 27.99 }), pas, R, { szukanie: { start: 25, cena: 23.99, minOdWyslania: 40, minOdWidocznosci: 30 } });
  assert.strictEqual(d.kod, 'obnizka');
});

test('wysłana cena jeszcze niewidoczna — czekamy', () => {
  const d = decyzja(obs({ cena: 23.99 }), pas, R, { szukanie: { start: 23.99, cena: 23.51, minOdWyslania: 30, minOdWidocznosci: 30 } });
  assert.strictEqual(d.kod, 'szukaj_czeka');
  assert.strictEqual(d.zmiana, false);
});

test('wysłana cena niewidoczna po godzinie — wysyłamy ją ponownie', () => {
  const d = decyzja(obs({ cena: 23.99 }), pas, R, { szukanie: { start: 23.99, cena: 23.51, minOdWyslania: 65, minOdWidocznosci: 65 } });
  assert.strictEqual(d.kod, 'szukaj_bb_ponow');
  assert.strictEqual(d.cena, 23.51);
});

test('cena widoczna krócej niż odstęp — czekamy', () => {
  const d = decyzja(obs({ cena: 23.51 }), pas, R, { szukanie: { start: 23.99, cena: 23.51, minOdWyslania: 30, minOdWidocznosci: 10 } });
  assert.strictEqual(d.kod, 'szukaj_czeka');
});

test('cena widoczna od 20 min, BB dalej nikt — kolejny krok', () => {
  const d = decyzja(obs({ cena: 23.51 }), pas, R, { szukanie: { start: 23.99, cena: 23.51, minOdWyslania: 30, minOdWidocznosci: 25 } });
  assert.strictEqual(d.kod, 'szukaj_bb');
  assert.strictEqual(d.cena, 23.04);
});

test('krok nie schodzi pod minimum', () => {
  const d = decyzja(obs({ cena: 15.2 }), pas, R, { szukanie: { start: 23.99, cena: 15.2, minOdWyslania: 30, minOdWidocznosci: 25 } });
  assert.strictEqual(d.kod, 'szukaj_bb');
  assert.strictEqual(d.cena, 15);
});

test('minimum bez BB — powrót do ceny sprzed szukania jednym krokiem', () => {
  const d = decyzja(obs({ cena: 15 }), pas, R, { szukanie: { start: 23.99, cena: 15, minOdWyslania: 30, minOdWidocznosci: 25 } });
  assert.strictEqual(d.kod, 'bb_powrot');
  assert.strictEqual(d.cena, 23.99);
});

test('powrót do ceny powyżej maksimum (oferta stała nad max) — wraca tam, skąd zaczęła', () => {
  const d = decyzja(obs({ cena: 15 }), { min: 15, max: 20 }, R, { szukanie: { start: 23.99, cena: 15, minOdWyslania: 30, minOdWidocznosci: 25 } });
  assert.strictEqual(d.kod, 'bb_powrot');
  assert.strictEqual(d.cena, 23.99);
});

test('na minimum przed powrotem — czeka, aż cena minimalna będzie widoczna od 20 min', () => {
  const d = decyzja(obs({ cena: 15 }), pas, R, { szukanie: { start: 23.99, cena: 15, minOdWyslania: 30, minOdWidocznosci: 5 } });
  assert.strictEqual(d.kod, 'szukaj_czeka');
});

test('po powrocie pauza 7 dni', () => {
  const d = decyzja(obs({}), pas, R, { szukanie: { start: null, cena: null, pauzaOdH: 30 } });
  assert.strictEqual(d.kod, 'szukaj_pauza');
  assert.match(d.powod, /6 dni/);
});

test('po pauzie — znowu szukamy', () => {
  const d = decyzja(obs({}), pas, R, { szukanie: { start: null, cena: null, pauzaOdH: 170 } });
  assert.strictEqual(d.kod, 'szukaj_bb');
});

test('już na minimum, bez sesji — nie ma czego szukać', () => {
  const d = decyzja(obs({ cena: 15 }), pas, R, {});
  assert.strictEqual(d.kod, 'szukaj_na_min');
  assert.strictEqual(d.zmiana, false);
});

test('pod minimum — najpierw na minimum (reguła 7), nie szukanie', () => {
  const d = decyzja(obs({ cena: 14 }), pas, R, {});
  assert.strictEqual(d.kod, 'pod_min');
  assert.strictEqual(d.cena, 15);
});

test('BB złapany przy 18,49 — podwyżka najwyżej w połowie drogi do 18,99 (bez BB); pod progiem 0,50 stoimy', () => {
  const d = decyzja(obs({ cena: 18.49, bbNasz: true, bbCena: 23.48 }), pas, R, { nieudanaPodwyzka: 18.99 });
  assert.strictEqual(d.kod, 'top_sufit');
  assert.strictEqual(d.zmiana, false);
});

test('BB złapany przy dużym kroku — próba w połowie drogi', () => {
  // 60 → BB, 61,22 bez BB: połowa drogi 60,61 (+0,61 ≥ próg 0,50)
  const d = decyzja(obs({ cena: 60, bbNasz: true, bbCena: 64.99, najtanszaInna: 80 }), { min: 40, max: 90 }, R, { nieudanaPodwyzka: 61.22 });
  assert.strictEqual(d.kod, 'podwyzka');
  assert.strictEqual(d.cena, 60.61);
});

test('po podwyżce Amazon wyłączył BB — przy włączonym szukaniu cofamy podwyżkę (reguła 6), nie szukamy od podniesionej', () => {
  const d = decyzja(obs({ cena: 60.61, najtanszaInna: 80 }), { min: 40, max: 90 }, R,
    { ostatniaPodwyzka: { cena_przed: 60, cena_nowa: 60.61 }, szukanie: {} });
  assert.strictEqual(d.kod, 'cofniecie');
  assert.strictEqual(d.cena, 60);
});

test('cena bez BB z dawnego szukania niższa niż obecna — nie jest sufitem wolnych podwyżek', () => {
  // po powrocie do 23,99 rynek się zmienił i BB jest nasz; najniższy krok bez BB 15,30 nie blokuje +3% na dobę
  const reg = { ...R, bezKonkurencjiPct: 3, bezKonkurencjiCoH: 24, ponadMaxPct: 20 };
  const d = decyzja(obs({ cena: 23.99, bbNasz: true, bbCena: 28.98, najtanszaInna: null }), pas, reg, { nieudanaPodwyzka: 15.3 });
  assert.strictEqual(d.kod, 'bez_konk_podwyzka');
  assert.strictEqual(d.cena, 24.71);
});

test('skok: BB był nasz w dobie przy niższej cenie — od razu na nią, bez schodka −5% (FPHHN26 DE)', () => {
  const d = decyzja(obs({ cena: 54.77, wysylka: 0, najtanszaInna: 60.06 }), { min: 40.99, max: 61.48 }, R,
    { szukanie: { start: null, cena: null, pauzaOdH: null, cenaZBb: 49.79 } });
  assert.strictEqual(d.kod, 'szukaj_bb_skok');
  assert.strictEqual(d.cena, 49.79);
});

test('skok czeka, aż poprzedni krok będzie widoczny', () => {
  const d = decyzja(obs({ cena: 54.77, wysylka: 0, najtanszaInna: 60.06 }), { min: 40.99, max: 61.48 }, R,
    { szukanie: { start: 54.77, cena: 53.67, minOdWyslania: 10, minOdWidocznosci: 10, cenaZBb: 49.79 } });
  assert.strictEqual(d.kod, 'szukaj_czeka');
});

test('skok nie schodzi pod minimum', () => {
  const d = decyzja(obs({ cena: 54.77, wysylka: 0, najtanszaInna: 60.06 }), { min: 51, max: 61.48 }, R,
    { szukanie: { cenaZBb: 49.79 } });
  assert.strictEqual(d.kod, 'szukaj_bb_skok');
  assert.strictEqual(d.cena, 51);
});

test('po skoku dalej bez BB — zwykły krok −2% od ceny z BB', () => {
  const d = decyzja(obs({ cena: 49.79, wysylka: 0, najtanszaInna: 60.06 }), { min: 40.99, max: 61.48 }, R,
    { szukanie: { start: 54.77, cena: 49.79, minOdWyslania: 30, minOdWidocznosci: 25, cenaZBb: null } });
  assert.strictEqual(d.kod, 'szukaj_bb');
  assert.strictEqual(d.cena, 48.79);
});
