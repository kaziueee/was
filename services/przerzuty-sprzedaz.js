'use strict';

// Sprzedaz do zakladek sklepu (przerzuty K4 -> MAG), z db/sprzedaz.db modulu analiz:
//   sklep30 / sklep90 - paragony sklepu Kajtek (kanal SKLEP, PA z MAG) w 30 / 90 dni,
//   net30             - sprzedaz internetowa 30 dni (tempa.szt30: FS z K4 + skladniki sprzedanych zestawow),
//   pierwsze          - pierwsze przyjecie towaru (do znaczka "nowy").
//
// Liczy WATEK ANALIZ (services/analiza-job.js, co 10 min) i zapisuje gotowy wynik do `gotowe`;
// glowny watek tylko czyta (zasada 7 - GROUP BY po paragonach 90 dni to dziesiatki ms SQLite).

const { db } = require('../db/sprzedaz');
const { dzisLokalnie } = require('./sprzedaz-model');
const { dodajDni } = require('./analiza-model');

const KLUCZ = 'przerzuty-sprzedaz';
const ODSWIEZ_CO_MS = 10 * 60 * 1000;

function policz(dzis = dzisLokalnie()) {
  const d30 = dodajDni(dzis, -29), d90 = dodajDni(dzis, -89);
  const mapa = {};
  const wpis = (tw) => (mapa[tw] ||= [0, 0, 0, null]);   // [sklep30, sklep90, net30, pierwsze]
  for (const r of db.prepare(`
      SELECT p.tw_id, SUM(CASE WHEN z.data_zam >= ? THEN p.szt ELSE 0 END) s30, SUM(p.szt) s90
      FROM zamowienia z JOIN pozycje p ON p.zam_id = z.id
      WHERE z.kanal = 'SKLEP' AND z.data_zam >= ? AND z.data_zam <= ?
      GROUP BY p.tw_id`).all(d30, d90, dzis)) {
    const w = wpis(r.tw_id);
    w[0] = Math.round(r.s30 * 100) / 100;
    w[1] = Math.round(r.s90 * 100) / 100;
  }
  for (const r of db.prepare('SELECT tw_id, szt30 FROM tempa WHERE szt30 > 0').all()) wpis(r.tw_id)[2] = Math.round(r.szt30 * 100) / 100;
  for (const r of db.prepare('SELECT tw_id, pierwsze_przyjecie p FROM towary WHERE pierwsze_przyjecie >= ?').all(dodajDni(dzis, -120))) {
    wpis(r.tw_id)[3] = r.p;
  }
  return { dzis, mapa };
}

function odswiez(teraz = new Date()) {
  const dzis = dzisLokalnie(teraz);
  const g = db.prepare('SELECT dzien, czas FROM gotowe WHERE klucz = ?').get(KLUCZ);
  const wiek = g ? teraz.getTime() - new Date(String(g.czas).replace(' ', 'T') + 'Z').getTime() : Infinity;
  if (g && g.dzien === dzis && wiek < ODSWIEZ_CO_MS) return null;
  const t0 = Date.now();
  const json = JSON.stringify(policz(dzis));
  db.prepare(`INSERT INTO gotowe (klucz, json, dzien, czas) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(klucz) DO UPDATE SET json = excluded.json, gz = NULL, dzien = excluded.dzien, czas = excluded.czas`)
    .run(KLUCZ, json, dzis);
  return { ms: Date.now() - t0, kb: Math.round(json.length / 1024) };
}

// Glowny watek: gotowy wynik (parsowany raz na zmiane `czas`). Brak = pusta mapa - zakladki
// "Sprzedane u nas" i "Hity" beda puste, a ekran powie, ze danych sprzedazy jeszcze nie ma.
let pamiec = { czas: null, dane: null };
function gotowe() {
  let g;
  try { g = db.prepare('SELECT json, czas FROM gotowe WHERE klucz = ?').get(KLUCZ); } catch { g = null; }
  if (!g) return { dzis: null, mapa: {}, czas: null };
  if (pamiec.czas !== g.czas) pamiec = { czas: g.czas, dane: JSON.parse(g.json) };
  return { ...pamiec.dane, czas: g.czas };
}

module.exports = { KLUCZ, policz, odswiez, gotowe };
