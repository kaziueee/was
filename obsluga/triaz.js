'use strict';

// Triaż AI wątków pocztowych (klient / kontrahent / oferta / spam / powiadomienie + czy wymaga odpowiedzi).
// Czysta część: obsluga/triaz-model.js. Uruchamia go synchronizacja poczty (obsluga/sync-poczta.js) w workerze
// WMS-Pricing — po nowych mailach, najwyżej TRIAZ_NA_PRZEBIEG wątków naraz. Tylko tekst do modelu i etykieta w bazie:
// nic nie wysyła, nie kasuje i nie zmienia w skrzynce. Odfiltrowane wątki widać w filtrze „Odfiltrowane (AI)”.
// Model: OBSLUGA_AI_MODEL (claude-opus-5-5), effort low; OBSLUGA_TRIAZ=0 wyłącza.

const m = require('./triaz-model');
const { MODEL_DOMYSLNY, kosztUsd } = require('./szkic-model');

const TRIAZ_NA_PRZEBIEG = 60;

async function triazPoczty({ log = console.error } = {}) {
  if (!process.env.ANTHROPIC_API_KEY || process.env.OBSLUGA_TRIAZ === '0') return { ocenione: 0, pominiete: 'wyłączony / brak klucza' };
  const { db } = require('./db');
  const { trescPlatformy } = require('./szablony-model');
  const A = require('@anthropic-ai/sdk');
  const klient = new (A.default || A)({ timeout: 60_000, maxRetries: 2 });
  const model = process.env.OBSLUGA_AI_MODEL || MODEL_DOMYSLNY;
  const kandydaci = db.prepare(`SELECT id, kanal, temat, rozmowca_login, ostatnia_od_klienta, triaz_czas FROM watki
      WHERE kanal <> 'allegro' AND czeka = 1 ORDER BY ostatnia_od_klienta DESC`).all().filter(m.trzebaTriazu).slice(0, TRIAZ_NA_PRZEBIEG);
  let ocenione = 0, bledy = 0, koszt = 0;
  const zbior = {};
  for (const w of kandydaci) {
    try {
      const wiad = db.prepare('SELECT autor_rola, autor_login, tekst, czas FROM wiadomosci WHERE watek_id = ? ORDER BY czas').all(w.id)
        .map((x) => ({ ...x, tekst: trescPlatformy(w.kanal, x.tekst).tekst }));
      const r = await klient.messages.create({
        model, max_tokens: 1000,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: m.SCHEMAT_TRIAZ } },
        system: m.SYSTEM_TRIAZ,
        messages: [{ role: 'user', content: m.budujWejscieTriaz(w, wiad) }],
      });
      const t = m.odczytajTriaz(r);
      db.prepare('UPDATE watki SET triaz = ?, triaz_odp = ?, triaz_powod = ?, triaz_czas = ? WHERE id = ?')
        .run(t.rodzaj, t.wymaga_odpowiedzi ? 1 : 0, t.powod, new Date().toISOString(), w.id);
      koszt += kosztUsd(r.model || model, r.usage) || 0;
      zbior[t.rodzaj] = (zbior[t.rodzaj] || 0) + 1;
      ocenione++;
    } catch (e) {
      bledy++;
      log(`[obsluga] triaż ${w.id}: ${String(e.message).slice(0, 200)}`);
      if (bledy >= 5) break;          // np. brak środków — nie mielimy dalej
    }
  }
  return { ocenione, bledy, rodzaje: zbior, koszt_usd: Math.round(koszt * 1000) / 1000 };
}

module.exports = { triazPoczty };
