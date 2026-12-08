'use strict';

const test = require('node:test');
const assert = require('node:assert');

const M = require('../services/zwroty-allegro-model');

// Kształty z produkcji 08.12 (zwrot 073G/2026, allegro-cz, dwie pozycje; dane kupującego usunięte).
const ZWROT_CZ = {
  id: '1f162098-4ab8-4aee-9a92-517498345080',
  referenceNumber: '073G/2026',
  orderId: 'e9af46b0-d362-11f1-92e3-8537d14ce4d7',
  marketplaceId: 'allegro-cz',
  status: 'COMMISSION_REFUNDED',
  createdAt: '2026-11-09T17:53:26.387Z',
  items: [
    { offerId: '17192293737', quantity: 1, name: 'DC BATMAN AUTO', price: { amount: '608', currency: 'CZK' }, reason: { type: 'NONE', userComment: '' } },
    { offerId: '9733350438', quantity: 1, name: 'NERF PISTOLET COMMANDER', price: { amount: '346', currency: 'CZK' }, reason: { type: 'DAMAGED', userComment: ' rozbity ' } },
  ],
  refund: null,
  rejection: null,
  parcels: [{ waybill: '20953096209', transportingWaybill: null, carrierId: 'ZIGZAG', transportingCarrierId: null }],
};
const ZAM_CZ = {
  id: 'e9af46b0-d362-11f1-92e3-8537d14ce4d7',
  payment: { id: '2cea1faa-d363-11f1-98db-7be640fd41fa', type: 'ONLINE', provider: 'AF', paidAmount: { amount: '954.00', currency: 'CZK' } },
  delivery: { cost: { amount: '0.00', currency: 'CZK' } },
  summary: { totalToPay: { amount: '954.00', currency: 'CZK' } },
  lineItems: [
    { id: 'li-1', offer: { id: '17192293737', external: { id: 'SPIN6071202' } }, quantity: 1, price: { amount: '608.00', currency: 'CZK' } },
    { id: 'li-2', offer: { id: '9733350438', external: { id: 'NERE9485' } }, quantity: 1, price: { amount: '346.00', currency: 'CZK' } },
  ],
};
const FS_POZ = [
  { ob_id: 11, tw_id: 501, symbol: 'SPIN6071202', nazwa: 'Batmobile', tw_rodzaj: 1, lp: 1, ilosc: 1, cena_waluta: 608, skorygowano: 0 },
  { ob_id: 12, tw_id: 502, symbol: 'NERE9485', nazwa: 'Nerf RD-6', tw_rodzaj: 1, lp: 2, ilosc: 1, cena_waluta: 346, skorygowano: 0 },
];
const GT = { fs: { id: 900, numer: 'FS 1/K4/2026', waluta: 'CZK', karta_id: 22, karta_nazwa: 'Ekajtek-CZK-Allegro-Finance' }, pozycje: FS_POZ, kfs: [] };

test('kod ze skanu: dosłownie i bez znaków spoza A-Z0-9', () => {
  assert.deepStrictEqual(M.kandydaciKodu(' a006g9eii1 '), ['A006G9EII1']);
  assert.deepStrictEqual(M.kandydaciKodu('6800 1234-5678'), ['6800 1234-5678', '680012345678']);
  assert.deepStrictEqual(M.kandydaciKodu(''), []);
  assert.deepStrictEqual(M.kandydaciKodu('AB'), []);   // za krótkie, żeby pytać Allegro
});

test('kod DPD z etykiety (28 znaków) daje też sam numer paczki', () => {
  const k = M.kandydaciKodu('%006410013204300123456789327');
  assert.ok(k.includes('13204300123456'), k.join(','));
});

test('numer zwrotu rozpoznajemy po kształcie', () => {
  assert.strictEqual(M.wygladaNaNumerZwrotu('5090/2026'), true);
  assert.strictEqual(M.wygladaNaNumerZwrotu('073g/2026'), true);
  assert.strictEqual(M.wygladaNaNumerZwrotu('A006G9EII1'), false);
});

test('pozycje zwrotu dopasowane do FS po symbolu z sygnatury oferty', () => {
  const p = M.dopasujPozycje(ZWROT_CZ.items, ZAM_CZ.lineItems, FS_POZ);
  assert.deepStrictEqual(p.map((x) => [x.sku, x.fs?.tw_id, x.dopasowanie]), [['SPIN6071202', 501, 'symbol'], ['NERE9485', 502, 'symbol']]);
  assert.strictEqual(p[1].komentarz, 'rozbity');
  assert.strictEqual(p[1].do_obejrzenia, true);
  assert.strictEqual(p[0].do_obejrzenia, false);
});

test('SKU z końcówką -<cyfry> pasuje do towaru bez końcówki', () => {
  const li = [{ id: 'a', offer: { id: '1', external: { id: 'NER0314-2' } }, quantity: 1, price: { amount: '10', currency: 'PLN' } }];
  const fs = [{ ob_id: 1, tw_id: 7, symbol: 'NER0314', tw_rodzaj: 1, ilosc: 1, cena_waluta: 99 }];
  const [p] = M.dopasujPozycje([{ offerId: '1', quantity: 1 }], li, fs);
  assert.strictEqual(p.dopasowanie, 'sufiks');
  assert.strictEqual(p.fs.tw_id, 7);
});

test('bez symbolu: jedyna pozycja FS z tą ceną, transport pomijany', () => {
  const li = [{ id: 'a', offer: { id: '1', external: null }, quantity: 1, price: { amount: '36.87', currency: 'PLN' } }];
  const fs = [
    { ob_id: 1, tw_id: 7, symbol: 'A', tw_rodzaj: 1, ilosc: 1, cena_waluta: 39.97 },
    { ob_id: 2, tw_id: 8, symbol: 'B', tw_rodzaj: 1, ilosc: 1, cena_waluta: 36.87 },
    { ob_id: 3, tw_id: 29843, symbol: 'TRANSPORT', tw_rodzaj: 2, ilosc: 1, cena_waluta: 36.87 },
  ];
  const [p] = M.dopasujPozycje([{ offerId: '1', quantity: 1 }], li, fs);
  assert.strictEqual(p.dopasowanie, 'cena');
  assert.strictEqual(p.fs.tw_id, 8);
});

test('dwie pozycje z tą samą ceną bez symbolu — nie zgadujemy', () => {
  const li = [{ id: 'a', offer: { id: '1' }, quantity: 1, price: { amount: '10', currency: 'PLN' } }];
  const fs = [
    { ob_id: 1, tw_id: 7, symbol: 'A', tw_rodzaj: 1, ilosc: 1, cena_waluta: 10 },
    { ob_id: 2, tw_id: 8, symbol: 'B', tw_rodzaj: 1, ilosc: 1, cena_waluta: 10 },
  ];
  const [p] = M.dopasujPozycje([{ offerId: '1', quantity: 1 }], li, fs);
  assert.strictEqual(p.fs, null);
});

test('ta sama pozycja FS nie jest dopasowana dwa razy', () => {
  const li = [
    { id: 'a', offer: { id: '1', external: { id: 'X' } }, quantity: 1, price: { amount: '5', currency: 'PLN' } },
    { id: 'b', offer: { id: '2', external: { id: 'X' } }, quantity: 1, price: { amount: '5', currency: 'PLN' } },
  ];
  const fs = [{ ob_id: 1, tw_id: 7, symbol: 'X', tw_rodzaj: 1, ilosc: 1, cena_waluta: 5 }];
  const p = M.dopasujPozycje([{ offerId: '1', quantity: 1 }, { offerId: '2', quantity: 1 }], li, fs);
  assert.strictEqual(p[0].fs.ob_id, 1);
  assert.strictEqual(p[1].fs, null);
});

test('kwota = cena z zamówienia × sztuki; cały zwrot zaznaczony', () => {
  const p = M.dopasujPozycje(ZWROT_CZ.items, ZAM_CZ.lineItems, FS_POZ);
  const k = M.kwotyZwrotu(p, ZAM_CZ);
  assert.deepStrictEqual(k, { towary: 954, dostawa: 0, caly: true, waluta: 'CZK', zaplacono: 954 });
});

test('częściowy zwrot nie jest „cały”', () => {
  const p = M.dopasujPozycje([ZWROT_CZ.items[0]], ZAM_CZ.lineItems, FS_POZ);
  const k = M.kwotyZwrotu(p, { ...ZAM_CZ, delivery: { cost: { amount: '12.99', currency: 'CZK' } } });
  assert.strictEqual(k.caly, false);
  assert.strictEqual(k.towary, 608);
  assert.strictEqual(k.dostawa, 12.99);
});

test('KFS na całe zamówienie: bez listy pozycji „już skorygowana”, kwota z przecinkiem', () => {
  const poz = FS_POZ.map((p) => ({ ...p, skorygowano: 1 }));
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_CZ, zamowienie: ZAM_CZ,
    refunds: [{ id: 'r', status: 'SUCCESS', totalValue: { amount: '954.00', currency: 'CZK' } }],
    gt: { ...GT, pozycje: poz, kfs: [{ numer: 'KFS 3910/K4/2026' }] } });
  assert.deepStrictEqual(k.ostrzezenia.map((o) => o.kod), ['zwrocono', 'kfs']);
  assert.strictEqual(k.ostrzezenia[0].tekst, 'Wpłata już zwrócona: 954,00 CZK.');
});

test('zwroty wpłat: liczą się udane i w toku, anulowane nie', () => {
  const w = M.zwrotyWplat([
    { id: '1', status: 'SUCCESS', totalValue: { amount: '50.00', currency: 'PLN' } },
    { id: '2', status: 'CANCELED', totalValue: { amount: '30.00', currency: 'PLN' } },
    { id: '3', status: 'IN_PROGRESS', totalValue: { amount: '4.50', currency: 'PLN' }, delivery: { value: {} } },
  ]);
  assert.strictEqual(w.suma, 54.5);
  assert.strictEqual(w.lista[2].z_dostawa, true);
});

test('oczekiwana karta z konta, waluty i operatora płatności', () => {
  assert.strictEqual(M.oczekiwanaKarta('EKAJTEK', 'PLN', 'AF'), 'Ekajtek-PLN-Allegro-Finance');
  assert.strictEqual(M.oczekiwanaKarta('NATROPIE', 'EUR', 'PAYU'), 'Natropie-EURO-Allegro-PayU');
  assert.strictEqual(M.oczekiwanaKarta('NATROPIE', 'HUF', 'XYZ'), null);
});

test('karta zwrotu: czysto, gdy FS jest, kwota zgodna, nic nie zwrócone', () => {
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_CZ, zamowienie: ZAM_CZ, refunds: [], gt: GT });
  assert.strictEqual(k.rynek, 'CZ');
  assert.strictEqual(k.fs.numer, 'FS 1/K4/2026');
  assert.strictEqual(k.karta_oczekiwana, 'Ekajtek-CZK-Allegro-Finance');
  assert.deepStrictEqual(k.ostrzezenia, []);
  assert.strictEqual(k.stan, 'obsluzony');   // status COMMISSION_REFUNDED
  const czeka = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'DELIVERED' }, zamowienie: ZAM_CZ, refunds: [], gt: GT });
  assert.strictEqual(czeka.stan, 'gotowy');
  const wDrodze = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'IN_TRANSIT' }, zamowienie: ZAM_CZ, refunds: [], gt: GT });
  assert.strictEqual(wDrodze.stan, 'do_wyjasnienia');
  assert.deepStrictEqual(k.paczki, [{ list: '20953096209', list_przewoznika: null, przewoznik: 'ZIGZAG' }]);
});

test('karta zwrotu: zwrot wpłaty i KFS już są, karta na FS inna niż z zamówienia', () => {
  const gt = { ...GT, fs: { ...GT.fs, karta_nazwa: 'Natropie-CZK-Allegro-Finance' }, kfs: [{ numer: 'KFS 4/K4/2026' }] };
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_CZ, zamowienie: ZAM_CZ,
    refunds: [{ id: 'r', status: 'SUCCESS', totalValue: { amount: '954.00', currency: 'CZK' } }], gt });
  assert.deepStrictEqual(k.ostrzezenia.map((o) => o.kod).sort(), ['karta', 'kfs', 'zwrocono']);
});

test('karta zwrotu: GT padnięte = „nie wiem”, a nie „brak FS”', () => {
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_CZ, zamowienie: ZAM_CZ, refunds: [], gt: null });
  assert.deepStrictEqual(k.ostrzezenia.map((o) => o.kod), ['gt']);
  assert.strictEqual(k.gt_ok, false);
  assert.strictEqual(k.kfs, null);
});

test('karta zwrotu: brak FS i pozycja już skorygowana', () => {
  const brak = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_CZ, zamowienie: ZAM_CZ, refunds: [], gt: { fs: null, pozycje: [], kfs: [] } });
  assert.deepStrictEqual(brak.ostrzezenia.map((o) => o.kod), ['brak_fs']);
  const poz = FS_POZ.map((p, i) => (i === 0 ? { ...p, skorygowano: 1 } : p));
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_CZ, zamowienie: ZAM_CZ, refunds: [], gt: { ...GT, pozycje: poz } });
  assert.deepStrictEqual(k.ostrzezenia.map((o) => o.kod), ['pozycja_skorygowana']);
});

test('KFS bez zwrotu wpłaty przy płatności online = do wyjaśnienia, nie obsłużony (G5RP/2026)', () => {
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'DELIVERED' }, zamowienie: ZAM_CZ, refunds: [],
    gt: { ...GT, kfs: [{ numer: 'KFS 4370/K4/2026' }] } });
  assert.strictEqual(k.stan, 'do_wyjasnienia');
  assert.ok(k.ostrzezenia.some((o) => o.kod === 'kfs_bez_zwrotu'));
});

test('KFS przy pobraniu = obsłużony (zwrot przelewem, Allegro go nie zna)', () => {
  const zam = { ...ZAM_CZ, payment: { id: 'p', type: 'CASH_ON_DELIVERY', provider: null } };
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'DELIVERED' }, zamowienie: zam, refunds: [],
    gt: { ...GT, kfs: [{ numer: 'KFS 4392/K4/2026' }] } });
  assert.strictEqual(k.stan, 'obsluzony');
  assert.ok(!k.ostrzezenia.some((o) => o.kod === 'kfs_bez_zwrotu'));
});

test('Allegro nie odpowiedziało o zwroty wpłat = „nie wiem”, bez alarmu KFS bez zwrotu', () => {
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'DELIVERED' }, zamowienie: ZAM_CZ, refunds: null,
    gt: { ...GT, kfs: [{ numer: 'KFS 1/K4/2026' }] } });
  assert.ok(k.ostrzezenia.some((o) => o.kod === 'wplaty'));
  assert.ok(!k.ostrzezenia.some((o) => o.kod === 'kfs_bez_zwrotu'));
});

test('skrót do listy: bez danych kupującego', () => {
  const s = M.skrotZwrotu('NATROPIE', { ...ZWROT_CZ, buyer: { login: 'kto', email: 'a@b' } });
  assert.strictEqual(JSON.stringify(s).includes('a@b'), false);
  assert.strictEqual(s.przewoznik, 'ZIGZAG');
  assert.strictEqual(s.pozycje.length, 2);
});
