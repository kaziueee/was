'use strict';

// Czysta logika wystawiania ofert (bez API, SQLite i GT — testy w test/wystawianie-model.test.js). Wysyłka:
// pricing/wystawianie.js, ekran: routes/ceny-wystawianie.js.
//
// Zasady (lekcje z ręcznych wystawień eMAG RO 28–29.10.2026):
//   - zawsze EAN + wymiary + waga (zasada usera 2026-10-30) — bez nich pozycja jest zablokowana, nie „wystawiona byle jak”;
//   - wagi z GT historycznie mają mieszane jednostki (całkowite = gramy, z przecinkiem = kg) — nie zgadujemy:
//     waga bez części ułamkowej blokuje pozycję do poprawy w Parametrach;
//   - cena startowa = minimum pasa wg strategii towaru; niżej tylko z potwierdzeniem.

// Na których rynkach wystawianie jest WŁĄCZONE. Każdy rynek najpierw przechodzi test jednej oferty (kształt zapytania
// potwierdzony empirycznie — zasada „nie zgaduj, sprawdzaj”), dopiero potem trafia tutaj. Pozostałe rynki ekran
// pokazuje (katalog się skanuje), ale przycisk wystawienia jest wyłączony z tym powodem.
const RYNKI_WYSTAWIANIA = {
  'emag:RO': { gotowe: true },
  'emag:HU': { gotowe: false, powod: 'eMAG HU — czeka na test pierwszej oferty' },
  'emag:BG': { gotowe: false, powod: 'eMAG BG — czeka na test pierwszej oferty' },
  'kaufland:DE': { gotowe: true },  // test 09.11: HASA9305 → unit 393788672871, live po ~10 min „compliance_review”
  'empik:PL': { gotowe: true },     // test 30.10: MGA592822 import 268622431 → oferta 251330550 aktywna, klasa 2
  // Amazon: test 30.10 HWHHBL96-JBL02 (B0DMWGSC2L) skryptem — BUYABLE na 6 rynkach; z ekranu włączone 2026-11-01 do testów.
  ...Object.fromEntries(['DE', 'FR', 'IT', 'ES', 'NL', 'PL'].map((r) => [`amazon:${r}`, { gotowe: true }])),
};
const gotowyRynek = (platforma, rynek) => {
  const r = RYNKI_WYSTAWIANIA[`${platforma}:${rynek}`];
  if (r) return r;
  return { gotowe: false, powod: 'rynek nieobsługiwany' };
};

// eMAG: stawka VAT podstawowa na każdym rynku (pricing/emag.js KRAJE — vat/read).
const EMAG_VAT = { RO: { id: 9, stawka: 0.21 }, HU: { id: 1, stawka: 0.27 }, BG: { id: 6, stawka: 0.2 } };
// Pierwsze id oferty eMAG nadawane przez WMS (vendor_ext_id; ręczne testy 28.10 zajęły 9000001–9000007).
const EMAG_ID_START = 9000010;
// Stałe oferty eMAG (jak 4 oferty testowe i reszta konta): realizacja 1 dzień, dostawa od dostawcy 14 dni, bez gwarancji.
const EMAG_STALE = { handling_time: 1, supply_lead_time: 14, warranty: 0 };
// Zakres min/max zapisywany NA OFERCIE w eMAG (eMAG odrzuci każdą cenę spoza niego, także automatu). Szeroko, żeby
// nie blokował repricera: od 90% minimum pasa do 2,5× ceny startowej (nie mniej niż maksimum pasa).
const EMAG_ZAKRES = { minUlamek: 0.9, maxMnoznik: 2.5 };
// Empik (Mirakl) import ofert OF01: stan „11” = nowy (jak wszystkie nasze oferty), realizacja 1 dzień.
// Klasa logistyczna decyduje o metodach i cenie dostawy: nasze oferty mają „2” (średnie, wszystkie metody; próbka
// 45 ofert 30.10), „3” (bardzo duże, tylko kurier) ma towar, który nie wchodzi do paczkomatu — XSH36830.
// Reguła WMS: nie mieści się w paczkomacie C (64×41×38 cm, ≤ 25 kg) → 3, inaczej 2. Klasy 1 nie używamy.
const EMPIK_STALE = { stan: '11', realizacja: 1 };
const PACZKOMAT_C = { wymiary: [64, 41, 38], kg: 25 };

// Ile pozycji naraz z ekranu (każda to 2 zapytania do eMAG + sprawdzenie id).
const MAX_NA_RAZ = 50;

const zaokr = (x) => Math.round(x * 100) / 100;
const n4 = (x) => Math.round(x * 10000) / 10000;
const kwota = (x) => Number(x).toFixed(2).replace('.', ',');

// Cena brutto → netto z 4 miejscami, która po × (1 + VAT) daje DOKŁADNIE tę cenę brutto (tak liczy strona eMAG;
// ta sama metoda co pricing/emag.js zmianaCeny). null = nie da się.
function nettoZBrutto(brutto, stawka) {
  const c = zaokr(Number(brutto));
  if (!(c > 0) || !(stawka >= 0)) return null;
  return [0, 0.0001, -0.0001].map((d) => n4(c / (1 + stawka) + d)).find((x) => zaokr(x * (1 + stawka)) === c) ?? null;
}

// Waga z GT (pwd_Tekst06) → gramy. Tylko zapis z częścią ułamkową jest jednoznacznie w kg („0,874”, „1.31”).
// Liczba całkowita to historycznie gramy ALBO kg — nie zgadujemy (CLAUDE.md „Parametry produktu”).
function wagaGramy(tekst) {
  const s = String(tekst ?? '').trim().replace(',', '.');
  if (!s) return { blad: 'brak wagi w GT — uzupełnij w Parametrach' };
  if (!/^\d+(\.\d+)?$/.test(s)) return { blad: `waga w GT nie jest liczbą („${tekst}”)` };
  if (!s.includes('.')) return { blad: `waga w GT „${tekst}” bez przecinka — nie wiadomo, czy gramy, czy kg; popraw w Parametrach (kg)` };
  const g = Math.round(Number(s) * 1000);
  if (g < 1) return { blad: `waga w GT ${tekst} kg to mniej niż 1 g — popraw w Parametrach` };
  if (g > 500000) return { blad: `waga w GT ${tekst} kg nierealna — popraw w Parametrach` };
  return { g };
}

// Wymiary z GT (services/gt-atrybuty.js rozbierzWymiary: cm) → mm dla eMAG measurements/save.
function wymiaryMm(r) {
  if (!r || ![r.dlugosc, r.szerokosc, r.wysokosc].every((x) => Number(x) > 0)) return { blad: 'brak wymiarów w GT — uzupełnij w Parametrach' };
  return { length: Math.round(r.dlugosc * 10), width: Math.round(r.szerokosc * 10), height: Math.round(r.wysokosc * 10) };
}

// Pozycja do wystawienia: { platforma, rynek, tw_id, sku, ean, cena (brutto), ilosc, katalog, waga, wymiary, pas }
// → { blokady: [tekst], brakuje: [{pole, tekst}], ostrzezenia: [{kod, tekst}] }.
//   brakuje  = dane towaru do uzupełnienia w GT (EAN, waga, wymiary) — pozycja ZOSTAJE na liście z komunikatem „dane do
//              uzupełnienia” (decyzja usera 2026-10-30: nie ukrywać), ale wystawić się jej nie da;
//   blokady  = pozostałe powody, dla których nie wyślemy wcale (rynek bez testu, brak produktu, marka, stan, cena);
//   ostrzezenia = wymaga potwierdzenia.
// Warunek wejścia na KAŻDY rynek (zasada usera 2026-11-17): towar ma w Subiekcie „sprzedaż w sklepie internetowym”
// (`tw_SklepInternet = 1`) i cenę internetową (poziom 3, brutto) > 0. Bez flagi BaseLinker/Sellasist nie dostają stanu,
// a oferta bez stanu jest od razu wyłączana: 17.11 siedem świeżych ofert Allegro poszło w ENDED po kilku minutach
// (Allegro: `endedBy: USER` — integracja działa jako konto). `sklep` i `cena3` dokleja trasa z GT; brak danych =
// blokada (fail-closed: pozycja bez sprawdzonej flagi nie wychodzi).
// Z cen liczy się tylko poziom 3 („Specjalna” = cena sklepu, potwierdzone z feedu). Detaliczna (poziom 1) i poziomy
// walutowe mogą być zero (decyzja usera 2026-11-18).
const BEZ_FLAGI_SKLEPU = 'brak oznaczenia „sklep internetowy” w Subiekcie — towar nie dostanie stanu, oferta zostanie wyłączona';
const BEZ_CENY_3 = { pole: 'cena internetowa', tekst: 'cena internetowa (poziom 3) w Subiekcie = 0 — sklep i BaseLinker nie dostaną ceny; uzupełnij w Subiekcie' };

function ocenPozycje(p) {
  const blokady = [], brakuje = [], ostrzezenia = [];
  const r = gotowyRynek(p.platforma, p.rynek);
  if (!r.gotowe) blokady.push(r.powod);
  if (p.sklep !== true) blokady.push(BEZ_FLAGI_SKLEPU);
  if (!(Number(p.cena3) > 0)) brakuje.push(BEZ_CENY_3);
  if (!p.ean) brakuje.push({ pole: 'EAN', tekst: 'brak poprawnego EAN-u w GT' });
  if (!p.katalog?.produkt_id) blokady.push('brak produktu na rynku');
  if (p.platforma === 'emag' && !(p.katalog?.nazwa && p.katalog?.marka && p.katalog?.kategoria_id)) blokady.push('katalog eMAG bez nazwy / marki / kategorii — odśwież skan');
  if (p.platforma === 'amazon' && !p.katalog?.kategoria_id) blokady.push('katalog Amazon bez productType — odśwież towar (↻)');
  if (p.katalog?.ograniczenie) blokady.push(p.katalog.ograniczenie);
  const w = wagaGramy(p.waga); if (w.blad) brakuje.push({ pole: 'waga', tekst: w.blad });
  const m = wymiaryMm(p.wymiary); if (m.blad) brakuje.push({ pole: 'wymiary', tekst: m.blad });
  if (!(Number(p.ilosc) > 0)) blokady.push('brak stanu dostępnego');
  if (!(Number(p.cena) > 0)) blokady.push('brak ceny');
  else if (!p.pas?.min) ostrzezenia.push({ kod: 'bez_pasa', tekst: 'kalkulator nie policzył minimum — automat nie poprowadzi ceny, dopóki nie będzie pasa' });
  else if (p.cena < p.pas.min - 0.005) ostrzezenia.push({ kod: 'pod_minimum', tekst: `cena ${kwota(p.cena)} poniżej minimum ${kwota(p.pas.min)}` });
  return { blokady, brakuje, ostrzezenia };
}
// Wszystko, co zatrzymuje wysyłkę — braki danych i blokady razem (backend nie wyśle pozycji z czymkolwiek z tego).
const powodyBlokady = (o) => [...o.blokady, ...(o.brakuje || []).map((b) => b.tekst)];

// eMAG product_offer/save przy dopięciu do istniejącego PNK. Wymaga name/brand/category_id z katalogu (inaczej
// „Product name should not be empty”); `ean` ZAWSZE w treści — pełny save bez niego kasuje EAN oferty.
function ofertaEmag(p, id) {
  const vat = EMAG_VAT[p.rynek];
  if (!vat) return { blad: `eMAG ${p.rynek}: nieznana stawka VAT` };
  const netto = nettoZBrutto(p.cena, vat.stawka);
  if (netto == null) return { blad: `nie da się wyrazić ${p.cena} brutto ceną netto z 4 miejscami` };
  const minBrutto = zaokr(Math.min(p.cena, (p.pas?.min || p.cena)) * EMAG_ZAKRES.minUlamek);
  const maxBrutto = zaokr(Math.max(p.cena * EMAG_ZAKRES.maxMnoznik, p.pas?.max || 0));
  return {
    oferta: {
      id, part_number_key: p.katalog.produkt_id, part_number: p.sku,
      name: p.katalog.nazwa, brand: p.katalog.marka, category_id: Number(p.katalog.kategoria_id),
      status: 1, sale_price: netto, vat_id: vat.id,
      min_sale_price: n4(minBrutto / (1 + vat.stawka)), max_sale_price: n4(maxBrutto / (1 + vat.stawka)),
      stock: [{ warehouse_id: 1, value: Math.floor(Number(p.ilosc)) }],
      handling_time: [{ warehouse_id: 1, value: EMAG_STALE.handling_time }],
      supply_lead_time: EMAG_STALE.supply_lead_time, warranty: EMAG_STALE.warranty,
      ean: [p.ean],
    },
    netto,
  };
}

// eMAG measurements/save: mm i g (waga ≥ 1 g). Po zapisie panel potrafi pokazywać puste „Volumetrie” (Furby 29.10) —
// stąd pozycja w historii ma przypomnienie, żeby sprawdzić.
function wymiaryEmag(p, id) {
  const w = wagaGramy(p.waga), m = wymiaryMm(p.wymiary);
  if (w.blad || m.blad) return { blad: w.blad || m.blad };
  return { pomiar: { id, ...m, weight: w.g } };
}

// Amazon Listings Items PUT przy dopięciu do istniejącego ASIN-u (`LISTING_OFFER_ONLY` — kartę ma ASIN, my dodajemy
// samą ofertę). Kształt sprawdzony 30.10 na HWHHBL96-JBL02 (6 rynków BUYABLE). productType z katalogu (Catalog Items
// `productTypes`), grupa wysyłki z naszej istniejącej oferty na tym rynku. Cena BRUTTO w walucie rynku.
function ofertaAmazon(p, { marketplaceId, waluta, grupaWysylki }) {
  if (!p.katalog?.produkt_id) return { blad: 'brak ASIN w katalogu' };
  if (!p.katalog?.kategoria_id) return { blad: 'brak productType w katalogu — odśwież towar (↻)' };
  if (!grupaWysylki) return { blad: `Amazon ${p.rynek}: nie znaleziono grupy wysyłki (brak naszej aktywnej oferty na tym rynku)` };
  const cena = zaokr(Number(p.cena));
  if (!(cena > 0)) return { blad: `niepoprawna cena: ${p.cena}` };
  const ilosc = Math.floor(Number(p.ilosc));
  if (!(ilosc > 0)) return { blad: 'brak stanu do wystawienia' };
  const mp = (value) => [{ value, marketplace_id: marketplaceId }];
  return {
    body: {
      productType: p.katalog.kategoria_id, requirements: 'LISTING_OFFER_ONLY',
      attributes: {
        condition_type: mp('new_new'),
        merchant_suggested_asin: mp(p.katalog.produkt_id),
        merchant_shipping_group: mp(grupaWysylki),
        fulfillment_availability: [{ fulfillment_channel_code: 'DEFAULT', quantity: ilosc }],
        purchasable_offer: [{ currency: waluta, audience: 'ALL', our_price: [{ schedule: [{ value_with_tax: cena }] }], marketplace_id: marketplaceId }],
      },
    },
  };
}
// Kaufland POST /units?storefront=… — oferta do istniejącego produktu po EAN-ie (kartę ma Kaufland, wymiarów i wagi
// unit nie przyjmuje). Ceny w CENTACH waluty storefrontu, brutto. `minimum_price` = cena, jak na KAŻDEJ naszej ofercie
// (pomiar 09.11: 1058/1058) — niższe minimum włącza Smart Pricing Kauflandu, który ciągnąłby cenę razem z repricerem.
// Grupa wysyłki i magazyn z naszych istniejących ofert (68774 „Kurier DHL” 4,99 € i 51330 na 1057/1058), realizacja 1 dzień.
const KAUFLAND_STALE = { handling_time: 1, condition: 'NEW' };
function ofertaKaufland(p, { grupaWysylki, magazyn }) {
  if (!p.ean) return { blad: 'brak EAN-u' };
  if (!p.katalog?.produkt_id) return { blad: 'brak produktu Kaufland w katalogu' };
  if (!grupaWysylki || !magazyn) return { blad: `Kaufland ${p.rynek}: nie znaleziono grupy wysyłki / magazynu z naszych ofert` };
  const centy = Math.round(Number(p.cena) * 100);
  if (!(centy > 0)) return { blad: `niepoprawna cena: ${p.cena}` };
  const ilosc = Math.floor(Number(p.ilosc));
  if (!(ilosc > 0)) return { blad: 'brak stanu do wystawienia' };
  return {
    body: {
      ean: String(p.ean), id_offer: String(p.sku), condition: KAUFLAND_STALE.condition,
      listing_price: centy, minimum_price: centy, amount: ilosc, handling_time: KAUFLAND_STALE.handling_time,
      id_shipping_group: Number(grupaWysylki), id_warehouse: Number(magazyn),
    },
  };
}

// Odpowiedź Listings PUT → błędy, które blokują ofertę (severity ERROR); ostrzeżenia (np. EPR w ES) idą do opisu.
function problemyAmazon(odp) {
  const issues = Array.isArray(odp?.issues) ? odp.issues : [];
  const tekst = (i) => `${i.code ? i.code + ': ' : ''}${i.message || ''}`.trim();
  return { bledy: issues.filter((i) => i.severity === 'ERROR').map(tekst), ostrzezenia: issues.filter((i) => i.severity !== 'ERROR').map(tekst) };
}

function klasaLogistycznaEmpik(wymiary, gramy) {
  const w = [wymiary?.dlugosc, wymiary?.szerokosc, wymiary?.wysokosc].map(Number).sort((a, b) => b - a);
  const c = [...PACZKOMAT_C.wymiary].sort((a, b) => b - a);
  const miesci = w.every((x, i) => x > 0 && x <= c[i]) && Number(gramy) <= PACZKOMAT_C.kg * 1000;
  return miesci ? '2' : '3';
}

// Wiersz pliku OF01. Produkt wskazujemy EAN-em (P31 potwierdził, że Empik zna go pod tym EAN-em), cena BRUTTO w zł.
// `update-delete` = update: dodaje albo aktualizuje TĘ ofertę; tryb importu zawsze NORMAL (REPLACE skasowałby
// wszystkie oferty spoza pliku — pricing/wystawianie.js).
function ofertaEmpik(p) {
  const w = wagaGramy(p.waga);
  if (w.blad) return { blad: w.blad };
  const cena = zaokr(Number(p.cena));
  if (!(cena > 0)) return { blad: `niepoprawna cena: ${p.cena}` };
  return {
    wiersz: {
      sku: p.sku, 'product-id': p.ean, 'product-id-type': 'EAN', price: cena.toFixed(2), quantity: Math.floor(Number(p.ilosc) || 0),
      state: EMPIK_STALE.stan, 'logistic-class': klasaLogistycznaEmpik(p.wymiary, w.g), 'leadtime-to-ship': EMPIK_STALE.realizacja,
      'update-delete': 'update',
    },
  };
}
const KOLUMNY_EMPIK = ['sku', 'product-id', 'product-id-type', 'price', 'quantity', 'state', 'logistic-class', 'leadtime-to-ship', 'update-delete'];
const csvPole = (v) => `"${String(v).replace(/"/g, '""')}"`;
const plikOfertEmpik = (wiersze) => [KOLUMNY_EMPIK.map(csvPole).join(';'), ...wiersze.map((w) => KOLUMNY_EMPIK.map((k) => csvPole(w[k])).join(';'))].join('\n') + '\n';

// Raport błędów importu OF03: CSV z kolumnami pliku + „error-line” / „error-message”. → Map(SKU wielkimi → treść).
function bledyImportuEmpik(tekst) {
  const linie = String(tekst || '').split(/\r?\n/).filter((l) => l.trim());
  if (linie.length < 2) return new Map();
  const pola = (l) => (l.match(/("([^"]|"")*"|[^;]*)(;|$)/g) || []).map((x) => x.replace(/;$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
  const nag = pola(linie[0]).map((x) => x.trim().toLowerCase());
  const iSku = nag.indexOf('sku'), iBlad = nag.findIndex((x) => x === 'error-message' || x === 'errors' || x === 'error');
  const mapa = new Map();
  for (const l of linie.slice(1)) {
    const p = pola(l);
    if (iSku >= 0 && p[iSku]) mapa.set(p[iSku].trim().toUpperCase(), (iBlad >= 0 ? p[iBlad] : l).trim() || 'błąd bez opisu');
  }
  return mapa;
}

// Stan do wystawienia = dostępny (Razem − rezerwacje na tych samych magazynach), jak na ekranach analizy sprzedaży.
// stany = wpis z services/gt-produkty.js pobierzStanyGt ({ K4: {ilosc, rezerwacja}, … }), magazyny = MAGAZYNY_RAZEM.
function stanDostepny(stany, magazyny) {
  if (!stany) return null;
  return magazyny.reduce((s, kod) => s + Math.max(0, (Number(stany[kod]?.ilosc) || 0) - (Number(stany[kod]?.rezerwacja) || 0)), 0);
}

// Która oferta z `oferty` to ta wystawiona (wpis `wystawienia`) — dla dopnijWystawione. Kandydaci: oferty tej samej
// platformy i rynku, które mają id platformy wpisu albo jego SKU. Allegro: WYŁĄCZNIE po id oferty (`oferty.asin`).
// Drugą ofertę tego samego SKU na koncie (druga karta produktu) sync zapisuje jako `SKU/<id>`, więc łączenie po SKU
// trafiało w STARĄ ofertę, zanim sync zobaczył nową: włączało jej automat, a nowa zostawała bez (04.12: LPS
// 19185213097, GHL40, JFM93). Pozostałe rynki: najpierw po id, potem po SKU — ale tylko gdy SKU wskazuje jedną ofertę;
// niejednoznaczne = null (lepiej nie włączyć automatu, niż włączyć go na cudzej ofercie).
function ofertaWystawienia(w, kandydaci) {
  const id = w.id_platformy != null ? String(w.id_platformy) : null;
  const tego = kandydaci.filter((o) => o.platforma === w.platforma && o.rynek === w.rynek);
  const poId = id ? tego.filter((o) => o.asin != null && String(o.asin) === id) : [];
  if (poId.length === 1) return poId[0];
  if (w.platforma === 'allegro' || poId.length > 1) return null;
  const sku = String(w.sku || '').toUpperCase();
  const poSku = sku ? tego.filter((o) => String(o.sku || '').toUpperCase() === sku) : [];
  return poSku.length === 1 ? poSku[0] : null;
}

module.exports = {
  RYNKI_WYSTAWIANIA, gotowyRynek, EMAG_VAT, EMAG_ID_START, EMAG_STALE, EMAG_ZAKRES, EMPIK_STALE, MAX_NA_RAZ,
  BEZ_FLAGI_SKLEPU, BEZ_CENY_3, nettoZBrutto, wagaGramy, wymiaryMm, ocenPozycje, powodyBlokady, ofertaEmag, wymiaryEmag, stanDostepny,
  klasaLogistycznaEmpik, ofertaEmpik, plikOfertEmpik, bledyImportuEmpik, ofertaAmazon, problemyAmazon,
  KAUFLAND_STALE, ofertaKaufland, ofertaWystawienia,
};
