'use strict';

const test = require('node:test');
const assert = require('node:assert');

const m = require('../obsluga/model');

const watek = (o = {}) => ({
  id: 'w1', type: 'COMMON', subType: null, status: 'OPEN', read: false,
  createdAt: '2026-11-20T08:00:00Z', lastMessageDateTime: '2026-11-28T10:00:00Z',
  participants: [{ role: 'SELLER', login: 'ekajtek_pl' }, { role: 'BUYER', login: 'kupiec1' }],
  orders: null, ...o,
});
const wiad = (rola, czas, o = {}) => ({ autor_rola: rola, czas, ...o });

test('rozmówca to uczestnik inny niż nasze konto (bez względu na wielkość liter)', () => {
  assert.deepStrictEqual(m.rozmowca(watek(), 'EKAJTEK_PL'), { role: 'BUYER', login: 'kupiec1' });
  assert.strictEqual(m.rozmowca({ participants: [] }, 'ekajtek_pl'), null);
});

test('wątek z API: zamówienie z Problemu z zakupem, flaga przeczytania', () => {
  const w = m.watekZApi(watek({ type: 'POST_PURCHASE_ISSUE', subType: 'PACKAGE_DELAYED', orders: [{ id: 'z9', offers: [] }], read: true }), 'EKAJTEK', 'ekajtek_pl');
  assert.strictEqual(w.zamowienie_id, 'z9');
  assert.strictEqual(w.podtyp, 'PACKAGE_DELAYED');
  assert.strictEqual(w.przeczytany, 1);
  assert.strictEqual(w.rozmowca_login, 'kupiec1');
  assert.strictEqual(m.watekZApi({}, 'EKAJTEK', 'x'), null);
});

test('czeka na nas: ostatnia ludzka wiadomość od kupującego', () => {
  const s = m.stanRozmowy([wiad('SELLER', '2026-11-28T09:00:00Z'), wiad('BUYER', '2026-11-28T10:00:00Z')]);
  assert.strictEqual(s.czeka, 1);
  assert.strictEqual(s.ostatni_autor, 'BUYER');
  assert.strictEqual(s.ostatnia_od_klienta, '2026-11-28T10:00:00Z');
});

test('nie czeka: odpowiedzieliśmy (także mailem — typ MAIL to wciąż SELLER)', () => {
  const s = m.stanRozmowy([wiad('BUYER', '2026-11-28T09:00:00Z'), wiad('SELLER', '2026-11-28T10:00:00Z', { typ: 'MAIL' })]);
  assert.strictEqual(s.czeka, 0);
  assert.strictEqual(s.ostatnia_od_klienta, '2026-11-28T09:00:00Z');
});

test('chatbot i system nie zmieniają, kto ma ruch — kolejność w tablicy bez znaczenia', () => {
  const s = m.stanRozmowy([
    wiad('CHATBOT', '2026-11-28T11:00:00Z'), wiad('BUYER', '2026-11-28T09:00:00Z'), wiad('SYSTEM', '2026-11-28T12:00:00Z'),
  ]);
  assert.strictEqual(s.czeka, 1);
  assert.strictEqual(s.ostatni_autor, 'BUYER');
});

test('obsługa Allegro (CONSULTANT) też czeka na naszą odpowiedź; zamknięty wątek nie czeka', () => {
  assert.strictEqual(m.stanRozmowy([wiad('SELLER', '2026-11-28T09:00:00Z'), wiad('CONSULTANT', '2026-11-28T10:00:00Z')]).czeka, 1);
  assert.strictEqual(m.stanRozmowy([wiad('BUYER', '2026-11-28T10:00:00Z')], { status: 'CLOSED' }).czeka, 0);
  assert.strictEqual(m.stanRozmowy([]).czeka, 0);
});

test('wiadomości dociągamy tylko przy nowym wątku albo zmianie daty ostatniej wiadomości', () => {
  assert.strictEqual(m.trzebaPobracWiadomosci(null, { ostatnia: 'a' }), true);
  assert.strictEqual(m.trzebaPobracWiadomosci({ ostatnia: 'a' }, { ostatnia: 'a' }), false);
  assert.strictEqual(m.trzebaPobracWiadomosci({ ostatnia: 'a' }, { ostatnia: 'b' }), true);
});

test('zamówienie: bez danych osobowych poza loginem', () => {
  const z = m.zamowienieZApi({
    id: 'z1', status: 'READY_FOR_PROCESSING', fulfillment: { status: 'SENT' }, marketplace: { id: 'allegro-cz' },
    buyer: { login: 'kupiec1', email: 'a@b.cz', firstName: 'Jan', lastName: 'Novak', address: { street: 'X 1' }, phoneNumber: '123' },
    delivery: { method: { name: 'Allegro One Box' }, address: { street: 'Y 2' } },
    summary: { totalToPay: { amount: '199.00', currency: 'CZK' } },
    lineItems: [{ offer: { id: '17', name: 'NERF' }, quantity: 2, price: { amount: '99.50', currency: 'CZK' }, boughtAt: '2026-11-25T10:00:00Z' }],
  }, 'EKAJTEK');
  assert.strictEqual(z.rynek, 'allegro-cz');
  assert.strictEqual(z.kwota, 199);
  assert.strictEqual(z.kupiono, '2026-11-25T10:00:00Z');
  const tekst = JSON.stringify(z);
  for (const zakazane of ['a@b.cz', 'Novak', 'Jan', 'X 1', 'Y 2', '123']) assert.ok(!tekst.includes(zakazane), zakazane);
  assert.deepStrictEqual(JSON.parse(z.pozycje)[0], { oferta_id: '17', nazwa: 'NERF', ilosc: 2, cena: 99.5, waluta: 'CZK', kupiono: '2026-11-25T10:00:00Z' });
});

test('śledzenie: ostatni status po czasie; doręczone nie wraca do sprawdzania', () => {
  const st = m.ostatniStatus({ trackingDetails: { statuses: [
    { code: 'DELIVERED', occurredAt: '2026-11-27T10:00:00Z' }, { code: 'IN_TRANSIT', occurredAt: '2026-11-26T10:00:00Z' },
  ] } });
  assert.strictEqual(st.status, 'DELIVERED');
  assert.strictEqual(m.ostatniStatus({}), null);
  const teraz = Date.parse('2026-11-28T12:00:00Z');
  assert.strictEqual(m.trzebaSledzic({ status: 'DELIVERED', sprawdzono: '2026-11-01T00:00:00Z' }, teraz), false);
  assert.strictEqual(m.trzebaSledzic({ status: 'IN_TRANSIT', sprawdzono: '2026-11-28T11:50:00Z' }, teraz), false);
  assert.strictEqual(m.trzebaSledzic({ status: 'IN_TRANSIT', sprawdzono: '2026-11-28T11:00:00Z' }, teraz), true);
  assert.strictEqual(m.trzebaSledzic(null, teraz), true);
});

test('sprawa z /sale/issues: termin decyzji i oczekiwania', () => {
  const s = m.sprawaZApi({
    id: 's1', type: 'CLAIM', referenceNumber: 'R1', decisionDueDate: '2026-12-01T00:00:00Z',
    currentState: { status: 'CLAIM_SUBMITTED', chatActive: true, returnRequired: null },
    checkoutForm: { id: 'z1' }, buyer: { id: '9', login: 'kupiec1' }, offer: { id: '17', quantity: 1 },
    expectations: [{ name: 'REFUND', refund: null }], reason: { type: 'DAMAGED' }, chat: { messagesCount: 3 },
  }, 'NATROPIE');
  assert.strictEqual(s.termin_decyzji, '2026-12-01T00:00:00Z');
  assert.strictEqual(s.czat_aktywny, 1);
  assert.strictEqual(s.zwrot_wymagany, null);
  assert.deepStrictEqual(JSON.parse(s.oczekiwania), ['REFUND']);
});

test('okno synchronizacji: znacznik minus zakładka, pierwszy raz N dni wstecz', () => {
  const teraz = Date.parse('2026-11-29T12:00:00Z');
  assert.strictEqual(m.oknoOd('2026-11-29T11:00:00Z', { teraz }), Date.parse('2026-11-29T10:45:00Z'));
  assert.strictEqual(m.oknoOd(null, { teraz, dniStart: 60 }), teraz - 60 * 86400e3);
});

test('rozmowa w sprawie: wiadomość z czatu bez adresu załącznika', () => {
  const w = m.wiadomoscSprawyZApi({ id: 'c1', text: 'Zdjęcie', createdAt: '2026-11-28T10:00:00Z', author: { login: 'k1', role: 'BUYER' },
    attachments: [{ fileName: 'a.jpg', url: 'https://allegro.example/plik?token=tajny' }] }, 'NATROPIE', 's1');
  assert.strictEqual(w.sprawa_id, 's1');
  assert.ok(!w.zalaczniki.includes('token'));
  assert.deepStrictEqual(JSON.parse(w.zalaczniki), [{ nazwa: 'a.jpg' }]);
});

test('sprawa czeka: reklamacja złożona zawsze (decyzja), poza tym ostatnie słowo klienta przy otwartym czacie', () => {
  const kup = [{ autor_rola: 'BUYER', czas: '2026-11-28T10:00:00Z' }, { autor_rola: 'SYSTEM', czas: '2026-11-28T11:00:00Z' }];
  const my = [...kup, { autor_rola: 'SELLER', czas: '2026-11-28T12:00:00Z' }];
  assert.strictEqual(m.stanSprawy({ status: 'CLAIM_SUBMITTED', czat_aktywny: 1 }, my).czeka, 1);
  assert.strictEqual(m.stanSprawy({ status: 'CLAIM_ACCEPTED', czat_aktywny: 1 }, kup).czeka, 1);
  assert.strictEqual(m.stanSprawy({ status: 'CLAIM_ACCEPTED', czat_aktywny: 1 }, my).czeka, 0);
  assert.strictEqual(m.stanSprawy({ status: 'CLAIM_ACCEPTED', czat_aktywny: 0 }, kup).czeka, 0);
  assert.strictEqual(m.stanSprawy({ status: 'CLAIM_ACCEPTED', czat_aktywny: 1 }, my).ostatni_autor, 'SELLER');
  assert.strictEqual(m.stanSprawy({ status: 'CLAIM_ACCEPTED', czat_aktywny: 1 }, [...my, { autor_rola: 'ADMIN', czas: '2026-11-28T13:00:00Z' }]).czeka, 1);
});

test('rozmowę sprawy dociągamy przy nowej sprawie albo zmianie liczby / daty wiadomości', () => {
  assert.strictEqual(m.trzebaPobracRozmoweSprawy(null, { wiadomosci: 1 }), true);
  assert.strictEqual(m.trzebaPobracRozmoweSprawy({ wiadomosci: 2, ostatnia: 'a', rozmowa_pobrano: 'x' }, { wiadomosci: 2, ostatnia: 'a' }), false);
  assert.strictEqual(m.trzebaPobracRozmoweSprawy({ wiadomosci: 2, ostatnia: 'a', rozmowa_pobrano: 'x' }, { wiadomosci: 3, ostatnia: 'b' }), true);
  assert.strictEqual(m.trzebaPobracRozmoweSprawy({ wiadomosci: 2, ostatnia: 'a', rozmowa_pobrano: null }, { wiadomosci: 2, ostatnia: 'a' }), true);
});
