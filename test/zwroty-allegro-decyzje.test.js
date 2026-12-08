'use strict';

// Decyzje po KFS (wariant U/P, reklamacja K4R) z podstawionym mostem, GT i bazą w pamięci. Sprawdza: warunki
// (KFS, nierozłożona reszta, stan − rezerwacja), kolejność (towar → RW/PW → ruch zamykający strefę), ponowne użycie
// istniejącego wariantu, idempotencję po kluczu i to, że błąd oddaje przyczynę i nie kasuje udanej decyzji.

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE zwroty_allegro (zwrot_id TEXT PRIMARY KEY, konto TEXT, numer TEXT, kfs_status TEXT, pz_numer TEXT, pz_id INTEGER,
  towary_json TEXT, decyzje_json TEXT, zmieniono DATETIME)`);
db.exec(`CREATE TABLE ruchy (id INTEGER PRIMARY KEY AUTOINCREMENT, typ TEXT, artykul_gt_id TEXT, artykul_symbol TEXT, lok_zrodlo_id INTEGER,
  mag_zrodlo_pula TEXT, zrodlo_dok TEXT, zrodlo_dok_id INTEGER, mag_cel_zewnetrzny TEXT, ilosc REAL, dok_gt_numer TEXT, status TEXT, operator TEXT)`);

const stan = {};
function podstaw(modul, exportsObj) {
  const p = require.resolve(path.join(__dirname, '..', modul));
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj };
}
const towarGt = (o) => ({ id: 100, symbol: 'NERF1', nazwa: 'Nerf Elite', rodzaj: 1, specjalna: 99.99, vat: 23, stan: 3, rez: 0, ...o });
podstaw('db/database', db);
podstaw('services/gt-sql', {
  query: async (t, p) => {
    stan.sql.push(t);
    if (t.includes('FROM tw__Towar') && p.id) return { recordset: stan.baza ? [stan.baza] : [] };
    if (t.includes('FROM tw__Towar') && p.s) return { recordset: stan.warianty[p.s] ? [stan.warianty[p.s]] : [] };
    if (t.includes('FROM dok__Dokument')) return { recordset: stan.dokiPoKluczu };
    throw new Error('nieznane zapytanie');
  },
});
podstaw('services/gt-bridge', {
  obsluguje: async () => true,
  zalozWariant: async (b) => { stan.most.push(['wariant', b]); return stan.wariantOdp; },
  ustawCene: async (b) => { stan.most.push(['cena', b]); return { ok: true, status: 200, dane: {} }; },
  zmontuj: async (b) => { stan.most.push(['montaz', b]); return stan.montazOdp; },
});
podstaw('services/gt-dokumenty', { iloscRozlozonaZDokumentu: (tw, mag, nr, id) => {
  const r = db.prepare("SELECT COALESCE(SUM(ilosc),0) s FROM ruchy WHERE artykul_gt_id = ? AND mag_zrodlo_pula = ? AND status != 'blad' AND zrodlo_dok_id = ?").get(String(tw), mag, id);
  return Number(r.s) + (stan.rozlozonoPolka || 0);
} });
podstaw('services/cennik', { wycenaHurtem: async () => new Map([[100, { koszt: 40 }]]) });
podstaw('services/audyt', { zapisz: (w) => stan.audyt.push(w) });
podstaw('services/awarie', { blad: () => {} });
podstaw('services/ruchy-gt', { wykonajRuchGT: async (id) => {
  stan.most.push(['ruch', id]);
  if (stan.mmOdp.status === 'ok') db.prepare("UPDATE ruchy SET status = 'ok', dok_gt_numer = ? WHERE id = ?").run(stan.mmOdp.dok_gt_numer, id);
  return { ...db.prepare('SELECT * FROM ruchy WHERE id = ?').get(id), ...stan.mmOdp };
} });
podstaw('services/zwroty-allegro-akcje', {
  wiersz: (id) => db.prepare('SELECT * FROM zwroty_allegro WHERE zwrot_id = ?').get(String(id)) || null,
  BladAkcji: class extends Error { constructor(k, s = 409, d = {}) { super(k); this.status = s; this.wms = true; this.dane = d; } },
});

const D = require('../services/zwroty-allegro-decyzje');

function reset(id, { kfs = 'ok' } = {}) {
  Object.assign(stan, { sql: [], most: [], audyt: [], baza: towarGt(), warianty: {}, dokiPoKluczu: [], rozlozonoPolka: 0,
    wariantOdp: { ok: true, status: 200, dane: { tw_id: 200, symbol: 'NERF1U', pominiete: { 'Pole wlasne Baterie': 'brak' } } },
    montazOdp: { ok: true, status: 200, dane: { rw_numer: 'RW 5/2026', pw_numer: 'PW 6/2026' } },
    mmOdp: { status: 'ok', dok_gt_numer: 'MM 7/2026' } });
  db.prepare('DELETE FROM zwroty_allegro WHERE zwrot_id = ?').run(id);
  db.exec('DELETE FROM ruchy');
  db.prepare(`INSERT INTO zwroty_allegro (zwrot_id, konto, numer, kfs_status, pz_numer, pz_id, towary_json) VALUES (?, 'EKAJTEK', 'T1/2026', ?, 'PZ 77/2026', 77, ?)`)
    .run(id, kfs, JSON.stringify([{ tw_id: 100, symbol: 'NERF1', ilosc: 1 }]));
  process.env.ZWROTY_ALLEGRO_ZAPIS = '1';
}
const decyzja = (id) => JSON.parse(db.prepare('SELECT decyzje_json FROM zwroty_allegro WHERE zwrot_id = ?').get(id).decyzje_json || '{}')[100];

test('plan: oba warianty z podpowiedzią ceny, koszt i VAT do marży', async () => {
  reset('p1');
  stan.warianty.NERF1P = towarGt({ id: 300, symbol: 'NERF1P', nazwa: 'Nerf Elite popr', specjalna: 69.99 });
  const p = await D.plan('EKAJTEK', 'p1', 100);
  assert.deepStrictEqual(p.powody, []);
  assert.strictEqual(p.warianty.U.symbol, 'NERF1U');
  assert.strictEqual(p.warianty.U.istnieje, null);
  assert.strictEqual(p.warianty.U.podpowiedz, 84.99);
  assert.strictEqual(p.warianty.U.nazwa, 'Nerf Elite uszk');
  assert.strictEqual(p.warianty.P.istnieje.tw_id, 300);
  assert.strictEqual(p.warianty.P.podpowiedz, 69.99);
  assert.strictEqual(p.baza.koszt, 40);
});

test('wariant U: nowy towar → RW/PW → ruch zamykający strefę zwrotu bazy', async () => {
  reset('w1');
  const r = await D.wariant('EKAJTEK', 'w1', { twId: 100, sufiks: 'U', cena: '84,99', kto: 'Kasia' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(stan.most.map((m) => m[0]), ['wariant', 'montaz']);
  assert.strictEqual(stan.most[0][1].cena_specjalna_brutto, 84.99);
  const m = stan.most[1][1];
  assert.strictEqual(m.zestaw_id, 200);
  assert.deepStrictEqual(m.skladniki, [{ tw_id: 100, ilosc: 1 }]);
  assert.match(m.klucz, /^WMS-MONTAZ:wariant-w1-100$/);
  assert.strictEqual(m.kategoria_id, 10);
  const ruch = db.prepare("SELECT * FROM ruchy WHERE typ = 'WARIANT' AND zrodlo_dok_id = 77").get();
  assert.strictEqual(ruch.status, 'ok');
  assert.strictEqual(ruch.dok_gt_numer, 'RW 5/2026');
  assert.strictEqual(decyzja('w1').status, 'ok');
  assert.strictEqual(decyzja('w1').pw, 'PW 6/2026');
  assert.match(r.kroki[0].tekst, /nie przepisane: Pole wlasne Baterie/);   // pominięte pola nie są przemilczane
  // druga próba: już obsłużony, nic nie idzie do mostu, decyzja zostaje „ok”
  stan.most = [];
  await assert.rejects(D.wariant('EKAJTEK', 'w1', { twId: 100, sufiks: 'U', cena: '84,99', kto: 'Kasia' }), /już obsłużony/);
  assert.deepStrictEqual(stan.most, []);
  assert.strictEqual(decyzja('w1').status, 'ok');
});

test('wariant istniejący: bez zakładania, zmiana Specjalnej tylko gdy inna', async () => {
  reset('w2');
  stan.warianty.NERF1P = towarGt({ id: 300, symbol: 'NERF1P', specjalna: 69.99 });
  await D.wariant('EKAJTEK', 'w2', { twId: 100, sufiks: 'P', cena: '64.99', kto: 'K' });
  assert.deepStrictEqual(stan.most.map((m) => m[0]), ['cena', 'montaz']);
  assert.deepStrictEqual({ ...stan.most[0][1] }, { tw_id: 300, poziom: 3, brutto: 64.99, oczekiwana_brutto: 69.99 });
  assert.strictEqual(stan.most[1][1].zestaw_id, 300);
});

test('RW/PW już w GT po kluczu (powtórka) → bez drugiego montażu', async () => {
  reset('w3');
  stan.warianty.NERF1U = towarGt({ id: 200, symbol: 'NERF1U', specjalna: 84.99 });
  stan.dokiPoKluczu = [{ id: 1, typ: 13, numer: 'RW 5/2026' }, { id: 2, typ: 12, numer: 'PW 6/2026' }];
  const r = await D.wariant('EKAJTEK', 'w3', { twId: 100, sufiks: 'U', cena: '84.99', kto: 'K' });
  assert.deepStrictEqual(stan.most, []);
  assert.match(r.kroki[1].tekst, /już były/);
});

test('blokady: bez KFS, rozłożone na półkę, za mało na K4 (rezerwacje), zła cena — nic nie idzie do mostu', async () => {
  reset('b1', { kfs: 'blad' });
  await assert.rejects(D.wariant('EKAJTEK', 'b1', { twId: 100, sufiks: 'U', cena: '10', kto: 'K' }), /Najpierw zwrot pieniędzy i KFS/);
  reset('b2'); stan.rozlozonoPolka = 1;
  await assert.rejects(D.wariant('EKAJTEK', 'b2', { twId: 100, sufiks: 'U', cena: '10', kto: 'K' }), /rozłożono już 1 szt/);
  reset('b3'); stan.baza = towarGt({ stan: 1, rez: 1 });
  await assert.rejects(D.reklamacja('EKAJTEK', 'b3', { twId: 100, kto: 'K' }), /dostępne 0 szt/);
  reset('b4');
  await assert.rejects(D.wariant('EKAJTEK', 'b4', { twId: 100, sufiks: 'U', cena: '0', kto: 'K' }), /większa od zera/);
  assert.deepStrictEqual(stan.most, []);
});

test('odmowa montażu: błąd z przyczyną, decyzja „blad”, wariant zapamiętany do ponowienia', async () => {
  reset('e1');
  stan.montazOdp = { ok: false, status: 409, dane: { blad: 'Brak towaru na magazynie', rw_numer: 'RW 9/2026', rw_wycofane: true } };
  await assert.rejects(D.wariant('EKAJTEK', 'e1', { twId: 100, sufiks: 'U', cena: '84.99', kto: 'K' }),
    (e) => /RW \/ PW nie powstały: Brak towaru/.test(e.message) && /wycofane/.test(e.message) && e.dane.kroki.length === 1);
  assert.strictEqual(decyzja('e1').status, 'blad');
  assert.strictEqual(decyzja('e1').wariant.tw_id, 200);
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM ruchy').get().n, 0);   // strefa zwrotu nie zamknięta
});

test('reklamacja: ruch MM z puli K4 podpisany PZ na K4R; MM w kolejce = wynik z ostrzeżeniem', async () => {
  reset('r1');
  const r = await D.reklamacja('EKAJTEK', 'r1', { twId: 100, kto: 'K' });
  assert.strictEqual(r.ok, true);
  const ruch = db.prepare("SELECT * FROM ruchy WHERE typ = 'MM'").get();
  assert.strictEqual(ruch.mag_zrodlo_pula, 'K4');
  assert.strictEqual(ruch.mag_cel_zewnetrzny, 'K4R');
  assert.strictEqual(ruch.zrodlo_dok_id, 77);
  assert.strictEqual(decyzja('r1').mm, 'MM 7/2026');
  reset('r2'); stan.mmOdp = { status: 'pending', blad_opis: 'Brak połączenia z mostem' };
  const r2 = await D.reklamacja('EKAJTEK', 'r2', { twId: 100, kto: 'K' });
  assert.strictEqual(r2.ok, false);
  assert.match(r2.kroki[1].tekst, /czeka w kolejce/);
  assert.strictEqual(decyzja('r2').status, 'ok');   // strefa zamknięta, dokument dogoni kolejka
});
