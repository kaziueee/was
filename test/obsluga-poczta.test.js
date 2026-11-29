'use strict';

const test = require('node:test');
const assert = require('node:assert');

const p = require('../obsluga/poczta-model');

const INFO = 'info@poszukiwaczefrajdy.pl';

// Kształty z przeglądu poczty 2026-11-28 (adresy i numery zmyślone).
test('Amazon: kupujący z anonimowego adresu marketplace — ludzki, rynek i numer zamówienia z tematu', () => {
  const k = p.klasyfikuj({ od: 'abc123xyz@marketplace.amazon.de', do: [INFO], temat: 'Paket nicht angekommen: Gutschrift anfordern(Bestellung: 303-1234567-7654321)' });
  assert.deepStrictEqual([k.kanal, k.automat, k.rynek, k.zamowienie_nr, k.kierunek], ['amazon', false, 'DE', '303-1234567-7654321', 'we']);
  assert.strictEqual(p.klasyfikuj({ od: 'q@marketplace.amazon.fr', do: [INFO], temat: 'Demande de renseignements' }).rynek, 'FR');
});

test('Amazon: powiadomienia sprzedawcy i zwroty to automaty', () => {
  assert.strictEqual(p.klasyfikuj({ od: 'seller-notification@amazon.de', do: [INFO], temat: 'Sold, dispatch now: X' }).automat, true);
  assert.strictEqual(p.klasyfikuj({ od: 'donotreply@amazon.com', do: [INFO], temat: '46 EUR refund initiated' }).automat, true);
});

test('Allegro przez pocztę pomijamy — obsługuje API', () => {
  const k = p.klasyfikuj({ od: 'acn2q2sdzc@allegromail.pl', do: [INFO], temat: 'Moja przesyłka' });
  assert.deepStrictEqual([k.kanal, k.automat], ['allegro', true]);
  assert.strictEqual(p.klasyfikuj({ od: 'powiadomienia@allegro.pl', do: [INFO], temat: 'Wypłata środków' }).automat, true);
  assert.strictEqual(p.klasyfikuj({ od: INFO, do: ['x@allegromail.pl'], cc: [INFO], temat: 'Re: Pytanie' }).kanal, 'allegro');
});

test('Formularz sklepu: „Pytanie klienta” ludzkie, błędy synchronizacji Fenomu to automat', () => {
  const k = p.klasyfikuj({ od: INFO, do: [INFO], temat: 'Pytanie klienta: Czy macie na stanie?' });
  assert.deepStrictEqual([k.kanal, k.automat, k.kierunek], ['sklep', false, 'we']);
  assert.strictEqual(p.klasyfikuj({ od: INFO, do: [INFO], temat: 'Pytanie klienta: Błąd synchronizacji allegro' }).automat, true);
  assert.strictEqual(p.klasyfikuj({ od: INFO, do: [INFO], temat: 'Nowe zamówienie 9156 303-0108560-1140300 Amazon DE' }).automat, true);
});

test('Kaufland: klient przez adres-przekaźnik ludzki, seller@ automat', () => {
  const k = p.klasyfikuj({ od: 'cavwxgxm-08d1d497de32@kaufland-marketplace.com', do: [INFO], temat: 'Order MZ64C4B: Re: Order MZ64C4B: Your shipment is on its way' });
  assert.deepStrictEqual([k.kanal, k.automat, k.zamowienie_nr], ['kaufland', false, 'MZ64C4B']);
  assert.strictEqual(p.klasyfikuj({ od: 'seller@kaufland-marketplace.com', do: [INFO], temat: 'Ticket-Ref: 21-X | You have a new message' }).automat, true);
  assert.strictEqual(p.klasyfikuj({ od: 'noreply@kaufland-marketplace.com', do: [INFO], temat: 'There is a new order' }).automat, true);
});

test('Empik: wiadomość o zamówieniu ludzka (z numerem), reszta automat; eMAG automat', () => {
  const k = p.klasyfikuj({ od: 'reply@empikplace.empik.com', do: [INFO], temat: 'Otrzymałeś wiadomość na temat zamówienia 40102452674575' });
  assert.deepStrictEqual([k.kanal, k.automat, k.zamowienie_nr], ['empik', false, '40102452674575']);
  assert.strictEqual(p.klasyfikuj({ od: 'marketplace@emag.ro', do: ['emag@poszukiwaczefrajdy.pl'], temat: 'Nowa wiadomość' }).automat, true);
});

test('Zwykłe maile: człowiek ludzki; newslettery, auto-odpowiedzi i adresy techniczne to automaty', () => {
  assert.deepStrictEqual([p.klasyfikuj({ od: 'jan@firma.pl', do: [INFO], temat: 'Zapytanie o hurt' }).automat], [false]);
  assert.strictEqual(p.klasyfikuj({ od: 'ikonka@ikonka.eu', do: [INFO], temat: 'Black Deal', naglowki: { 'List-Unsubscribe': '<mailto:x>' } }).automat, true);
  assert.strictEqual(p.klasyfikuj({ od: 'ktos@firma.pl', do: [INFO], temat: 'Urlop', naglowki: { 'Auto-Submitted': 'auto-replied' } }).automat, true);
  assert.strictEqual(p.klasyfikuj({ od: 'ktos@firma.pl', do: [INFO], temat: 'x', naglowki: { 'Auto-Submitted': 'no' } }).automat, false);
  assert.strictEqual(p.klasyfikuj({ od: 'noreply@panel.paxy.pl', do: [INFO], temat: 'przypomnienie' }).automat, true);
  assert.strictEqual(p.klasyfikuj({ od: 'plnoreply@dhl.com', do: [INFO], temat: 'Zwrot pobrania' }).automat, true);
  assert.strictEqual(p.klasyfikuj({ od: 'izabela.k@dhl.com', do: [INFO], temat: 'prośba o terminowe płatności' }).automat, false, 'człowiek z DHL');
});

test('Nasza odpowiedź do kupującego Amazon trafia do tego samego wątku co jego pytanie', () => {
  const pyt = { od: 'abc@marketplace.amazon.de', do: [INFO], temat: 'Frage zum Versand (Bestellung: 303-1234567-7654321)' };
  const odp = { od: INFO, do: ['abc@marketplace.amazon.de'], temat: 'RE: Frage zum Versand (Bestellung: 303-1234567-7654321)' };
  const k1 = p.klasyfikuj(pyt); const k2 = p.klasyfikuj(odp);
  assert.strictEqual(k2.kierunek, 'wy');
  assert.strictEqual(p.kluczKanalu(k1, pyt), p.kluczKanalu(k2, odp));
  assert.strictEqual(p.adresKlienta(k2, odp), 'abc@marketplace.amazon.de');
});

test('Formularz sklepu: wątek i klient po adresie z treści', () => {
  const m = { od: INFO, do: [INFO], temat: 'Pytanie klienta: dostawa', tekst: 'Treść zapytania: Kiedy wysyłka?\nEmail: Klient@Example.com\nTelefon kontaktowy: ' };
  const k = p.klasyfikuj(m);
  assert.strictEqual(p.kluczKanalu(k, m), 'sklep:klient@example.com');
  assert.strictEqual(p.adresKlienta(k, m), 'klient@example.com');
});

test('Oczyszczanie treści: bez cytatu poprzedniej wiadomości', () => {
  const t = 'Dziękuję, a kiedy faktura?\n\nW dniu 28.11.2026 o 08:25, Sklep pisze:\n> Paczka wysłana.\n> Pozdrawiamy';
  assert.strictEqual(p.oczyscTresc(t), 'Dziękuję, a kiedy faktura?');
  assert.strictEqual(p.oczyscTresc('Danke!\n\nAm 27.11.2026 schrieb Shop:\n> x'), 'Danke!');
  assert.strictEqual(p.oczyscTresc('Merci\n> cytat\nfin'), 'Merci\nfin');
});

test('Formularz sklepu: zostaje samo pytanie, bez e-maila i telefonu klienta', () => {
  const t = 'Witaj!\nKlient Fenom wysyła pytanie\n\nTreść zapytania:\nCzy lalka jest na stanie?\n\nPozostałe informacje:\nEmail: anna@example.com\nTelefon kontaktowy: 600100200\n\nNiech frajda będzie z Tobą!';
  const w = p.trescFormularza(t);
  assert.strictEqual(w, 'Czy lalka jest na stanie?');
  assert.ok(!w.includes('anna@example.com') && !w.includes('600100200'));
});

// Strażnik zasady usera (2026-11-29): odczyt poczty NIE MA wpływu na skrzynki na serwerze (Zenbox) — żadnych flag
// „przeczytane”, przeniesień, kasowania ani dopisywania. Skrzynki otwieramy przez EXAMINE (readOnly), treść
// pobieramy przez BODY.PEEK (imapflow robi to sam przy `source`). Ten test pilnuje, żeby nikt tego nie zmienił.
test('synchronizacja poczty: tylko odczyt — żadnych metod zmieniających skrzynkę, każda blokada readOnly', () => {
  const fs = require('fs');
  const zrodlo = fs.readFileSync(require.resolve('../obsluga/sync-poczta.js'), 'utf8');
  for (const zakazane of ['messageFlagsAdd', 'messageFlagsSet', 'messageFlagsRemove', 'setFlagColor', 'messageMove', 'messageCopy',
    'messageDelete', 'append(', 'mailboxCreate', 'mailboxDelete', 'mailboxRename', 'mailboxSubscribe', 'mailboxOpen(', 'idle(']) {
    assert.ok(!zrodlo.includes(zakazane), `zakazane w sync-poczta.js: ${zakazane}`);
  }
  const blokady = zrodlo.match(/getMailboxLock\([^)]*\)/g) || [];
  assert.ok(blokady.length >= 1, 'jest blokada skrzynki');
  for (const b of blokady) assert.match(b, /readOnly:\s*true/, `blokada bez readOnly: ${b}`);
});

test('Kurierzy: powiadomienia z próby to automaty, konsultanci zostają ludźmi', () => {
  const auto = ['kurierdpd2@dpd.com.pl', 'info@paczkomaty.pl', 'pl.no.reply@dhl.com', 'efaktura.dhlecommerce@dhl.com',
    'przesylki.miedzynarodowe.biz@dhl.com', 'informacja@poczta-polska.pl', 'pldomestic@fedex.com', 'obsluga.platnosci@inpost.pl'];
  for (const a of auto) assert.strictEqual(p.klasyfikuj({ od: a, do: [INFO], temat: 'x' }).automat, true, a);
  for (const a of ['kontakt-cc@dpd.com.pl', 'm.zygmuntowicz@inpost.pl', 'izabelakrzywdzinska@dhl.com']) {
    assert.strictEqual(p.klasyfikuj({ od: a, do: [INFO], temat: 'RE: przesyłka' }).automat, false, a);
  }
});

test('HTML na tekst: bez znaczników i stylów, z encjami i podziałem linii', () => {
  const t = p.htmlNaTekst('<html><head><style>p{color:red}</style></head><body><p>Kod&nbsp;odbioru:<br>123&amp;456</p><div>Tw&#243;j paczkomat</div></body></html>');
  assert.strictEqual(t, 'Kod odbioru:\n123&456\nTwój paczkomat');
});

test('Fenom: temat z encjami HTML — błędy synchronizacji i mapowania to automaty, prawdziwe pytanie nie', () => {
  assert.strictEqual(p.klasyfikuj({ od: INFO, do: [INFO], temat: 'Pytanie klienta: B&#x142;&#x105;d synchronizacji allegro' }).automat, true);
  assert.strictEqual(p.klasyfikuj({ od: INFO, do: [INFO], temat: 'Pytanie klienta: B&#x142;&#x105;d mapowania dostawy allegro' }).automat, true);
  const k = p.klasyfikuj({ od: INFO, do: [INFO], temat: 'Pytanie klienta: ZESTAW STRA&#x17B;AKA Z PSIKAWK&#x104;' });
  assert.deepStrictEqual([k.kanal, k.automat], ['sklep', false]);
  assert.strictEqual(p.dekodujEncje('STRA&#x17B;AKA &amp; PSIKAWK&#x104;'), 'STRAŻAKA & PSIKAWKĄ');
});

test('Amazon: zamówienie z SP-API bez adresu i danych kupującego, z oknem dostawy i prośbą o anulowanie', () => {
  const az = require('../obsluga/amazon-zamowienia');
  const w = az.wierszZamowienia({
    AmazonOrderId: '403-1234567-7654321', OrderStatus: 'Shipped', MarketplaceId: 'A1805IZSGTT6HS', ShipServiceLevel: 'MFN Std',
    PurchaseDate: '2026-11-23T11:45:49Z', LatestShipDate: '2026-11-24T22:59:59Z', EarliestDeliveryDate: '2026-11-26T23:00:00Z', LatestDeliveryDate: '2026-11-30T22:59:59Z',
    OrderTotal: { Amount: '31.97', CurrencyCode: 'EUR' },
    ShippingAddress: { Name: 'Jan Tajny', AddressLine1: 'Ulica 1', City: 'Amsterdam', Phone: '+31600' }, BuyerInfo: { BuyerEmail: 'x@marketplace.amazon.nl', BuyerName: 'Jan Tajny' },
  }, [{ SellerSKU: 'HWH123', ASIN: 'B0X', Title: 'Hot Wheels', QuantityOrdered: 1, QuantityShipped: 1, ItemPrice: { Amount: '31.97', CurrencyCode: 'EUR' },
    BuyerRequestedCancel: { IsBuyerRequestedCancel: 'true', BuyerCancelReason: 'x' }, BuyerInfo: { GiftMessageText: 'tajne' } }]);
  assert.strictEqual(w.rynek, 'amazon-NL');
  assert.strictEqual(w.kwota, 31.97);
  assert.strictEqual(w.dostawa_do, '2026-11-30T22:59:59Z');
  assert.strictEqual(JSON.parse(w.pozycje)[0].anulowanie_klienta, true);
  const tekst = JSON.stringify(w);
  for (const z of ['Jan Tajny', 'Ulica', 'Amsterdam', '+31600', 'x@marketplace', 'tajne']) assert.ok(!tekst.includes(z), z);
  assert.strictEqual(az.trzebaPobrac({ status: 'Shipped', pobrano: '2026-11-01 10:00:00' }), false);
  assert.strictEqual(az.trzebaPobrac({ status: 'Unshipped', pobrano: '2026-11-01 10:00:00' }, Date.parse('2026-11-01T11:00:00Z')), true);
  assert.strictEqual(az.trzebaPobrac(null), true);
});

test('foldery poczty: INBOX, Wysłane i Junk — z Junk tylko kanały platform i formularz sklepu', async () => {
  const sp = require('../obsluga/sync-poczta');
  const klient = { list: async () => [{ path: 'INBOX' }, { path: 'Sent', specialUse: '\\Sent' }, { path: 'Junk', specialUse: '\\Junk' }, { path: 'Trash', specialUse: '\\Trash' }] };
  assert.deepStrictEqual(await sp._folderySkrzynki(klient), [{ path: 'INBOX' }, { path: 'Sent' }, { path: 'Junk', tylkoPlatformy: true }]);
  assert.ok(sp.KANALY_Z_JUNK.has('amazon') && sp.KANALY_Z_JUNK.has('sklep'));
  assert.ok(!sp.KANALY_Z_JUNK.has('mail') && !sp.KANALY_Z_JUNK.has('emag'));
});
