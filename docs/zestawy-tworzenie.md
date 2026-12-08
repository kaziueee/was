# Tworzenie zestawów (kompletów) — przepis

Status: **2026-11-18 — zapis przez Sferę przetestowany na Z_KAJTEK** (3 komplety testowe `TESTKOMPLETWMS1..3`). Narzędzie: endpoint mostu `POST /api/komplet` (na produkcji od 18.11) + `scripts/zestaw-zaloz.js`. Produkcja: **SPIN20148931Z2 założony 2026-11-18 (tw_Id 96720)**.
Zakres (decyzja usera 2026-11-18): **cały ciąg** — komplet w Subiekcie GT → karta w sklepie poszukiwaczefrajdy.pl → oferty na platformach.

## 1. Jak wyglądają dziś komplety w GT (pomiar OKITRADE 2026-11-18)

- **1415 kompletów** (`tw_Rodzaj = 8`, nieusunięte), z czego **1344** z flagą „do sklepu internetowego” (`tw_SklepInternet = 1`).
- **Symbol** = symbol głównego składnika + `Z<n>`: `NERG1132Z1`…`Z4`, `HASF9703-G1698Z1`, `MOJ84486Z1`. Wyjątki: `NERG1132Z1Z2` (wariant wariantu), `KKZC2`.
- **Nazwa** = główny składnik + „+ dodatki” (`Nerf Fortnite Frenz 4 Ever + cele opaska strzałki`) albo „x N” dla wielopaków (`Minecraft saszetka figurka niespodzianka x5`). Limit `tw_Nazwa` w GT jest krótki (nazwy ucięte na ~50 znakach), pełna nazwa żyje w sklepie.
- **EAN własny z puli `5900805…`** (prefiks GS1 firmy). Ma go 147 kompletów i ~240 innych towarów (warianty, np. `MAGI36884G`). Numery idą po kolei: ostatni `5900805605088`, wolne m.in. `…5071`, `…5095`, `…5101`. **Jak pula jest prowadzona (rejestr w MojeGS1? arkusz?), trzeba potwierdzić u usera** — luka `…5071` sugeruje, że numer bywa rezerwowany poza GT.
- **Skład** w `tw_Komplet` (`kpl_IdKomplet`, `kpl_IdSkladnik`, `kpl_Liczba`, klucz `kpl_Id` z licznika `ins_ident` `tw_Komplet`). Wielopak = jeden wiersz z `kpl_Liczba = 5`.
- **Ceny** (`tw_Cena`) — komplet ma własne ceny na wszystkich poziomach, jak zwykły towar:
  | poziom | waluta | znaczenie (z danych) | NERG1132Z4 |
  |---|---|---|---|
  | 0 | PLN | cena zakupu = **suma składników × ilość** (42,25 = 39 + 3×0,47 + 1,11 + 0,73) — do potwierdzenia, czy GT liczy ją sam | 42,25 netto |
  | 1 | PLN | detal | 104,99 brutto |
  | 2 | RON | eMAG | 169,99 brutto |
  | 3 | PLN | internet (sklep) | 104,99 brutto |
  | 4 | EUR | ? | 11,96 brutto |
  | 5 | EUR | Hurt (do Sellasist Hurt_PLN) | 13,53 netto |
- **Pola własne** (`pw_Dane`) i `tw_Pole1`/`tw_Pole8` są **kopią głównego składnika**: wymiary, waga, op. zbiorcze (NERG1132Z4 ma wymiary samej wyrzutni `36x32x7`, choć w zestawie są jeszcze 3 paczki strzałek, opaska i cele), adresy półek składnika. WMS i tak traktuje komplet jako `ZEST` (bez lokalizacji), więc adresy w polach to notatka człowieka.
- **Stan** kompletu w GT prawie zawsze 0 — montuje go „Automatyczna Kompletacja” (RW składników + PW kompletu) przy sprzedaży. Ile kompletów da się złożyć, liczy WMS w `services/gt-zestawy.js` (`doZlozeniaMapa`).

## 2. Zapis do GT: przez Sferę, nie SQL-em

**Wniosek: komplet zakładamy przez Sferę (most C#).** SQL odpada:
- `tw__Towar` ma **13 triggerów** (m.in. `tr_TwTowar_Inserting`, `thw_tr_towar_insert`, `tr_tw__Towar_Synch_insert`, `s2s_AktualizacjaProduktu`, `TRI_InsSearch_tw__Towar`) — synchronizacje do systemów zewnętrznych, wyszukiwarka, historia zmian. Ręczny INSERT nie odtworzy tego, co robi Subiekt przy zapisie towaru (wiersze `tw_Cena`, `tw_Stan` per magazyn, indeks wyszukiwania).
- Klucze `tw__Towar`, `tw_Cena`, `tw_Komplet`, `tw_KodKreskowy`, `pw_Dane` nadaje `spIdentyfikator` / `ins_ident` — ominięcie licznika już raz zepsuło zapis pól własnych (incydent `pw_Dane` 2026-07-20).

**Sfera ma wszystko, czego trzeba** (dokumentacja `gta.chm` z `C:\Program Files (x86)\InsERT\InsERT GT\Pomoc\`):

| Krok | Sfera |
|---|---|
| nowy komplet | `Subiekt.TowaryManager.DodajKomplet()` (od GT 1.12) |
| symbol, nazwa, grupa | `Towar.Symbol`, `.Nazwa`, `.GrupaId` |
| skład | `Towar.Skladniki.Dodaj(tw_Id składnika)` → `TwSkladnik.Ilosc = n` |
| EAN | `Towar.KodyKreskowe.Podstawowy = "5900805…"` |
| ceny | `Towar.Ceny.Element(i).Brutto` / `.Netto` (ustawienie przelicza netto/marżę jak ręcznie w Subiekcie) |
| flaga sklepu | `Towar.DoSklepuInternetowego = True` |
| pola własne | `Towar.PoleWlasne("Wymiary") = "36x32x7"` (zapis do `pw_Dane` przez Sferę — licznik `pwd_Id` obsługuje Sfera) |
| zapis | `Towar.Zapisz()`, potem `Zamknij()` |

## 3. Test na Z_KAJTEK (2026-11-18)

Druga instancja mostu (`C:\Users\Adm\most-komplet`, zadanie `WMS-Most-Test-Komplet`, `127.0.0.1:5001`, baza Z_KAJTEK) obok produkcyjnego — **licencja Sfery pozwala na dwie sesje naraz**.

- **Mapowanie cen**: `Ceny.Element(i)` = poziom `i` w `tw_Cena`: 1 Detaliczna PLN · 2 Emag_RO RON · 3 **Specjalna PLN (sklep)** · 4 EUR · 5 Hurt EUR. Ustalone trybem *podgląd* (komplet budowany w pamięci Subiekta i zamykany bez `Zapisz` — liczniki GT nie drgnęły).
- **Zapis**: `tw__Towar` (rodzaj 8, `szt.`, VAT 23 % domyślnie), `tw_Komplet` (wiersz na składnik, `kpl_Liczba`), `tw_Cena`, `tw_Stan` na wszystkich 9 magazynach (0), EAN w `tw_PodstKodKresk`, pola własne w `pw_Dane`. **Wszystkie klucze z `ins_ident`** (licznik podbity równo z wierszami: `tw__Towar` 93696→93697, `tw_Komplet` +2, `pw_Dane` +1).
- **Cena zakupu (poziom 0) Sfera sama NIE liczy** (pierwszy test: 0, marża 100 %). Dlatego most ustawia `CenaKartotekowa` = suma kosztów składników × ilość **przed** cenami sprzedaży (na nowym towarze `CenaKartotekowa` przelicza poziomy wg narzutów — ceny z żądania kładziemy na wierzch). Drugi test: 2,95 zł, ceny sprzedaży bez zmian, marża policzona.
- **Zajęty EAN** Sfera odrzuca sama (`0x800411EF` „Wartość musi być unikalna”), bez zapisu — most zwraca odmowę biznesową (409). Skrypt sprawdza EAN, symbol i składniki wcześniej, w SQL.

## 3a. Jak założyć zestaw

1. Wolny EAN z puli: arkusz **„eany GS1”**, zakładka **Kajtek+** (kolumna C = GTIN, H = nazwa, **J = symbol**; A zostaje pusta) — wpisać nazwę (H) i symbol (J) w pierwszym wierszu z wolnym GTIN-em (rezerwacja, zasada usera 2026-11-19: symbol zawsze w J).
2. Plik zestawu (przykład niżej), `node scripts/zestaw-zaloz.js zestaw.json --baza <baza> --most <url>` → walidacja + podgląd w Sferze; potem to samo z `--zapisz`.
3. `--baza` musi być bazą, do której wpięty jest most (walidacja idzie SQL-em, zapis Sferą). Most słucha tylko na `127.0.0.1` SRV — z Maca przez tunel `ssh -L 15001:127.0.0.1:5001 Adm@<SRV>`.

```json
{ "symbol": "SPIN20148931Z2", "nazwa": "Psi Patrol Rubble z buldożerem + Marshall z wozem",
  "ean": "5900805605095",
  "skladniki": [{ "symbol": "SPIN20148931", "ilosc": 1 }, { "symbol": "SPIN20148929", "ilosc": 1 }],
  "ceny": [{ "poziom": 1, "brutto": 119.98 }, { "poziom": 2, "brutto": 172.98 }, { "poziom": 3, "brutto": 89.99 },
           { "poziom": 4, "brutto": 11.82 }, { "poziom": 5, "netto": 13.00 }],
  "pola_wlasne": { "Wymiary": "42x22x8" } }
```

Reguły (decyzje usera 2026-11-18):
- **Ceny:** sklep (poz. 3) ustalany ręcznie (tu ok. 5 % taniej niż osobno), pozostałe poziomy = suma składników. Koszt (poz. 0) liczy skrypt.
- **Wymiary** podaje człowiek: paczka ze składników **rozłożonych na płasko** (dwa pudełka 22x21x8 obok siebie → 42x22x8).
- **Ze składników (suma × ilość) liczy skrypt**, ręcznie wpisana wartość musi się zgadzać z sumą: „Waga produktu” (wymagana) i „Waga opakowania Karton / Tworzywa / Zbiorcze” (wszystkie składniki puste = pole puste; część pusta = błąd, bo suma byłaby zaniżona). Wagi przyjmujemy tylko jako `0` albo kg z przecinkiem — liczba całkowita (historycznie gramy) blokuje, do poprawy w GT.
- **Baterie** (`ilość;typ;T/N`, w GT też `3 x LR44 - T`): suma po typie (Furby 2 × 3 LR44 → `6;LR44;T`); różne typy albo T z N → wpisać ręcznie w `pola_wlasne`.
- **„Ilość w opakowaniu zbiorczym”** zestawu zostaje **pusta** (zestaw nie ma kartonu zbiorczego; WMS czyta puste jako „potrzebny karton wysyłkowy”).
- Pola czytane po **nazwie** z `pw_Pole` (numer `pwd_TekstNN` różni się między bazami). Grupa = grupa pierwszego składnika.
- **Lokalizacja (`tw_Pole1` / `tw_Pole8`) = kopia z pierwszego składnika** (zasada usera 2026-11-22: „żeby dodał się do Base, musi mieć lokalizację”). Tak mają zestawy zakładane ręcznie (SPIN20148931Z1, MAGI04555Z1, HASF9703-G1779Z1, CHIHW2Z1…); zestawy z 18–19.11 miały puste pola i nie trafiły do BaseLinkera. Zapis SQL-em jak w `gt-fields.js` (UPDATE istniejącego wiersza, bez nowych id), dopisek stref zdejmujemy (`bezAdnotacjiStref`). WMS i tak traktuje komplet jako `ZEST` — tekst pola tylko pokazuje.

## 4. Sklep poszukiwaczefrajdy.pl

Karta zestawu = zwykła karta wg zasad z `docs/wystawianie-sklep.md` (worktree automate-product-listing), plus **dwie rzeczy specyficzne dla zestawu** (uwaga usera 2026-11-18):
- **`Product.IsSet` = zaznaczone** („produkt jest zestawem”),
- **`ProductsSet.Ids[]` = id kart składników w sklepie** (np. 36931 Rubble, 36930 Marshall). Karty składników muszą istnieć wcześniej.

Sklep pokazuje **stan kompletu** (karta 38122 `SPIN20148931Z1` ma 233 szt., choć w GT komplet ma 0) — liczy go BaseLinker ze składników po powiązaniu. Nowa karta zaczyna z ceną i stanem 0 (zasada 2).

**Wzór = najnowsza karta-zestaw z tej samej serii** (dla Psi Patrol: 38122 „…Rubble 20148931 + Tablet Psi Patrol 91608”). Bierzemy z niej kategorię, profil i cechy, a podmieniamy:
- nazwę, opis, cechę 151 „Symbol” (numery katalogowe obu składników po przecinku) i cechę 145 „Wymiary opakowania”,
- zestaw i składniki, kod, EAN, zdjęcia i kanały.

Formularz najprościej zbudować, serializując kartę-wzór (select bez wyboru pomijać).
- **Nazwa:** nazwa składnika 1 z numerem + „ + ” + nazwa składnika 2 bez „Psi Patrol Zestaw” z numerem — kończy się numerem katalogowym.
- **Galeria = 6 zdjęć** (zasada usera 2026-11-18, ograniczył tak galerię 38239):
  1. nowa miniatura — oba pojazdy z figurkami, jeden pod drugim, na białym kwadracie 1000×1000. **Na górze drugi pojazd (ten, który odróżnia zestaw), na dole wspólny składnik serii** (Rubble z buldożerem) — poprawka usera 2026-11-18, podmienione na 38239 i 38250–38255;
  2. po **2 zdjęcia każdego składnika**: pojazd z pieskiem w środku (ujęcie pod kątem) i pojazd obok figurki. Bierzemy je z kart składników po nazwie pliku, bez ponownego wgrywania;
  3. nowe zdjęcie z oboma pudełkami.
  Pojedynczych pudełek, ujęć z przodu, lifestyle'ów i choinek **nie dajemy**.
- **Pliki zdjęć sklepu:** `https://poszukiwaczefrajdy.pl/services/picasso/thumb/<nazwa>`.
- **Opis:** jak na kartach składników — **bez tabeli**: `<p><b>nazwa</b></p>`, 2 akapity `<p>` językiem korzyści, `<p><b>Wyjątkowe cechy produktu:</b></p><ul>…</ul>`, `<p><b>Zawartość zestawu:</b></p><ul>…</ul>`, `<p><b>Wymiary pojazdów:</b> …</p>`, `<p><b>Wiek:</b> 3+</p>`. Fakty wyłącznie z kart składników. **Nie kopiować układu z 38122** — ma listy w `<table><th>` z pustymi wierszami i na stronie lista ląduje w wąskiej kolumnie bez punktorów (tak rozjechała się pierwsza wersja 38239, poprawione 2026-11-18).

**Założona 2026-11-18: karta 38239** `SPIN20148931Z2`, EAN 5900805605095, zestaw ze składnikami 36931 + 36930, profil 47, kategoria 904, kanały 1,3,4,5,6,7. Ma 12 zdjęć, z czego nowe są dwa: miniatura `uqvxpxx3.jpg` i oba pudełka `nixx5i34.jpg`. Cena i stan 0 — czeka na powiązanie w BaseLinkerze.

### Seria Rubble + pojazd (2026-11-18)

Wszystkie 7 zestawów ma ten sam schemat: SPIN20148931 (Rubble) + 1 pojazd po 1 szt.

| Symbol | Drugi składnik | tw_Id | Karta sklepu | EAN | Sklep (poz. 3) | Koszt |
|---|---|---|---|---|---|---|
| SPIN20148931Z2 | SPIN20148929 Marshall | 96720 | 38239 | 5900805605095 | 89,99 | 40,95 |
| SPIN20148931Z3 | SPIN20148932 Skye | 96721 | 38250 | 5900805605101 | 89,99 | 40,95 |
| SPIN20148931Z4 | SPIN20148933 Zuma | 96722 | 38251 | 5900805605118 | 89,99 | 40,95 |
| SPIN20148931Z5 | SPIN6071212 Ryder | 96723 | 38252 | 5900805605125 | 89,99 | 48,99 |
| SPIN20148931Z6 | SPIN20153731 Święta Chase | 96724 | 38253 | 5900805605132 | 94,99 | 43,12 |
| SPIN20148931Z7 | SPIN20153733 Święta Skye | 96725 | 38254 | 5900805605149 | 94,99 | 43,12 |
| SPIN20148931Z8 | SPIN20153732 Święta Marshall | 96726 | 38255 | 5900805605156 | 94,99 | 43,12 |

- **Cena sklepu** = suma cen sklepu składników × 0,95, zaokrąglona do pełnych złotych, minus 1 gr (94,98 → 89,99; 99,98 → 94,99). Pozostałe poziomy = suma składników.
- **Nazwa w GT** (≤ 50 znaków): „Psi Patrol Rubble z buldożerem + ‹pojazd›”. Gdy przekracza limit, skracamy, np. „+ Skye helikopter”.
- **Nazwa w sklepie:** „‹nazwa karty Rubble› + ‹pojazd› z Figurką ‹postać› ‹nr katalogowy›”.
- Wszystkie składniki mają pudełko 22x21x8, więc zestaw ma wymiary 42x22x8. Wagi i wagi opakowań są sumowane przez skrypt.
- Karty powstały na wzorze 38239 z `Product.IsSet` zaznaczonym przed zapisem. Wszystkie mają cenę i stan 0 i czekają na BaseLinkera.

### Torba cel + strzałki (+ Fang) (2026-11-19)

| Symbol | Skład | tw_Id | Karta sklepu | EAN | Sklep | Koszt |
|---|---|---|---|---|---|---|
| NERCHITORLZ33Z1 | NERCHITORLZ33 torba cel + NERCHIKOL100 strzałki 100 szt. | 96727 | 38256 | 5900805605163 | 65,99 | 15,23 |
| NERCHITORLZ33Z2 | torba + strzałki + NERE6973 Nerf Fang QS-4 | 96728 | 38257 | 5900805605170 | 108,99 | 28,26 |

- Decyzje usera: strzałki NERCHIKOL100, Fang NERE6973 (niebieski), **oba symbole od torby**, wymiary 37x32x10 (strzałki i Fang leżą na płaskiej torbie). Cena wg reguły Rubble.
- Karta 1: wzór = karta torby 36071 (profil Wyrzutnie, kategorie: dodatki do wyrzutni + strzałki, cecha 157 „100”), galeria 5 zdjęć (składniki bez pudełek).
- Karta 2: wzór = istniejący zestaw Fanga NERE6973Z1 (30852: profil Nerf, Karabiny / Alpha Strike, cecha 157 „10+100”), galeria 8 zdjęć — 2 na składnik + pudełko Fanga na końcu.
- Nazwy w sklepie kończą się numerem katalogowym, gdy ma go któryś składnik (E6973). Torba i strzałki go nie mają.

### Frozen, National Geographic, Dixit (2026-11-22)

Założone w GT przez `/api/komplet` (skrypt `zestaw-zaloz.js`), lokalizacja skopiowana z pierwszego składnika, EAN-y z arkusza (wiersze 527–530). Ceny pozostałych poziomów = suma składników; sklep ok. 5 % taniej.

| Symbol | tw_Id | Skład | EAN | Sklep | Wymiary / waga | Lokalizacja |
|---|---|---|---|---|---|---|
| MATJJY38-JJY40Z1 „Frozen lalki Anna JJY40 + Elsa JJY39” | 96784 | Anna + Elsa | 5900805605187 | 75,99 | 33x20x6, 0,328 kg | D1-P1 |
| NAT06001Z1 „National Geographic T-Rex + Zęby Rekina + Fluoryt” | 96785 | NAT06001 + NAT07001 + NAT08001 | 5900805605194 | 142,99 | 43,5x25,5x6,5, 1,406 kg | H6-P1 |
| NAT05001Z1 „National Geographic Kamienie + Wulkan + Ogród” | 96786 | NAT05001 + NAT02001 + NAT00001 | 5900805605200 | 142,99 | 44x26x6,5, 1,288 kg | H10-P4 |
| DIXPUZ1008-6673Z1 „Dixit Puzzle 1000 el. x4: 1008, 1003, 1006, 1002” | 96787 | 4 puzzle 1000 el. | 5900805605217 | 113,99 | **38x28x24 (pudełka jedno na drugim — decyzja usera, mieści się w paczkomacie)**, 3,274 kg | E8-P4/E8-P6 |

Karty w sklepie (22.11): wzór = karta pierwszego składnika (kategoria, profil, cechy), `IsSet` + `ProductsSet.Ids[]` = karty składników, **`WarehouseState.Location` = lokalizacja z GT** (stare zestawy dostały ją z BaseLinkera po uzupełnieniu GT), cena 0 do czasu BaseLinkera. Miniatury składane lokalnie (PIL) z wyciętych zdjęć składników: Frozen = 2 pudełka z tyłu + 2 lalki z przodu, National Geographic = 3 pudełka wachlarzem, Dixit = 4 fronty pudełek 2×2.

| Zestaw | Karta | Galeria |
|---|---|---|
| MATJJY38-JJY40Z1 | 38427 | mini `tva43gag` + po 2 zdjęcia lalek (5) |
| NAT06001Z1 | 38428 | mini `lqyi2jvh` + po 2 na zestaw (7) |
| NAT05001Z1 | 38429 | mini `2qfb1nm2` + po 2 na zestaw (7) |
| DIXPUZ1008-6673Z1 | 38430 | mini `wflu22mb` + ilustracja i ułożone puzzle każdego (9) |

### Miraculous e-Beetle + lalka Ladybug (2026-11-22)

**PLAP50669Z1** „Miraculous e-Beetle P50669 + Lalka Ladybug” (tw_Id 96788) = PLAP50669 (samochód Ladybug's e-Beetle) + PLAMP50006 (lalka Ladybug). EAN 5900805605224 (arkusz, wiersz 531), sklep 194,99 (osobno 204,98), lokalizacja z samochodu: M2-E36 / M2-F35-P2(12); M2-F35-P4(68).

**Założony bez wag i wymiarów** (decyzja usera: „wystaw na razie bez wagi i wymiarów”). Samochód nie miał w GT ani wymiarów, ani żadnej wagi, więc skrypt dostał opcję `"bez_wagi": true`: gdy któryś składnik nie ma danej wagi, to pole zestawu zostaje puste (suma częściowa byłaby zaniżona), zamiast blokować zapis. Do uzupełnienia w Parametrach: wymiary i wagi PLAP50669, potem wymiary i waga zestawu (waga = 0,22 + waga auta). Zestaw mieści się w paczkomacie (wg usera).

Karta w sklepie: **38431** (wzór = karta auta 38388, składniki 38388 + 38190), „Mieści się do paczkomatu” zaznaczone, „Wymiary opakowania” puste do czasu pomiaru, cena 0 do BaseLinkera. Galeria: mini `0c0lqpfz` (pudełka z tyłu, auto i lalka z przodu) + 2 zdjęcia auta + 2 lalki.

### Hot Wheels: Intek + 5-pak (2026-11-25)

16 zestawów: każdy produkt Intek (walizka, pudełko, torba, skrzynka, puszka) ze stanem na K4/K4G + jeden 5-pak (albo 6-pak Silver Series). Pary dobrał user z mojej propozycji (zmiany usera: walizka z torem HWCC9B + JBY78, Multi Launcher HWCC14 + JBJ58 F1). Sklep ok. 5 % taniej niż osobno, pozostałe poziomy = suma. EAN-y z arkusza, wiersze 533–548 (5900805605248 … 5900805605392). Lokalizacja = kopia z produktu Intek.

**Wymiary = paczki jedna na drugiej** (jak Dixit): dł. i szer. = większa ze składników, wys. = suma (puszka 21x15x10 + 5-pak 27x11x4 → 27x15x14). HWCC9B i HWCC14 nie mają w GT wag opakowań, więc te dwa zestawy założone z `bez_wagi` (waga produktu jest, wagi opakowań puste).

| Symbol | tw_Id | + pak | Sklep | Wymiary |
|---|---|---|---|---|
| HWHHWCC9BZ1 Walizka 3w1 z torem | 96820 | JBY78 6-pak | 118,99 | 32x28x11 |
| HWHHWCC20Z1 Pudełko Tor Garaż 3w1 | 96821 | HTV52 | 184,99 | 37x28x10 |
| HWHHWCC14Z1 Walizka Multi Launcher | 96822 | JBJ58 F1 | 151,99 | 27x24x24 |
| HWHHWCC18Z1 Metalowa Walizka Koło | 96823 | JBJ79 | 156,99 | 27x23x14 |
| HWHHWCC28Z1 Torba Koło z matą | 96824 | JBJ75 | 99,99 | 31x31x9 |
| HWHHWCC8CZ1 Skrzynka 28 el. | 96825 | JBJ77 | 118,99 | 36x31x8,5 |
| HWHHWCC8BZ1 Skrzynka 18 el. | 96826 | HTV51 | 99,99 | 30x27x9 |
| HWHHWCC21Z1 Puszka Monster Truck | 96827 | HTV53 | 113,99 | 28x18x15 |
| HWHHWCC2-23SZ1 Puszka Srebrna | 96828 | JBY78 6-pak | 108,99 | 21x16x15 |
| HWHHWCC2-23KZ1 Puszka Czarna | 96829 | HTV55 | 99,99 | 27x15x14 |
| HWHHWCC2-24RZ1 Puszka Pomarańczowa | 96830 | HTV50 | 99,99 | 27x15x14 |
| HWHHWCC2-24CZ1 Puszka Niebieska | 96831 | JBJ74 | 99,99 | 27x15x14 |
| HWHHWCC22GZ1 Puszka Vintage Złota | 96832 | HTV50 | 99,99 | 27x15x14 |
| HWHHWCC22OZ1 Puszka Vintage Pomarańczowa | 96833 | HTV50 | 99,99 | 27x15x14 |
| HWHHWCC22SZ1 Puszka Vintage Srebrna | 96834 | HTV50 | 99,99 | 27x15x14 |
| HWHHWCC22BZ1 Puszka Vintage Czarna | 96835 | HTV50 | 99,99 | 27x15x14 |

### Hot Wheels: serie 5-paków i premium (2026-11-25)

Pomysł usera („4–5 paki z serii albo sety premium”), propozycja H (gablota + 4 Premium) pominięta na prośbę usera. EAN-y z arkusza, wiersze 549–555 (5900805605408 … 5900805605460), lokalizacja = kopia z pierwszego składnika, wymiary = paczki jedna na drugiej, sklep ok. 5 % taniej niż osobno.

| Symbol | tw_Id | Skład | Sklep | Wymiary |
|---|---|---|---|---|
| HWH01806-HTV50Z1 „6 pięciopaków HTV50-HTV55 30 aut” | 96836 | HTV50, 51, 52, 53, 54, 55 | 254,99 | 27x11x24 |
| HWH01806-JBJ74Z1 „4 pięciopaki JBJ74 JBJ75 JBJ77 JBJ79” | 96837 | JBJ74, 75, 77, 79 | 169,99 | 27x11x16 |
| HWHGJT68-JBL09Z1 „Boulevard Premium 5 aut” | 96838 | JHW26 Ford GT, JBL29 RS200, JBL12 Bronco, JBL10 Laurel, JBL09 Temerario | 284,99 | 17x14x20 |
| HWHFPY86-JBK76Z1 „Premium 4 supersamochody JBK76-JBK79” | 96839 | JBK76–79 | 132,99 | 17x14x16 |
| HWHGDG44-JKX61Z1 „Silver Series 5 rajdówek” | 96840 | JKX61–64, JNF48 | 118,99 | 17x14x20 |
| HWHHNR88-JBY45Z1 „Silver Series JDM 4 auta JBY45-JBY48” | 96841 | JBY45–48 | 74,99 | 17x14x16 |
| HWHHXD63-HVJ39Z1 „POP Culture Batman 3 auta” | 96842 | HVJ39, HXD97, HVJ50 | 71,99 | 17x14x12 |

Tego dnia uzupełnione też wymiary i waga dwóch zestawów bez nich (przez `gt-atrybuty.zapiszAtrybuty`, jak ekran Parametry): PLAP50669Z1 = 43x22x28, 1,434 kg (auto uzupełnione w GT przez usera), HWHHFG83Z1 (4 × zakręty HFG83) = 33x19x28, 0,208 kg.

### Hot Wheels: karty w sklepie (2026-11-25)

23 karty **38461–38483** (kolejno jak w tabelach wyżej: 16 × Intek + pak, potem 7 serii). Wzór = karta pierwszego składnika (produkt Intek, przy seriach pierwszy pak), `IsSet` + karty składników, EAN, lokalizacja z GT, „Wymiary opakowania” = wymiary zestawu, „Mieści się do paczkomatu” zaznaczone (największy zestaw 37x28x10 / 27x24x24), cena 0 do BaseLinkera.

- **Miniatury** składane lokalnie (PIL, skrypt `mini.py` w scratchpadzie, kopie w notatkach sesji `miniatury/hot-wheels-2026-11-25/`): pojemnik Intek + blister paka + luźne auta z galerii paka z przodu (gdzie karta paka ma zdjęcie samych aut — HTV50, HTV51, HTV53, HTV55, JBJ58, JBJ79, JBY78); serie = blistry/karty w siatce. Zdjęcia aut HTV55 mają szare tło (230–245) — wycinanie z progiem 222 zamiast 238, inaczej zostaje prostokąt tła.
- **Miniatury Intek + pak przerobione tego samego dnia (uwaga usera: „nie możesz nakładać aut na produkty”)** — wzór usera z ChatGPT: pojemnik i pak OBOK SIEBIE, wyrównane do dołu (pak ~80% wysokości pojemnika z zawieszką — realnie blister 27 cm > puszka 18,5 cm, więc nie jest za duży), przed nimi auta w JEDNYM równym rzędzie, nic na nic nie nachodzi. Wykonanie: lokalny układ (`mini2.py`, auta z grupowych zdjęć rozbite na pojedyncze składowe) jako obraz 1 + zdjęcia pojemnika, paka i rzędu aut → OpenAI `images/edits` (`gpt-image-2.6-sunburst`, medium, 1024², ~0,076 USD/szt., 16 szt. ≈ 1,30 USD z jedną poprawką). Przy pakach bez zdjęć luźnych aut (HTV52, JBJ74/75/77) prompt bez aut — model ich nie wymyśla. Multi Launcher HWCC14 za 1. razem sklejony w jedną bryłę → drugi prompt opisujący DWIE osobne części. Wynik: kadr do treści, 1000×1000, margines 15 px, tło > 247 → 255. Podmiana tylko 1. zdjęcia w `ImagesJson` (cały formularz + `ListOfImages`).
- **Poprawki usera 25.11:** HWCC14 — 5-pak na miniaturze za duży (nowa: pak ~55% wysokości wyrzutni) i za mało zdjęć walizki („nie widać, jak działa ani jakie ma wymiary”) → galeria = miniatura + WSZYSTKIE 8 zdjęć z karty/oferty Allegro HWCC14 (19130573933: działanie, rampa, wymiary 43×54×23 cm, opakowanie) + blister i auta F1. HWCC20 i HWCC28 tak samo: pełna galeria pojemnika (HWCC20 wróciło m.in. zdjęcie zamkniętego pudełka), 2. zdjęcie HWCC28 = rozłożona torba z matą i torem. **Zasada: galeria zestawu = miniatura + pełna galeria głównego produktu (jak na jego karcie / ofercie Allegro) + zdjęcia paka — nie przycinać do 2.**
- **Galeria** (pierwsza wersja, za krótka): miniatura + 2 zdjęcia pojemnika (zamknięty i w użyciu) + blister i zdjęcie aut paka; przy seriach miniatura + po zdjęciu każdego składnika (luźne auto, gdy jest).
- **Lista cech w formacie `<li><b>Cecha</b> – opis</li>`** (zasada usera 22.11, wielka litera, bez przecinków na końcu) — pierwsza wersja kart 38461–38483 i moje karty 38427–38431 miały zwykłe punkty; poprawione hurtem 25.11 (zapis całego formularza + `ListOfImages`, galerie bez zmian).
- **Opisy** z faktów kart składników: wstęp pojemnika + „w zestawie od razu 5-pak…”, zdanie o paku, lista „Wyjątkowe cechy zestawu:”, zawartość, wiek = wiek pojemnika (HWCC9/HWCC14 5+, HWCC8B/8C 4+, reszta 3+).
- **Dane do panelu przez plik**: duży JSON (opisy 23 kart, 33 KB) nie mieści się w wyniku `javascript_tool` — wgrany przez ukryty `<input type=file>` (`file_upload`) i czytany `files[0].text()`. Tak samo dane z panelu na Maca: publiczne strony kart (`curl`), nie wynik JS (obcinany ~1000 znaków).

### Hot Wheels na Allegro (ekajtek, 2026-11-25)

Skrypt `C:\Users\Adm\al-hw-wystaw.js` + specyfikacja `hw-allegro.json` (tytuły, ceny, sekcje opisu, galeria = karta sklepu), stan w `al-hw-stan.json`. Kategoria 86352 „Samochody i pojazdy” (wszystkie składniki tam), karta nowa z EAN-em zestawu, marka **Hot Wheels**, na kartę tylko miniatura, GPSR (producent + bezpieczeństwo) z oferty pierwszego składnika na ekajtek. Rodzaj pojazdu „zestawy”, skala 1:64. Opis: miniatura + wstęp → sekcja pojemnika (zdjęcie + cechy) → sekcja paka → reszta zdjęć parami → podsumowanie ze zdjęciem zestawu. Zestawy z markami licencyjnymi (F1, Ford, Lamborghini, Aston Martin, Batman…) startują z neutralnym tytułem i opisem, pełne po ACTIVE (`--dokoncz`, razem z regułami CZ/SK przelicznik, HU „Cena Węgry”).

Ceny (decyzja usera 25.11, punkt wyjścia ~5% poniżej sumy składników na Allegro): walizka z torem 179,99 · pudełko garaż 179,99 · Multi Launcher 189,99 · walizka koło 161,99 · torba koło 104,99 · skrzynka 18 104,99 · reszta jak propozycja (skrzynka 28 114,99, Monster Truck 121,99, puszka srebrna 119,99, puszki 103,99, Vintage 102,99, 6 pięciopaków 283,99, 4 pięciopaki 188,99, Euro Speed 129,99, Fast & Furious 84,99, Batman 81,99). Boulevard „24% marży” = 153,99 i Silver rajdówki „22%” = 80,99 — potwierdzone przez usera mimo ok. połowy ceny aut osobno na Allegro; oferty 19159463666 (Boulevard) i 19159464123 (Silver rajdówki).

Oferty 25.11 (21 szt. + 2 wyżej): 19159449231 (HWCC9B), 19159452589 (HWCC20), 19159452889 (HWCC14), 19159453160 (HWCC18), 19159453439 (HWCC28), 19159453727 (HWCC8C), 19159454269 (HWCC8B), 19159454661 (HWCC21), 19159455105 (2-23S), 19159455613 (2-23K), 19159456055 (2-24R), 19159456403 (2-24C), 19159456748 (22G), 19159456993 (22O), 19159457253 (22S), 19159457486 (22B), 19159457863 (6 pięciopaków), 19159458136 (4 pięciopaki), 19159458383 (Euro Speed), 19159458604 (Fast & Furious), 19159458854 (Batman). Po utworzeniu INACTIVE — karta czeka na zatwierdzenie (PROPOSED, u nas 20–50 min). **Wszystkie 23 ACTIVE 25.11**, reguły sprawdzone `al-reg-ids.js` (CZ/SK przelicznik, HU Cena Węgry — 23/23 OK). Pułapka: znak `&` w opisie (także w tytule wstawianym do `<h1>`) Allegro odrzuca 422 — trzeba `&amp;` (Fast & Furious); skrypt już escapuje.

### Furby (2026-11-25)

14 zestawów (pomysł usera: dwupaki Furblets + Furby Złoty Blask z małym Furbisiem w kilku wersjach), sklep ok. 5 % taniej niż osobno, EAN-y z arkusza wiersze 556–568 (5900805605477 … 5900805605590), lokalizacja z pierwszego składnika, wymiary = pudełka jedno na drugim.

| Symbol | tw_Id | Skład | Sklep |
|---|---|---|---|
| HASG1777-G1780Z1 | 96843 | DJ Dis-Co-Dazz + DJ Rain-Bow-Kat | 94,99 |
| HASG1777-G1785Z1 | 96844 | DJ Kitt-Ee-Luv + DJ Can-Dee-Swirl | 89,99 |
| HASG1777-G1784Z1 | 96845 | DJ Pepp-Oh-Roni + Pep-Mint | 89,99 |
| HASG3364-G3367Z1 | 96846 | Avo-Kah + Ber-Ree | 84,99 |
| HASF9703-G1699Z1 | 96847 | Flo-Flo + Too-Koo | 94,99 |
| HASF9703-G1612Z1 | 96848 | Hoo-Lah + Loo-Lay | 94,99 |
| HASF9703-G1402Z1 | 96849 | Bub-Lee + Ree-Mix | 94,99 |
| HASF9703-G1400Z1 | 96850 | Groo-Vee + Bam-Boo | 79,99 |
| HASG1938Z1–Z4 | 96851–96854 | Złoty Blask + Flo-Flo / Rain-Bow-Kat / Kitt-Ee-Luv / Too-Koo (Z1: EAN zmieniony na 5900805605613) | 246,99 |
| HASG1938Z5 | 96855 | Złoty Blask + Ty-Bee | 232,99 |

**Baterie**: część Furblets ma w GT zapis nieczytelny dla skryptu (`3xLR44;T`, `3xLR44-T`) — ręczne „Baterie” w pliku wygrywa teraz także w takim przypadku (zmiana w `zestawy-tworzenie-model.js`). Dwupak = `6;LR44;T`, Złoty Blask + Furblet = `4;AA;N + 3;LR44;T`.
**Min-Tee + Swee-Dee** (HASG3364-G3369Z1, tw_Id 96856, EAN 5900805605606, wiersz 569, 84,99) — założony po uzupełnieniu u Min-Tee (na prośbę usera „jak w innych Furbletsach”) wag opakowań jak u Ber-Ree (tworzywa 0, karton 0,005, zbiorcze 0,2) i baterii `3;LR44;T` — UPDATE istniejącego wiersza `pw_Dane` (pwd_Id 7134619), bez nowych id. Op. zbiorcze nie ruszane.

### Furby: karty w sklepie (2026-11-25)

14 kart **38484–38497** (kolejność: DJ Dis-Co-Dazz+Rain-Bow-Kat, DJ Kitt-Ee-Luv+Can-Dee-Swirl, DJ Pepp-Oh-Roni+Pep-Mint, Avo-Kah+Ber-Ree, Min-Tee+Swee-Dee, Flo-Flo+Too-Koo, Hoo-Lah+Loo-Lay, Bub-Lee+Ree-Mix, Groo-Vee+Bam-Boo, Złoty Blask Z1–Z5). Wzór = karta pierwszego składnika, galeria = miniatura + pełne galerie obu składników (do 16 zdjęć — limit Allegro), przy Złotym Blasku pełna galeria Furby + 5 zdjęć Furbleta. Miniatury jak Hot Wheels: lokalny układ → OpenAI `images/edits`. **Układ po uwagach usera 25.11: maskotki U GÓRY, pudełka pod nimi** (pierwsza wersja z pudełkami u góry była za drobna); przy Złotym Blasku też maskotki u góry i oba pudełka pod nimi (user wybrał tę wersję zamiast „same maskotki”). Koszt łącznie ok. 3 USD (pierwsza wersja 1,30 + przykłady 0,28 + finał 1,39). Galerie Furbletów brać z panelu (`ImagesJson`), nie z publicznej strony — ta pokazuje przed opisem także miniatury innych wariantów.

**Pułapka:** dopisując Min-Tee, wywołałem generator specyfikacji z `X` w miejscu pozostałych EAN-ów i nadpisał pliki — pierwsza karta (38484) dostała EAN „X”, poprawione od razu; GT nie ucierpiało (zestawy założone wcześniej). Generator ruszać tylko z pełną listą EAN-ów.

### Furby na Allegro (ekajtek, 2026-11-25)

Skrypt `C:\Users\Adm\al-fu-wystaw.js` (kopia `al-hw-wystaw.js`) + `fu-allegro.json`, stan `al-fu-stan.json`. Kategoria 19474 „Interaktywne” (wymagane: rodzaj „inny”, wiek „6 lat +”, marka **Furby** — jest w słowniku, wysokość, minimalny wiek 6), GPSR z oferty pierwszego składnika. Galerie z kart sklepu po usunięciu duplikatów (DJ Furblets mają 2 wspólne zdjęcia — Allegro odrzuca powtórzone; z karty 38484 też usunięte). Ceny (user 25.11): dwupaki ok. 5 % poniżej sumy składników na Allegro, Złoty Blask + Furblet = suma osobno − 10 zł.

Oferty: 19159594974 (Flo-Flo+Too-Koo 61,99), 19159595640 (DJ Dis-Co-Dazz+Rain-Bow-Kat 84,99), 19159596003 (DJ Kitt-Ee-Luv+Can-Dee-Swirl 84,99), 19159596415 (Pepp-Oh-Roni+Pep-Mint 70,99), 19159596781 (Avo-Kah+Ber-Ree 59,99), 19159597188 (Min-Tee+Swee-Dee 65,99), 19159597571 (Hoo-Lah+Loo-Lay 68,99), 19159597962 (Bub-Lee+Ree-Mix 93,99), 19159598328 (Groo-Vee+Bam-Boo 74,99), 19159598796 (Złoty+Rain-Bow-Kat 276,99), 19159599135 (Złoty+Kitt-Ee-Luv 274,99), 19159599484 (Złoty+Too-Koo 265,99), 19159599836 (Złoty+Ty-Bee 263,99).

**HASG1938Z1 (Złoty Blask + Flo-Flo, 258,99) — pierwsza próba odrzucona:** Allegro 422 „Podany EAN (GTIN) jest niepoprawny… nie istnieje w bazie GS1” dla 5900805605552 (cyfra kontrolna poprawna; sąsiednie 5545 i 5569 przeszły) — ten numer nie jest aktywny w GS1. Decyzja usera: zmienić EAN → **5900805605613** (wiersz 570). Zmiana: GT `tw__Towar.tw_PodstKodKresk` (EAN tego zestawu był tylko tam, `tw_KodKreskowy` pusty) jednym UPDATE z warunkiem na stary EAN, karta sklepu 38493, arkusz (wiersz 564 opisany „NIEAKTYWNY W GS1 – nie używać”). Oferta 19159616648 (258,99) przyjęta od razu.

### T-Racers × 10 dla grupy przedszkolnej (2026-11-25)

**MAGI16794Z1** „T-Racers 10 aut-niespodzianek prezent dla grupy” (tw_Id 96857) = 10 × MAGI16794 (T-Racers Mix&Race Turbo Tuning Teams, auto-niespodzianka). EAN 5900805605620 (wiersz 571), sklep 274,99 (10 × 28,99 = 289,90, ok. 5 % taniej), lokalizacja z MAGI16794. Wymiary 26x13x30 (dwa słupki po 5 pudełek 13x13x6), waga 1,2 kg; składnik nie ma w GT wag opakowań → `bez_wagi`.

Karta w sklepie **38498** (wzór 35687, składnik podpięty raz — sklep nie zapisuje ilości w zestawie; stan i tak przychodzi z BaseLinkera z GT). Miniatura lokalna bez AI: 10 opon-pudełek 2×5 + przykładowe auto z kierowcą pod spodem (nic nie nachodzi). Galeria: miniatura + 5 zdjęć składnika. Nazwa na karcie pełna: „…Zestaw 10 Aut Niespodzianek – Prezent dla Grupy Przedszkolnej”.

### Fang + tarcza 4 cele + 100 strzałek (2026-11-26)

Wzór: hit Allegro 15231830108 (Webski FuryShoot, tarcza 4 cele + pistolet, 57,36 zł, 516 ocen, tytuł „NAJLEPSZY PREZENT DLA 5 6 7 8 9 LATKA…”). Ta tarcza to u nas **NERCHITAREL4** „Elektroniczna tarcza 4 cele” (545 szt., koszt 9,21; na Allegro 29,99). Nasze dwie oferty z tarczą (18151823811 NERE8308Z4 Fang żółty + tarcza, 69 zł ekajtek; 16717762277 NERA0707Z4 Jolt + tarcza, 59,99 NaTropie) mają tarczę **3 cele** (NERCHITAREL) — składu kompletów nie zmieniamy (edycja kompletu = zapis do GT poza Sferą; most umie tylko zakładać), tarcza 4 cele idzie do nowego zestawu.

**NERE6973Z4** „Nerf Fang E6973 + tarcza 4 cele + 100 strzałek” (tw_Id 96858) = NERE6973 (Fang niebieski) + NERCHITAREL4 + NERCHIKOL100 (100 kolorowych strzałek). EAN 5900805605637 (wiersz 572), sklep 123,99 (osobno 129,99), 34x18x17, 0,756 kg, lokalizacja F7-P4. Karta sklepu **38500** (wzór Fang 35794, 16 zdjęć: miniatura + tarcza 9 + Fang 4 + strzałki 2). Miniatura z API: tarcza u góry, Fang ze strzałkami i 100 strzałek ułożonych w „100” na dole, bez nakładania (0,08 USD). Oferta Allegro ekajtek **19159706431** (79,99, karta NERF, reguły CZ/SK przelicznik, HU Cena Węgry) — **zakończona 2026-11-26** na prośbę usera („nie udał się ten zestaw”); komplet w GT zostaje, karta sklepu do ukrycia.

## 4a. BaseLinker (zbadane 2026-11-18, niedokończone)

- Subiekt → BaseLinker łączy **SubLinker** (instancja „Magazyn_synchronizacja”, konfiguracja `C:\ProgramData\Infologic\Sublinker\8f4a4fb0-….json`, log `C:\Users\Sublinker\AppData\Roaming\Infologic\SubLinker\Magazyn_synchronizacja_info.log*`). Co kilka minut aktualizuje stany i ceny **tylko produktów, które już są w BL** (dopasowanie `SymbolSKU`). `AddStorageItems = false`, więc **nowych produktów nie zakłada** — nowy zestaw sam do BL nie trafi.
- Zestawy w BL to **produkty typu zestaw** (stan liczony przez BL ze składników). SubLinker co przebieg próbuje im ustawić stan i dostaje setki odmów „Stan zestawu jest wyznaczany automatycznie…” — to szum w logu, nie awaria.
- **Otwarte:** jak dotychczasowe zestawy (np. `SPIN20148931Z1`) trafiały do BL — ręcznie w panelu, import ze sklepu (kanał 7 na karcie) czy inaczej. Do sprawdzenia w panelu BL, porównując Z1 i Z2. Odczytu API kluczem z konfiguracji SubLinkera nie robimy (brak zgody).

## 5. Platformy

- Własny EAN `5900805…` nie ma produktu w katalogach Allegro/Amazon/eMAG — każda platforma wymaga **założenia nowego produktu**, nie dopięcia do istniejącej karty. Ogólne zasady Allegro: `docs/wystawianie-allegro.md`.

### Allegro: zestaw jako jeden produkt

Zestaw wystawiamy jako **jedną ofertę na nowej karcie produktu** z EAN-em zestawu (nie „zestaw 2 produktów” z kart składników — decyzja usera 19.11 przy Psi Patrol). Karta powstaje razem z ofertą (`productSet[0].product` z `name`, `category`, `parameters`, `images` w `POST /sale/product-offers`).
- **Marka karty — od początku marka oryginalnego składnika** (zasada usera 20.11): zestaw z oryginalnym Nerfem = karta z marką **NERF** (precedens: karta `11ac0f5b…`, nasz EAN 5900805602353, marka NERF, LISTED). **Marki karty potem nie zmienisz:** karta z naszym EAN-em już istnieje, a PATCH oferty z inną marką = 422 „wartość parametru Marka … różni się od wartości w produkcie z katalogu”. Zostaje zgłoszenie zmiany karty, którego bez zgody usera nie wysyłamy. „Poszukiwacze Frajdy” tylko wtedy, gdy Allegro zablokuje markę składnika (Spin Master przy Psi Patrol). Producent GPSR: „Producent Kajtek” (`e2143a70…`), bezpieczeństwo jak na ofercie składnika.
- Parametry karty: EAN zestawu, wymiary i waga z GT, kod producenta = symbol zestawu, kod taryfy celnej (zabawki-broń `95030081`), wiek, materiał, kolor — ze słownika kategorii.
- Przy karcie z marką „Poszukiwacze Frajdy”: **start bez obcej marki** w tytule, nazwie karty i opisie (NERF, Psi Patrol…), bo inaczej aktywacja pada na ochronie marek. Po ACTIVE (0–45 min) PATCH pełnego tytułu i opisu + przelicznik CZ/SK/HU. Przy karcie z marką składnika jego nazwa w tytule nie jest obcą marką.
- **Opis (zasada usera 20.11):** miniatura + `<h1>` = tytuł + wstęp; potem **sekcja na każdą część zestawu: jej zdjęcie + jej zalety**; zdjęcia bez tekstu parami pomiędzy; na końcu **podsumowanie** (zawartość, 1 zdanie, wymiary, wiek, kod) **ze zdjęciem całego zestawu**. Fakty tylko z kart składników.
- NERCHITORLZ33Z2 poszedł jeszcze z marką „Poszukiwacze Frajdy”; zgłoszenie zmiany na NERF (`ba98a930…`, 20.11) wysłane przez API, zanim user napisał „nie zgłaszaj” — czeka na weryfikację Allegro.
- **Cena: pytać usera.** Psi Patrol: 15% marży z kalkulatora repricera (polecenie usera 19.11); NERCHITORLZ33Z2: 69,99 zł (sklep 108,99, składniki osobno na Allegro 114,98).
- Skrypty na SRV: `C:\Users\Adm\al-psi-nowa.js` (Psi), `C:\Users\Adm\al-lz33z2.js` (wzór z opisem per składnik: podgląd / `--utworz --cena X` / `--dokoncz`).

| Zestaw | Oferta ekajtek | Karta Allegro | Cena |
|---|---|---|---|
| SPIN20148931Z2–Z8 | 19137572079 … 19137574086 | nowe, EAN zestawów | 15% marży |
| NERCHITORLZ33Z2 | 19140198785 | 260c9589-483b-49f2-a417-1e84e3968a5f (marka Poszukiwacze Frajdy) | 69,99 × 50 |
| NERCHITORLZ33Z1 | 19140571694 | e258dc7f-25dc-49fb-b26c-62be382e3263 (marka Blaster Squad = marka torby) | 49,99 × 50 |

Skrypt Z1: `C:\Users\Adm\al-lz33z1.js` (kopia Z2 z galerią karty 38256). Miniatura Z1 (20.11): kompozycja z OpenAI `gpt-image-2.6-sunburst` (`/v1/images/edits`, ~0,06 USD) poprawiona lokalnie — stosy strzałek i „100” przeklejone z miniatury Z2, tarcza „25” podmieniona.

## 5a. Pierwszy zestaw na produkcji (2026-11-18)

`SPIN20148931Z2` „Psi Patrol Rubble z buldożerem + Marshall z wozem”, **tw_Id 96720**, EAN 5900805605095, grupa SpinMaster (307), skład SPIN20148931 + SPIN20148929 po 1 szt. Ceny 119,98 zł / 172,98 RON / **89,99 zł sklep** / 11,82 EUR / Hurt 13,00 EUR netto, koszt 40,95 zł (marża sklepu 44 %). Waga 0,4 kg, opakowania karton 0,02 / tworzywa 0,002 / zbiorcze 0,8 kg, wymiary 42x22x8, flaga sklepu. Wagi gabarytowe (`pwd_Tekst09/10`) i docinkę uzupełni `waga-gabarytowa-job` (co 6 h).

Założony przez kopię mostu z nowym kodem (`C:\Users\Adm\most-komplet`) przełączoną na chwilę na OKITRADE — produkcyjny most nietknięty. Po zapisie kopia zatrzymana, zadanie `WMS-Most-Test-Komplet` usunięte, konfiguracja kopii wróciła na Z_KAJTEK (zostały w niej jawne hasła Sfery w `appsettings.json`, w profilu Adm). **Od 2026-11-18 (commit fbdbf13) `/api/komplet` jest w produkcyjnym moście na `:5000`** — kolejne zestawy: `--baza OKITRADE --most http://127.0.0.1:5000` (na SRV albo przez tunel SSH). Kopia testowa (`C:\\Users\\Adm\\most-komplet`, konfiguracja Z_KAJTEK) zostaje do testów — uruchamiana ręcznie na `:5001`.

## 6. Otwarte

- Powiązanie karty 38239 w BaseLinkerze (wtedy dostanie cenę i stan); oferty na platformach (sekcja 5).
- Komplety testowe `TESTKOMPLETWMS1..3` (tw_Id 93696–93698) zostają w Z_KAJTEK — baza testowa.

## Chaos Meteor 2-pak + tarcza, 2× Fang + tarcza (2026-11-26)

Pomysł usera po nieudanym NERE6973Z4: dwa pistolety + tarcza 3 cele (NERCHITAREL), bez dokładanej amunicji (decyzja usera).
- **XSH36365Z1** „X-Shot Chaos Meteor 2-pak + tarcza 3 cele” (tw_Id 96867) = XSH36365 + NERCHITAREL. EAN 5900805605644 (wiersz 573), sklep 160,99 (osobno 169,98), detal 179,98 / RON 219,98 / EUR 5,74 / Hurt 16,50 netto, koszt 20,14. 35x24x18, 1,304 kg. Wagi opakowań puste (`bez_wagi` — tarcza ich nie ma w GT). Lokalizacja M2-C2. W pudełku 24 kulki X-Shot Chaos; zamienniki NERCHIKUL wg karty sklepu nie pasują, oryginalne Rival NERB1589 tak.
- **NERE6973Z5** „2x Nerf Fang E6973 + tarcza 3 cele” (tw_Id 96868) = 2× NERE6973 + NERCHITAREL. EAN 5900805605651 (wiersz 574), sklep 122,99 (osobno 129,99), detal 139,97 / RON 169,97 / EUR 10,19 / Hurt 15,50 netto, koszt 35,40. 32x19x15, 0,834 kg. Lokalizacja F7-P4. 20 strzałek (2 × 10 z Fangów).
- **Miniatury — pierwsza wersja odrzucona.** Własny układ (pistolety pod kątem lufami do tarczy u góry, liczby z pocisków, cienie z API) user odrzucił i przysłał wzór: **dwa pistolety u góry lufami do środka (dach), duża tarcza frontem pod nimi, na dole liczba ułożona z amunicji + obok rzędy z PRAWDZIWĄ liczbą sztuk** (Chaos: „24” z kulek + 3×8 kulek; Fang: „20” ze strzałek + 2×10 strzałek). Fang złożony lokalnie wg wzoru (PIL, wycinki sklepu, bez API, bez cieni; tarcza wycięta z wzoru usera — front z logo Blaster Squad jak na pudełku). Dla Chaosa user dał dwie gotowe grafiki: **ekajtek = zdjęcie „w akcji” z rękami** (usunięta duża kulka ze środka razem ze smugą — maska po kolorze, ograniczona prostokątem, żeby nie zjeść pistoletu), **NaTropie = wzór układu na białym**. Pliki w folderze notatek `miniatury/` (`XSH36365Z1-ekajtek.jpg`, `XSH36365Z1-natropie.jpg`, `NERE6973Z5.jpg`).
- **Karta sklepu XSH36365Z1 = 38518** (kopia 37279 Chaos Meteor: kat. 945/751/665, grupa 123 „meteor” jak inne zestawy Meteor, profil 56; IsSet + składniki 37279 i 23931). Nazwa „X-Shot Chaos Meteor 2-pak 36365 + Elektroniczna Tarcza 3 Cele – Zestaw Strzelnica dla Dwóch Graczy”. Galeria 18: miniatura NaTropie → zdjęcie w akcji → Chaos 8 (bez białego Chaosa i Kickbacka z karty składnika) → tarcza 8 (bez zdjęć innych zestawów ze strzałkami). Cena/stan 0, kanały 1,3,4,5,6,7. Opis (prośba usera): nacisk na **dwie markowe wyrzutnie klasy pro** (seria Chaos 14+, 100 FPS / 30 m wg producenta, ~94 FPS w teście Blaster Hub, magazynek 6 w rękojeści z okienkiem, symetryczny chwyt, blokada kciukiem, klapka na zacięcia, kulki Rival) i **grę we dwóch** — motywy z hitów „tarcza elektroniczna” w Allegro > Gry zręcznościowe (509/369/224 kupionych: 2 pistolety, licznik od razu, dźwięk/światło, rodzina i znajomi, „nie tylko dla dzieci”, prezent); kontrast: tamte zestawy mają tanie pistoleciki na strzałki. Cechy tarczy z jej karty (3 cele, auto-podnoszenie, punkt po 3 trafieniach, szkło/oklaski, 3×AA brak).
- **Karta 38500 (NERE6973Z4) ukryta** 2026-11-26 (`HideInLists`, galeria 16 zdjęć bez zmian).
- **Allegro XSH36365Z1 — 4 oferty na 2 kartach (user 26.11: „za 129 w militarnych i grach zręcznościowych”, „dodatkowe EAN-y i miniatury na krzyż”).** Limit 2 naszych ofert na karcie → druga karta z **dodatkowym EAN-em 5900805605668** (arkusz wiersz 575, tylko na Allegro — w GT go nie ma, stan i tak idzie po SKU). Karta A `8a42a2d3-de4f-4b17-a8ea-1bcce583f4eb` (EAN …644, Militarne 93564): ekajtek **19161616105** (miniatura w akcji), NaTropie **19161616406** (miniatura układ). Karta B `b09baaa8-824e-412e-b3ed-9ca2fa3e5ec5` (EAN …668, Gry zręcznościowe 123948, min. 1 / maks. 2 graczy): ekajtek **19161617190** (układ), NaTropie **19161617448** (w akcji). Ceny 129,00 / NaTropie 135,45 (×1,05), stan 50, marka karty XSHOT, GPSR z ofert XSH36365, reguły CZ/SK przelicznik + HU Cena Węgry. Opis [IMAGE, TEXT]: wstęp → dwie wyrzutnie pro → kulki → tarcza → pojedynki we dwóch → obsługa → podsumowanie (bez „Nerf”, obca marka). Skrypt `C:\Users\Adm\al-xsh-wystaw.js` + `xsh-allegro.json`, stan `al-xsh-stan.json`.
  - Pułapki: opis Allegro odrzuca `<br>` („brak taga zamykającego”) — tylko `<p>`; druga karta z tym samym zdjęciem karty = 422 „Produkt już istnieje w Katalogu… zmień kategorię na Militarne” — przeszło po innym zdjęciu karty (B = zdjęcie w akcji).

## 4D Build Harry Potter: ekspres + figurka, pary, trio (2026-11-28)

Prośba usera: trzy zestawy figurka + Hogwarts Express, pary figurek, zestaw trzech figurek. Sklep ok. 5 % taniej niż osobno (ceny sklepu składników: Harry 39,99, Hermiona 49,99, Ron 44,99, Express 69,99). **Grupa ustawiona ręcznie na SpinMaster (307)** — Hogwarts Express siedzi w GT w „Podstawowej”, a figurki w SpinMaster. Lokalizacja z pierwszego składnika. Wymiary = pudełka jedno na drugim (figurka 24x16x5, Express 27x22x4,5).

| Symbol | tw_Id | Skład | Sklep | EAN (wiersz) | Karta sklepu |
|---|---|---|---|---|---|
| SPIN6069814Z1 | 96872 | Hogwarts Express + Harry | 104,99 | 5900805605675 (576) | 38526 |
| SPIN6069814Z2 | 96873 | Hogwarts Express + Hermiona | 113,99 | 5900805605682 (577) | 38527 |
| SPIN6069814Z3 | 96874 | Hogwarts Express + Ron | 108,99 | 5900805605699 (578) | 38528 |
| SPIN20144986Z1 | 96875 | Harry + Hermiona | 84,99 | 5900805605705 (579) | 38529 |
| SPIN20144986Z2 | 96876 | Harry + Ron | 79,99 | 5900805605712 (580) | 38530 |
| SPIN20146630Z1 | 96877 | Hermiona + Ron | 89,99 | 5900805605729 (581) | 38531 |
| SPIN20144986Z3 | 96878 | Harry + Hermiona + Ron | 127,99 | 5900805605736 (582) | 38532 |

- **Karty sklepu**: kopia karty pierwszego składnika (Express 37462 albo Harry 37293 — profil 62, kat. 108, kanały jak wzór), IsSet + składniki, cecha 151 = numery katalogowe, 145 = wymiary paczki, 163 = suma elementów (268 / 174 / 261). Galeria: miniatura + Express 9 zdjęć (bez sylwetki z wymiarami) + po 5 zdjęć figurki (front, 3/4, lifestyle albo pudełko). Cena/stan 0 — czeka na BaseLinker.
- **Miniatury** lokalne (PIL, wycinki z kart sklepu, bez AI): Express — figurka u góry z lewej, pudełko Expressu u góry z prawej, pociąg z peronem na dole; pary — figurki obok siebie; trio — Hermiona i Ron z tyłu, Harry z przodu. Hermiona w ujęciu 3/4 (na zdjęciu frontowym zlewa się z pudełkiem). Pliki w folderze notatek `miniatury/SPIN…jpg`.
- **Poprawione karty podstawowe** 37293, 37294, 37460, 37461 (Gwiazda Śmierci), 37462: „4D Bulid” → „4D Build” w nazwie i opisie, „3d” → „3D”, numer Hermiony „2014630” → „20146630”, „19,5 wysokości” → „19,5 cm wysokości”, „Harry Potter film series” → „Harry Potter”, „Hermione Granger” → „Hermionę Granger”, „przedstawiaznanego”, „Weasley–”. Adresy URL kart (slug z „bulid”) zostały stare.
- **Allegro (user 28.11: „ceny jak w sklepie”, „wystaw też na NaTropie”)** — kategoria 257831 „Przestrzenne 3D, 4D” (jak oferty składników), jedna nowa karta na zestaw (EAN zestawu), na niej ekajtek + NaTropie. **Marka karty „Harry Potter”** (248811_1793828): „Spin Master” (marka kart składników) → 422 „Tworzenie produktu z wartością Spin Master w parametrze Marka zostało zablokowane”, tak jak przy Psi Patrol. Z opisu usunięte „od Spin Master” (obca marka dla karty Harry Potter). Parametry karty z kart składników (Bohater Harry Potter, Kolekcja „4D BUILD”, materiał karton/papier, CE, taryfa 95030069). GPSR z ofert Hogwarts Express (ekajtek 18529825952, NaTropie 18530003373). NaTropie: cena ×1,05, inny tytuł, inna miniatura (Express: pudełko z lewej, figurka z prawej; pary po skosie; trio: Harry u góry), pliki `miniatury/SPIN…-natropie.jpg`. Reguły CZ/SK przelicznik + HU Cena Węgry na wszystkich. Skrypt `C:\Users\Adm\al-hp4d-wystaw.js` (`--utworz`, `--natropie`, `--marka=`) + `hp4d-allegro.json`, stan `al-hp4d-stan.json`.

| Symbol | ekajtek | cena | NaTropie | cena | Karta Allegro |
|---|---|---|---|---|---|
| SPIN6069814Z1 | 19168160683 | 104,99 | 19168210333 | 110,24 | dbae72b5-46cc-4d75-a9c5-38462cdbc3aa |
| SPIN6069814Z2 | 19168207587 | 113,99 | 19168210783 | 119,69 | f30112cd-6fbe-4873-bd81-e9a258946609 |
| SPIN6069814Z3 | 19168208393 | 108,99 | 19168211305 | 114,44 | d0979d90-3128-49c2-be00-d4318d0cbfab |
| SPIN20144986Z1 | 19168208878 | 84,99 | 19168211757 | 89,24 | 5eae8774-a1e8-4817-99e3-d676515ff209 |
| SPIN20144986Z2 | 19168209187 | 79,99 | 19168212217 | 83,99 | 81e59de9-fdab-434d-8d0e-cd8ce3e60926 |
| SPIN20146630Z1 | 19168209502 | 89,99 | 19168212630 | 94,49 | f21b31c9-d052-4fa5-8909-680c47d9771b |
| SPIN20144986Z3 | 19168209844 | 127,99 | 19168212943 | 134,39 | 2ad7a97b-b70d-468f-979d-2bfd64e52747 |

- **„4D BULID” na Allegro** poprawione w tytułach i opisach: Hogwarts Express (ekajtek 18529825952, NaTropie 18530003373) i Gwiazda Śmierci (ekajtek 18529826304, NaTropie 18530003294). Oferta NaTropie Gwiazdy Śmierci miała w parametrach produktu markę „bez marki” przy karcie „Spin Master” — PATCH był odrzucany (422), przeszedł po wyrównaniu marki w `productSet` do marki karty (to wyrównanie, nie zgłoszenie zmiany karty).
- **Poprawka 28.11 po uwagach usera** („miniatury dość słabe”, „zawsze dwa pudełka — jedno do Rona, drugie do pociągu”, „nigdy raz lewo raz prawo, zdjęcie zawsze po lewej”, „w trio 1 zdjęcie 3 pudełka”):
  - nowe miniatury z **pudełkiem każdego składnika** — ekajtek/sklep `m2_*` (Express: pudełka z lewej, figurka z prawej przed pociągiem; pary: pudełka u góry, figurki na dole; trio: 3 pudełka z tyłu, 3 figurki z przodu), NaTropie `n2_*` (układ odwrócony). Pudełko Hermiony wycięte z galerii jej oferty Allegro (w sklepie nie ma osobnego zdjęcia). Trio dostało w galerii drugie zdjęcie: 3 pudełka obok siebie (kosztem tyłu pudełka Rona, limit 16);
  - opisy Allegro przepisane: **każda sekcja `[IMAGE, TEXT]`**, bez sekcji z samymi zdjęciami (wstęp → składniki → składanie → prezent/pudełka → podsumowanie). Zasada też w `docs/wystawianie-allegro.md`;
  - **Hermiona ma 82 elementy, nie 87** (widać na pudełku; karta sklepu 37294 i oferty Allegro składnika miały 87). Poprawione: tytuły ofert Hermiony 18488716147 / 18489178867 („82 EL”), tytuły i opisy zestawów (Express + Hermiona 263, pary z Hermioną 169, trio 256). Parametr „Liczba elementów” na naszych kartach Allegro (268/174/261 przy zestawach z Hermioną) i zdjęcie karty (stara miniatura) zostały — zmiana karty = zgłoszenie, bez zgody nie wysyłamy.
  - Skrypt `C:\Users\Adm\al-hp4d-popraw.js` + `hp4d-popraw.json` (pliki miniatur w `C:\Users\Adm\hp4d-nt\`).
  - Sklep (28.11, po ponownym zalogowaniu): karty 38526–38532 mają nowe miniatury `m2_*` (r2xgrojg, barln0en, dyi3pcas, dt0sejfq, bxp10gbo, gsv0whg0, dqlspofa), trio także zdjęcie 3 pudełek (`ggz0ma5n.jpg`, drugie w galerii, kosztem `zrdqiyy3.png`), opisy z liczbą elementów Hermiony 82 i cecha 163 = 268 / 263 / 268 / 169 / 174 / 169 / 256. Karta Hermiony 37294: „87 el.” → „82 el.” w nazwie i opisie.
  - **Pułapka (sklep):** zapis formularza bez pola `ListOfImages` **kasuje galerię** — tak 37294 na chwilę straciła 8 zdjęć; przywrócone od razu z odczytanej wcześniej `ImagesJson` (ta sama kolejność). Każdy zapis karty: `ListOfImages = ImagesJson.join(',')`, także gdy zmieniasz tylko nazwę.
  - **Miniatury v4 (28.11, po drugiej uwadze usera: figurka „stała” na pociągu, widać było niedokładne wycięcie):** układ w rzędach bez nakładania (Express: pudełka + figurka w rzędzie nad pociągiem; pary/trio: rząd pudełek i rząd figurek), odstęp ≥ 20 px sprawdzany na maskach (`uklad4.py`), nowe wycięcia z erozją i odbieleniem krawędzi (`cut2.py`). Zdjęcie 3 pudełek też bez nachodzenia. ChatGPT odmówił (licencja Harry Potter), więc składane lokalnie. Allegro: 14 ofert podmienione (`m4_*` ekajtek, `n4_*` NaTropie), wszystkie ACTIVE; sklep: karty 38526–38532 z miniaturami `m4_*` i nowym zdjęciem 3 pudełek w trio (galerie bez zmian liczby).

## Frozen: Anna z wilkiem + Elsa z misiem (2026-11-29)

**MATJFG17Z2** „Frozen Anna z wilkiem JFG17 + Elsa z misiem JFG16” (tw_Id 96895) = MATJFG17 + MATJFG16 (MATJFG17Z1 był już zajęty: Anna + Elsa JDD40). EAN 5900805605743 (wiersz 583), sklep 151,99 (osobno 159,98), detal 179,98 / RON 262,98 / EUR 22,80 / Hurt 24,34 netto, koszt 79,16. 33x21x14 (pudełka jedno na drugim), 0,666 kg, lokalizacja C10-P1, grupa 7.
- Karta sklepu **38551** (kopia 37344 Anna: kat. 565, profil 55, kanały jak wzór), IsSet + 37344/37345, cecha 151 „JFG17, JFG16”, 145 „33 x 21 x 14 cm”. Galeria 16: miniatura + Anna 7 + Elsa 8. Opis z kart składników (2 lalki, 2 zwierzaki, 8 akcesoriów, lalki nie stoją samodzielnie, 3+).
- Miniatura v1 (lokalna: pudełka u góry, lalki na dole) — user: „do poprawy”. **v2 (29.11, wskazówka usera: „duże lalki, fajne zwierzaki, jak pudełka się nie mieszczą, to trzeba je odpuścić”):** ChatGPT najpierw wygenerował układ (lalki obok siebie ~85% wysokości, zwierzaki z kocykiem i miseczką z przodu, pudełka pominięte), ale na końcu odmówił (licencja Disney) i obraz zniknął. Złożone lokalnie według tego układu: lalka i grupa „zwierzak + kocyk + miseczka” to osobne części wycięć, pozycje i największą skalę znajduje `frz/szukaj2.py` (maski 1/8, odstęp 32 px, margines 24, zwierzaki w dolnym rzędzie, każdy przy swojej lalce), render `render.py` sprawdza na pełnej rozdzielczości (ekajtek: odstęp 26 px, margines 23; NaTropie Elsa po lewej: 21 / 22). Pudełka nie zmieściły się obok dużych lalek — poszły na osobne 2. zdjęcie galerii (`pudelka_frz.jpg`, obie w tej samej szerokości). Sklep 38551: miniatura v2 na 1. miejscu, pudełka na 2., reszta bez zmian (galeria 17).
- **Miniatury finalne (29.11, po kolejnych uwagach usera):** v3 (zbliżenie jak na wzorach usera: lalki ucięte dołem kadru, pudełka małe w rogu, zwierzaki w kolumnie) — „Elsa nie może patrzeć w dół i stać bokiem, potrzebne zdjęcie na wprost”. Elsa na wprost jest na karcie Allegro JFG16 (zdjęcie Mattela, `elsa/EKAJTEK-of-6.jpg`, wycięcie `thr=250` zachowuje pelerynę). Moje dwa prompty w ChatGPT (opisowe, z 7 zdjęciami) — odmowa „treści osób trzecich”; **user dał prosty prompt i przeszło** — jego obraz (lalki przodem obok siebie, wilczek i niedźwiadek z przodu na podstawkach, kocyki z miseczkami, bez pudełek) = miniatura **sklep + ekajtek** (`m_frz_gpt.jpg`, tło dobielone, margines ≥ 5 px; sprawdzone: twarze, stroje, akcesoria zgodne). Mój prosty prompt o wariant (zamiana lalek) też odmówiony, więc **NaTropie** = lokalna v4 (`n_frz_v4.jpg`: Elsa na wprost z przodu, Anna za nią, pudełka i zwierzaki w kolumnie po prawej). Podmiana skryptem `_frz-mini.js KONTO OFERTA plik` (images[0] + to samo zdjęcie w opisie). Oferty ACTIVE od 13:00 (karta LISTED).
- **Galerie i opisy (29.11, z usera):** zdjęcia z Amazona (link bez `/W/BW_MEDIAX_AVIF…/` = JPG; z tym fragmentem przeglądarka dostaje AVIF, którego sklep ani Allegro nie przyjmują): Anna z pudełkiem = miniatura karty 37344 i NaTropie 18523671543; wilczek z akcesoriami (skala wyrównana do zdjęcia niedźwiadka — miseczki równej wielkości) → 37344 + zestaw; Elsa w zabawie → 37345 + zestaw; zbliżenie niedźwiadka → 37345 + zestaw. Wysokość lalek „ok. 29 cm” (z dotychczasowych ofert i kart Allegro; Mattel jej nie podaje) w opisach sklepu (37344, 37345, 38551) i 6 ofert Allegro.
- **WZORZEC dla zestawów lalek (user 29.11):** (1) estetyczna miniatura wysokiej jakości — lalki przodem, duże, zwierzaki dobrze widoczne; (2) zdjęcia obu składników w tej samej jakości i skali → spójna galeria i opis; (3) galeria = zdjęcia ogólne + z zabawy + detale/zbliżenia (twarze, zwierzaki).
- **Allegro po porządkach w sklepie (29.11):** galeria obu ofert = galeria sklepu 38551 1:1 (12 zdjęć, parami Anna/Elsa; NaTropie z własną miniaturą v4), opis 7 sekcji [IMAGE, TEXT]: wstęp, Anna, Elsa, wilczek + akcesoria, niedźwiadek + akcesoria, zabawa we dwie, zawartość z pudełkami (`_frz-galeria.js`). **Cena 149,99** (user), NaTropie 157,49 — wysłane jak ręczna cena z ekranu Ceny (`reczna-cena.wyslij`), więc automat na ekajtek wyłączony (NaTropie i tak bez automatu). Zestaw jest też na Erli (agent erli-wystaw, 153,99 przy cenie 136,99 — worker Erli trzyma Allegro +5%).
- **Allegro (29.11):** cena 136,99 (user; ~5% poniżej składników 143,69), NaTropie 143,84 (×1,05). Nowa karta `7e80ea0b-3f9c-416d-88f4-2d67be102797` (kat. 307621 „Lalki z bajek”, marka Mattel 248811_1057384 przeszła bez blokady, Bohater Kraina Lodu, parametry jak karty JFG17/JFG16, GPSR z ofert składników). ekajtek **19170892312**, NaTropie **19170892893** (ta sama karta, 2 oferty = limit). Opis 6 sekcji [IMAGE, TEXT]: wstęp, Anna, Elsa, zwierzaki, miseczka, zawartość ze zdjęciem pudełek. Obie zgłoszone do automatu (`auto-wl.js`), reguły CZ/SK/HU dopięte. Skrypt `al-frz-wystaw.js` (kopia `al-hp4d-wystaw.js`). Pułapka: parametr 215906 „Elementy zestawu” odrzuca nawet krótki tekst („Zbyt długa wartość”) — pominięty.

## Rainbow High: salon fryzjerski + lalka Amaya Raine (2026-11-29)

**MGA567448Z2** „Rainbow High Salon fryzjerski + lalka Amaya Raine” (tw_Id 96896) = MGA567448 (salon bez lalki) + MGA569329 (lalka Amaya Raine z kremami i kredą). MGA567448Z1 był już zajęty (salon + Dia Mante). Amaya jest lalką ze zdjęć salonu (ten sam strój i buty), więc para jest naturalna. EAN 5900805605750 (wiersz 584), sklep 216,99 (osobno 227,98), detal 249,98 / RON 364,98 / EUR 29,28 / Hurt 30,00 netto, koszt 102,03. 40x31x23 (pudełka jedno na drugim), 1,98 kg, lokalizacja M2-I26, grupa 298.
- Karta sklepu **38559** (kopia 36241 = Z1: kat. 953, profil 55, grupa 112, kanały 1,3–8), IsSet + 29250/37995, cecha 151 „567448 + 569329”, 145 „41 x 31 x 23 cm”. Galeria 14 wg wzorca lalek (ogólne + zabawa + zbliżenia, parami salon/Amaya): miniatura → salon z Amayą → Amaya na fotelu → salon z akcesoriami → Amaya → akcesoria salonu → Amaya z akcesoriami → mycie włosów → kreda → farba → krem → dziecko z kolorowymi pasmami → Amaya na stojaku → oba pudełka. Pominięte: zdjęcie salonu z inną lalką (fioletowa), osobne pudełka. Wysokość lalki ok. 28 cm (11" wg MGA).
- **Miniatury z ChatGPT** (user: „do poprawy, otwórz okno czata — jedno bez pudełek, drugie z pudełkami jedno pod drugim nad fotelem”; pierwsze lokalne v1 odrzucone). Prosty prompt z 3 zdjęciami (salon z Amayą, Amaya, akcesoria) przeszedł bez odmowy (MGA, nie Disney). **A — sklep + ekajtek:** salon z lewej, Amaya z prawej, akcesoria na dole; pierwsza wersja miała 6 saszetek farby zamiast 5 — poprawione drugim promptem (sklep `eqpnzkzz.jpg`). **B — NaTropie:** duża Amaya z prawej, salon na dole z lewej, nad nim pudełko salonu i pod nim pudełko lalki; ChatGPT przerysował pudełka bez napisów, więc w ich miejsce wklejone prawdziwe zdjęcia pudełek (odstęp ≥ 20 px). Na butach lalki w B napisy niewyraźne (AI). Obie dopełnione marginesem ≥ 13 px. **Po decyzji usera (29.11) zamienione: B = sklep (`iseujspo.jpg`) + ekajtek, A = NaTropie.** Oferty ACTIVE od 16:15, karta LISTED. Zdjęcie obu pudełek po skosie (`zbaff5qa.jpg`) lokalne. Pliki w folderze notatek `miniatury/MGA567448Z2*.jpg`, podmiana na Allegro `_rb-mini.js` (images[0] + opis); karta Allegro zostaje ze starą miniaturą v1 (zmiana karty = zgłoszenie).
- **Allegro (user 29.11: 229,99):** nowa karta `fbbe5a6b-c966-4b9a-a83e-63b2c266fbe3` w kat. 321971 „Lalki modowe” (jak Z1), parametry skopiowane z karty Z1 (`babb6464…`, marka Rainbow High), podmienione EAN, kod „567448, 569329”, nazwa, elementy zestawu (≤ 25 znaków na wartość), dodane wymiary i waga. GPSR z ofert Z1. ekajtek **19171291841** 229,99, NaTropie **19171292874** 241,49 (×1,05), stan 50, galeria = sklep 1:1 (NaTropie z własną miniaturą), opis 8 sekcji [IMAGE, TEXT]: wstęp, salon + Amaya, salon, Amaya, mycie i farbowanie, stylizacja 4 w 1, pasma dla dziecka, zawartość z pudełkami. Reguły CZ/SK/HU dopięte, obie zgłoszone do automatu (`auto-wl.js`). Skrypt `C:\Users\Adm\al-rb-wystaw.js` + `rb-allegro.json`, stan `al-rb-stan.json`.

## Piratix: statki, forteca, skrzynia, pary Captain Packów (2026-11-30)

Prośba usera: dwa statki, statki + figurka niespodzianka (decyzja: **każdy statek osobno** z fortecą Golden Treasure), skrzynia + Sea Speeder, **3 pary Captain Packów kolejno** (A+B, C+D, E+F). Grupa 353 (z pierwszego składnika), lokalizacja z pierwszego składnika. Wymiary = pudełka jedno na drugim. Fortecy Golden Treasure (MAGI30165) brakuje w GT „Waga opakowania Tworzywa”, więc zestawy z nią są zakładane z `bez_wagi` (pole puste, reszta wag zsumowana). Captain Packi nie mają w GT ceny detalicznej, RON ani Hurtu, więc te poziomy w parach zostały puste. Jest tylko Specjalna 49,99 oraz EUR 7,56 dla C+D i E+F.

| Symbol | tw_Id | Skład | Sklep | EAN (wiersz) | Karta sklepu |
|---|---|---|---|---|---|
| MAGI30332Z1 | 96899 | Sky Hunter + Sea Crusher | 61,99 | 5900805605767 (585) | 38563 |
| MAGI30332Z2 | 96900 | Sky Hunter + forteca Golden Treasure | 42,99 | 5900805605774 (586) | 38564 |
| MAGI30356Z1 | 96901 | Sea Crusher + forteca Golden Treasure | 37,99 | 5900805605781 (587) | 38565 |
| MAGI30394Z1 | 96902 | skrzynia Monster Treasure + Sea Speeder | 47,99 | 5900805605798 (588) | 38566 |
| MAGI37027AZ1 | 96903 | Captain Pack Trident + Double Barrel | 49,99 | 5900805605804 (589) | 38567 |
| MAGI37027CZ1 | 96904 | Captain Pack Double Axe + Saw | 49,99 | 5900805605811 (590) | 38568 |
| MAGI37027EZ1 | 96905 | Captain Pack Hammer + Anchor | 49,99 | 5900805605828 (591) | 38569 |

- **Karty Captain Packów w sklepie istnieją: 38552–38557** (założone 29.11, każda ma 3 zdjęcia: pudło z zawartością, samo pudło, sama zawartość). W feedzie Google Merchant ich nie ma, bo mają cenę 0, więc wyszukiwanie po feedzie ich nie znajdzie. Szukaj w adminie: `GetProductsAjax?…&OrderBy=insertedDate&OrderByAsc=false` albo z filtrem `Filters[0].Field=name&Filters[0].Value=…`.
- **Karty sklepu**: kopia karty pierwszego składnika (kat. 1016, profil 57). IsSet + składniki, cecha 151 = numery katalogowe („30332 + 30356”, „37027A + 37027B”), 145 = wymiary paczki. Galeria: miniatura → zdjęcie obu pudełek (bez par Captain Packów, bo tam pudełka są na miniaturze) → zdjęcia składników parami. Opis wyłącznie z kart składników (Captain Packi: imiona figurek i broń na dziobie z kart 38552–38557).
- **Miniatury lokalne** (PIL, wycinki ze zdjęć kart sklepu, bez AI). Pudełka są prawdziwe. Na sklepie i ekajtek u góry stoją pudełka, na dole produkty. NaTropie ma układ odwrócony (produkty u góry, pudełka na dole, kolejność lewo/prawo zamieniona). Skrzynia NaTropie ma dużą otwartą skrzynię u góry. Silnik `px/uklad.py` układa rzędy z odstępem 30 px i marginesem 24 px. Pliki leżą w folderze notatek `miniatury/MAGI3…jpg` i `…-natropie.jpg`.
- **Pułapka:** na karcie skrzyni 38175 zdjęcia `sf45f14x.jpg` i `o4v00ruq.jpg` są identyczne. Allegro odrzuca ofertę z tym samym zdjęciem podanym dwa razy (422 „przekazane więcej niż jeden raz”), więc `o4v00ruq` zostało usunięte z galerii zestawu (karta sklepu 38566 też).
- **Allegro (ceny uzgodnione z userem 30.11):** kat. 322030 „Figurki” (jak oferty składników). Każdy zestaw ma nową kartę z EAN-em zestawu, a na niej ekajtek i NaTropie (×1,05). Parametry są z karty Sky Hunter `80d1ceab…` (marka Magicbox, przeszła bez blokady, taryfa 95030049) z podmienionym EAN-em, kodem producenta („30332, 30356”), wymiarami i wagą. Skala jest usunięta. GPSR pochodzi z ofert Sky Hunter. Opis składa się z sekcji [IMAGE, TEXT] (wstęp z `<h1>`, sekcja na składnik, akcja, zawartość ze zdjęciem pudełek). Reguły CZ/SK przelicznik + HU Cena Węgry, wszystkie oferty zgłoszone do automatu (`auto-wl.js`). Skrypt `C:\Users\Adm\al-px-wystaw.js` + `px-allegro.json`, stan `al-px-stan.json`.
  - Uwaga do cen: składniki na ekajtek kosztują 30.11 Sky Hunter 32,10, Sea Crusher 33,83, skrzynia 52,48, Sea Speeder 8,90, forteca 9,90. Pytanie o ceny zadałem z błędną liczbą (38,99 za statek), więc zestawy statków i skrzyni są na Allegro droższe niż suma składników osobno.

| Symbol | ekajtek | cena | NaTropie | cena | Karta Allegro |
|---|---|---|---|---|---|
| MAGI30332Z1 | 19174724152 | 69,99 | 19174728052 | 73,49 | ef114d48-8332-4e54-a420-04fe76889a72 |
| MAGI30332Z2 | 19174724892 | 44,99 | 19174728474 | 47,24 | b82a34c3-a99e-4360-8982-06f63145ddae |
| MAGI30356Z1 | 19174725139 | 44,99 | 19174728856 | 47,24 | 22742e43-be12-4368-bfd3-38389d079ffc |
| MAGI30394Z1 | 19174727416 | 64,99 | 19174729398 | 68,24 | 92474e9f-f11e-463f-b879-71219af65dc4 |
| MAGI37027AZ1 | 19174725760 | 49,99 | 19174729823 | 52,49 | 5dce316b-5ca7-44d5-b681-86cba03b241f |
| MAGI37027CZ1 | 19174726126 | 49,99 | 19174730444 | 52,49 | 8ce8f87e-474d-47ba-a3b8-9e1891b7fae7 |
| MAGI37027EZ1 | 19174726473 | 49,99 | 19174730906 | 52,49 | 52098130-8b0e-4e5c-93e8-f98e1456787d |

- **Aktywacja (30.11 wieczorem):** 12 z 14 ofert weszło w ACTIVE samo po zatwierdzeniu kart. MAGI37027AZ1 (obie oferty) zostało INACTIVE mimo karty LISTED, a ręczne ACTIVATE (`offer-publication-commands`) odpadało z błędem programu „Współpraca w Ochronie Praw” („zarejestrowany słowny znak towarowy… produkt innej marki”). **Winna nie była nazwa „Trident”**, bo została w nazwie karty, a oferta przeszła. Winne było któreś imię figurki z opisu (Captain Goldstar, Scary Jim, Terry Bite, Madame Moo, Captain Persigold, Al Pakino, Barney Bear, Mr Rufus; najbardziej podejrzane „Barney Bear” i „Al Pakino”). Po usunięciu imion z opisu (zostało „złoty kapitan i trzech piratów”) obie oferty aktywowały się od razu. Tytuł i opis tych dwóch ofert mają „Trójząb” zamiast „Trident”. Wniosek na przyszłość: przy blokadzie Ochrony Praw najpierw zdejmij imiona postaci z opisu, dopiero potem ruszaj tytuł.
- Automat podniósł zaraz po starcie ceny na ekajtek: 37027CZ1 i 37027EZ1 do 62,99, skrzynia 30394Z1 do 69,99 (stan 30.11 23:30).

## Strzałki N1 się kończą: zestawy bez dokładanych strzałek (od 2026-12-01)

NERF8636 „Nerf zestaw 10 strzałek N1” (24 szt., 5 rez. 01.12) siedzi w **21 kompletach**: Infinite NERF8631Z1–Z4, Gear Up NERF8633Z1–Z4, Strikeback NERG0218Z1–Z4, Pinpoint NERF8621Z1–Z3, Minecraft łuk NERG1120Z1–Z3 i same strzałki NERF8636Z1–Z3. Zaczynamy od Infinite (wyrzutnia ma własne 80 strzałek).

- **Otwarte ZK (status 7)**: tylko `ZK 140105/2026` (Allegro, 29.11) na NERF8631Z3 ×1. Na K4 stoją 2 zmontowane Z3 (1 zarezerwowany) — ten idzie po staremu, skład Z3 w Subiekcie zmieniamy dopiero po jego wysyłce.
- **Gdzie wystawione poza Allegro/Fenom/Erli**: tylko **Empik** (Z1–Z4 i NERF8636Z1–Z3). eMAG RO/HU/BG ma same pojedyncze produkty (NERF8631, NERF8638, NERF8639), Media Expert, Kaufland, Amazon — nic.
- **Skład w GT**: most nie edytuje kompletów (umie tylko zakładać) — usunięcie NERF8636 z kompletu robi człowiek w Subiekcie.
- **Miniatury** (PIL, `n1/` w scratchpadzie): wyrzutnia zawsze w pełnym rozmiarze i centralnie (zasada usera: „tarcza nie może jej spychać”), obok blok 80 strzałek z oficjalnego zdjęcia zawartości Hasbro (karta 36172, pierwsze zdjęcie), opaska na ręce jak było, dodatki z kart składników. Pliki: folder notatek `miniatury/NERF8631Z*-v4.jpg`, `nerf8631-komplet-v4.jpg`.
- **Sklep 36552 (Z1), 01.12**: nazwa „Nerf N Series Infinite F8631 80 strzałek + Opaska na strzałki”, miniatura `ymyg4pjg.jpg`, usunięte zdjęcie „30 + 3 paczki” (`dqkstrce.jpg`), opis bez „+30”, cecha 157 „80 + 30” → „80”, `ProductsSet.Ids` = 21539 + 36172 (wyrzucone karty strzałek 34986, 35490, 35491 — BaseLinker liczy stan zestawu ze składników). Cena bez zmian (129,99).

### Empik: edycja karty produktu importem P41

- Karta produktu (tytuł, opis, zdjęcia) to katalog Empiku, nie oferta. Zmienia się ją importem produktów **P41** (`POST /api/products/imports`, CSV `;`) w tym samym formacie co nasze 38 importów od 09.2026: `STR_GOLD;CATALOG_CODE;PELNY_TYTUL;OPIS_PRODUKTU_PELNY;EAN;ZDJECIE_OKLADKI_PRZOD_DUZY;VAT_VALUE;DODATKOWE_ZDJECIA_1..10;600;2404;34`. Zdjęcia jako linki do sklepu (`/services/picasso/thumb/…`). Nerf: kategoria `15-12-10-5-2`, VAT `7`, producent `600=AAAHQY`, marka `34=AAAAHH`, kolor `2404=AAABSL` (skopiowane z udanego importu NERG0993).
- **Opis Empik nie może zawierać słowa „pistolet”** (błąd 2031 w raporcie transformacji) — w wersji na Empik „wyrzutnia”.
- Status: P42 `/api/products/imports/<id>`, raporty `error_report`, `transformation_error_report`, `new_product_report`. Odrzucenia z historii: „EAN: Wartość jest już ustawiona w innym produkcie” (karta istnieje u kogoś innego), GS1 bez danych EAN.
- **Test Z1, 01.12**: import 9235531 odrzucony („pistolet”), **9235542** przeszedł transformację, status SENT — czeka na przetworzenie przez Empik (do rana). Do sprawdzenia: czy aktualizuje istniejącą kartę p1745483707 (tytuł, miniatura). Skrypty na SRV: `C:\Users\Adm\_n1empimp.js` (CSV + wysyłka, `--zapisz`), `_n1empst.js <import_id>` (status + tytuł z P31).
- **Wynik testu (02.12):** import 9235542 COMPLETE, „1 product synchronized”, trafił do `new_product_report` — ale karta p1745483707 na empik.com i w P31 **bez zmian** (stary tytuł, zdjęcia z 01.06.2026, opis z „+30”). Karta powstała w czerwcu, przed naszymi importami; **import P41 nie nadpisuje istniejącej karty Empiku**. Zmiana treści = zgłoszenie do Empiku albo nowy EAN (nowa karta).
- **Decyzja usera 02.12: oferta Empik NERF8631Z1 usunięta** (offer 208478610, import OF01 280642105, `update-delete=delete`, tryb NORMAL → `offer_deleted: 1`). Karta produktu zostaje w katalogu Empiku (jej nie da się usunąć), bez naszej oferty. Skrypt: `C:\Users\Adm\_n1empdel.js <SKU> [--zapisz]` (podgląd bez `--zapisz`), weryfikacja `_n1empof.js <import_id> <SKU>`.
- **02.12, decyzja usera: oferty Empik Z2–Z4 też usunięte** — NERF8631Z2 (208478641, import 280643393), Z3 (208655589, 280643396), Z4 (208655613, 280643402), każdy `offer_deleted: 1`. Na Empiku nie ma już żadnego zestawu Infinite; zostały pakiety samych strzałek NERF8636Z1–Z3.

### Edycja kompletu przez Sferę: `POST /api/komplet/edytuj` (02.12)

Most umiał tylko zakładać komplety. Doszła edycja (`Services/SferaKompletEdycja.cs`, model `KompletEdycjaRequest`): `{symbol, nazwa?, usun_skladniki:[tw_Id], podglad}`. Kolejno: `Towary.Wczytaj(symbol)` → `Skladniki.Element(i).Usun()` dla każdego składnika do usunięcia (kolekcja `Skladniki` NIE ma `Usun` — ma tylko `Element/Liczba/Dodaj/Wczytaj`; `Usun()` jest na elemencie, sprawdzone listą metod z biblioteki typów) → `Nazwa` → `Zapisz()`. Ceny, koszt (`CenaKartotekowa`) i pola własne nietknięte — zmiana kosztu przelicza poziomy wg narzutów. Most odmawia usunięcia ostatniego składnika i sprawdza liczbę składników po zmianie.

- Test Z_KAJTEK NERF8631Z1: zniknął tylko wiersz `tw_Komplet` strzałek (kpl_Id 4264), nazwa zmieniona, `tw_Cena`, EAN, flaga sklepu i liczniki `ins_ident` bez zmian.
- **Produkcja 02.12** (kopia mostu `C:\Users\Adm\most-komplet` przełączona na chwilę na OKITRADE, produkcyjny most nietknięty, potem z powrotem Z_KAJTEK i zatrzymana; zadanie `WMS-Most-Test-Komplet` zostaje do Z3): NERF8631Z1 → „Nerf N Series Infinite F8631 + opaska”, NERF8631Z2 → „Nerf N Series Infinite F8631 + cele + opaska”, NERF8631Z4 (nazwa bez zmian) — każdy bez NERF8636. Ceny i liczniki bez zmian. **Koszt kartotekowy nadal zawiera strzałki** (np. Z1 59,63) — analiza i Cennik liczą koszt ze składników/dostaw, nie z kartoteki kompletu.
- **NERF8631Z3 czeka**: ZK 140105/2026 (status 7) — po jego wysyłce usunąć NERF8636 i zmienić nazwę („+ 30strzałek + tarcza” → „+ tarcza”). Uwaga: na K4 stoją 2 zmontowane Z3 ze strzałkami; ten, który zostanie po wysyłce, przy rozmontowaniu oddałby składniki już wg nowego składu (bez strzałek).
- Kod mostu w repo (ten commit); na produkcyjny `:5000` trafi przy najbliższym `aktualizuj-most.cmd` po scaleniu do main.

### Sklep i Allegro NERF8631Z1–Z4 bez dokładanych strzałek (02.12)

- **Sklep**: 36553 (Z2), 36554 (Z3), 36557 (Z4) jak 36552: nowa miniatura (`2xt4wdva.jpg`, `qqa5zgz2.jpg`, `5dn4jdjz.jpg`), nazwa z „80 strzałek”, usunięte zdjęcia paczek strzałek (`dqkstrce.jpg` „30 + 3 paczki”, `m3x3prxa.jpg` „100 + 10 paczek”), opis bez „+30/+100”, cecha 157 → „80”. Z `ProductsSet.Ids` wyleciały wszystkie karty strzałek „do zestawu” (34986, 35484, 35485, 35490–35496 — Z4 miał ich 10). Z4 miał w opisie „+ elektroniczna tarcza”, której w zestawie nie ma — usunięte. Ceny bez zmian (Z1 129,99 · Z2 134,99 · Z3 139,99 · Z4 174,99).
- **Allegro** (skrypt `C:\Users\Adm\al-n1-popraw.js [EKAJTEK_Zn …] [--zapisz]`, podgląd bez `--zapisz`): 8 ofert — nowy tytuł (NaTropie inny niż ekajtek, wcześniej były identyczne), nowa miniatura (NaTropie: osobny układ, wyrzutnia z lewej, `mini/NERF8631Zn-nt.jpg`), z galerii zdjęcia paczek (`ff5839e4475f`, `951123e146b7`; w sekcji „Strzałki N Series N1” zamienione na stos strzałek `8aabf3f14f7a`), opis: `<h1>`, nazwa, „+ 30 strzałek N1” wyrzucone, specyfikacja „80 + 30/100” → „80”. Wszystkie PATCH 200, walidacja pusta. Status bez zmian (Z3 obie i Z4 NaTropie ENDED). Ceny bez zmian. Karty produktów Allegro (np. „Kod producenta: Zestaw N Series N1 + strzałki i opaska”) nietknięte — zmiana karty = propozycja, tylko za zgodą usera.

| | ekajtek | tytuł | NaTropie | tytuł |
|---|---|---|---|---|
| Z1 | 18132443132 | PISTOLET NERF N SERIES N1 KARABIN INFINITE 80 STRZAŁEK OPASKA NA RĘKĘ | 18135982098 | NERF N SERIES INFINITE WYRZUTNIA N1 + 80 STRZAŁEK + OPASKA NA STRZAŁKI |
| Z2 | 18132443250 | PISTOLET NERF N SERIES N1 INFINITE 80 STRZAŁEK OPASKA 6x CELE PIANKOWE | 18135982144 | NERF INFINITE N SERIES WYRZUTNIA 80 STRZAŁEK N1 + 6 CELÓW + OPASKA |
| Z3 | 18132442960 | PISTOLET NERF N SERIES N1 INFINITE 80 STRZAŁEK TARCZA ELEKTRONICZNA | 18135982038 | NERF INFINITE WYRZUTNIA N1 80 STRZAŁEK + ELEKTRONICZNA TARCZA 3 CELE |
| Z4 | 18132451784 | PISTOLET NERF N SERIES N1 INFINITE MEGA ZESTAW KAMIZELKA CELE 80 STRZAŁEK | 18135982188 | NERF INFINITE N1 DUŻY ZESTAW KAMIZELKA OKULARY BANDANA CELE 80 STRZAŁEK |

- Zostało: skład Z3 w Subiekcie po wysyłce ZK 140105/2026 (most testowy jak wyżej).
- **Erli (02.12)**: zestawów Infinite tam nie ma (szukane po externalId = nr oferty ekajtek i po SKU w 11 464 produktach). Jest sam blaster NERF8631 (17901210357) i pojedyncza paczka NERF8636 (17272909697, aktywna); pakiety NERF8636Z1–Z3 zarchiwizowane. Nic do zmiany.
- **BaseLinker (02.12, panel w Chrome)**: zestawy (Produkty → Zestawy, filtr „SKU zestawu”) NERF8631Z1 (ID 65488822), Z2 (65488823), Z4 (65488339) — usunięty składnik „Nerf N Series Zestaw 10 Strzałek N1 F8636” (ID 58955542; ×3 / ×3 / ×10), zapis „Zmiany zostały zapisane”. Liczba produktów w zestawie po zmianie: Z1 2, Z2 3, Z4 6; stan liczony przez Base skoczył z 0–4 do 417 szt. (ogranicza już wyrzutnia, nie strzałki). **Z3 (65488338, 5 produktów) bez zmian** — razem z Subiektem po wysyłce ZK 140105/2026. Nazwy zestawów w Base przychodzą ze sklepu (Z1 już nowa, reszta po synchronizacji).
- **Z3 też zmieniony (02.12, decyzja usera)**: Subiekt NERF8631Z3 → „Nerf N Series Infinite F8631 + tarcza”, bez NERF8636 (tw_Komplet kpl_Id 4270 usunięty, ceny i liczniki bez zmian; most testowy na chwilę na OKITRADE i z powrotem). BaseLinker 65488338: usunięte 3 wiersze strzałek (58955542 + karty „do zestawu 2/3” 60346251, 60346254), zostały tarcza + wyrzutnia. ZK 140105/2026: user dopisał klientowi NERF8636 ×3 osobną pozycją. **Uwaga na stan papierowy**: 2 zmontowane Z3 na K4 (RW-ką zdjęły po 3 paczki strzałek) — fizycznie strzałki leżą na półce, więc po wysyłce bez strzałek w zestawie GT pokazuje mniej NERF8636 niż na półce (do 6 paczek). Rozwiązanie: rozmontować te 2 Z3 w Subiekcie (PW składników) zanim pójdą.
- **Zrobione przez usera 02.12**: skład Z3 przywrócony ze strzałkami → rozmontowanie obu (PW 18597, PW 18598: wyrzutnia + tarcza + 3× NERF8636 każde) → strzałki znów usunięte ze składu → montaż 1 szt. bez strzałek (RW 18620 → PW 18599) pod ZK. Stan po: Z3 K4 1 (rez 1), NERF8636 K4 27, skład Z3 = NERF8631 + NERCHITAREL.

### Zasada: zmiana składu kompletu przy zmontowanych sztukach

Rozmontowanie w Subiekcie oddaje składniki według **aktualnego** `tw_Komplet`, nie według tego, z czego zestaw zmontowano. Przed zmianą składu sprawdź stan kompletu na K4; jeśli > 0: (1) skład jeszcze stary (albo przywróć usunięty składnik), (2) rozmontuj wszystkie sztuki i sprawdź PW, (3) zmień skład, (4) zmontuj tyle, ile trzeba pod otwarte ZK. Inaczej usunięty składnik „znika” ze stanu w papierach, choć leży na półce.

## Nerf: blastery + tarcza / cele / strzałki — 19 zestawów (2026-12-03/04)

**Analiza przed wyborem** (FS 365 dni, ok. 200 istniejących zestawów Nerf, średnia sprzedaż na zestaw): cele + strzałki (+opaska) 42 szt., tarcza + strzałki 35, sama tarcza 23, opaska + strzałki 22, same strzałki 15, pełny (kamizelka/okulary/bandana) 10. Przy blasterach Elite zestawy sprzedają w sumie 1–4× tyle co sam blaster (NERF0423: 299 vs 1369). Zestawy N1 słabo (3–24 szt./rok). **Stan liczony K4+K4G+MAG+LS (mag 4, 8, 1, 6)** — pierwsza wersja analizy pominęła K4G (mag 8) i zaniżyła stany (np. NERF4107 4 zamiast 332).

Decyzje usera: blastery N1 tylko z tarczą (Jadestrike, Cobaltfury, Flarefusion, Triple Action, Frostfusion), para Jadestrike + Cobaltfury z tarczą i NERF8639 (50 strzałek N1); zwykła tarcza NERCHITAREL (nie z siatką). Elite: wariant Z1 = cele NERCEL1 + 3× NERCHIELIT10 (+ opaska NEROPA200 przy Corrupterze, Claw i Fortnite HR; Sharkfire 2× strzałki), Z2 = NERCHITAREL + 3× NERCHIELIT10.

Sklep (poz. 3) = suma Specjalnych × 0,95 w dół do ,99; reszta poziomów = suma składników. Wymiary: pudło blastera + warstwa dodatków na wierzchu. `bez_wagi` (akcesoria nie mają wag opakowań w GT). Grupa 419, lokalizacja z pierwszego składnika (`lokalizacje-zestawow.js`). EAN-y z arkusza „eany GS1”, wiersze 596–614.

| Symbol | tw_Id | Skład | Sklep | EAN | Karta sklepu |
|---|---|---|---|---|---|
| NERF8962Z1 | 96957 | Corrupter + cele + 30 strz + opaska | 130,99 | 5900805605873 | 38890 |
| NERF8962Z2 | 96958 | Corrupter + tarcza + 30 strz | 144,99 | 5900805605880 | 38889 |
| NERF8645Z1 | 96955 | Sharkfire + cele + 20 strz | 74,99 | 5900805605897 | 38891 |
| NERF8645Z2 | 96956 | Sharkfire + tarcza + 30 strz | 106,99 | 5900805605903 | 38892 |
| NERF2464Z1 | 96951 | Claw Dual QS-4 + cele + 30 strz + **2 opaski** (04.12) | 114,99 | 5900805605910 | 38893 |
| NERF2464Z2 | 96952 | Claw Dual QS-4 + tarcza + 30 strz + **2 opaski** (04.12) | 138,99 | 5900805605927 | 38894 |
| NERF9715Z1 | 96959 | Optimus Primal + cele + 30 strz | 110,99 | 5900805605934 | 38895 |
| NERF9715Z2 | 96960 | Optimus Primal + tarcza + 30 strz | 133,99 | 5900805605941 | 38896 |
| NERG2863Z1 | 96963 | Jadestrike + tarcza | 88,99 | 5900805605958 | 38897 |
| NERG2864Z1 | 96965 | Cobaltfury + tarcza | 93,99 | 5900805605965 | 38898 |
| NERG2863Z2 | 96964 | Jadestrike + Cobaltfury + tarcza + 50 N1 | 163,99 | 5900805605972 | 38899 |
| NERFG3142Z1 | 96962 | Flarefusion + tarcza | 103,99 | 5900805605989 | 38900 |
| NERF9840Z1 | 96961 | Triple Action Pack + tarcza | 122,99 | 5900805605996 | 38901 |
| NERG3157Z1 | 96966 | Frostfusion + tarcza | 127,99 | 5900805606009 | 38902 |
| NERF8621Z4 | 96969 | Pinpoint + tarcza (dopisany 04.12) | 98,99 | 5900805606054 | 38907 |
| NERF4107Z1 | 96953 | Fortnite HR + cele + 30 strz + opaska | 190,99 | 5900805606016 | 38903 |
| NERF4107Z2 | 96954 | Fortnite HR + tarcza + 30 strz | 205,99 | 5900805606023 | 38904 |
| NERE8964Z1 | 96949 | Infantry Pack + cele + 30 strz | 124,99 | 5900805606030 | 38905 |
| NERE8964Z2 | 96950 | Infantry Pack + tarcza + 30 strz | 148,99 | 5900805606047 | 38906 |

NERE8964 (sam Infantry Pack) nie ma oferty na Allegro — jest tylko na eMAG, Empiku i Kauflandzie. NERF8621Z4: istniejący NERF8621Z1 (Pinpoint + tarcza + 3× NERF8636 za 99,99) ma strzałki N1 10 szt. na wyczerpaniu (5 szt.), stąd osobny zestaw bez strzałek.

Miniatury (19 szt., 1000×1000) leżą w `miniatury-nerf/` w worktree — każda pokazuje wszystkie strzałki zestawu (własne z pudełka blastera w ich kolorze + dokładane). **Infantry Pack ma 20 strzałek, nie 12** (pudełko i skład na karcie 32005; jedno zdjęcie pokazuje tylko 12) — miniatury NERE8964Z1/Z2 poprawione na 50.

**Karty sklepu (04.12): 38889–38907**, założone fetch-em z panelu (wzór = karta wyrzutni: kategorie, profil, producent, cechy; flagi i grupa NIE kopiowane). IsSet + karty składników: wyrzutnia, tarcza 23931, cele 21538, opaska 21539, strzałki 22570 („Strzałki do Nerf 30 sztuk” — jak w NERG1132Z2), N1 50 szt. 37794. Nazwy w formacie najnowszego rodzeństwa (NERG1132Z*): „Nerf ‹seria› Zestaw Pistolet/Karabin ‹model› ‹nr› + Elektroniczna Tarcza na 3 Cele + 30 strzałek” / „+ Piankowe Cele + Opaska na Strzałki + 30 strzałek”. Cechy: 145 = wymiary zestawu, 157 = strzałki „własne + dodatkowe” (np. „22 + 30”), przy tarczy 144 = Tak i 158 = „3 x 1,5V AA LR6 (brak w zestawie)”. Lokalizacja = `tw_Pole1` zestawu z GT. Paczkomat z wymiarów (bez Infantry 69 cm). NERF9840 nie ma kategorii na swojej karcie — zestaw dostał 615. Galeria: miniatura → zdjęcia wyrzutni (do 10) → tarcza 5 / cele 2 / opaska 2 / strzałki 1–2 / N1 50 szt. 3. Opis: wstęp z karty wyrzutni + co dokłada zestaw, „Wyjątkowe cechy zestawu:”, sekcje tarczy/celów/strzałek, „Zawartość zestawu:”, wymiary, wiek. Cena i stan 0 do BaseLinkera. Allegro — niżej.

**NERF2464Z1 i Z2 — 2 opaski (04.12, prośba usera: „dla dwóch graczy”).** Claw Dual QS-4 to dwa pistolety (wyglądają jak Fang), więc opaska NEROPA200 ×2 w obu (Z2 wcześniej bez opaski). Sklep: 38893 i 38894 — nazwy „… + 2 Opaski na Strzałki + 30 strzałek”, opisy, nowe miniatury (dwie ręce z opaskami symetrycznie, pięściami do siebie: Z1 pod celami, Z2 pod tarczą), w Z2 dopięta karta opaski 21539 i jej 2 zdjęcia. Subiekt (przez Sferę, kopia mostu na chwilę na OKITRADE): Z1 „Nerf Claw Dual QS-4 + cele + 30 strz + 2 opaski”, koszt 32,30, ceny 138,93 / 254,96 / **114,99** / 9,31 / hurt netto 10,55; Z2 „Nerf Claw Dual QS-4 + tarcza + 30 strz + 2 opaski”, koszt 40,91, ceny 169,93 / 284,96 / **138,99** / 11,73 / 14,79 — sprawdzone SQL-em. W BaseLinkerze zestaw musi mieć opaskę ×2 (karta sklepu nie niesie ilości składnika).

**Most: edycja kompletu umie też ilość, nowy składnik, koszt i ceny (04.12).** `POST /api/komplet/edytuj` przyjmuje dodatkowo `ustaw_skladniki:[{tw_id, ilosc}]` (istniejący → nowa ilość, brakujący → `Skladniki.Dodaj`), `cena_kartotekowa` i `ceny:[{poziom, brutto|netto}]` (te same wywołania co przy zakładaniu). Kolejność: usuń → ustaw → nazwa → koszt → ceny; odpowiedź oddaje `ceny_po` i `koszt_po`, a most sprawdza liczbę i ilości składników przed `Zapisz`. **Zmiana kosztu przelicza sama część poziomów** (test Z_KAJTEK: koszt 59,63 → 60 zmienił EUR 17,31 → 17,24), więc przy zmianie kosztu podawaj jawnie wszystkie 5 poziomów. Test Z_KAJTEK NERF8631Z1: ilość 1 → 2 + dodany NERCEL1 + koszt + cena → SQL zgodny, licznik `tw_Komplet` w `ins_ident` 4404 → 4405; przywrócenie dało `tw_Cena` identyczne z zrzutem sprzed testu. Testowa kopia (`C:\Users\Adm\most-komplet`) ma też niezacommitowany kod KFS/ZK z innych sesji — podmieniane tylko 2 pliki edycji (kopia poprzednich w `kopia-20261204`). Na produkcyjny `:5000` trafi przy `aktualizuj-most.cmd` po scaleniu do main.

### Allegro (04.12)

**Ceny (user 04.12: „chcę tu pójść tanio”, np. Corrupter + tarcza 129,99, Pinpoint + tarcza 109,99):** suma cen składników na ekajtek × 0,93, zaokrąglona do najbliższej końcówki 4,99 / 9,99 (składniki 04.12: tarcza 45,00, cele 14,99, opaska 9,99, 30 strzałek 14,99, 50 N1 19,89; Infantry Pack bez oferty → cena sklepu 89,99). **Fortnite HR = cena sklepu** (190,99 / 205,99), bo sam HR stoi na Allegro po 188,90 (automat) i reguła dawała więcej niż sklep. NaTropie = ekajtek × 1,05. Marża po kosztach Allegro 27–44% (HR ~50%).

- **Karta:** nowa na każdy zestaw, EAN zestawu, kat. **93564 Militarne**, marka **NERF**; parametry z karty Pinpoint `99cc6ff0…` (marka NERF) z podmienionym EAN, kodem producenta (= symbol zestawu), wymiarami i wagą z GT, serią; rodzaj (pistolety/karabiny), wiek z karty blastera, bohater Fortnite / Transformers z ich kart. Na kartę tylko miniatura ekajtek.
- **GPSR** z oferty blastera na tym samym koncie (Infantry Pack i Optimus — z Claw NERF2464). Infantry (69 cm) idzie cennikiem „Kurier i Packeta” (ekajtek 533ce914, NaTropie 7a3aac45), reszta jak zwykle (DHL Inpost Poczta).
- **Opis:** sekcje wyłącznie [IMAGE, TEXT]: wstęp z `<h1>` → blaster w 1–3 sekcjach (różne zdjęcia, cechy) → tarcza (2 sekcje) / cele / opaska(i) / strzałki → „Co dostajesz w zestawie” z miniaturą. Bez słowa „wyrzutnia” (pistolet / karabin / karabin snajperski / strzelba). Galeria: miniatura + blaster (przycięty tak, by całość ≤ 16) + akcesoria.
- **NaTropie:** inny tytuł, miniatura w układzie odwróconym (dodatki u góry, blaster na dole; `scratchpad/nz/mini_natropie.py`), ta sama karta (2 oferty na karcie — limit).
- **Pułapka:** G2863 i G2864 mają w sklepie to samo zdjęcie pod dwiema nazwami plików → ten sam URL Allegro → 422 „przekazane więcej niż jeden raz”. Skrypt usuwa duplikaty po URL i przepina na nie sekcje opisu.
- Reguły CZ/SK przelicznik + HU Cena Węgry, wszystkie 38 zgłoszone do automatu (`auto-wl.js`). Skrypt `C:\Users\Adm\al-nf-wystaw.js` (`--utworz`, `--natropie`) + `nf-allegro.json` (generator `scratchpad/nz/karty/gen_allegro.py`), stan `al-nf-stan.json`, status `nf-stan.js`. Po założeniu wszystkie INACTIVE (karty PROPOSED); **o 13:46 wszystkie 38 ACTIVE, karty LISTED** (~30 min, bez blokad Ochrony Praw — Fortnite/Transformers/Zombie w tytule przeszły przy karcie z marką NERF). NaTropie dało się założyć jeszcze na karcie PROPOSED.
- **Rodzaj (parametr 250227) — user 04.12: ekajtek = „pistolety” (lepsza kategoria niż karabiny), NaTropie = „karabiny”.** Allegro nie ma osobnej kategorii Pistolety (Militarne 93564 jest liściem), „Rodzaj” to filtr w specyfikacji. Ustawiane na poziomie OFERTY: PATCH `productSet[0].product.parameters` z **pełną** listą parametrów (sam Rodzaj = 422 „uzupełnij obowiązkowe”); karta w katalogu zostaje bez zmian, każda oferta pokazuje swoją wartość. Skrypt `C:\Users\Adm\nf-rodzaj.js [--natropie] [--zapisz]`; sprawdzone: 38/38 z właściwą wartością, wszystkie ACTIVE.
- **Tytuły ekajtek: „KARABIN” → „PISTOLET” (user 04.12)**, „KARABIN SNAJPERSKI” → „PISTOLET SNAJPERKA”, razem z `<h1>` opisu: NERF8962Z1/Z2, NERG3157Z1, NERF4107Z1/Z2, NERF8621Z4 (`C:\Users\Adm\nf-tytuly.js`). NaTropie bez zmian. NERF8621Z4 miał już przed zmianą inny tytuł niż założony („PISTOLET NERF SNAJPERKA PINPOINT KARABIN SNAJPERSKI + TARCZA ELEKTRONICZNA” — edycja spoza tego skryptu), nadpisany nowym.

| Symbol | ekajtek | cena | NaTropie | cena | Karta Allegro |
|---|---|---|---|---|---|
| NERF8962Z1 | 19188745108 | 109,99 | 19188760865 | 115,49 | 6e983645-b954-4b88-9136-8a78f27b4af5 |
| NERF8962Z2 | 19188742132 | 129,99 | 19188760006 | 136,49 | 5b256f77-9b3b-47d4-ae5f-99dc1fd46048 |
| NERF8645Z1 | 19188745701 | 74,99 | 19188762162 | 78,74 | e0492777-c2d3-49e8-bef2-f0b61941418b |
| NERF8645Z2 | 19188746152 | 99,99 | 19188762788 | 104,99 | 9ce3ffd3-e97d-45d0-a50f-dcc85f491c00 |
| NERF2464Z1 | 19188746673 | 109,99 | 19188763496 | 115,49 | 9faf8cc9-f17c-4547-9e35-e0287dbee8dc |
| NERF2464Z2 | 19188747207 | 139,99 | 19188764111 | 146,99 | ab592133-ddf2-4b3d-ab45-243da94f782a |
| NERF9715Z1 | 19188747999 | 99,99 | 19188764907 | 104,99 | ed875467-3ddc-4d57-a337-c72a4d710bb5 |
| NERF9715Z2 | 19188748496 | 124,99 | 19188765569 | 131,24 | ef138f9e-1610-46db-98e8-fafc556ddb0c |
| NERG2863Z1 | 19188749148 | 94,99 | 19188766144 | 99,74 | 95342ca7-8b2c-49b5-ba04-9725bb53ba1a |
| NERG2864Z1 | 19188749788 | 94,99 | 19188766647 | 99,74 | 19d6fb69-f0b1-4bba-852c-3e2fd2e5edad |
| NERG2863Z2 | 19188756315 | 164,99 | 19188767135 | 173,24 | ac2431ff-0e63-4f5e-875a-3fcc63bc0a08 |
| NERFG3142Z1 | 19188750496 | 109,99 | 19188767734 | 115,49 | cf0991c2-5f59-4d7a-abdd-fbbcb2c98b2a |
| NERF9840Z1 | 19188751117 | 134,99 | 19188768302 | 141,74 | ebb15488-0b86-40eb-9585-276962312f7d |
| NERG3157Z1 | 19188752071 | 129,99 | 19188768833 | 136,49 | 543a4f2f-f8be-42ca-b4af-70bfb7b59d8d |
| NERF4107Z1 | 19188752717 | 190,99 | 19188769536 | 200,54 | 0b9de4b6-f307-494c-ad0c-c37521a9803c |
| NERF4107Z2 | 19188753221 | 205,99 | 19188770031 | 216,29 | c9d0fdce-e186-4dec-b04d-73c641f6e127 |
| NERE8964Z1 | 19188753773 | 109,99 | 19188770551 | 115,49 | dd54e112-66c0-42ea-a966-abe81d71e833 |
| NERE8964Z2 | 19188754281 | 139,99 | 19188770999 | 146,99 | 4c574c65-54a8-43c2-bbb0-3429f5cdf796 |
| NERF8621Z4 | 19188754888 | 109,99 | 19188771673 | 115,49 | e37d2a31-f138-4571-83be-b945780ec2f7 |


### Furby + Furby Minis 12-pak HASG1951 (2026-12-04)

Pomysł usera: pojedynczy Furblet + 12-pak figurek, Złoty Blask + 12-pak i Złoty Blask + słabo sprzedający się Furblet + 12-pak. Furblety dobrane spośród tych, które mają ≥ 250 szt. i ≤ 9 szt. FS w 30 dni (Moo-Boo 540 szt. / 1 w 30 dni — on też idzie do trójki ze Złotym). HASG1951: Specjalna 48,99, 138 szt. dostępne, 35 szt. w 30 dni — **12-pak jest wąskim gardłem**, wszystkie 10 zestawów ciągnie z tej samej puli.

| Symbol | tw_Id | Skład | EAN (wiersz) | Sklep | Karta | Allegro ekajtek |
|---|---|---|---|---|---|---|
| HASF9703-G1779Z2 | 96976 | Moo-Boo + 12-pak | 5900805606061 (615) | 79,99 | 38912 | 78,99 — 19189692611 |
| HASG1435Z1 | 96977 | Boo-Kin + 12-pak | …6078 (616) | 79,99 | 38909 | 78,99 — 19189693947 |
| HASF9703-G1402Z2 | 96972 | Bub-Lee + 12-pak | …6085 (617) | 93,99 | 38910 | 102,99 — 19189694416 |
| HASF9703-G1613Z1 | 96974 | Loo-Lay + 12-pak | …6092 (618) | 83,99 | 38913 | 82,99 — 19189695002 |
| HASF9703-G1399Z1 | 96971 | Too-Koo + 12-pak | …6108 (619) | 80,99 | 38908 | 80,99 — 19189696354 |
| HASF9703-G1612Z2 | 96973 | Hoo-Lah + 12-pak | …6115 (620) | 83,99 | 38917 | 82,99 — 19189697136 |
| HASG3364-G3368Z1 | 96980 | Ber-Ree + 12-pak | …6122 (621) | 77,99 | 38914 | 77,99 — 19189698345 |
| HASF9703-G1698Z2 | 96975 | Bam-Boo + 12-pak | …6139 (622) | 76,99 | 38911 | 78,99 — 19189698919 |
| HASG1938Z6 | 96978 | Złoty Blask + 12-pak | …6146 (623) | 245,99 | 38915 | 278,99 — 19189700379 |
| HASG1938Z7 | 96979 | Złoty Blask + Moo-Boo + 12-pak | …6153 (624) | 278,99 | 38916 | 313,99 — 19189701014 |

- Sklep = suma Specjalnych × 0,95 → pełne zł − 1 gr; Allegro jak w Furby z 25.11 (dwupak ok. 5 % pod sumą cen składników na ekajtek, Złoty = suma − 10 zł).
- Wymiary: pudełka jedno na drugim (Furblet 13x10x6 na 12-paku 16x13x5 → 16x13x11; Ber-Ree 16x13x10; Złoty 24x23x18, z Furbletem obok 12-paka na Złotym 24x23x19). Baterie ręcznie: `3;LR44;T`, `4;AA;N`, `4;AA;N + 3;LR44;T` (12-pak bez baterii).
- Lokalizacje skopiowane ze składnika 1 skryptem `lokalizacje-zestawow.js` (podgląd → `--zapisz`, tylko puste pola). Jednorazowy UPDATE pisany od ręki został zablokowany przez klasyfikator — do pól GT używać tego skryptu.
- Miniatury lokalnie bez AI (wycięte zdjęcia ze sklepu: maskotki + 12 figurek u góry, pudełka pod nimi w realnych proporcjach) — kopie w notatkach `miniatury/furby-minis-2026-12-04/`.
- **Karty sklepu 38908–38917**: wzór = karta pierwszego składnika (kat. 94), cechy 145 (wymiary) i 151 (symbole składników, np. `G1779, G1951`) nadpisane, galeria ≤ 16 = miniatura + do 6 zdjęć Furbleta + figurki (Złoty: 10 jego + 5 figurek; Z7: 7 + 3 Moo-Boo + 5). Cena i stan 0 — czekają na BaseLinkera.
- **Allegro ekajtek**: `C:\Users\Adm\al-fu2-wystaw.js` + `fu2-allegro.json`, stan `al-fu2-stan.json` (kopia `al-fu-wystaw.js`: kategoria 19474, nowa karta z EAN-em zestawu, GPSR z oferty pierwszego składnika). Automat repricera zgłoszony przez `auto-wl.js` (`fu2-auto.js`), reguły CZ/SK przelicznik + HU „Cena Węgry” po ACTIVE (`--dokoncz`). Zysk na ofercie 12–15 zł (Furblet + 12-pak; Bub-Lee 27 zł), Złoty 63 / 73 zł. Ten sam dzień, prośba usera — **NaTropie ×1,05** na tych samych kartach (`C:\Users\Adm\al-fu2-nt.js`, stan `al-fu2-nt-stan.json` osobno od ekajtek, żeby nie ścigać się o plik z `--dokoncz`): inny tytuł („ZESTAW FURBY FURBLETS X INTERAKTYWNY + 12 FIGUREK FURBY MINIS”, Złoty „…MÓWI PO POLSKU…”), miniatura odwrócona (pudełka u góry, maskotki pod nimi, `C:\Users\Adm\fu-img\SYM-nt.jpg`), GPSR z oferty składnika na NaTropie, reguły CZ/SK/HU i automat od razu. Oferty 19189721974 (Moo-Boo 82,94), 19189723281 (Boo-Kin 82,94), 19189723752 (Bub-Lee 108,14), 19189724796 (Loo-Lay 87,14), 19189722688 (Too-Koo 85,04), 19189726784 (Hoo-Lah 87,14), 19189725266 (Ber-Ree 81,89), 19189724312 (Bam-Boo 82,94), 19189725718 (Złoty + 12-pak 292,94), 19189726189 (Złoty + Moo-Boo + 12-pak 329,69). Oferta NaTropie dała się założyć na karcie, zanim oferta ekajtek przeszła z INACTIVE w ACTIVE; Allegro dokleja do galerii (gdy < 16 zdjęć) zdjęcie karty na koniec — u Ber-Ree 15/14.
- **Miniatury v3 (uwaga usera 04.12: „figurki otaczają Furbleta, cała powierzchnia, bez pudełka”; „duży Furby zawsze musi być duży”)**: każda z 12 figurek wycięta osobno ze zdjęcia 12-paka, maskotka DUŻA w środku (~62% kadru, Złoty 60–64%), figurki tej samej wielkości wieńcem po obwodzie, bez nachodzenia (greedy: 12 punktów na obwodzie kwadratu, wspólny rozmiar zmniejszany, aż wszystkie się zmieszczą), margines 5 px. Z7: Złoty w środku, Moo-Boo większy w prawym dolnym rogu. Próba w ChatGPT (konto usera) dała prawie to samo — user wybrał wersję lokalną. **Tylko ekajtek** (decyzja usera: „NaTropie zostaw standard” — tam zostaje miniatura z pudełkami u góry). Podmiana w ofertach skryptem `C:\Users\Adm\fu2-mini.js` (1. zdjęcie + oba użycia w opisie, w jednym PATCH-u; stara/nowa w `al-fu2-stan.json`, klucze `mini_stara`/`mini3`). Karty sklepu 38908–38917: podmienione samo 1. zdjęcie (reszta galerii, skład i IsSet bez zmian).

### Frozen Spin&Reveal Anna + Elsa — istniejący komplet poprawiony (2026-12-07)

**MATHXD27-HTG25** (tw_Id 91685, MATHXD27 Anna + MATHTG25 Elsa) istniał od wcześniej (sprzedaż FS 02–03.2026, karta sklepu **36159**), ale bez wymiarów i lokalizacji (nie trafiał do BaseLinkera), z polami własnymi skopiowanymi z jednej lalki (0,318 kg, „op. zbiorcze 2”), sklep 164,99 (drożej niż osobno 152,98), RON = PLN. EAN **5906088209807** spoza naszej puli 5900805 — na Allegro jest pod nim karta produktu b820ff3d („…ZESTAW LALKA ELSA ELZA I ANNA AKCESORIA”), więc decyzja usera: poprawić istniejący, nie zakładać nowego.
- **Ceny** przez kopię mostu z edycją kompletu (`most-komplet` na chwilę na OKITRADE, potem z powrotem Z_KAJTEK i zatrzymana): detal 169,98 / RON 221,98 / **sklep 144,99** / EUR 17,53 / Hurt 21,26 netto, koszt 61,29 (wcześniej 71,56).
- **Pola własne** (UPDATE istniejącego wiersza `pw_Dane` 5477164, z warunkiem na stare wartości): Wymiary 32x25x12 (pudełka obok siebie), Waga produktu 0,636, opakowania tworzywa 0,001 / karton 0,15 / zbiorcze 0,332, „Ilość w op. zbiorczym” wyczyszczona. **Lokalizacja** z MATHXD27: E6-P4 / M2-G19-P4(86).
- **Miniatura** (wzór Frozen MATJFG17Z2): obie lalki duże, przodem, z wyciętych zdjęć producenta; akcesoria każdej lalki po jej zewnętrznej stronie (Anna: grzebień, korona, naszyjnik, buty; Elsa: naszyjnik, Snowgie, różdżka, torebka, sandały), buty u góry — tam lalki są węższe, więc kadr wypełnia się bardziej. Bez pudełek; dla NaTropie dawna miniatura karty z pudełkami (`25jrfcp2.jpg`).
- **Allegro** na istniejącej karcie b820ff3d: ekajtek **19198935892** (148,99 = ok. 5 % pod sumą ofert składników 157,08; zysk 24,90), NaTropie **19198936822** (156,44 ×1,05; zysk 30,24). Opis 9 sekcji [IMAGE, TEXT]: wstęp → Anna → Elsa → jak działa „zakręć i odkryj” → scena z naklejkami → prezent (+ „lalki nie stoją samodzielnie”) → zbliżenia twarzy → podsumowanie. Skrypt `C:\Users\Adm\al-an-wystaw.js EKAJTEK|NATROPIE [--utworz]` + `an-allegro.json`, stan `al-an-stan.json`; reguły CZ/SK/HU i automat od razu.
- **Karta sklepu 36159** (była już zestawem: IsSet, składniki 34918 + 36124, lokalizacja E6-P4): nowa miniatura `5cdrbudt.jpg` na 1. miejscu (stara z pudełkami zostaje jako 2.), nazwa bez podwójnej spacji, opis przepisany wg szablonu (2 akapity, cechy, zawartość, wymiary, wiek; bez tabeli), cecha 145 = 32 x 25 x 12 cm. Cena przyjdzie z BaseLinkera (Specjalna 144,99).

### Aqua Gelz — 3 zestawy, miniatury z korzyściami przez ChatGPT (2026-12-07)

Składniki: Colossal XXL SIM082451 (82,99, hit: 1156 szt./30 dni), Deluxe „Magiczna przemiana” DUMDD48936 (69,99), Deluxe Knight Cast / Zamek Rycerski SIM69872 (64,99). Wagi Colossala i Knight Casta w GT były „1” bez przecinka → decyzja usera: 1 kg, poprawione na „1,0” (UPDATE istniejących wierszy `pw_Dane`). Przy okazji poprawka w `zestawy-tworzenie-model.js` (`formatKg`): suma w pełnych kg zapisuje się „2,0”, nie „2” (commit cca076c + test).

| Symbol | tw_Id | Skład | EAN (wiersz) | Sklep | Karta | Allegro ekajtek / NaTropie |
|---|---|---|---|---|---|---|
| SIM082451Z1 | 96998 | Colossal + Zamek Rycerski | 5900805606160 (625) | 140,99 | 40832 | 19199830700 (166,99) / 19199838016 (175,34) |
| SIM082451Z2 | 96999 | Colossal + Deluxe | 5900805606177 (626) | 144,99 | 40833 | 19199833959 (154,99) / 19199838640 (162,74) |
| DUMDD48936Z1 | 96997 | Deluxe + Zamek Rycerski | 5900805606184 (627) | 127,99 | 40834 | 19199837260 (139,99) / 19199839180 (146,99) |

- Wymiary = pudełka jedno na drugim (36,5x31x19 / 36,5x30,5x16 / 31x31x25), wagi 2,0 / 1,84 / 1,84 kg, lokalizacja z 1. składnika (`lokalizacje-zestawow.js`, odtworzony po wyczyszczeniu scratchpada).
- **Miniatury z korzyściami (prośba usera: „ciekawe miniatury pokazujące korzyści, z chatem”)**: ChatGPT na koncie usera najpierw zrobił pełny kadr (pudła + zawartość + 3 okrągłe medaliony: wlewanie żelu do foremki, figurka w wodzie / świecąca w ciemności, dziecko z figurkami), ale **przerysował pudła (proporcje do 15 % inne)**, więc czysta podmiana nie wychodziła. Działa: poprosić o ten sam kadr z **górnymi 42 % całkowicie białymi** i nad treścią z ChatGPT wkleić lokalnie prawdziwe zdjęcia pudeł (`sklej.py`: pudła w rzędzie, treść skalowana do tej samej szerokości, margines 5 px). Pilnować treści medalionów — przy Colossal + Deluxe ChatGPT wstawił smoka z zestawu Zamek; poprawione prośbą na rybkę. Pobranie PNG z chatgpt.com (fetch blob → `<a download>`) za zgodą usera.
- NaTropie: miniatura lokalna (prawdziwe pudła u góry, zawartość pod nimi), tytuł „ŻELOWE FIGURKI 3D AQUA GELZ 2 ZESTAWY …”.
- Allegro: nowe karty w kat. 93663 z parametrami karty 1. składnika (marka, rodzaj, wiek, certyfikaty, GPSR) i podmienionym EAN-em, wymiarami, wagą i kodem; ceny ekajtek = suma ofert składników na ekajtek × 0,95, NaTropie × 1,05. Skrypt `C:\Users\Adm\al-aq-wystaw.js EKAJTEK|NATROPIE [--utworz] [SYM]` + `aq-allegro.json`, stan `al-aq-stan.json`; reguły CZ/SK/HU i automat od razu.
