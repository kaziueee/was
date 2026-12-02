'use strict';

// Klient HTTP do mostu C# (bridge/GtBridge), ktory rozmawia z Subiekt GT przez Sfere.
// Adres mostu zgodny z CLAUDE.md ("Most C# - endpointy localhost:5000").

const BASE_URL = process.env.GT_BRIDGE_URL ?? 'http://localhost:5000';

// Wywoluje most C#. Nigdy nie rzuca na bledach sieciowych/HTTP - zwraca {ok, status, dane, blad},
// zeby wywolujacy mogl zdecydowac co zrobic z ruchem w kolejce (np. zostawic status 'pending').
async function wywolaj(sciezka, opcje = {}) {
  try {
    const res = await fetch(`${BASE_URL}${sciezka}`, {
      ...opcje,
      headers: { 'Content-Type': 'application/json', ...(opcje.headers ?? {}) },
    });

    let dane = null;
    try {
      dane = await res.json();
    } catch {
      // brak body (np. 204) - zostaw dane = null
    }

    return { ok: res.ok, status: res.status, dane, blad: null };
  } catch (err) {
    return { ok: false, status: 0, dane: null, blad: `Brak polaczenia z mostem GT (${BASE_URL}): ${err.message}` };
  }
}

// POST /api/mm - wystawia dokument MM w GT, zwraca numer dokumentu.
// magazyn_*_id (sl_Magazyn.mag_Id) sa tym, czym posluguje sie Sfera; symbole ida
// dodatkowo do logow/diagnostyki.
// uwagi = gotowa tresc Uwag dokumentu MM (Faza A#3): "WMS-RUCH:<id> | kto | kiedy". Most
// wpisuje ja do dok_Uwagi. Zawiera klucz idempotencji (przy ponowieniu po zgubionej
// odpowiedzi HTTP odnajdujemy dokument zamiast wystawiac drugi) oraz slad kto/kiedy zrobil
// przesuniecie. Format buduje services/gt-dokumenty.js (budujUwagiMM / znajdzMMpoKluczu).
function wystawMM({ artykul_gt_id, magazyn_zrodlowy, magazyn_docelowy, magazyn_zrodlowy_id, magazyn_docelowy_id, ilosc, operator, uwagi }) {
  return wywolaj('/api/mm', {
    method: 'POST',
    body: JSON.stringify({ artykul_gt_id, magazyn_zrodlowy, magazyn_docelowy, magazyn_zrodlowy_id, magazyn_docelowy_id, ilosc, operator, uwagi }),
  });
}

// GET /api/stan/:magId - stany magazynowe z GT (do joba rozjazdow)
function pobierzStany(magId) {
  return wywolaj(`/api/stan/${encodeURIComponent(magId)}`);
}

// GET /api/artykul/:id - dane artykulu z kartoteki GT
function pobierzArtykul(artykulGtId) {
  return wywolaj(`/api/artykul/${encodeURIComponent(artykulGtId)}`);
}

// POST /api/zk - zamowienie od klienta (ZK). Body jak ZkRequest mostu (kontrahent_id, magazyn_id, rezerwacja,
// uwagi z kluczem, pozycje [{tw_id, ilosc, cena_netto}], podglad).
function zalozZk(zk) {
  return wywolaj('/api/zk', { method: 'POST', body: JSON.stringify(zk) });
}

// POST /api/zk/usun - usuwa ZK zalozone przez WMS; most odmawia, gdy w uwagach nie ma klucza "WMS-...".
function usunZk({ dok_id, klucz }) {
  return wywolaj('/api/zk/usun', { method: 'POST', body: JSON.stringify({ dok_id, klucz }) });
}

// POST /api/zk/numer-oryginalny - numer oryginalu (dok_NrPelnyOryg, max 30 znakow) w ZK z WMS; straznik jak przy usuwaniu.
function ustawNumerZk({ dok_id, klucz, numer_oryginalny }) {
  return wywolaj('/api/zk/numer-oryginalny', { method: 'POST', body: JSON.stringify({ dok_id, klucz, numer_oryginalny }) });
}

// POST /api/towar/cena - cena sprzedazy towaru przez Sfere (dzis most przyjmuje tylko poziom 3 = Specjalna / sklep).
// oczekiwana_brutto = cena, ktora WMS widzial przed decyzja; inna w Subiekcie = odmowa 409 (ktos ja zmienil).
// podglad = Sfera ustawia i odczytuje netto, ale zamyka bez zapisu.
function ustawCene({ tw_id, poziom, brutto, oczekiwana_brutto, podglad = false }) {
  return wywolaj('/api/towar/cena', {
    method: 'POST',
    body: JSON.stringify({ tw_id, poziom, brutto, oczekiwana_brutto, podglad }),
  });
}

// POST /api/montaz - montaz zestawu: RW skladnikow + PW zestawu po cenie z RW. Body jak MontazRequest mostu
// (zestaw_id, ilosc, magazyn_id, kategoria_id, klucz "WMS-MONTAZ:...", opis, skladniki [{tw_id, ilosc}], podglad).
function zmontuj(montaz) {
  return wywolaj('/api/montaz', { method: 'POST', body: JSON.stringify(montaz) });
}

module.exports = { wystawMM, pobierzStany, pobierzArtykul, zalozZk, usunZk, ustawNumerZk, ustawCene, zmontuj };
