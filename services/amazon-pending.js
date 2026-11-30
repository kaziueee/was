'use strict';

// Job: rezerwacja zamówień Amazon w statusie Pending przez ZK w GT (logika i uzasadnienie: amazon-pending-model.js).
// Chodzi w workerze WMS-Pricing (klucze SP-API, poza głównym wątkiem WMS-Node — zasada 7).
//
// Odczyt: SP-API Orders (getOrders Pending, getOrderItems, getOrder) + SELECT-y do GT.
// Zapis: WYŁĄCZNIE przez most — POST /api/zk (nowe ZK z rezerwacją) i POST /api/zk/usun (most sam sprawdza
// klucz w uwagach). Tryb z AMAZON_PENDING_ZK: '1' = zapis, 'podglad' = same decyzje w logu, inne = wyłączone.
// Kontrahent ZK: AMAZON_PENDING_KH_ID (kh_Id w GT, bez niego zapis odmawia), magazyn: AMAZON_PENDING_MAG_ID (4 = K4).

const model = require('./amazon-pending-model');

const NA_PRZEBIEG = 80;                         // limit zapytań o pozycje / statusy na przebieg
// Limit zapisów przez most na przebieg (załóż + usuń razem). Most obsługuje Sferę jednym wątkiem: 51 ZK naraz przy
// pierwszym przebiegu (pomiar 30.11) zatrzymałoby MM z Zebr na minutę (zasada 7). 10 × ~1 s co 5 min = zaległość
// schodzi w ~25 min, a w normalnym ruchu to i tak kilka ZK na przebieg.
const ZAPISOW_NA_PRZEBIEG = Number(process.env.AMAZON_PENDING_NA_PRZEBIEG) || 10;
const DNI_PENDING = 35;
const ODSTEP_MS = 2100;                         // getOrderItems / getOrder: 0,5 zapytania/s
const NUMER_W_TEKSCIE = /\d{3}-\d{7}-\d{7}/g;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pobierzPending(amazon) {
  const ids = Object.values(amazon.RYNKI_AMAZON).map((r) => r.id).join(',');
  const od = new Date(Date.now() - DNI_PENDING * 864e5).toISOString();
  const out = [];
  let next = null;
  do {
    const q = next ? `NextToken=${encodeURIComponent(next)}&MarketplaceIds=${ids}`
      : `MarketplaceIds=${ids}&OrderStatuses=Pending&CreatedAfter=${od}`;
    const p = (await amazon.api('GET', `/orders/v0/orders?${q}`)).payload || {};
    for (const o of p.Orders || []) out.push({ nr: String(o.AmazonOrderId), kupiono: o.PurchaseDate, pozycje: null });
    next = p.NextToken;
    if (next) await sleep(3000);
  } while (next);
  return out;
}

// Nasze ZK (klucz na początku uwag) + czy mają FS.
async function pobierzNasze(query) {
  const r = await query(`SELECT d.dok_Id, d.dok_NrPelny, d.dok_Uwagi, d.dok_Status, d.dok_DataWyst, d.dok_NrPelnyOryg,
      CASE WHEN EXISTS (SELECT 1 FROM dok__Dokument f WHERE f.dok_DoDokId = d.dok_Id AND f.dok_Typ = 2) THEN 1 ELSE 0 END AS ma_fs
    FROM dok__Dokument d WHERE d.dok_Typ = 16 AND d.dok_Uwagi LIKE @p`, { p: `${model.PREFIKS}%` });
  return r.recordset.map((d) => ({
    dok_id: d.dok_Id, nr: model.numerZKlucza(d.dok_Uwagi), numer: d.dok_NrPelny,
    otwarte: d.dok_Status === 7, ma_fs: !!d.ma_fs, utworzono: new Date(d.dok_DataWyst).toISOString(), oryg: d.dok_NrPelnyOryg || '',
  })).filter((z) => z.nr);
}

// Numery Amazona, dla których integracja (Sellasist / BaseLinker) ma już ZK — numer siedzi w uwagach ZK
// (pomiar 30.11: 8328 ZK z 75 dni). Nasze ZK odsiewamy po prefiksie.
async function pobierzZIntegracji(query) {
  // Numer bywa też w numerze oryginalnym (natywna IDEA: „Am302-…_IDEA”, zob. services/kanaly.js) — sprawdzamy oba pola.
  const WZOR = "'%[0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9]%'";
  const r = await query(`SELECT d.dok_Uwagi, d.dok_NrPelnyOryg FROM dok__Dokument d
    WHERE d.dok_Typ = 16 AND d.dok_DataWyst >= DATEADD(day, -@dni, GETDATE())
      AND (d.dok_Uwagi LIKE ${WZOR} OR d.dok_NrPelnyOryg LIKE ${WZOR}) AND ISNULL(d.dok_Uwagi, '') NOT LIKE @p`,
  { dni: DNI_PENDING + 5, p: `${model.PREFIKS}%` });
  const s = new Set();
  for (const d of r.recordset) {
    for (const n of `${d.dok_Uwagi || ''} ${d.dok_NrPelnyOryg || ''}`.match(NUMER_W_TEKSCIE) || []) s.add(n);
  }
  return s;
}

// symbol → tw_Id oraz tw_Id → cena netto (Specjalna, a bez niej Detaliczna) — patrz pozycjeZk w modelu.
async function mapaSymboli(query, symbole) {
  const m = new Map();
  const ceny = new Map();
  const lista = [...new Set(symbole.filter(Boolean))];
  for (let i = 0; i < lista.length; i += 500) {
    const czesc = lista.slice(i, i + 500);
    const r = await query(`SELECT t.tw_Id, t.tw_Symbol, c.tc_CenaNetto3 AS c3, c.tc_CenaNetto1 AS c1
      FROM tw__Towar t LEFT JOIN tw_Cena c ON c.tc_IdTowar = t.tw_Id WHERE t.tw_Symbol IN (${czesc.map((_, j) => '@s' + j).join(',')})`,
    Object.fromEntries(czesc.map((s, j) => ['s' + j, s])));
    for (const w of r.recordset) {
      m.set(w.tw_Symbol, w.tw_Id);
      const cena = Number(w.c3) > 0 ? Number(w.c3) : Number(w.c1) > 0 ? Number(w.c1) : 0;
      ceny.set(w.tw_Id, Math.round(cena * 100) / 100);
    }
  }
  return { twIdPoSymbolu: m, cenaNetto: ceny };
}

// Zamówienia, których zapis most odrzucił, czekają z rosnącą karencją: 2 min → 10 min → 60 min. Pierwszy błąd bywa
// przejściowy (0x80040F1E „nie można zapisać dokumentu” — 30.11 ZK przeszło przy ponowieniu w 254 ms), więc ponawiamy
// szybko; uparty przypadek nie może za to zapalać czerwonej kropki „Most” co minutę. W pamięci procesu: restart = od nowa.
const KARENCJA_MS = [2 * 60_000, 10 * 60_000, 60 * 60_000];
const odlozone = new Map();                     // nr → termin następnej próby
const nieudane = new Map();                     // nr → liczba kolejnych błędów
function odloz(nr, teraz) {
  const n = (nieudane.get(nr) || 0) + 1;
  nieudane.set(nr, n);
  odlozone.set(nr, teraz + KARENCJA_MS[Math.min(n, KARENCJA_MS.length) - 1]);
}

// tylko = Set numerów Amazona — przebieg ograniczony do nich (test na Z_KAJTEK jednym zamówieniem).
async function przebieg({ tryb = process.env.AMAZON_PENDING_ZK, log = console.error, tylko = null } = {}) {
  const zapis = tryb === '1';
  const kh = Number(process.env.AMAZON_PENDING_KH_ID) || 0;
  const mag = Number(process.env.AMAZON_PENDING_MAG_ID) || 4;
  if (zapis && !kh) return { blad: 'brak AMAZON_PENDING_KH_ID — ZK nie ma na kogo zakładać' };

  const amazon = require('../pricing/amazon');
  const { query } = require('./gt-sql');
  const most = require('./gt-bridge');

  const wZakresie = (o) => !tylko || tylko.has(o.nr);
  const pending = (await pobierzPending(amazon)).filter(wZakresie);
  const nasze = (await pobierzNasze(query)).filter(wZakresie);
  const zIntegracji = await pobierzZIntegracji(query);
  const trzymane = new Set(nasze.map((z) => z.nr));

  // Pozycje tylko dla Pending, które pójdą do założenia (oszczędność limitu getOrderItems).
  const doPozycji = pending.filter((o) => !trzymane.has(o.nr) && !zIntegracji.has(o.nr)).slice(0, NA_PRZEBIEG);
  for (const o of doPozycji) {
    const it = (await amazon.api('GET', `/orders/v0/orders/${encodeURIComponent(o.nr)}/orderItems`)).payload?.OrderItems || [];
    o.pozycje = it.map((i) => ({ sku: i.SellerSKU, ilosc: Number(i.QuantityOrdered) || 0 }));
    await sleep(ODSTEP_MS);
  }
  const zPozycjami = pending.filter((o) => o.pozycje);
  const { twIdPoSymbolu, cenaNetto } = await mapaSymboli(query, zPozycjami.flatMap((o) => o.pozycje.map((p) => p.sku)));

  // Status naszych ZK, których zamówienia nie ma już w Pending i nie ma ZK integracji.
  const pendingNr = new Set(pending.map((o) => o.nr));
  const statusy = new Map();
  for (const z of nasze.filter((x) => !pendingNr.has(x.nr) && !zIntegracji.has(x.nr)).slice(0, NA_PRZEBIEG)) {
    try {
      const o = (await amazon.api('GET', `/orders/v0/orders/${encodeURIComponent(z.nr)}`)).payload;
      if (o?.OrderStatus) statusy.set(z.nr, o.OrderStatus);
    } catch (e) { log(`[amazon-pending] status ${z.nr}: ${String(e.message).slice(0, 200)}`); }
    await sleep(ODSTEP_MS);
  }

  const d = model.decyzje({ pending: zPozycjami.concat(pending.filter((o) => !o.pozycje).map((o) => ({ ...o, pozycje: [] }))),
    nasze, zIntegracji, statusy, twIdPoSymbolu, cenaNetto });
  const wynik = { tryb: zapis ? 'zapis' : 'podglad', pending: pending.length, nasze: nasze.length,
    zalozone: [], usuniete: [], bledy: [], doSprawdzenia: d.doSprawdzenia, pominiete: d.pominiete,
    planZaloz: d.zaloz.length, planUsun: d.usun.length };
  if (!zapis) {
    for (const z of d.zaloz) log(`[amazon-pending] PODGLĄD załóż ZK ${z.nr}: ${z.pozycje.map((p) => `tw ${p.tw_id}×${p.ilosc} po ${p.cena_netto}`).join(', ')}`);
    for (const u of d.usun) log(`[amazon-pending] PODGLĄD usuń ZK dok_Id ${u.dok_id} (${u.nr}): ${u.powod}`);
    if (d.numer.length) log(`[amazon-pending] PODGLĄD numer oryginału do uzupełnienia w ${d.numer.length} ZK`);
    return wynik;
  }

  // Usunięcia najpierw — zwalniają rezerwację, a jest ich mało; reszta limitu na założenia.
  for (const u of d.usun.slice(0, ZAPISOW_NA_PRZEBIEG)) {
    const r = await most.usunZk({ dok_id: u.dok_id, klucz: model.klucz(u.nr) });
    if (r.ok && r.dane?.sukces) wynik.usuniete.push({ nr: u.nr, numer: r.dane.numer, powod: u.powod });
    else wynik.bledy.push({ nr: u.nr, akcja: 'usun', blad: r.dane?.blad || r.blad || `HTTP ${r.status}` });
  }
  const teraz = Date.now();
  for (const [nr, do_] of odlozone) if (do_ <= teraz) odlozone.delete(nr);
  const doZalozenia = d.zaloz.filter((z) => !odlozone.has(z.nr));
  wynik.odlozone = d.zaloz.length - doZalozenia.length;
  for (const z of doZalozenia.slice(0, Math.max(0, ZAPISOW_NA_PRZEBIEG - Math.min(d.usun.length, ZAPISOW_NA_PRZEBIEG)))) {
    const r = await most.zalozZk({ kontrahent_id: kh, magazyn_id: mag, rezerwacja: true, pozycje: z.pozycje, podglad: false,
      numer_oryginalny: z.nr, uwagi: `${model.klucz(z.nr)} | rezerwacja WMS: zamówienie Amazon czeka na płatność` });
    if (r.ok && r.dane?.sukces) { wynik.zalozone.push({ nr: z.nr, numer: r.dane.numer }); nieudane.delete(z.nr); continue; }
    wynik.bledy.push({ nr: z.nr, akcja: 'zaloz', blad: r.dane?.blad || r.blad || `HTTP ${r.status}` });
    odloz(z.nr, teraz);
    if (r.dane?.rodzaj !== 'biznesowy') break;              // błąd techniczny / brak mostu — nie dokładamy kolejnych
  }
  // Numer Amazona w numerze oryginału starszych ZK — z tego, co zostało z limitu zapisów.
  wynik.numery = 0;
  const zostalo = ZAPISOW_NA_PRZEBIEG - wynik.usuniete.length - wynik.zalozone.length - wynik.bledy.length;
  for (const n of d.numer.filter((x) => !odlozone.has(x.nr)).slice(0, Math.max(0, zostalo))) {
    const r = await most.ustawNumerZk({ dok_id: n.dok_id, klucz: model.klucz(n.nr), numer_oryginalny: n.nr });
    if (r.ok && r.dane?.sukces) { wynik.numery++; nieudane.delete(n.nr); continue; }
    wynik.bledy.push({ nr: n.nr, akcja: 'numer', blad: r.dane?.blad || r.blad || `HTTP ${r.status}` });
    odloz(n.nr, teraz);
    break;
  }
  return wynik;
}

module.exports = { przebieg };
