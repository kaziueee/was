'use strict';

const test = require('node:test');
const assert = require('node:assert');

const m = require('../obsluga/szkic-model');

const kontekst = () => ({
  rodzaj: 'watek',
  watek: { konto: 'EKAJTEK', konto_nazwa: 'ekajtek', typ: 'POST_PURCHASE_ISSUE', podtyp: 'PACKAGE_DELAYED', rozmowca_login: 'tajny_login_klienta', rozmowca_rola: 'BUYER', zamowienie_id: 'zam-uuid-123' },
  wiadomosci: [
    { czas: '2026-11-28T08:00:00.000Z', autor_rola: 'BUYER', autor_login: 'tajny_login_klienta', typ: 'MESSAGE_CENTER', tekst: 'Kde je můj balík?', zalaczniki: [] },
    { czas: '2026-11-28T09:00:00.000Z', autor_rola: 'SELLER', autor_login: 'ekajtek_pl', typ: 'MAIL', tekst: 'Dobrý den, ověříme.', zalaczniki: [] },
  ],
  zamowienia: [{ id: 'zam-uuid-123', kupujacy_login: 'tajny_login_klienta', rynek: 'allegro-cz', realizacja: 'SENT', dostawa: 'Packeta', kwota: 899, waluta: 'CZK',
    kupiono: '2026-11-24T10:00:00.000Z', pozycje: [{ oferta_id: '1002', nazwa: 'Lalka', ilosc: 1, cena: 899, waluta: 'CZK' }],
    przesylki: [{ przewoznik: 'PACKETA', numer: 'Z123', status: 'IN_TRANSIT', status_czas: '2026-11-27T12:00:00.000Z' }] }],
  towary: { 1002: { dostepne: 5 } },
});

test('wejście do modelu nie zawiera loginu ani numeru zamówienia', () => {
  const t = m.budujWejscie(kontekst());
  assert.ok(!t.includes('tajny_login_klienta'), 'login');
  assert.ok(!t.includes('zam-uuid-123'), 'numer zamówienia');
  assert.ok(!t.includes('ekajtek_pl'), 'login konta');
});

test('wejście ma rynek z językiem, rodzaj problemu, przesyłkę, stan i rozmowę z rolami', () => {
  const t = m.budujWejscie(kontekst());
  assert.match(t, /allegro-cz \(język rynku: czeski\)/);
  assert.match(t, /Problem z zakupem.*PACKAGE_DELAYED/);
  assert.match(t, /PACKETA nr Z123: IN_TRANSIT/);
  assert.match(t, /dostępne w magazynie: 5/);
  assert.match(t, /klient:\nKde je můj balík\?/);
  assert.match(t, /my \(sklep\) \(mailem\):/);
});

test('wskazówka pracownika trafia na koniec jako osobna sekcja; bez niej sekcji nie ma', () => {
  assert.match(m.budujWejscie({ ...kontekst(), wskazowka: 'zaproponuj wysłanie ponownie' }), /WSKAZÓWKA PRACOWNIKA:\nzaproponuj wysłanie ponownie/);
  assert.ok(!m.budujWejscie(kontekst()).includes('WSKAZÓWKA'));
});

test('sprawa: status, termin decyzji i oczekiwanie klienta', () => {
  const t = m.budujWejscie({ rodzaj: 'sprawa', sprawa: { konto: 'NATROPIE', typ: 'CLAIM', status: 'CLAIM_SUBMITTED', termin_decyzji: '2026-12-01T22:59:59Z', oczekiwania: ['REFUND'], powod_opis: 'Uszkodzone' },
    wiadomosci: [], zamowienia: [], towary: {} });
  assert.match(t, /reklamacja w Allegro, status CLAIM_SUBMITTED, termin decyzji 2026-12-01 22:59/);
  assert.match(t, /Klient oczekuje: REFUND/);
  assert.match(t, /brak danych o zamówieniach/);
});

test('długa rozmowa: tylko 20 ostatnich wiadomości, długi tekst przycięty', () => {
  const wiad = Array.from({ length: 25 }, (_, i) => ({ czas: `2026-11-28T${String(i).padStart(2, '0')}:00:00Z`, autor_rola: 'BUYER', tekst: `wiadomosc-${i}` }));
  wiad[24].tekst = 'x'.repeat(3000);
  const t = m.budujWejscie({ rodzaj: 'watek', watek: { konto: 'EKAJTEK' }, wiadomosci: wiad, zamowienia: [], towary: {} });
  assert.ok(!t.includes('wiadomosc-4\n'), 'stara odcięta');
  assert.ok(t.includes('wiadomosc-5'));
  assert.ok(t.includes('[…]'));
});

test('odczyt odpowiedzi: poprawny JSON, odmowa, ucięcie, zły format', () => {
  const ok = m.odczytajOdpowiedz({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({
    kategoria: 'gdzie_paczka', jezyk: 'cs', szkic: 'Dobrý den, balík je na cestě.', szkic_pl: 'Dzień dobry, paczka jest w drodze.', potrzebuje: [], pewnosc: 'wysoka' }) }] });
  assert.strictEqual(ok.kategoria, 'gdzie_paczka');
  assert.strictEqual(ok.jezyk, 'cs');
  assert.throws(() => m.odczytajOdpowiedz({ stop_reason: 'refusal', content: [] }), /odmówił/);
  assert.throws(() => m.odczytajOdpowiedz({ stop_reason: 'max_tokens', content: [] }), /przerwany/);
  assert.throws(() => m.odczytajOdpowiedz({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'nie json' }] }), /formacie/);
  const dziwny = m.odczytajOdpowiedz({ content: [{ type: 'text', text: JSON.stringify({ kategoria: 'cos', szkic: 'x', pewnosc: 'max' }) }] });
  assert.strictEqual(dziwny.kategoria, 'inne');
  assert.strictEqual(dziwny.pewnosc, 'niska');
  assert.strictEqual(dziwny.szkic_pl, 'x');
});

test('koszt: Opus 5.5 4/20 USD za mln tokenów; nieznany model = null', () => {
  assert.strictEqual(m.kosztUsd('claude-opus-5-5', { input_tokens: 5000, output_tokens: 500 }), 0.03);
  assert.strictEqual(m.kosztUsd('inny-model', { input_tokens: 1 }), null);
});

test('schemat: wszystkie pola wymagane i bez dodatkowych', () => {
  assert.deepStrictEqual([...m.SCHEMAT.required].sort(), Object.keys(m.SCHEMAT.properties).sort());
  assert.strictEqual(m.SCHEMAT.additionalProperties, false);
});

test('tłumaczenie: tylko ludzkie, niepuste i jeszcze nieprzetłumaczone wiadomości', () => {
  const w = [
    { id: 'a', autor_rola: 'BUYER', tekst: 'Kde je balík?' },
    { id: 'b', autor_rola: 'SYSTEM', tekst: 'Kupující nahlásil problém' },
    { id: 'c', autor_rola: 'SELLER', tekst: '' },
    { id: 'd', autor_rola: 'SELLER', tekst: 'Dobrý den' },
  ];
  assert.deepStrictEqual(m.doTlumaczenia(w).map((x) => x.id), ['a', 'd']);
  assert.deepStrictEqual(m.doTlumaczenia(w, new Set(['a'])).map((x) => x.id), ['d']);
});

test('wejście do tłumaczenia: id przy wiadomościach, lista DO PRZETŁUMACZENIA, bez loginu i numeru zamówienia', () => {
  const k = { rodzaj: 'watek', watek: { konto: 'EKAJTEK', rozmowca_login: 'tajny_login', zamowienie_id: 'zam-1' },
    wiadomosci: [{ id: 'm1', czas: '2026-11-28T10:00:00Z', autor_rola: 'BUYER', autor_login: 'tajny_login', tekst: 'Köszönöm' }], zamowienia: [], towary: {} };
  const t = m.budujWejscieZrozum(k, ['m1']);
  assert.match(t, /\[id=m1\].*klient \(DO PRZETŁUMACZENIA\):\nKöszönöm/);
  assert.match(t, /DO PRZETŁUMACZENIA: m1/);
  assert.ok(!t.includes('tajny_login') && !t.includes('zam-1'));
  assert.ok(!t.includes('Napisz szkic'), 'bez polecenia szkicu');
});

test('odczyt tłumaczenia: tylko zamówione id, puste odrzucone', () => {
  const r = { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({
    podsumowanie: 'Klient pyta o zwrot.', otwarte: ['odpowiedzieć o zwrot'], uwagi: ['odpowiedź po czesku do klienta z Węgier'],
    tlumaczenia: [{ id: 'm1', pl: 'Dziękuję' }, { id: 'obce', pl: 'x' }, { id: 'm2', pl: ' ' }] }) }] };
  const w = m.odczytajZrozum(r, ['m1', 'm2']);
  assert.deepStrictEqual(w.tlumaczenia, [{ id: 'm1', pl: 'Dziękuję' }]);
  assert.strictEqual(w.uwagi.length, 1);
  assert.throws(() => m.odczytajZrozum({ stop_reason: 'refusal', content: [] }, []), /odmówił/);
});

test('schemat tłumaczenia: wszystkie pola wymagane i bez dodatkowych', () => {
  assert.deepStrictEqual([...m.SCHEMAT_ZROZUM.required].sort(), Object.keys(m.SCHEMAT_ZROZUM.properties).sort());
  assert.strictEqual(m.SCHEMAT_ZROZUM.additionalProperties, false);
});
