'use strict';

// Ceny konkurencji na Allegro z Niezbędnika (pricing/niezbednik.js) — tylko dla ofert Z AUTOMATEM (decyzja usera
// 2026-10-19: cały katalog to ~5000 ofert, pakiet sprawdzeń by tego nie uniósł; szanse na resztę katalogu daje
// raport „Czynniki Top oferty”, pricing/allegro-top.js). Ustalenia z panelu Niezbędnika (user, 19.10.2026):
//   - przy ofercie: jak często sprawdzamy (co 1/2/3/4 h, domyślnie 4 h) i o ile przebijamy (remis, 1 gr, kwota;
//     domyślnie 1 gr) — kolumny oferty `konk_co_h`, `konk_przebicie`
//   - sprawdzamy tylko w oknie dnia (PRICING_NSP_OKNO, domyślnie 7–23 czasu polskiego) — w nocy bez sensu
//   - z kim konkurujemy: tylko oferty Smart i nowe (filtr wyszukiwania w Niezbędniku), bez naszych kont, bez
//     stanu < 3 i bez kont prywatnych; wysyłka z PL — nie sprawdzamy. Filtr „bez sprzedaży” (popularność 0)
//     wyłączony 2026-10-19 (decyzja usera): wycinał faktyczną Top ofertę (NERG0730: Mienta30 99,99, popularność 0),
//     a popularność 0 ma w wynikach prawie każdy, także my
//   - wynik BEZ żadnej naszej oferty = brak danych, nie „brak konkurencji”: wyszukiwanie po EAN nie znalazło
//     produktu (NERF0319, XSH36786 19.10: 0 ofert, a raport Top pokazywał konkurenta) — wtedy obserwacja
//     bierze raport Top albo zostaje bez konkurencji
//   - konkurent pod naszym minimum: przebijamy najtańszego, którego DA SIĘ przebić nad minimum (wariant C);
//     gdy pod minimum są wszyscy — stoimy na minimum (model, reguła 7)
// Jedno sprawdzenie na EAN obsługuje obie nasze oferty (ekajtek i NaTropie mają często ten sam towar).
// EAN bierzemy z KATALOGU ALLEGRO (oferta → produkt → jego EAN), a z GT tylko awaryjnie: Allegro grupuje oferty
// i wybiera Top po produkcie z katalogu. 19.10 trzy oferty z automatem (NERF0319, XSH36786, NERCHIL2S) miały w GT
// inny EAN niż ich produkt w Allegro i Niezbędnik nie znajdował po nim nic — nawet nas (pomysł usera: „po ID oferty”).
// Szukamy po WSZYSTKICH zapisach EAN-u produktu i po wariantach z zerem/bez zera (12-cyfrowy UPC = EAN-13 z „0”),
// a wyniki łączymy: Niezbędnik szuka EAN-u jak frazy, a sprzedawcy wpisują różne zapisy. 20.10 XSH36786: po
// „193052070883” — my i swiatbajekpl, po „0193052070883” — humbi (Top oferta 149,80, Smart, 101 szt.).
// oferty.ean = lista zapisów rozdzielona przecinkiem (eanyOferty).
// Czyste funkcje na górze (testy w test/pricing-konkurencja-allegro.test.js), baza i API niżej.

const FILTRY = { has_smart: true, condition: 'new' };
const CO_H = [1, 2, 3, 4];
const DOMYSLNE = { co_h: 4, przebicie: 0.01, minStan: 3 };
const TOLERANCJA_MIN = 20;   // przebieg co 30 min — bez zapasu „co 1 h” wypadałoby co 1,5 h
const PRZEBICIE_MAX = 100;   // zł — więcej to raczej literówka niż strategia

const okno = () => {
  const m = String(process.env.PRICING_NSP_OKNO || '7-23').match(/^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/);
  return m && Number(m[1]) < Number(m[2]) && Number(m[2]) <= 24 ? [Number(m[1]), Number(m[2])] : [7, 23];
};
// Bezpiecznik na rynek i dzień, nie budżet: rytm wyznaczają klasy (RYTMY niżej). Do 2026-11-28 było to 500 i limit
// schodził w pierwszym porannym przebiegu — reszta dnia bez sprawdzeń, nowe oferty czekały do jutra.
const limitDzienny = () => (Number(process.env.PRICING_NSP_DZIENNIE) > 0 ? Number(process.env.PRICING_NSP_DZIENNIE) : 4000);
// Jak długo wynik sprawdzenia jest dla repricera prawdziwy — dłużej niż noc bez sprawdzeń, krócej niż doba.
const waznoscH = () => (Number(process.env.PRICING_NSP_WAZNOSC_H) > 0 ? Number(process.env.PRICING_NSP_WAZNOSC_H) : 12);

// Rzadsze sprawdzanie tam, gdzie nic się nie dzieje (oszczędność pakietu, decyzja usera 2026-11-22): „odcisk” wyniku =
// liczba konkurentów po filtrach + trzy najniższe ceny (bez naszych kont — nasze zmiany cen nie są zmianą konkurencji).
// Odcisk niezmieniony od STABILNE_DNI → co STABILNE_H, a gdy przez ten czas nie ma żadnego konkurenta → co BEZ_KONK_H.
// Każda zmiana odcisku wraca do zwykłego rytmu (co_h oferty). Wynik takiego EAN-u jest dla repricera ważny do
// następnego sprawdzenia (+2 h zapasu) — inaczej przy co 24 h repricer uznałby go za nieaktualny i przestał decydować.
const liczbaEnv = (k, d) => (Number(process.env[k]) > 0 ? Number(process.env[k]) : d);
const STABILNOSC = () => ({ dni: liczbaEnv('PRICING_NSP_STABILNE_DNI', 3), h: liczbaEnv('PRICING_NSP_STABILNE_H', 12), bezKonkH: liczbaEnv('PRICING_NSP_BEZ_KONK_H', 24) });

// Klasy EAN-ów i rytm sprawdzeń (decyzja usera 2026-11-28). Limit 500/dzień na rynek nie nadążał za ofertami
// z automatem (PL 1253 EAN-y), więc sprawdzenia dzielimy wg tego, co się z towarem dzieje NA TYM rynku:
//   walka    — automat w 7 dni obniżył cenę albo zszedł na minimum przez konkurencję (decyzje WALKA_KODY, wysłane)
//   sprzedaz — towar sprzedał się na Allegro tego rynku w 30 dni (db/sprzedaz.db); brak bazy = wszystko „sprzedaz”
//   cisza    — ani jedno, ani drugie
//   pusty    — zapis EAN (zwykle wariant z „0”/„00”), który od 3 dni nie zwraca ŻADNEJ oferty, nawet naszej
//              (~30% zapisów — sprawdzane jak każde inne były największym marnotrawstwem pakietu)
// Dwa tryby: „walka” na sezon (każda godzina się liczy) i „ekonomiczny” po świętach — przełącza data (KONIEC_WALKI)
// albo PRICING_NSP_TRYB. Godziny w oknie dnia (PRICING_NSP_OKNO); 24 h = raz dziennie o 7:00, 12 h = 7:00 i 19:00.
// PL w trybie sezonowym ma osobny, gęstszy rytm w godzinach szczytu (SZCZYT niżej).
const RYTMY = {
  walka: { pl: { walka: 3, sprzedaz: 4, cisza: 24, pusty: 168 }, zagr: { walka: 12, sprzedaz: 24, cisza: 72, pusty: 168 } },
  ekonomiczny: { pl: { walka: 8, sprzedaz: 8, cisza: 24, pusty: 168 }, zagr: { walka: 24, sprzedaz: 24, cisza: 72, pusty: 168 } },
};
// Godziny szczytu sprzedaży (decyzja usera 2026-12-07): w trybie sezonowym na PL walka co 1 h i sprzedaż co 2 h, poza
// szczytem walka co 3 h, sprzedaż co 4 h. Pomiar zamówień Allegro PL (30 dni i 1–23.12.2025): 9–12 = 26–27% i 19–22 =
// 27%, najmocniejsza 21:00. Szczyt sprawdzeń zaczyna się godzinę wcześniej (8, 18), bo przebieg trwa ~25 min, a cena
// ma być świeża, zanim przyjdą zamówienia; wejście w szczyt od razu łapie EAN-y sprawdzone ponad godzinę temu.
// PRICING_NSP_SZCZYTY = „od-do,od-do” (godziny czasu polskiego, „do” wyłącznie); „0” albo „-” wyłącza.
const SZCZYT = { walka: { pl: { walka: 1, sprzedaz: 2 } } };
function szczyty() {
  const s = String(process.env.PRICING_NSP_SZCZYTY ?? '').trim();
  if (s === '0' || s === '-') return [];
  const przedzialy = (s || '8-13,18-23').split(',').map((x) => x.match(/^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/))
    .filter((m) => m && Number(m[1]) < Number(m[2]) && Number(m[2]) <= 24).map((m) => [Number(m[1]), Number(m[2])]);
  return przedzialy.length ? przedzialy : [[8, 13], [18, 23]];
}
const wSzczycie = (t, przedzialy = szczyty()) => { const h = godzinaPL(t); return przedzialy.some(([od, doH]) => h >= od && h < doH); };
const KONIEC_WALKI = '2026-12-27';   // pierwszy dzień trybu ekonomicznego (czas polski)
const OPIS_KLASY = { walka: 'walka cenowa w 7 dni', sprzedaz: 'sprzedaż w 30 dni', cisza: 'bez sprzedaży i walki', pusty: 'zapis EAN bez ofert' };
const OPIS_TRYBU = { walka: 'tryb sezonowy', ekonomiczny: 'tryb ekonomiczny' };
const WALKA_KODY = ['obnizka', 'obnizka_limit', 'na_min', 'na_min_limit', 'pod_min', 'wojna_cenowa'];
const DNI_WALKI = 7, DNI_SPRZEDAZY = 30, DNI_PUSTY = 3;
function tryb(teraz = Date.now()) {
  const t = String(process.env.PRICING_NSP_TRYB || '').trim();
  if (RYTMY[t]) return t;
  return dzienPL(teraz) < KONIEC_WALKI ? 'walka' : 'ekonomiczny';
}

const dobryEan = (e) => /^(\d{8}|\d{12,14})$/.test(String(e || '').trim());
// Ten sam kod, różne zapisy w ofertach: bez zer wiodących, z „0” i z „00” (zasada usera 2026-11-17). Pixel Petz Corgi:
// po „0035051540298” Niezbędnik dał 22 oferty od 59,95 zł, po „035051540298” 40 ofert od 42,75 zł — sprzedawcy
// wpisują UPC raz z zerem, raz bez. Dotyczy kodów z zerem na początku i krótszych niż 13 cyfr (rodzina UPC); zwykły
// EAN-13 bez zera zostaje sam — „0” + EAN-13 to GTIN-14, którego w ofertach nikt nie wpisuje, a każdy zapis to
// osobne sprawdzenie z pakietu. Najpierw zapis wejściowy, potem bez zer, z „0”, z „00”; tylko 11–14 cyfr.
function wariantyEan(e) {
  const s = String(e || '').trim();
  if (!/^\d+$/.test(s) || (s.length >= 13 && s[0] !== '0')) return [s];
  const rdzen = s.replace(/^0+/, '');
  return [...new Set([s, rdzen, `0${rdzen}`, `00${rdzen}`])].filter((x) => x === s || (x.length >= 11 && x.length <= 14));
}
const zWariantami = (lista) => [...new Set(lista.map((e) => String(e || '').trim()).filter(dobryEan).flatMap(wariantyEan))];
const eanyOferty = (o) => zWariantami(String(o?.ean || '').split(','));
const coH = (v) => (CO_H.includes(Number(v)) ? Number(v) : DOMYSLNE.co_h);
const przebicie = (v) => (v != null && Number(v) >= 0 && Number(v) <= PRZEBICIE_MAX ? Number(v) : DOMYSLNE.przebicie);
const zBazy = (s) => (s ? Date.parse(String(s).replace(' ', 'T') + 'Z') : NaN);
const pl = (x) => Number(x).toFixed(2).replace('.', ',');
const doBazy = (t) => new Date(t).toISOString().slice(0, 19).replace('T', ' ');
// Formatery raz na proces: new Intl.DateTimeFormat kosztuje ~0,1 ms, a tryb() woła dzienPL przy każdym wpisie
// Niezbędnika (macierz Cen: ~600 ms na otwarcie, gdy formater powstawał za każdym razem — 2026-12-03).
const FMT_GODZINA = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', hour: '2-digit', hourCycle: 'h23' });
const FMT_DZIEN = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' });
const godzinaPL = (t) => Number(FMT_GODZINA.format(new Date(t)));
const dzienPL = (t) => FMT_DZIEN.format(new Date(t));
const wOknie = (t, [od, doH] = okno()) => { const h = godzinaPL(t); return h >= od && h < doH; };
const kwota = (m) => { if (m?.amount == null || m.amount === '') return null; const n = Number(m.amount); return Number.isFinite(n) ? n : null; };

// Oferta z wyniku Niezbędnika → to, czego używamy (i co trzymamy w bazie).
const zWyniku = (x) => ({ oferta: x.offer_id, sprzedawca: x.seller_id, login: x.seller_login, cena: kwota(x.price),
  dostawa: kwota(x.delivery_price), stan: x.stock ?? null, popularnosc: x.popularity ?? null, firma: x.is_company ?? null,
  ss: x.is_superseller ?? null, nazwa: x.name || null });

// Odcisk wyniku (zob. STABILNOSC): oferty z wyniku (zWyniku) → tekst do porównania między sprawdzeniami.
function odcisk(oferty, nasze) {
  const k = konkurenci(oferty, nasze);
  return JSON.stringify([k.lista.length, ...k.lista.slice(0, 3).map((c) => Math.round(c.cena * 100) / 100)]);
}
const BEZ_KONKURENCJI = JSON.stringify([0]);

// Rytm sprawdzania EAN-u: { h, powod } — co_h oferty albo dłużej przy stabilnym wyniku. wpis = wiersz allegro_konkurencja.
function rytm(coHOferty, wpis, teraz = Date.now(), st = STABILNOSC()) {
  const od = zBazy(wpis?.stabilne_od);
  if (!wpis?.odcisk || !Number.isFinite(od) || teraz - od < st.dni * 86_400_000) return { h: coHOferty, powod: null };
  const dni = Math.floor((teraz - od) / 86_400_000);
  if (wpis.odcisk === BEZ_KONKURENCJI) return { h: Math.max(coHOferty, st.bezKonkH), powod: `brak konkurencji od ${dni} dni` };
  return { h: Math.max(coHOferty, st.h), powod: `konkurencja bez zmian od ${dni} dni` };
}
// Ważność wyniku dla repricera przy wydłużonym rytmie: do następnego sprawdzenia + 2 h. `co_h` wpisu = rytm, z jakim
// EAN był zlecony (klasa i tryb, zob. pozycjeHarmonogramu) — bez tego wynik zagranicy sprawdzanej raz dziennie byłby
// po 12 h „nieaktualny” i automat stałby pół doby.
function waznoscWpisuH(wpis, teraz = Date.now()) {
  const r = rytm(DOMYSLNE.co_h, wpis, teraz);
  const plan = Number(wpis?.co_h) > 0 ? Number(wpis.co_h) + 2 : 0;
  return Math.max(r.powod ? r.h + 2 : 0, plan);
}
// Rytm do pokazania przy ofercie: zapisany przy zleceniu (klasa) albo — dla wpisów sprzed klas — wyliczony jak dawniej.
function rytmWpisu(coHOferty, wpis, teraz = Date.now()) {
  if (!(Number(wpis?.co_h) > 0)) return rytm(coHOferty, wpis, teraz);
  const t = tryb(teraz), sz = SZCZYT[t]?.pl?.[wpis.klasa];
  const wSzczycieZlecony = sz != null && Number(wpis.co_h) === sz && sz < RYTMY[t].pl[wpis.klasa];
  return { h: Number(wpis.co_h), powod: [OPIS_KLASY[wpis.klasa], OPIS_TRYBU[t], wSzczycieZlecony && 'godziny szczytu'].filter(Boolean).join(' · ') || null };
}

// Konkurenci po filtrach, rosnąco po cenie towaru. `nasze` — konta z pricing/allegro.js KONTA (numer i login).
function konkurenci(oferty, nasze, { minStan = DOMYSLNE.minStan } = {}) {
  const pomin = { nasze: 0, stan: 0, prywatne: 0 };
  const lista = [], naszeOferty = [];
  for (const c of oferty || []) {
    if (!(c.cena > 0)) continue;
    if (nasze.has(String(c.sprzedawca)) || nasze.has(String(c.login || '').toLowerCase())) { pomin.nasze++; naszeOferty.push(c); continue; }
    if (c.stan != null && c.stan < minStan) { pomin.stan++; continue; }
    if (c.firma === false) { pomin.prywatne++; continue; }
    lista.push(c);
  }
  lista.sort((a, b) => a.cena - b.cena);
  return { lista, pomin, nasze: naszeOferty };
}

// Obserwacja z wyniku Niezbędnika — w kształcie pricing/model.js. Ceny TOWARU (bez dostawy): filtr Smart
// zostawia oferty z darmową dostawą dla klienta Smart, a raport Top ofert Allegro też porównuje cenę towaru.
// `konkurenci` (ceny rosnąco) zostają w obserwacji — cel pod minimum wybiera doModelu(), gdy znamy pas.
// wpisy — wynik(i) dla zapisów EAN-u oferty (jeden obiekt albo lista); łączymy świeże, oferty bez powtórzeń.
const polaczWyniki = (wpisy, teraz, wazH) => {
  const swieze = [].concat(wpisy || []).filter((w) => w && w.czas && !w.blad && teraz - zBazy(w.czas) <= Math.max(wazH, waznoscWpisuH(w, teraz)) * 3_600_000);
  if (!swieze.length) return null;
  const oferty = new Map();
  for (const w of swieze) {
    let lista = [];
    try { lista = JSON.parse(w.oferty || '[]'); } catch { /* uszkodzony wiersz — pomijamy */ }
    for (const c of lista) oferty.set(c.oferta ?? `${c.login}|${c.cena}`, c);
  }
  const czas = swieze.map((w) => w.czas).sort().pop();
  return { oferty: [...oferty.values()], czas, wszystkich: swieze.reduce((a, w) => a + (w.wszystkich ?? 0), 0) };
};
function zNiezbednika(wpisy, cena, nasze, teraz = Date.now(), wazH = waznoscH(), { sledz = null } = {}) {
  if (!(cena > 0)) return null;
  const p = polaczWyniki(wpisy, teraz, wazH);
  if (!p) return null;
  const wpis = { czas: p.czas };
  const k = konkurenci(p.oferty, nasze);
  if (!k.nasze.length) return null;   // wyszukiwanie nie znalazło naszego produktu — wynik nic nie mówi o konkurencji
  const ceny = k.lista.map((c) => c.cena);
  const naj = ceny.length ? ceny[0] : null;
  const nasz = naj == null || cena <= naj + 0.005;
  return { cena, wysylka: 0, bbNasz: nasz, bbInnaNasza: false, bbCena: nasz ? cena : naj, bbFba: false, najtanszaInna: naj,
    konkurencjaNiedostepna: false, ofert: ceny.length, konkurenci: ceny, zrodlo: 'niezbednik', czas: wpis.czas,
    ...(sledz ? { sledzony: sledzonyZOfert(p.oferty, sledz, nasze) } : {}) };
}

// Ścisk (od 2026-12-09, prośba usera — Lilusia2024): oferta śledzi JEDNEGO sprzedawcę. Jego najtańsza oferta
// w wyniku Niezbędnika (bez filtra stanu i firmy — to on jest celem, nie „rynek”) → { login, cena, stan, oferta }
// albo null, gdy go w wyniku nie ma (wyprzedał się, zakończył ofertę).
function sledzonyZOfert(oferty, login, nasze = new Set()) {
  const l = String(login || '').trim().toLowerCase();
  if (!l || nasze.has(l)) return null;
  const jego = (oferty || []).filter((c) => String(c.login || '').toLowerCase() === l && c.cena > 0).sort((a, b) => a.cena - b.cena);
  return jego.length ? { login: jego[0].login, cena: jego[0].cena, stan: jego[0].stan ?? null, oferta: jego[0].oferta ?? null } : null;
}

// Ścisk w workerze: gdy śledzony sprzedawca jest w wyniku — cena RÓWNO z nim (remis, bez reszty konkurencji),
// podłoga = cena przy marży 0% z kalkulatora tego kanału (pasKalk.policz), sufit bez zmian. Pod podłogą stoimy na
// podłodze. Śledzonego brak (albo nie da się policzyć podłogi) → null: zwykły automat z dzisiejszym pasem.
// ob — obserwacja (z sledzony), pas — pas oferty po ręcznych granicach, pasKalk — pas z kalkulatora (z policz).
const SCISK_PODLOGA = { tryb: 'marza', marza: 0, minzysk: 0 };
function sciskOferty(ob, pas, pasKalk) {
  const s = ob?.sledzony;
  if (!s || !pas || !(pas.max > 0) || typeof pasKalk?.policz !== 'function') return null;
  const min = pasKalk.policz(SCISK_PODLOGA);
  if (!(min > 0)) return null;
  const pasS = { ...pas, min, max: Math.max(pas.max, min), zrodlo_min: 'scisk', blad: undefined };
  const obS = doModelu({ ...ob, konkurenci: [s.cena] }, min, 0);
  return { ob: obS, pas: pasS, krok: 0, opis: `ścisk ${s.login} ${pl(s.cena)}${s.stan != null ? ` (${s.stan} szt.)` : ''}, podłoga marża 0% ${pl(min)}` };
}

// Obserwacja dla modelu przy znanym minimum i przebiciu (wariant C): celem jest najtańszy konkurent, którego da się
// przebić nad minimum; tańszych od niego (pod naszym minimum) nie gonimy. Bez listy konkurentów — bez zmian.
function doModelu(ob, min, krok) {
  if (!ob || !Array.isArray(ob.konkurenci)) return ob;
  const k = ob.konkurenci;
  if (!k.length) return { ...ob, bbNasz: true, bbCena: ob.cena, najtanszaInna: null, podMin: 0 };
  const i = min > 0 ? k.findIndex((c) => c - krok >= min - 0.005) : 0;
  if (i < 0) return { ...ob, bbNasz: false, bbCena: k[0], najtanszaInna: k[0], podMin: k.length };
  const cel = k[i];
  const nasz = ob.cena <= cel - krok + 0.005;
  return { ...ob, bbNasz: nasz, bbCena: nasz ? ob.cena : cel, najtanszaInna: cel, podMin: i };
}

// Zapis EAN bez żadnej oferty (nawet naszej) od DNI_PUSTY dni — sprawdzany raz w tygodniu (klasa „pusty”).
function pustyZapis(wpis, teraz = Date.now()) {
  if (!wpis?.czas || wpis.odcisk !== BEZ_KONKURENCJI) return false;
  let oferty;
  try { oferty = JSON.parse(wpis.oferty || '[]'); } catch { return false; }
  const od = zBazy(wpis.stabilne_od);
  return Array.isArray(oferty) && !oferty.length && Number.isFinite(od) && teraz - od >= DNI_PUSTY * 86_400_000;
}
// Klasa oferty: klasy = { walka: Set(tw_id) | null, sprzedaz: Set(tw_id) | null }; null = nie wiemy → „sprzedaz”.
function klasaOferty(o, klasy = {}) {
  if (klasy.walka?.has(o.tw_id)) return 'walka';
  return !klasy.sprzedaz || klasy.sprzedaz.has(o.tw_id) ? 'sprzedaz' : 'cisza';
}
// Pozycje harmonogramu [{ ean, co_h, klasa }] — jedna na EAN; wspólny EAN kilku ofert bierze najczęstszy rytm.
// Ręczne „co X h” przy ofercie (konk_co_h) może tylko przyspieszyć — poza zapisem pustym.
function pozycjeHarmonogramu(oferty, ostatnie, klasy = {}, { zagr = false, teraz = Date.now(), trybNazwa = tryb(teraz), szczyt = wSzczycie(teraz) } = {}) {
  const rynek = zagr ? 'zagr' : 'pl';
  const r = { ...RYTMY[trybNazwa][rynek], ...(szczyt ? SZCZYT[trybNazwa]?.[rynek] : null) };
  const naEan = new Map();
  for (const o of oferty) {
    const kl = klasaOferty(o, klasy);
    for (const ean of eanyOferty(o)) {
      const klE = pustyZapis(ostatnie.get(ean), teraz) ? 'pusty' : kl;
      let h = r[klE];
      if (klE !== 'pusty' && CO_H.includes(Number(o.konk_co_h))) h = Math.min(h, Number(o.konk_co_h));
      const p = naEan.get(ean);
      if (!p || h < p.co_h) naEan.set(ean, { ean, co_h: h, klasa: klE });
    }
  }
  return [...naEan.values()];
}

// Które EAN-y sprawdzić teraz: [{ ean, co_h }] (co_h w godzinach, dowolne — z klas; puste = domyślne 4 h),
// ostatnie: Map(ean → { czas, zlecono }). Najdawniej sprawdzane pierwsze; poza oknem dnia — nic.
function doSprawdzenia(oferty, ostatnie, teraz = Date.now(), { limit = Infinity, oknoH = okno() } = {}) {
  if (!wOknie(teraz, oknoH) || !(limit > 0)) return [];
  const poEan = new Map();
  for (const o of oferty) {
    const ean = String(o.ean || '').trim();
    const h = Number(o.co_h) > 0 ? Number(o.co_h) : DOMYSLNE.co_h;
    if (dobryEan(ean)) poEan.set(ean, Math.min(poEan.get(ean) ?? Infinity, h));
  }
  const due = [];
  for (const [ean, h] of poEan) {
    const w = ostatnie.get(ean);
    const ost = Math.max(zBazy(w?.czas) || 0, zBazy(w?.zlecono) || 0);
    const co = rytm(h, w, teraz).h;   // stabilny wynik — rzadziej (oszczędność pakietu)
    if (!ost || teraz - ost >= co * 3_600_000 - TOLERANCJA_MIN * 60_000) due.push({ ean, ost });
  }
  return due.sort((a, b) => a.ost - b.ost).slice(0, limit).map((d) => d.ean);
}

// Pod kartę i komórkę: najtańsi konkurenci, pominięci, nasze oferty w wynikach.
function podsumowanie(wpisy, nasze, teraz = Date.now()) {
  const lista = [].concat(wpisy || []).filter(Boolean);
  if (!lista.length) return null;
  // Do pokazania także stare wyniki (z „nieaktualne”) — łączymy wszystkie, które mają czas.
  const p = polaczWyniki(lista.map((w) => ({ ...w, blad: null })), teraz, Infinity);
  const zlecono = lista.map((w) => w.zlecono).filter(Boolean).sort().pop() || null;
  const blad = lista.map((w) => w.blad).filter(Boolean)[0] || null;
  const oferty = p?.oferty || [];
  const czas = p?.czas || null;
  const k = konkurenci(oferty, nasze);
  const aktualny = lista.some((w) => w.czas && !w.blad && teraz - zBazy(w.czas) <= Math.max(waznoscH(), waznoscWpisuH(w, teraz)) * 3_600_000);
  return { czas, zlecono, blad, aktualny,
    wszystkich: p?.wszystkich ?? oferty.length, lista: k.lista.slice(0, 8), konkurentow: k.lista.length, pomin: k.pomin,
    uzyteczny: k.nasze.length > 0,
    nasze: k.nasze.map((c) => ({ oferta: c.oferta, login: c.login, cena: c.cena })) };
}

// EAN-y produktu z katalogu Allegro (GET /sale/products/{id}) — wszystkie poprawne wartości parametru „EAN (GTIN)”.
function eanyZProduktu(prod) {
  const wynik = [];
  for (const par of prod?.parameters || []) {
    if (!/EAN|GTIN/i.test(par.name || '')) continue;
    for (const v of par.values || []) { const e = String(v).trim(); if (dobryEan(e)) wynik.push(e); }
  }
  return wynik;
}
const eanZProduktu = (prod) => eanyZProduktu(prod)[0] || null;
const EAN_WAZNOSC_MS = 24 * 3_600_000;   // podpięcie oferty do produktu zmienia się rzadko — raz na dobę wystarczy

// --- baza i API -------------------------------------------------------------------------------------

const naszeKonta = () => {
  const { KONTA } = require('./allegro');
  return new Set(Object.values(KONTA).flatMap((k) => [String(k.id), String(k.login).toLowerCase()]));
};

// Rynki Allegro w Niezbędniku (`marketplace_id`). PL bez prefiksu (jak od początku), CZ/SK/HU z prefiksem rynku w kluczu
// tabeli allegro_konkurencja („cz:5010996…”) i własnymi wpisami w `stan` — inaczej wynik czeski nadpisałby polski.
const sufiksRynku = (rynek = 'allegro-pl') => (rynek === 'allegro-pl' ? '' : String(rynek).replace(/^allegro-/, ''));
const kluczBazy = (rynek, ean) => (sufiksRynku(rynek) ? `${sufiksRynku(rynek)}:${ean}` : ean);
const kluczStanu = (nazwa, rynek) => (sufiksRynku(rynek) ? `${nazwa}_${sufiksRynku(rynek)}` : nazwa);

function wyniki(rynek = 'allegro-pl') {
  const { db } = require('./db');
  const suf = sufiksRynku(rynek);
  if (!suf) return new Map(db.prepare("SELECT * FROM allegro_konkurencja WHERE ean NOT LIKE '%:%'").all().map((r) => [r.ean, r]));
  return new Map(db.prepare('SELECT * FROM allegro_konkurencja WHERE ean LIKE ?').all(`${suf}:%`).map((r) => [r.ean.slice(suf.length + 1), { ...r, ean: r.ean.slice(suf.length + 1) }]));
}
// Klasy towarów na rynku (zob. RYTMY): walka — z decyzji repricera w pricing.db, sprzedaż — z db/sprzedaz.db (moduł
// analiz, tylko odczyt). Baza sprzedaży nieczytelna = null = wszystko „sprzedaz” (częściej, nie rzadziej).
function klasyTowarow(rynek = 'allegro-pl', teraz = Date.now()) {
  const { db } = require('./db');
  const suf = sufiksRynku(rynek);
  const war = suf ? "o.platforma = 'allegro_zagr' AND substr(o.rynek, -3) = ?" : "o.platforma = 'allegro'";
  const walka = new Set(db.prepare(`SELECT DISTINCT o.tw_id FROM decyzje d JOIN oferty o ON o.id = d.oferta_id
      WHERE ${war} AND d.wyslano = 1 AND d.kod IN (${WALKA_KODY.map(() => '?').join(',')}) AND d.czas >= ? AND o.tw_id IS NOT NULL`)
    .all(...(suf ? [`_${suf.toUpperCase()}`] : []), ...WALKA_KODY, doBazy(teraz - DNI_WALKI * 86_400_000)).map((r) => r.tw_id));
  let sprzedaz = null;
  try {
    const plik = process.env.SPRZEDAZ_DB || require('path').join(__dirname, '..', 'db', 'sprzedaz.db');
    if (require('fs').existsSync(plik)) {
      const { DatabaseSync } = require('node:sqlite');
      const s = new DatabaseSync(plik, { readOnly: true });
      try {
        s.exec('PRAGMA busy_timeout = 5000');
        sprzedaz = new Set(s.prepare(`SELECT DISTINCT p.tw_id FROM pozycje p JOIN zamowienia z ON z.id = p.zam_id
            WHERE z.kanal LIKE 'ALLEGRO%' AND z.rynek = ? AND z.data_zam >= ?`)
          .all((suf || 'pl').toUpperCase(), dzienPL(teraz - DNI_SPRZEDAZY * 86_400_000)).map((r) => r.tw_id));
      } finally { s.close(); }
    }
  } catch (e) { console.error(new Date().toISOString(), `[pricing] klasy Niezbędnika (${rynek}): sprzedaż nieczytelna —`, e.message); }
  return { walka, sprzedaz };
}

// Wyniki dla wszystkich zapisów EAN-u oferty (ekran Ceny — bez wczytywania całej tabeli).
function wpisyOferty(o, rynek = 'allegro-pl') {
  const eany = eanyOferty(o);
  if (!eany.length) return [];
  const { db } = require('./db');
  return db.prepare(`SELECT * FROM allegro_konkurencja WHERE ean IN (${eany.map(() => '?').join(',')})`).all(...eany.map((e) => kluczBazy(rynek, e)));
}

// EAN-y oferty z katalogu Allegro: oferta → productSet → produkt → jego EAN-y, z wariantami 12/13 cyfr, jako
// „a,b,c”. null = oferta bez produktu albo bez EAN.
async function eanZAllegro(konto, ofertaId) {
  const allegro = require('./allegro');
  const s = await allegro.api(konto, `/sale/product-offers/${encodeURIComponent(ofertaId)}`);
  const eany = [];
  for (const p of s?.productSet || []) {
    const id = p.product?.id;
    if (id) eany.push(...eanyZProduktu(await allegro.api(konto, `/sale/products/${encodeURIComponent(id)}`)));
  }
  const lista = zWariantami(eany);
  return lista.length ? lista.join(',') : null;
}

// EAN-y ofert z automatem (kolumny oferty.ean / ean_zrodlo / ean_czas): z katalogu Allegro raz na dobę, z GT
// (tw_PodstKodKresk), gdy Allegro produktu nie zna. oferty: [{ id, rynek, asin, tw_id, ean, ean_czas }].
// Błąd Allegro przy ofercie, która ma już EAN — zostaje stary, spróbujemy w następnym przebiegu.
async function odswiezEan(oferty, teraz = Date.now()) {
  const { db } = require('./db');
  const zapisz = db.prepare('UPDATE oferty SET ean = ?, ean_zrodlo = ?, ean_czas = ? WHERE id = ?');
  const zGt = [];
  for (const o of oferty) {
    // Świeży i już z wariantami (zapis sprzed 20.10 miał jeden zapis bez wariantów — odświeżamy od razu).
    if (o.ean && teraz - zBazy(o.ean_czas) < EAN_WAZNOSC_MS && eanyOferty(o).join(',') === o.ean) continue;
    let ean;
    try { ean = await eanZAllegro(o.rynek, o.asin); } catch { if (o.ean) continue; ean = null; }
    if (ean) { zapisz.run(ean, 'allegro', doBazy(teraz), o.id); o.ean = ean; continue; }
    zGt.push(o);
  }
  if (zGt.length) {
    const { query } = require('../services/gt-sql');
    const tw = [...new Set(zGt.map((o) => o.tw_id).filter(Boolean))];
    const ean = new Map();
    for (let i = 0; i < tw.length; i += 500) {
      const r = await query(`SELECT tw_Id, tw_PodstKodKresk FROM tw__Towar WHERE tw_Id IN (${tw.slice(i, i + 500).map(Number).join(',')})`);
      for (const x of r.recordset) ean.set(x.tw_Id, String(x.tw_PodstKodKresk || '').trim() || null);
    }
    for (const o of zGt) {
      if (!ean.has(o.tw_id)) continue;
      const lista = zWariantami([ean.get(o.tw_id)]).join(',') || null;
      zapisz.run(lista, 'gt', doBazy(teraz), o.id);
      o.ean = lista;
    }
  }
  return oferty;
}

// Odbiór zleconego raportu (stan `nsp_raport`). czekajMs > 0 — czekamy na koniec, ile się da.
async function odbierz({ czekajMs = 0, rynek = 'allegro-pl' } = {}) {
  const { db, stan } = require('./db');
  const nsp = require('./niezbednik');
  const SLOT = kluczStanu('nsp_raport', rynek);
  const s = stan.get(SLOT);
  if (!s?.wartosc) return null;
  const zlec = JSON.parse(s.wartosc);
  const koniec = Date.now() + czekajMs;
  let r = await nsp.raport(zlec.id);
  while (!r.gotowy && Date.now() < koniec) {
    await new Promise((ok) => setTimeout(ok, 10_000));
    r = await nsp.raport(zlec.id);
  }
  if (!r.gotowy) {
    // Raport, który nie skończył się w 2 h, porzucamy — EAN-y wrócą do kolejki przy następnym przebiegu.
    if (Date.now() - zBazy(s.czas) > 2 * 3_600_000) { stan.set(SLOT, ''); stan.set('blad_niezbednik', `raport ${zlec.id} (${rynek}) nie skończył się w 2 h — porzucony`); }
    return { id: zlec.id, status: r.status, gotowy: false };
  }
  const zapisz = db.prepare(`INSERT INTO allegro_konkurencja (ean, czas, oferty, wszystkich, blad, raport, zlecono, odcisk, stabilne_od)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (ean) DO UPDATE SET czas = excluded.czas, oferty = excluded.oferty, wszystkich = excluded.wszystkich,
      blad = excluded.blad, raport = excluded.raport, odcisk = excluded.odcisk, stabilne_od = excluded.stabilne_od`);
  // Odcisk poprzedniego wyniku — ten sam = stabilne_od zostaje, inny = liczymy od teraz (zob. rytm).
  const poprzedni = db.prepare('SELECT odcisk, stabilne_od, oferty FROM allegro_konkurencja WHERE ean = ?');
  const nasze = naszeKonta();
  const historia = require('./konkurencja-historia').przygotuj(db);
  let zmian = 0;
  const bladTylko = db.prepare('UPDATE allegro_konkurencja SET blad = ?, raport = ? WHERE ean = ?');
  let ok = 0, bledy = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const it of r.items) {
      if (it.status === 'completed' && it.result) {
        const czas = it.result.checked_at || it.checked_at;
        const kl = kluczBazy(rynek, it.ean), oferty = (it.result.offers || []).map(zWyniku), czasB = czas ? doBazy(Date.parse(czas)) : doBazy(Date.now());
        const odc = odcisk(oferty, nasze), stary = poprzedni.get(kl);
        // Historia (zmiany u konkurentów + przegląd) — przed nadpisaniem, bo porównuje z poprzednim wynikiem.
        zmian += historia.zapisz(kl, czasB, stary?.oferty ?? null, oferty, nasze, konkurenci(oferty, nasze), it.result.total ?? null);
        zapisz.run(kl, czasB, JSON.stringify(oferty), it.result.total ?? null, null, zlec.id, doBazy(zBazy(s.czas) || Date.now()),
          odc, stary?.odcisk === odc && stary.stabilne_od ? stary.stabilne_od : czasB);
        ok++;
      } else {
        // Nieudana pozycja: poprzedni wynik zostaje (stary, ale prawdziwy), dopisujemy tylko błąd.
        bladTylko.run(it.error?.message || it.status, zlec.id, kluczBazy(rynek, it.ean));
        bledy++;
      }
    }
    historia.sprzataj();
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  stan.set(SLOT, '');
  stan.set(kluczStanu('nsp_ostatni', rynek), JSON.stringify({ id: zlec.id, eanow: zlec.eans.length, ok, bledy, zmian, koszt: r.cost?.charged ?? null }));
  return { id: zlec.id, status: r.status, gotowy: true, ok, bledy, koszt: r.cost?.charged ?? null };
}

// Zlecenie raportu dla EAN-ów, którym minął czas (oferty z automatem, okno dnia, rytm klasy, bezpiecznik dzienny).
// klasy — z klasyTowarow(rynek); bez nich wszystko „sprzedaz”.
async function zlec(oferty, teraz = Date.now(), { rynek = 'allegro-pl', klasy = {} } = {}) {
  const { db, stan } = require('./db');
  const nsp = require('./niezbednik');
  const SLOT = kluczStanu('nsp_raport', rynek), DZIS = kluczStanu('nsp_dzis', rynek);
  if (stan.get(SLOT)?.wartosc) return { pominiete: 'poprzedni raport jeszcze trwa' };
  const dzien = dzienPL(teraz);
  const zuzycie = JSON.parse(stan.get(DZIS)?.wartosc || '{}');
  const dzis = zuzycie.dzien === dzien ? zuzycie.n : 0;
  const ostatnie = wyniki(rynek);
  const pozycje = pozycjeHarmonogramu(oferty, ostatnie, klasy, { zagr: !!sufiksRynku(rynek), teraz });
  const eans = doSprawdzenia(pozycje, ostatnie, teraz, { limit: limitDzienny() - dzis });
  if (!eans.length) return { eanow: 0, dzis };
  const z = await nsp.zlecRaport(eans, FILTRY, rynek);
  stan.set(SLOT, JSON.stringify({ id: z.id, eans }));
  stan.set(DZIS, JSON.stringify({ dzien, n: dzis + eans.length }));
  // `zlecono` od razu — także dla EAN-ów bez wcześniejszego wyniku; raport, który padnie, nie zleci się w kółko.
  // co_h i klasa — rytm, z jakim zlecamy: od niego zależy, jak długo wynik jest ważny (waznoscWpisuH).
  const ozn = db.prepare(`INSERT INTO allegro_konkurencja (ean, zlecono, co_h, klasa) VALUES (?, ?, ?, ?)
    ON CONFLICT (ean) DO UPDATE SET zlecono = excluded.zlecono, co_h = excluded.co_h, klasa = excluded.klasa`);
  const poEan = new Map(pozycje.map((p) => [p.ean, p]));
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const e of eans) {
      const p = poEan.get(e);
      ozn.run(kluczBazy(rynek, e), doBazy(teraz), rytm(p.co_h, ostatnie.get(e), teraz).h, p.klasa);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  try { stan.set('nsp_pakiet', JSON.stringify(await nsp.pakiet())); } catch { /* stan pakietu to tylko informacja na ekran */ }
  return { id: z.id, eanow: eans.length, dzis: dzis + eans.length };
}

module.exports = { FILTRY, CO_H, DOMYSLNE, PRZEBICIE_MAX, okno, waznoscH, dobryEan, wariantyEan, eanyOferty, wpisyOferty, coH, przebicie, godzinaPL, wOknie, zWyniku, eanZProduktu, eanyZProduktu, eanZAllegro,
  konkurenci, zNiezbednika, doModelu, sledzonyZOfert, sciskOferty, SCISK_PODLOGA, doSprawdzenia, podsumowanie, naszeKonta, wyniki, odswiezEan, odbierz, zlec, sufiksRynku, kluczBazy, kluczStanu,
  odcisk, rytm, waznoscWpisuH, STABILNOSC, BEZ_KONKURENCJI,
  RYTMY, SZCZYT, szczyty, wSzczycie, KONIEC_WALKI, OPIS_KLASY, WALKA_KODY, tryb, pustyZapis, klasaOferty, pozycjeHarmonogramu, rytmWpisu, klasyTowarow };
