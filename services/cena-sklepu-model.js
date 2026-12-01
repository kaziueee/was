'use strict';

// Cena sklepu internetowego (poszukiwaczefrajdy.pl) = cena SPECJALNA w Subiekcie (poziom 3, tw_Cena.tc_CenaBrutto3).
// Sklep bierze ją przez SubLinkera → BaseLinker (grupa „Domyślna”) → Fenom. Czysta logika: marża, cena z marży,
// ocena ręcznej zmiany, propozycja automatu. Bez SQLite, GT i mostu — testy w test/cena-sklepu-model.test.js.
//
// Decyzje usera 2026-12-01:
//   - marża = SAMA MARŻA HANDLOWA: (netto − koszt) / netto, bez kosztów sklepu (bramka, wysyłka). Tak samo liczy
//     GT w tc_Marza3 (sprawdzone na Z_KAJTEK: 21,99 brutto, koszt 14,85 → netto 17,88, marża 16,95%);
//   - podłoga i podpowiedź dla zer = marża 30%;
//   - automat ustawia cenę RÓWNO Z KONKURENCJĄ (Google / Ceneo), nigdy poniżej podłogi; ±10% zmiany na dobę.
// Koszt = średnia dostaw na stanie (services/cennik.js — ta sama liczba co Cennik i repricer).

const POZIOM_SKLEPU = 3;
const PODLOGA_MARZY = 30;          // % od netto
const MAX_ZMIANA_AUTOMATU = 0.10;  // automat: najwyżej ±10% od ceny teraz na jeden zapis (zapis najwyżej raz na dobę)
const PROG_ZMIANY = 0.01;          // automat nie zapisuje różnic poniżej 1% (i poniżej 0,10 zł) — szum kursu konkurencji
const PROG_ZMIANY_ZL = 0.10;
const SKOK_RECZNY = 0.30;          // ręczna zmiana o ponad 30% wymaga potwierdzenia (literówka 9,99 zamiast 99,99)
const CENA_MAX = 100000;

const gr = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const dodatnia = (x) => Number.isFinite(+x) && +x > 0;

// Netto z brutto przy stawce VAT w procentach (GT: vat_Stawka = 23).
function netto(brutto, vat) {
  return gr(brutto / (1 + (Number(vat) || 0) / 100));
}

// Wycena ceny brutto: netto, zysk w zł i marża % od netto. Koszt nieznany (≤ 0 albo brak) → zysk i marża null —
// koszt 0 dałby „marżę 100%”, czyli pewną informację, której nie mamy.
function wycena(brutto, koszt, vat) {
  if (!dodatnia(brutto)) return { brutto: brutto > 0 ? brutto : 0, netto: 0, zysk: null, marza: null };
  const n = netto(+brutto, vat);
  if (!dodatnia(koszt)) return { brutto: gr(+brutto), netto: n, zysk: null, marza: null };
  const zysk = gr(n - koszt);
  return { brutto: gr(+brutto), netto: n, zysk, marza: n > 0 ? gr((zysk / n) * 100) : null };
}

// x → najbliższa w GÓRĘ końcówka ,99 (20,00 → 20,99; 20,99 → 20,99; 21,00 → 21,99). Podłoga ma być dotrzymana,
// więc cena z marży nigdy nie schodzi poniżej wyliczonej.
function wGoreDo99(x) {
  return gr(Math.ceil(x + 0.01 - 1e-9) - 0.01);   // bez zaokrąglania wejścia: 20,991 musi dać 21,99, nie 20,99
}

// x → najbliższa w DÓŁ końcówka ,99 (45,50 → 44,99; 45,99 → 45,99; 46,00 → 45,99). „Równo z konkurencją” = nie drożej.
function wDolDo99(x) {
  const w = gr(Math.floor(gr(x) + 0.01 + 1e-9) - 0.01);
  return w > 0 ? w : null;
}

// Cena brutto dająca co najmniej `marza` % od netto przy koszcie netto `koszt`, końcówka ,99. null = nie da się
// (koszt nieznany, marża ≥ 100%).
function cenaDlaMarzy(koszt, marza, vat) {
  if (!dodatnia(koszt) || !Number.isFinite(+marza) || +marza >= 100) return null;
  const n = koszt / (1 - marza / 100);
  return wGoreDo99(n * (1 + (Number(vat) || 0) / 100));
}

// Walidacja ceny z ekranu: liczba (przecinek albo kropka), > 0, < 100 000, najwyżej 2 miejsca po przecinku.
function walidujCene(we) {
  const s = String(we ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return { blad: `„${we}” to nie jest cena (np. 49,99)` };
  const cena = Number(s);
  if (!(cena > 0)) return { blad: 'Cena musi być większa od zera — zero w Specjalnej blokuje wystawianie na rynki' };
  if (cena >= CENA_MAX) return { blad: `Cena ${cena} jest za duża` };
  return { cena };
}

// Ocena ręcznej zmiany. Ostrzeżenia nie blokują, ale backend bez `potwierdz` nie zapisuje (jak ręczna cena w Cenach).
function ocenReczna({ brutto, teraz, koszt, vat }) {
  const w = wycena(brutto, koszt, vat);
  const ostrzezenia = [];
  if (!dodatnia(koszt)) ostrzezenia.push({ kod: 'brak_kosztu', tekst: 'koszt zakupu nieznany — marży nie da się policzyć' });
  else if (w.zysk < 0) ostrzezenia.push({ kod: 'strata', tekst: `cena poniżej kosztu (strata ${zl(-w.zysk)} na sztuce)` });
  else if (w.marza < PODLOGA_MARZY) ostrzezenia.push({ kod: 'pod_podloga', tekst: `marża ${pl(w.marza)}% poniżej ${PODLOGA_MARZY}%` });
  if (dodatnia(teraz) && Math.abs(brutto / teraz - 1) > SKOK_RECZNY) {
    ostrzezenia.push({ kod: 'skok', tekst: `zmiana o ${pl((brutto / teraz - 1) * 100)}% (z ${zl(teraz)} na ${zl(brutto)})` });
  }
  return { ...w, ostrzezenia };
}

// Stan ceny towaru na liście (kolejność = co najpilniejsze): zero → brak kosztu → strata → pod podłogą → ok.
function status({ teraz, koszt, vat }) {
  if (!dodatnia(teraz)) return 'zero';
  if (!dodatnia(koszt)) return 'brak_kosztu';
  const w = wycena(teraz, koszt, vat);
  if (w.zysk < 0) return 'strata';
  if (w.marza < PODLOGA_MARZY) return 'pod_podloga';
  return 'ok';
}

// Propozycja automatu dla jednego towaru: { cena, kod } albo { cena: null, kod } (nic nie robimy).
//   cel = konkurencja w dół do ,99, ale nie poniżej podłogi (marża 30%, w górę do ,99);
//   zmiana od ceny teraz ograniczona do ±10% — WYJĄTEK: podniesienie do podłogi idzie od razu (podłoga to zasada
//   usera, „pod nią nigdy”, tak jak podłoga strategii w repricerze);
//   różnica < 1% (i < 0,10 zł) = bez zmian.
// Zer automat nie rusza — zero uzupełnia człowiek z podpowiedzią (świadoma decyzja przy nowym towarze).
function propozycjaAutomatu({ teraz, koszt, vat, konkurencja }) {
  if (!dodatnia(teraz)) return { cena: null, kod: 'zero' };
  const podloga = cenaDlaMarzy(koszt, PODLOGA_MARZY, vat);
  if (podloga == null) return { cena: null, kod: 'brak_kosztu' };
  const konk = dodatnia(konkurencja) ? wDolDo99(+konkurencja) : null;
  if (konk == null) return { cena: null, kod: 'brak_konkurencji' };

  let cel = Math.max(konk, podloga);
  let kod = konk >= podloga ? 'konkurencja' : 'podloga';
  const dol = teraz * (1 - MAX_ZMIANA_AUTOMATU), gora = teraz * (1 + MAX_ZMIANA_AUTOMATU);
  if (cel < dol) { cel = Math.max(wGoreDo99(dol), podloga); kod = 'limit_w_dol'; }
  else if (cel > gora && cel > podloga) { cel = Math.max(wDolDo99(gora) ?? podloga, podloga); kod = kod === 'podloga' ? 'podloga' : 'limit_w_gore'; }
  cel = gr(cel);
  if (Math.abs(cel - teraz) < Math.max(PROG_ZMIANY_ZL, teraz * PROG_ZMIANY)) return { cena: null, kod: 'bez_zmian', cel };
  return { cena: cel, kod, podloga, konkurencja: konk };
}

// Wyrównanie do Allegro (prośba usera 2026-12-01: „usunąć nierówności — gdzie na Allegro jesteśmy tańsi”).
// allegro = nasza NAJTAŃSZA aktywna oferta Allegro PL (ekajtek albo NaTropie). Sklep droższy o ponad 2% → propozycja:
// cena Allegro w dół do ,99, ale nie poniżej podłogi 30% (Allegro bywa poniżej kosztu — wyprzedaż albo zła cena;
// tego nie naśladujemy). null = sklep nie jest droższy (albo brak danych) — nic do wyrównania.
const DROZEJ_OD_ALLEGRO = 0.02;
function propozycjaAllegro({ teraz, allegro, koszt, vat }) {
  if (!dodatnia(teraz) || !dodatnia(allegro) || teraz <= allegro * (1 + DROZEJ_OD_ALLEGRO)) return null;
  const podloga = cenaDlaMarzy(koszt, PODLOGA_MARZY, vat);
  if (podloga == null) return { cena: null, kod: 'brak_kosztu' };
  const cel = wDolDo99(allegro) ?? podloga;
  const cena = gr(Math.max(cel, podloga));
  if (cena >= teraz - 0.005) return { cena: null, kod: 'na_podlodze', podloga };
  return { cena, kod: cena > cel ? 'do_podlogi' : 'jak_allegro', podloga };
}

function pl(x) { return Number(x).toFixed(2).replace('.', ',').replace(/,00$/, ''); }
function zl(x) { return `${Number(x).toFixed(2).replace('.', ',')} zł`; }

module.exports = {
  POZIOM_SKLEPU, PODLOGA_MARZY, MAX_ZMIANA_AUTOMATU, SKOK_RECZNY,
  netto, wycena, wGoreDo99, wDolDo99, cenaDlaMarzy, walidujCene, ocenReczna, status, propozycjaAutomatu, propozycjaAllegro, zl,
};
