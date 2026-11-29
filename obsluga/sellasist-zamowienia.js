'use strict';
if (require.main === module) require('../config/env');

// Indeks zamówień Sellasist w db/obsluga.db (`sellasist`): numer zamówienia z platformy → numer listu przewozowego,
// przewoźnik, numer faktury FS, status. TYLKO ODCZYT z Sellasist (GET /orders, GET /orders/{id}). Bez adresów,
// nazwisk, e-maili, telefonów. Czysta logika: obsluga/sellasist-model.js.
//
// Przebieg (worker WMS-Pricing co OBSLUGA_SELLASIST_MIN, domyślnie 5):
//   A. nowe zamówienia: lista od najnowszych, aż do znanego id — szczegóły każdego nowego,
//   B. uzupełnienie wstecz do DNI_WSTECZ dni (kursor offsetu w `stan`; nowe zamówienia przesuwają offset, więc
//      najwyżej oglądamy coś drugi raz — nigdy nie pomijamy),
//   C. odświeżenie zamówień bez numeru listu albo faktury (co 30 min, do 21 dni).
// Każdy etap ma limit zapytań na przebieg — limitów API Sellasist nie znamy, więc chodzimy ostrożnie.

const m = require('./sellasist-model');

const DNI_WSTECZ = Number(process.env.OBSLUGA_SELLASIST_DNI) || 30;
const LIMIT_NOWYCH = 150, LIMIT_WSTECZ = 250, LIMIT_ODSWIEZ = 100;
const PAUZA_MS = 120;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function klient() {
  const konto = process.env.SELLASIST_ACCOUNT, klucz = process.env.SELLASIST_API_KEY;
  if (!konto || !klucz) return null;
  const baza = `https://${konto}.sellasist.pl/api/v1`;
  return async (sciezka) => {
    for (let proba = 1; ; proba++) {
      const r = await fetch(baza + sciezka, { headers: { apiKey: klucz, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      if ((r.status === 429 || r.status >= 500) && proba < 4) { await sleep(2000 * proba); continue; }
      if (!r.ok) throw new Error(`Sellasist ${sciezka}: HTTP ${r.status}`);
      await sleep(PAUZA_MS);
      return r.json();
    }
  };
}

async function synchronizujSellasist({ log = console.error } = {}) {
  const get = klient();
  if (!get) return { pominiete: 'brak kluczy Sellasist' };
  const { db, stan } = require('./db');
  const zapisz = db.prepare(`INSERT INTO sellasist (id, zewn_id, zewn_typ, status, przewoznik, numer_listu, faktura, data, pobrano)
      VALUES (@id, @zewn_id, @zewn_typ, @status, @przewoznik, @numer_listu, @faktura, @data, CURRENT_TIMESTAMP)
      ON CONFLICT (id) DO UPDATE SET zewn_id = excluded.zewn_id, zewn_typ = excluded.zewn_typ, status = excluded.status,
        przewoznik = excluded.przewoznik, numer_listu = excluded.numer_listu, faktura = excluded.faktura, data = excluded.data,
        pobrano = CURRENT_TIMESTAMP`);
  const znane = (id) => !!db.prepare('SELECT 1 FROM sellasist WHERE id = ?').get(id);
  const pobierz = async (id) => { const w = m.wierszSellasist(await get(`/orders/${id}`)); if (w) zapisz.run(w); return w; };
  const w = { nowe: 0, wstecz: 0, odswiezone: 0, bledy: 0 };

  // A. nowe
  const maxId = db.prepare('SELECT MAX(id) n FROM sellasist').get().n || 0;
  if (maxId) {
    let budzet = LIMIT_NOWYCH;
    for (let offset = 0; budzet > 0; offset += 50) {
      const lista = await get(`/orders?offset=${offset}&limit=50`);
      if (!Array.isArray(lista) || !lista.length) break;
      let koniec = false;
      for (const o of lista) {
        if (Number(o.id) <= maxId) { koniec = true; continue; }
        if (znane(Number(o.id))) continue;
        try { await pobierz(o.id); w.nowe++; } catch (e) { w.bledy++; log(`[obsluga] Sellasist ${o.id}: ${e.message}`); }
        if (--budzet <= 0) break;
      }
      if (koniec) break;
    }
  }

  // B. uzupełnienie wstecz
  if (!stan.get('sellasist_wstecz_koniec')) {
    let offset = Number(stan.get('sellasist_wstecz_offset')) || 0;
    let budzet = LIMIT_WSTECZ;
    const granica = Date.now() - DNI_WSTECZ * 86400e3;
    let skonczone = false;
    while (budzet > 0) {
      const lista = await get(`/orders?offset=${offset}&limit=50`);
      if (!Array.isArray(lista) || !lista.length) { skonczone = true; break; }
      for (const o of lista) {
        if (Date.parse(String(o.date || '').replace(' ', 'T')) < granica) { skonczone = true; break; }
        if (znane(Number(o.id))) continue;
        try { await pobierz(o.id); w.wstecz++; } catch (e) { w.bledy++; log(`[obsluga] Sellasist ${o.id}: ${e.message}`); }
        budzet--;
      }
      if (skonczone) break;
      offset += 50;
      if (budzet <= 0) break;
    }
    stan.set('sellasist_wstecz_offset', offset);
    if (skonczone) stan.set('sellasist_wstecz_koniec', new Date().toISOString());
  }

  // C. odświeżenie (czekamy na numer listu / fakturę)
  const doOdswiez = db.prepare('SELECT * FROM sellasist WHERE numer_listu IS NULL OR faktura IS NULL ORDER BY id DESC LIMIT 2000').all()
    .filter((x) => m.trzebaOdswiezyc(x)).slice(0, LIMIT_ODSWIEZ);
  for (const x of doOdswiez) {
    try { await pobierz(x.id); w.odswiezone++; } catch (e) { w.bledy++; log(`[obsluga] Sellasist ${x.id}: ${e.message}`); }
  }
  w.w_indeksie = db.prepare('SELECT COUNT(*) n FROM sellasist').get().n;
  stan.set('sellasist_ostatni', JSON.stringify({ czas: new Date().toISOString(), ...w }));
  return w;
}

// Zamówienie Sellasist dla numeru z wątku (najnowsze pasujące).
function znajdzDlaNumeru(db, nr) {
  if (!nr) return null;
  const rdzen = String(nr).trim().replace(/-[A-Za-z]$/, '');
  const kand = db.prepare(`SELECT * FROM sellasist WHERE zewn_id = ? OR zewn_id LIKE ? OR zewn_id = ? ORDER BY id DESC LIMIT 5`)
    .all(String(nr).trim(), `${rdzen}%`, rdzen);
  return kand.find((k) => m.pasujeNumer(nr, k.zewn_id)) || null;
}

module.exports = { synchronizujSellasist, znajdzDlaNumeru };

if (require.main === module) {
  synchronizujSellasist().then((w) => console.log(JSON.stringify(w))).catch((e) => { console.error(e); process.exitCode = 1; });
}
