'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { decyzja } = require('../pricing/model');

const pas = { min: 20, max: 30 };
const obs = (o) => ({ cena: 25, wysylka: 4.99, bbNasz: null, bbCena: null, bbFba: false, najtanszaInna: null, ...o });

test('brak danych o konkurencji — nic nie zmieniamy', () => {
  const d = decyzja(obs({}), pas);
  assert.strictEqual(d.zmiana, false);
  assert.strictEqual(d.kod, 'brak_danych');
});

test('mamy Buy Box i konkurent wyraźnie wyżej — podnosimy pod niego (porównanie z wysyłką)', () => {
  // konkurent 32,99 landed; my 26 + 4,99 → cel towaru 32,98 − 4,99 = 27,99
  const d = decyzja(obs({ cena: 26, bbNasz: true, najtanszaInna: 32.99 }), pas);
  assert.strictEqual(d.zmiana, true);
  assert.strictEqual(d.kod, 'podwyzka');
  assert.strictEqual(d.cena, 27.99);
});

test('podwyżka nie przekracza max', () => {
  const d = decyzja(obs({ cena: 28, bbNasz: true, najtanszaInna: 60 }), pas);
  assert.strictEqual(d.cena, 30);
});

test('duża podwyżka idzie schodami — najwyżej 10% na przebieg', () => {
  const d = decyzja(obs({ bbNasz: true, najtanszaInna: 60 }), pas);   // cel = max 30, z 25 to +20%
  assert.strictEqual(d.cena, 27.5);
  assert.strictEqual(d.kod, 'podwyzka_limit');
});

test('mamy Buy Box, konkurent tuż nad nami — bez drgań (próg podwyżki)', () => {
  const d = decyzja(obs({ bbNasz: true, najtanszaInna: 30.2 }), pas);   // cel 25,20 → +0,20
  assert.strictEqual(d.zmiana, false);
  assert.strictEqual(d.kod, 'top');
});

test('wygrywającej oferty nad max nie obniżamy', () => {
  const d = decyzja(obs({ cena: 35, bbNasz: true, najtanszaInna: 41 }), pas);
  assert.strictEqual(d.zmiana, false);
});

test('przegrywamy w pasie — schodzimy na Buy Box minus grosz', () => {
  const d = decyzja(obs({ bbNasz: false, bbCena: 28.99 }), pas);   // cel 28,98 − 4,99 = 23,99
  assert.strictEqual(d.kod, 'obnizka');
  assert.strictEqual(d.cena, 23.99);
});

test('Buy Box pod naszą podłogą — schodzimy na min, dalej stoimy', () => {
  const d1 = decyzja(obs({ cena: 21, bbNasz: false, bbCena: 22 }), pas);  // cel 17,00 < min
  assert.strictEqual(d1.kod, 'na_min');
  assert.strictEqual(d1.cena, 20);
  const d2 = decyzja(obs({ cena: 20, bbNasz: false, bbCena: 22 }), pas);
  assert.strictEqual(d2.zmiana, false);
  assert.strictEqual(d2.kod, 'pod_podloga');
});

test('remis z ofertą FBA — stoimy, nie zaczynamy wojny o grosz', () => {
  const d = decyzja(obs({ bbNasz: false, bbCena: 29.99, bbFba: true }), pas);
  assert.strictEqual(d.zmiana, false);
  assert.strictEqual(d.kod, 'remis_fba');
});

test('remis z ofertą NIE-FBA — schodzimy o grosz', () => {
  const d = decyzja(obs({ bbNasz: false, bbCena: 29.99, bbFba: false }), pas);
  assert.strictEqual(d.cena, 24.99);
});

test('duży spadek idzie schodami — najwyżej 5% na przebieg', () => {
  const d = decyzja(obs({ cena: 100, bbNasz: false, bbCena: 60 }), { min: 50, max: 150 });
  assert.strictEqual(d.cena, 95);
  assert.strictEqual(d.kod, 'obnizka_limit');
});

test('schodek nie schodzi pod min', () => {
  const d = decyzja(obs({ cena: 20.5, bbNasz: false, bbCena: 10 }), pas);
  assert.strictEqual(d.cena, 20);
});

test('cena daleko pod minimum — od razu na minimum, bez schodka', () => {
  const d = decyzja(obs({ cena: 15, bbNasz: true, najtanszaInna: 30 }), pas);
  assert.strictEqual(d.kod, 'pod_min');
  assert.strictEqual(d.cena, 20);
});

test('utrata BB po podniesieniu spod minimum — nie cofamy (minimum to podłoga)', () => {
  const kontekst = { ostatniaPodwyzka: { cena_przed: 15, cena_nowa: 20 } };
  const d = decyzja(obs({ cena: 20, bbNasz: false, bbCena: 22 }), pas, {}, kontekst);
  assert.notStrictEqual(d.kod, 'cofniecie');
  assert.ok(d.cena >= 20);
});

test('przegrywamy, choć jesteśmy tańsi — cena nie jest powodem, nie ruszamy', () => {
  const d = decyzja(obs({ cena: 22, bbNasz: false, bbCena: 28.99 }), pas);  // my 26,99 < 28,99
  assert.strictEqual(d.zmiana, false);
  assert.strictEqual(d.kod, 'przegrana_nie_cena');
});

test('bez pasa z kalkulatora nie decydujemy', () => {
  assert.strictEqual(decyzja(obs({ bbNasz: false, bbCena: 20 }), { min: 0, max: 0 }).kod, 'brak_pasa');
});

test('utrata BB po wysłanej podwyżce — cofamy od razu do ceny sprzed podwyżki (bez schodka)', () => {
  const kontekst = { ostatniaPodwyzka: { cena_przed: 18.69, cena_nowa: 20.09 } };
  const d = decyzja(obs({ cena: 20.09, bbNasz: false, bbCena: 25.08 }), { min: 13.99, max: 20.98 }, {}, kontekst);
  assert.strictEqual(d.kod, 'cofniecie');
  assert.strictEqual(d.cena, 18.69);                     // −7%, mimo limitu −5% na przebieg
});

test('utrata BB, ale cena już inna niż po podwyżce — zwykła logika, bez cofania', () => {
  const kontekst = { ostatniaPodwyzka: { cena_przed: 18.69, cena_nowa: 20.09 } };
  const d = decyzja(obs({ cena: 19.5, bbNasz: false, bbCena: 25.08 }), pas, {}, kontekst);
  assert.notStrictEqual(d.kod, 'cofniecie');
});

test('cofnięcie dotyczy tylko podwyżek zaczętych w pasie — wraca dokładnie do ceny sprzed', () => {
  const kontekst = { ostatniaPodwyzka: { cena_przed: 21, cena_nowa: 23.1 } };
  const d = decyzja(obs({ cena: 23.1, bbNasz: false, bbCena: 30 }), pas, {}, kontekst);
  assert.strictEqual(d.kod, 'cofniecie');
  assert.strictEqual(d.cena, 21);
});

test('po cofnięciu podwyżki wstrzymane — mamy BB, konkurent daleko, stoimy', () => {
  const d = decyzja(obs({ cena: 26, bbNasz: true, najtanszaInna: 40 }), pas, {}, { blokadaPodwyzek: true });
  assert.strictEqual(d.zmiana, false);
  assert.strictEqual(d.kod, 'top_blokada');
});

test('blokada podwyżek nie blokuje obniżki', () => {
  const d = decyzja(obs({ bbNasz: false, bbCena: 28.99 }), pas, {}, { blokadaPodwyzek: true });
  assert.strictEqual(d.kod, 'obnizka');
});

test('cena docelowa: schodek w dół ma cel w pełnej odległości', () => {
  const d = decyzja(obs({ cena: 100, bbNasz: false, bbCena: 60 }), { min: 50, max: 150 });
  assert.strictEqual(d.cena, 95);
  assert.strictEqual(d.cel, 55.0);                    // 60 − 0,01 − 4,99
});

test('cena docelowa: schodek w górę ma cel pod konkurentem (nie wyżej niż max)', () => {
  const d = decyzja(obs({ bbNasz: true, najtanszaInna: 60 }), pas);
  assert.strictEqual(d.cena, 27.5);
  assert.strictEqual(d.cel, 30);
});

test('bez zmiany cel = obecna cena', () => {
  const d = decyzja(obs({ bbNasz: true, najtanszaInna: 30.2 }), pas);
  assert.strictEqual(d.cel, 25);
});

test('Buy Box ma nasza inna oferta tego produktu — stoimy, nie konkurujemy sami ze sobą', () => {
  const d = decyzja(obs({ cena: 24.99, bbNasz: false, bbInnaNasza: true, bbCena: 24.99, najtanszaInna: 39.95 }), pas);
  assert.strictEqual(d.zmiana, false);
  assert.strictEqual(d.kod, 'bb_nasza_inna');
});

test('wojna o grosze: 3 obniżki z rzędu bez Buy Boxa — kolejna wstrzymana na 24 h', () => {
  const o = obs({ cena: 25, bbNasz: false, bbCena: 29.5 });            // cel 29,49 − 4,99 = 24,50
  const w = decyzja(o, pas, {}, { obnizkiBezBb: { n: 3, godzOd: 0.5 } });
  assert.strictEqual(w.zmiana, false);
  assert.strictEqual(w.kod, 'wojna_cenowa');
  assert.strictEqual(w.cena, 25);
  assert.strictEqual(w.cel, 24.5);                                      // ekran widzi, dokąd by zszedł
  assert.match(w.powod, /następna za 24 h/);
});

test('wojna o grosze: po pauzie jedna obniżka, dwie obniżki to jeszcze nie wojna', () => {
  const o = obs({ cena: 25, bbNasz: false, bbCena: 29.5 });
  assert.strictEqual(decyzja(o, pas, {}, { obnizkiBezBb: { n: 3, godzOd: 24.2 } }).kod, 'obnizka');
  assert.strictEqual(decyzja(o, pas, {}, { obnizkiBezBb: { n: 2, godzOd: 0.5 } }).kod, 'obnizka');
});

test('wojna o grosze wstrzymuje też zejście na minimum, ale nie podwyżki i nie powrót spod minimum', () => {
  const ctx = { obnizkiBezBb: { n: 5, godzOd: 1 } };
  assert.strictEqual(decyzja(obs({ cena: 25, bbNasz: false, bbCena: 22 }), pas, {}, ctx).kod, 'wojna_cenowa');   // byłoby na_min
  assert.strictEqual(decyzja(obs({ cena: 18, bbNasz: false, bbCena: 22 }), pas, {}, ctx).kod, 'pod_min');
  assert.strictEqual(decyzja(obs({ cena: 26, bbNasz: true, najtanszaInna: 32.99 }), pas, {}, ctx).kod, 'podwyzka');
});

test('szukanie ceny konkurenta (eMAG): mamy BB, konkurencja nieznana — +3% na przebieg, nie ponad max', () => {
  const o = obs({ cena: 25, wysylka: 0, bbNasz: true, konkurencjaNieznana: true, ofert: 4 });
  const d = decyzja(o, pas);
  assert.strictEqual(d.zmiana, true);
  assert.strictEqual(d.kod, 'sonda');
  assert.strictEqual(d.cena, 25.75);
  const naMax = decyzja(obs({ cena: 29.5, wysylka: 0, bbNasz: true, konkurencjaNieznana: true }), pas);
  assert.strictEqual(naMax.cena, 30);
  assert.strictEqual(decyzja(obs({ cena: 30, wysylka: 0, bbNasz: true, konkurencjaNieznana: true }), pas).zmiana, false);
});

test('szukanie: po utracie BB powrót do ceny sprzed kroku, potem 24 h bez szukania', () => {
  // krok 25 → 25,75 wysłany, BB stracony → cofnięcie na 25
  const po = decyzja(obs({ cena: 25.75, wysylka: 0, bbNasz: false, bbCena: null, najtanszaNasza: false }), pas, {},
    { ostatniaPodwyzka: { cena_przed: 25, cena_nowa: 25.75 } });
  assert.strictEqual(po.kod, 'cofniecie');
  assert.strictEqual(po.cena, 25);
  // BB wrócił, ale w oknie blokady — nie szukamy znowu
  const blok = decyzja(obs({ cena: 25, wysylka: 0, bbNasz: true, konkurencjaNieznana: true }), pas, {}, { blokadaPodwyzek: true });
  assert.strictEqual(blok.zmiana, false);
  assert.strictEqual(blok.kod, 'top_blokada');
});

test('szukanie nie dotyczy jedynej oferty ani ceny pod minimum', () => {
  assert.strictEqual(decyzja(obs({ cena: 25, wysylka: 0, bbNasz: true, ofert: 1 }), pas).kod, 'top_bez_konkurencji');
  assert.strictEqual(decyzja(obs({ cena: 18, wysylka: 0, bbNasz: true, konkurencjaNieznana: true }), pas).kod, 'pod_min');
});

test('przebicie 0 = remis: schodzimy do ceny zwycięzcy, przy Buy Boxie podnosimy do ceny następnego (2026-10-26)', () => {
  // bez BB: zwycięzca 28,49 z wysyłką, nasza wysyłka 4,99 → towar 23,50 (landed = 28,49, ta sama cena)
  const dol = decyzja(obs({ cena: 24, bbNasz: false, bbCena: 28.49 }), pas, { krok: 0 });
  assert.strictEqual(dol.kod, 'obnizka');
  assert.strictEqual(dol.cena, 23.5);
  assert.match(dol.powod, /remis/);
  // po remisie nie schodzimy dalej — ta sama cena to już nie „za drogo”
  assert.strictEqual(decyzja(obs({ cena: 23.5, bbNasz: false, bbCena: 28.49 }), pas, { krok: 0 }).zmiana, false);
  // z BB: następny konkurent 32,99 z wysyłką → cel 28,00 (krok 0,01 dałby 27,99)
  const gora = decyzja(obs({ cena: 25, bbNasz: true, najtanszaInna: 32.99 }), pas, { krok: 0 });
  assert.strictEqual(gora.cel, 28);
  assert.match(gora.powod, /remis/);
  assert.strictEqual(decyzja(obs({ cena: 25, bbNasz: true, najtanszaInna: 32.99 }), pas).cel, 27.99);
  // kwota: 0,50 pod zwycięzcę
  assert.strictEqual(decyzja(obs({ cena: 24, bbNasz: false, bbCena: 28.49 }), pas, { krok: 0.5 }).cena, 23);
});

test('reguła 11: bez konkurencji +3% raz na dobę do maksimum — tylko gdy kolumna ją włącza (Allegro CZ/SK/HU, 2026-11-21)', () => {
  const R = { bezKonkurencjiPct: 3, bezKonkurencjiCoH: 24, krok: 1 };
  const pasZ = { min: 500, max: 750 };
  const sama = { cena: 600, wysylka: 0, bbNasz: true, najtanszaInna: null, konkurenci: [] };
  // domyślnie (PL, Amazon, eMAG) — bez zmian, jak dotąd
  assert.strictEqual(decyzja(sama, pasZ).kod, 'top_bez_konkurencji');
  // pierwsza podwyżka: +3%
  const d = decyzja(sama, pasZ, R, { godzOdPodwyzki: null });
  assert.strictEqual(d.kod, 'bez_konk_podwyzka');
  assert.strictEqual(d.cena, 618);
  // podwyżka 10 h temu — czekamy
  const c = decyzja(sama, pasZ, R, { godzOdPodwyzki: 10 });
  assert.strictEqual(c.kod, 'bez_konk_czeka');
  assert.match(c.powod, /za 14 h/);
  // po dobie znowu, ale nie ponad maksimum
  assert.strictEqual(decyzja({ ...sama, cena: 740 }, pasZ, R, { godzOdPodwyzki: 25 }).cena, 750);
  assert.strictEqual(decyzja({ ...sama, cena: 750 }, pasZ, R, { godzOdPodwyzki: 25 }).kod, 'top_bez_konkurencji');
  // pojawił się konkurent tańszy od nas — zwykła reguła 3: schodzimy pod niego, nie pod minimum
  const k = decyzja({ ...sama, bbNasz: false, bbCena: 580, najtanszaInna: 580, konkurenci: [580] }, pasZ, R, { godzOdPodwyzki: 1 });
  assert.strictEqual(k.kod, 'obnizka');
  assert.strictEqual(k.cena, 579);
  // poniżej podłogi (np. PL podrożało) — od razu na minimum, bez czekania
  assert.strictEqual(decyzja({ ...sama, cena: 450 }, pasZ, R, { godzOdPodwyzki: 1 }).cena, 500);
});

// Reguły 11 + 12 na Amazonie (2026-12-02, badanie repricera Amazon): wolne podwyżki przy naszym BB.
const AMZ = { krok: 0.1, bezKonkurencjiPct: 3, bezKonkurencjiCoH: 24, ponadMaxPct: 20, cofnijPrzyBrakuBb: true };

test('reguła 12: na maksimum, konkurent daleko → +3% raz na dobę ponad maksimum, najwyżej +20% i pod konkurentem', () => {
  const p = { min: 10, max: 15 };
  const o = { cena: 15, wysylka: 4.99, bbNasz: true, najtanszaInna: 30 };
  // bez flag (dzisiejszy Amazon) — stoi na maksimum
  assert.strictEqual(decyzja(o, p, { krok: 0.1 }).kod, 'top');
  const d = decyzja(o, p, AMZ, { godzOdPodwyzki: null });
  assert.strictEqual(d.kod, 'ponad_max');
  assert.strictEqual(d.cena, 15.45);
  // podwyżka 5 h temu — czeka
  const c = decyzja({ ...o, cena: 15.45 }, p, AMZ, { godzOdPodwyzki: 5 });
  assert.strictEqual(c.kod, 'ponad_max_czeka');
  assert.match(c.powod, /za 19 h/);
  // sufit: maksimum + 20% = 18,00
  assert.strictEqual(decyzja({ ...o, cena: 17.9 }, p, AMZ, { godzOdPodwyzki: 30 }).cena, 18);
  assert.strictEqual(decyzja({ ...o, cena: 18 }, p, AMZ, { godzOdPodwyzki: 30 }).kod, 'top');
  // konkurent bliżej niż sufit: nie wyżej niż pod nim (22,80 − 0,10 − 4,99 = 17,71)
  assert.strictEqual(decyzja({ ...o, cena: 17.2, najtanszaInna: 22.8 }, p, AMZ, { godzOdPodwyzki: 30 }).cena, 17.71);
  // ręczne maksimum oferty jest twarde
  assert.strictEqual(decyzja(o, { ...p, zrodlo_max: 'reczne' }, AMZ, { godzOdPodwyzki: null }).kod, 'top');
  // blokada po niedawnym cofnięciu
  assert.strictEqual(decyzja(o, p, AMZ, { blokadaPodwyzek: true }).kod, 'top_blokada');
  // w pasie zwykła podwyżka pod konkurenta działa jak dotąd (schodek +10%)
  assert.strictEqual(decyzja({ ...o, cena: 12 }, p, AMZ).kod, 'podwyzka_limit');
});

test('reguły 11/12: cena, przy której ostatnio straciliśmy BB, jest sufitem (bez codziennej pętli)', () => {
  const p = { min: 10, max: 15 };
  const o = { cena: 15, wysylka: 0, bbNasz: true, najtanszaInna: 30 };
  // przy 15,45 straciliśmy BB → nie wyżej niż 15,44
  const d = decyzja(o, p, AMZ, { godzOdPodwyzki: 30, nieudanaPodwyzka: 15.45 });
  assert.strictEqual(d.cena, 15.44);
  const s = decyzja({ ...o, cena: 15.44 }, p, AMZ, { godzOdPodwyzki: 30, nieudanaPodwyzka: 15.45 });
  assert.strictEqual(s.kod, 'top_sufit');
  // to samo dla jedynej oferty
  const j = decyzja({ ...o, najtanszaInna: null }, p, AMZ, { godzOdPodwyzki: 30, nieudanaPodwyzka: 15.01 });
  assert.strictEqual(j.kod, 'top_sufit');
});

test('reguła 11 na Amazonie: jedyna oferta na minimum podnosi się +3% na dobę, ponad maksimum najwyżej +20%', () => {
  const p = { min: 23.99, max: 35.98 };
  const o = { cena: 23.99, wysylka: 4.99, bbNasz: true, najtanszaInna: null };
  assert.strictEqual(decyzja(o, p, { krok: 0.1 }).kod, 'top_bez_konkurencji');
  const d = decyzja(o, p, AMZ, { godzOdPodwyzki: null });
  assert.strictEqual(d.kod, 'bez_konk_podwyzka');
  assert.strictEqual(d.cena, 24.71);
  assert.strictEqual(decyzja({ ...o, cena: 43 }, p, AMZ, { godzOdPodwyzki: 30 }).cena, 43.18);
  assert.strictEqual(decyzja({ ...o, cena: 43.18 }, p, AMZ, { godzOdPodwyzki: 30 }).kod, 'top_bez_konkurencji');
});

test('reguła 6 z cofnijPrzyBrakuBb: podwyżka, po której Amazon wyłączył Buy Box, wraca', () => {
  const p = { min: 10, max: 15 };
  const kont = { ostatniaPodwyzka: { cena_przed: 15, cena_nowa: 15.45 } };
  const o = { cena: 15.45, wysylka: 0, bbNasz: null, najtanszaInna: 30 };
  const d = decyzja(o, p, AMZ, kont);
  assert.strictEqual(d.kod, 'cofniecie');
  assert.strictEqual(d.cena, 15);
  assert.match(d.powod, /wyłączył Buy Box/);
  // bez flagi — jak dotąd: brak danych, stoi
  assert.strictEqual(decyzja(o, p, { krok: 0.1 }, kont).kod, 'brak_danych');
});

test('reguła 13: po nieudanej podwyżce następna próba w połowie drogi, a gdy połowa < próg — stoimy (B2, 2026-12-02)', () => {
  const p = { min: 50, max: 120 };
  const R = { krok: 0.1, polowaPoPorazce: true };
  const o = { cena: 69.99, wysylka: 0, bbNasz: true, najtanszaInna: 74.61 };
  // bez pamięci porażki — jak dotąd: pod konkurenta
  assert.strictEqual(decyzja(o, p, R).cena, 74.51);
  // przy 74,51 straciliśmy BB → połowa drogi
  const d = decyzja(o, p, R, { nieudanaPodwyzka: 74.51 });
  assert.strictEqual(d.kod, 'podwyzka');
  assert.strictEqual(d.cena, 72.25);
  assert.match(d.powod, /połowie drogi do 74.51/);
  // kolejne porażki zbliżają próby: 72,25 → 71,12 → 70,56
  assert.strictEqual(decyzja(o, p, R, { nieudanaPodwyzka: 72.25 }).cena, 71.12);
  assert.strictEqual(decyzja(o, p, R, { nieudanaPodwyzka: 71.12 }).cena, 70.56);
  // połowa drogi poniżej progu 0,50 — nie próbujemy
  assert.strictEqual(decyzja(o, p, R, { nieudanaPodwyzka: 70.56 }).kod, 'top_sufit');
  // trzymamy BB na cenie wyższej niż porażka — rynek się zmienił, pamięć nie działa
  assert.strictEqual(decyzja({ ...o, cena: 75, najtanszaInna: 90 }, p, R, { nieudanaPodwyzka: 74.51 }).cena, 82.5);
  // bez flagi (inne platformy) — pamięć ignorowana
  assert.strictEqual(decyzja(o, p, { krok: 0.1 }, { nieudanaPodwyzka: 74.51 }).cena, 74.51);
  // połowa drogi wyżej niż konkurent — zwykły cel pod konkurentem
  assert.strictEqual(decyzja({ ...o, najtanszaInna: 71.5 }, p, R, { nieudanaPodwyzka: 80 }).cena, 71.4);
  // blokada po świeżym cofnięciu nadal działa
  assert.strictEqual(decyzja(o, p, R, { nieudanaPodwyzka: 74.51, blokadaPodwyzek: true }).kod, 'top_blokada');
});

test('reguła 14: remis z nie-FBA, a BB był nasz w dobie — stoimy (B1, 2026-12-03)', () => {
  const R = { krok: 0.1, remisRotacjaH: 24 };
  const o = obs({ bbNasz: false, bbCena: 29.99, bbFba: false });
  const d = decyzja(o, pas, R, { bbNaszOdH: 3 });
  assert.strictEqual(d.zmiana, false);
  assert.strictEqual(d.kod, 'remis_rotacja');
  assert.match(d.powod, /3 h temu/);
  // BB nie był nasz od doby (albo nigdy) — schodzimy o krok jak dotąd
  assert.strictEqual(decyzja(o, pas, R, { bbNaszOdH: 30 }).kod, 'obnizka');
  assert.strictEqual(decyzja(o, pas, R, { bbNaszOdH: null }).kod, 'obnizka');
  // konkurent tańszy od nas (nie remis) — zwykła obniżka mimo świeżego BB
  assert.strictEqual(decyzja(obs({ bbNasz: false, bbCena: 29.5, bbFba: false }), pas, R, { bbNaszOdH: 3 }).kod, 'obnizka');
  // bez flagi (inne platformy) — jak dotąd
  assert.strictEqual(decyzja(o, pas, { krok: 0.1 }, { bbNaszOdH: 3 }).kod, 'obnizka');
  // remis z FBA — dalej remis_fba
  assert.strictEqual(decyzja(obs({ bbNasz: false, bbCena: 29.99, bbFba: true }), pas, R, { bbNaszOdH: 3 }).kod, 'remis_fba');
});
