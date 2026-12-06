'use strict';

// Media Expert (Mirakl, operator TERG S.A., https://tergpl-prod.mirakl.net) — odczyt naszych ofert i zerowanie stanu
// dla Kontroli stanów (pricing/kontrola-stanu.js) i zamykania ofert przy zerze w GT (pricing/zerowanie.js).
// Dodane 2026-12-06 po nadsprzedaży XSH36656: dostępne w GT spadło do 0 05.12 rano, Empik / eMAG / Amazon zeszły do 0
// (stan prowadzi BaseLinker), a oferta ME trzymała ilość ponad dobę i 06.12 przyszło zamówienie bez towaru. To ten sam
// błąd integracji, co 03.12 (12 ofert ME z 1–2 szt. przy zerze w GT): zejście do 0 z Base często nie dochodzi do ME.
//
// Klucz MEDIAEXPERT_API_KEY (na SRV w .env.dpapi), nagłówek `Authorization: <klucz>` jak na Empiku. Pełny klient ME
// (ceny, wystawianie) powstaje osobno (gałąź media-expert) — tu tylko to, czego potrzebuje kontrola stanów.
//
// Wywołania:
//   OF21  GET  /api/offers?max=100&offset=…   lista ofert. ME dławi po ~10 stronach (429, Retry-After ~12 s, pomiar
//              06.12) — czekamy, ile każe, najwyżej MAX_CZEKANIE_MS; ~1500 ofert to ~30 s, przebieg kontroli co 30 min.
//   STO01 POST /api/offers/stock/imports      plik CSV `"offer-sku";"quantity"` — zmienia WYŁĄCZNIE ilość. Nie OF01/OF24:
//              ofertę prowadzi BaseLinker, a te importy zmieniają całą ofertę (OF24 resetuje pola, których nie wyślesz).
//   STO02 GET  /api/offers/stock/imports/{id}/status

const URL_API = () => String(process.env.MEDIAEXPERT_API_URL || 'https://tergpl-prod.mirakl.net').replace(/\/+$/, '');
const skonfigurowany = () => !!process.env.MEDIAEXPERT_API_KEY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_CZEKANIE_MS = 60_000;

async function api(sciezka, { metoda = 'GET', query = null, body = undefined, proby = 6, timeoutMs = 60_000 } = {}) {
  if (!skonfigurowany()) throw new Error('Media Expert: brak MEDIAEXPERT_API_KEY');
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '')).toString() : '';
  for (let i = 1; ; i++) {
    let r, tekst;
    try {
      r = await fetch(`${URL_API()}/api/${sciezka}${qs}`, {
        method: metoda, headers: { Authorization: process.env.MEDIAEXPERT_API_KEY, Accept: 'application/json' }, body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      tekst = await r.text();
    } catch (e) {
      if (i >= proby) throw new Error(`Media Expert ${sciezka}: ${e.message}`);
      await sleep(2000 * i);
      continue;
    }
    if (r.status === 401 || r.status === 403) throw new Error(`Media Expert ${sciezka}: HTTP ${r.status} — sprawdź MEDIAEXPERT_API_KEY`);
    if (r.status === 429 || r.status >= 500) {
      const s = Number(r.headers.get('retry-after'));
      const ms = Number.isFinite(s) && s >= 0 ? s * 1000 + 500 : 3000 * i;
      if (i >= proby || ms > MAX_CZEKANIE_MS) throw new Error(`Media Expert ${sciezka}: HTTP ${r.status}${r.status === 429 ? ` (limit, Retry-After ${r.headers.get('retry-after') ?? '?'} s)` : ''}`);
      await sleep(ms);
      continue;
    }
    let j = null;
    try { j = tekst ? JSON.parse(tekst) : null; } catch { /* nie JSON */ }
    if (!r.ok) throw new Error(`Media Expert ${sciezka}: HTTP ${r.status} ${(j && (j.message || j.error)) || String(tekst || '').slice(0, 200)}`);
    return j;
  }
}

// Wszystkie nasze oferty (OF21, z nieaktywnymi) → [{ offer_id, shop_sku, active, quantity }].
async function oferty() {
  const wynik = [];
  for (let offset = 0; ; offset += 100) {
    const j = await api('offers', { query: { max: 100, offset } });
    for (const o of j?.offers || []) wynik.push({ offer_id: o.offer_id, shop_sku: o.shop_sku, active: o.active === true, quantity: Number(o.quantity) || 0 });
    if (!(j?.offers?.length) || offset + 100 >= Number(j.total_count || 0)) break;
  }
  return wynik;
}

// Nasza oferta po SKU (OF21 z filtrem `sku`; porównanie i tak odsiewa, gdyby filtr został zignorowany).
async function ofertaPoSku(sku) {
  const k = String(sku || '').trim().toUpperCase();
  const j = await api('offers', { query: { sku, max: 100 } });
  return (j?.offers || []).filter((o) => String(o.shop_sku || '').trim().toUpperCase() === k);
}

// Ilość 0 importem samych stanów (STO01) i czekanie na wynik (STO02) — najwyżej ~30 s.
async function zerujStan(sku) {
  const s = String(sku).replace(/"/g, '""');
  const form = new FormData();
  form.append('file', new Blob([`"offer-sku";"quantity"\n"${s}";"0"\n`], { type: 'text/csv' }), 'stany-wms.csv');
  // Import stanów ME przyjmuje najwyżej ~raz na minutę (429, Retry-After ~50 s — pierwszy przebieg automatu 06.12: 2 z 7
  // przeszły, reszta „blad”). Czekamy, ile każe: powtórzony POST jest bezpieczny, ustawia to samo zero. Automat chodzi
  // poza kolejką przebiegów (async), więc czekanie nie wstrzymuje repricera.
  const d = await api('offers/stock/imports', { metoda: 'POST', body: form, proby: 4 });
  const id = d?.import_id;
  if (!id) return { ok: false, opis: `Media Expert nie zwrócił numeru importu stanów: ${JSON.stringify(d).slice(0, 200)}` };
  for (let i = 0; i < 6; i++) {
    await sleep(5000);
    const st = (await api(`offers/stock/imports/${encodeURIComponent(id)}/status`)) || {};
    if (st.status === 'COMPLETE') {
      return st.lines_in_error ? { ok: false, opis: `Media Expert odrzucił linię importu stanów ${id} (raport STO03)` }
        : { ok: true, opis: `Media Expert: ilość 0 (import stanów ${id})` };
    }
    if (/FAIL|CANCEL/i.test(String(st.status))) return { ok: false, opis: `Media Expert: import stanów ${id} — ${st.status}` };
  }
  return { ok: true, opis: `Media Expert: import stanów ${id} przyjęty, jeszcze w toku` };
}

module.exports = { skonfigurowany, api, oferty, ofertaPoSku, zerujStan };
