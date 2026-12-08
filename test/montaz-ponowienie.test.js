'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { czyPrzejsciowyBladSfery, pauzaPrzedProba, utworzPonawiacz } = require('../services/montaz-ponowienie');

test('przejściowe: tylko odmowy zapisu z wąskiej listy', () => {
  assert.ok(czyPrzejsciowyBladSfery('Blad Sfery 0x80040F20: Nie można zapisać dokumentu.\r\n'));
  assert.ok(czyPrzejsciowyBladSfery('Blad Sfery 0x80040f1e: Nie można zapisać dokumentu.'));
  assert.ok(!czyPrzejsciowyBladSfery('Blad Sfery 0x80040F60: Brak towaru na magazynie źródłowym'));
  assert.ok(!czyPrzejsciowyBladSfery(null));
});

test('pauzy: 2, 5, 15 min, potem koniec', () => {
  assert.deepStrictEqual([1, 2, 3, 4].map(pauzaPrzedProba), [120000, 300000, 900000, null]);
});

// Czasomierz ręczny: zbiera zadania, odpala je testem.
function srodowisko({ zmontuj, dokumenty = async () => [] }) {
  const zadania = [], awarie = [], logi = [];
  const p = utworzPonawiacz({
    zmontuj, dokumentyPoKluczu: dokumenty,
    zglosAwarie: (k) => awarie.push(k), log: (t) => logi.push(t),
    ustawCzasomierz: (fn, ms) => zadania.push({ fn, ms }),
  });
  return { p, zadania, awarie, logi };
}
const blad = (msg, szczegoly) => Object.assign(new Error(msg), { szczegoly });

test('udane ponowienie: jedno wywołanie zmontuj z numerem próby i operatorem', async () => {
  const wywolania = [];
  const s = srodowisko({ zmontuj: async (a) => { wywolania.push(a); return { pary: [{ pw_numer: 'PW 1/2026' }] }; } });
  assert.strictEqual(s.p.zaplanuj({ zestaw: 96847, klucz: 'WMS-MONTAZ:96847-a', operator: 'Łukasz', symbol: 'HASF' }), 2);
  assert.strictEqual(s.zadania[0].ms, 120000);
  await s.zadania[0].fn();
  assert.deepStrictEqual(wywolania, [{ twId: 96847, operator: 'Łukasz', ponowienie: 1 }]);
  assert.strictEqual(s.p.zaplanowane.size, 0);
  assert.deepStrictEqual(s.awarie, []);
});

test('drugie zaplanowanie tego samego zestawu nic nie dokłada', () => {
  const s = srodowisko({ zmontuj: async () => ({}) });
  s.p.zaplanuj({ zestaw: 1, klucz: 'k' });
  assert.strictEqual(s.p.zaplanuj({ zestaw: 1, klucz: 'k2' }), null);
  assert.strictEqual(s.zadania.length, 1);
});

test('w GT jest dokument z kluczem → bez próby, zgłoszenie', async () => {
  let wolane = false;
  const s = srodowisko({ zmontuj: async () => { wolane = true; }, dokumenty: async () => ['RW 5/2026'] });
  s.p.zaplanuj({ zestaw: 1, klucz: 'k' });
  await s.zadania[0].fn();
  assert.strictEqual(wolane, false);
  assert.strictEqual(s.awarie.length, 1);
  assert.match(s.awarie[0], /RW 5\/2026/);
});

test('GT nie odpowiada → bez próby, zgłoszenie', async () => {
  let wolane = false;
  const s = srodowisko({ zmontuj: async () => { wolane = true; }, dokumenty: async () => null });
  s.p.zaplanuj({ zestaw: 1, klucz: 'k' });
  await s.zadania[0].fn();
  assert.strictEqual(wolane, false);
  assert.strictEqual(s.awarie.length, 1);
});

test('kolejne odmowy: 3 ponowienia, nowy klucz sprawdzany, potem zgłoszenie', async () => {
  const sprawdzone = [];
  let n = 0;
  const s = srodowisko({
    zmontuj: async () => { n++; throw blad('odmowa', { przejsciowy: true, klucz: `k${n + 1}` }); },
    dokumenty: async (k) => { sprawdzone.push(k); return []; },
  });
  s.p.zaplanuj({ zestaw: 1, klucz: 'k1' });
  for (let i = 0; i < s.zadania.length; i++) await s.zadania[i].fn();
  assert.strictEqual(n, 3);
  assert.deepStrictEqual(s.zadania.map((z) => z.ms), [120000, 300000, 900000]);
  assert.deepStrictEqual(sprawdzone, ['k1', 'k2', 'k3']);
  assert.strictEqual(s.awarie.length, 1);
  assert.strictEqual(s.p.zaplanowane.size, 0);
});

test('zestaw już zmontowany ręcznie → koniec bez zgłoszenia', async () => {
  const s = srodowisko({ zmontuj: async () => { throw blad('Ten zestaw nie czeka już na montaż', { przejsciowy: false }); } });
  s.p.zaplanuj({ zestaw: 1, klucz: 'k' });
  await s.zadania[0].fn();
  assert.strictEqual(s.zadania.length, 1);
  assert.deepStrictEqual(s.awarie, []);
  assert.strictEqual(s.p.zaplanowane.size, 0);
});
