'use strict';

// Wózki zwrotów — wspólne dla routes/zwroty.js (lista „Do rozłożenia”) i zwrotów Allegro (przycisk „Odłóż na
// wózek N” w karcie zwrotu, services/zwroty-allegro-akcje.js). Jedna definicja „który wózek jest aktywny” i „jaki
// numer dostanie nowy” — inaczej karta zwrotu obiecywałaby inny wózek, niż dostanie towar.

const db = require('../db/database');

// Etykieta liczona w BACKENDZIE, nie w kazdym froncie z osobna: Zebra i desktop mialy juz
// wlasne `nazwa || "Wozek " + id` i przy dolozeniu numeru rozjechalyby sie z soba.
//
// `nazwa` NIE bierze tu udzialu, choc kolumna zostaje na historie. Byla wpisywana recznie w
// promptcie, ktorego juz nie ma, i po zmianie numeracji zaczela klamac: wozek id=5/numer=5 ma
// w bazie nazwe "Wozek 4" (ktos ja tak wpisal). Numer jest jedynym zrodlem etykiety.
const etykietaWozka = (w) => `Wózek ${w.numer ?? w.id}`;

// Najnizszy numer nieuzywany przez wozek W OBIEGU. Numery sie recykluja, bo oznaczaja fizyczne
// wozki - rozlozony wozek stoi pusty i jego numer jest znowu do wziecia.
function wolnyNumer() {
  const zajete = new Set(db.prepare(
    `SELECT numer FROM wozki WHERE status != 'rozlozony' AND numer IS NOT NULL`
  ).all().map((r) => Number(r.numer)));
  let n = 1;
  while (zajete.has(n)) n += 1;
  return n;
}

// Aktywny wozek = ten, na ktory ida kolejne zwroty. Zamkniecie ("odwoze") jest jedynym
// sposobem na przejscie do nastepnego - stad "najnowszy otwarty", a nie wybor z listy.
function aktywnyWozek() {
  return db.prepare(`SELECT * FROM wozki WHERE status = 'otwarty' ORDER BY id DESC LIMIT 1`).get() ?? null;
}

// Na którym wózku w obiegu leży pozycja (artykuł + dokument PZ) — albo null.
function wozekPozycji(artykulGtId, zrodloDok) {
  const r = db.prepare(`SELECT w.id, w.numer, w.status FROM pozycje_wozka p JOIN wozki w ON w.id = p.wozek_id
    WHERE p.artykul_gt_id = ? AND p.zrodlo_dok = ? AND w.status != 'rozlozony' ORDER BY w.id DESC LIMIT 1`)
    .get(String(artykulGtId), String(zrodloDok));
  return r ? { id: r.id, numer: r.numer, status: r.status, etykieta: etykietaWozka(r) } : null;
}

module.exports = { etykietaWozka, wolnyNumer, aktywnyWozek, wozekPozycji };
