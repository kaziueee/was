'use strict';

// InPost Von Halsky (marketplace InPost Pay; w GT źródło `inpsa`, kanał INPOST_PAY) — odczyt naszych ofert i zerowanie
// stanu dla Kontroli stanów (pricing/kontrola-stanu.js) i zamykania ofert przy zerze w GT (pricing/zerowanie.js).
// Dodane 2026-12-10 po nadsprzedaży FPHNC10: dostępne w GT spadło do 0 04.12, a oferta Von Halsky trzymała 6 szt.
// (ostatnia zmiana oferty 16.11) i 09.12 przyszły 3 zamówienia bez towaru. Ofertę prowadzi BaseLinker (moduł Ceny/Stany);
// pozostałe 2852 opublikowane oferty miały tego dnia ilość ≤ GT, więc to pojedyncze zerwane powiązanie, nie cały kanał.
//
// API sprzedawcy: portal https://inpsa-api-portal.inpost-group.com (OpenAPI w gokart-api.html, wytyczne integracji).
//   Token  POST https://account.inpost-group.com/oauth2/token — client_credentials (Basic), zakresy api:offers:read/write.
//          Klient i zakresy zakłada się w panelu sprzedawcy InPost (user 2026-12-10). Token ważny 10 min.
//   Lista  GET  /inpsa/v1/organizations/{org}/offers?offerStatus=PUBLISHED&limit=100&offset=…
//          (status PENDING / REJECTED / PUBLISHED / CLOSED / SOLDOUT; product.sku = symbol GT, stock.quantity)
//   Oferta GET  /inpsa/v1/organizations/{org}/offers/{offerId}
//   Stan   PATCH /inpsa/v1/organizations/{org}/offers/stocks  [{ offerId, stock: { quantity, unit } }] — zmienia
//          WYŁĄCZNIE ilość; asynchronicznie (commandId, status PENDING/SUCCESS/FAILURE), wynik:
//          GET /inpsa/v1/organizations/{org}/offers/commands/{commandId}. Oferta przy 0 szt. przechodzi w SOLDOUT.
//   Limity per organizacja (X-RateLimit-*, 429 + Retry-After). `/v1/organizations` jest tylko dla integratorów —
//   sprzedawca podaje organizationId z panelu (VONHALSKY_ORG).
//
// Konfiguracja: VONHALSKY_CLIENT_ID, VONHALSKY_CLIENT_SECRET (na SRV w .env.dpapi), VONHALSKY_ORG.

const URL_API = () => String(process.env.VONHALSKY_API_URL || 'https://api.inpost-group.com/inpsa').replace(/\/+$/, '');
const URL_TOKEN = () => process.env.VONHALSKY_TOKEN_URL || 'https://account.inpost-group.com/oauth2/token';
const skonfigurowany = () => !!(process.env.VONHALSKY_CLIENT_ID && process.env.VONHALSKY_CLIENT_SECRET && process.env.VONHALSKY_ORG);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_CZEKANIE_MS = 60_000;
const ZAKRESY = 'api:offers:read api:offers:write';

let token = null, tokenDo = 0;

async function pobierzToken() {
  if (token && Date.now() < tokenDo - 30_000) return token;
  const basic = Buffer.from(`${process.env.VONHALSKY_CLIENT_ID}:${process.env.VONHALSKY_CLIENT_SECRET}`).toString('base64');
  const r = await fetch(URL_TOKEN(), {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: ZAKRESY }).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.access_token) throw new Error(`Von Halsky: token HTTP ${r.status} ${j?.error || ''} — sprawdź VONHALSKY_CLIENT_ID / _SECRET i zakresy w panelu`);
  token = j.access_token;
  tokenDo = Date.now() + (Number(j.expires_in) || 600) * 1000;
  return token;
}

async function api(sciezka, { metoda = 'GET', query = null, body = undefined, proby = 5, timeoutMs = 60_000 } = {}) {
  if (!skonfigurowany()) throw new Error('Von Halsky: brak VONHALSKY_CLIENT_ID / VONHALSKY_CLIENT_SECRET / VONHALSKY_ORG');
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '')).toString() : '';
  const url = `${URL_API()}/v1/organizations/${encodeURIComponent(process.env.VONHALSKY_ORG)}/${sciezka}${qs}`;
  for (let i = 1; ; i++) {
    let r, tekst;
    try {
      r = await fetch(url, {
        method: metoda,
        headers: { Authorization: `Bearer ${await pobierzToken()}`, Accept: 'application/json', 'Accept-Language': 'pl',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      tekst = await r.text();
    } catch (e) {
      if (i >= proby) throw new Error(`Von Halsky ${sciezka}: ${e.message}`);
      await sleep(2000 * i);
      continue;
    }
    if (r.status === 401 && i === 1) { token = null; continue; }   // token mógł wygasnąć między odczytem a wywołaniem
    if (r.status === 401 || r.status === 403) throw new Error(`Von Halsky ${sciezka}: HTTP ${r.status} — sprawdź zakresy klienta i VONHALSKY_ORG`);
    if (r.status === 429 || r.status >= 500) {
      const s = Number(r.headers.get('retry-after'));
      const ms = Number.isFinite(s) && s >= 0 ? s * 1000 + 500 : 3000 * i;
      if (i >= proby || ms > MAX_CZEKANIE_MS) throw new Error(`Von Halsky ${sciezka}: HTTP ${r.status}`);
      await sleep(ms);
      continue;
    }
    let j = null;
    try { j = tekst ? JSON.parse(tekst) : null; } catch { /* nie JSON */ }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Von Halsky ${sciezka}: HTTP ${r.status} ${(j && (j.errorMessage || j.message)) || String(tekst || '').slice(0, 200)}`);
    return j;
  }
}

// Spłaszczona oferta: { offer_id, sku, ean, status, quantity, unit, updated }.
function plaska(o) {
  return {
    offer_id: o?.id ?? null, sku: String(o?.product?.sku || '').trim(), ean: o?.product?.ean || null, status: o?.status || null,
    quantity: Number(o?.stock?.quantity) || 0, unit: o?.stock?.unit || 'UNIT', updated: o?.updatedAt || null,
  };
}

// Opublikowane oferty (tylko te sprzedają) → [plaska]. ~2900 ofert = ~29 stron.
async function oferty({ status = 'PUBLISHED' } = {}) {
  const wynik = [];
  for (let offset = 0; ; offset += 100) {
    const j = await api('offers', { query: { offerStatus: status, limit: 100, offset } });
    const dane = j?.data || [];
    for (const x of dane) wynik.push(plaska(x.offer));
    if (!dane.length || offset + 100 >= Number(j?.page?.total || 0)) break;
  }
  return wynik;
}

// Jedna oferta po id (świeży odczyt przed zerowaniem) → plaska | null.
async function oferta(offerId) {
  const j = await api(`offers/${encodeURIComponent(offerId)}`);
  return j?.offer ? plaska(j.offer) : null;
}

// Ilość 0 (PATCH /offers/stocks) i czekanie na wynik komendy — najwyżej ~30 s.
async function zerujStan(offerId, unit = 'UNIT') {
  const d = await api('offers/stocks', { metoda: 'PATCH', body: [{ offerId, stock: { quantity: 0, unit } }], proby: 3 });
  const k = Array.isArray(d) ? d.find((x) => x.offerId === offerId) || d[0] : null;
  if (!k?.commandId) return { ok: false, opis: `Von Halsky nie zwrócił komendy zmiany stanu: ${JSON.stringify(d).slice(0, 200)}` };
  let status = k.status;
  for (let i = 0; i < 6 && status === 'PENDING'; i++) {
    await sleep(5000);
    const st = await api(`offers/commands/${encodeURIComponent(k.commandId)}`);
    status = st?.status || status;
    if (status === 'FAILURE') {
      return { ok: false, opis: `Von Halsky odrzucił zmianę stanu: ${(st.errors || []).map((e) => e.message).join('; ').slice(0, 200) || k.commandId}` };
    }
  }
  if (status === 'FAILURE') return { ok: false, opis: `Von Halsky odrzucił zmianę stanu (komenda ${k.commandId})` };
  return { ok: true, opis: status === 'SUCCESS' ? `Von Halsky: ilość 0 (komenda ${k.commandId})` : `Von Halsky: zmiana stanu przyjęta, jeszcze w toku (${k.commandId})` };
}

module.exports = { skonfigurowany, api, oferty, oferta, zerujStan, plaska };
