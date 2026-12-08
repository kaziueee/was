'use strict';

// Ile zestawów (komplet, tw_Rodzaj = 8) da się złożyć ze składników — czysta funkcja, testy w
// test/zestawy-model.test.js (bez GT). Zapytania do GT: services/gt-zestawy.js (doZlozeniaMapa).
//
// Zestaw ma w GT stan tylko po zmontowaniu (zwykle 0), a sprzedaje się go ze składników: Sellasist
// wystawia na platformy liczbę kompletów możliwych do złożenia. Stan „Razem” samego zestawu pokazywał
// więc 0 przy ofercie z tysiącami sztuk (SPIN20148990Z1: GT 0, eMAG 2187).
//
// Wzór sprawdzony na produkcji 2026-10-15 na 141 ofertach eMAG zestawów — zgodny co do sztuki
// w 117 (reszta to różnica czasu synchronizacji stanów): dla każdego składnika suma (stan − rezerwacja)
// na magazynach „Razem” (MAGAZYNY_RAZEM: K4+K4G+MAG+LS, bez BRK), podzielona przez ilość na zestaw,
// w dół; wynik = minimum po składnikach. Stanu zmontowanych zestawów Sellasist NIE dolicza
// (z doliczeniem zgodnych było mniej: 113).

// sklad: [{ skladnik: tw_Id, liczba }] — wiersze tw_Komplet jednego zestawu
// dostepne: Map(tw_Id składnika → stan − rezerwacja na magazynach Razem)
// → liczba kompletów, albo null gdy składu nie da się policzyć (brak wierszy w tw_Komplet, liczba ≤ 0)
function ileDoZlozenia(sklad, dostepne) {
  if (!sklad || !sklad.length) return null;   // skład nieokreślony w GT — nie zgadujemy
  // Ten sam składnik w dwóch wierszach (ręczny dubel) = jedna pula sztuk, liczby się sumują.
  const naZestaw = new Map();
  for (const { skladnik, liczba } of sklad) naZestaw.set(skladnik, (naZestaw.get(skladnik) || 0) + (Number(liczba) || 0));
  let wynik = Infinity;
  for (const [skladnik, liczba] of naZestaw) {
    if (!(liczba > 0)) return null;
    const d = Math.max(0, Number(dostepne.get(skladnik)) || 0);
    wynik = Math.min(wynik, Math.floor(d / liczba + 1e-9));   // kpl_Liczba to money (2.0000)
  }
  return wynik;
}

// Koszt zakupu do kalkulatora (Cennik + minimum repricera + moduł analiz).
// Zwykły towar: średnia ważona dostaw na stanie (services/cennik.js, decyzja usera 2026-10-21), bez stanu — kartoteka.
// Zestaw — decyzja usera 2026-10-15: suma kosztów składników × ilość na zestaw, a nie cena z kartoteki zestawu.
// Kartoteka zestawu bywa nieaktualna w obie strony (106 ze 143 zestawów w repricerze różniło się o >5%:
// NERCHI10 8,41 zł vs składniki 2,32; NERCHIHOL50 2,70 vs 4,50 — tam automat mógłby zejść pod koszt).
// Każdy składnik wchodzi swoją średnią dostaw (bez stanu — kartoteką składnika). Z kartoteki zestawu bierzemy tylko
// wtedy, gdy składników nie da się wycenić w całości (brak składu albo składnik bez żadnej ceny) — połowiczna suma
// byłaby gorsza niż stara cena. Zestaw w zestawie: składnik-zestaw wchodzi własną ceną (jeden poziom, jak w gt-zestawy).
// w: { rodzaj, koszt (kartoteka), kosztDostaw, kosztSkladnikow, skladnikow, skladnikowBezCeny }
function kosztZakupu(w) {
  const kartoteka = Number(w.koszt) || 0;
  if (Number(w.rodzaj) !== 8) {
    const dostawy = Number(w.kosztDostaw) || 0;
    return dostawy > 0 ? { koszt: +dostawy.toFixed(4), zrodlo: 'dostawy', kartoteka } : { koszt: kartoteka, zrodlo: 'kartoteka', kartoteka };
  }
  const n = Number(w.skladnikow) || 0, suma = Number(w.kosztSkladnikow) || 0;
  if (n > 0 && !(Number(w.skladnikowBezCeny) > 0) && suma > 0) return { koszt: +suma.toFixed(4), zrodlo: 'skladniki', kartoteka };
  return { koszt: kartoteka, zrodlo: 'kartoteka', kartoteka, uwaga: n ? 'składnik bez ceny zakupu' : 'zestaw bez składu w GT' };
}

// === Zestawy do zmontowania (Zestawienia, 2026-12-01) ===
//
// „Automatyczna Kompletacja” (konto GT) montuje zestaw dla nowego ZK dokumentami RW (składniki)
// + PW (zestaw) na K4. Gdy w chwili przebiegu składników brakuje, ZK pomija i DO NIEGO NIE WRACA —
// zestaw zostaje zarezerwowany, a niezmontowany. Ślad w GT: na K4 rezerwacja zestawu z otwartych ZK
// większa niż jego stan (zmontowane sztuki). Pomiar 2026-12-01 na OKITRADE: 4 zestawy, 3 z nich
// miały już składniki na K4 — czyli brak z chwili przebiegu dawno minął, a nikt o tym nie wiedział.
//
// Zestaw w zestawie (składnik rodzaj 8, 14 wierszy tw_Komplet na produkcji, nigdzie głębiej niż
// 2 poziomy): najpierw bierzemy zmontowane sztuki podzestawu z K4, brakujące montujemy z JEGO
// składników. MAX_POZIOM_MONTAZU = 2 (zestaw → podzestaw → towar); głębiej podzestaw liczymy jak
// zwykły towar (tylko jego stan) i flagujemy, zamiast rozwijać w nieskończoność przy pętli w składzie.
const MAX_POZIOM_MONTAZU = 2;
const RODZAJ_ZESTAWU = 8;

// Skład zestawu bez dubli (ręczny dubel wiersza = suma, jak w ileDoZlozenia). null = brak / zła liczba.
function skladZsumowany(sklad) {
  if (!sklad || !sklad.length) return null;
  const m = new Map();
  for (const { skladnik, liczba } of sklad) m.set(skladnik, (m.get(skladnik) || 0) + (Number(liczba) || 0));
  for (const l of m.values()) if (!(l > 0)) return null;
  return m;
}

// Zdejmuje `ile` sztuk towaru z pul (kolejno: K4, potem reszta). Podzestaw (rodzaj 8, poziom ≤ MAX):
// najpierw jego zmontowane sztuki, brak montujemy rekurencyjnie z jego składników.
// pule: [Map(id → sztuki)] — MUTOWANE; wywołujący pracuje na kopii (transakcja na jedną sztukę).
function zdejmij(id, ile, pule, kontekst, poziom) {
  let reszta = ile;
  for (const pula of pule) {
    if (reszta <= 0) break;
    const jest = pula.get(id) || 0;
    const bierz = Math.min(jest, reszta);
    if (bierz > 0) { pula.set(id, jest - bierz); reszta -= bierz; }
  }
  if (reszta <= 1e-9) return true;
  const t = kontekst.towary.get(id);
  if (!t || Number(t.rodzaj) !== RODZAJ_ZESTAWU || poziom > MAX_POZIOM_MONTAZU) return false;
  return zmontuj(id, reszta, pule, kontekst, poziom);
}

// Montuje `ile` sztuk zestawu `id` ze składników (bez sięgania po jego własny stan).
function zmontuj(id, ile, pule, kontekst, poziom) {
  const sklad = skladZsumowany(kontekst.sklady.get(id));
  if (!sklad) return false;
  for (const [skladnik, liczba] of sklad) {
    if (!zdejmij(skladnik, ile * liczba, pule, kontekst, poziom + 1)) return false;
  }
  return true;
}

// Ile sztuk z `doZrobienia` da się zmontować z pul. Sztuka po sztuce, każda na kopii pul — udana
// zatwierdza zdjęcie, nieudana nie rusza nic (inaczej połowa sztuki „zjadłaby” składniki następnej).
function ileZmontujeSie(id, doZrobienia, pule, kontekst) {
  let ile = 0;
  for (let i = 0; i < doZrobienia; i++) {
    const kopia = pule.map((p) => new Map(p));
    if (!zmontuj(id, 1, kopia, kontekst, 1)) break;
    kopia.forEach((p, n) => { pule[n].clear(); for (const [k, v] of p) pule[n].set(k, v); });
    ile++;
  }
  return ile;
}

// Skąd dowozić, w tej kolejności (decyzja usera 2026-12-01): montuje się na K4, pierwszy wybór K4G,
// MAG dopiero gdy K4G nie starcza, Leszno na końcu.
const ZRODLA_MONTAZU = ['K4', 'K4G', 'MAG', 'LS'];

// Tylko BRAKUJĄCE składniki (decyzja usera: lista „co dowieźć”, nie pełny skład). Liczone wobec pul
// z chwili, gdy ten zestaw dochodzi do głosu — starsze ZK już zabrały swoje, więc lista zgadza się
// ze statusem. Podzestaw pokazujemy zawsze, gdy trzeba go zmontować (to ręczna robota 2. poziomu),
// a pod nim jego brakujące składniki.
function brakujaceSkladniki(id, sztuk, pule, kontekst, poziom) {
  const sklad = skladZsumowany(kontekst.sklady.get(id));
  if (!sklad) return [];
  const wiersze = [];
  for (const [skladnik, liczba] of sklad) {
    const t = kontekst.towary.get(skladnik) || {};
    const potrzeba = sztuk * liczba;
    const k4 = pule[0].get(skladnik) || 0;
    const w = { id: skladnik, symbol: t.symbol || String(skladnik), nazwa: t.nazwa || '', liczba, potrzeba, k4, poziom };
    if (Number(t.rodzaj) === RODZAJ_ZESTAWU && poziom < MAX_POZIOM_MONTAZU) {
      w.zestaw = true;
      w.do_zmontowania = Math.max(0, potrzeba - k4);   // zmontowane sztuki podzestawu idą pierwsze
      if (!w.do_zmontowania) continue;
      w.sklad_nieokreslony = !skladZsumowany(kontekst.sklady.get(skladnik));
      w.skladniki = brakujaceSkladniki(skladnik, w.do_zmontowania, pule, kontekst, poziom + 1);
      wiersze.push(w);
      continue;
    }
    if (k4 >= potrzeba) continue;
    w.brakuje = potrzeba - k4;
    let reszta = w.brakuje;
    w.skad = [];
    for (let i = 1; i < ZRODLA_MONTAZU.length && reszta > 0; i++) {
      const bierz = Math.min(pule[i].get(skladnik) || 0, reszta);
      if (bierz > 0) { w.skad.push({ mag: ZRODLA_MONTAZU[i], szt: bierz }); reszta -= bierz; }
    }
    w.nigdzie = reszta;
    if (Number(t.rodzaj) === RODZAJ_ZESTAWU) w.za_gleboko = true;
    wiersze.push(w);
  }
  return wiersze;
}

// zestawy: [{ id, zamowione (szt. w otwartych ZK na K4), zk: [{ nr, data, ilosc, po_automacie }] }]
// towary:  Map(id → { symbol, nazwa, rodzaj, stan_k4, K4, K4G, MAG, LS (stan − rezerwacja na magazynie) })
//          K4 zestawu u góry NIE jest używane: jego stan K4 to zmontowane sztuki (stan_k4).
// sklady:  Map(id zestawu → [{ skladnik, liczba }]) — także podzestawów
// → pozycje z do_zmontowania > 0, kolejność: najstarsze ZK najpierw (one pierwsze biorą składniki).
//   z: { K4, K4G, MAG, LS } = ile sztuk da się zmontować dopiero po dowiezieniu z danego magazynu
//   (K4 = od razu), brak = nie ma składników nigdzie. status = najdalsze potrzebne źródło albo brak.
function planMontazu({ zestawy, towary, sklady }) {
  const kontekst = { towary, sklady };
  const pule = ZRODLA_MONTAZU.map((mag) => {
    const m = new Map();
    for (const [id, t] of towary) m.set(id, Math.max(0, Number(t[mag]) || 0));
    return m;
  });
  const najstarszy = (z) => (z.zk || []).map((k) => String(k.data || '')).sort()[0] || '';
  const kolejka = [...zestawy].sort((a, b) => najstarszy(a).localeCompare(najstarszy(b)) || String(a.id).localeCompare(String(b.id)));

  const wynik = [];
  for (const z of kolejka) {
    const t = towary.get(z.id) || {};
    const zmontowane = Math.max(0, Number(t.stan_k4) || 0);
    const doZmontowania = Math.max(0, Math.round((Number(z.zamowione) || 0) - zmontowane));
    if (doZmontowania <= 0) continue;

    const bezSkladu = !skladZsumowany(sklady.get(z.id));
    const brakujace = bezSkladu ? [] : brakujaceSkladniki(z.id, doZmontowania, pule.map((p) => new Map(p)), kontekst, 1);
    const ile = {};
    let zostalo = doZmontowania;
    ZRODLA_MONTAZU.forEach((mag, i) => {
      // K4 zawsze pierwsze; każde kolejne źródło dokłada się do poprzednich.
      ile[mag] = bezSkladu ? 0 : ileZmontujeSie(z.id, zostalo, pule.slice(0, i + 1), kontekst);
      zostalo -= ile[mag];
    });
    const brak = zostalo;
    const najdalej = [...ZRODLA_MONTAZU].reverse().find((mag) => ile[mag] > 0);
    const status = bezSkladu ? 'bez_skladu' : brak > 0 ? 'brak' : najdalej;
    // ZK młodsze niż ostatni dokument automatu — mógł ich jeszcze nie widzieć (nie „pominął”).
    const czeka = Math.min(doZmontowania, (z.zk || []).filter((k) => k.po_automacie).reduce((s, k) => s + (Number(k.ilosc) || 0), 0));

    wynik.push({
      id: z.id, symbol: t.symbol || String(z.id), nazwa: t.nazwa || '',
      zamowione: Number(z.zamowione) || 0, zmontowane, do_zmontowania: doZmontowania,
      z: ile, brak, status, czeka_na_automat: czeka,
      zk: [...(z.zk || [])].sort((a, b) => String(a.data || '').localeCompare(String(b.data || ''))),
      brakujace,
    });
  }
  return wynik;
}

// Rozpisanie montażu `ilosc` kompletów zestawu `id` na pary dokumentów RW (składniki) + PW (zestaw), w kolejności
// wystawiania: podzestawy najpierw — PW podzestawu musi wejść na K4, zanim RW zestawu głównego go zdejmie.
// Podzestaw bierze najpierw zmontowane sztuki z K4 (stan − rezerwacja), brakujące dostaje własną parą.
// Wystarczalność składników sprawdza planMontazu (ile da się teraz z K4) — tu tylko rozpisujemy.
// → [{ zestaw, ilosc, skladniki: [{ tw_id, ilosc }] }] albo null, gdy któregoś składu nie da się policzyć.
function rozpiszMontaz(id, ilosc, { towary, sklady }) {
  const pulaK4 = new Map([...towary].map(([tid, t]) => [tid, Math.max(0, Number(t.K4) || 0)]));
  const pary = [];
  function montuj(zid, n, poziom) {
    const sklad = skladZsumowany(sklady.get(zid));
    if (!sklad) return false;
    const skladniki = [];
    for (const [s, liczba] of sklad) {
      const potrzeba = n * liczba;
      const t = towary.get(s) || {};
      if (Number(t.rodzaj) === RODZAJ_ZESTAWU && poziom < MAX_POZIOM_MONTAZU) {
        const bierz = Math.min(pulaK4.get(s) || 0, potrzeba);
        pulaK4.set(s, (pulaK4.get(s) || 0) - bierz);
        if (potrzeba - bierz > 0 && !montuj(s, potrzeba - bierz, poziom + 1)) return false;
      }
      skladniki.push({ tw_id: s, ilosc: potrzeba });
    }
    pary.push({ zestaw: zid, ilosc: n, skladniki });
    return true;
  }
  return montuj(id, ilosc, 1) ? pary : null;
}

// Składniki zestawów do dowiezienia z jednego magazynu (Zestawienia → „Do przywiezienia z MAG”).
// ZK rezerwuje ZESTAW, nie składniki, więc zestawienie oparte na rezerwacjach składnika nie widzi.
// Bierzemy to, co plan montażu każe dowieźć z `mag` (kolejność K4 → K4G → MAG → LS już w nim jest),
// sumujemy po zestawach (także podzestawach) — młodszy zestaw widzi pule po starszych, więc ta sama
// sztuka nie liczy się dwa razy — i dla pewności ścinamy do dostępnych sztuk na `mag`.
// → [{ id, symbol, szt, zestawy: [symbol zestawu…], wg_zestawu: [[id zestawu, szt]] }], po symbolu.
//   wg_zestawu = ile z tych sztuk idzie na który zestaw główny (po ścięciu do dostępnych — starsze
//   zestawy z planu pierwsze); Uzupełnienia K4 przypisują je kurierom ZK zestawu.
function skladnikiZMagazynu(plan, towary, mag = 'MAG') {
  const zbior = new Map();
  function przejdz(wiersze, zestaw, zestawId) {
    for (const w of wiersze || []) {
      if (w.zestaw) { przejdz(w.skladniki, zestaw, zestawId); continue; }
      const szt = (w.skad || []).filter((s) => s.mag === mag).reduce((a, s) => a + s.szt, 0);
      if (szt <= 0) continue;
      const r = zbior.get(w.id) || { id: w.id, symbol: w.symbol, szt: 0, zestawy: [], wg_zestawu: [] };
      r.szt += szt;
      if (!r.zestawy.includes(zestaw)) r.zestawy.push(zestaw);
      const wz = r.wg_zestawu.find((x) => x[0] === zestawId);
      if (wz) wz[1] += szt; else r.wg_zestawu.push([zestawId, szt]);
      zbior.set(w.id, r);
    }
  }
  for (const p of plan) przejdz(p.brakujace, p.symbol, p.id);
  const wynik = [];
  for (const r of zbior.values()) {
    const dostepne = Math.max(0, Number((towary.get(r.id) || {})[mag]) || 0);
    r.szt = Math.min(r.szt, dostepne);
    let zostalo = r.szt;
    r.wg_zestawu = r.wg_zestawu.map(([id, s]) => { const b = Math.min(s, zostalo); zostalo -= b; return [id, b]; }).filter(([, s]) => s > 0);
    if (r.szt > 0) wynik.push(r);
  }
  return wynik.sort((a, b) => String(a.symbol).localeCompare(String(b.symbol)));
}

// Rozdziela `szt` sztuk na kanały w proporcji `wagi` ({ kanal: ilosc }), metodą największych reszt —
// suma zawsze równa `szt`. Puste wagi = wszystko do `domyslny`. Uzupełnienia K4: składnik zestawu
// dostaje kurierów z ZK, które czekają na ten zestaw (magazyniera interesuje kurier, nie zestaw).
function rozdzielNaKanaly(szt, wagi, domyslny = 'nieklasyfikowane') {
  const n = Math.max(0, Math.round(Number(szt) || 0));
  const wpisy = Object.entries(wagi || {}).filter(([, v]) => Number(v) > 0);
  const suma = wpisy.reduce((a, [, v]) => a + Number(v), 0);
  if (!n) return {};
  if (!suma) return { [domyslny]: n };
  const czesci = wpisy.map(([k, v]) => { const d = (n * Number(v)) / suma; return { k, cale: Math.floor(d), reszta: d - Math.floor(d) }; });
  let brak = n - czesci.reduce((a, c) => a + c.cale, 0);
  for (const c of [...czesci].sort((a, b) => b.reszta - a.reszta)) { if (brak <= 0) break; c.cale += 1; brak -= 1; }
  const wynik = {};
  for (const c of czesci) if (c.cale > 0) wynik[c.k] = c.cale;
  return wynik;
}

// Ile sztuk zestawu z pozycji planu wolno zmontować automatycznie (services/montaz-auto.js): tylko to, co
// automat kompletacji już POMINĄŁ — ZK, które ma za sobą (dok_Id ≤ jego kursor) — i co da się teraz z K4.
// Sztuki z ZK, których automat jeszcze nie widział (czeka_na_automat), zostają jemu: zmontowane przez nas
// dostałyby od niego drugi montaż. Zmontowane sztuki (stan K4 zestawu) obsługują najpierw najstarsze ZK,
// więc „pominięte” = do zmontowania − czekające.
function pominieteDoMontazu(p) {
  if (!p || !p.z) return 0;
  const pominiete = Math.max(0, (Number(p.do_zmontowania) || 0) - (Number(p.czeka_na_automat) || 0));
  return Math.max(0, Math.min(Number(p.z.K4) || 0, pominiete));
}

// Czy zestaw `id` ma w składzie towar `skladnikId` — wprost albo w podzestawie (do MAX_POZIOM_MONTAZU,
// jak plan montażu). Do automatycznego montażu po ściągnięciu składnika z K4G (Uzupełnienia K4).
function zawieraSkladnik(id, skladnikId, sklady, poziom = 1) {
  for (const { skladnik } of sklady.get(id) || []) {
    if (Number(skladnik) === Number(skladnikId)) return true;
    if (poziom < MAX_POZIOM_MONTAZU && zawieraSkladnik(skladnik, skladnikId, sklady, poziom + 1)) return true;
  }
  return false;
}

module.exports = { ileDoZlozenia, kosztZakupu, planMontazu, pominieteDoMontazu, rozpiszMontaz, skladnikiZMagazynu, zawieraSkladnik, rozdzielNaKanaly, MAX_POZIOM_MONTAZU, ZRODLA_MONTAZU };
