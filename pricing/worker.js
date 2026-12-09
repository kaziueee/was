'use strict';

// Worker repricera — OSOBNY proces obok WMS (nie w app.js): awaria albo wolne API platformy
// nie może zatrzymać magazynu. Na SRV chodzi jako zadanie harmonogramu `WMS-Pricing`.
//
// Co przebieg (PRICING_INTERWAL_MIN, domyślnie 30 min):
//   1. raz na dobę — synchronizacja listy ofert z Amazona (pricing/sync-oferty.js); eMAG RO, HU i BG
//      (PRICING_EMAG_KRAJE) co przebieg (pricing/sync-emag.js) — ta sama lista służy do obserwacji,
//      więc to jedno pobranie na rynek (~30 zapytań). Ceny wychodzą tylko na kanały bez `tylkoOdczyt`.
//      Bez EMAG_RO_USER w .env część eMAG jest pomijana; jej błąd (np. IP spoza listy w panelu
//      eMAG) nie zatrzymuje przebiegu Amazona. Empik (pricing/sync-empik.js, od 2026-10-16) — lista
//      ofert raz na dobę eksportem OF52 (~20 s); bez EMPIK_API_KEY pomijany. Allegro
//      (pricing/sync-allegro.js, od 2026-10-16) — lista aktywnych ofert każdego podpiętego konta co przebieg
//      (~4 zapytania na konto), jak eMAG; bez ALLEGRO_CLIENT_ID albo bez tokenu konta — pomijane.
//      Kaufland (PRICING_KAUFLAND_RYNKI, domyślnie DE) tak samo co przebieg (pricing/sync-kaufland.js +
//      ranking Buy Boxa per produkt, pricing/obserwuj-kaufland.js); bez KAUFLAND_CLIENT_KEY pomijany.
//   2. obserwacja ofert: z włączonym automatem ZAWSZE, pozostałe ze stanem raz na
//      PRICING_PELNY_MIN (domyślnie 360 min) — żeby przed włączeniem automatu było widać,
//      co by zrobił, bez odpytywania całego katalogu co pół godziny (Amazon i Empik; eMAG co przebieg)
//   3. pas [min, max] i zysk z kalkulatora WMS (pricing/pas.js); ręczne min/max oferty z ekranu Ceny
//      wygrywają z kalkulatorem (pricing/granice.js)
//   4. decyzja (pricing/model.js) → tabela `decyzje`
//   + oferty wystawione z ekranu Ceny → „Do wystawienia”, które sync zobaczył, dostają automat (pricing/wystawianie.js);
//     katalogi platform skanowane raz na dobę w nocy poza kolejką (pricing/katalogi.js, PRICING_KATALOGI=0 wyłącza)
//   + Erli: cena = Allegro ekajtek + 5% co PRICING_ERLI_MIN (60) poza kolejką (pricing/erli-ceny.js, PRICING_ERLI_CENY=0 wyłącza)
//   + kontrola stanów ofert (zero w GT / ilość z dnia wystawienia) co PRICING_KONTROLA_MIN (30) poza kolejką
//     (pricing/kontrola-stanu.js, PRICING_KONTROLA_STANU=0 wyłącza) — wynik w Ceny → „Kontrola stanów”; po nim automat
//     zamyka oferty przy zerze w GT (pricing/zerowanie.js, PRICING_KONTROLA_ZERUJ = platformy | podglad; brak = wyłączony)
//   + lista ceny sklepu (Specjalna, koszt, marża) co PRICING_CENA_SKLEPU_MIN (30) poza kolejką
//     (pricing/cena-sklepu.js, PRICING_CENA_SKLEPU=0 wyłącza) — tylko odczyt, wynik w Ceny → „Cena sklepu”
//
// Dwa tryby oferty (decyzja usera 2026-10-13 — tryb Próba zlikwidowany):
//   - automat (auto = 1): decyzje ze zmianą ceny idą od razu na Amazona,
//   - ręczny  (auto = 0): nic nie wysyłamy; decyzja zapisuje się jako podpowiedź (pełny przegląd co 6 h).
// PRICING_ZAPIS=1 w .env to nie tryb, tylko globalny hamulec: bez niego worker nie wyśle niczego
// (awaryjne zatrzymanie wszystkich cen jedną zmianą; ekran pokazuje wtedy ostrzeżenie).
//
//   node pricing/worker.js --raz [--pelny]   — jeden przebieg i koniec
//   node pricing/worker.js                   — w pętli (ze strażnikiem: zawieszone zadanie kończy proces — niżej)

const { db, stan } = require('./db');
const { obserwuj } = require('./obserwuj');
const { pasyHurtem } = require('./pas');
const strategieDane = require('./strategie-dane');
const { zGranicami } = require('./granice');
const { decyzja, DOMYSLNE_REGULY, KODY_SZUKANIA_BB } = require('./model');
const { synchronizuj } = require('./sync-oferty');
const { synchronizujEmag, odswiezProwizje } = require('./sync-emag');
const { obserwujEmag } = require('./obserwuj-emag');
const emag = require('./emag');
const { synchronizujEmpik } = require('./sync-empik');
const { obserwujEmpik } = require('./obserwuj-empik');
const { odswiezStawki } = require('./empik-prowizje');
const empik = require('./empik');
const { synchronizujAllegro, odswiezProwizje: odswiezProwizjeAllegro } = require('./sync-allegro');
const { obserwujAllegro } = require('./obserwuj-allegro');
const allegro = require('./allegro');
const niezbednik = require('./niezbednik');
const konkurencja = require('./konkurencja-allegro');
const az = require('./allegro-zagranica');
const { obserwujAllegroZagr } = require('./obserwuj-allegro');
const { synchronizujKaufland } = require('./sync-kaufland');
const { obserwujKaufland } = require('./obserwuj-kaufland');
const kaufland = require('./kaufland');
const { kluczKolumny, kolumna, wysylkaWstrzymana } = require('./kolumny');
const { takaSamaDecyzja } = require('./bez-zmian');
const { ustawCene } = require('./amazon');
const { pewneDopasowanie } = require('./powiazania');
const { interwalMsZMinut } = require('../services/interwal');
const { utworzKolejke } = require('./kolejka-workera');
const { dopnijWystawione, sprawdzImportyEmpik } = require('./wystawianie');
const katalogi = require('./katalogi');

const PELNY_MS = interwalMsZMinut(process.env.PRICING_PELNY_MIN, 360, 'PRICING_PELNY_MIN');
// Które platformy obsługuje ten proces (domyślnie wszystkie). Do testów na drugiej maszynie:
// PRICING_PLATFORMY=emag nie dotyka API Amazona, więc nie zjada limitów workera na SRV.
const PLATFORMY = new Set(String(process.env.PRICING_PLATFORMY || 'amazon,emag,empik,allegro,kaufland').split(',').map((x) => x.trim().toLowerCase()));
const SYNC_MS = 24 * 60 * 60 * 1000;
// Rynki eMAG obsługiwane przez ten proces (pricing/emag.js KRAJE); domyślnie wszystkie.
const EMAG_KRAJE = String(process.env.PRICING_EMAG_KRAJE || 'RO,HU,BG').split(',').map((x) => x.trim().toUpperCase()).filter((k) => emag.KRAJE[k]);
// Konta Allegro obsługiwane przez ten proces (pricing/allegro.js KONTA); domyślnie wszystkie podpięte.
const ALLEGRO_KONTA = String(process.env.PRICING_ALLEGRO_KONTA || Object.keys(allegro.KONTA).join(',')).split(',').map((x) => x.trim().toUpperCase()).filter((k) => allegro.KONTA[k]);
// Storefronty Kaufland (pricing/kaufland.js STOREFRONTY); domyślnie tylko DE — inne dopiero, gdy znamy ich koszty.
const KAUFLAND_RYNKI = String(process.env.PRICING_KAUFLAND_RYNKI || 'DE').split(',').map((x) => x.trim().toUpperCase()).filter((k) => kaufland.STOREFRONTY[k]);

// Co przebieg robi w tej chwili: etap i obietnice, na które czeka (z postępem). Strażnik kolejki
// (pricing/kolejka-workera.js) wpisuje to do logu, gdy przebieg wisi — 23/24.10 przebieg stał 2 h w
// Promise.all obserwacji, log milczał, a po restarcie nie dało się już ustalić, na którą z obietnic czekał.
const postep = { etap: null, czeka: new Map() };
const etap = (nazwa) => { postep.etap = nazwa; };
const sledz = (nazwa, p) => {
  postep.czeka.set(nazwa, '');
  return Promise.resolve(p).finally(() => postep.czeka.delete(nazwa));
};
const opisPostepu = () => [postep.etap && `etap: ${postep.etap}`,
  postep.czeka.size && `czeka na: ${[...postep.czeka].map(([n, s]) => (s ? `${n} (${s})` : n)).join(', ')}`].filter(Boolean).join('; ');

const minelo = (klucz, ms) => {
  const s = stan.get(klucz);
  return !s || Date.now() - new Date(s.czas.replace(' ', 'T') + 'Z').getTime() >= ms;
};

// platformy — podzbiór PLATFORMY dla przebiegu częściowego (np. samo Allegro po wgraniu raportu Top ofert):
// bez pełnej obserwacji Amazona/Empiku i z osobnym wpisem w `stan`, żeby nie udawał pełnego przebiegu na pulpicie.
async function przebieg({ pelny = false, platformy = PLATFORMY } = {}) {
  const t0 = Date.now();
  const wynik = {};
  const czesciowy = [...PLATFORMY].some((p) => !platformy.has(p));
  if (czesciowy) wynik.czesciowy = [...platformy];
  // Niezbędnik (ceny konkurencji Allegro, pricing/konkurencja-allegro.js): zlecenie na samym początku — raport
  // liczy się w czasie synchronizacji pozostałych platform, a odbieramy go tuż przed obserwacją Allegro.
  // Tylko oferty z automatem, w oknie dnia; błąd nie zatrzymuje przebiegu.
  if (platformy.has('allegro') && niezbednik.skonfigurowany()) {
    etap('Niezbędnik — zlecenie');
    try {
      await konkurencja.odbierz();
      const zAuto = db.prepare(`SELECT id, rynek, asin, tw_id, ean, ean_czas, konk_co_h FROM oferty WHERE platforma = 'allegro' AND auto = 1
          AND aktywna = 1 AND ilosc > 0 AND tw_id IS NOT NULL`).all();
      if (zAuto.length) {
        await konkurencja.odswiezEan(zAuto);
        const z = await konkurencja.zlec(zAuto, Date.now(), { klasy: konkurencja.klasyTowarow('allegro-pl') });
        if (z.eanow) wynik.niezbednik = z;
      }
    } catch (e) {
      stan.set('blad_niezbednik', e.message);
      console.error(new Date().toISOString(), '[pricing] Niezbędnik:', e.message);
    }
    // Allegro CZ/SK/HU (pricing/allegro-zagranica.js): osobny raport na każdy rynek (`marketplace_id`), tylko oferty
    // zagraniczne z automatem. EAN-y bierzemy jak dla PL — z katalogu Allegro po numerze oferty konta (shim `rynek`).
    for (const d of az.RYNKI_ZAGR) {
      try {
        await konkurencja.odbierz({ rynek: d.allegro });
        const rynkiKont = Object.keys(allegro.KONTA).map((k) => az.rynekOferty(k, d.kod));
        const zAuto = db.prepare(`SELECT id, rynek, asin, tw_id, ean, ean_czas, konk_co_h FROM oferty WHERE platforma = '${az.PLATFORMA}'
            AND rynek IN (${rynkiKont.map(() => '?').join(',')}) AND auto = 1 AND aktywna = 1 AND ilosc > 0 AND tw_id IS NOT NULL`).all(...rynkiKont)
          .map((o) => ({ ...o, rynek: az.zRynkuOferty(o.rynek).konto }));
        if (!zAuto.length) continue;
        await konkurencja.odswiezEan(zAuto);
        const z = await konkurencja.zlec(zAuto, Date.now(), { rynek: d.allegro, klasy: konkurencja.klasyTowarow(d.allegro) });
        if (z.eanow) (wynik.niezbednik_zagr ||= {})[d.kod] = z;
      } catch (e) {
        stan.set('blad_niezbednik', `${d.allegro}: ${e.message}`);
        console.error(new Date().toISOString(), `[pricing] Niezbędnik ${d.allegro}:`, e.message);
      }
    }
  }
  if (platformy.has('amazon') && minelo('sync_oferty', SYNC_MS)) {
    etap('lista Amazon');
    const s = await synchronizuj();
    stan.set('sync_oferty', JSON.stringify(s.map((x) => [x.rynek, x.ofert])));
    wynik.sync = s.reduce((a, x) => a + x.ofert, 0);
  }

  // eMAG: lista ofert = synchronizacja + materiał do obserwacji, osobno na każdy rynek (RO, HU, BG —
  // to samo konto i dane logowania). Błąd jednego rynku tylko odnotowujemy, reszta idzie dalej.
  let emagSurowe = null;
  const emagKraje = new Set();
  if (platformy.has('emag') && emag.skonfigurowany()) {
    emagSurowe = [];
    const podsum = {};
    for (const kraj of EMAG_KRAJE) {
      etap(`lista eMAG ${kraj}`);
      try {
        const lista = await emag.wszystkieOferty(kraj);
        const s = await synchronizujEmag(lista, kraj);
        emagSurowe.push(...lista);
        emagKraje.add(kraj);
        podsum[kraj] = s;
        // Stawki prowizji per oferta — porcjami; błąd nie zatrzymuje przebiegu (kalkulator ma stawkę domyślną).
        try {
          const pr = await odswiezProwizje(lista, 120, kraj);
          if (pr.sprawdzone) (wynik.emag_prowizje ||= {})[kraj] = pr;
        } catch (e) { console.error(new Date().toISOString(), `[pricing] eMAG ${kraj} prowizje:`, e.message); }
      } catch (e) {
        stan.set('blad_emag', `${kraj}: ${e.message}`);
        console.error(new Date().toISOString(), `[pricing] eMAG ${kraj}:`, e.message);
      }
    }
    if (emagKraje.size) {
      stan.set('sync_emag', JSON.stringify(podsum));
      wynik.emag = Object.fromEntries(Object.entries(podsum).map(([k, s]) => [k, s.aktywne]));
    }
  }

  // Kaufland: lista ofert (units) = synchronizacja + nasze id_unit do obserwacji i zapisu, osobno na
  // storefront. Bez kluczy w .env pomijany; błąd nie zatrzymuje Amazona ani eMAG.
  const kauflandSurowe = [];
  const kauflandRynki = new Set();
  if (platformy.has('kaufland') && kaufland.skonfigurowany()) {
    const podsum = {};
    for (const rynek of KAUFLAND_RYNKI) {
      etap(`lista Kaufland ${rynek}`);
      try {
        const lista = await kaufland.wszystkieUnits(rynek);
        podsum[rynek] = await synchronizujKaufland(lista, rynek);
        kauflandSurowe.push(...lista);
        kauflandRynki.add(rynek);
      } catch (e) {
        stan.set('blad_kaufland', `${rynek}: ${e.message}`);
        console.error(new Date().toISOString(), `[pricing] Kaufland ${rynek}:`, e.message);
      }
    }
    if (kauflandRynki.size) {
      stan.set('sync_kaufland', JSON.stringify(podsum));
      wynik.kaufland = Object.fromEntries(Object.entries(podsum).map(([k, s]) => [k, s.aktywne]));
    }
  }

  const pelnyTeraz = !czesciowy && (pelny || minelo('obserwacja_pelna', PELNY_MS));
  const zapisWlaczony = process.env.PRICING_ZAPIS === '1';

  // Empik: lista ofert raz na dobę (eksport OF52 — pełny wolno raz na dobę; OF21 strona po stronie Empik
  // dławi i przebieg stał przez to 17 min). Naszą cenę i Buy Box daje obserwacja (P11), więc między
  // synchronizacjami lista nie jest potrzebna. Błąd Empiku nie zatrzymuje reszty przebiegu.
  let empikSurowe = null, empikOk = false;
  if (platformy.has('empik') && empik.skonfigurowany()) {
    etap('lista Empik');
    try {
      if (minelo('sync_empik', SYNC_MS)) {
        empikSurowe = await empik.wszystkieOferty();
        const s = await synchronizujEmpik(empikSurowe);
        stan.set('sync_empik', JSON.stringify(s));
        wynik.empik = s.aktywne;
        // Stawki prowizji per kategoria z zamówień (pricing/empik-prowizje.js) — razem z listą, raz na dobę.
        try { wynik.empik_stawki = await odswiezStawki(); } catch (e) { console.error(new Date().toISOString(), '[pricing] Empik stawki:', e.message); }
      }
      empikOk = true;
    } catch (e) {
      stan.set('blad_empik', e.message);
      console.error(new Date().toISOString(), '[pricing] Empik:', e.message);
    }
  }

  // Allegro: lista aktywnych ofert każdego podpiętego konta (jak eMAG — ta sama lista idzie do obserwacji).
  // Konto bez tokenu pomijamy po cichu (jeszcze niepodpięte); błąd jednego konta nie zatrzymuje reszty.
  const allegroSurowe = [];
  const allegroKonta = new Set();
  if (platformy.has('allegro') && allegro.skonfigurowany()) {
    const podsum = {};
    const podpiete = allegro.kontaAutoryzowane();
    for (const konto of ALLEGRO_KONTA.filter((k) => podpiete.includes(k))) {
      etap(`lista Allegro ${konto}`);
      try {
        const lista = await allegro.wszystkieOferty(konto);
        podsum[konto] = await synchronizujAllegro(konto, lista);
        allegroSurowe.push(...lista);
        allegroKonta.add(konto);
        // Stawki prowizji per oferta (podgląd opłat Allegro) — porcjami; błąd nie zatrzymuje przebiegu.
        try {
          const pr = await odswiezProwizjeAllegro(konto, lista, 400);
          if (pr.sprawdzone) (wynik.allegro_prowizje ||= {})[konto] = pr;
        } catch (e) { console.error(new Date().toISOString(), `[pricing] Allegro ${konto} prowizje:`, e.message); }
      } catch (e) {
        stan.set('blad_allegro', `${konto}: ${e.message}`);
        console.error(new Date().toISOString(), `[pricing] Allegro ${konto}:`, e.message);
      }
    }
    if (allegroKonta.size) {
      stan.set('sync_allegro', JSON.stringify(podsum));
      wynik.allegro = Object.fromEntries(Object.entries(podsum).map(([k, x]) => [k, x.aktywne]));
    }
  }

  // Oferty wystawione z ekranu Ceny → „Do wystawienia”, które sync właśnie zobaczył: status `widoczna` i automat
  // (pricing/wystawianie.js — te same warunki co POST /api/ceny/automat). Przed wyborem ofert, żeby nowa oferta z
  // automatem dostała decyzję już w tym przebiegu.
  if (platformy.has('empik')) {
    try {
      const e = await sprawdzImportyEmpik();
      if (e.odrzucone) wynik.wystawione_empik = e;
    } catch (e) { console.error(new Date().toISOString(), '[pricing] importy Empik:', e.message); }
  }
  try {
    const d = dopnijWystawione();
    if (d.widoczne) wynik.wystawione = d;
  } catch (e) { console.error(new Date().toISOString(), '[pricing] wystawione:', e.message); }

  // Amazon i Empik: oferty z automatem co przebieg, cały katalog w pełnej obserwacji (limity API).
  // eMAG, Allegro i Kaufland: zawsze cały katalog — obserwacja czyta listę pobraną wyżej (Kaufland dokłada
  // ranking Buy Boxa per produkt).
  const oferty = db.prepare(`SELECT id, platforma, rynek, sku, asin, tw_id, auto, genius, dopasowanie, prowizja, min_reczne, max_reczne, ean, konk_przebicie, konk_sledz FROM oferty
     WHERE ((platforma = 'amazon' AND ? AND (auto = 1 OR ?)) OR (platforma = 'emag' AND ?) OR (platforma = 'empik' AND ? AND (auto = 1 OR ?))
            OR (platforma = 'allegro' AND ?) OR (platforma = 'kaufland' AND ?) OR (platforma = '${az.PLATFORMA}' AND ?))
       AND aktywna = 1 AND ilosc > 0 AND tw_id IS NOT NULL`).all(platformy.has('amazon') ? 1 : 0, pelnyTeraz ? 1 : 0, emagKraje.size ? 1 : 0,
    empikOk ? 1 : 0, pelnyTeraz ? 1 : 0, allegroKonta.size ? 1 : 0, kauflandRynki.size ? 1 : 0, allegroKonta.size ? 1 : 0)
    .filter((o) => o.platforma !== 'emag' || emagKraje.has(o.rynek))       // rynek eMAG z błędem pobrania — bez decyzji
    .filter((o) => o.platforma !== 'allegro' || allegroKonta.has(o.rynek))  // konto Allegro z błędem pobrania — też
    .filter((o) => o.platforma !== az.PLATFORMA || allegroKonta.has(az.zRynkuOferty(o.rynek)?.konto))   // i jego rynki CZ/SK/HU
    .filter((o) => o.platforma !== 'kaufland' || kauflandRynki.has(o.rynek));
  wynik.ofert = oferty.length;
  wynik.pelny = pelnyTeraz;
  if (!oferty.length) return wynik;

  const amazon = oferty.filter((o) => o.platforma === 'amazon');
  const emagOf = oferty.filter((o) => o.platforma === 'emag');
  const empikOf = oferty.filter((o) => o.platforma === 'empik');
  const allegroOf = oferty.filter((o) => o.platforma === 'allegro');
  const zagrOf = oferty.filter((o) => o.platforma === az.PLATFORMA);
  const kauflandOf = oferty.filter((o) => o.platforma === 'kaufland');
  // Genius i stawka prowizji są per RYNEK (ten sam towar: RO 16%, HU 18%) — mapa tw_Id → { kolumna: wartość }.
  const poKolumnie = (lista, pole, ok, wartosc) => {
    const m = new Map();
    for (const o of lista) if (ok(o[pole])) (m.get(o.tw_id) || m.set(o.tw_id, {}).get(o.tw_id))[kluczKolumny(o.platforma, o.rynek)] = wartosc(o[pole]);
    return m;
  };
  const geniusPoTw = poKolumnie(emagOf, 'genius', (v) => v != null, (v) => !!v);
  // Stawka prowizji per oferta: eMAG z commission/estimate, Empik z kategorii (pricing/empik-prowizje.js),
  // Allegro z podglądu opłat (pricing/sync-allegro.js odswiezProwizje).
  const prowizjaPoTw = poKolumnie([...emagOf, ...empikOf, ...allegroOf], 'prowizja', (v) => v > 0, (v) => v);
  // Najnowszy raport Top ofert, który ta obserwacja Allegro widzi — po przebiegu nie trzeba go przeliczać osobno.
  const raportTop = allegroOf.length ? ostatniRaportTop() : null;
  // Raport Niezbędnika zlecony na początku przebiegu — zwykle już gotowy; jeśli nie, chwilę czekamy.
  if (allegroOf.length && stan.get('nsp_raport')?.wartosc) {
    etap('Niezbędnik — odbiór raportu');
    try {
      const r = await konkurencja.odbierz({ czekajMs: 90_000 });
      if (r?.gotowy) wynik.niezbednik = { ...(wynik.niezbednik || {}), odebrane: r.ok, bledy: r.bledy };
    } catch (e) {
      stan.set('blad_niezbednik', e.message);
      console.error(new Date().toISOString(), '[pricing] Niezbędnik odbiór:', e.message);
    }
  }
  for (const d of zagrOf.length ? az.RYNKI_ZAGR : []) {
    if (!stan.get(konkurencja.kluczStanu('nsp_raport', d.allegro))?.wartosc) continue;
    etap(`Niezbędnik ${d.allegro} — odbiór raportu`);
    try { await konkurencja.odbierz({ czekajMs: 60_000, rynek: d.allegro }); } catch (e) {
      stan.set('blad_niezbednik', `${d.allegro}: ${e.message}`);
      console.error(new Date().toISOString(), `[pricing] Niezbędnik ${d.allegro} odbiór:`, e.message);
    }
  }
  etap('obserwacje i pasy');
  // Empik: błąd P11 (limit, awaria) = oferty bez obserwacji w tym przebiegu, reszta idzie dalej.
  const obsEmpik = empikOf.length ? obserwujEmpik(empikOf, { surowe: empikSurowe }).catch((e) => {
    stan.set('blad_empik', e.message);
    console.error(new Date().toISOString(), '[pricing] Empik obserwacja:', e.message);
    return new Map();
  }) : new Map();
  // Strategie towarów (pricing/strategie.js): automat używa tylko AKTYWNYCH — strategia w podglądzie zmienia
  // wyłącznie to, co pokazuje ekran (wdrożenie kontrolowane, decyzja usera 2026-10-19). Błąd = przebieg jak dziś.
  let strategie = { poTw: new Map(), zakonczone: [] };
  try {
    strategie = await sledz('strategie', strategieDane.strategieDlaPasow([...new Set(oferty.map((o) => o.tw_id))]));
    if (strategie.poTw.size) wynik.strategie = strategie.poTw.size;
  } catch (e) {
    stan.set('blad_strategie', e.message);
    console.error(new Date().toISOString(), '[pricing] strategie:', e.message);
  }
  const [obsA, obsE, obsP, obsL, pasy, obsK, obsZ] = await Promise.all([
    amazon.length ? sledz('obserwacja Amazon', obserwuj(amazon, { naPostep: (i, n) => postep.czeka.set('obserwacja Amazon', `${i}/${n}`) })) : new Map(),
    emagOf.length ? sledz('obserwacja eMAG', obserwujEmag(emagOf, emagSurowe)) : new Map(),
    sledz('obserwacja Empik', obsEmpik),
    allegroOf.length ? sledz('obserwacja Allegro', obserwujAllegro(allegroOf, allegroSurowe)) : new Map(),
    sledz('pasy z GT', pasyHurtem(oferty.map((o) => o.tw_id), geniusPoTw, prowizjaPoTw, strategie.poTw)),
    kauflandOf.length ? sledz('obserwacja Kaufland', obserwujKaufland(kauflandOf, kauflandSurowe,
      { naPostep: (x) => postep.czeka.set('obserwacja Kaufland', `${x.gotowe}/${x.wszystkie}, błędy ${x.bledy}`) })) : new Map(),
    zagrOf.length ? sledz('obserwacja Allegro CZ/SK/HU', obserwujAllegroZagr(zagrOf, allegroSurowe)) : new Map(),
  ]);
  etap('decyzje i wysyłka');
  if (obsA.bledyPaczek) wynik.bledy_paczek = obsA.bledyPaczek;
  if (emagOf.length) wynik.emag_obs = { ofert: obsE.size, zmian: obsE.nowe || 0 };
  if (kauflandOf.length) wynik.kaufland_obs = { ofert: obsK.size, zmian: obsK.nowe || 0, ...(obsK.bledy ? { bledy: obsK.bledy } : {}) };
  if (empikOf.length) wynik.empik_obs = { ofert: obsP.size, zmian: obsP.nowe || 0 };
  if (allegroOf.length) wynik.allegro_obs = { ofert: obsL.size, zmian: obsL.nowe || 0 };
  if (zagrOf.length) wynik.allegro_zagr_obs = { ofert: obsZ.size, zmian: obsZ.nowe || 0 };
  const obs = { get: (id) => obsA.get(id) || obsE.get(id) || obsP.get(id) || obsL.get(id) || obsK.get(id) || obsZ.get(id) };
  // Podłoga cen Allegro CZ/SK/HU: kurs przelicznika Allegro (sync-allegro) i — dla NaTropie — najniższa cena ekajtek
  // tego towaru na tym samym rynku (zasada usera 2026-11-21: NaTropie nie taniej niż ekajtek).
  const kursyAllegro = (() => { try { return JSON.parse(stan.get('allegro_kursy')?.wartosc || '{}'); } catch { return {}; } })();
  const cenyGlowne = new Map();
  for (const o of zagrOf) {
    const r = az.zRynkuOferty(o.rynek), c = obsZ.get(o.id)?.cena;
    if (r?.konto !== az.KONTO_GLOWNE || !(c > 0)) continue;
    const k = `${o.tw_id}|${r.kod}`;
    cenyGlowne.set(k, Math.min(cenyGlowne.get(k) ?? Infinity, c));
  }
  const allegroPoId = new Map(allegroSurowe.map((x) => [`${x._konto}|${x.id}`, x]));
  const kluczEmag = (kraj, sku) => `${kraj}|${String(sku || '').trim().toUpperCase()}`;
  const emagPoSku = new Map((emagSurowe || []).map((x) => [kluczEmag(x._kraj, x.part_number), x]));
  const kauflandPoSku = new Map(kauflandSurowe.map((u) => [kluczEmag(u._rynek, u.id_offer), u]));

  const zapisz = db.prepare(`INSERT INTO decyzje (oferta_id, cena_przed, cena_nowa, min, max, kod, powod, wyslano, auto, zysk, marza, zysk_nowa, blad, marza_nowa, cena_cel, zysk_cel)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const kody = {};
  const wysylka = { wyslane: 0, odrzucone: 0 };
  const doPotwierdzenia = [];   // oferty z przyjętą zmianą — sprawdzimy je jeszcze raz po kilku minutach
  // Empik: import cen (PRI01) wolno wysłać najwyżej raz na minutę — decyzje zbieramy i po pętli idą
  // jednym plikiem. { o, ob, d, wiersz } — wiersz decyzji dostaje wynik wysyłki przed zapisem do bazy.
  const empikPaczka = [];
  // Decyzje liczymy w pamięci, a zapis do bazy robimy po wysłaniu — wywołania API nie mogą
  // trzymać otwartej transakcji SQLite (WMS czyta tę bazę w tym samym czasie).
  const wiersze = [];
  // Kontekst reguły „czułej na utratę BB" (pricing/model.js, reguła 6) — z historii decyzji tej oferty.
  const okno = `-${DOMYSLNE_REGULY.blokadaPodwyzekH} hours`;
  // Ręczna podwyżka z ekranu (`korekta`) to decyzja człowieka, nie podwyżka „po zysk” — reguła 6 jej nie cofa.
  // Powrót po nieudanym szukaniu BB (`bb_powrot`, reguła 15) też nie — inaczej następny przebieg wróciłby na minimum.
  const ostPodwyzka = db.prepare(`SELECT cena_przed, cena_nowa FROM decyzje WHERE oferta_id = ? AND wyslano = 1
      AND cena_nowa > cena_przed AND kod NOT IN ('korekta', 'bb_powrot') AND czas >= datetime('now', ?) ORDER BY id DESC LIMIT 1`);
  const cofniecie = db.prepare(`SELECT 1 FROM decyzje WHERE oferta_id = ? AND kod LIKE 'cofniecie%'
      AND czas >= datetime('now', ?) LIMIT 1`);
  // Reguła 8 (wojna o grosze): wysłane obniżki od ostatniej obserwacji z NASZYM Buy Boxem (najdalej
  // 3 doby wstecz) i godziny od ostatniej z nich. Liczymy RÓŻNE ceny, nie wysyłki: Amazon potrafi
  // pokazać nową cenę dopiero po >30 min i ta sama obniżka idzie 2–3 razy (HWHJDY16 DE 15.10:
  // 71,43 wysłane trzy razy, BB przyszedł po trzecim) — to jeden krok, nie trzy. Schodki −5%
  // (`obnizka_limit`, `na_min_limit`) się nie liczą: to zejście do dalekiego Buy Boxa, którego
  // jeszcze nie dogoniliśmy, a nie konkurent odpowiadający na nasz krok (na produkcji liczenie
  // schodków dawało 9 „wojen” zamiast 3).
  const obnizkiBezBb = db.prepare(`SELECT COUNT(DISTINCT cena_nowa) AS n, (julianday('now') - julianday(MAX(czas))) * 24 AS godzOd
      FROM decyzje WHERE oferta_id = ? AND wyslano = 1 AND kod IN ('obnizka', 'na_min')
       AND czas >= datetime('now', '-72 hours')
       AND czas > COALESCE((SELECT MAX(czas) FROM obserwacje WHERE oferta_id = ? AND bb_nasz = 1), '')`);
  // Reguła 11 (bez konkurencji, Allegro CZ/SK/HU): godziny od ostatniej WYSŁANEJ podwyżki tej oferty.
  const godzOdPodwyzki = db.prepare(`SELECT (julianday('now') - julianday(MAX(czas))) * 24 AS h FROM decyzje
      WHERE oferta_id = ? AND wyslano = 1 AND cena_nowa > cena_przed`);
  // Reguły 11, 12 i 13: najniższa cena, z której reguła 6 musiała się wycofać w ostatnich 7 dniach — sufit wolnych
  // podwyżek i „połowa drogi” zwykłej podwyżki, żeby nie próbować codziennie tej samej przegranej ceny.
  // Reguła 15: także cena sprzed każdego kroku szukania BB — przy niej Buy Boxa nie było (po złapaniu BB próbujemy
  // w górę najwyżej w połowie drogi do ostatniej takiej ceny).
  const kodySzukania = KODY_SZUKANIA_BB.map((k) => `'${k}'`).join(', ');
  const nieudanaPodwyzka = db.prepare(`SELECT MIN(cena_przed) AS c FROM decyzje
      WHERE oferta_id = ? AND wyslano = 1 AND (kod LIKE 'cofniecie%' OR kod IN (${kodySzukania})) AND czas >= datetime('now', '-7 days')`);
  // Reguła 15 — bieżące szukanie Buy Boxa = wysłane kroki po ostatniej wysłanej decyzji innego rodzaju (w tym powrocie)
  // i po ostatniej obserwacji z jakimkolwiek Buy Boxem, najdalej 72 h wstecz. Stan żyje w `decyzje` i `obserwacje` —
  // bez osobnej tabeli, jak reguły 6 i 8. Granice sesji liczymy tylko, gdy kroki w ogóle są (obserwacje to miliony
  // wierszy — skan bez okna czasu kosztował na produkcji ~4 ms na ofertę).
  const szukanieKroki = db.prepare(`SELECT cena_przed, cena_nowa, czas, (julianday('now') - julianday(czas)) * 1440 AS min_od
      FROM decyzje WHERE oferta_id = ? AND wyslano = 1 AND kod IN (${kodySzukania}) AND czas >= datetime('now', '-72 hours') ORDER BY id`);
  const szukanieInnaDecyzja = db.prepare(`SELECT MAX(czas) AS c FROM decyzje WHERE oferta_id = ? AND wyslano = 1
      AND kod NOT IN (${kodySzukania}) AND czas >= datetime('now', '-72 hours')`);
  const szukanieObsBb = db.prepare(`SELECT MAX(czas) AS c FROM obserwacje WHERE oferta_id = ?
      AND (bb_nasz = 1 OR bb_cena IS NOT NULL) AND czas >= datetime('now', '-72 hours')`);
  // Ostatnia obserwacja po wysłaniu, która jeszcze pokazywała starą cenę — od niej liczymy, jak długo nowa jest widoczna.
  const szukanieStara = db.prepare(`SELECT (julianday('now') - julianday(MAX(czas))) * 1440 AS m FROM obserwacje
      WHERE oferta_id = ? AND czas > ? AND (cena IS NULL OR ABS(cena - ?) >= 0.005)`);
  // Najwyższa cena niższa od obecnej, przy której w ostatnich 24 h Buy Box był nasz — cel skoku reguły 15.
  const szukanieCenaZBb = db.prepare(`SELECT MAX(cena) AS c FROM obserwacje WHERE oferta_id = ? AND bb_nasz = 1
      AND czas >= datetime('now', '-24 hours') AND cena < ? - 0.005`);
  const szukaniePauza = db.prepare(`SELECT (julianday('now') - julianday(MAX(czas))) * 24 AS h FROM decyzje
      WHERE oferta_id = ? AND wyslano = 1 AND kod = 'bb_powrot' AND czas >= datetime('now', '-30 days')`);
  const szukanie = (id, cena) => {
    let kroki = szukanieKroki.all(id);
    if (kroki.length) {
      const granica = [szukanieInnaDecyzja.get(id)?.c, szukanieObsBb.get(id)?.c].filter(Boolean).sort().pop();
      if (granica) kroki = kroki.filter((k) => k.czas > granica);
    }
    const ost = kroki[kroki.length - 1];
    return {
      start: kroki[0]?.cena_przed ?? null, cena: ost?.cena_nowa ?? null, minOdWyslania: ost?.min_od ?? null,
      minOdWidocznosci: ost ? (szukanieStara.get(id, ost.czas, ost.cena_nowa)?.m ?? ost.min_od) : null,
      pauzaOdH: szukaniePauza.get(id)?.h ?? null,
      cenaZBb: cena > 0 ? szukanieCenaZBb.get(id, cena)?.c ?? null : null,
    };
  };
  // Reguła 14: godziny od ostatniej obserwacji z naszym Buy Boxem (remis z rotacją = stoimy).
  const bbNaszOd = db.prepare(`SELECT (julianday('now') - julianday(MAX(czas))) * 24 AS h FROM obserwacje
      WHERE oferta_id = ? AND bb_nasz = 1 AND czas >= datetime('now', '-7 days')`);
  // Decyzję liczymy co przebieg, ale niewysłaną zapisujemy tylko, gdy się zmieniła (niżej).
  const ostDecyzja = db.prepare('SELECT * FROM decyzje WHERE oferta_id = ? ORDER BY id DESC LIMIT 1');
  // Automat czytany jeszcze raz tuż przed wysłaniem: przebieg trwa minuty, a w tym czasie człowiek mógł go
  // wyłączyć albo zmienić cenę ręcznie (POST /api/ceny/cena wyłącza automat) — stara kopia by to nadpisała.
  const autoTeraz = db.prepare('SELECT auto FROM oferty WHERE id = ?');
  for (const o of oferty) {
    const ob = obs.get(o.id);
    if (!ob) { kody.brak_odpowiedzi = (kody.brak_odpowiedzi || 0) + 1; continue; }
    let pas = zGranicami((pasy.get(o.tw_id) || {})[kluczKolumny(o.platforma, o.rynek)] || null, o);
    const rz = o.platforma === az.PLATFORMA ? az.zRynkuOferty(o.rynek) : null;
    if (rz && pas) {
      const glowne = rz.konto !== az.KONTO_GLOWNE ? cenyGlowne.get(`${o.tw_id}|${rz.kod}`) ?? null : null;
      pas = az.zPodloga(pas, az.podloga({ cenaPl: ob.cenaPl, kurs: kursyAllegro[rz.kod]?.kurs, def: rz.def, cenaGlownego: glowne }));
    }
    // Przebicie ustawiane przy ofercie (remis / kwota — kolumna konk_przebicie): od 2026-10-26 na każdym kanale
    // (decyzja usera: „czy o ile przebijać, czy remisować — wygrywaj o zero”); puste = krok kanału (kolumny.js
    // `reguly.krok`, domyślnie 0,01). Allegro z listą konkurentów z Niezbędnika: cel wybiera doModelu — najtańszy
    // konkurent, którego da się przebić nad minimum (pricing/konkurencja-allegro.js).
    const reguly = { ...(kolumna(o.platforma, o.rynek)?.reguly || {}) };
    if (o.platforma === 'allegro' || o.konk_przebicie != null) reguly.krok = konkurencja.przebicie(o.konk_przebicie);
    // Ścisk (Allegro PL, kolumna konk_sledz): równo ze śledzonym sprzedawcą, podłoga marża 0% — tylko gdy jest w wyniku.
    const scisk = o.platforma === 'allegro' && o.konk_sledz ? konkurencja.sciskOferty(ob, pas, (pasy.get(o.tw_id) || {})[kluczKolumny(o.platforma, o.rynek)]) : null;
    if (scisk) { pas = scisk.pas; reguly.krok = scisk.krok; }
    const obM = scisk ? scisk.ob : ob.konkurenci ? konkurencja.doModelu(ob, pas?.min, reguly.krok) : ob;
    const d = decyzja(obM, pas || {}, reguly, {
      ostatniaPodwyzka: ostPodwyzka.get(o.id, okno) || null,
      blokadaPodwyzek: !!cofniecie.get(o.id, okno),
      obnizkiBezBb: obnizkiBezBb.get(o.id, o.id) || null,
      godzOdPodwyzki: reguly.bezKonkurencjiPct > 0 ? godzOdPodwyzki.get(o.id)?.h ?? null : null,
      nieudanaPodwyzka: reguly.bezKonkurencjiPct > 0 || reguly.polowaPoPorazce ? nieudanaPodwyzka.get(o.id)?.c ?? null : null,
      bbNaszOdH: reguly.remisRotacjaH > 0 ? bbNaszOd.get(o.id)?.h ?? null : null,
      // Tylko tam, gdzie reguła 15 może zadziałać (nikt nie ma BB, są inne oferty) — trzy zapytania na ofertę.
      szukanie: reguly.szukajBbPct > 0 && obM.bbNasz == null && !(obM.bbCena > 0) && obM.najtanszaInna > 0 ? szukanie(o.id, obM.cena) : null,
    });
    // CZ/SK/HU: cena w jednostkach rynku (CZK 1, HUF 5) i nigdy pod podłogą po zaokrągleniu.
    if (rz && d.zmiana) {
      let c = az.zaokraglij(d.cena, rz.def);
      if (pas?.min > 0 && c < pas.min) c = az.zaokraglij(pas.min, rz.def, 'gora');
      if (Math.abs(c - ob.cena) < 1e-9) Object.assign(d, { cena: ob.cena, zmiana: false });
      else d.cena = c;
      if (d.cel != null) d.cel = az.zaokraglij(d.cel, rz.def);
    }
    if (pas?.blad && d.kod === 'brak_pasa') d.powod = pas.blad;   // sprzeczne ręczne granice — powiedz które
    if (pas?.strategia) d.powod += ` · strategia „${pas.strategia.nazwa}”${pas.zrodlo_min === 'reczne' || pas.zrodlo_max === 'reczne' ? ' z odstępstwem (ręczne granice oferty)' : ''}`;
    if (scisk) d.powod = `${scisk.opis} · ${d.powod}`;
    else if (o.konk_sledz && o.platforma === 'allegro') d.powod += ` · ścisk ${o.konk_sledz}: brak go w wyniku Niezbędnika — zwykły automat`;
    if (!scisk && obM.podMin > 0 && obM.podMin < ob.konkurenci.length) d.powod += `; tańszych pod naszym minimum: ${obM.podMin} — przebijamy najtańszego nad minimum`;
    if (o.auto && d.zmiana && autoTeraz.get(o.id)?.auto !== 1) o.auto = 0;
    const teraz = pas && ob.cena ? pas.ocen(ob.cena) : null;
    const potem = pas && d.zmiana ? pas.ocen(d.cena) : teraz;
    const celOc = pas && d.zmiana && d.cel !== d.cena ? pas.ocen(d.cel) : potem;
    let wyslano = 0, blad = null, wPaczce = false;
    // Druga linia obrony obok POST /automat: bez pewnego dopasowania do GT nie wysyłamy, nawet gdy
    // auto = 1 (np. włączone przed wprowadzeniem zasady albo przez bezpośredni zapis w bazie). Kanał
    // `tylkoOdczyt` (pricing/kolumny.js) nie wysyła nigdy — także tu, nie tylko w routes/ceny.js.
    // `wysylkaPoZgodzie` (Allegro od 2026-10-19): automat liczy, ale wysyła dopiero po decyzji usera (.env).
    const kanalZapis = !kolumna(o.platforma, o.rynek)?.tylkoOdczyt && !wysylkaWstrzymana(kolumna(o.platforma, o.rynek));
    if (zapisWlaczony && o.auto && d.zmiana && pas && kanalZapis && pewneDopasowanie(o.dopasowanie) && o.platforma === 'empik') {
      empikPaczka.push({ o, ob, d });
      wPaczce = true;
    } else if (zapisWlaczony && o.auto && d.zmiana && pas && kanalZapis && pewneDopasowanie(o.dopasowanie)) {
      etap(`wysyłka ${kluczKolumny(o.platforma, o.rynek)} ${o.sku}`);
      try {
        let w;
        if (o.platforma === 'amazon') w = await ustawCene(o.rynek, o.sku, d.cena);
        else if (o.platforma === 'emag') {
          // Oferta z listy pobranej na początku przebiegu: id eMAG, VAT i zakres min/max z panelu.
          const s = emagPoSku.get(kluczEmag(o.rynek, o.sku));
          w = s ? await emag.ustawCene(s, d.cena) : { ok: false, blad: 'oferty nie ma na liście eMAG z tego przebiegu' };
        } else if (o.platforma === 'allegro') {
          // Oferta z listy tego przebiegu (numer, format, reguła cenowa Allegro — zmianaCeny ją sprawdza).
          const s = allegroPoId.get(`${o.rynek}|${o.asin}`);
          w = s ? await allegro.ustawCene(s, d.cena) : { ok: false, blad: 'oferty nie ma na liście Allegro z tego przebiegu' };
        } else if (rz) {
          // Rynek zagraniczny tej samej oferty: zdjęcie reguły przelicznika z tego rynku + cena w walucie rynku.
          const s = allegroPoId.get(`${rz.konto}|${o.asin}`);
          w = s ? await allegro.ustawCeneZagr(s, rz.kod, d.cena) : { ok: false, blad: 'oferty nie ma na liście Allegro z tego przebiegu' };
        } else if (o.platforma === 'kaufland') {
          // Unit z listy pobranej na początku przebiegu: id_unit i minimum Smart Pricing.
          const u = kauflandPoSku.get(kluczEmag(o.rynek, o.sku));
          w = u ? await kaufland.ustawCene(u, d.cena) : { ok: false, blad: 'oferty nie ma na liście Kaufland z tego przebiegu' };
        } else w = { ok: false, blad: `zapis na ${o.platforma} nieobsługiwany` };
        if (w.ok) { wyslano = 1; wysylka.wyslane++; doPotwierdzenia.push(o); }
        else { blad = w.blad || `${o.platforma}: ${w.status}`; wysylka.odrzucone++; }
      } catch (e) { blad = e.message; wysylka.odrzucone++; }
      console.log(new Date().toISOString(), `[pricing] ${kluczKolumny(o.platforma, o.rynek)} ${o.sku}: ${ob.cena} → ${d.cena} ${wyslano ? 'WYSŁANO' : 'NIE WYSŁANO: ' + blad}`);
    }
    const wiersz = [o.id, ob.cena, d.cena, pas?.min ?? null, pas?.max ?? null, d.kod, d.powod, wyslano, o.auto,
      teraz?.zysk ?? null, teraz?.marza ?? null, potem?.zysk ?? null, blad, potem?.marza ?? null,
      d.cel ?? null, celOc?.zysk ?? null];
    if (wPaczce) empikPaczka[empikPaczka.length - 1].wiersz = wiersz;
    // Decyzja niewysłana, bez błędu i taka sama jak poprzednia nie dostaje nowego wiersza (eMAG to cały
    // katalog co przebieg). Wysłane i odrzucone zapisujemy zawsze — na nich stoją reguły 6 i 8 i log.
    if (wPaczce || wyslano || blad || !takaSamaDecyzja(ostDecyzja.get(o.id), { kod: d.kod, cena_przed: ob.cena, cena_nowa: d.cena,
      cena_cel: d.cel ?? null, min: pas?.min ?? null, max: pas?.max ?? null, zysk: teraz?.zysk ?? null,
      zysk_nowa: potem?.zysk ?? null, zysk_cel: celOc?.zysk ?? null })) wiersze.push(wiersz);
    if (o.auto) kody[d.kod] = (kody[d.kod] || 0) + 1;
  }
  etap('import cen Empik');
  if (empikPaczka.length) wynik.empik_import = await wyslijEmpik(empikPaczka, empikSurowe, wysylka, doPotwierdzenia);
  etap('zapis decyzji');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const w of wiersze) zapisz.run(...w);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  // Przypisania, którym minęła data końca albo wyprzedaż się skończyła (stan GT) — towar wraca na domyślną.
  if (strategie.zakonczone.length) {
    const powody = new Map(strategie.zakonczone.map((z) => [z.tw_id, z.powod]));
    wynik.strategie_koniec = strategieDane.zdejmij([...powody.keys()], 'system:strategie', { akcja: 'strategia_koniec', powod: (tw) => powody.get(tw) });
  }
  if (wysylka.wyslane || wysylka.odrzucone) wynik.wysylka = wysylka;
  if (doPotwierdzenia.length) wynik.doPotwierdzenia = doPotwierdzenia;
  if (pelnyTeraz) stan.set('obserwacja_pelna', oferty.length);
  if (raportTop) stan.set('top_przeliczony', raportTop);
  wynik.sekundy = Math.round((Date.now() - t0) / 1000);   // pulpit na ekranie Ceny pokazuje, ile trwał przebieg
  stan.set(czesciowy ? 'przebieg_czesciowy' : 'przebieg', JSON.stringify(wynik));
  return { ...wynik, automat: kody };
}

// Empik: jeden import cen (PRI01) na przebieg. Do sprawdzenia promocji (import by ją skasował) bierzemy
// naszą ofertę z listy tego przebiegu (eksport), a zwykle z P11 tej samej obserwacji (ob.surowa); OF21 po
// SKU tylko awaryjnie — Empik go dławi (~33 s na zapytanie). Bez oferty nie wiemy, czy jest promocja,
// więc nie wysyłamy. Wynik trafia do wierszy decyzji (indeksy jak w `wiersz` w przebiegu: 7 = wyslano, 12 = blad).
// `ok` znaczy „Empik przyjął plik”; czy cena weszła, pokaże potwierdzenie (PRI02 + P11).
const W_WYSLANO = 7, W_BLAD = 12;
async function wyslijEmpik(paczka, surowe, wysylka, doPotwierdzenia) {
  const poSku = new Map((surowe || []).map((x) => [String(x.shop_sku || '').trim().toUpperCase(), x]));
  const doWyslania = [];
  for (const x of paczka) {
    let s = poSku.get(String(x.o.sku).trim().toUpperCase()) || (x.ob?.surowa ? { ...x.ob.surowa, shop_sku: x.o.sku } : null);
    if (!s) {
      try { s = (await empik.ofertaPoSku(x.o.sku))[0]; } catch (e) { x.blad = `nie udało się pobrać oferty Empik: ${e.message}`; }
    }
    if (s) doWyslania.push({ x, surowa: s });
    else x.blad ||= 'oferty nie ma na liście Empik';
  }
  const res = doWyslania.length ? await empik.ustawCeny(doWyslania.map(({ x, surowa }) => ({ surowa, cena: x.d.cena }))) : { importId: null, wyniki: [] };
  doWyslania.forEach(({ x }, i) => { const w = res.wyniki[i]; if (w.ok) x.ok = true; else x.blad = w.blad; });
  for (const x of paczka) {
    if (x.ok) { x.wiersz[W_WYSLANO] = 1; wysylka.wyslane++; doPotwierdzenia.push(x.o); }
    else { x.wiersz[W_BLAD] = x.blad || 'Empik: nie wysłano'; wysylka.odrzucone++; }
    console.log(new Date().toISOString(), `[pricing] EMPIK_PL ${x.o.sku}: ${x.ob.cena} → ${x.d.cena} ${x.ok ? `WYSŁANO (import ${res.importId})` : 'NIE WYSŁANO: ' + x.blad}`);
  }
  if (res.importId) stan.set('empik_import', JSON.stringify({ id: res.importId, ofert: paczka.filter((x) => x.ok).length }));
  return res.importId;
}

// Potwierdzenie po wysłaniu: Amazon pokazuje nową cenę po ~3 min, a pełny przebieg jest co 30.
// Sprawdzamy więc wysłane oferty jeszcze raz po PRICING_POTWIERDZENIE_MIN (domyślnie 5) — sama
// obserwacja, bez decyzji. Ekran WMS od razu ma wtedy faktyczny stan (cena i Buy Box po zmianie).
const POTWIERDZENIE_MS = interwalMsZMinut(process.env.PRICING_POTWIERDZENIE_MIN, 5, 'PRICING_POTWIERDZENIE_MIN');
// eMAG wprowadza nową cenę po ~4 min (test FPCNM42 15.10) — sprawdzamy później niż Amazona.
const POTWIERDZENIE_EMAG_MS = interwalMsZMinut(process.env.PRICING_POTWIERDZENIE_EMAG_MIN, 8, 'PRICING_POTWIERDZENIE_EMAG_MIN');
// Empik: czas od importu cen (PRI01) do ceny na stronie jeszcze nieznany — do zmierzenia testem zapisu.
const POTWIERDZENIE_EMPIK_MS = interwalMsZMinut(process.env.PRICING_POTWIERDZENIE_EMPIK_MIN, 10, 'PRICING_POTWIERDZENIE_EMPIK_MIN');
// Allegro: PATCH 200 = „zmiany wdrożymy od razu” (dokumentacja), 202 = w toku — czas do zmierzenia testem zapisu.
const POTWIERDZENIE_ALLEGRO_MS = interwalMsZMinut(process.env.PRICING_POTWIERDZENIE_ALLEGRO_MIN, 5, 'PRICING_POTWIERDZENIE_ALLEGRO_MIN');
// Kaufland: cena widoczna w rankingu Buy Boxa po 1–2 min (test HASG1777-G1784, 16.10).
const POTWIERDZENIE_KAUFLAND_MS = interwalMsZMinut(process.env.PRICING_POTWIERDZENIE_KAUFLAND_MIN, 3, 'PRICING_POTWIERDZENIE_KAUFLAND_MIN');

// Ręczne zmiany cen z ekranu (POST /api/ceny/cena) wysyła WMS, nie worker — worker tylko je potwierdza,
// tą samą drogą co własne wysyłki. Sprawdzamy dwa razy: po czasie propagacji platformy i po trzykrotności
// (Amazon 3–10 min, eMAG RO bywa wolniejszy), bo oferty bez automatu obserwujemy tylko co 6 h.
// Zapamiętane w pamięci procesu — po restarcie korekta z ostatnich 2 h może być sprawdzona raz jeszcze.
const PROPAGACJA_MS = { amazon: POTWIERDZENIE_MS, emag: POTWIERDZENIE_EMAG_MS, empik: POTWIERDZENIE_EMPIK_MS, allegro: POTWIERDZENIE_ALLEGRO_MS,
  kaufland: POTWIERDZENIE_KAUFLAND_MS, [az.PLATFORMA]: POTWIERDZENIE_ALLEGRO_MS };
const sprawdzoneKorekty = new Map();   // id decyzji → ile razy sprawdzona
function korektyDoPotwierdzenia() {
  const wiersze = db.prepare(`SELECT d.id AS dec_id, (julianday('now') - julianday(d.czas)) * 86400000 AS ms,
      o.id, o.platforma, o.rynek, o.sku, o.asin, o.tw_id, o.auto, o.genius, o.dopasowanie, o.prowizja
    FROM decyzje d JOIN oferty o ON o.id = d.oferta_id
    WHERE d.kod = 'korekta' AND d.wyslano = 1 AND d.czas >= datetime('now', '-2 hours')`).all();
  const lista = [];
  for (const w of wiersze) {
    const n = sprawdzoneKorekty.get(w.dec_id) || 0;
    const opoznienie = PROPAGACJA_MS[w.platforma] || POTWIERDZENIE_MS;
    if (n >= 2 || !PLATFORMY.has(w.platforma === az.PLATFORMA ? 'allegro' : w.platforma) || w.ms < opoznienie * (n ? 3 : 1)) continue;
    sprawdzoneKorekty.set(w.dec_id, n + 1);
    if (!lista.some((o) => o.id === w.id)) lista.push(w);
  }
  for (const id of sprawdzoneKorekty.keys()) if (!wiersze.some((w) => w.dec_id === id)) sprawdzoneKorekty.delete(id);
  return lista;
}

// Raport „Czynniki Top oferty” wgrany z ekranu (pricing/allegro-top.js): czas najnowszego i czy repricer już go
// przeliczył. Nowy raport = przebieg samego Allegro od razu (koszty, min/max i raport już mamy, nasze ceny
// z listy Allegro to ~4 zapytania, kilka sekund) — zamiast czekać do 30 min na pełny przebieg.
const ostatniRaportTop = () => db.prepare('SELECT MAX(raport_czas) AS c FROM allegro_top').get()?.c || null;
function nowyRaportTop() {
  const r = ostatniRaportTop();
  return r && r > (stan.get('top_przeliczony')?.wartosc || '') ? r : null;
}

async function przebiegBezpieczny(opcje) {
  const t0 = Date.now();
  etap('start');
  postep.czeka.clear();
  try {
    const w = await przebieg(opcje);
    const doPotwierdzenia = w.doPotwierdzenia || [];
    delete w.doPotwierdzenia;
    console.log(new Date().toISOString(), `[pricing] przebieg ${((Date.now() - t0) / 1000).toFixed(0)} s`, JSON.stringify(w));
    return doPotwierdzenia;
  } catch (e) {
    // Błąd jednego przebiegu (API, GT) nie zabija procesu — następny spróbuje znowu.
    stan.set('blad', e.message);
    console.error(new Date().toISOString(), '[pricing] błąd przebiegu:', e.message);
    return [];
  } finally {
    etap(null);              // potwierdzenie, które zawiśnie po przebiegu, nie dostanie w logu cudzego etapu
    postep.czeka.clear();
  }
}

async function potwierdz(wszystkie) {
  const oferty = wszystkie.filter((o) => o.platforma === 'amazon');
  const emagOf = wszystkie.filter((o) => o.platforma === 'emag');
  const empikOf = wszystkie.filter((o) => o.platforma === 'empik');
  const allegroOf = wszystkie.filter((o) => o.platforma === 'allegro');
  if (emagOf.length) await potwierdzEmag(emagOf);
  if (empikOf.length) await potwierdzEmpik(empikOf);
  if (allegroOf.length) await potwierdzAllegro(allegroOf);
  const zagrOf = wszystkie.filter((o) => o.platforma === az.PLATFORMA);
  if (zagrOf.length) await potwierdzAllegroZagr(zagrOf);
  const kauflandOf = wszystkie.filter((o) => o.platforma === 'kaufland');
  if (kauflandOf.length) await potwierdzKaufland(kauflandOf);
  if (!oferty.length) return;
  try {
    const obs = await obserwuj(oferty);
    for (const o of oferty) {
      const ob = obs.get(o.id);
      console.log(new Date().toISOString(), `[pricing] potwierdzenie ${o.rynek} ${o.sku}: na Amazonie ${ob ? ob.cena : '?'}`
        + `, Buy Box ${ob ? (ob.bbNasz ? 'nasz' : ob.bbNasz === false ? 'INNY' : '?') : '?'}`);
    }
  } catch (e) {
    console.error(new Date().toISOString(), '[pricing] błąd potwierdzenia:', e.message);
  }
}

// eMAG: bez pobierania całej listy (32 zapytania) — po jednym zapytaniu na wysłaną ofertę, a obserwacja
// tą samą drogą co w przebiegu (obserwujEmag: zmieniony stan = nowy wiersz, ekran przestaje „czekać”).
async function potwierdzEmag(oferty) {
  try {
    const surowe = [];
    for (const o of oferty) {
      surowe.push(...await emag.ofertaPoSku(o.sku, o.rynek));
      await new Promise((r) => setTimeout(r, 350));
    }
    const obs = await obserwujEmag(oferty, surowe);
    for (const o of oferty) {
      const ob = obs.get(o.id);
      console.log(new Date().toISOString(), `[pricing] potwierdzenie EMAG_${o.rynek} ${o.sku}: na eMAG ${ob ? ob.cena : '?'}`
        + `, Buy Box ${ob ? (ob.bbNasz ? 'nasz' : ob.bbNasz === false ? 'INNY' : '?') : '?'}`);
    }
  } catch (e) {
    console.error(new Date().toISOString(), '[pricing] błąd potwierdzenia eMAG:', e.message);
  }
}

// Empik: status ostatniego importu cen (PRI02, odrzucone linie z PRI03) i obserwacja wysłanych ofert z P11.
async function potwierdzEmpik(oferty) {
  try {
    const imp = (() => { try { return JSON.parse(stan.get('empik_import')?.wartosc || 'null'); } catch { return null; } })();
    if (imp?.id) {
      const st = await empik.statusImportu(imp.id);
      console.log(new Date().toISOString(), `[pricing] Empik import ${imp.id}: ${st ? `${st.status}, zmienione ${st.zmienione}, błędne linie ${st.bledy}` : 'brak statusu'}`);
      if (st?.raport) console.error(new Date().toISOString(), '[pricing] Empik odrzucone ceny:', (await empik.raportBledow(imp.id)).trim().slice(0, 2000));
    }
    const obs = await obserwujEmpik(oferty);
    for (const o of oferty) {
      const ob = obs.get(o.id);
      console.log(new Date().toISOString(), `[pricing] potwierdzenie EMPIK_PL ${o.sku}: na Empiku ${ob ? ob.cena : '?'}`
        + `, Buy Box ${ob ? (ob.bbNasz ? 'nasz' : ob.bbNasz === false ? 'INNY' : '?') : '?'}`);
    }
  } catch (e) {
    console.error(new Date().toISOString(), '[pricing] błąd potwierdzenia Empik:', e.message);
  }
}

// Allegro: po jednym zapytaniu na wysłaną ofertę (po numerze), obserwacja tą samą drogą co w przebiegu.
async function potwierdzAllegro(oferty) {
  try {
    const surowe = [];
    for (const o of oferty) {
      const s = await allegro.ofertaPoId(o.rynek, o.asin);
      if (s) surowe.push(s);
    }
    const obs = await obserwujAllegro(oferty, surowe);
    for (const o of oferty) {
      const ob = obs.get(o.id);
      console.log(new Date().toISOString(), `[pricing] potwierdzenie ALLEGRO_${o.rynek} ${o.sku}: na Allegro ${ob ? ob.cena : '?'}`);
    }
  } catch (e) {
    console.error(new Date().toISOString(), '[pricing] błąd potwierdzenia Allegro:', e.message);
  }
}

// Allegro CZ/SK/HU: ta sama oferta po numerze z konta (cena rynku z additionalMarketplaces) i obserwacja jak w przebiegu.
async function potwierdzAllegroZagr(oferty) {
  try {
    const surowe = [];
    for (const o of oferty) {
      const r = az.zRynkuOferty(o.rynek);
      const s = r && await allegro.ofertaPoId(r.konto, o.asin);
      if (s && !surowe.some((x) => x._konto === s._konto && x.id === s.id)) surowe.push(s);
    }
    const obs = await obserwujAllegroZagr(oferty, surowe);
    for (const o of oferty) {
      const ob = obs.get(o.id);
      console.log(new Date().toISOString(), `[pricing] potwierdzenie ALLEGRO_${o.rynek} ${o.sku}: na Allegro ${ob ? ob.cena : '?'}${ob?.regula ? ' (reguła wciąż na rynku!)' : ''}`);
    }
  } catch (e) {
    console.error(new Date().toISOString(), '[pricing] błąd potwierdzenia Allegro CZ/SK/HU:', e.message);
  }
}

// Kaufland: unit wysłanej oferty po SKU (jedno zapytanie) + jej ranking Buy Boxa — ta sama droga co w przebiegu.
// Sprawdzamy po PRICING_POTWIERDZENIE_KAUFLAND_MIN (domyślnie 3 min).
async function potwierdzKaufland(oferty) {
  try {
    const surowe = [];
    for (const o of oferty) surowe.push(...await kaufland.unitPoSku(o.sku, o.rynek));
    const obs = await obserwujKaufland(oferty, surowe);
    for (const o of oferty) {
      const ob = obs.get(o.id);
      console.log(new Date().toISOString(), `[pricing] potwierdzenie KAUFLAND_${o.rynek} ${o.sku}: na Kauflandzie ${ob ? ob.cena : '?'}`
        + `, Buy Box ${ob ? (ob.bbNasz ? 'nasz' : ob.bbNasz === false ? 'INNY' : '?') : '?'}`);
    }
  } catch (e) {
    console.error(new Date().toISOString(), '[pricing] błąd potwierdzenia Kaufland:', e.message);
  }
}

module.exports = { przebieg, korektyDoPotwierdzenia, nowyRaportTop };

// Log do pliku pisze SAM worker (logs/pricing.log), a zadanie harmonogramu uruchamia node.exe
// bezpośrednio. Wcześniej log szedł przez `cmd /c ... >> plik` — Stop-ScheduledTask zabijał wtedy
// tylko cmd, osierocony node działał dalej na starym kodzie i trzymał plik logu, przez co nowy
// start odbijał się błędem (2026-10-13).
function logujDoPliku() {
  const fs = require('fs');
  const path = require('path');
  const plik = path.join(__dirname, '..', 'logs', 'pricing.log');
  fs.mkdirSync(path.dirname(plik), { recursive: true });
  for (const metoda of ['log', 'error', 'warn']) {
    const oryg = console[metoda].bind(console);
    console[metoda] = (...a) => {
      oryg(...a);
      try { fs.appendFileSync(plik, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n'); } catch { /* log nie może zabić workera */ }
    };
  }
}

if (require.main === module) {
  if (process.argv.includes('--log')) logujDoPliku();
  if (process.argv.includes('--raz')) {
    przebiegBezpieczny({ pelny: process.argv.includes('--pelny') }).then(() => process.exit(0));
  } else {
    const ms = interwalMsZMinut(process.env.PRICING_INTERWAL_MIN, 30, 'PRICING_INTERWAL_MIN');
    // Strażnik: zadanie dłuższe niż PRICING_STRAZNIK_MIN (domyślnie 2 × interwał; przebieg trwa zwykle 6–18 min)
    // kończy proces z kodem 1. Zawieszonej obietnicy nie da się przerwać, a zwolnienie kolejki obok niej groziłoby
    // dwoma przebiegami naraz (zawieszony mógłby się obudzić i wysłać ceny z decyzji sprzed godziny). Nowy proces
    // podnosi harmonogram: „ponów po awarii” w zadaniu NIE działa na kod wyjścia (zmierzone na SRV 24.10 — wyjście
    // z kodem 1 to dla harmonogramu „ukończono pomyślnie”), dlatego WMS-Pricing ma wyzwalacz powtarzany co 5 min
    // z „nie uruchamiaj nowego wystąpienia”: gdy proces żyje, wyzwalacz nic nie robi; gdy go nie ma — startuje go.
    // Zawieszenie w pętli wysyłki: wysłane ceny zostają w logu (WYSŁANO), ale wiersze decyzji tego przebiegu
    // przepadają (zapis idzie po wysyłce) — reguły 6 i 8 nie zobaczą tych zmian.
    const STRAZNIK_MS = interwalMsZMinut(process.env.PRICING_STRAZNIK_MIN, 2 * ms / 60000, 'PRICING_STRAZNIK_MIN');
    console.log(`[pricing] worker startuje, przebieg co ${ms / 60000} min, strażnik po ${STRAZNIK_MS / 60000} min, `
      + (process.env.PRICING_ZAPIS === '1' ? 'oferty z automatem zmieniają ceny na Amazonie' : 'HAMULEC: PRICING_ZAPIS ≠ 1, żadna cena nie idzie na Amazona'));
    // Jedna rzecz naraz (pricing/kolejka-workera.js): pełny przebieg czeka na krótkie zadania, potwierdzenia
    // czekają na swoją kolej zamiast przepadać.
    const kolejka = utworzKolejke({
      limitMs: STRAZNIK_MS,
      poZawieszeniu: (b) => {
        const co = opisPostepu();
        console.error(new Date().toISOString(), `[pricing] STRAŻNIK: ${co || 'bez etapu przebiegu'} — kończę proces, harmonogram uruchomi go od nowa`);
        try { stan.set('blad', `strażnik: ${b.opis} wisiał ${b.minut} min${co ? ` (${co})` : ''} — proces zakończony`); } catch { /* wyjście ważniejsze niż wpis */ }
        process.exit(1);
      },
    });
    setInterval(() => kolejka.straznik(), 60_000);
    const potw = (lista, opoznienie, platforma) => lista.length
      && kolejka.potwierdzenie(() => potwierdz(lista), opoznienie, `potwierdzenie ${platforma} (${lista.length})`);
    const tik = () => kolejka.przebieg(() => przebiegBezpieczny(), (doPotwierdzenia = []) => {
      potw(doPotwierdzenia.filter((o) => o.platforma === 'amazon'), POTWIERDZENIE_MS, 'Amazon');
      potw(doPotwierdzenia.filter((o) => o.platforma === 'emag'), POTWIERDZENIE_EMAG_MS, 'eMAG');
      potw(doPotwierdzenia.filter((o) => o.platforma === 'empik'), POTWIERDZENIE_EMPIK_MS, 'Empik');
      potw(doPotwierdzenia.filter((o) => o.platforma === 'allegro'), POTWIERDZENIE_ALLEGRO_MS, 'Allegro');
      potw(doPotwierdzenia.filter((o) => o.platforma === az.PLATFORMA), POTWIERDZENIE_ALLEGRO_MS, 'Allegro CZ/SK/HU');
      potw(doPotwierdzenia.filter((o) => o.platforma === 'kaufland'), POTWIERDZENIE_KAUFLAND_MS, 'Kaufland');
    });
    tik();
    setInterval(tik, ms);
    // Billing Allegro per zamówienie (pricing/billing-allegro.js: opłaty, dopłaty Allegro Ceny) — POZA kolejką: sam
    // odczyt API i zapis do własnej tabeli, a analiza sprzedaży ma je widzieć w minutach, nie po 6–18-minutowym przebiegu.
    if (PLATFORMY.has('allegro')) {
      const { pobierzBilling } = require('./billing-allegro');
      const BILLING_MS = interwalMsZMinut(process.env.PRICING_BILLING_MIN, 5, 'PRICING_BILLING_MIN');
      let billingTrwa = false;
      const billing = async () => {
        if (billingTrwa) return;
        billingTrwa = true;
        try { await pobierzBilling(); } catch (e) { console.error(new Date().toISOString(), '[pricing] billing Allegro:', e.message); }
        finally { billingTrwa = false; }
      };
      setTimeout(billing, 30_000);
      setInterval(billing, BILLING_MS);
    }
    // Obsługa klienta Allegro (obsluga/sync-allegro.js → db/obsluga.db): wątki Centrum Wiadomości, reklamacje,
    // zamówienia rozmówców i śledzenie przesyłek. POZA kolejką jak billing — sam odczyt API i własna baza; nic nie
    // wysyła i nie oznacza wątków jako przeczytane. OBSLUGA_ALLEGRO=0 wyłącza. Projekt: docs/obsluga-klienta-allegro.md.
    if (PLATFORMY.has('allegro') && process.env.OBSLUGA_ALLEGRO !== '0') {
      const { synchronizuj: synchronizujObsluge } = require('../obsluga/sync-allegro');
      const OBSLUGA_MS = interwalMsZMinut(process.env.OBSLUGA_MIN, 2, 'OBSLUGA_MIN');
      let obslugaTrwa = false;
      const obsluga = async () => {
        if (obslugaTrwa) return;
        obslugaTrwa = true;
        try {
          const w = await synchronizujObsluge({ log: (s) => console.error(new Date().toISOString(), s) });
          const zmiany = w.reduce((n, x) => n + (x.zmienione || 0), 0);
          if (zmiany || w.some((x) => x.blad || x.bledy)) console.log(new Date().toISOString(), '[pricing] obsługa Allegro:', JSON.stringify(w));
        } catch (e) { console.error(new Date().toISOString(), '[pricing] obsługa Allegro:', e.message); }
        finally { obslugaTrwa = false; }
      };
      setTimeout(obsluga, 60_000);
      setInterval(obsluga, OBSLUGA_MS);
    }
    // Poczta info@ / zakupy@ (obsluga/sync-poczta.js): IMAP tylko do odczytu, ludzkie maile (Amazon, Kaufland, Empik,
    // sklep, zwykłe) do tych samych wątków co Allegro. Bez OBSLUGA_IMAP_HOST albo z OBSLUGA_POCZTA=0 — wyłączone.
    if (process.env.OBSLUGA_IMAP_HOST && process.env.OBSLUGA_POCZTA !== '0') {
      const { synchronizujPoczte } = require('../obsluga/sync-poczta');
      const POCZTA_MS = interwalMsZMinut(process.env.OBSLUGA_POCZTA_MIN, 3, 'OBSLUGA_POCZTA_MIN');
      let pocztaTrwa = false;
      const poczta = async () => {
        if (pocztaTrwa) return;
        pocztaTrwa = true;
        try {
          const w = await synchronizujPoczte({ log: (s) => console.error(new Date().toISOString(), s) });
          const nowe = w.reduce((n, x) => n + (x.foldery || []).reduce((m, f) => m + (f.wiadomosci || 0), 0), 0);
          if (nowe || w.some((x) => x.blad || (x.foldery || []).some((f) => f.bledy))) console.log(new Date().toISOString(), '[pricing] obsługa poczta:', JSON.stringify(w));
        } catch (e) { console.error(new Date().toISOString(), '[pricing] obsługa poczta:', e.message); }
        finally { pocztaTrwa = false; }
      };
      setTimeout(poczta, 120_000);
      setInterval(poczta, POCZTA_MS);
    }
    // Indeks zamówień Sellasist dla obsługi klienta (obsluga/sellasist-zamowienia.js): numer listu przewozowego i
    // faktury przy wątkach Amazon / Kaufland / Empik / Media Expert / sklep. Tylko odczyt Sellasist; OBSLUGA_SELLASIST=0 wyłącza.
    if (process.env.SELLASIST_API_KEY && process.env.OBSLUGA_SELLASIST !== '0') {
      const { synchronizujSellasist } = require('../obsluga/sellasist-zamowienia');
      const SELLASIST_MS = interwalMsZMinut(process.env.OBSLUGA_SELLASIST_MIN, 5, 'OBSLUGA_SELLASIST_MIN');
      let sellasistTrwa = false;
      const sellasist = async () => {
        if (sellasistTrwa) return;
        sellasistTrwa = true;
        try {
          const w = await synchronizujSellasist({ log: (s) => console.error(new Date().toISOString(), s) });
          if (w.bledy) console.log(new Date().toISOString(), '[pricing] obsługa Sellasist:', JSON.stringify(w));
        } catch (e) { console.error(new Date().toISOString(), '[pricing] obsługa Sellasist:', e.message); }
        finally { sellasistTrwa = false; }
      };
      setTimeout(sellasist, 150_000);
      setInterval(sellasist, SELLASIST_MS);
    }
    // Amazon Pending → ZK z rezerwacją w GT (services/amazon-pending.js, 2026-11-30): zamówienie przed płatnością nie
    // trafia do GT, więc inne kanały sprzedawały tę samą sztukę. POZA kolejką — SP-API Orders + most. Tryb
    // AMAZON_PENDING_ZK: '1' = zapis, 'podglad' = same decyzje w logu, brak = wyłączone. Wynik w stan.amazon_pending.
    if (process.env.SPAPI_REFRESH_TOKEN && ['1', 'podglad'].includes(process.env.AMAZON_PENDING_ZK)) {
      const amazonPending = require('../services/amazon-pending');
      const PENDING_MS = interwalMsZMinut(process.env.AMAZON_PENDING_MIN, 5, 'AMAZON_PENDING_MIN');
      let pendingTrwa = false;
      const pendingZk = async () => {
        if (pendingTrwa) return;
        pendingTrwa = true;
        try {
          const w = await amazonPending.przebieg({ log: (s) => console.error(new Date().toISOString(), s) });
          if (w.blad || w.zalozone?.length || w.usuniete?.length || w.numery || w.bledy?.length || w.tryb === 'podglad') {
            console.log(new Date().toISOString(), `[pricing] Amazon Pending (${w.tryb || '-'}): Pending ${w.pending}, nasze ZK ${w.nasze},`
              + ` założone ${w.zalozone?.length ?? 0}/${w.planZaloz ?? 0}, usunięte ${w.usuniete?.length ?? 0}/${w.planUsun ?? 0},`
              + `${w.numery ? ` numer oryginału ${w.numery},` : ''}`
              + ` do sprawdzenia ${w.doSprawdzenia?.length ?? 0}${w.bledy?.length ? `, błędy ${JSON.stringify(w.bledy).slice(0, 500)}` : ''}${w.blad ? ` BŁĄD ${w.blad}` : ''}`);
          }
          stan.set('amazon_pending', JSON.stringify({ ...w, czas: new Date().toISOString() }));
        } catch (e) { console.error(new Date().toISOString(), '[pricing] Amazon Pending:', e.message); }
        finally { pendingTrwa = false; }
      };
      setTimeout(pendingZk, 45_000);
      setInterval(pendingZk, PENDING_MS);
    }
    // Erli: cena = Allegro ekajtek + 5% w obie strony (pricing/erli-ceny.js, zasada usera 2026-11-26) — POZA kolejką,
    // jak billing: czyta listę produktów Erli (~50 zapytań) i ceny Allegro z bazy, zmienia tylko rozjechane.
    // Hamulec PRICING_ZAPIS ≠ 1 = tylko log, bez zmian. Bez ERLI_API_KEY albo z PRICING_ERLI_CENY=0 — wyłączone.
    if (process.env.ERLI_API_KEY && process.env.PRICING_ERLI_CENY !== '0') {
      const { pilnujCen } = require('./erli-ceny');
      const ERLI_MS = interwalMsZMinut(process.env.PRICING_ERLI_MIN, 60, 'PRICING_ERLI_MIN');
      let erliTrwa = false;
      const erliCeny = async () => {
        if (erliTrwa) return;
        erliTrwa = true;
        try {
          const zapisz = process.env.PRICING_ZAPIS === '1';
          const w = await pilnujCen({ zapisz, log: (s) => console.error(new Date().toISOString(), s) });
          if (w.ponizej || w.powyzej || w.bledy) {
            console.log(new Date().toISOString(), `[pricing] Erli ceny: sprawdzone ${w.sprawdzone}, ≠ Allegro+5%: niżej ${w.ponizej} / wyżej ${w.powyzej}, zmienione ${w.zmienione}`
              + `${w.zamrozone ? `, zamrożone ${w.zamrozone}` : ''}${w.bledy ? `, błędy ${w.bledy}` : ''}${zapisz ? '' : ' (HAMULEC — bez zmian)'}`);
          }
          stan.set('erli_ceny', JSON.stringify({ ...w, lista: w.lista.slice(0, 50) }));
        } catch (e) { console.error(new Date().toISOString(), '[pricing] Erli ceny:', e.message); }
        finally { erliTrwa = false; }
      };
      setTimeout(erliCeny, 90_000);
      setInterval(erliCeny, ERLI_MS);
    }
    // Kontrola stanów ofert (pricing/kontrola-stanu.js, 2026-12-01): aktywne oferty z ilością przy zerze w GT i oferty
    // z WMS z ilością z dnia wystawienia → stan.kontrola_stanu (Ceny → „Kontrola stanów”). POZA kolejką, tylko odczyt.
    // Co PRICING_KONTROLA_MIN (30) albo od razu po „Przelicz” z ekranu (stan.kontrola_stanu_zlec, sprawdzane co minutę).
    if (process.env.PRICING_KONTROLA_STANU !== '0') {
      const kontrola = require('./kontrola-stanu');
      const KONTROLA_MS = interwalMsZMinut(process.env.PRICING_KONTROLA_MIN, 30, 'PRICING_KONTROLA_MIN');
      let kontrolaTrwa = false, kontrolaOstatnia = 0;
      const kontrolaStanu = async () => {
        if (kontrolaTrwa) return;
        const zlecono = stan.get('kontrola_stanu_zlec')?.wartosc === '1';
        if (!zlecono && Date.now() - kontrolaOstatnia < KONTROLA_MS) return;
        kontrolaTrwa = true;
        kontrolaOstatnia = Date.now();
        if (zlecono) stan.set('kontrola_stanu_zlec', '0');
        try {
          const w = await kontrola.przebieg({ log: (s) => console.error(new Date().toISOString(), s) });
          if (w.liczniki.zero || w.erli_blad) {
            console.log(new Date().toISOString(), `[pricing] kontrola stanów: zero ${w.liczniki.zero}, zamrożone ${w.liczniki.zamrozona}`
              + `, sprawdzone ${w.sprawdzone}, ${w.ms} ms`
              + `${w.erli_blad ? `, Erli: ${w.erli_blad}` : ''}`);
          }
          stan.set('kontrola_stanu', JSON.stringify({ ...w, lista: w.lista.slice(0, 2000) }));
          stan.set('blad_kontrola_stanu', '');
          // Zamykanie ofert przy zerze w GT (pricing/zerowanie.js, 2026-12-03): PRICING_KONTROLA_ZERUJ = lista platform
          // albo „podglad”; brak = tylko pamięć „od kiedy zero” (żeby po włączeniu automat nie czekał od nowa).
          try {
            const z = await require('./zerowanie').auto(w, { log: (s) => console.log(new Date().toISOString(), s) });
            if (z.wlaczony) stan.set('kontrola_zerowanie', JSON.stringify({ czas: new Date().toISOString(), podglad: z.podglad,
              zapisane: z.wyniki.filter((x) => x.status === 'ok').length, prob: z.wyniki.length, pominiete: z.pominiete, przywraca: z.przywraca }));
          } catch (e) { console.error(new Date().toISOString(), '[pricing] zerowanie:', e.message); }
        } catch (e) {
          stan.set('blad_kontrola_stanu', e.message);
          console.error(new Date().toISOString(), '[pricing] kontrola stanów:', e.message);
        } finally { kontrolaTrwa = false; }
      };
      setTimeout(kontrolaStanu, 180_000);
      setInterval(kontrolaStanu, 60_000);
    }
    // Cena sklepu (pricing/cena-sklepu.js, 2026-12-01): towary ze stanem K4+K4G z ceną Specjalną, kosztem, marżą
    // i podpowiedzią dla marży 30% → stan.cena_sklepu (Ceny → „Cena sklepu”). POZA kolejką, tylko odczyt GT.
    // Co PRICING_CENA_SKLEPU_MIN (30) albo od razu po „Przelicz” / zapisie ceny z ekranu (stan.cena_sklepu_zlec).
    if (process.env.PRICING_CENA_SKLEPU !== '0') {
      const cenaSklepu = require('./cena-sklepu');
      const CENA_SKLEPU_MS = interwalMsZMinut(process.env.PRICING_CENA_SKLEPU_MIN, 30, 'PRICING_CENA_SKLEPU_MIN');
      let sklepTrwa = false, sklepOstatnia = 0;
      const przeliczCeneSklepu = async () => {
        if (sklepTrwa) return;
        const zlecono = stan.get('cena_sklepu_zlec')?.wartosc === '1';
        if (!zlecono && Date.now() - sklepOstatnia < CENA_SKLEPU_MS) return;
        sklepTrwa = true;
        sklepOstatnia = Date.now();
        if (zlecono) stan.set('cena_sklepu_zlec', '0');
        try {
          const w = await cenaSklepu.przebieg();
          stan.set('cena_sklepu', JSON.stringify(w));
          stan.set('blad_cena_sklepu', '');
        } catch (e) {
          stan.set('blad_cena_sklepu', e.message);
          console.error(new Date().toISOString(), '[pricing] cena sklepu:', e.message);
        } finally { sklepTrwa = false; }
      };
      setTimeout(przeliczCeneSklepu, 200_000);
      setInterval(przeliczCeneSklepu, 60_000);
    }
    // Skan katalogów platform (pricing/katalogi.js → Ceny → „Do wystawienia”) raz na dobę w nocy, POZA kolejką:
    // trwa ~1 h (eMAG find_by_eans ~25 s na 100 EAN × 3 rynki), a strażnik kolejki ubiłby proces po 60 min. Pisze
    // tylko tabelę `katalog`, cen nie dotyka; z przebiegiem dzieli jedynie limity API (find_by_eans to inny zasób niż
    // lista ofert). Okno 1:00–5:00 czasu lokalnego, poza backupem Windows (23:00–23:45).
    let skanTrwa = false;
    setInterval(() => {
      const h = new Date().getHours();
      if (skanTrwa || h < 1 || h >= 5 || process.env.PRICING_KATALOGI === '0' || !minelo('skan_katalogow_start', 20 * 3600e3)) return;
      skanTrwa = true;
      stan.set('skan_katalogow_start', new Date().toISOString());
      katalogi.skanuj()
        .then((w) => console.log(new Date().toISOString(), '[pricing] skan katalogów:', JSON.stringify(w)))
        .catch((e) => { stan.set('blad_katalog', e.message); console.error(new Date().toISOString(), '[pricing] skan katalogów:', e.message); })
        .finally(() => { skanTrwa = false; });
    }, 10 * 60_000);
    // Ręczne korekty z ekranu i nowy raport Top ofert Allegro — co minutę, gdy kolejka wolna.
    setInterval(() => kolejka.jesliWolne(async () => {
      let lista = [];
      try { lista = korektyDoPotwierdzenia(); } catch (e) { console.error(new Date().toISOString(), '[pricing] korekty:', e.message); }
      if (lista.length) await potwierdz(lista);
      // Nowy raport Top ofert Allegro z ekranu — przeliczamy samo Allegro (decyzje widać w filtrach od razu).
      if (PLATFORMY.has('allegro') && nowyRaportTop()) await przebiegBezpieczny({ platformy: new Set(['allegro']) });
    }, 'korekty / raport Top'), 60_000);
  }
}
