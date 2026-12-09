// Trasa po magazynie: kolejnosc, w jakiej sciezki (wozek zwrotow, obchody, „Do sklepu”) prowadza
// po lokalizacjach. Jedna definicja dla wszystkich - wczesniej kazda sortowala po TEKSCIE kodu,
// czyli caly regal A przed B (dlugie, waskie alejki = marsz tam i z powrotem po jednej stronie),
// A10 przed A2, a cala hala M2 na koncu, po L.
//
// Uklad (od usera 2026-12-09): hale stykaja sie sciana przy kolumnach 1, numery rosna od tej
// sciany na zewnatrz. Alejka = para regalow naprzeciw siebie (A|B, C|D, … K|L) - zbieramy OBIE
// strony przy tym samym numerze kolumny (A1, B1, A2, B2 …), poziomy jednej kolumny razem.
//   1. M2 (najpierw - tam odklada sie duze rzeczy i rozluznia wozek). Z tylu jest przejazd,
//      wiec wezykiem: A|B od sciany w glab, C|D z powrotem, E|F w glab, G|H z powrotem,
//      I|J w glab, K|L z powrotem - konczy sie przy scianie, przy przejezdzie do hali 1.
//   2. Hala 1: przejazd z M2 wychodzi na K|L, dalej I|J, G|H, E|F, C|D, A|B. Wozek w regaly
//      polkowe nie wjedzie, trzeba wracac do niego na poczatek alejki, wiec bez wezyka - kazda
//      alejka od sciany (kolumna 1) w glab, tez parami.
//   3. Kody spoza siatki regalow (sciany, nazwane miejsca), potem RB, na koncu BIURO.
//   4. Pozycje bez adresu - na sam koniec: da sie je obsluzyc, ale nie da sie do nich dojsc.
//
// Czysta logika (bez SQLite i GT) - testy w test/trasa-model.test.js.

const { kanonicznyKodSiatki } = require('./lokalizacje-model');
const { bezAdnotacjiStref } = require('./adnotacja-stref');

const SIATKA = /^(M2-)?([A-L])(\d{1,2})(?:-P(\d))?$/;

// Grupy trasy, w kolejnosci chodzenia.
const GRUPA = { M2: 0, HALA1: 1, INNE: 2, RB: 3, BIURO: 4, BRAK: 5 };

// Kolejnosc alejek (indeks alejki 1..6 = A|B .. K|L) i kierunek po kolumnach.
const ALEJKI_M2 = [1, 2, 3, 4, 5, 6];        // A|B, C|D, E|F, G|H, I|J, K|L
const ALEJKI_HALA1 = [6, 5, 4, 3, 2, 1];     // K|L, I|J, G|H, E|F, C|D, A|B

// Pierwszy czlon pola lokalizacji. Pola GT pisze czlowiek: „M2-A7/C2P3”, „A1 / P5”,
// „K4: E11-P3”, „M2-B27-P4(132)”, dopisek stref „+StD20” - trasa liczy sie z pierwszego adresu.
function pierwszyKod(pole) {
  const tekst = bezAdnotacjiStref(String(pole ?? '')) || '';
  const bezMag = tekst.replace(/^\s*K4G?\s*:\s*/i, '');
  const token = bezMag.split(/[\/;|,\\]|\s{1,}(?=\S)/)[0] || '';
  return token.replace(/\(\d+\)\s*$/, '').trim().toUpperCase();
}

// Klucz trasy: tablica liczb porownywana leksykograficznie. Tekst kodu dokladany na koncu,
// zeby kolejnosc byla deterministyczna takze w obrebie grupy „inne”.
function kluczTrasy(pole) {
  const kod = pierwszyKod(pole);
  if (!kod) return { klucz: [GRUPA.BRAK], kod: '' };
  const kanon = kanonicznyKodSiatki(kod);
  const m = kanon && kanon.match(SIATKA);
  if (m) {
    const m2 = Boolean(m[1]);
    const litera = m[2].charCodeAt(0) - 64;          // A=1 .. L=12
    const alejka = Math.ceil(litera / 2);            // 1..6
    const kolumna = Number(m[3]);
    const poziom = m[4] ? Number(m[4]) : 0;          // podstawa przed P1
    const kolejka = (m2 ? ALEJKI_M2 : ALEJKI_HALA1).indexOf(alejka);
    // M2 wezykiem: co druga alejka (C|D, G|H, K|L) od tylu, czyli kolumny malejaco
    const wstecz = m2 && kolejka % 2 === 1;
    return {
      klucz: [m2 ? GRUPA.M2 : GRUPA.HALA1, kolejka, wstecz ? -kolumna : kolumna, litera, poziom],
      kod: kanon,
    };
  }
  if (/BIUR/.test(kod)) return { klucz: [GRUPA.BIURO], kod };
  if (kod.startsWith('RB')) return { klucz: [GRUPA.RB], kod };
  return { klucz: [GRUPA.INNE], kod };
}

function porownajTrase(poleA, poleB) {
  const a = kluczTrasy(poleA), b = kluczTrasy(poleB);
  const n = Math.max(a.klucz.length, b.klucz.length);
  for (let i = 0; i < n; i++) {
    const d = (a.klucz[i] ?? -Infinity) - (b.klucz[i] ?? -Infinity);
    if (d) return d;
  }
  return a.kod.localeCompare(b.kod, 'pl', { numeric: true });
}

module.exports = { porownajTrase, kluczTrasy, pierwszyKod, GRUPA };
