'use strict';

const test = require('node:test');
const assert = require('node:assert');

const t = require('../obsluga/triaz-model');
const p = require('../obsluga/poczta-model');

test('wejście triażu: domena zamiast pełnego adresu, temat, ostatnie wiadomości klienta, czy odpowiadaliśmy', () => {
  const w = t.budujWejscieTriaz({ kanal: 'mail', temat: 'New Arrival: Plush', rozmowca_login: 'adriaan@xmbo.com' },
    [{ autor_rola: 'BUYER', autor_login: 'adriaan@xmbo.com', tekst: 'Good morning, new products!' }, { autor_rola: 'SELLER', tekst: 'x' }]);
  assert.match(w, /Domena nadawcy: xmbo\.com/);
  assert.ok(!w.includes('adriaan@'), 'bez pełnego adresu');
  assert.match(w, /Czy firma już odpowiadała w tym wątku: tak/);
  assert.match(w, /Good morning/);
});

test('odczyt triażu: znany rodzaj, nieznany = klient (zostaje w obsłudze), odmowa = spam', () => {
  const r = (j) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(j) }] });
  assert.deepStrictEqual(t.odczytajTriaz(r({ rodzaj: 'oferta', wymaga_odpowiedzi: false, powod: 'newsletter hurtowni' })),
    { rodzaj: 'oferta', wymaga_odpowiedzi: false, powod: 'newsletter hurtowni' });
  assert.strictEqual(t.odczytajTriaz(r({ rodzaj: 'cos', wymaga_odpowiedzi: true, powod: '' })).rodzaj, 'klient');
  assert.strictEqual(t.odczytajTriaz({ stop_reason: 'refusal', content: [] }).rodzaj, 'spam');
  assert.throws(() => t.odczytajTriaz({ content: [{ type: 'text', text: 'x' }] }), /format/);
});

test('ponowny triaż po nowej wiadomości klienta; „Do obsługi” bez ofert, spamu, powiadomień i „nie wymaga”', () => {
  assert.strictEqual(t.trzebaTriazu({ triaz_czas: null }), true);
  assert.strictEqual(t.trzebaTriazu({ triaz_czas: '2026-11-29T10:00:00.000Z', ostatnia_od_klienta: '2026-11-29T09:00:00.000Z' }), false);
  assert.strictEqual(t.trzebaTriazu({ triaz_czas: '2026-11-29T10:00:00.000Z', ostatnia_od_klienta: '2026-11-29T11:00:00.000Z' }), true);
  assert.strictEqual(t.wObsludze({ triaz: null }), true);
  assert.strictEqual(t.wObsludze({ triaz: 'klient', triaz_odp: 1 }), true);
  assert.strictEqual(t.wObsludze({ triaz: 'kontrahent', triaz_odp: 1 }), true);
  assert.strictEqual(t.wObsludze({ triaz: 'klient', triaz_odp: 0 }), false);
  for (const r of ['oferta', 'spam', 'powiadomienie']) assert.strictEqual(t.wObsludze({ triaz: r, triaz_odp: 1 }), false, r);
});

test('Media Expert: wiadomość klienta przez reply+ to osobny kanał z numerem zamówienia', () => {
  const k = p.klasyfikuj({ od: 'reply+7ppetsw2azs@marketplace.mediaexpert.pl', do: ['info@poszukiwaczefrajdy.pl'], temat: 'Otrzymałeś wiadomość na temat zamówienia 18362773729-A' });
  assert.deepStrictEqual([k.kanal, k.automat, k.zamowienie_nr], ['mediaexpert', false, '18362773729-A']);
});
