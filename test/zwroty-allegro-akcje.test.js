'use strict';

// Przebieg przycisku „Zwróć pieniądze i wystaw KFS” z podstawionym Allegro, mostem, GT i bazą w pamięci —
// bez sieci i bez prawdziwych pieniędzy. Sprawdza kolejność (zwrot → prowizja → KFS), blokady i ponowienie KFS.

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const M = require('../services/zwroty-allegro-model');

// --- podstawki ------------------------------------------------------------------------------------------
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE zwroty_allegro (zwrot_id TEXT PRIMARY KEY, konto TEXT NOT NULL, numer TEXT, zamowienie_id TEXT, platnosc_id TEXT,
  fs_id INTEGER, fs_numer TEXT, kwota REAL, waluta TEXT, z_dostawa INTEGER NOT NULL DEFAULT 0, refund_id TEXT, refund_status TEXT,
  refund_blad TEXT, claims_json TEXT, kfs_json TEXT, kfs_status TEXT, kfs_numer TEXT, kfs_blad TEXT, kto TEXT,
  utworzono DATETIME DEFAULT CURRENT_TIMESTAMP, zmieniono DATETIME DEFAULT CURRENT_TIMESTAMP, pz_numer TEXT, towary_json TEXT, pz_id INTEGER, decyzje_json TEXT, brakuje_json TEXT)`);
db.exec(`CREATE TABLE wozki (id INTEGER PRIMARY KEY AUTOINCREMENT, numer INTEGER, status TEXT NOT NULL DEFAULT 'otwarty', utworzyl TEXT)`);
db.exec(`CREATE TABLE pozycje_wozka (id INTEGER PRIMARY KEY AUTOINCREMENT, wozek_id INTEGER, artykul_gt_id TEXT, zrodlo_dok TEXT)`);

const stan = { wywolania: [], refundOdp: null, kfsOdp: null, podgladBrutto: 99.99, kfsWGt: [], kfsDoFs: [], obsluguje: true, karta: null };
function podstaw(modul, exportsObj) {
  const p = require.resolve(path.join(__dirname, '..', modul));
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj };
}
podstaw('db/database', db);
podstaw('pricing/allegro', {
  zapytanie: async (konto, sciezka, o) => {
    stan.wywolania.push(['allegro', sciezka, o.body]);
    if (sciezka === '/payments/refunds') { if (stan.refundOdp instanceof Error) throw stan.refundOdp; return { j: stan.refundOdp }; }
    if (sciezka === '/order/refund-claims') return { j: { id: 'claim-1', status: 'IN_PROGRESS' } };
    throw new Error('nieznane ' + sciezka);
  },
});
podstaw('services/gt-bridge', {
  obsluguje: async () => stan.obsluguje,
  wystawKfs: async (b) => {
    stan.wywolania.push(['kfs', b.podglad ? 'podglad' : 'zapis', b]);
    if (b.podglad) return { ok: true, status: 200, dane: { naglowek: { wartosc_brutto: -stan.podgladBrutto, do_dokumentu: 'FS 1' } } };
    return stan.kfsOdp;
  },
});
podstaw('services/gt-sql', {
  query: async (t, par) => ({ recordset: t.includes('pz.dok_NrPelny') ? ((stan.pzParam = par), [{ id: 77, numer: 'PZ 77/2026' }]) : t.includes('dok_Uwagi LIKE') ? stan.kfsWGt : stan.kfsDoFs }),
});
podstaw('services/audyt', { zapisz: () => {} });
podstaw('services/awarie', { blad: () => {} });
podstaw('services/zwroty-allegro', {
  zwrotPoId: async () => ({}),
  karta: async () => stan.karta,
});

const A = require('../services/zwroty-allegro-akcje');

// Karta czystego zwrotu PLN (jak w test/zwroty-allegro-model.test.js).
const ZAM = {
  id: 'zam-1', payment: { id: 'pay-1', type: 'ONLINE', provider: 'AF', paidAmount: { amount: '99.99', currency: 'PLN' } },
  delivery: { cost: { amount: '0.00', currency: 'PLN' } },
  lineItems: [{ id: 'li-a', offer: { id: '11', external: { id: 'TEF82458' } }, quantity: 1, price: { amount: '99.99', currency: 'PLN' } }],
};
const zwrot = (id) => ({ id, referenceNumber: 'T1/2026', orderId: 'zam-1', marketplaceId: 'allegro-pl', status: 'DELIVERED',
  items: [{ offerId: '11', quantity: 1, name: 'TEFAL', price: { amount: '99.99', currency: 'PLN' }, reason: { type: 'NONE' } }],
  parcels: [{ waybill: 'X1', carrierId: 'ALLEGRO' }] });
const GT = { fs: { id: 500, numer: 'FS 1/K4/2026', waluta: 'PLN', karta_id: 7, karta_nazwa: 'Ekajtek-PLN-Allegro-Finance' },
  pozycje: [{ ob_id: 1, tw_id: 85813, symbol: 'TEF82458', tw_rodzaj: 1, lp: 1, ilosc: 1, cena_waluta: 99.99, skorygowano: 0 }], kfs: [] };

function reset(id) {
  stan.wywolania = []; stan.podgladBrutto = 99.99; stan.kfsWGt = []; stan.kfsDoFs = []; stan.obsluguje = true;
  stan.refundOdp = { id: 'ref-1', status: 'SUCCESS', totalValue: { amount: '99.99', currency: 'PLN' } };
  stan.kfsOdp = { ok: true, status: 200, dane: { numer: 'KFS 9/K4/2026' } };
  stan.karta = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: zwrot(id), zamowienie: ZAM, refunds: [], gt: GT });
  process.env.ZWROTY_ALLEGRO_ZAPIS = '1';
}

test('bez ZWROTY_ALLEGRO_ZAPIS=1 nic nie wychodzi', async () => {
  reset('z0'); process.env.ZWROTY_ALLEGRO_ZAPIS = '';
  await assert.rejects(A.obsluz('EKAJTEK', 'z0', { oczekiwanaKwota: 99.99, kto: 'K' }), /wyłączony/);
  assert.deepStrictEqual(stan.wywolania, []);
});

test('przebieg: podgląd KFS → zwrot z commandId → wniosek o prowizję → KFS z kluczem w uwagach', async () => {
  reset('z1');
  const r = await A.obsluz('EKAJTEK', 'z1', { oczekiwanaKwota: 99.99, kto: 'Kasia' });
  assert.strictEqual(r.refund.id, 'ref-1');
  assert.strictEqual(r.kfs.numer, 'KFS 9/K4/2026');
  assert.deepStrictEqual(stan.wywolania.map((w) => w[0] + ':' + w[1]),
    ['kfs:podglad', 'allegro:/payments/refunds', 'allegro:/order/refund-claims', 'kfs:zapis']);
  assert.strictEqual(stan.wywolania[1][2].commandId, M.commandIdZwrotu('z1'));
  const kfs = stan.wywolania[3][2];
  assert.ok(kfs.uwagi.startsWith('pay-1 | WMS-ZWROT:z1'));
  assert.strictEqual(kfs.platnosc_karta_id, 7);
  const w = A.wiersz('z1');
  assert.strictEqual(w.refund_id, 'ref-1');
  assert.strictEqual(w.kfs_status, 'ok');
});

test('drugie kliknięcie po zwrocie = odmowa, bez drugiego zwrotu', async () => {
  reset('z1');
  await assert.rejects(A.obsluz('EKAJTEK', 'z1', { oczekiwanaKwota: 99.99, kto: 'K' }), /już obsłużył/);
  assert.deepStrictEqual(stan.wywolania, []);
});

test('kwota z okna inna niż z planu = 409 przed zwrotem', async () => {
  reset('z2');
  await assert.rejects(A.obsluz('EKAJTEK', 'z2', { oczekiwanaKwota: 50, kto: 'K' }), /Kwota zmieniła się/);
  assert.ok(!stan.wywolania.some((w) => w[1] === '/payments/refunds'));
});

test('podgląd KFS na inną kwotę niż zwrot = brak przycisku, pieniądze nie idą', async () => {
  reset('z3'); stan.podgladBrutto = 120;
  await assert.rejects(A.obsluz('EKAJTEK', 'z3', { oczekiwanaKwota: 99.99, kto: 'K' }), /ceny na FS różnią się/);
  assert.ok(!stan.wywolania.some((w) => w[1] === '/payments/refunds'));
});

test('stary most bez KFS = brak przycisku', async () => {
  reset('z4'); stan.obsluguje = false;
  const p = await A.przygotuj('EKAJTEK', 'z4');
  assert.strictEqual(p.plan.mozna, false);
  assert.match(p.plan.powody[0], /nowa wersja mostu/);
});

test('Allegro odrzuca zwrot = KFS nie powstaje, błąd zapisany, można ponowić', async () => {
  reset('z5'); stan.refundOdp = new Error('Allegro EKAJTEK POST /payments/refunds: HTTP 403 brak uprawnień');
  await assert.rejects(A.obsluz('EKAJTEK', 'z5', { oczekiwanaKwota: 99.99, kto: 'K' }), /nie przyjęło zwrotu/);
  assert.ok(!stan.wywolania.some((w) => w[0] === 'kfs' && w[1] === 'zapis'));
  assert.strictEqual(A.wiersz('z5').refund_status, 'blad');
  stan.refundOdp = { id: 'ref-5', status: 'SUCCESS', totalValue: { amount: '99.99', currency: 'PLN' } };
  const r = await A.obsluz('EKAJTEK', 'z5', { oczekiwanaKwota: 99.99, kto: 'K' });
  assert.strictEqual(r.refund.id, 'ref-5');
});

test('KFS odrzucona przez Sferę → pieniądze zostają, „Ponów KFS” dokańcza', async () => {
  reset('z6'); stan.kfsOdp = { ok: false, status: 409, dane: { blad: 'Nie można zapisać dokumentu' } };
  const r = await A.obsluz('EKAJTEK', 'z6', { oczekiwanaKwota: 99.99, kto: 'K' });
  assert.strictEqual(r.kfs, null);
  assert.match(r.uwaga, /Ponów KFS/);
  assert.strictEqual(A.wiersz('z6').kfs_status, 'blad');
  stan.kfsOdp = { ok: true, status: 200, dane: { numer: 'KFS 10/K4/2026' } };
  const p = await A.ponowKfs('z6', 'K');
  assert.strictEqual(p.numer, 'KFS 10/K4/2026');
  assert.strictEqual(A.wiersz('z6').kfs_status, 'ok');
});

test('ponowienie KFS: KFS z naszym kluczem już jest w GT (zgubiona odpowiedź) — nie wystawiamy drugiej', async () => {
  reset('z7'); stan.kfsOdp = { ok: false, status: 0, dane: null, blad: 'brak połączenia' };
  await A.obsluz('EKAJTEK', 'z7', { oczekiwanaKwota: 99.99, kto: 'K' });
  stan.wywolania = []; stan.kfsWGt = [{ id: 1, numer: 'KFS 11/K4/2026' }];
  const p = await A.ponowKfs('z7', 'K');
  assert.strictEqual(p.numer, 'KFS 11/K4/2026');
  assert.ok(!stan.wywolania.some((w) => w[0] === 'kfs'));
});

test('ponowienie KFS: na FS jest już cudza korekta = do sprawdzenia, bez drugiej KFS', async () => {
  reset('z8'); stan.kfsOdp = { ok: false, status: 502, dane: { blad: 'x' } };
  await A.obsluz('EKAJTEK', 'z8', { oczekiwanaKwota: 99.99, kto: 'K' });
  stan.wywolania = []; stan.kfsDoFs = [{ id: 2, numer: 'KFS 12/K4/2026' }];
  await assert.rejects(A.ponowKfs('z8', 'K'), /już korekta/);
  assert.ok(!stan.wywolania.some((w) => w[0] === 'kfs'));
  assert.strictEqual(A.wiersz('z8').kfs_status, 'do_sprawdzenia');
});

test('Allegro zwróciło inną kwotę niż plan = KFS ręcznie (do sprawdzenia)', async () => {
  reset('z9'); stan.refundOdp = { id: 'ref-9', status: 'SUCCESS', totalValue: { amount: '89.99', currency: 'PLN' } };
  const r = await A.obsluz('EKAJTEK', 'z9', { oczekiwanaKwota: 99.99, kto: 'K' });
  assert.strictEqual(r.kfs, null);
  assert.strictEqual(A.wiersz('z9').kfs_status, 'do_sprawdzenia');
  assert.ok(!stan.wywolania.some((w) => w[0] === 'kfs' && w[1] === 'zapis'));
});

test('po KFS: PZ i towary zapamiętane, „Odłóż” celuje w aktywny wózek, po odłożeniu — „na wózku”', async () => {
  reset('w1');
  const r = await A.obsluz('EKAJTEK', 'w1', { oczekiwanaKwota: 99.99, kto: 'K' });
  assert.strictEqual(r.akcja.pz_numer, 'PZ 77/2026');
  assert.deepStrictEqual(r.akcja.towary, [85813]);
  assert.deepStrictEqual(r.akcja.wozek_cel, { id: null, numer: 1, nowy: true });   // brak otwartego = nowy nr 1
  assert.strictEqual(r.akcja.na_wozku, false);
  db.prepare("INSERT INTO wozki (numer, status) VALUES (3, 'otwarty')").run();
  const w = db.prepare('SELECT id FROM wozki WHERE numer = 3').get();
  assert.deepStrictEqual(A.opisAkcji(A.wiersz('w1')).wozek_cel, { id: w.id, numer: 3, nowy: false });
  db.prepare("INSERT INTO pozycje_wozka (wozek_id, artykul_gt_id, zrodlo_dok) VALUES (?, '85813', 'PZ 77/2026')").run(w.id);
  const a = A.opisAkcji(A.wiersz('w1'));
  assert.strictEqual(a.na_wozku, true);
  assert.strictEqual(a.wozek.etykieta, 'Wózek 3');
});

test('zestaw rozmontowany: na wózek idą składniki z PW rozmontowania, zestaw wypada', () => {
  db.prepare(`INSERT INTO zwroty_allegro (zwrot_id, konto, kfs_status, pz_numer, towary_json, decyzje_json) VALUES ('r1', 'EKAJTEK', 'ok', 'PZ 90/2026', ?, ?)`)
    .run(JSON.stringify([{ tw_id: 500, symbol: 'ZEST1Z3', ilosc: 1 }, { tw_id: 501, symbol: 'ZWYKLY', ilosc: 1 }]), JSON.stringify({}));
  let a = A.opisAkcji(A.wiersz('r1'));
  assert.deepStrictEqual(a.wozek_pozycje, [{ tw_id: 500, dok: 'PZ 90/2026' }, { tw_id: 501, dok: 'PZ 90/2026' }]);
  db.prepare('UPDATE zwroty_allegro SET decyzje_json = ? WHERE zwrot_id = ?').run(JSON.stringify({
    500: { rodzaj: 'ROZM', status: 'ok', rw: 'RW 9/2026', pw: 'PW 9/2026', skladniki: [{ tw_id: 600, symbol: 'A', ilosc: 1 }, { tw_id: 601, symbol: 'B', ilosc: 5 }] },
  }), 'r1');
  a = A.opisAkcji(A.wiersz('r1'));
  assert.deepStrictEqual(a.towary, [501]);
  assert.deepStrictEqual(a.wozek_pozycje, [{ tw_id: 501, dok: 'PZ 90/2026' }, { tw_id: 600, dok: 'PW 9/2026' }, { tw_id: 601, dok: 'PW 9/2026' }]);
  assert.strictEqual(a.na_wozku, false);
  const w = db.prepare("INSERT INTO wozki (numer, status) VALUES (7, 'otwarty')").run().lastInsertRowid;
  for (const [tw, dok] of [['501', 'PZ 90/2026'], ['600', 'PW 9/2026'], ['601', 'PW 9/2026']]) {
    db.prepare('INSERT INTO pozycje_wozka (wozek_id, artykul_gt_id, zrodlo_dok) VALUES (?, ?, ?)').run(w, tw, dok);
  }
  a = A.opisAkcji(A.wiersz('r1'));
  assert.strictEqual(a.na_wozku, true);
  assert.deepStrictEqual(a.wozek_pozycje, []);
});

test('klucz rozmontowania zaczyna się od przedrostka, po którym gt-dokumenty rozpoznaje PW zwrotu', () => {
  const k = M.kluczRozmontowania('a3b0c1d2-e5f6-7788-99aa-bbccddeeff00', 77);
  assert.ok(k.startsWith(M.PREFIKS_ROZMONTOWANIA) && k.startsWith('WMS-MONTAZ:'));
  assert.strictEqual(k, 'WMS-MONTAZ:rozm-a3b0c1d2-e5f-77');
  assert.ok(!M.kluczWariantu('x', 1).startsWith(M.PREFIKS_ROZMONTOWANIA));
});

test('„tylko zwrot”: KFS wystawiona ręcznie → zwrot + prowizja bez KFS, istniejąca KFS i jej PZ zapisane', async () => {
  reset('zt1');
  const gt = { ...GT, pozycje: GT.pozycje.map((x) => ({ ...x, skorygowano: 1 })),
    kfs: [{ id: 555, numer: 'KFS 4370/K4/2026', data: '2026-12-07', wartosc_pln: -99.99 }] };
  stan.karta = M.kartaZwrotu({ konto: 'EKAJTEK', zwrot: zwrot('zt1'), zamowienie: ZAM, refunds: [], gt });
  const p = await A.przygotuj('EKAJTEK', 'zt1');
  assert.strictEqual(p.plan.mozna, true, (p.plan.powody || []).join(';'));
  assert.strictEqual(p.podglad.istniejaca.numer, 'KFS 4370/K4/2026');
  stan.obsluguje = false;   // most bez KFS nie przeszkadza — KFS już jest
  const r = await A.obsluz('EKAJTEK', 'zt1', { oczekiwanaKwota: 99.99, kto: 'Kasia' });
  assert.deepStrictEqual(stan.wywolania.map((w) => w[0] + ':' + w[1]), ['allegro:/payments/refunds', 'allegro:/order/refund-claims']);
  assert.deepStrictEqual(r.kfs, { numer: 'KFS 4370/K4/2026', juz_byla: true });
  assert.deepStrictEqual(stan.pzParam, { kfs: 555 });
  const w = A.wiersz('zt1');
  assert.strictEqual(w.kfs_status, 'ok');
  assert.strictEqual(w.kfs_numer, 'KFS 4370/K4/2026');
  assert.strictEqual(w.kfs_json, null);
  assert.strictEqual(w.pz_id, 77);
});
