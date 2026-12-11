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

// --- przycisk „Zwróć pieniądze i wystaw KFS” (planObslugi) ---------------------------------------------

const ZAM_PL = {
  id: 'zam-1',
  payment: { id: 'pay-1', type: 'ONLINE', provider: 'AF', paidAmount: { amount: '110.94', currency: 'PLN' } },
  delivery: { cost: { amount: '10.95', currency: 'PLN' } },
  lineItems: [
    { id: 'li-a', offer: { id: '11', external: { id: 'TEF82458' } }, quantity: 1, price: { amount: '99.99', currency: 'PLN' } },
  ],
};
const ZWROT_PL = {
  id: 'zw-1', referenceNumber: '5090/2026', orderId: 'zam-1', marketplaceId: 'allegro-pl', status: 'DELIVERED',
  items: [{ offerId: '11', quantity: 1, name: 'TEFAL', price: { amount: '99.99', currency: 'PLN' }, reason: { type: 'DONT_LIKE_IT', userComment: '' } }],
  parcels: [{ waybill: 'A006G9EII1', carrierId: 'ALLEGRO' }],
};
const GT_PL = {
  fs: { id: 7041969, numer: 'FS 128276/K4/2026', waluta: 'PLN', karta_id: 7, karta_nazwa: 'Ekajtek-PLN-Allegro-Finance' },
  pozycje: [
    { ob_id: 1, tw_id: 85813, symbol: 'TEF82458', nazwa: 'Tefal', tw_rodzaj: 1, lp: 1, ilosc: 1, cena_waluta: 99.99, skorygowano: 0 },
    { ob_id: 2, tw_id: 29843, symbol: 'TRANSPORT', nazwa: 'Transport', tw_rodzaj: 2, lp: 2, ilosc: 1, cena_waluta: 10.95, skorygowano: 0 },
  ],
  kfs: [],
};
const kartaPl = (zmiany = {}) => M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_PL, zamowienie: ZAM_PL, refunds: [], gt: GT_PL, ...zmiany });

test('plan: czysty zwrot PLN — zwrot wpłaty pozycji, wniosek o prowizję, KFS z kartą z FS i przyczyną 8', () => {
  const k = kartaPl();
  assert.strictEqual(k.stan, 'gotowy');
  assert.deepStrictEqual(k.fs_dostawa, { tw_id: 29843, lp: 2, ilosc: 1, cena_waluta: 10.95, skorygowano: 0 });
  const p = M.planObslugi(k);
  assert.strictEqual(p.mozna, true, p.powody.join(';'));
  assert.strictEqual(p.kwota, 99.99);
  assert.deepStrictEqual(p.refund, { payment: { id: 'pay-1' }, order: { id: 'zam-1' }, reason: 'REFUND',
    lineItems: [{ id: 'li-a', type: 'QUANTITY', quantity: 1 }] });
  assert.deepStrictEqual(p.claims, [{ lineItem: { id: 'li-a' }, quantity: 1 }]);
  assert.deepStrictEqual(p.kfs, { fs_id: 7041969, przyczyna_id: 8, platnosc_karta_id: 7, platnosc_karta_kwota: 99.99,
    pozycje: [{ tw_id: 85813, lp: 1, ilosc_po: 0, przyczyna_id: 8 }] });
});

test('plan: z dostawą przy zwrocie całego zamówienia — delivery w zwrocie i TRANSPORT do 0 w KFS', () => {
  const p = M.planObslugi(kartaPl(), { zDostawa: true });
  assert.strictEqual(p.mozna, true, p.powody.join(';'));
  assert.strictEqual(p.kwota, 110.94);
  assert.deepStrictEqual(p.refund.delivery, { value: { amount: '10.95', currency: 'PLN' } });
  assert.deepStrictEqual(p.kfs.pozycje[1], { tw_id: 29843, lp: 2, ilosc_po: 0, przyczyna_id: 8 });
  assert.strictEqual(p.kfs.platnosc_karta_kwota, 110.94);
});

test('plan: dostawa przy zwrocie częściowym — odmowa', () => {
  const zam = { ...ZAM_PL, lineItems: [{ ...ZAM_PL.lineItems[0], quantity: 2 }] };
  const gt = { ...GT_PL, pozycje: GT_PL.pozycje.map((x) => (x.lp === 1 ? { ...x, ilosc: 2 } : x)) };
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_PL, zamowienie: zam, refunds: [], gt });
  assert.strictEqual(M.planObslugi(k).mozna, true);
  assert.strictEqual(M.planObslugi(k).kfs.pozycje[0].ilosc_po, 1);
  const zD = M.planObslugi(k, { zDostawa: true });
  assert.strictEqual(zD.mozna, false);
  assert.match(zD.powody.join(' '), /całego zamówienia/);
});

test('plan: waluta obca, uwagi, obsłużony, w drodze — bez przycisku', () => {
  assert.doesNotMatch(M.planObslugi(M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'DELIVERED' }, zamowienie: ZAM_CZ, refunds: [], gt: GT })).powody.join(' '), /Waluta/);
  const ron = kartaPl(); ron.kwoty = { ...ron.kwoty, waluta: 'RON' };
  assert.match(M.planObslugi(ron).powody.join(' '), /PLN, EUR, CZK i HUF/);
  assert.match(M.planObslugi(kartaPl({ gt: { ...GT_PL, kfs: [{ numer: 'KFS 1/K4/2026' }] } })).powody.join(' '), /KFS skorygowała 0/);
  assert.match(M.planObslugi(kartaPl({ refunds: [{ id: 'r', status: 'SUCCESS', totalValue: { amount: '99.99', currency: 'PLN' } }] })).powody.join(' '), /obsłużony/);
  assert.match(M.planObslugi(kartaPl({ zwrot: { ...ZWROT_PL, status: 'IN_TRANSIT' } })).powody.join(' '), /nie jest jeszcze u nas/);
  assert.match(M.planObslugi(kartaPl({ gt: { ...GT_PL, fs: { ...GT_PL.fs, karta_id: null } } })).powody.join(' '), /karta/);
});

// G5RP/2026 (08.12): biuro wystawiło KFS ręcznie, a zwrotu wpłaty w Allegro nie ma — przycisk robi sam zwrot.
const gtPoKfs = (wartosc, kfs = null) => ({ ...GT_PL,
  pozycje: GT_PL.pozycje.map((x) => (x.lp === 1 ? { ...x, skorygowano: 1 } : x)),
  kfs: kfs || [{ id: 555, numer: 'KFS 4370/K4/2026 ', data: '2026-12-07', wartosc_pln: wartosc }] });

test('plan „tylko zwrot”: ręczna KFS na kwotę zwrotu — zwrot + prowizja, bez nowej KFS', () => {
  const k = kartaPl({ gt: gtPoKfs(-99.99) });
  assert.strictEqual(k.stan, 'do_wyjasnienia');
  const p = M.planObslugi(k);
  assert.strictEqual(p.mozna, true, (p.powody || []).join(';'));
  assert.strictEqual(p.tryb, 'tylko_zwrot');
  assert.strictEqual(p.kfs, null);
  assert.deepStrictEqual(p.kfs_istniejaca, { id: 555, numer: 'KFS 4370/K4/2026', wartosc: 99.99, waluta: 'PLN' });
  assert.strictEqual(p.kwota, 99.99);
  assert.deepStrictEqual(p.claims, [{ lineItem: { id: 'li-a' }, quantity: 1 }]);
  assert.strictEqual(M.planObslugi(kartaPl()).tryb, 'pelny');
});

test('plan „tylko zwrot”: KFS na inną kwotę, dwie KFS, inne uwagi — bez przycisku', () => {
  const inna = M.planObslugi(kartaPl({ gt: gtPoKfs(-110.94) }));
  assert.strictEqual(inna.mozna, false);
  assert.match(inna.powody.join(' '), /110\.94 PLN.*99\.99.*zaznacz koszt dostawy/);
  // z dostawą kwota się zgadza
  const zD = M.planObslugi(kartaPl({ gt: { ...gtPoKfs(-110.94), pozycje: GT_PL.pozycje.map((x) => ({ ...x, skorygowano: 1 })) } }), { zDostawa: true });
  assert.strictEqual(zD.mozna, true, (zD.powody || []).join(';'));
  assert.strictEqual(zD.kwota, 110.94);
  const dwie = M.planObslugi(kartaPl({ gt: gtPoKfs(0, [{ id: 1, numer: 'A', wartosc_pln: -50 }, { id: 2, numer: 'B', wartosc_pln: -49.99 }]) }));
  assert.match(dwie.powody.join(' '), /2 korekt/);
  const pobranie = M.planObslugi(kartaPl({ gt: gtPoKfs(-99.99), zamowienie: { ...ZAM_PL, payment: { ...ZAM_PL.payment, type: 'CASH_ON_DELIVERY' } } }));
  assert.strictEqual(pobranie.mozna, false);
});

test('data doręczenia: pierwszy DELIVERED ze śledzenia, listy ALLEGRO przed przewoźnikiem, login i nr zamówienia', () => {
  const t = { waybills: [{ waybill: 'AD0D', trackingDetails: { statuses: [
    { occurredAt: '2026-12-07T13:41:27Z', code: 'IN_TRANSIT' },
    { occurredAt: '2026-12-08T15:42:15Z', code: 'DELIVERED' },
    { occurredAt: '2026-12-09T08:00:00Z', code: 'DELIVERED' }] } }] };
  assert.strictEqual(M.dataDoreczenia(t), '2026-12-08T15:42:15Z');
  assert.strictEqual(M.dataDoreczenia({ waybills: [{ trackingDetails: null }] }), null);
  assert.strictEqual(M.dataDoreczenia(null), null);
  assert.deepStrictEqual(M.listyDoSledzenia({ parcels: [{ waybill: 'AD0D', carrierId: 'ALLEGRO', transportingWaybill: '239', transportingCarrierId: 'ORLEN' }] }),
    [['ALLEGRO', 'AD0D'], ['ORLEN', '239']]);
  const k = kartaPl({ zwrot: { ...ZWROT_PL, buyer: { login: 'kutakabra111', email: 'x@allegromail.pl' } },
    gt: { ...GT_PL, zk: { numer: 'ZK 146628/2026', nr_oryg: 'p_733380' } }, dostarczony: '2026-12-08T15:42:15Z' });
  assert.strictEqual(k.login, 'kutakabra111');
  assert.strictEqual(k.nr_zamowienia, '733380');
  assert.strictEqual(k.zk_numer, 'ZK 146628/2026');
  assert.strictEqual(k.dostarczony, '2026-12-08T15:42:15Z');
  assert.ok(!JSON.stringify(k).includes('allegromail'));
  assert.strictEqual(M.skrotZwrotu('EKAJTEK', { ...ZWROT_PL, buyer: { login: 'kutakabra111' } }).login, 'kutakabra111');
});

test('waluta EUR: plan z kartą z FS i kwotą w EUR; „tylko zwrot” porównuje kwotę karty KFS, nie PLN', () => {
  const zam = { ...ZAM_PL, payment: { ...ZAM_PL.payment, paidAmount: { amount: '24.17', currency: 'EUR' } }, delivery: { cost: { amount: '0.00', currency: 'EUR' } },
    lineItems: [{ ...ZAM_PL.lineItems[0], price: { amount: '24.17', currency: 'EUR' } }] };
  const zw = { ...ZWROT_PL, marketplaceId: 'allegro-sk', items: [{ ...ZWROT_PL.items[0], price: { amount: '24.17', currency: 'EUR' } }] };
  const gt = { ...GT_PL, fs: { ...GT_PL.fs, waluta: 'EUR', karta_id: 25, karta_nazwa: 'Ekajtek-EURO-Allegro-Finance' },
    pozycje: [{ ...GT_PL.pozycje[0], cena_waluta: 24.17 }] };
  const p = M.planObslugi(M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: zw, zamowienie: zam, refunds: [], gt }));
  assert.strictEqual(p.mozna, true, (p.powody || []).join(';'));
  assert.strictEqual(p.waluta, 'EUR');
  assert.strictEqual(p.kwota, 24.17);
  assert.strictEqual(p.kfs.platnosc_karta_id, 25);
  assert.strictEqual(p.kfs.platnosc_karta_kwota, 24.17);
  // ręczna KFS w EUR: dok_WartBrutto w PLN (107,98), karta 24,17 EUR
  const gtKfs = { ...gt, pozycje: gt.pozycje.map((x) => ({ ...x, skorygowano: 1 })),
    kfs: [{ id: 9, numer: 'KFS 1/K4/2026', wartosc_pln: -107.98, waluta: 'EUR', kwota_karta: 24.17 }] };
  const t = M.planObslugi(M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: zw, zamowienie: zam, refunds: [], gt: gtKfs }));
  assert.strictEqual(t.mozna, true, (t.powody || []).join(';'));
  assert.deepStrictEqual(t.kfs_istniejaca, { id: 9, numer: 'KFS 1/K4/2026', wartosc: 24.17, waluta: 'EUR' });
  const zla = M.planObslugi(M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: zw, zamowienie: zam, refunds: [], gt: { ...gtKfs, kfs: [{ ...gtKfs.kfs[0], kwota_karta: 20 }] } }));
  assert.match(zla.powody.join(' '), /20\.00 EUR/);
});

test('uwagi KFS zaczynają się od payment.id, klucz WMS-ZWROT; commandId stały i w formacie UUID', () => {
  const u = M.uwagiKfs({ platnoscId: '4755c20e-e8ab-11f1-a102-575e19c4e8ff', zwrotId: 'zw-1', numer: '5090/2026', kto: 'Kasia', kiedy: '2026-12-08 17:00' });
  assert.ok(u.startsWith('4755c20e-e8ab-11f1-a102-575e19c4e8ff | WMS-ZWROT:zw-1 | zwrot 5090/2026'));
  const a = M.commandIdZwrotu('zw-1'); const b = M.commandIdZwrotu('zw-1');
  assert.strictEqual(a, b);
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notStrictEqual(M.commandIdZwrotu('zw-1', 'claim:li-a'), a);
});

test('zwrot_wplaty: zrobiony / brak / poza Allegro (pobranie) / nie wiem', () => {
  const zw = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'DELIVERED' }, zamowienie: ZAM_CZ, gt: GT,
    refunds: [{ id: 'r', status: 'SUCCESS', createdAt: '2026-12-01T10:00:00Z', totalValue: { amount: '954.00', currency: 'CZK' } }] });
  assert.deepStrictEqual(zw.zwrot_wplaty, { stan: 'zrobiony', kwota: 954, waluta: 'CZK', data: '2026-12-01T10:00:00Z' });
  assert.strictEqual(M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'DELIVERED' }, zamowienie: ZAM_CZ, refunds: [], gt: GT }).zwrot_wplaty.stan, 'brak');
  const cod = { ...ZAM_CZ, payment: { id: 'p', type: 'CASH_ON_DELIVERY' } };
  assert.strictEqual(M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'DELIVERED' }, zamowienie: cod, refunds: [], gt: GT }).zwrot_wplaty.stan, 'poza_allegro');
  assert.strictEqual(M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...ZWROT_CZ, status: 'DELIVERED' }, zamowienie: ZAM_CZ, refunds: null, gt: GT }).zwrot_wplaty.stan, 'nie_wiem');
  assert.strictEqual(M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_CZ, zamowienie: ZAM_CZ, refunds: [], gt: GT }).zwrot_wplaty.stan, 'zrobiony');   // COMMISSION_REFUNDED
});

test('wariant U/P: symbol, nazwa (dopisek zostaje), podpowiedź ceny w dół do ,99, reszta', () => {
  assert.strictEqual(M.symbolWariantu('NERF0423 ', 'U'), 'NERF0423U');
  assert.strictEqual(M.symbolWariantu('NERF0423', 'X'), null);
  assert.strictEqual(M.symbolWariantu('A'.repeat(20), 'P'), null);
  assert.strictEqual(M.nazwaWariantu('Nerf Elite 2.0', 'U'), 'Nerf Elite 2.0 uszk');
  const dluga = M.nazwaWariantu('X'.repeat(60), 'P');
  assert.strictEqual(dluga.length, 50);
  assert.ok(dluga.endsWith(' popr'));
  assert.strictEqual(M.podpowiedzCenyWariantu(100, 'U'), 84.99);
  assert.strictEqual(M.podpowiedzCenyWariantu(99.99, 'P'), 74.99);
  assert.strictEqual(M.podpowiedzCenyWariantu(0, 'U'), null);
  assert.match(M.kluczWariantu('abc-def', 93795), /^WMS-MONTAZ:wariant-abc-def-93795$/);
  assert.strictEqual(M.resztaDoDecyzji(2, 1), 1);
  assert.strictEqual(M.resztaDoDecyzji(1, 3), 0);
});

// --- paczki nieodebrane (09.12) ---
test('ocenSledzenie: RETURNED / opis „zwrócona do nadawcy”, potem DELIVERED = wróciła', () => {
  const st = (kod, t, opis = '') => ({ code: kod, occurredAt: t, description: opis });
  assert.deepStrictEqual(M.ocenSledzenie([st('IN_TRANSIT', '2026-12-01T10:00:00Z'), st('DELIVERED', '2026-12-02T10:00:00Z')]),
    { stan: 'doreczona', zwrocona: null, wrocila: null });
  assert.strictEqual(M.ocenSledzenie([st('IN_TRANSIT', '2026-12-01T10:00:00Z')]).stan, 'w_drodze');
  assert.deepStrictEqual(M.ocenSledzenie([st('AVAILABLE_FOR_PICKUP', '2026-12-01T10:00:00Z'), st('RETURNED', '2026-12-04T10:00:00Z')]),
    { stan: 'zwrocona', zwrocona: '2026-12-04T10:00:00Z', wrocila: null });
  // ORLEN: kod IN_TRANSIT, zwrot tylko w opisie; DELIVERED po nim = paczka u nas
  assert.deepStrictEqual(M.ocenSledzenie([st('DELIVERED', '2026-12-08T09:00:00Z'), st('IN_TRANSIT', '2026-12-05T10:00:00Z', 'Przesyłka została zwrócona do nadawcy')]),
    { stan: 'wrocila', zwrocona: '2026-12-05T10:00:00Z', wrocila: '2026-12-08T09:00:00Z' });
  assert.strictEqual(M.ocenSledzenie(null).stan, 'w_drodze');
});

test('numerZamowieniaZKodu: 728370, p_728370 i f_737592 (oba przedrostki integracji), nie list ani numer zwrotu', () => {
  assert.deepStrictEqual(M.numerZamowieniaZKodu('728370'), ['p_728370', 'f_728370']);
  assert.deepStrictEqual(M.numerZamowieniaZKodu(' p_728370 '), ['p_728370', 'f_728370']);
  assert.deepStrictEqual(M.numerZamowieniaZKodu('f_737592'), ['f_737592', 'p_737592']);
  assert.strictEqual(M.numerZamowieniaZKodu('AD0RKL93PLPQGD9TQ'), null);
  assert.strictEqual(M.numerZamowieniaZKodu('2602003675025'), null);
  assert.strictEqual(M.numerZamowieniaZKodu('5090/2026'), null);
});

test('nieodebrana: wszystkie pozycje zamówienia, plan dopiero po powrocie, dostawa do wyboru', () => {
  const zam = { ...ZAM_PL, id: 'zam-1', buyer: { login: 'kupiec' } };
  const wraca = M.zwrotNieodebranej(zam, [{ waybill: 'AD0', carrierId: 'ALLEGRO' }], { stan: 'zwrocona', zwrocona: '2026-12-05T10:00:00Z', wrocila: null });
  assert.strictEqual(wraca.id, 'N-zam-1');
  assert.ok(M.czyNieodebrana(wraca.id));
  assert.strictEqual(M.zamowienieZId(wraca.id), 'zam-1');
  assert.strictEqual(wraca.items.length, ZAM_PL.lineItems.length);
  const kw = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: wraca, zamowienie: zam, refunds: [], gt: GT_PL });
  assert.strictEqual(kw.rodzaj, 'nieodebrana');
  assert.strictEqual(M.planObslugi(kw).mozna, false);
  const u = M.zwrotNieodebranej(zam, [{ waybill: 'AD0', carrierId: 'ALLEGRO' }], { stan: 'wrocila', zwrocona: '2026-12-05T10:00:00Z', wrocila: '2026-12-08T09:00:00Z' });
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: u, zamowienie: zam, refunds: [], gt: GT_PL, dostarczony: u.dostarczony });
  assert.strictEqual(k.status, 'DELIVERED');
  assert.strictEqual(k.dostarczony, '2026-12-08T09:00:00Z');
  assert.strictEqual(k.kwoty.caly, true);
  const p = M.planObslugi(k);
  assert.strictEqual(p.mozna, true, (p.powody || []).join(';'));
  const zDost = M.planObslugi(k, { zDostawa: true });
  assert.ok(!zDost.mozna || zDost.kwota >= p.kwota);
  const zgl = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: { ...u, ma_zwrot: true }, zamowienie: zam, refunds: [], gt: GT_PL });
  assert.ok(zgl.ostrzezenia.some((o) => o.kod === 'nieodebrana_zwrot'));
});

test('nieodebrana: „paczka jest u nas” odblokowuje tylko zwróconą do nadawcy', () => {
  const zam = { ...ZAM_PL, id: 'zam-2' };
  const uNas = { kiedy: '2026-12-09T10:00:00Z', kto: 'Ola' };
  const z = M.zwrotNieodebranej(zam, [{ waybill: 'A1', carrierId: 'INPOST' }], { stan: 'zwrocona', zwrocona: '2026-12-01T10:00:00Z', wrocila: null }, { uNas });
  assert.strictEqual(z.status, 'DELIVERED');
  assert.strictEqual(z.dostarczony, uNas.kiedy);
  assert.deepStrictEqual(z.u_nas, { kiedy: uNas.kiedy, kto: 'Ola', potwierdzona: true });
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: z, zamowienie: zam, refunds: [], gt: GT_PL });
  assert.strictEqual(M.planObslugi(k).mozna, true);
  // bez śladu zwrotu w śledzeniu potwierdzenie też się liczy (DPD HU 720345, klient odesłał doręczoną 720127 — 10.12)
  const brak = M.zwrotNieodebranej(zam, [], { stan: 'w_drodze', zwrocona: null, wrocila: null });
  assert.strictEqual(brak.status, 'NIEODEBRANA_BRAK');
  const potw = M.zwrotNieodebranej(zam, [], { stan: 'doreczona', zwrocona: null, wrocila: null }, { uNas });
  assert.strictEqual(potw.status, 'DELIVERED');
  assert.strictEqual(potw.sledzenie, 'doreczona');
  assert.strictEqual(potw.dostarczony, uNas.kiedy);
  // wróciła wg śledzenia — data ze śledzenia, nie z potwierdzenia
  const wr = M.zwrotNieodebranej(zam, [], { stan: 'wrocila', zwrocona: '2026-12-01T10:00:00Z', wrocila: '2026-12-03T10:00:00Z' }, { uNas });
  assert.strictEqual(wr.dostarczony, '2026-12-03T10:00:00Z');
  assert.strictEqual(wr.u_nas.potwierdzona, false);
});

test('pobranie nieodebrane: bez zwrotu wpłaty i KFS, same wnioski o prowizję na brakujące pozycje', () => {
  const zam = { ...ZAM_PL, id: 'zam-cod', payment: { id: ZAM_PL.payment.id, type: 'CASH_ON_DELIVERY', provider: null } };
  const z = M.zwrotNieodebranej(zam, [{ waybill: 'A1', carrierId: 'INPOST' }], { stan: 'wrocila', zwrocona: '2026-12-01T10:00:00Z', wrocila: '2026-12-03T10:00:00Z' });
  const gtKfs = { ...GT_PL, kfs: [{ id: 7, numer: 'KFS 3878/K4/2026 ', wartosc_pln: -10, waluta: 'PLN' }] };
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: z, zamowienie: zam, refunds: [], gt: gtKfs, prowizja: [] });
  assert.strictEqual(k.pobranie_nieodebrane, true);
  assert.deepStrictEqual(k.ostrzezenia, []);
  assert.strictEqual(k.zwrot_wplaty.stan, 'nie_dotyczy');
  assert.strictEqual(k.stan, 'gotowy');
  const p = M.planObslugi(k);
  assert.strictEqual(p.mozna, true, (p.powody || []).join(';'));
  assert.strictEqual(p.tryb, 'tylko_prowizja');
  assert.strictEqual(p.refund, null);
  assert.strictEqual(p.kfs, null);
  assert.strictEqual(p.kwota, 0);
  assert.strictEqual(p.claims.length, ZAM_PL.lineItems.length);
  assert.strictEqual(p.kfs_istniejaca.numer, 'KFS 3878/K4/2026');
  // wnioski już złożone do wszystkich pozycji = obsłużony
  const wszystkie = ZAM_PL.lineItems.map((l) => ({ line_item: l.id, status: 'GRANTED' }));
  const k2 = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: z, zamowienie: zam, refunds: [], gt: gtKfs, prowizja: wszystkie });
  assert.strictEqual(k2.stan, 'obsluzony');
  assert.strictEqual(M.planObslugi(k2).mozna, false);
  // Allegro nie odpowiedziało o wnioski — nie składamy na ślepo
  const k3 = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: z, zamowienie: zam, refunds: [], gt: gtKfs, prowizja: null });
  assert.strictEqual(M.planObslugi(k3).mozna, false);
});

test('pobranie nieodebrane bez KFS: wnioski złożone, a KFS brak = do zrobienia, KFS na całe zamówienie z dostawą', () => {
  const zam = { ...ZAM_PL, id: 'zam-cod', payment: { id: ZAM_PL.payment.id, type: 'CASH_ON_DELIVERY', provider: null } };
  const z = M.zwrotNieodebranej(zam, [{ waybill: 'A1', carrierId: 'INPOST' }], { stan: 'wrocila', zwrocona: '2026-12-01T10:00:00Z', wrocila: '2026-12-03T10:00:00Z' });
  const wszystkie = ZAM_PL.lineItems.map((l) => ({ line_item: l.id, status: 'GRANTED' }));
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: z, zamowienie: zam, refunds: [], gt: GT_PL, prowizja: wszystkie });
  assert.strictEqual(k.stan, 'gotowy');
  const p = M.planObslugi(k);
  assert.strictEqual(p.mozna, true, (p.powody || []).join(';'));
  assert.strictEqual(p.claims.length, 0);
  assert.ok(p.kfs, 'KFS w planie');
  assert.strictEqual(p.kfs.platnosc_karta_kwota, p.kwota);
  assert.strictEqual(p.kwota, Math.round((p.towary + p.dostawa) * 100) / 100);
  assert.strictEqual(p.dostawa, k.kwoty.dostawa > 0 ? k.kwoty.dostawa : 0);
  if (p.dostawa > 0) assert.ok(p.kfs.pozycje.some((x) => x.ilosc_po === 0 && x.tw_id === k.fs_dostawa.tw_id));
  console.log('# pobranie bez KFS:', p.kwota, p.towary, p.dostawa, p.kfs.pozycje.length);
});

test('jedna płatność, kilka FS: wybór po towarach zamówienia', () => {
  const zam = { lineItems: [{ offer: { external: { id: 'XSH36656-1' } } }] };
  const sym = M.symboleZamowienia(zam);
  assert.ok(sym.includes('XSH36656'));
  const fsy = [{ id: 1 }, { id: 2 }];
  const poz = [{ fs: 1, symbol: 'XSH36656' }, { fs: 2, symbol: 'NER0314' }];
  assert.strictEqual(M.fsDlaTowarow(fsy, poz, sym).id, 1);
  assert.strictEqual(M.fsDlaTowarow(fsy, [{ fs: 1, symbol: 'A' }, { fs: 2, symbol: 'A' }], ['A']), null);   // remis
  assert.strictEqual(M.fsDlaTowarow(fsy, poz, ['ZZZ']), null);
});

// --- zwrot częściowy (7LYN 10.12), zwrot nienadany z paczką zamówienia (9XOK 10.12), numer z ZK (729639) --------

const ZAM_2 = { ...ZAM_PL, lineItems: [
  ZAM_PL.lineItems[0],
  { id: 'li-b', offer: { id: '12', external: { id: 'MOS65352' } }, quantity: 1, price: { amount: '90.81', currency: 'PLN' } },
] };
const ZWROT_2 = { ...ZWROT_PL, items: [ZWROT_PL.items[0],
  { offerId: '12', quantity: 1, name: 'Pingwin', price: { amount: '90.81', currency: 'PLN' }, reason: { type: 'DONT_LIKE_IT' } }] };
const GT_2 = { ...GT_PL, pozycje: [GT_PL.pozycje[0],
  { ob_id: 3, tw_id: 90001, symbol: 'MOS65352', nazwa: 'Pingwin', tw_rodzaj: 1, lp: 2, ilosc: 1, cena_waluta: 90.81, skorygowano: 0 },
  { ...GT_PL.pozycje[1], lp: 3 }] };
const karta2 = () => M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: ZWROT_2, zamowienie: ZAM_2, refunds: [], gt: GT_2 });

test('zwrot częściowy: pozycja z 0 w paczce wypada ze zwrotu wpłaty, wniosku i KFS; dostawa niemożliwa', () => {
  const k = karta2();
  assert.strictEqual(M.planObslugi(k).kwota, 190.8);
  const p = M.planObslugi(k, { ilosci: { 'li-b': 0 } });
  assert.strictEqual(p.mozna, true, (p.powody || []).join(';'));
  assert.strictEqual(p.kwota, 99.99);
  assert.deepStrictEqual(p.refund.lineItems, [{ id: 'li-a', type: 'QUANTITY', quantity: 1 }]);
  assert.deepStrictEqual(p.claims, [{ lineItem: { id: 'li-a' }, quantity: 1 }]);
  assert.deepStrictEqual(p.kfs.pozycje, [{ tw_id: 85813, lp: 1, ilosc_po: 0, przyczyna_id: 8 }]);
  assert.deepStrictEqual(p.brakuje, [{ line_item_id: 'li-b', symbol: 'MOS65352', zgloszono: 1, przyszlo: 0 }]);
  assert.deepStrictEqual(p.pozycje.map((x) => x.fs.symbol), ['TEF82458']);
  assert.strictEqual(M.planObslugi(k, { ilosci: { 'li-b': 0 }, zDostawa: true }).mozna, false);
  assert.strictEqual(M.planObslugi(k, { ilosci: { 'li-a': 0, 'li-b': 0 } }).mozna, false);
  assert.strictEqual(M.planObslugi(k, { ilosci: { 'li-a': 5 } }).mozna, false);   // więcej niż zgłoszono
});

test('zwrot nienadany, a wróciła paczka z zamówieniem: jak dostarczony, bez uwagi „bez paczki”', () => {
  const created = { ...ZWROT_PL, status: 'CREATED', parcels: [] };
  assert.strictEqual(M.uNasMozna(created), true);
  assert.strictEqual(M.zwrotZPaczkaZamowienia(created, {}), created);
  const u = M.zwrotZPaczkaZamowienia(created, { uNas: { kiedy: '2026-12-10T12:00:00Z', kto: 'Kasia' } });
  assert.strictEqual(u.status, 'DELIVERED');
  assert.strictEqual(u.paczka_zamowienia, 'u_nas');
  assert.strictEqual(M.uNasMozna(u), false);
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: u, zamowienie: ZAM_PL, refunds: [], gt: GT_PL, dostarczony: u.dostarczony });
  assert.strictEqual(k.stan, 'gotowy', JSON.stringify(k.ostrzezenia));
  assert.strictEqual(k.status_allegro, 'zgłoszony, nienadany');
  assert.strictEqual(M.planObslugi(k).mozna, true);
  const w = M.zwrotZPaczkaZamowienia(created, { wrocila: '2026-12-09T08:00:00Z' });
  assert.strictEqual(w.paczka_zamowienia, 'wrocila');
  assert.strictEqual(w.dostarczony, '2026-12-09T08:00:00Z');
  assert.strictEqual(M.zwrotZPaczkaZamowienia(ZWROT_PL, { uNas: { kiedy: 'x' } }), ZWROT_PL);   // dostarczony zostaje
  assert.strictEqual(M.uNasMozna(ZWROT_PL), false);
  assert.strictEqual(M.uNasMozna({ ...ZWROT_PL, status: 'FINISHED' }), false);
});

test('zwrot nadany, śledzenie Allegro spóźnione (RXJ7): „Paczka jest u nas” = paczka zwrotna', () => {
  const wDrodze = { ...ZWROT_PL, status: 'IN_TRANSIT', parcels: [{ waybill: 'AD0WSXJDL9WKK5G2C', transportingWaybill: '2382415136108' }] };
  assert.strictEqual(M.uNasMozna(wDrodze), true);
  const u = M.zwrotZPaczkaZamowienia(wDrodze, { uNas: { kiedy: '2026-12-11T09:00:00Z', kto: 'Kasia' } });
  assert.strictEqual(u.status, 'DELIVERED');
  assert.strictEqual(u.paczka_zamowienia, 'zwrotna');
  const k = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: u, zamowienie: ZAM_PL, refunds: [], gt: GT_PL, dostarczony: u.dostarczony });
  assert.strictEqual(k.stan, 'gotowy', JSON.stringify(k.ostrzezenia));
  assert.strictEqual(M.planObslugi(k).mozna, true);
  // zgłoszony z listem, ale nie nadany — dalej „nienadany”, nie „zwrotna”
  const zgl = { ...wDrodze, status: 'CREATED' };
  assert.strictEqual(M.zwrotZPaczkaZamowienia(zgl, { uNas: { kiedy: 'x' } }).paczka_zamowienia, 'u_nas');
});

test('konto z pola ZK integracji', () => {
  assert.strictEqual(M.kontoZIntegracji('Allegro - ekajtek_pl'), 'EKAJTEK');
  assert.strictEqual(M.kontoZIntegracji('Allegro - NaTropieZabawek'), 'NATROPIE');
  assert.strictEqual(M.kontoZIntegracji(''), null);
});
