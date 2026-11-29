'use strict';

// Szkic odpowiedzi AI — wywołanie Claude API (oficjalne SDK @anthropic-ai/sdk) i zapis w db/obsluga.db (`szkice`).
// Czysta część (prompt, schemat, odczyt, koszt): obsluga/szkic-model.js. Projekt: docs/obsluga-klienta-allegro.md.
//
// - Klucz: ANTHROPIC_API_KEY z .env.dpapi (config/env). Bez klucza → błąd „brak klucza”, ekran działa dalej.
// - Model: OBSLUGA_AI_MODEL (domyślnie claude-opus-5-5), effort OBSLUGA_AI_EFFORT (domyślnie medium).
// - Odpowiedź w stałym kształcie (structured outputs, json_schema) — kod nie zgaduje formatu.
// - fallbacks: "default" — gdy filtr bezpieczeństwa modelu odmówi, API samo powtórzy zapytanie na modelu zalecanym
//   przez Anthropic (beta server-side-fallback-2026-07-01). Odmowa całego łańcucha = błąd „odmowa”.
// - Model NIE ma narzędzi: dostaje tekst, oddaje tekst. Nic nie wysyła, niczego nie zmienia.
// - Zapytanie trwa kilka–kilkanaście sekund; to czekanie na sieć, nie liczenie — nie blokuje wątku Zebr.

const { db } = require('./db');
const m = require('./szkic-model');

let klient = null;
function anthropic() {
  if (!process.env.ANTHROPIC_API_KEY) throw Object.assign(new Error('Brak klucza Claude API (ANTHROPIC_API_KEY) na serwerze.'), { kod: 'brak_klucza', status: 503 });
  if (!klient) {
    const A = require('@anthropic-ai/sdk');
    klient = new (A.default || A)({ timeout: 120_000, maxRetries: 2 });
  }
  return klient;
}

// Komunikat dla człowieka z błędu SDK (typowane klasy błędów, nie zgadywanie po tekście).
function opisBledu(e) {
  const A = require('@anthropic-ai/sdk');
  const K = A.default || A;
  if (e?.kod) return e.message;
  if (e instanceof K.AuthenticationError) return 'Klucz Claude API odrzucony — sprawdź klucz w Console.';
  if (e instanceof K.RateLimitError) return 'Za dużo zapytań do Claude API naraz — spróbuj za chwilę.';
  if (e instanceof K.BadRequestError) {
    const t = String(e.message || '');
    if (/credit|balance|billing/i.test(t)) return 'Brak środków na koncie Claude API (kredyty / limit wydatków).';
    return `Claude API odrzuciło zapytanie: ${t.slice(0, 200)}`;
  }
  if (e instanceof K.APIError) return `Błąd Claude API (${e.status ?? 'sieć'}): ${String(e.message || '').slice(0, 200)}`;
  return `Błąd szkicu: ${String(e?.message || e).slice(0, 200)}`;
}

// kontekst: { rodzaj: 'watek'|'sprawa', id, konto, watek?, sprawa?, wiadomosci, zamowienia, towary }
async function przygotujSzkic(kontekst, { wskazowka = '', kto = null } = {}) {
  const model = process.env.OBSLUGA_AI_MODEL || m.MODEL_DOMYSLNY;
  const effort = process.env.OBSLUGA_AI_EFFORT || 'medium';
  const wejscie = m.budujWejscie({ ...kontekst, wskazowka });
  const start = Date.now();
  const wiersz = { obiekt: kontekst.rodzaj, obiekt_id: String(kontekst.id), konto: kontekst.konto || null, kto, model, wskazowka: wskazowka || null };
  try {
    const r = await anthropic().beta.messages.create({
      model,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort, format: { type: 'json_schema', schema: m.SCHEMAT } },
      system: m.SYSTEM,
      messages: [{ role: 'user', content: wejscie }],
    });
    const wynik = m.odczytajOdpowiedz(r);
    const zapis = {
      ...wiersz, model: r.model || model, ...wynik, potrzebuje: JSON.stringify(wynik.potrzebuje),
      tokeny_we: r.usage?.input_tokens ?? null, tokeny_wy: r.usage?.output_tokens ?? null,
      koszt_usd: m.kosztUsd(r.model || model, r.usage), ms: Date.now() - start, blad: null,
    };
    const id = zapiszSzkic(zapis);
    return { id, ...wynik, model: zapis.model, koszt_usd: zapis.koszt_usd, ms: zapis.ms };
  } catch (e) {
    const opis = opisBledu(e);
    zapiszSzkic({ ...wiersz, ms: Date.now() - start, blad: opis });
    throw Object.assign(new Error(opis), { status: e?.status === 503 ? 503 : 502 });
  }
}

function zapiszSzkic(w) {
  const kol = Object.keys(w);
  return Number(db.prepare(`INSERT INTO szkice (${kol.join(', ')}) VALUES (${kol.map(() => '?').join(', ')})`).run(...kol.map((k) => w[k])).lastInsertRowid);
}

// Ostatni udany szkic dla wątku / sprawy (do pokazania po odświeżeniu ekranu).
function ostatniSzkic(obiekt, id) {
  const s = db.prepare(`SELECT * FROM szkice WHERE obiekt = ? AND obiekt_id = ? AND blad IS NULL ORDER BY id DESC LIMIT 1`).get(obiekt, String(id));
  if (!s) return null;
  let potrzebuje = [];
  try { potrzebuje = JSON.parse(s.potrzebuje || '[]'); } catch { /* stary wpis */ }
  return { ...s, potrzebuje };
}

module.exports = { przygotujSzkic, ostatniSzkic, opisBledu };
