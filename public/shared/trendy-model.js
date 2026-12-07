'use strict';

// Wspólna logika list produktów z Trendów — desktop (public/desktop/sprzedaz-trendy.js) i telefon (/sprzedaz/).
// Jedna definicja filtrów na oba ekrany, żeby „Trendujące” na telefonie znaczyło to samo co na desktopie.
// Dane: GET /api/analiza/trendy (services/analiza-trendy.js) — okna 7 i 30 dni, każdy wiersz
// [tw_id, szt, netto, zysk (teraz), szt, netto, zysk (poprzednie okno), szt, netto, zysk (rok temu)].
(function () {
  const BRAK_INFO = (id) => [String(id), '', '(bez grupy)', 0, null, null, 0];

  // por: 'prev' (poprzednie okno tej samej długości) | 'rok' (te same dni rok temu)
  // bz — dni bez stanu w oknie (`a`) i w oknie porównania (`b`), odtworzone wstecz z dokumentów GT
  // (services/analiza-trendy.js `P.bz`); null = nie wiemy (brak rekonstrukcji, zestaw — leżą składniki, nie on).
  // kanal — porównanie po kanałach (decyzja usera 2026-10-30: „wybieram Amazon DE i widzę spadki na kategoriach”):
  // '' = wszystkie, 'k:<nazwa kanału>' (jak w X.kanaly, np. „Amazon DE”), 'p:<platforma>' (X.platformy, np. „Amazon”).
  // Liczby wiersza są wtedy wyłącznie z tego kanału; stan, zapas i dni bez stanu zostają towaru (są wspólne dla kanałów).
  function wiersze(X, okno, por, kanal = '') {
    const P = X.produkty[okno];
    return (kanal ? wierszeKanalu(X, okno, kanal) : P.w).map((r) => {
      const [id, cs, cn, cz, ps, pn, pz, rs, rn, rz] = r, inf = X.info[id] || BRAK_INFO(id);
      const b = por === 'prev' ? { s: ps, n: pn, z: pz } : { s: rs, n: rn, z: rz };
      const t = P.bz ? P.bz[id] || [0, 0, 0] : null;
      const bz = t && !inf[6] ? { a: t[0], b: por === 'prev' ? t[1] : t[2] } : null;
      return { id, sym: inf[0], nazwa: inf[1], grupa: inf[2], nowosc: !!inf[3], dost: inf[4], dni: inf[5], zestaw: !!inf[6], bz, okno,
        kan: (X.kanaly && X.kanaly[okno] && X.kanaly[okno][id]) || [], wybor: kanal ? pasujeKanal(X, kanal) : null,
        a: { s: cs, n: cn, z: cz }, b, prev: { s: ps, n: pn }, dn: cn - b.n, dz: cz - b.z, dp: b.n > 0 ? (cn / b.n - 1) * 100 : null };
    });
  }

  // Wiersze produktów (format P.w) policzone z samego kanału: X.kanaly[okno][tw_id] = [[nazwa, 9 liczb jak P.w, klucz, dopłata?]].
  function pasujeKanal(X, kanal) {
    const typ = kanal.slice(0, 2), v = kanal.slice(2);
    return typ === 'p:' ? (n) => (X.platformy || {})[n] === v : (n) => n === v;
  }
  function wierszeKanalu(X, okno, kanal) {
    const pasuje = pasujeKanal(X, kanal), out = [];
    for (const [id, lista] of Object.entries(X.kanaly[okno] || {})) {
      let w = null;
      for (const k of lista) {
        if (!pasuje(k[0])) continue;
        w ||= [Number(id), 0, 0, 0, 0, 0, 0, 0, 0, 0];
        for (let i = 1; i <= 9; i++) w[i] += k[i] || 0;
      }
      if (w) out.push(w);
    }
    return out;
  }
  // Lista do wyboru: kanały okna 30 dni (albo podanego) wg przychodu teraz, z platformą; platformy z > 1 kanałem
  // dostają też pozycję „cała platforma”.
  function kanalyDoWyboru(X, okno = 30) {
    const suma = new Map();
    for (const lista of Object.values(X.kanaly[okno] || {})) for (const k of lista) {
      const x = suma.get(k[0]) || suma.set(k[0], { nazwa: k[0], platforma: (X.platformy || {})[k[0]] || 'Inne', n: 0, bn: 0 }).get(k[0]);
      x.n += k[2] || 0; x.bn += Math.max(k[5] || 0, k[8] || 0);
    }
    const kanaly = [...suma.values()].filter((x) => x.n > 0 || x.bn > 0).sort((a, b) => b.n - a.n);
    const platformy = new Map();
    for (const x of kanaly) { const p = platformy.get(x.platforma) || platformy.set(x.platforma, { platforma: x.platforma, n: 0, kanaly: [] }).get(x.platforma); p.n += x.n; p.kanaly.push(x); }
    return [...platformy.values()].sort((a, b) => b.n - a.n);
  }
  const nazwaWyboru = (kanal) => (!kanal ? 'wszystkie kanały' : kanal.startsWith('p:') ? `${kanal.slice(2)} — wszystkie rynki` : kanal.slice(2));

  // „Zakończone w okresie” (decyzja usera 2026-10-23): w oknie choć jeden dzień bez stanu — towaru nie było, więc
  // gorzej się sprzedawał i nie należy do „Spadku trendu” ani „Zgasłych”. Produkcja 2026-10-23 (30 dni): spadek
  // 271 → 234, zgasły 45 → 26; przestoje zwykle długie (15–30 dni), krótkie 1–2 dni prawie się nie zdarzają.
  const zakonczony = (w) => w.bz != null && w.bz.a > 0;

  // „Podnieś na tańszych” (prośba usera 2026-11-09: „czy któryś produkt sprzedaje się na jednym z rynków wystarczająco
  // drogo i szybko, a stan ma na tyle mały, że warto podnieść ceny na tańszych rynkach”). Towar z zapasem ≤ 45 dni,
  // który na jednym kanale zarabia na sztuce wyraźnie więcej (≥ 8 zł, po kosztach kanału — zysk z analizy) niż na innych.
  // Drogi kanał musi mieć ≥ 2 szt. (jedno zamówienie to przypadek). `luka` = ile zysku dałyby sztuki z tańszych
  // kanałów sprzedane z zyskiem drogiego — sortowanie. Liczy zawsze ze WSZYSTKICH kanałów towaru (zapas jest wspólny);
  // przy wybranym kanale zostają towary, na których to WŁAŚNIE ten kanał jest tańszy. Bez kanałów nie-rynkowych:
  // hurt/ręczne FS, Sklep, Amazon i Allegro bez rozpoznanego rynku. Pomiar na produkcji 2026-11-09 (30 dni): 28 towarów.
  const ZAPAS_MAX_DNI = 45, ROZNICA_MIN_ZL = 8, DROGI_MIN_SZT = 2;
  const POZA_POROWNANIEM = new Set(['INNE', 'SKLEP', 'AMAZON_EU', 'ALLEGRO']);
  function rozpietosc(w, o = {}) {
    if (!(w.dost > 0) || w.dni == null || w.dni > ZAPAS_MAX_DNI || !w.kan) return null;
    const k = w.kan.filter((x) => x[1] > 0 && !POZA_POROWNANIEM.has(x[10])).map((x) => ({ nazwa: x[0], s: x[1], zs: x[3] / x[1] }));
    if (k.reduce((a, x) => a + x.s, 0) < (o.baza || 5)) return null;
    const drogi = k.filter((x) => x.s >= DROGI_MIN_SZT).sort((a, b) => b.zs - a.zs)[0];
    if (!drogi) return null;
    const tanie = k.filter((x) => drogi.zs - x.zs >= ROZNICA_MIN_ZL).sort((a, b) => a.zs - b.zs);
    if (!tanie.length || (w.wybor && !tanie.some((x) => w.wybor(x.nazwa)))) return null;
    return { drogi, tanie, luka: Math.round(tanie.reduce((a, x) => a + (drogi.zs - x.zs) * x.s, 0)) };
  }

  // [klucz, nazwa, warunek(w, o) — o = { prog (%), baza (szt.) }, domyślne sortowanie ('+' = rosnąco)]
  const FILTRY = [
    ['wszystkie', 'Wszystkie ze sprzedażą', (w) => w.a.s > 0, 'n'],
    ['hity', 'Hity', null, 'n'],
    ['trend', 'Trendujące', (w, o) => Math.max(w.a.s, w.b.s) >= o.baza && (w.b.n <= 0 ? w.a.s >= o.baza : w.dp >= o.prog), 'dn'],
    ['spadek', 'Spadek trendu', (w, o) => Math.max(w.a.s, w.b.s) >= o.baza && w.b.n > 0 && w.dp <= -o.prog && !zakonczony(w), 'dn+'],
    ['strata', 'Ze stratą', (w) => w.a.s > 0 && w.a.z < 0, 'z+'],
    ['zgasl', 'Zgasły', (w, o) => w.prev.s >= o.baza && w.a.s === 0 && !zakonczony(w), 'pn'],
    ['zakonczone', 'Zakończone w okresie', (w) => zakonczony(w) && (w.a.s > 0 || w.b.s > 0), 'bn'],
    ['nowe', 'Nowości', (w) => w.nowosc && w.a.s > 0, 'n'],
    ['drozej', 'Podnieś na tańszych', (w, o) => !!rozpietosc(w, o), 'luka'],
  ];

  // hity = produkty, które razem dają połowę przychodu okna
  function hity(lista) {
    const z = lista.filter((w) => w.a.s > 0).sort((p, q) => q.a.n - p.a.n), suma = z.reduce((a, w) => a + w.a.n, 0), out = new Set();
    let c = 0;
    for (const w of z) { if (c >= suma * 0.5) break; out.add(w.id); c += w.a.n; }
    return out;
  }
  function filtruj(lista, f, o) {
    if (f === 'hity') { const h = hity(lista); return lista.filter((w) => h.has(w.id)); }
    const def = FILTRY.find((x) => x[0] === f) || FILTRY[0];
    return lista.filter((w) => def[2](w, o));
  }
  const klucz = (w, k) => ({ sym: w.sym, as: w.a.s, bs: w.b.s, n: w.a.n, bn: w.b.n, dn: w.dn, dp: w.dp, z: w.a.z, dz: w.dz,
    m: w.a.n ? w.a.z / w.a.n : null, dost: w.dost, dni: w.dni, pn: w.prev.n, bz: w.bz ? w.bz.a : null,
    luka: k === 'luka' ? (rozpietosc(w) || {}).luka : undefined }[k]);
  // sortuje w miejscu; sort/kier = wybór użytkownika albo null (domyślne filtra). Zwraca [klucz, kierunek].
  function sortuj(lista, f, sort = null, kier = -1) {
    const def = FILTRY.find((x) => x[0] === f) || FILTRY[0];
    const [sk, k] = sort ? [sort, kier] : [def[3].replace('+', ''), def[3].endsWith('+') ? 1 : -1];
    lista.sort((p, q) => {
      const a = klucz(p, sk), b = klucz(q, sk);
      if (a == null) return 1;
      if (b == null) return -1;
      return (typeof a === 'string' ? a.localeCompare(b) : a - b) * k;
    });
    return [sk, k];
  }

  // Oznaczenia na karcie produktu (desktop: Trendy → produkt) — podpowiedzi, co zrobić z ceną. Na razie TYLKO
  // oznaczenia; akcje grupowe i automatyczne (np. „+5% na wszystkich kanałach”) przyjdą później (decyzja usera
  // 2026-10-22). w — wiersz z wiersze(); oferty — GET /api/ceny/towar/:tw_id `oferty` z ceną już po wysłaniu
  // (jak cenyPoWyslaniu w app.js): { id, kanal_nazwa, ilosc, auto, tylko_odczyt, bez_konkurencji, cena, zysk,
  // bb_nasz, bb_cena, bb_nasza_inna, blokada, granice: { min } }.
  // razemGt — stan Razem z GT na żywo (GET /api/ceny/towar `stan_gt.razem`; null = nie wiemy).
  // → [{ kod, waga: 'uwaga' | 'info', tekst, oferty: [id], produkt }] — `oferty` = których ofert dotyczy (podświetlenie
  // wiersza; później cel akcji grupowej). `produkt: true` = oznaczenie całego towaru (kończy się / zalega) — dotyczy
  // wszystkich ofert, więc ekran go nie podświetla w wierszach.
  const KONCZY_DNI = 14, ZALEGA_DNI = 120, ZALEGA_SPADEK = -30;
  function oznaczenia(w, oferty = [], { razemGt = null } = {}) {
    const out = [];
    const nazwy = (lista) => [...new Set(lista.map((o) => o.kanal_nazwa))].join(', ');
    const dodaj = (kod, waga, tekst, lista = [], produkt = false) => out.push({ kod, waga, tekst, oferty: lista.map((o) => o.id), produkt });
    const zeStanem = oferty.filter((o) => o.ilosc > 0);
    const zl = (x) => (Math.round(x * 100) / 100).toFixed(2).replace('.', ',');
    // „Dobrze się sprzedaje, ale się kończy” — po to ta karta powstała. Sprzedaż nie spada, a zapasu mniej niż na 2 tygodnie.
    if (w.dost > 0 && w.dni != null && w.dni < KONCZY_DNI && w.a.s > 0 && w.a.s >= w.b.s) {
      dodaj('konczy', 'uwaga', `Kończy się: dostępne ${w.dost} szt. na ~${w.dni} dni, sprzedaż ${w.b.s > 0 ? `${w.a.s} szt. vs ${w.b.s} przed` : `${w.a.s} szt., wcześniej 0`} — rozważ podniesienie cen`,
        zeStanem.filter((o) => !o.tylko_odczyt), true);
    }
    // Sprzedawał się, a towaru nie ma — oferty stoją bez stanu (eMAG, Empik, Kaufland je wyłączają, Allegro kończy).
    // Cenę i automat ustawisz już teraz; zadziałają po dostawie. Tylko pewne zero z GT, nie „nie wiemy”.
    if (razemGt === 0 && w.a.s > 0) {
      dodaj('bez_stanu', 'uwaga', `Brak towaru (Razem 0 w GT), a w oknie sprzedało się ${w.a.s} szt. — ustaw cenę albo włącz automat teraz, zadziałają po dostawie`,
        oferty.filter((o) => !o.tylko_odczyt), true);
    }
    if (zakonczony(w)) {
      dodaj('bez_stanu_okno', 'info', `W oknie ${w.bz.a} z ${w.okno} dni bez stanu — sprzedaż niższa z braku towaru, nie z ceny`, [], true);
    }
    if (w.dni != null && w.dni > ZALEGA_DNI && w.dp != null && w.dp <= ZALEGA_SPADEK) {
      dodaj('zalega', 'info', `Zalega: zapas na ~${w.dni} dni, przychód ${Math.round(w.dp)}% — rozważ obniżkę albo strategię wyprzedaży`, zeStanem, true);
    }
    const pod = zeStanem.filter((o) => o.cena != null && o.granice?.min != null && o.cena < o.granice.min - 0.005);
    if (pod.length) dodaj('pod_min', 'uwaga', `Poniżej minimum automatu: ${nazwy(pod)}`, pod);
    const strata = zeStanem.filter((o) => o.zysk != null && o.zysk < 0);
    if (strata.length) dodaj('strata', 'uwaga', `Strata na sztuce: ${strata.map((o) => `${o.kanal_nazwa} ${zl(o.zysk)} zł`).join(', ')}`, strata);
    const blok = oferty.filter((o) => o.blokada);
    if (blok.length) dodaj('blokada', 'uwaga', `Platforma wstrzymała ofertę (cena albo produkt): ${nazwy(blok)}`, blok);
    // Buy Box u obcego — nie liczymy naszej drugiej oferty ani kanałów, które nie mówią, kto ma najlepszą ofertę.
    const bb = zeStanem.filter((o) => o.cena != null && !o.bez_konkurencji && !o.bb_nasz && !o.bb_nasza_inna && o.bb_cena != null);
    if (bb.length) dodaj('bb_inny', 'info', `Buy Box ma ktoś inny: ${nazwy(bb)}`, bb);
    const reczne = zeStanem.filter((o) => !o.tylko_odczyt && !o.auto);
    if (reczne.length) dodaj('auto_wyl', 'info', `Automat wyłączony: ${nazwy(reczne)}`, reczne);
    return out;
  }

  // Filtr stanu (prośba usera 2026-12-07, Trendy → Produkty): dostępne = Razem − rezerwacje, zapas wg tempa 30 dni.
  // Kubełki rozłączne. Stan > 0 bez tempa (dni = null — nic nie schodzi) liczy się jako duży zapas; stan nieznany
  // (dost = null, towar spoza GT) pokazuje tylko „każdy stan”.
  const STANY = [['', 'każdy stan'], ['jest', 'na stanie'], ['zero', 'stan 0'], ['malo', 'zapas < 14 dni'],
    ['sredni', 'zapas 14–60 dni'], ['duzo', 'zapas > 60 dni']];
  function pasujeStan(w, k) {
    if (!k) return true;
    if (w.dost == null) return false;
    if (k === 'zero') return w.dost <= 0;
    if (!(w.dost > 0)) return false;
    if (k === 'jest') return true;
    const d = w.dni == null ? Infinity : w.dni;
    if (k === 'malo') return d < KONCZY_DNI;
    if (k === 'sredni') return d >= KONCZY_DNI && d <= 60;
    if (k === 'duzo') return d > 60;
    return true;
  }

  const api = { STANY, pasujeStan, wiersze, wierszeKanalu, kanalyDoWyboru, nazwaWyboru, FILTRY, hity, filtruj, klucz, sortuj, oznaczenia, zakonczony, rozpietosc, KONCZY_DNI };
  if (typeof module === 'object' && module.exports) module.exports = api;   // testy (node --test)
  else window.TrendyModel = api;
})();
