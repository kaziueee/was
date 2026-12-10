'use strict';

// Kontrola stanów ofert na rynkach (2026-12-01) — czysta logika, bez bazy, GT i API (testy: test/kontrola-stanu-model.test.js).
//
// Po co: stan ofert na rynkach aktualizuje integracja (Sellasist / BaseLinker), a WMS tego nie widzi. Gdy oferta nie
// jest z niczym powiązana (BaseLinker: „ID produktu 0”) albo synchronizacja stanu jest wyłączona, oferta sprzedaje
// z ilością z dnia wystawienia. Tak przyszły nadsprzedaże 01.12: NER11603 na Erli (kopia z 26.11 z 50 szt., nigdy
// niepowiązana — 48 szt. przy 1 w GT) i NER0314 na Kauflandzie. Przegląd BaseLinkera tego dnia: 11 aktywnych ofert
// Kauflandu DE i 46 nieaktywnych kopii Erli bez powiązania; 264 z 855 ofert Kauflandu wystawionych z WMS 09.11 miało
// ilość dokładnie taką, jak przy wystawieniu (MAGI008324: 7680 szt. przy 5956 w GT).
//
// Dwa rodzaje problemu:
//   zero       — aktywna oferta z ilością > 0, a dostępne w GT (Razem − rezerwacje; zestaw: ze składników) ≤ 0.
//                Każda sprzedaż = anulowanie z naszej strony. Ten wiersz trzeba załatwić od ręki.
//   zamrozona  — oferta wystawiona z WMS (tabela `wystawienia`), której ilość od wystawienia ani drgnęła, choć minęła
//                doba, a w GT jest MNIEJ. Znak, że oferty nikt nie synchronizuje — dziś może nie szkodzić
//                (dużo w GT), ale do zera nie zejdzie sama.
// Oferta bywa jednym i drugim (wtedy `zero` + flaga `zamrozona`).
//
// Czego NIE sprawdzamy: FBA (stan trzyma Amazon), Allegro CZ/SK/HU (ta sama oferta co PL — liczyłaby się czterokrotnie),
// oferty bez dopasowania do GT (nie wiemy, jaki to towar) i towary, o których GT nic nie powiedział (nie zgadujemy zera).

const MIN_WIEK_ZAMROZENIA_H = 24;     // wcześniej integracja mogła po prostu jeszcze nie zdążyć
const POMIJANE_PLATFORMY = new Set(['allegro_zagr']);

// '2026-11-09 21:14:37' (SQLite, UTC) albo ISO → ms
function czasMs(t) {
  if (!t) return NaN;
  const s = String(t);
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
}

const kluczOferty = (o) => `${o.platforma}|${o.rynek}|${String(o.sku || '').trim().toUpperCase()}`;

// Ostatnie udane wystawienie na klucz oferty (odrzucone i błędy nie liczą się — oferta wtedy nie powstała).
function mapaWystawien(wystawienia) {
  const m = new Map();
  for (const w of wystawienia || []) {
    if (['odrzucone', 'blad'].includes(w.status)) continue;
    const k = kluczOferty(w);
    const byl = m.get(k);
    if (!byl || czasMs(w.czas) > czasMs(byl.czas)) m.set(k, w);
  }
  return m;
}

// oferty: [{ platforma, rynek, sku, tw_id, nazwa?, ilosc, aktywna, kanal?, widziana? }]
// gt: Map tw_id → { dostepne, symbol?, zestaw? }
// wystawienia: [{ platforma, rynek, sku, ilosc, czas, status }]
function sprawdz({ oferty, gt, wystawienia = [], teraz = Date.now() }) {
  const wyst = mapaWystawien(wystawienia);
  const lista = [];
  let sprawdzone = 0;
  for (const o of oferty || []) {
    if (!o || POMIJANE_PLATFORMY.has(o.platforma) || o.kanal === 'AMAZON_EU') continue;
    if (!o.aktywna) continue;
    const ilosc = Number(o.ilosc);
    if (!(ilosc > 0) || o.tw_id == null) continue;
    const g = gt.get(Number(o.tw_id));
    if (!g || !Number.isFinite(Number(g.dostepne))) continue;
    sprawdzone++;
    const dostepne = Number(g.dostepne);
    const w = wyst.get(kluczOferty(o));
    const wiekH = w ? (teraz - czasMs(w.czas)) / 3600e3 : null;
    // Tylko ponad GT: oferta zamrożona PONIŻEJ GT to w praktyce ta, której stan w BaseLinkerze się nie ruszył, a BL
    // liczy stan inaczej niż Razem − rezerwacje (pomiar 01.12: 686 kopii Erli „bez zmian”, z czego ponad GT tylko 3).
    // Nadsprzedażą grozi wyłącznie oferta, która obiecuje więcej, niż mamy.
    const zamrozona = !!w && Number(w.ilosc) === ilosc && wiekH >= MIN_WIEK_ZAMROZENIA_H && ilosc > dostepne;
    const zero = dostepne <= 0;
    if (!zero && !zamrozona) continue;
    lista.push({
      rodzaj: zero ? 'zero' : 'zamrozona',
      zamrozona,
      platforma: o.platforma, rynek: o.rynek, sku: o.sku, tw_id: Number(o.tw_id),
      // do zerowania (pricing/zerowanie.js): id wiersza oferty, numer oferty na rynku (Allegro, Erli), pewność powiązania
      oferta_id: o.id ?? null, asin: o.asin ?? null, dopasowanie: o.dopasowanie ?? null,
      symbol: g.symbol || null, nazwa: o.nazwa || null, zestaw: !!g.zestaw,
      ilosc, dostepne, nadwyzka: ilosc - Math.max(dostepne, 0),
      wystawiona: w ? { czas: w.czas, ilosc: Number(w.ilosc), kto: w.kto || null } : null,
      widziana: o.widziana || null,
    });
  }
  // Najpierw zera (każda sprzedaż to anulowanie), potem zamrożone z nadwyżką nad GT, od największej.
  const waga = (x) => (x.rodzaj === 'zero' ? 0 : x.nadwyzka > 0 ? 1 : 2);
  lista.sort((a, b) => waga(a) - waga(b) || b.nadwyzka - a.nadwyzka || String(a.sku).localeCompare(String(b.sku)));
  return { lista, sprawdzone, liczniki: policz(lista) };
}

function policz(lista) {
  const l = { zero: 0, zamrozona: 0, platformy: {} };
  for (const x of lista) {
    l[x.rodzaj]++;
    const p = (l.platformy[x.platforma] ||= { zero: 0, zamrozona: 0 });
    p[x.rodzaj]++;
  }
  return l;
}

// Produkt Erli (POST /products/_search) → wiersz oferty. tw_id dokleja wołający (symbol GT = SKU produktu).
function ofertaErli(p, twIdPoSymbolu, teraz = new Date().toISOString()) {
  const sku = String(p?.sku || '').trim();
  return {
    platforma: 'erli', rynek: 'PL', sku, tw_id: twIdPoSymbolu.get(sku.toUpperCase()) ?? null,
    asin: p?.externalId != null ? String(p.externalId) : null, dopasowanie: 'wprost',   // tw_id po symbolu = SKU
    ilosc: Number(p?.stock) || 0, aktywna: p?.status === 'active' && !p?.archived, widziana: teraz,
  };
}

// Oferta Media Expert (OF21, pricing/mediaexpert-stan.js) → wiersz oferty. Jak Erli: lista na żywo, SKU = symbol GT
// (oferty zakłada BaseLinker / WMS z symbolem), tw_id dokleja wołający.
function ofertaMediaExpert(o, twIdPoSymbolu, teraz = new Date().toISOString()) {
  const sku = String(o?.shop_sku || '').trim();
  return {
    platforma: 'mediaexpert', rynek: 'PL', sku, tw_id: twIdPoSymbolu.get(sku.toUpperCase()) ?? null,
    asin: o?.offer_id != null ? String(o.offer_id) : null, dopasowanie: 'wprost',
    ilosc: Number(o?.quantity) || 0, aktywna: o?.active === true, widziana: teraz,
  };
}

// Oferta Von Halsky (vonhalsky-stan.plaska) → wiersz jak z `oferty`. id oferty (UUID) w `asin` — zerowanie po nim.
function ofertaVonHalsky(o, twIdPoSymbolu, teraz = new Date().toISOString()) {
  const sku = String(o?.sku || '').trim();
  return {
    platforma: 'vonhalsky', rynek: 'PL', sku, tw_id: twIdPoSymbolu.get(sku.toUpperCase()) ?? null,
    asin: o?.offer_id != null ? String(o.offer_id) : null, dopasowanie: 'wprost',
    ilosc: Number(o?.quantity) || 0, aktywna: o?.status === 'PUBLISHED', widziana: teraz,
  };
}

module.exports = { sprawdz, ofertaErli, ofertaMediaExpert, ofertaVonHalsky, mapaWystawien, czasMs, MIN_WIEK_ZAMROZENIA_H };
