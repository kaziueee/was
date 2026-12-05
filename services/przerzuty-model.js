'use strict';

// Przerzuty K4/K4G -> sklep (MAG): czysta logika, bez SQLite i GT (testy: test/przerzuty-model.test.js).
//
// Flow (decyzja usera 2026-12-03): sklep przeglada towar z K4/K4G w czterech zakladkach (nowosci,
// sprzedane u nas, hity bez MAG, wszystko), sklada zamowienie -> zamowienie pojawia sie na Zebrze
// -> magazynier zbiera (pobrania: skad i ile) -> wysyla MM. Zamowienie NICZEGO nie rezerwuje: o tym,
// co pojedzie, decyduje to, co magazynier zdjal z polki, i walidacja stanu przy wysylce.

// Statusy zamowienia. 'nowe' = czeka na magazyniera; 'w_zbiorce' = ktos je zbiera (mozna przejac);
// 'wyslane' = MM-y zapisane w kolejce ruchow (dokumenty GT dogania kolejka, jak kazdy ruch);
// 'anulowane' = sklep sie wycofal zanim ktos zaczal zbierac;
// 'polaczone' = magazynier scalil je z innym zamowieniem (polaczone_z) - pozycje zbiera sie tam.
const STATUSY = {
  nowe: 'Nowe',
  w_zbiorce: 'W zbiórce',
  wyslane: 'Wysłane',
  anulowane: 'Anulowane',
  polaczone: 'Połączone',
};
const LACZ_MAX = 20;   // ile zamowien naraz da sie scalic na Zebrze
const OTWARTE = ['nowe', 'w_zbiorce'];

// Zakladki sklepu. `opis` idzie na ekran - jedna definicja dla frontu i backendu.
const WIDOKI = {
  nowosci: { nazwa: 'Nowości', opis: 'towar z dostaw (faktury zakupu) na K4 / K4G z ostatnich dni' },
  sklep: { nazwa: 'Sprzedane u nas', opis: 'sprzedało się w sklepie w 30 dni, a na MAG zostało mniej niż ta sprzedaż' },
  hity: { nazwa: 'Hity bez MAG', opis: 'najlepiej sprzedające się w internecie (30 dni), których nie ma na MAG' },
  wszystko: { nazwa: 'Wszystko z K4', opis: 'cały towar dostępny na K4 i K4 Góra' },
};

const NOWOSCI_DNI = 30;        // domyslne okno "nowych dostaw"
const NOWY_TOWAR_DNI = 60;     // pierwsze przyjecie w tym oknie = znaczek "nowy" (a nie tylko kolejna dostawa)
const HIT_MIN_SZT = 5;         // internet 30 dni: od tylu sztuk towar jest "hitem" (~1 szt. na tydzien i wiecej)

// Polskie znaki -> ASCII, male litery: "Łódź" szuka sie jako "lodz" i odwrotnie.
function zlozTekst(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');
}

// Kazde slowo frazy musi wystapic w symbolu, nazwie albo EAN-ie (w dowolnej kolejnosci).
function pasujeDoFrazy(p, fraza) {
  const slowa = zlozTekst(fraza).split(/\s+/).filter(Boolean);
  if (!slowa.length) return true;
  const tekst = zlozTekst(`${p.symbol} ${p.nazwa} ${p.ean || ''}`);
  return slowa.every((s) => tekst.includes(s));
}

// Dni miedzy dwiema datami 'YYYY-MM-DD' (b - a). Daty z GT przychodza jako Date albo tekst.
function dzien(d) {
  if (!d) return null;
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  return String(d).slice(0, 10);
}
function dniMiedzy(a, b) {
  const da = dzien(a), db = dzien(b);
  if (!da || !db) return null;
  return Math.round((Date.parse(db + 'T00:00:00Z') - Date.parse(da + 'T00:00:00Z')) / 86400000);
}

// Ile sztuk proponujemy dopisac do zamowienia. Dla "Sprzedane u nas" = brakujaca czesc
// miesiecznej sprzedazy sklepu (sklep30 - stan MAG); wszedzie indziej 1 szt. Zawsze w granicach
// tego, co jest do wziecia z K4+K4G - propozycji ponad stan nikt by nie zebral.
function propozycja(p, widok) {
  const dostepne = Math.max((p.k4 || 0) + (p.k4g || 0), 0);
  let ile = 1;
  if (widok === 'sklep') ile = Math.ceil((p.sklep30 || 0) - Math.max(p.mag || 0, 0));
  return Math.max(1, Math.min(ile, dostepne || 1));
}

// Czy pozycja nalezy do zakladki. `p` = wiersz katalogu (services/przerzuty-katalog.js):
// k4/k4g = DOSTEPNE (stan - rezerwacja), mag = stan MAG, sklep30 = sprzedaz w sklepie (paragony),
// net30 = sprzedaz internetowa 30 dni, dost_data = ostatnia dostawa na K4/K4G.
function wWidoku(p, widok, { dzis, dni = NOWOSCI_DNI } = {}) {
  const mag = Math.max(p.mag || 0, 0);
  switch (widok) {
    case 'nowosci': {
      const wiek = dniMiedzy(p.dost_data, dzis);
      return wiek != null && wiek >= 0 && wiek <= dni;
    }
    case 'sklep': return (p.sklep30 || 0) > 0 && mag < p.sklep30;
    case 'hity': return (p.net30 || 0) >= HIT_MIN_SZT && mag <= 0;
    default: return true;
  }
}

const SORTY = {
  // nowosci: najswiezsza dostawa na gorze
  nowosci: (a, b) => String(dzien(b.dost_data)).localeCompare(String(dzien(a.dost_data))) || porownajNazwy(a, b),
  // sprzedane u nas: najwiekszy brak na MAG na gorze
  sklep: (a, b) => ((b.sklep30 - Math.max(b.mag, 0)) - (a.sklep30 - Math.max(a.mag, 0))) || (b.sklep30 - a.sklep30) || porownajNazwy(a, b),
  // hity: najlepiej sprzedajace sie na gorze
  hity: (a, b) => (b.net30 - a.net30) || porownajNazwy(a, b),
  // wszystko: grupami, w grupie po nazwie - tak sklep przeglada asortyment
  wszystko: (a, b) => String(a.grupa || '').localeCompare(String(b.grupa || ''), 'pl') || porownajNazwy(a, b),
};
function porownajNazwy(a, b) {
  return String(a.nazwa || '').localeCompare(String(b.nazwa || ''), 'pl') || String(a.symbol).localeCompare(String(b.symbol));
}
// Sortowanie wybrane na ekranie (klik w kolumne) - nadpisuje domyslne zakladki.
const SORTY_KOLUMN = {
  nazwa: porownajNazwy,
  k4: (a, b) => ((b.k4 || 0) + (b.k4g || 0)) - ((a.k4 || 0) + (a.k4g || 0)),
  mag: (a, b) => (a.mag || 0) - (b.mag || 0),
  sklep30: (a, b) => (b.sklep30 || 0) - (a.sklep30 || 0),
  net30: (a, b) => (b.net30 || 0) - (a.net30 || 0),
  dostawa: SORTY.nowosci,
  cena: (a, b) => (b.cena || 0) - (a.cena || 0),
  spec: (a, b) => (b.spec || 0) - (a.spec || 0),
};

// --- Przywozka ze sklepu na K4 (MAG -> K4, 2026-12-04) ---
// Ile przywiezc jednego towaru z listy "Do przywiezienia z MAG" (stany jak w gt-produkty: { K4: {ilosc, rezerwacja}, ... }):
// brak na K4 = rezerwacje K4 - (stan K4 + stan K4G) - to, czego hala nie pokryje nawet z palet - plus sztuki
// na zestawy do zmontowania (plan montazu kaze je wiezc z MAG). Nigdy wiecej niz MAG ma dostepne
// (stan - rezerwacje MAG, zasada 6 - inaczej Sfera odrzuci MM).
function potrzebaPrzywozki(stany, naZestawy = 0) {
  const n = (m, k) => Math.max(Number(stany?.[m]?.[k]) || 0, 0);
  const brak = Math.max(n('K4', 'rezerwacja') - n('K4', 'ilosc') - n('K4G', 'ilosc'), 0);
  const magDost = Math.max(n('MAG', 'ilosc') - n('MAG', 'rezerwacja'), 0);
  return { potrzeba: Math.min(brak + Math.max(Number(naZestawy) || 0, 0), magDost), brak, na_zestawy: Math.max(Number(naZestawy) || 0, 0), mag_dost: magDost };
}

// Grupa MM przywozki: jeden dokument MAG -> K4 na wysylke. Klucz w Uwagach 'WMS-RUCH:PRZYW7-MAG' - zapytania
// o przywozki na K4 (gt-dokumenty) przepuszczaja WLASNIE ten prefiks, bo towar przyjezdza bez polki i ma trafic
// do strefy przywozek do rozlozenia (wlasne MM 'WMS-RUCH:<id>' z /ruchy/przyjecie kladzie od razu na polke).
const PREFIKS_PRZYWOZKI = 'PRZYW';
function grupaPrzywozki(id) {
  return `${PREFIKS_PRZYWOZKI}${Number(id)}-MAG`;
}

// Cena Detaliczna sklepu stacjonarnego (poziom 1) - zmienia ja strona /sklep/ (2026-12-04).
const POZIOM_DETALICZNA = 1;
const ROLE_CENY = ['admin', 'biuro', 'sklep'];   // magazynier zbiera, ale cen nie zmienia

// Filtruje i sortuje katalog dla jednej zakladki. Grupy liczone PO filtrach zakladki, fraz i
// "brak na MAG", ale PRZED filtrem grupy - inaczej lista grup zwijalaby sie do jednej wybranej.
function filtrujKatalog(pozycje, { widok = 'wszystko', q = '', grupa = '', brakMag = false, dni = NOWOSCI_DNI,
  dzis, sort = '', offset = 0, limit = 100 } = {}) {
  const w = WIDOKI[widok] ? widok : 'wszystko';
  const baza = pozycje.filter((p) => wWidoku(p, w, { dzis, dni })
    && (!brakMag || (p.mag || 0) <= 0)
    && pasujeDoFrazy(p, q));
  const grupyMapa = new Map();
  for (const p of baza) grupyMapa.set(p.grupa || '', (grupyMapa.get(p.grupa || '') || 0) + 1);
  const grupy = [...grupyMapa].map(([nazwa, n]) => ({ nazwa, n }))
    .sort((a, b) => a.nazwa.localeCompare(b.nazwa, 'pl'));
  const wynik = grupa ? baza.filter((p) => (p.grupa || '') === grupa) : baza;
  wynik.sort(SORTY_KOLUMN[sort] || SORTY[w]);
  const od = Math.max(0, Number(offset) || 0);
  const ile = Math.min(Math.max(1, Number(limit) || 100), 500);
  return {
    widok: w,
    total: wynik.length,
    grupy,
    pozycje: wynik.slice(od, od + ile).map((p) => ({
      ...p,
      nowy: p.pierwsze ? (dniMiedzy(p.pierwsze, dzis) ?? 999) <= NOWY_TOWAR_DNI : false,
      propozycja: propozycja(p, w),
    })),
  };
}

// --- zbiorka ---

// Ile z pozycji zebrano i co z nia jest. 'brak' = magazynier potwierdzil, ze reszty nie ma
// (pozycja zamknieta z tym, co zebral - takze z zerem).
function stanPozycji(pozycja, pobrania) {
  const zebrano = pobrania.filter((b) => Number(b.pozycja_id) === Number(pozycja.id))
    .reduce((s, b) => s + Number(b.ilosc), 0);
  const zostalo = Math.max(Number(pozycja.ilosc) - zebrano, 0);
  let status = 'do_zebrania';
  if (zostalo === 0) status = 'zebrane';
  else if (pozycja.brak) status = zebrano > 0 ? 'czesciowo' : 'brak';
  else if (zebrano > 0) status = 'w_trakcie';
  return { zebrano, zostalo, status };
}

// Laczenie zamowien dla zbierajacego (prosba usera 2026-12-05): kilka zamowien sklepu scala sie w NAJSTARSZE,
// ktore od razu przechodzi do zbiorki tej osoby. Tylko zamowienia sklepu (przerzut z hali to i tak wlasna lista
// magazyniera), otwarte, z jednym magazynem docelowym i niezbierane przez kogos innego. → komunikat bledu albo null.
function sprawdzPolaczenie(zamowienia, kto) {
  if (zamowienia.length < 2) return 'Zaznacz co najmniej dwa zamówienia';
  if (zamowienia.length > LACZ_MAX) return `Najwyżej ${LACZ_MAX} zamówień naraz`;
  for (const z of zamowienia) {
    if (!OTWARTE.includes(z.status)) return `Zamówienie #${z.id} jest ${(STATUSY[z.status] || z.status).toLowerCase()}`;
    if (z.zrodlo === 'hala') return `#${z.id} to przerzut z hali — łączy się tylko zamówienia sklepu`;
    if (z.status === 'w_zbiorce' && z.zbiera && z.zbiera !== kto) return `Zamówienie #${z.id} zbiera ${z.zbiera} — najpierw je przejmij`;
  }
  if (new Set(zamowienia.map((z) => z.mag_cel)).size > 1) return 'Zamówienia jadą do różnych magazynów';
  return null;
}

// Pozycje po scaleniu (jedna na towar): ilosc = suma, brak tylko gdy kazda laczona pozycja byla brakiem
// (inaczej druga lista mogla liczyc na towar, ktorego pierwsza nie znalazla - niech magazynier sprawdzi).
// → [{ artykul_gt_id, ilosc, brak, ids: [id pozycji] }] w kolejnosci pierwszego wystapienia.
function scalPozycje(pozycje) {
  const mapa = new Map();
  for (const p of pozycje) {
    const k = String(p.artykul_gt_id);
    const s = mapa.get(k);
    if (!s) mapa.set(k, { artykul_gt_id: k, ilosc: Number(p.ilosc), brak: !!p.brak, ids: [p.id] });
    else { s.ilosc += Number(p.ilosc); s.brak = s.brak && !!p.brak; s.ids.push(p.id); }
  }
  return [...mapa.values()];
}

// Gotowe do wysylki = kazda pozycja zebrana albo zamknieta brakiem. Wysylka "na niepelnym"
// tez jest mozliwa (front pyta), wtedy reszta konczy jako brak.
function podsumujZbiorke(pozycje, pobrania) {
  let zebrane = 0, otwarte = 0, szt = 0, sztZam = 0;
  for (const p of pozycje) {
    const s = stanPozycji(p, pobrania);
    szt += s.zebrano;
    sztZam += Number(p.ilosc);
    if (s.status === 'zebrane' || p.brak) zebrane++; else otwarte++;
  }
  return { pozycji: pozycje.length, zamkniete: zebrane, otwarte, szt_zebrane: szt, szt_zamowione: sztZam, gotowe: otwarte === 0 };
}

// Kolejnosc chodzenia po hali: K4 po kodzie z numerami jak w regale, na koncu to, czego ani WMS,
// ani pole GT nie umie wskazac. `miejsce` = { magazyn, kod } najlepszego zrodla.
const KOLEJNOSC_MAG = { K4: 0, K4G: 1 };
function porownajZbiorke(a, b) {
  const ma = a.miejsce, mb = b.miejsce;
  if (!ma && !mb) return porownajNazwy(a, b);
  if (!ma) return 1;
  if (!mb) return -1;
  return ((KOLEJNOSC_MAG[ma.magazyn] ?? 9) - (KOLEJNOSC_MAG[mb.magazyn] ?? 9))
    || String(ma.kod || '~').localeCompare(String(mb.kod || '~'), 'pl', { numeric: true })
    || porownajNazwy(a, b);
}

// Walidacja pobran jednego towaru wzgledem aktualnych zrodel (services/przerzuty.js: zrodlaTowaru).
// pobrania: [{ klucz, magazyn, ilosc }]; zrodla: [{ klucz, ilosc }]; dostepne: { K4: n }
// (stan GT - rezerwacja, zasada 6). Zwraca liste komunikatow - pusta = mozna.
//  - z jednego zrodla nie wezmiesz wiecej, niz w nim jest (polka WMS / dokument / pula),
//  - z magazynu nie wyprowadzisz wiecej niz stan GT - rezerwacja (inaczej Sfera odrzuci MM
//    i ruch zawisnie w kolejce - zasada 6).
function sprawdzPobrania(pobrania, zrodla, dostepne) {
  const bledy = [];
  const wgKlucza = new Map(), wgMag = new Map();
  for (const b of pobrania) {
    const n = Number(b.ilosc);
    if (!Number.isInteger(n) || n <= 0) { bledy.push(`Ilość musi być liczbą całkowitą > 0 (${b.ilosc})`); continue; }
    wgKlucza.set(b.klucz, (wgKlucza.get(b.klucz) || 0) + n);
    wgMag.set(b.magazyn, (wgMag.get(b.magazyn) || 0) + n);
  }
  const mapaZrodel = new Map(zrodla.map((z) => [z.klucz, z]));
  for (const [klucz, ile] of wgKlucza) {
    const z = mapaZrodel.get(klucz);
    if (!z) { bledy.push(`Źródła ${klucz} już nie ma — wybierz inne miejsce`); continue; }
    if (ile > z.ilosc) bledy.push(`${z.etykieta || klucz}: jest ${z.ilosc} szt., pobrano ${ile}`);
  }
  for (const [mag, ile] of wgMag) {
    const d = Math.max(Number(dostepne?.[mag]) || 0, 0);
    if (ile > d) bledy.push(`${mag}: wg Subiekta można wydać najwyżej ${d} szt. (stan − rezerwacje), pobrano ${ile}`);
  }
  return bledy;
}

// Grupa MM: wszystkie ruchy jednego zamowienia ida JEDNYM dokumentem K4 -> MAG (magazyn w kluczu,
// bo dokument MM ma jeden magazyn nadawczy). Tekst trafia do klucza
// w Uwagach ('WMS-RUCH:PRZ12-K4'), wiec musi byc staly i bez znakow specjalnych LIKE.
function grupaMM(przerzutId, magazyn) {
  return `PRZ${Number(przerzutId)}-${String(magazyn).toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
}

module.exports = {
  grupaMM, POZIOM_DETALICZNA, ROLE_CENY, potrzebaPrzywozki, grupaPrzywozki, PREFIKS_PRZYWOZKI,
  STATUSY, OTWARTE, WIDOKI, NOWOSCI_DNI, NOWY_TOWAR_DNI, HIT_MIN_SZT,
  zlozTekst, pasujeDoFrazy, dniMiedzy, propozycja, wWidoku, filtrujKatalog,
  stanPozycji, podsumujZbiorke, porownajZbiorke, sprawdzPobrania, sprawdzPolaczenie, scalPozycje, LACZ_MAX,
};
