'use strict';

// Zamówienia Amazon do wątków pocztowych (kupujący pisze z @marketplace.amazon.* z numerem zamówienia w temacie).
// Źródło: SP-API Orders (pricing/amazon.js — klucze repricera), TYLKO ODCZYT: getOrder + getOrderItems.
// Sonda 2026-11-29: aplikacja ma dostęp; pola: OrderStatus, FulfillmentChannel (MFN), ShipServiceLevel, PurchaseDate,
// LatestShipDate, Earliest/LatestDeliveryDate, OrderTotal, MarketplaceId, NumberOfItemsShipped/Unshipped;
// pozycje: Title, SellerSKU, ASIN, QuantityOrdered/Shipped, ItemPrice, BuyerRequestedCancel. Numeru przesyłki brak.
//
// Odpowiedź zawiera też ShippingAddress i BuyerInfo — NIE zapisujemy ich (minimalizacja danych): mapowanie niżej
// bierze wyłącznie pola o zamówieniu. Zapis: obsluga.db `zamowienia` (konto 'AMAZON', id = numer Amazon).


const RYNEK_ID = {
  A1PA6795UKMFR9: 'DE', A13V1IB3VIYZZH: 'FR', APJ6JRA9NG5V4: 'IT', A1RKKUPIHCS9HS: 'ES', A1805IZSGTT6HS: 'NL', A1C3SOZRARQ6R3: 'PL',
  A2NODRKZP88ZB9: 'SE', AMEN7PMS3EDWL: 'BE', A1F83G8C2ARO7P: 'UK',
};
const KONCOWE = new Set(['Shipped', 'Canceled', 'Unfulfillable', 'InvoiceUnconfirmed']);
const ODSWIEZ_CO_MS = 30 * 60_000;
const NA_PRZEBIEG = 30;                     // getOrder ma ciasny limit — reszta w kolejnych przebiegach

// Czyste: odpowiedź getOrder + pozycje → wiersz `zamowienia` (bez adresu i danych kupującego).
function wierszZamowienia(o, pozycje = []) {
  if (!o?.AmazonOrderId) return null;
  const rynek = RYNEK_ID[o.MarketplaceId] || null;
  return {
    id: String(o.AmazonOrderId), konto: 'AMAZON', kupujacy_login: null,
    status: o.OrderStatus || null,
    realizacja: o.OrderStatus || null,
    rynek: rynek ? `amazon-${rynek}` : null,
    dostawa: o.ShipServiceLevel || null,
    kwota: o.OrderTotal?.Amount != null ? Number(o.OrderTotal.Amount) : null,
    waluta: o.OrderTotal?.CurrencyCode || null,
    kupiono: o.PurchaseDate || null,
    zmieniono: o.LastUpdateDate || null,
    termin_wysylki: o.LatestShipDate || null,
    dostawa_od: o.EarliestDeliveryDate || null,
    dostawa_do: o.LatestDeliveryDate || null,
    pozycje: JSON.stringify((pozycje || []).map((p) => ({
      oferta_id: p.SellerSKU ? String(p.SellerSKU) : null, asin: p.ASIN || null, nazwa: p.Title || null,
      ilosc: Number(p.QuantityOrdered) || 0, wyslano: Number(p.QuantityShipped) || 0,
      cena: p.ItemPrice?.Amount != null ? Number(p.ItemPrice.Amount) : null, waluta: p.ItemPrice?.CurrencyCode || null,
      anulowanie_klienta: p.BuyerRequestedCancel?.IsBuyerRequestedCancel === 'true' || p.BuyerRequestedCancel?.IsBuyerRequestedCancel === true,
    }))),
  };
}

// Czy zamówienie trzeba pobrać: nieznane albo niekońcowe i dawno nie odświeżane.
function trzebaPobrac(zapisane, teraz = Date.now()) {
  if (!zapisane) return true;
  if (KONCOWE.has(zapisane.status)) return false;
  const t = Date.parse(String(zapisane.pobrano || '').replace(' ', 'T') + (String(zapisane.pobrano || '').includes('T') ? '' : 'Z'));
  return !Number.isFinite(t) || teraz - t >= ODSWIEZ_CO_MS;
}

async function odswiezZamowieniaAmazon({ log = console.error } = {}) {
  if (!process.env.SPAPI_REFRESH_TOKEN) return { pobrane: 0, pominiete: 'brak kluczy SP-API' };
  const { db, zapisz } = require('./db');            // dopiero tu — czyste funkcje (testy) nie dotykają SQLite
  const amazon = require('../pricing/amazon');
  const numery = db.prepare(`SELECT DISTINCT zamowienie_id AS nr FROM watki WHERE kanal = 'amazon' AND zamowienie_id IS NOT NULL
    ORDER BY ostatnia DESC`).all().map((r) => r.nr);
  let pobrane = 0, bledy = 0;
  for (const nr of numery) {
    if (pobrane >= NA_PRZEBIEG) break;
    const zapisane = db.prepare('SELECT status, pobrano FROM zamowienia WHERE id = ?').get(nr);
    if (!trzebaPobrac(zapisane)) continue;
    try {
      const o = (await amazon.api('GET', `/orders/v0/orders/${encodeURIComponent(nr)}`)).payload;
      const poz = (await amazon.api('GET', `/orders/v0/orders/${encodeURIComponent(nr)}/orderItems`)).payload?.OrderItems || [];
      const w = wierszZamowienia(o, poz);
      if (w) { zapisz('zamowienia', w); pobrane++; }
    } catch (e) {
      bledy++;
      log(`[obsluga] Amazon zamówienie ${nr}: ${String(e.message).slice(0, 200)}`);
      if (/40[13]/.test(String(e.message))) break;      // brak uprawnień — nie męczymy API
    }
  }
  return { pobrane, bledy };
}

module.exports = { wierszZamowienia, trzebaPobrac, odswiezZamowieniaAmazon, RYNEK_ID };
