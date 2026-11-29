'use strict';

const test = require('node:test');
const assert = require('node:assert');

const m = require('../obsluga/sellasist-model');

test('wiersz z Sellasist: numer listu, faktura, przewoźnik, numer z platformy — bez danych osobowych', () => {
  const w = m.wierszSellasist({
    id: 9101, date: '2026-11-20 10:00:00', status: { name: 'Gotowe do wysłania' }, shipment: { name: 'DHL DE Connect' },
    tracking_number: 'JJD000390007882134567890123', document_number: 'FS 135891/K4/2026',
    external_data: { external_id: '028-1234567-7654321', external_type: 'amazon', external_email: 'x@marketplace.amazon.de' },
    shipment_address: { name: 'Jan', surname: 'Tajny', street: 'Ulica 1', phone: '600' }, bill_address: { company_nip: '123' }, email: 'jan@x.pl',
  });
  assert.deepStrictEqual(w, { id: 9101, zewn_id: '028-1234567-7654321', zewn_typ: 'amazon', status: 'Gotowe do wysłania',
    przewoznik: 'DHL DE Connect', numer_listu: 'JJD000390007882134567890123', faktura: 'FS 135891/K4/2026', data: '2026-11-20 10:00:00' });
  const tekst = JSON.stringify(w);
  for (const z of ['Tajny', 'Ulica', 'jan@x.pl', 'x@marketplace', '"600"', 'company_nip', 'shipment_address']) assert.ok(!tekst.includes(z), z);
  assert.strictEqual(m.wierszSellasist({ id: 1, tracking_number: '' }).numer_listu, null);
});

test('dopasowanie numeru: dokładne, z sufiksem Mirakl „-A”, bez fałszywych trafień', () => {
  assert.strictEqual(m.pasujeNumer('028-1234567-7654321', '028-1234567-7654321'), true);
  assert.strictEqual(m.pasujeNumer('18362773729-A', '18362773729'), true);
  assert.strictEqual(m.pasujeNumer('40102437431933', '40102437431933-A'), true);
  assert.strictEqual(m.pasujeNumer('40102437431933', '401024374319330'), false);
  assert.strictEqual(m.pasujeNumer(null, 'x'), false);
});

test('link do śledzenia: DHL / DPD / InPost; nieznany przewoźnik = brak linku', () => {
  assert.match(m.linkSledzenia('DHL DE Connect', 'JJD0001'), /dhl\.com.*tracking-id=JJD0001/);
  assert.match(m.linkSledzenia('DPD dostawa na adres UMOWA', '123'), /dpd\.com\.pl.*p1=123/);
  assert.match(m.linkSledzenia('Paczkomaty InPost', '6209'), /inpost\.pl.*number=6209/);
  assert.strictEqual(m.linkSledzenia('Paxy Rumunia', 'X1'), null);
  assert.strictEqual(m.linkSledzenia('DHL', null), null);
});

test('plik faktury: tylko poprawny numer daje końcówkę nazwy; nic z niezweryfikowanego tekstu', () => {
  assert.strictEqual(m.koncowkaPlikuFaktury('FS 135891/K4/2026'), '_FS_135891_K4_2026.pdf');
  assert.strictEqual(m.koncowkaPlikuFaktury('fs 1/k4/2026'), '_FS_1_K4_2026.pdf');
  for (const zly of ['FS 1/../2026', '../../etc/passwd', 'FS 135891/K4/2026/..', 'FS 1/K4/26', '', null]) assert.strictEqual(m.koncowkaPlikuFaktury(zly), null, String(zly));
});

test('odświeżanie: tylko bez numeru listu albo faktury, świeże i dawno nie sprawdzane', () => {
  const teraz = Date.parse('2026-11-29T12:00:00Z');
  assert.strictEqual(m.trzebaOdswiezyc({ numer_listu: 'X', faktura: 'FS 1/K4/2026', data: '2026-11-28 10:00:00', pobrano: '2026-11-28 10:00:00' }, teraz), false);
  assert.strictEqual(m.trzebaOdswiezyc({ numer_listu: null, faktura: null, data: '2026-11-28 10:00:00', pobrano: '2026-11-29 11:00:00' }, teraz), true);
  assert.strictEqual(m.trzebaOdswiezyc({ numer_listu: null, faktura: null, data: '2026-11-28 10:00:00', pobrano: '2026-11-29 11:50:00' }, teraz), false);
  assert.strictEqual(m.trzebaOdswiezyc({ numer_listu: null, faktura: null, data: '2026-10-01 10:00:00', pobrano: '2026-11-01 10:00:00' }, teraz), false);
});
