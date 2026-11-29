'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { trescPlatformy } = require('../obsluga/szablony-model');

// Kształty z produkcji 2026-11-29 (numery i identyfikatory zmyślone).
const STOPKA_AMAZON = `Cet e-mail a-t-il été utile ? https://sellercentral.amazon.fr/gp/satisfaction/survey-form.html?ie=UTF8

Résoudre le cas https://sellercentral.amazon.fr/messaging/no-response-needed?t=X

Signaler une activité suspecte https://sellercentral.amazon.fr/messaging/inbox?fi=caseId

--------------------------

Droits d'auteur 2026 Amazon, Inc. ou ses filiales. Tous droits réservés. Amazon EU S.à r.l.<br />
38 avenue John F. Kennedy, L-1855<br />

Important : Lorsque vous répondez à ce message, Amazon.fr remplace votre adresse électronique…

SPC-EUAmazon-1196270366155093`;

test('Amazon: zostaje tekst między „Message:” a „Fin du message”, produkt osobno', () => {
  const t = `Vous avez recu un message.

# 408-0000000-0000000:
1 / Transformers Toys Retro G1 Optimus Prime Toy 6.2-Inch [ASIN: B0DHH2C5MK] 

------------- Message:  -------------

Hi, have you heard anything ?

------------- Fin du message -------------

${STOPKA_AMAZON}`;
  const w = trescPlatformy('amazon', t);
  assert.strictEqual(w.tekst, 'Hi, have you heard anything ?');
  assert.deepStrictEqual(w.produkty, ['Transformers Toys Retro G1 Optimus Prime Toy 6.2-Inch']);
});

test('Amazon: inne języki znaczników (DE, NL, PL, IT, ES) i wiadomość obsługi Amazona zostaje cała', () => {
  for (const [start, koniec] of [['Message:', 'End message'], ['Bericht:', 'Einde van bericht'], ['Wiadomość:', 'Koniec wiadomości'],
    ['Messaggio:', 'Fine messaggio'], ['Message:', 'Finalizar mensaje']]) {
    const t = `X\n\n------------- ${start}  -------------\n\nTreść klienta\ndruga linia\n\n------------- ${koniec} -------------\n\nCzy ten e-mail był pomocny? https://sellercentral.amazon.pl/x`;
    assert.strictEqual(trescPlatformy('amazon', t).tekst, 'Treść klienta\ndruga linia', start);
  }
  const cs = `Ha recibido un mensaje.\n\n------------- Message:  -------------\n\nDear Amazon Seller,\n\nReason for contact: Por favor no canceles\n\nThanks,\nAmazon Customer Service\n\n------------- Finalizar mensaje -------------\n\n${STOPKA_AMAZON}`;
  assert.match(trescPlatformy('amazon', cs).tekst, /^Dear Amazon Seller,[\s\S]*no canceles[\s\S]*Amazon Customer Service$/);
});

test('Amazon bez znaczników: zdejmuje nagłówek i wszystko od linku Seller Central', () => {
  const t = `You have received a message.\n\n# 305-0000000-0000000:\n1 / Klocki [ASIN: B0DQVT49GJ]\n\nGdzie paczka?\n\n${STOPKA_AMAZON}`;
  assert.strictEqual(trescPlatformy('amazon', t).tekst, 'Gdzie paczka?');
});

test('Kaufland: oryginał zamiast tłumaczenia Kauflanda, encje zdekodowane, bez stopki', () => {
  const t = `Kaufland Online Marketplace

-------------------------------

        Message from the buyer regarding your order

---
This e-mail has been automatically translated
---
Hello,

I received an email from Hermes saying that I have to pay customs duties, otherwise the &#34;goods&#34; won&#39;t be delivered.

---

---
Original E-mail
---
Guten Tag,

ich bekomme eine Hermes-Mail, dass ich Zoll bezahlen soll, sonst wird die &#39;Ware nicht zugestellt.

*Privacy Notice: To protect your identity, your e-mail address will be replaced…

-------------------------------

Kaufland Marketplace GmbH`;
  assert.strictEqual(trescPlatformy('kaufland', t).tekst, "Guten Tag,\n\nich bekomme eine Hermes-Mail, dass ich Zoll bezahlen soll, sonst wird die 'Ware nicht zugestellt.");
  const bez = `Kaufland Online Marketplace\n\n-------------------------------\n\n Message from the buyer regarding your order\n\n---\nWo ist mein Paket?\n\n*Privacy Notice: …\n\n-------------------------------\n\nKaufland Marketplace GmbH`;
  assert.strictEqual(trescPlatformy('kaufland', bez).tekst, 'Wo ist mein Paket?');
});

test('Empik: temat + treść, produkty z „Nazwa produktu”, bez stopki', () => {
  const t = `Dzień dobry Poszukiwacze Frajdy,

otrzymałeś wiadomość dotyczącą zamówienia numer 40100000000000 .

Status zamówienia: Otrzymano

Nazwa produktu: Bierki Alexander Klasyczna

Cena produktu: 8,99 zł

Nazwa produktu: HASBRO NERF Wyrzutnia Minecraft

Temat: Problem z otrzymanym przedmiotem

Dostałam tylko 1 sztukę, proszę o weryfikację.

Pamiętaj, że odpowiedzi na zadawane pytania oraz czas w jakim to
robisz budują zaufanie wśród Klientów.

Empik S.A. ul. Marszałkowska 104/122`;
  const w = trescPlatformy('empik', t);
  assert.strictEqual(w.tekst, 'Temat: Problem z otrzymanym przedmiotem\n\nDostałam tylko 1 sztukę, proszę o weryfikację.');
  assert.deepStrictEqual(w.produkty, ['Bierki Alexander Klasyczna', 'HASBRO NERF Wyrzutnia Minecraft']);
});

test('Media Expert: łamana nazwa produktu sklejona, obrazki i kropki wycięte, bez stopki TERG', () => {
  const t = `Dzień dobry Poszukiwacze Frajdy,

Otrzymałeś wiadomość na dotyczącą zamówienia numer 19600000000-A.
Status zamówienia: Otrzymano

Nazwa przedmiotu: Wojownicze Żółwie Ninja Zestaw Figurek 4pak Rocksteady,
Donatellom Raphael, Superfly 83322
Stan przedmiotu: Nowy
Cena przedmiotu: 22,99 zł

------
Temat: Zarejestrowano zgłoszenie zwrotu

 

[https://res.cloudinary.com/enpzero/image/upload/v1/logo_mail.png]
.

Dzień dobry,
Klient zgłosił wolę odstąpienia od umowy.

. .

Potwierdź jego przyjęcie lub odrzucenie w panelu.

Jeżeli chcesz dowiedzieć się, jak przetwarzamy Twoje dane osobowe w związku z
korespondencją e-mail, odwiedź naszą stronę.

TERG Spółka Akcyjna, ul. Za Dworcem 1D

-----

Pamiętaj, że Twoje odpowiedzi na pytania służą także budowaniu zaufania`;
  const w = trescPlatformy('mediaexpert', t);
  assert.strictEqual(w.tekst, 'Temat: Zarejestrowano zgłoszenie zwrotu\n\nDzień dobry,\nKlient zgłosił wolę odstąpienia od umowy.\n\nPotwierdź jego przyjęcie lub odrzucenie w panelu.');
  assert.deepStrictEqual(w.produkty, ['Wojownicze Żółwie Ninja Zestaw Figurek 4pak Rocksteady, Donatellom Raphael, Superfly 83322']);
});

test('Nieznany kanał albo nic nie zostało = tekst bez zmian', () => {
  assert.strictEqual(trescPlatformy('mail', 'Dzień dobry, pytanie').tekst, 'Dzień dobry, pytanie');
  assert.strictEqual(trescPlatformy('amazon', '------------- Message: -------------\n\n------------- End message -------------').tekst,
    '------------- Message: -------------\n\n------------- End message -------------');
  assert.strictEqual(trescPlatformy('amazon', null).tekst, '');
});
