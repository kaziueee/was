'use strict';

// Decyzja cenowa repricera dla JEDNEJ oferty (SKU × rynek) — czysta funkcja, bez SQLite, GT i API,
// testy w `test/pricing-model.test.js`. Adapter platformy dostarcza obserwację, kalkulator WMS
// (`config/rynki.js` przez `services/cennik.js`) dostarcza pas [min, max]; tu zapada tylko decyzja.
//
// Porównujemy ceny Z WYSYŁKĄ (landed), bo tak rozstrzyga Buy Box — oferta 20,00 + 4,99 przegrywa
// z 24,50 + 0. Wynik zwracamy jako cenę TOWARU (bez wysyłki), bo tylko ją repricer ustawia.
//
// Reguły (lekcje z testu Amazon Automate Pricing, 06–12.10.2026):
//  1. Brak danych o konkurencji → nic nie zmieniamy.
//  2. Mamy Buy Box i następny konkurent jest wyraźnie wyżej → PODNOSIMY pod niego (nie wyżej niż max).
//     Tego automat Amazona nie robi wcale (103 obniżki, 2 podwyżki na 112 ofertach).
//  3. Nie mamy Buy Boxa → schodzimy na cenę zwycięzcy minus krok, ale nigdy pod min.
//  4. Remis z ofertą FBA (ta sama cena landed, a Buy Box ma FBA) → stoimy. W teście 26 z 47
//     przegranych miało cenę równą zwycięzcy — grosz w dół nie daje gwarancji Buy Boxa, za to
//     zaczyna wojnę cenową z ofertą, którą Amazon i tak faworyzuje.
//  5. Jeden przebieg nie zbija ceny o więcej niż `maxSpadekPct` ani nie podnosi o więcej niż
//     `maxWzrostPct` — duża zmiana idzie schodami
//     (i widać go w logu decyzji), zamiast jednym skokiem po chwilowej anomalii konkurenta.
//  6. Podwyżka jest czuła na utratę Buy Boxa (decyzja usera 2026-10-13): jeśli po WYSŁANEJ podwyżce
//     straciliśmy BB, a nasza cena to wciąż ta podniesiona — wracamy od razu (bez schodka) do ceny
//     sprzed podwyżki, przy której BB był nasz. Po cofnięciu podwyżki są wstrzymane na
//     `blokadaPodwyzekH` godzin; obniżki i podłoga działają normalnie.
//     NIE dotyczy obserwacji z pełną listą konkurentów (`obs.konkurenci` — Allegro z Niezbędnikiem, decyzja
//     usera 2026-10-21): tam „utrata” po podwyżce znaczy tylko, że pojawił się tańszy konkurent — reguła 3
//     schodzi pod niego, a gdy zniknie, podwyżka wraca. BARJFL66 20.10: po podwyżce do 89,90 przyszedł
//     sprzedawca za 78,99 → cofnięcie do 87,95 (nic nie dało) i blokada, przez którą cena nie wróciła na
//     89,90 po jego zniknięciu.
//  7. Cena poniżej minimum idzie od razu na minimum (bez schodka) i się nie cofa — utrata BB
//     przy cenie minimalnej nie szkodzi (decyzja usera 2026-10-14).
//  8. Wojna o grosze (decyzja usera 2026-10-15): po `wojnaObnizek` WYSŁANYCH obniżkach do ceny
//     Buy Boxa (bez schodków −5% — te jeszcze nie dogoniły konkurenta) z rzędu,
//     po których Buy Box ani razu nie był nasz, obniżki stają na `wojnaPauzaH` godzin od ostatniej.
//     Drugi repricer odpowiada wtedy na każdy nasz krok w kilka minut — HWHHGV67 DE: 12 obniżek
//     w 6 h (83,45 → 83,03 €) i ani razu BB. Kolejne kroki tylko oddają marżę. Po pauzie jedna
//     obniżka; jeśli i ona nie da BB, znowu pauza — wojna idzie krokiem na dobę, nie co 30 min.
//     Zdobyty Buy Box zeruje licznik; podwyżki, podłoga i powrót spod minimum działają normalnie.
//  9. Szukanie ceny konkurenta (decyzja usera 2026-10-15, eMAG): mamy Buy Box, na produkcie są inne
//     oferty, ale platforma nie podaje ich cen (`konkurencjaNieznana`). Podnosimy o `sondaKrokPct` na
//     przebieg (nie wyżej niż max); gdy po takiej podwyżce stracimy BB, reguła 6 wraca do ostatniej
//     ceny z BB i wstrzymuje podwyżki na `blokadaPodwyzekH` — cena staje tuż pod konkurentem.
//     Jedyna oferta na produkcie (brak sygnału stopu) — bez zmian, nie podnosimy.
// 10. Platforma w ogóle nie podaje cen konkurencji (`konkurencjaNiedostepna`, Allegro od 2026-10-16) —
//     pilnujemy tylko podłogi: cena pod minimum idzie na minimum (reguła 7), poza tym bez zmian. Gdy raport
//     „Czynniki Top oferty” ocenia cenę jako „odpowiednią”, kod `top_raport` („cena OK”) — to nie brak danych, tylko
//     brak ceny NASTĘPNEGO konkurenta do podwyżki (19.10: 823 oferty ekajtek liczyły się w „Brak danych”). „Cena OK”
//     to nie pewny Top: 21.10 na 70 produktach dwie nasze oferty miały naraz „OK”, a Top na stronie jest jeden.
// 11. Brak konkurencji przy pełnej liście ofert (Niezbędnik: nikt poza nami) — dziś stoimy (`top_bez_konkurencji`).
//     Kolumna może włączyć powolne podnoszenie (`bezKonkurencjiPct` > 0, Allegro CZ/SK/HU od 2026-11-21, decyzja
//     usera): +pct raz na `bezKonkurencjiCoH` godzin (licząc od ostatniej WYSŁANEJ podwyżki), najwyżej do max.
//     Gdy pojawi się konkurent, działa zwykła reguła 3 (schodzimy pod niego, nie pod minimum).
// 12. Ponad maksimum przy dalekim konkurencie (Amazon, 2026-12-02 — badanie repricera Amazon, luka „stoi na maksimum”):
//     mamy BB, a podwyżkę pod następnego konkurenta blokuje tylko maksimum (min × 1,5). Przy włączonym `ponadMaxPct`
//     podnosimy tym samym rytmem co reguła 11 (+`bezKonkurencjiPct` raz na `bezKonkurencjiCoH` h), zawsze pod
//     konkurentem i najwyżej `ponadMaxPct` % ponad maksimum. Ten sam sufit dostaje reguła 11 (jedyna oferta).
//     Ręcznie ustawione maksimum oferty (`pas.zrodlo_max = 'reczne'`) jest twarde — ponad nie idziemy.
//     Zabezpieczenia: cena, z której reguła 6 musiała się wycofać w ostatnich 7 dniach (`nieudanaPodwyzka`), jest
//     sufitem tych wolnych podwyżek — bez tego codziennie próbowalibyśmy tej samej przegranej ceny (luka B2);
//     `cofnijPrzyBrakuBb` każe regule 6 cofać podwyżkę także wtedy, gdy Amazon wyłączył Buy Box (BB nieznany) —
//     zbyt wysoka cena względem ceny referencyjnej Amazona kończy się właśnie tak, a nie przegraną z konkurentem.
// 13. Następna próba w połowie drogi (Amazon, 2026-12-02, luka B2 — decyzja usera): po cofnięciu (reguła 6) automat po
//     24 h próbował DOKŁADNIE tej samej podwyżki, która przed chwilą straciła BB (167 ofert w tydzień, na PL/NL ~65%
//     podwyżek wracało). Przy `polowaPoPorazce` zwykła podwyżka idzie najwyżej do połowy drogi między obecną ceną (z BB)
//     a najniższą ceną, przy której w ostatnich 7 dniach straciliśmy BB (`nieudanaPodwyzka`). Kolejna porażka obniża
//     tę cenę, więc próby się zbliżają; gdy połowa drogi to mniej niż próg podwyżki — stoimy (`top_sufit`). Po 7 dniach
//     pamięć wygasa. Gdy trzymamy BB na cenie wyższej niż tamta porażka, rynek się zmienił — pamięci nie stosujemy.
// 14. Remis z rotacją (Amazon, 2026-12-03, luka B1 — decyzja usera): ta sama cena landed co zwycięzca bez FBA, a Buy Box
//     był nasz w ostatnich `remisRotacjaH` godzinach → stoimy (`remis_rotacja`). Przy remisie Amazon daje BB na zmianę,
//     a obniżka o krok trzyma go tylko do odpowiedzi konkurenta — potem znowu remis. Reguła 8 tego nie łapała, bo każda
//     obserwacja z naszym BB (rotacja) zerowała jej licznik: w tydzień 939 obniżek z remisu na 27 ofertach, w 934 BB był
//     nasz w dobie przed obniżką (HASF3638 ES: 132 obniżki, 55,38 → 50,68 €). Gdy przez `remisRotacjaH` h BB ani razu
//     nie był nasz — schodzimy o krok jak dotąd (i dalej pilnuje reguła 8).
// 15. Szukanie Buy Boxa, którego nie ma nikt (Amazon, 2026-12-07 — decyzje usera po teście XSH36875-1 DE): na karcie są
//     inne oferty, a Amazon nie daje BB nikomu (`bbNasz` i `bbCena` puste). Zwykle wszystkie ceny stoją nad progiem, który
//     Amazon wylicza sam (cena referencyjna) — XSH36875-1: True Toys 28,99 i my 28,98 z wysyłką bez BB, po zejściu
//     −0,50 € co 30 min BB przyszedł przy 23,48 (przy 23,98 jeszcze nie); Keepa: BB 17–22 €, oferty po 25–26 € bez BB.
//     Dotąd model zwracał wtedy `brak_danych` i stał. Teraz: krok −`szukajBbPct` % (pierwszy od razu pod najtańszą inną
//     ofertę, gdy stoimy nad nią; i tak najwyżej −`maxSpadekPct` % na przebieg), kolejny dopiero, gdy Amazon pokazuje
//     wysłaną cenę od ≥ `szukajOdstepMin` min (`szukaj_czeka`); cena niewidoczna po `szukajPonowMin` min = wysyłamy ją
//     ponownie (Listings PATCH potrafi nie wejść — w teście raz po ponad godzinie). Granica = MINIMUM pasa (strategia /
//     ręczne min / kalkulator) — kto chce szukać głębiej, obniża ręczne minimum oferty. Buy Box (nasz albo czyjś) kończy
//     szukanie, dalej działają zwykłe reguły. Minimum bez BB → od razu powrót do ceny sprzed szukania (`bb_powrot`, bez
//     schodka) i `szukajPauzaH` h przerwy (`szukaj_pauza`). Po złapaniu BB cena stoi: najniższa cena kroku bez BB trafia
//     (worker) do `nieudanaPodwyzka`, więc reguła 13 próbuje w górę najwyżej w połowie drogi do niej — przy różnicy pod
//     progiem podwyżki stoimy (`top_sufit`); wolne podwyżki (11, 12) też jej nie przekroczą. Przy włączonym szukaniu
//     reguła 6 cofa podwyżkę także wtedy, gdy Amazon po niej wyłączył BB — bez tego szukanie zaczęłoby od podniesionej ceny.
//     Skok (2026-12-08, decyzja usera po FPHHN26 DE: BB przy 49,79 → podwyżki do 59,96 → BB wyłączony → cofnięcie do
//     54,77 i dopiero kroki po 2%): gdy w ostatnich 24 h Buy Box był NASZ przy cenie niższej niż obecna, krok idzie od razu
//     na najwyższą taką cenę (`szukaj_bb_skok`, bez schodka −5%) — to najmniejsza obniżka, o której wiemy, że dawała BB.
//     Jeśli i ona go nie da, dalej zwykłe kroki −2%.

const DOMYSLNE_REGULY = {
  krok: 0.01,          // o ile schodzimy pod konkurenta; 0 = remis — ta sama cena (przebicie przy ofercie, worker)
  progPodwyzki: 0.5,   // podnosimy dopiero, gdy zysk na cenie ≥ tyle (w walucie rynku) — bez drgań
  maxSpadekPct: 5,     // największa obniżka w jednym przebiegu, % obecnej ceny
  blokadaPodwyzekH: 24, // po cofnięciu podwyżki (utrata BB) tyle godzin bez kolejnych podwyżek
  maxWzrostPct: 10,    // największa podwyżka w jednym przebiegu — skok o 30–45% naraz (realne przypadki
                       // przy dalekim konkurencie) może odciąć sprzedaż albo Buy Box; podchodzimy schodami
  wojnaObnizek: 3,     // tyle wysłanych obniżek z rzędu bez Buy Boxa = wojna o grosze (reguła 8)
  wojnaPauzaH: 24,     // tyle godzin od ostatniej obniżki bez kolejnej
  sondaKrokPct: 3,     // krok szukania ceny konkurenta przy naszym BB, gdy jego ceny nie znamy (reguła 9)
  bezKonkurencjiPct: 0,  // reguła 11: podwyżka bez konkurencji (0 = wyłączona — stoimy)
  bezKonkurencjiCoH: 24, // reguła 11: najwyżej raz na tyle godzin
  ponadMaxPct: 0,        // reguła 12: o ile % ponad maksimum wolno podnieść przy dalekim konkurencie (0 = wcale)
  cofnijPrzyBrakuBb: false, // reguła 6 cofa podwyżkę także przy wyłączonym Buy Boxie (bbNasz = null)
  polowaPoPorazce: false,   // reguła 13: po nieudanej podwyżce następna próba w połowie drogi
  remisRotacjaH: 0,         // reguła 14: remis z nie-FBA i nasz BB w tylu ostatnich godzinach = stoimy (0 = wyłączona)
  szukajBbPct: 0,           // reguła 15: krok szukania Buy Boxa, którego nie ma nikt, % ceny (0 = wyłączona — stoimy)
  szukajOdstepMin: 20,      // reguła 15: kolejny krok, gdy wysłana cena jest widoczna od tylu minut
  szukajPonowMin: 60,       // reguła 15: wysłana cena niewidoczna po tylu minutach = wysyłamy ponownie
  szukajPauzaH: 168,        // reguła 15: po szukaniu do minimum bez BB tyle godzin przerwy (7 dni)
};

// Kody kroków reguły 15 (worker liczy z nich sesję szukania i pamięć cen bez BB). Powrót (`bb_powrot`) nie jest krokiem.
const KODY_SZUKANIA_BB = ['szukaj_bb', 'szukaj_bb_limit', 'szukaj_bb_ponow', 'szukaj_bb_ponow_limit', 'szukaj_bb_skok'];

const zaokr = (x) => Math.round(x * 100) / 100;

// obs: {
//   cena,            // nasza cena towaru (bez wysyłki)
//   wysylka,         // nasza wysyłka (0 gdy darmowa)
//   bbNasz,          // true/false/null — czy mamy Buy Box (null = nie wiadomo)
//   bbCena,          // cena landed zwycięzcy Buy Boxa (null = brak BB / brak danych)
//   bbFba,           // czy zwycięzca BB to FBA
//   najtanszaInna,   // najtańsza landed oferta INNEGO sprzedawcy (null = brak)
//   bbInnaNasza,     // Buy Box ma nasza INNA oferta tego samego ASIN-u
//   konkurencjaNieznana, // mamy Buy Box, są inne oferty, ale platforma nie podaje ich cen (eMAG)
//   najtanszaNasza,  // nie mamy Buy Boxa, choć nasza oferta jest najtańsza (eMAG: Buy Box nie tylko po cenie)
//   konkurencjaNiedostepna, // platforma nie podaje cen innych sprzedawców (Allegro) — reguła 10
// }
// pas: { min, max } — ceny towaru (bez wysyłki) z kalkulatora
// kontekst (z historii decyzji, liczy worker):
//   ostatniaPodwyzka — { cena_przed, cena_nowa } ostatnia WYSŁANA podwyżka z okna blokady (albo null)
//   blokadaPodwyzek  — true, gdy w oknie blokady było już cofnięcie
//   obnizkiBezBb     — { n, godzOd }: wysłane obniżki od ostatniej obserwacji z NASZYM Buy Boxem
//                      i ile godzin minęło od ostatniej z nich (reguła 8)
//   godzOdPodwyzki   — godziny od ostatniej WYSŁANEJ podwyżki tej oferty (null = nie było) — reguły 11 i 12
//   nieudanaPodwyzka — najniższa cena, z której reguła 6 cofała się w ostatnich 7 dniach (null = nie było) — sufit
//                      wolnych podwyżek (reguły 11 i 12)
//   bbNaszOdH        — godziny od ostatniej obserwacji z NASZYM Buy Boxem (null = nie było / nie liczono) — reguła 14
//   szukanie         — reguła 15 (null = nie liczono): { start, cena, minOdWyslania, minOdWidocznosci, pauzaOdH, cenaZBb }
//                      cenaZBb — najwyższa cena niższa od obecnej, przy której w ostatnich 24 h Buy Box był nasz (null = brak)
//                      start/cena — cena sprzed pierwszego i cena ostatniego WYSŁANEGO kroku bieżącego szukania (null = nie
//                      szukamy); minOdWidocznosci — minuty od ostatniej obserwacji, która jeszcze pokazywała starą cenę
//                      (albo od wysłania); pauzaOdH — godziny od ostatniego wysłanego `bb_powrot` (null = nie było)
// Zwraca { cena, cel, zmiana, kod, powod } — `cena` to cena towaru do ustawienia w tym przebiegu,
// `cel` to cena docelowa (bez limitu schodka); bez zmiany cel = cena.
function decyzja(obs, pas, reguly = {}, kontekstWe = {}) {
  const r = { ...DOMYSLNE_REGULY, ...reguly };
  // Reguła 6 tylko tam, gdzie Buy Box zależy od rzeczy, których nie widzimy (opis wyżej).
  const kontekst = Array.isArray(obs.konkurenci) ? { ...kontekstWe, ostatniaPodwyzka: null, blokadaPodwyzek: false } : kontekstWe;
  const cena = Number(obs.cena);
  const wys = Number(obs.wysylka) || 0;
  const { min, max } = pas || {};
  const zostaw = (kod, powod) => ({ cena, cel: cena, zmiana: false, kod, powod });

  if (!(cena > 0)) return zostaw('brak_ceny', 'brak naszej ceny w odpowiedzi platformy');
  if (!(min > 0) || !(max >= min)) return zostaw('brak_pasa', 'brak poprawnego pasa min/max z kalkulatora');

  const ustaw = (cel, kod, powod, sufit = max) => {
    // min to podłoga zawsze; max ogranicza wyłącznie PODWYŻKI — wygrywającej oferty nie obniżamy
    // tylko dlatego, że stoi nad max (to byłoby oddawanie marży bez powodu). Reguła 12 podaje wyższy sufit.
    let nowa = zaokr(Math.max(min, cel));
    if (nowa > cena) nowa = zaokr(Math.min(nowa, Math.max(sufit, cena)));
    // Cena DOCELOWA = dokąd automat zmierza (po min/max, przed schodkami). Pierwszy krok bywa
    // krótszy (−5% / +10% na przebieg); ekran pokazuje oba.
    const docelowa = nowa;
    let limit = false;
    const dolKroku = zaokr(cena * (1 - r.maxSpadekPct / 100));
    if (nowa < dolKroku) { nowa = Math.max(dolKroku, min); limit = true; }
    // Schodki w górę dotyczą podwyżek „po zysk". Powrót spod minimum (pod_min) idzie od razu na
    // minimum — to podłoga marży, nie cel do negocjacji (decyzja usera 2026-10-14; ekran ostrzega
    // o tym przy włączaniu automatu).
    const goraKroku = zaokr(cena * (1 + r.maxWzrostPct / 100));
    if (nowa > goraKroku && kod !== 'pod_min') { nowa = goraKroku; limit = true; }
    // Cofnięcie podwyżki wraca do ceny, przy której BB był nasz — bez schodka w dół.
    // Powrót po nieudanym szukaniu BB (reguła 15) tak samo — do ceny sprzed szukania, jednym krokiem.
    if (kod === 'cofniecie' || kod === 'bb_powrot' || kod === 'szukaj_bb_skok') { nowa = zaokr(Math.max(min, cel)); limit = false; }
    if (Math.abs(nowa - cena) < 0.005) return zostaw(kod, powod);
    return { cena: nowa, cel: docelowa, zmiana: true, kod: limit ? kod + '_limit' : kod,
      powod: limit ? `${powod}; zmiana ścięta do ${nowa < cena ? r.maxSpadekPct : r.maxWzrostPct}% na przebieg` : powod };
  };

  // Buy Box ma nasza INNA oferta tego samego produktu (np. SKU z dopiskiem -1) — nie konkurujemy
  // sami ze sobą: ani obniżka (zabrałaby BB własnej ofercie), ani podwyżka „pod konkurenta".
  if (obs.bbInnaNasza) return zostaw('bb_nasza_inna', 'Buy Box ma nasza inna oferta tego produktu — nie konkurujemy sami ze sobą');

  // Reguła 6: straciliśmy BB zaraz po naszej podwyżce → cofamy. Dotyczy tylko podwyżek „po zysk",
  // czyli zaczętych z ceny w pasie (≥ min). Podniesienie spod minimum na minimum się nie cofa —
  // utrata BB przy cenie minimalnej „nie szkodzi" (decyzja usera 2026-10-14).
  const pod = kontekst.ostatniaPodwyzka;
  const bezBb = obs.bbNasz === false || ((r.cofnijPrzyBrakuBb || r.szukajBbPct > 0) && obs.bbNasz == null);
  if (bezBb && pod && Math.abs(cena - pod.cena_nowa) < 0.005 && pod.cena_przed < cena
      && pod.cena_przed >= min - 0.005) {
    const co = obs.bbNasz === false ? 'straciliśmy Buy Box' : 'Amazon wyłączył Buy Box (cena za wysoka dla Amazona?)';
    return ustaw(pod.cena_przed, 'cofniecie', `po podwyżce do ${pod.cena_nowa} ${co} — wracamy do ${pod.cena_przed}; podwyżki wstrzymane na ${r.blokadaPodwyzekH} h`);
  }

  // Wolna podwyżka (reguły 11 i 12): +bezKonkurencjiPct raz na bezKonkurencjiCoH h, nie wyżej niż `limit` (cena pod
  // konkurentem; null = brak konkurenta), sufit = max albo max + ponadMaxPct % (nie przy ręcznym max), a także tuż
  // pod ceną, z której ostatnio musieliśmy się wycofać. Zwraca decyzję; `stoi` = kod, gdy podnosić już nie ma dokąd.
  const wolnaPodwyzka = (limit, kod, czeka, stoi, opis) => {
    const ponad = r.ponadMaxPct > 0 && pas.zrodlo_max !== 'reczne';
    let sufit = ponad ? zaokr(max * (1 + r.ponadMaxPct / 100)) : max;
    const nieudana = kontekstWe.nieudanaPodwyzka;
    // Cena bez BB niższa niż obecna (np. krok szukania sprzed powrotu, reguła 15) nie jest sufitem — rynek się zmienił.
    const sufitPorazki = nieudana > cena + 0.005 && zaokr(nieudana - 0.01) < sufit;
    if (sufitPorazki) sufit = zaokr(nieudana - 0.01);
    const cel = zaokr(Math.min(cena * (1 + r.bezKonkurencjiPct / 100), limit ?? Infinity, sufit));
    if (cel - cena < 0.005) {
      return sufitPorazki
        ? zostaw('top_sufit', `${opis}; przy ${nieudana} straciliśmy Buy Box (ostatnie 7 dni) — wyżej nie podnosimy`)
        : zostaw(stoi, `${opis}; cena na ${ponad ? `granicy ${sufit} (maksimum + ${r.ponadMaxPct}%)` : `maksimum`}`);
    }
    if (kontekst.blokadaPodwyzek) {
      return zostaw('top_blokada', `${opis}; podwyżki wstrzymane po niedawnej utracie BB (${r.blokadaPodwyzekH} h)`);
    }
    const godz = kontekstWe.godzOdPodwyzki;
    if (godz != null && godz < r.bezKonkurencjiCoH) {
      return zostaw(czeka, `${opis} — kolejne +${r.bezKonkurencjiPct}% za ${Math.max(1, Math.ceil(r.bezKonkurencjiCoH - godz))} h`);
    }
    return ustaw(cel, kod, `${opis} — podnosimy +${r.bezKonkurencjiPct}% (raz na ${r.bezKonkurencjiCoH} h, do ${ponad ? `maksimum + ${r.ponadMaxPct}% = ${sufit}` : `maksimum ${sufit}`}; po utracie BB powrót)`, sufit);
  };

  // Cena poza pasem (np. ktoś zmienił ją ręcznie, albo zmienił się koszt) — wracamy do pasa schodkami.
  if (cena < min - 0.005) return ustaw(min, 'pod_min', `cena ${cena} poniżej minimum ${min} — od razu na minimum`);

  if (obs.konkurencjaNiedostepna) {
    return obs.bbNasz === true
      ? zostaw('top_raport', 'cena OK w raporcie Top ofert — ceny następnego konkurenta nie znamy, więc nie podnosimy')
      : zostaw('bez_konkurencji', 'platforma nie podaje cen konkurencji — pilnujemy tylko minimum');
  }

  if (obs.bbNasz === true) {
    const nast = obs.najtanszaInna;
    if (!(nast > 0)) {
      // eMAG przy naszym Buy Boxie podaje jako „najlepszą ofertę" nas samych — ceny następnego
      // konkurenta nie znamy, więc nie podnosimy w ciemno (inaczej „jedyna oferta" kłamałaby na ekranie).
      if (obs.konkurencjaNieznana) {
        if (kontekst.blokadaPodwyzek) {
          return zostaw('top_blokada', `mamy Buy Box; szukanie ceny konkurenta wstrzymane po niedawnej utracie BB (${r.blokadaPodwyzekH} h)`);
        }
        const sonda = zaokr(Math.min(cena * (1 + r.sondaKrokPct / 100), max));
        if (sonda - cena < 0.005) return zostaw('top', 'mamy Buy Box, cena na maksimum');
        return ustaw(sonda, 'sonda', `mamy Buy Box, ceny konkurencji nieznane — szukamy jej: +${r.sondaKrokPct}% (po utracie BB powrót)`);
      }
      if (r.bezKonkurencjiPct > 0) {
        return wolnaPodwyzka(null, 'bez_konk_podwyzka', 'bez_konk_czeka', 'top_bez_konkurencji', 'brak konkurencji');
      }
      return zostaw('top_bez_konkurencji', 'mamy Buy Box, brak innych ofert do porównania');
    }
    const podKonk = zaokr(nast - r.krok - wys);
    let cel = zaokr(Math.min(podKonk, max));
    // Reguła 13: po porażce nie wyżej niż połowa drogi do ceny, przy której straciliśmy BB.
    const nieud = kontekstWe.nieudanaPodwyzka;
    const polowa = r.polowaPoPorazce && nieud > cena + 0.005 ? zaokr(cena + (nieud - cena) / 2) : null;
    const przezPolowe = polowa != null && polowa < cel && cel - cena >= r.progPodwyzki;
    if (przezPolowe) {
      if (polowa - cena < r.progPodwyzki) {
        return zostaw('top_sufit', `mamy Buy Box; przy ${nieud} straciliśmy BB (ostatnie 7 dni), a połowa drogi (${polowa}) to mniej niż próg podwyżki — nie próbujemy`);
      }
      cel = polowa;
    }
    if (cel - cena >= r.progPodwyzki && kontekst.blokadaPodwyzek) {
      return zostaw('top_blokada', `mamy Buy Box; podwyżki wstrzymane po niedawnej utracie BB (${r.blokadaPodwyzekH} h)`);
    }
    if (cel - cena >= r.progPodwyzki) {
      return ustaw(cel, 'podwyzka', `mamy Buy Box, następny konkurent ${nast} (z wysyłką) — podnosimy ${przezPolowe
        ? `w połowie drogi do ${nieud}, przy której straciliśmy BB (ostatnie 7 dni)` : r.krok ? 'pod niego' : 'do jego ceny (remis)'}`);
    }
    // Reguła 12: pod konkurentem jest jeszcze miejsce, ale zatrzymało nas maksimum.
    if (r.ponadMaxPct > 0 && r.bezKonkurencjiPct > 0 && podKonk - cena >= r.progPodwyzki) {
      return wolnaPodwyzka(podKonk, 'ponad_max', 'ponad_max_czeka', 'top', `mamy Buy Box, maksimum ${max}, następny konkurent ${nast} (z wysyłką)`);
    }
    return zostaw('top', 'mamy Buy Box, cena już tuż pod konkurentem albo na maksimum');
  }

  // eMAG przyznaje Buy Box nie tylko po cenie — gdy już jesteśmy najtańsi, obniżka tylko oddaje marżę.
  if (obs.bbNasz === false && obs.najtanszaNasza) {
    return zostaw('przegrana_nie_cena', 'jesteśmy najtańsi (albo na równi), a Buy Box ma inna oferta — obniżka nie pomoże');
  }

  if (obs.bbNasz === false && obs.bbCena > 0) {
    const nasza = zaokr(cena + wys);
    // Reguła 8: tylko obniżki wstrzymujemy — `cel`/`min` liczymy dalej, żeby ekran pokazał, dokąd
    // automat by zszedł.
    const wojna = kontekst.obnizkiBezBb;
    const pauza = wojna && wojna.n >= r.wojnaObnizek && wojna.godzOd < r.wojnaPauzaH;
    const obnizka = (cel, kod, powod) => (pauza
      ? { ...zostaw('wojna_cenowa', `${wojna.n} obniżki z rzędu bez Buy Boxa — konkurent odpowiada na każdą; następna za ${Math.max(1, Math.ceil(r.wojnaPauzaH - wojna.godzOd))} h`), cel: zaokr(Math.max(min, cel)) }
      : ustaw(cel, kod, powod));
    if (Math.abs(nasza - obs.bbCena) < 0.005 && obs.bbFba) {
      return zostaw('remis_fba', `ta sama cena co zwycięzca FBA (${obs.bbCena}) — obniżka nie gwarantuje Buy Boxa`);
    }
    const bbOdH = kontekst.bbNaszOdH;
    if (Math.abs(nasza - obs.bbCena) < 0.005 && r.remisRotacjaH > 0 && bbOdH != null && bbOdH < r.remisRotacjaH) {
      return zostaw('remis_rotacja', `ta sama cena co zwycięzca (${obs.bbCena}), a Buy Box był nasz ${bbOdH < 1 ? 'w ostatniej godzinie' : `${Math.floor(bbOdH)} h temu`} — Amazon dzieli go na zmianę, obniżka da go tylko do odpowiedzi konkurenta`);
    }
    const cel = zaokr(obs.bbCena - r.krok - wys);
    if (cel < min - 0.005) {
      if (cena > min + 0.005) return obnizka(min, 'na_min', `Buy Box ${obs.bbCena} poniżej naszej podłogi — schodzimy na minimum ${min}`);
      return zostaw('pod_podloga', `Buy Box ${obs.bbCena} poniżej naszej podłogi ${min} — stoimy na minimum`);
    }
    if (cel < cena - 0.005) return obnizka(cel, 'obnizka', `Buy Box ${obs.bbCena} (z wysyłką) — ${r.krok ? `schodzimy o ${r.krok} niżej` : 'schodzimy do tej samej ceny (remis)'}`);
    // Jesteśmy tańsi albo równi, a Buy Boxa i tak nie mamy — cena nie jest powodem.
    return zostaw('przegrana_nie_cena', 'nasza cena nie wyższa niż Buy Box — przegrywamy z innego powodu niż cena');
  }

  // Reguła 15: Buy Boxa nie ma nikt, a na karcie są inne oferty — szukamy progu Amazona w dół, do minimum.
  if (r.szukajBbPct > 0 && obs.bbNasz == null && !(obs.bbCena > 0) && obs.najtanszaInna > 0) {
    const s = kontekstWe.szukanie || {};
    const opis = `nikt nie ma Buy Boxa (najtańsza inna oferta ${obs.najtanszaInna} z wysyłką)`;
    const ileMin = (m) => `${Math.max(0, Math.round(m))} min`;
    if (s.start > 0 && s.cena > 0) {
      if (Math.abs(cena - s.cena) >= 0.005) {
        if (s.minOdWyslania >= r.szukajPonowMin) {
          return ustaw(s.cena, 'szukaj_bb_ponow', `${opis}; Amazon po ${ileMin(s.minOdWyslania)} nadal pokazuje ${cena} zamiast wysłanej ${s.cena} — wysyłamy ją ponownie`);
        }
        return zostaw('szukaj_czeka', `${opis}; szukamy BB od ${s.start} — czekamy, aż Amazon pokaże ${s.cena} (wysłane ${ileMin(s.minOdWyslania)} temu)`);
      }
      if (s.minOdWidocznosci < r.szukajOdstepMin) {
        return zostaw('szukaj_czeka', `${opis}; szukamy BB od ${s.start} — ${cena} na Amazonie, kolejny krok po ${r.szukajOdstepMin} min`);
      }
      if (cena <= min + 0.005 && s.start > cena + 0.005) {
        return ustaw(s.start, 'bb_powrot', `szukanie Buy Boxa od ${s.start} do minimum ${min} go nie dało — wracamy do ${s.start}; następna próba za ${Math.round(r.szukajPauzaH / 24)} dni`, Math.max(max, s.start));
      }
    } else if (s.pauzaOdH != null && s.pauzaOdH < r.szukajPauzaH) {
      const zaH = r.szukajPauzaH - s.pauzaOdH;
      return zostaw('szukaj_pauza', `${opis}; ostatnie szukanie do minimum nie dało BB — następna próba za ${zaH >= 24 ? `${Math.ceil(zaH / 24)} dni` : `${Math.ceil(zaH)} h`}`);
    }
    if (cena <= min + 0.005) return zostaw('szukaj_na_min', `${opis}; cena na minimum ${min} — niżej nie szukamy (głębiej = niższe ręczne minimum oferty)`);
    const zBb = s.cenaZBb > 0 ? zaokr(Math.max(min, s.cenaZBb)) : null;
    if (zBb != null && zBb < cena - 0.005) {
      return ustaw(zBb, 'szukaj_bb_skok', `${opis} — w ostatniej dobie Buy Box był nasz przy ${s.cenaZBb}: wracamy od razu na tę cenę (najniżej do minimum ${min}; Buy Box = stop)`);
    }
    const krokCel = zaokr(cena * (1 - r.szukajBbPct / 100));
    const podNajtansza = zaokr(obs.najtanszaInna - r.krok - wys);
    const cel = Math.min(krokCel, podNajtansza);
    return ustaw(cel, 'szukaj_bb', `${opis} — szukamy progu Amazona: ${podNajtansza < krokCel ? 'pod najtańszą inną ofertę' : `−${r.szukajBbPct}%`}${s.start > 0 ? ` (od ${s.start})` : ''}, najniżej do minimum ${min}; Buy Box = stop`);
  }

  return zostaw('brak_danych', 'brak danych o Buy Boxie');
}

module.exports = { decyzja, DOMYSLNE_REGULY, KODY_SZUKANIA_BB };
