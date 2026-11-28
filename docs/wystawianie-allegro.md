# Wystawianie ofert Allegro z WMS: badanie i plan (2026-11-17)

Krok 4 procesu: towar jest już w Subiekcie (oznaczony „Sklep internetowy”), w sklepie poszukiwaczefrajdy.pl i w BaseLinkerze / Sellasist. Teraz trzeba go wystawić na Allegro. Wszystkie pomiary niżej zrobiłem **tylko odczytem** na SRV (skrypty `C:\Users\Adm\al-sonda*.js`). Nie powstała żadna oferta ani szkic.

## 1. Co już mamy

**Uprawnienia są.** Tokeny obu kont w `pricing.db` (`allegro_tokeny`, aplikacja „WMS Price”) mają dziś zakres:
`sale:offers:read/write`, `sale:settings:read/write`, `profile:read`, `billing:read`, `orders:read`, `payments:read`, `shipments:read`, `campaigns`, `ads`.
`sale:offers:write` wystarcza do `POST /sale/product-offers`. **Nie trzeba ponownie autoryzować kont ani zmieniać aplikacji.**

**Odczyty działają:** `GET /sale/products?phrase=<EAN>&mode=GTIN&language=pl-PL`, `GET /sale/products/{id}`, cenniki dostaw, warunki zwrotów i reklamacji, producenci GPSR, osoby odpowiedzialne, `POST /pricing/offer-fee-preview` (prowizja przed wystawieniem). `GET /offers/listing` (ceny konkurencji) nadal daje 403. Ceny rywali bierzemy z Niezbędnika jak w repricerze.

## 2. Jak dziś wyglądają nasze oferty (wzór dla nowych)

Sprawdzone na najnowszych ofertach (ekajtek z 16–17.11, NaTropie z 26.10–9.11) i 25 ofertach Hasbro. Wszystkie mają ten sam kształt:

| Pole | ekajtek | NaTropie |
|---|---|---|
| `productSet[0].product.id` | produkt z katalogu Allegro (UUID), `quantity 1` | jw. |
| `external.id` | **SKU = symbol GT** | jw. |
| `name` | własny tytuł WIELKIMI LITERAMI z kodem modelu (`PLAYMOBIL … 71270`) | jw. |
| `description` | własny: zdjęcie + `<h1>` + akapity | jw. |
| `parameters` | tylko `Stan=Nowy` | jw. |
| `delivery.shippingRates` | „DHL Inpost Poczta” (2835 z 2965), „Kurier i Packeta” (127) | „DHL Inpost Poczta” (1875), „Kurier i Packeta” (88) |
| `delivery.handlingTime` | `PT0S` | jw. |
| zwroty / reklamacje / gwarancja | „Warunki zwrotów” / „Warunki reklamacji PoszukiwaczeFrajdy” / „Gwarancja na okres 24 miesięcy” | „Warunki zwrotów” / „Reklamacje” / „Gwarancja” |
| `payments.invoice` | `VAT`, `taxSettings` 23% PL | jw. |
| `responsibleProducer` | id z listy konta (99 wpisów, np. Playmobil, Hasbro) | osobna lista (90) |
| `safetyInformation` | `TEXT`, zwykle „Nie nadaje się dla dzieci w wieku poniżej 36 miesięcy.” (22/25 Hasbro), czasem dłuższa lista GPSR | jw. |
| rynki dodatkowe | business-pl, cz, sk, hu, business-cz: `APPROVED`, ceny przeliczone przez Allegro | jw. |
| `stock.available` | **ograniczone do 50** (1355 ofert = 50, 729 1–9, 879 10–49, 1 > 50) | jw. (956 = 50) |

Identyfikatory (cenniki, warunki, producenci) są **inne na każdym koncie**, więc trzymamy je w konfiguracji per konto, nie w kodzie.

## 3. Kto pilnuje stanu (pytanie 2)

Oferty Allegro **nie idą przez Sellasist, tylko przez BaseLinker** (wiadomo z pamięci repricera; SubLinker BL ↔ GT). Stan na Allegro to stan GT ucięty do 50. Wygląda to na ustawienie synchronizacji BaseLinkera („maksymalna ilość”), bo 729 ofert ma realne 1–9 szt., czyli stan jest synchronizowany. **WMS nie ma tokenu API BaseLinkera**, więc nie sprawdzi powiązania sam.

Wniosek: ofertę założoną przez WMS trzeba **powiązać w BaseLinkerze z produktem magazynu**. Dopiero wtedy BL aktualizuje jej stan. BL ma import ofert spoza systemu i automatyczne powiązania (po SKU / EAN). Nasza oferta niesie `external.id` = SKU, jak wszystkie obecne, więc powiązanie po SKU powinno zadziałać. To **trzeba potwierdzić na ofercie testowej** w panelu BL. Tak samo jak przy eMAG / Kauflandzie w Sellasist: WMS zakłada ofertę, człowiek podpina ją raz, a ekran ma w historii odhaczenie „podpięte”. Dla Allegro odhaczenie znaczy „podpięte w BaseLinkerze”.

Do czasu powiązania WMS powinien wystawiać **ilość = min(stan dostępny, 50)**, czyli tyle, ile postawiłby BL.

## 4. Pokrycie katalogu (pytanie 3)

Pomiar 17.11 na OKITRADE, konto ekajtek:

- towary rodzaj 1 z EAN-em i stanem dostępnym ≥ 4 (próg z ekranu „Do wystawienia”): **4 324**;
- bez oferty na ekajtek: **2 397** (z tego `tw_SklepInternet = 1`: **401**); bez oferty na obu kontach: **2 391**;
- próbka 80 z tych 2 397 (co n-ty po `tw_Id`): **67 (84%) ma produkt Allegro z dokładnie naszym EAN-em**, wszystkie w statusie `LISTED` (Allegro: najszybsza publikacja). 3 dały inny produkt, 10 nic.
- Spośród 19 towarów sklepowych w próbce 16 ma produkt. **Tylko 1 z 67 miał już ofertę** w jakimkolwiek statusie (HASF0231-F1913 na NaTropie). Reszta nie ma oferty nawet zakończonej, więc to nie jest „wznów starą”.

Szacunek: **~2 000 towarów** da się dopiąć do istniejącej karty Allegro (~340 sklepowych). Przykłady z próbki: MGA566977 LOL Remix Hair Flip (**360 szt.**, nie ma go na Allegro), NIC83264 TMNT Raphael (82), HASE5556-E5579 Captain America (41), ZUR6701 Metal Machines (40).

Wąskie gardło jest to samo co na innych rynkach: **waga i wymiary w GT**. Z 16 sklepowych trafień komplet ma 8.

Zastrzeżenie: 85 ofert ekajtek i 241 NaTropie ma SKU niedopasowane do GT. Część „braków” może więc być wystawiona pod innym SKU. Allegro i tak sprawdza duplikat (ten sam produkt, to samo konto) przy walidacji asynchronicznej.

## 5. Ceny i marża

Kalkulator Allegro już istnieje (rynek „Allegro”, prowizja per oferta, Ads 1,32% ekajtek, dopłata Smart). `pricing/pas.js` liczy pas dla kolumny `ALLEGRO_EKAJTEK` także dla towaru bez oferty, np.:

| SKU | koszt | min | max | prowizja (podgląd) | nasze inne ceny |
|---|---|---|---|---|---|
| HASE5556-E5579 | 14,76 | 32,99 | 49,48 | 14,16% | Empik 39,99 |
| MGA566977 | 16,05 | 35,99 | 53,98 | 11,09% | Amazon PL 59,99, Empik 55,99 |
| NIC83264 | 13,04 | 29,99 | 44,98 | 14,17% | Amazon PL 54,99, Empik 43,99 |
| ZUR6701 | 21,32 | 49,99 | 74,98 | 14,16% | Empik 42,99 |

Prowizję liczy `offer-fee-preview` z kategorią produktu przed wystawieniem, a nie stała stawka. Cenę rynku daje Niezbędnik (1 sprawdzenie na EAN z pakietu 5000).

## 6. Proponowany plan wdrożenia

Wpasowane w istniejący ekran Ceny → „Do wystawienia” (`pricing/katalogi*.js`, `pricing/wystawianie*.js`, `routes/ceny-wystawianie.js`):

1. **Katalog**: rynek `allegro:EKAJTEK` (i ewentualnie `allegro:NATROPIE`) w `RYNKI_KATALOGU`. Skan po EAN-ie: `GET /sale/products?mode=GTIN`, bierzemy produkt, którego parametr „EAN (GTIN)” zawiera nasz EAN (nie pierwszy wynik). Zapis do `katalog`: `produkt_id` (UUID), `nazwa`, `kategoria_id`, status produktu; `mamy` = jest oferta SKU w dowolnym statusie (`GET /sale/offers?external.id=`). Limit Allegro ~9000 zapytań/min na konto, więc 12 tys. EAN to kilka minut w nocnym oknie.
2. **Cena startowa** = max(min pasa, cena rynku z Niezbędnika), jak `cenaStartowa`; bez danych rynku = min pasa. **Rynek zawsze po wariantach EAN: bez zer wiodących, z „0” i z „00”** (zasada usera 17.11, `wariantyEan` / `zWariantami` w `pricing/konkurencja-allegro.js`). To samo przy szukaniu produktu w katalogu Allegro (`mode=GTIN`): pytamy o każdy wariant, a wyniki łączymy. Niezbędnik tylko dla pozycji zaznaczonych na ekranie, nie dla całego katalogu (pakiet).
3. **Treść oferty** (`ofertaAllegro` w `wystawianie-model.js`, czysta funkcja z testami):
   - `productSet: [{ product: { id }, quantity: { value: 1 }, responsibleProducer: { id }, safetyInformation: { type: 'TEXT', description } }]`;
   - **sygnatura (`external.id`) = nasze SKU, czyli symbol GT, ZAWSZE** (wymóg usera 17.11). Bez niej repricer nie dopasuje oferty do towaru (`oferty.tw_id` po SKU), a BaseLinker nie powiąże jej ze stanem. Pusta albo inna sygnatura = blokada wysyłki. Po wystawieniu sprawdzamy, że Allegro ją zapisało;
   - `sellingMode` BUY_NOW, cena PLN; `stock.available` = min(dostępne, 50);
   - `delivery` = „DHL Inpost Poczta”; „Kurier i Packeta”, gdy nie mieści się w paczkomacie C (64×41×38, ≤ 25 kg, ta sama reguła co klasa Empik; **reguła do potwierdzenia przez usera**); `handlingTime PT0S`;
   - zwroty / reklamacje / gwarancja, faktura VAT, rynki dodatkowe: jak na obecnych ofertach konta (id z konfiguracji);
   - `parameters` Stan=Nowy; `publication.status` ACTIVE.
   - **Producent GPSR**: id producenta z listy NASZEGO konta, wybrany jak w naszych ofertach tej marki (najczęstszy `responsibleProducer` wśród ofert z tym samym prefiksem SKU / marką katalogu). Brak dopasowania = blokada „dodaj producenta w Allegro”. Nie zakładamy producentów automatem, bo lista konta ma ręczne duplikaty (Hasbro ×4).
   - **Tytuł i opis**: patrz decyzje niżej.
4. **Wysyłka**: `POST /sale/product-offers` → 201 albo 202 + `/operations/{id}` (303 → id oferty). Odmowa walidacji to wynik zapisany w `wystawienia.opis`. Przed zapisem robimy `offer-fee-preview`.
5. **Po wystawieniu**: sync listy Allegro w workerze (`dopnijWystawione`) widzi ofertę i włącza automat wg reguł `POST /automat` (wysyłka cen Allegro działa od 19.10). Historia ma odhaczenie „podpięte w BaseLinkerze”.
6. **Kolejność**: jedna oferta testowa ręcznym skryptem → powiązanie w BL i sprawdzenie, czy stan się synchronizuje → kod + `allegro:EKAJTEK gotowe:true` → paczka.

## 7. Decyzje usera (2026-11-17)

1. **Konto:** test na **ekajtek**.
2. **Tytuł:** WIELKIMI LITERAMI i **sprzedażowy**, z wykorzystaniem limitu 75 znaków. Sklep dostaje nazwę techniczną, zgodną z katalogiem; Allegro dostaje tytuł pod wyszukiwanie: postać po polsku i po angielsku, wysokość, wyróżnik (tarcza), marka, kod modelu.
3. **Opis:** **własny, w sekcjach, każda sekcja ze zdjęciem — zawsze `[IMAGE, TEXT]`: zdjęcie po LEWEJ, tekst po prawej, w każdej sekcji bez wyjątku** (zasada usera 23.11, powtórzona 28.11: „nigdy nie układamy raz lewo raz prawo”). Żadnych sekcji naprzemiennych ani z samymi zdjęciami. Wzór obecnych ofert: sekcja 1 = zdjęcie + `<h1>` **= tytuł oferty** + wstęp, sekcja 2 = zdjęcie + „Najważniejsze cechy” (lista), sekcja 3 = zdjęcie + „Zawartość zestawu” + wymiary / wiek / kod. Treść: karta sklepu, katalog Allegro i karty z innych rynków. Piszemy tylko to, co tam stoi, bez dopisywania cech.
4. **Cennik dostaw:** reguła potwierdzona: nie mieści się w paczkomacie C → „Kurier i Packeta”, inaczej „DHL Inpost Poczta”.
5. **Rynki CZ/SK/HU:** tak, **od razu z regułą „Przelicznik cen”** (EXCHANGE_RATE, `644bd75d07bd9c00ddaf5786`, domyślna na koncie). Nasze obecne oferty mają ceny CZ/SK/HU, ale `GET /sale/price-automation/offers/{id}/rules` = 404 „brak reguł”, więc ceny ustawiono raz, bez reguły. Nowa oferta: rynki dodatkowe w `publication.marketplaces.additional` bez cen. Potem sprawdzamy reguły oferty, a gdy ich nie ma, przypisujemy przelicznik przez `POST /sale/offer-price-automation-commands` (cz, sk, hu). Do sprawdzenia na teście: czy reguła na rynku zagranicznym nie blokuje repricera (`zmianaCeny` odrzuca oferty z regułą na `sellingMode` bazowym).
6. **Powiązanie w BaseLinkerze:** do sprawdzenia na ofercie testowej.

## 7a. Produktyzacja: wybór produktu katalogu (kluczowe, uwaga usera)

Zła karta = oferta pod cudzym towarem (lekcja z Kauflandu: TEF82380 dostał kartę zestawu garnków pod naszym EAN-em). Reguły, wszystkie muszą przejść, inaczej pozycja jest zablokowana do decyzji człowieka:
- **EAN dokładny:** nasz EAN (po `normalizujEan`, 12↔13 cyfr) jest wśród wartości parametru „EAN (GTIN)” produktu. Nie bierzemy pierwszego wyniku wyszukiwania.
- **Jeden kandydat:** więcej niż jeden produkt z naszym EAN-em = wybór człowieka na ekranie (nazwy, zdjęcia, kategorie obok siebie).
- **Kod modelu:** kod z symbolu GT (`HASE5556-E5579` → `E5579`) występuje w nazwie, „Kodzie producenta” albo opisie produktu. „Kod producenta” w katalogu bywa inny (tu `2577121`), więc sam ten parametr nie wystarczy. Brak kodu wszędzie = ostrzeżenie, nie blokada (nie każdy towar ma kod w symbolu).
- **Sztuki:** „Liczba sztuk” = 1, a w nazwie nie ma „zestaw / komplet / N szt. / pak”, chyba że towar GT też jest zestawem. Multipak pod pojedynczym EAN-em to najczęstsza pułapka.
- **Marka:** parametr „Marka” zgodny z marką towaru (prefiks symbolu / kartoteka). „bez marki” = blokada.
- **Status:** `LISTED` (Allegro: najszybsza publikacja). `PROPOSED` / inne = ostrzeżenie.
- **Wymiary:** parametry produktu (wys./szer./gł.) nie mogą przeczyć wymiarom opakowania w GT o rząd wielkości (cm↔mm).
- **Nigdy kategoria „Pozostałe”** (zasada usera 17.11): produkt, którego kategoria albo każda dozwolona kategoria podobna (`category.similar` z `/sale/products/{id}`) kończy się na „Pozostałe”, jest zablokowany. Oferta z produktem może stać tylko w kategorii produktu albo w jednej z podobnych. Przy dobrej kategorii podobnej wybieramy ją (np. Triominos: „Planszowe > Logiczne i edukacyjne”, a nie „Planszowe > Pozostałe”). Gdy dobrej nie ma, zostaje **propozycja zmiany kategorii produktu** (`POST /sale/products/{id}/change-proposals`; Allegro ją weryfikuje, obowiązuje limit zgłoszeń, a elementów „zaufanych” nie da się zmienić). Wysyłamy ją dopiero za zgodą usera. Nerf (wyrzutnie, lasery) ma iść do **Dziecko > Zabawki > Militarne** (93564); tam stoi 284 z naszych 300 ofert NER* z laserem, pistoletem albo blasterem.
- Flagi z wyszukiwania zapisujemy do katalogu: `hasProtectedBrand` (marka chroniona: parametry karty edytuje tylko marka; przy Hasbro = true, a nasze oferty Hasbro istnieją, więc to nie blokada), `aiCoCreatedContent` (parametry karty uzupełniało AI, mniej wiarygodne).

Pomiar na teście: EAN 5010993596133 → dokładnie 1 produkt (`6fc1a748…`, Hasbro, 1 szt., LISTED, E5579 w opisie). Wyszukiwanie po frazie znajduje jeszcze 3 karty „Captain America 24 cm” z innymi EAN-ami (dwie „bez marki”). Właśnie dlatego dobieramy wyłącznie po EAN-ie.

## 7b. Miniatura i galeria (uwaga usera: „miniatura też jest ważna”)

Pierwsze zdjęcie oferty Allegro **jest tym samym obrazkiem co pierwsze zdjęcie karty w sklepie**: kompozycja 1:1, produkt duży, pudełko mniejsze. Sprawdzone na HWHHPC07 (identyczny obraz) i Playmobil 71270 (pudełko, jak w sklepie). Reguła:
- **galeria oferty = galeria karty w sklepie, w tej samej kolejności** (miniatura → produkt → lifestyle → pudełko na końcu, zasady sklepu z `docs/wystawianie-sklep.md`). Zdjęcia wgrywamy do Allegro po URL-u (`POST https://upload.allegro.pl/sale/images {url}`), bo opis może pokazywać tylko zdjęcia z galerii oferty;
- zdjęcia karty katalogu Allegro tylko awaryjnie. Ich pierwsze zdjęcie to często samo pudełko albo zdjęcie amatorskie (u E5579 jest zdjęcie figurki w pudełku zrobione telefonem);
- **miniatura zestawu (user 28.11):** zawsze z **pudełkiem każdego składnika** obok złożonych produktów (Ron + Hogwarts Express = 2 pudełka); przy 3+ składnikach dodatkowo zdjęcie wszystkich pudełek w galerii; **nic nie stoi na innym przedmiocie ani na nie nachodzi** (rzędy, ≥ 20 px odstępu), wycięcia bez białej obwódki (sprawdź na powiększeniu);
- **zasady usera dla grafik (17.11):** w miniaturze bez nakładanych logotypów (np. czerwone logo Hot Wheels), pudełko zawsze w całości, jeden dominujący produkt. **Napisów na grafikach nie przerabiamy** („zostaw oryginały”). Grafiki z tekstem w innym języku niż polski **pomijamy na Allegro PL**, a w sklepie zostają. Gdy galeria karty sklepu zmieni się po wystawieniu, podmieniamy ją w ofercie PATCH-em (`images` + zdjęcia w sekcjach opisu), za zgodą usera;
- **towar bez karty w sklepie nie idzie na Allegro**: nie ma miniatury w naszym stylu, a krok 2 procesu (sklep) i tak poprzedza krok 4.

## 8. Oferta testowa (do wystawienia po zgodzie usera)

**HASE5556-E5579** „Figurka Hasbro Avengers Captain America 24 cm”, EAN 5010993596133, konto **ekajtek**:
- produkt Allegro `6fc1a748-b786-40b6-8908-7a22278ef17e` (LISTED, kategoria 322030), brak naszej oferty na obu kontach w żadnym statusie;
- stan dostępny 41 szt., waga 0,2 kg, wymiary 25,5×13×5 cm (paczkomat → „DHL Inpost Poczta”);
- producent „Hasbro” `8f14d06c-521d-4203-96bf-3b379418f4da` (19 z 25 naszych ofert Hasbro), bezpieczeństwo „Nie nadaje się dla dzieci w wieku poniżej 36 miesięcy.”;
- koszt 14,76 zł, pas Allegro 32,99–49,48 zł, prowizja 14,16%; propozycja **39,99 zł** (jak nasz Empik), albo cena z Niezbędnika po 1 sprawdzeniu;
- ilość 41;
- tytuł (72 zn.): **MARVEL AVENGERS DUŻA FIGURKA KAPITAN AMERYKA 24 CM Z TARCZĄ HASBRO E5579**;
- galeria ze sklepu: `u4um0ge1.png` (miniatura: pudełko + figurka), `hzyvqzmj.jpg` (figurka), `zxjenrr5.jpg` (pudełko); 3 sekcje opisu, każda ze swoim zdjęciem;
- rynki business-pl, CZ, SK, HU, business-cz z przelicznikiem.

### Wynik testu (2026-11-17 14:34, za „tak” usera)

**Oferta 19130199688** (https://allegro.pl/oferta/19130199688): ACTIVE od razu, sygnatura `HASE5556-E5579` zgodna, 39,99 zł, 41 szt., „DHL Inpost Poczta”, 3 sekcje opisu (zdjęcie + tekst), pierwsze zdjęcie = miniatura ze sklepu.

Lekcje do kodu:
- `publication.marketplaces.base` jest tylko do odczytu: w zapytaniu = 422 `UnknownJSONProperty` „...base” i nic nie powstaje. `publication.marketplaces.additional` przechodzi, ale jest **przestarzałe** (ostrzeżenie `DeprecatedField`): o rynkach zagranicznych decyduje **cennik dostawy**. „DHL Inpost Poczta” obejmuje pl, business-pl, cz, business-cz, sk, hu, więc wystarczy cennik. W kodzie tego pola nie wysyłamy.
- Odpowiedź 202 → `/operations/{id}` 303 po ~5 s, oferta ACTIVE. Ostrzeżenie `SAFETY_INFO_DESCRIPTION_SUGGESTED_DATA_VERIFICATION_NEEDED` to formułka o odpowiedzialności sprzedawcy, nie błąd.
- **Rynki zagraniczne po wystawieniu: PENDING** (business-pl, CZ, SK, HU, business-cz), bez reguł (`/rules` = 404). `POST /sale/offer-price-automation-commands` z „Przelicznikiem cen” na cz/sk/hu → SUCCESS w 0,6 s, reguły widoczne w `/rules`, ceny wyliczone: **222 Kč, 9,08 €, 3 310 Ft**. Na rynku bazowym `priceAutomation` = null, więc repricer (`zmianaCeny`) może zmieniać cenę PLN.
- **Allegro dokleja do galerii zdjęcia karty katalogu**: wysłaliśmy 3 zdjęcia, oferta ma 6. Nasze 3 są pierwsze (miniatura się zgadza), za nimi 3 z katalogu, w tym amatorskie zdjęcie figurki w pudełku. **Wyłącznika nie ma** — ani w API (`POST /sale/product-offers` nie ma takiej flagi), ani w ustawieniach. Moderacja Allegro na forum: zdjęcia katalogu dochodzą „w drugiej kolejności”, a na kontach firmowych nie wliczają się do limitu 16, więc pełną galerią się ich nie wypchnie. **Działa PATCH po wystawieniu**: `PATCH /sale/product-offers/{id} { images: [nasze] }` → 200, galeria = 3, po minucie dalej 3 (17.11, user: „usuń”). Kod: po 303 z operacji porównać `images` z wysłanymi i PATCH-em zdjąć nadmiar.
- **`<h1>` = tytuł oferty** (user 17.11, zgodnie z poradnikami: H1 powtarza tytuł z frazami kluczowymi, jeden H1 w opisie). Zmienione tym samym PATCH-em. Na starszych ofertach H1 to nazwa techniczna ze sklepu; tych nie ruszamy.
- Wgranie zdjęcia po URL-u daje adres Allegro po skrócie treści: miniatura sklepu `u4um0ge1.png` dostała ten sam adres co zdjęcie z katalogu, bo to ten sam plik.
- Do zrobienia przez człowieka: **powiązać ofertę w BaseLinkerze** i potwierdzić, że BL zmienia jej stan. Test był skryptem, więc oferty nie ma w tabeli `wystawienia`. Sync repricera dopnie ją do `oferty` przy następnym przebiegu.

Skrypt: `C:\Users\Adm\al-wystaw-test.js` (bez flagi = podgląd treści; `--wyslij` = wgranie zdjęć → `POST /sale/product-offers` → operacja → przelicznik). Po wystawieniu: sprawdzić ofertę na allegro.pl i rynki CZ/SK/HU, powiązać w BaseLinkerze i potwierdzić, że BL zmienia jej stan.

## 9. Dobre praktyki Allegro: co już robimy, co dołożyć (przegląd 2026-11-17)

Źródła: dokumentacja Allegro dla deweloperów, poradniki integratorów (Base, Shoper, iFirma) i forum Allegro. Oficjalnego dokumentu Allegro „jak pozycjonować” nie ma, więc punkty bez źródła Allegro traktujemy jako wskazówki.

| Praktyka | U nas | Do zrobienia w kodzie |
|---|---|---|
| Miniatura na czystej bieli (RGB 255, nie 250–254, inaczej szara ramka), bez tekstu, logo i ikon, produkt duży | sklep: rogi 255,255,255 na 4/4 sprawdzonych | sprawdzać rogi pierwszego zdjęcia przed wysłaniem (≠ 255 = ostrzeżenie) |
| Tytuł: najważniejsze frazy na początku, marka + model + rodzaj + wyróżnik, tylko o tym przedmiocie, bez „promocja / okazja” | WIELKIE LITERY, sprzedażowy (decyzja usera) | szablon tytułu + słownik zakazanych słów. Wielkie litery: część poradników odradza, regulamin nie zakazuje, a ~5 000 naszych ofert ma tak od lat |
| `<h1>` = tytuł, jeden H1 | od 17.11 | w szablonie opisu |
| Więcej zdjęć (co 6. oferta na Allegro ma jedno; limit 16, zdjęcia katalogu się nie wliczają) | cała galeria sklepu | — |
| Opis w sekcjach zdjęcie + tekst, konkret (zawartość, wymiary, wiek) | tak | — |
| Parametry kompletne: wpływają na filtry i trafność | oferta dziedziczy parametry z produktu katalogu. U E5579 komplet, u Playmobil 71270 puste „Marka / Wiek / Płeć” | w doborze produktu oceniać kompletność parametrów (więcej pustych = gorsza karta). Uzupełnić się ich nie da przy `hasProtectedBrand` |
| Smart! (decyduje cennik dostaw) | test: `GET /sale/offers/{id}/smart` → `fulfilled: true` | po wystawieniu sprawdzić Smart; brak = ostrzeżenie w historii |
| Szybka wysyłka | `handlingTime PT0S` | — |
| CTR i konwersja liczą się do trafności (klikalność miniatury, cena wobec rynku) | cena startowa = max(min, rynek) | cena z Niezbędnika przy zaznaczonych pozycjach |
| GPSR: producent + informacje o bezpieczeństwie | tak | — |
| Brak duplikatów (jedna oferta na produkt i konto) | sprawdzamy `external.id` we wszystkich statusach | + sprawdzić produkt katalogu wśród naszych ofert |

## 10. Pierwsze oferty po teście (2026-11-17 ~15:30, polecenie usera „wystaw te 3”)

Trzy nowe karty sklepu (38209–38211, założone tego dnia), konto ekajtek, skrypt `C:\Users\Adm\al-wystaw3.js` (galerie w `al-galerie.json`):

| SKU | Oferta | Cena | Szt. | Galeria |
|---|---|---|---|---|
| MGA5402398 Pixel Petz Corgi | 19130281598 | 59,95 (rynek; min 44,99) | 50 | 14 ze sklepu |
| MGA540304 Pixel Petz Dalmatyńczyk | 19130282731 | 53,98 (rynek; min 44,99) | 50 | 13 ze sklepu |
| PLA71082 Playmobil Dragons Kruszka | 19130283666 | 69,99 (min; rynek 59,99 poniżej) | 50 | 6 ze sklepu |

Wszystkie: ACTIVE, sygnatura = SKU, przelicznik na CZ/SK/HU (3 reguły), Smart! spełniony, galeria bez zdjęć katalogu. Cena rynku z Niezbędnika (najniższa oferta „nowy” poza naszymi kontami). Ahsoka FUN64534 pominięta: dwa produkty Allegro z tym samym EAN-em, wybór należy do człowieka (§7a).

Oferta testowa 19130199688 po 20 min: galeria dalej 3 zdjęcia (Allegro nie dokleja ponownie), rynki zagraniczne APPROVED.

**Błąd ceny rynku przy Pixel Petz (zgłoszenie usera 17.11).** Strona produktu Corgi pokazywała 62 oferty od 44,50 zł, a mój raport z Niezbędnika 22 oferty od 59,95 zł. Przyczyna: pytałem tylko o EAN-13 `0035051540298`, a większość ofert ma kod zapisany jako 12-cyfrowy UPC `035051540298`. Po tym zapisie Niezbędnik daje 40 ofert od 29,99 zł (42,75 Lilusia2024, 44,50 RMFBestPrice). Repricer robi to dobrze (`zWariantami` w `pricing/konkurencja-allegro.js`: 12↔13 cyfr, wszystkie EAN-y produktu), ale skrypt wystawienia go ominął. **W kodzie cena rynku idzie wyłącznie przez `zWariantami` + `FILTRY` z konkurencja-allegro**, nigdy przez gołe `zlecRaport([ean])`. Dalmatyńczyk z wariantem: najtańszy „nowy” 53,98 (ProDealPolska), czyli tyle, ile wystawiliśmy.

**Wdrożenie 17.11 ~16:30 (za „tak” usera):** `d5c75b7` na main, `git pull` na SRV, restart WMS-Pricing o 15:31 czasu serwera (worker liczy z nowymi wariantami). WMS-Node NIE był restartowany, żeby nie przerywać pracy Zebr w dzień. Karta oferty na ekranie Ceny łączy wyniki po starej liście wariantów do najbliższego restartu WMS-Node. Corgi 19130281598: 59,95 → **44,99 zł** (minimum), `ustawCene` bezpośrednio, przelicznik od razu przeliczył CZ/SK/HU: 250 Kč / 10,22 € / 3 725 Ft.

## 11. Decyzje usera dla 20 kandydatów (strona przeglądu, 17.11 ~16:00)

Strona: https://claude.ai/artifact/5apjKQwzjpiwShpVUAeYLf (kolekcja `decyzje`). Wszystkie czekają na kartę w sklepie (galeria i miniatura stamtąd).

| Decyzja | Towary (cena wpisana przez usera) |
|---|---|
| **Wystawić (10)** | FPHMC30-HTN50 25,99 · FPHMC30-HTN52 26,00 · GOL6454 169,89 · HWHHWCC14 158,98 (karta 861729d9 „Bagażnik 2w1 20 aut”; 1 gr pod konkurencją, user 17.11) · HWHHWCC9B 129,00 · MAGI12765 13,99 · NER0072 75,99 · NER0314 96,99 · PLA71510 128,99 · TRU21658 157,43 (1 gr pod jedyną konkurencją: -ELEKTRO-OUTLET- 157,44 + 50 zł dostawy; user 17.11) |
| Później (5) | BATMAX164010, BP561021, PLA71463, SLH98643, SPIN20151457 |
| Pominąć (3) | LEG71046, LEG71047, MATN3242 |
| Bez decyzji (2) | LEG71045, SPIN20154229 |

Uwagi usera: **NER0314** — zmienić kategorię na Militarne (pistolety), sprzedawać jako pistolety laserowe na podczerwień. **NER0072** — kategoria Militarne; „generalnie nigdy nie wystawiamy w kategorii Pozostałe”. Obie karty katalogu stoją w „Dziecko > Zabawki > Plastyczne > Pozostałe” (93654) i **nie mają kategorii podobnych**, więc do wystawienia potrzebna jest propozycja zmiany kategorii produktu na Militarne (§7a).
Kategorie pozostałych 8 są w porządku (Samochody i pojazdy, Figurki, Klocki > Plastikowe, Słuchawki > Przewodowe, Planszowe > Logiczne i edukacyjne).

**Wystawione 17.11 ~17:00** (karty sklepu 38212–38220 od sesji sklepu, galerie tylko z polskimi grafikami, skrypt `C:\Users\Adm\al-wystaw7.js`, ceny ze strony przeglądu):

| SKU | Oferta | Cena × szt. | Status |
|---|---|---|---|
| FPHMC30-HTN50 | 19130563312 | 25,99 × 32 | ACTIVE |
| FPHMC30-HTN52 | 19130564013 | 26,00 × 32 | **ENDED**: aktywowana 16:11:31 UTC, zakończona 16:15:24 z `endedBy: USER`, bez błędów walidacji. Zakończył ją ktoś z konta albo integracja działająca jako konto (BaseLinker?), nie my |
| GOL6454 | 19130572880 | 169,89 × 50 | ACTIVE |
| HWHHWCC14 | 19130573933 | 158,98 × 50 | ACTIVE |
| HWHHWCC9B | 19130574687 | 129,00 × 50 | ACTIVE. Karta katalogu nazywa się „Rack N' Track”, ale jej opis to Rack N' Truck z pętlą na 44 auta, więc ten sam towar |
| MAGI12765 | 19130575483 | 13,99 × 50 | ACTIVE |
| PLA71510 | 19130576909 | 128,99 × 3 | ACTIVE |

Wszystkie aktywne: sygnatura = SKU, „DHL Inpost Poczta” (paczkomat C), przelicznik CZ/SK/HU, Smart!. Wstrzymane: **TRU21658** (na koncie nie ma producenta GPSR Trust; trzeba go dodać w Allegro — dane są w karcie katalogu: Trust International B.V., Dordrecht) oraz **NER0314 / NER0072** (karta w „Plastyczne > Pozostałe”, potrzebna propozycja zmiany kategorii na Militarne).

**Wszystkie 7 ofert z 17.11 ~17:00 są ENDED (stan sprawdzony 17.11 22:55 czasu SRV).** Przyczyna (zasada usera przekazana przez sesję sklepu): **towar musi mieć w Subiekcie „sprzedaż w sklepie internetowym” (`tw_SklepInternet = 1`)**. Inaczej BaseLinker nie dostaje dla niego stanu, a oferta bez stanu jest od razu wyłączana (Allegro zapisuje `endedBy: USER`, bo BL działa jako konto). Flagi nie miały HTN50, HTN52, HWHHWCC14, HWHHWCC9B, MAGI12765, PLA71510. GOL6454 ma flagę, a też jest ENDED; najpewniej flaga przyszła po wyłączeniu albo BL jeszcze nie ma produktu. Oferty z flagą sprzed wystawienia (Captain America, Pixel Petz ×2, Kruszka) są ACTIVE.

**Warunek wstępny wystawienia na Allegro: `tw_SklepInternet = 1` w GT** (sprawdzany przed wysyłką, brak flagi = blokada). Do tego **cena Specjalna (poziom 3, `tc_CenaBrutto3`) w Subiekcie nie może być zero** (zasada usera 18.11). Tę cenę sklep bierze jako swoją, co potwierdza feed. **Detaliczna (poziom 1) może być zero** (decyzja usera 18.11), poziomy walutowe (Emag_RO, EUR, Hurt) też. *Poprawka 18.11:* HTN50, HTN52, HWHHWCC9B, MAGI12765, NER0072 i NER0314 mają zero w Detalicznej, a nie w poziomie 3. Poziom 3 mają 24,99 / 24,99 / 69,99 / 9,99 / 69,99 / 89,99, czyli równo z ceną sklepu, więc ten warunek spełniają. Pomiar 18.11 dla towarów z flagą i stanem: poziom 3 = 0 nie ma żaden. Wznowienie zakończonych ofert (komenda ACTIVATE) robimy dopiero po oflagowaniu i za zgodą usera, razem z podmianą galerii HWCC14 / HWCC9B.

**Galerie HWCC do podmiany (stan sklepu 18.11, przekazane przez sesję sklepu).** Na kartach Fenom zdjęcia są już bez napisów i nakładanych logo, zgodnie z regulaminem Allegro. Jedyny wyjątek: zdjęcie chłopca z logo Hot Wheels na ścianie zostaje, tak zdecydował user. Przy wznowieniu bierzemy dokładnie te pliki, w tej kolejności (URL `https://poszukiwaczefrajdy.pl/services/picasso/thumb/<nazwa>`):
- HWHHWCC9B (karta 38216, 10 zdjęć): 34fycxog.png, 1tj1jjdx, ygwkvz4k, bcnhalau, 43vepybw, m4gusi1a, fjftf4qq, fyaithhw, ptmw2keq, qgk14nja (.jpg).
- HWHHWCC14 (karta 38215, 7 zdjęć): n2b4uovz, lo2peem2, mjkf2jzu, rimyeiqf, bgucs55g, i2a5fnhn, n4ss3qhw (.jpg). Usunięte zostały zdjęcia „STORE 20 CARS”, „LAUNCH 4 CARS” (na niebieskim tle) i „4 LANES/CARS NOT INCLUDED”, bo napis zasłaniał produkt albo zdjęcie było duplikatem.
- Uwaga: przy wznowieniu Allegro potrafi dokleić zdjęcia z katalogu (tak było przy MAGI12765), a PATCH ich nie usuwa. Po wznowieniu trzeba sprawdzić galerię.

## 12. HASB5995 i lista „sklep bez Allegro” (18.11)

**HASB5995** (Optimus Prime B5995, flaga i cena 69,99 w GT, 502 szt.) → oferta **19131744429**, 89,99 zł × 50 (cena od usera; jedyna konkurencja PiasecznoZabawki 226 zł). Po utworzeniu INACTIVE, ACTIVE od 23:26 UTC (aktywacja trwała ~10 min, tak jak przy HTN52), a po 20 min nadal aktywna. Skrypt `C:\Users\Adm\al-wystaw1.js`.

**Lista do przeglądu:** https://claude.ai/artifact/NovmQ5TdwtUKps8xwhZGKH (kolekcja `decyzje`: decyzja, karta, cena, uwagi). Dane: `C:\Users\Adm\al-lista.js` → `al-lista.json` (feed Google Merchant sklepu, „in stock”: 4 045 towarów; z tego **1 366 bez aktywnej oferty ekajtek**). Proces osobny na SRV (`Invoke-CimMethod`), ~30 min, Niezbędnik ~2 tys. sprawdzeń.

| Grupa | wszystkie | stan ≥ 4 |
|---|---|---|
| Gotowe do wystawienia | 131 | 39 |
| Rynek pod minimum | 79 | 30 |
| Wybór karty (kilka pod EAN-em) | 11 | 6 |
| Kategoria „Pozostałe” | 3 | 2 |
| Oferta ekajtek zakończona / nieaktywna (do wznowienia) | 29 | 11 |
| Brak karty Allegro | 66 | 39 |
| Braki w danych | 1 047 | 184 |

Braki w danych to głównie **waga w GT (987)**, dalej wymiary (150), EAN (80), flaga i cena internetowa (po 13). 943 z 1 366 ma kartę Allegro.

## 13. Wystawienie z listy „sklep bez Allegro” (18.11, decyzje usera z listy)

Decyzje z listy (kolekcja `decyzje`, 18.11 ~02:48): **35 × „wystawić”**, 1 × pominąć (NERE9533FFP), 1 bez decyzji (NERE8964). Ceny wpisane przez usera, wszystkie ≥ nasze minimum Allegro. Skrypt `C:\Users\Adm\al-wystaw35.js` (treści: `al-tresci35.js`, galerie i opisy ze stron sklepu: `sklep35.json`), wyniki `al-wystaw35.jsonl`.

- **Treść:** tytuł sprzedażowy wielkimi literami (≤ 75), opis w 3 sekcjach ze zdjęciami (`<h1>` = tytuł, wstęp / najważniejsze cechy / zawartość + wymiary opakowania z GT, wiek, kod producenta), galeria = galeria karty sklepu w tej samej kolejności (miniatury przejrzane na planszy: czyste zdjęcia produktu, bez nałożonych logo).
- **Producent GPSR** = ten sam, co w większości naszych ofert ekajtek tej marki (Barbie/Hot Wheels, Mattel, Fisher-Price, Dart Zone, Goliath, Grafix, Hasbro, Hasbro-PLAYDOH, Hasbro-NERF, SuperThings, Playmates Toys — także Miraculous, jak ZAG50029 — Playmobil, Tefal, Zuru). NER0239 jak NER0256/NER0289 (Hasbro).
- **Tefal**: zamiast „Nie nadaje się dla dzieci poniżej 36 miesięcy” — ostrzeżenia GPSR dla garnków i patelni z naszej oferty TEF82489ZE.
- **HASF0231-F1912**: na górze opisu uwaga ze sklepu — blister odkleił się od kartonika, produkt nowy i nieużywany, stan pokazują ostatnie zdjęcia.
- Druga oferta tego samego towaru na **NaTropie** (HASE8530, HASF5621-F5637, HASF6474-F6567, PLA71602) nie blokuje — decyzja usera z listy.

**Lekcje:**
- **Wznowienie zakończonej oferty** (`PATCH` treści → komenda `ACTIVATE`) jest asynchroniczne i potrafi zostać odrzucone. **BARJCT72** (18508970131): `BetterProductFound` — Allegro uparcie wskazuje kartę d542cc98 („BARBIE LALKA HAIR PLAY…”, **bez EAN-u**, kod producenta = obcy EAN 590…), mimo że nasza karta 6fc4b2ca ma dokładny EAN. Ten sam błąd przy nowej ofercie (szkic **19132057228**, INACTIVE) i przy zmienionym tytule. Do decyzji usera: wystawić na karcie bez EAN-u albo zgłosić propozycję zmiany/scalenia kart.
- **Allegro dokleja zdjęcia z katalogu przy wznowieniu** (MAGI12765: 2 → 11 zdjęć) i `PATCH images` tego nie cofa (200, ale lista bez zmian). Miniatura zostaje nasza (pierwsze zdjęcie). Przy nowych ofertach `PATCH` po utworzeniu działa.
- **„&” w tytule liczy się jako więcej niż 1 znak** (limit 75 „przy założeniu, że niektóre litery i symbole liczone są jako więcej niż 1 znak”) — w tytułach piszemy „AND”.

**Wynik (stan 18.11 03:22 UTC): 33 oferty ACTIVE**, 2 niewystawione.

| SKU | oferta | cena × stan |
|---|---|---|
| BARDWK44-HJT11 | 19132062456 | 62,99 × 50 |
| DARTZ66202 | 19132062866 | 81,99 × 7 |
| FPHFX91-HDY67 | 19132063329 | 26,99 × 21 |
| GLH932019 | 19132068262 | 69,90 × 50 |
| GRA00062 | 19132073348 | 52,99 × 12 |
| HASE8530-E8534 | 19132075196 | 45,00 × 29 |
| HASF0231-F1912 | 19132075560 | 64,90 × 23 |
| HASF0364-F0681 | 19132080135 | 55,00 × 36 |
| HASF0895 | 19132085278 | 40,99 × 34 |
| HASF2888 | 19132090212 | 58,00 × 13 |
| HASF3730-F3838 | 19132055948 | 49,99 × 20 |
| HASF3730-F3839 | 19132090596 | 49,99 × 20 |
| HASF4262 | 19132091042 | 38,99 × 16 |
| HASF5621-F5637 | 19132091474 | 59,90 × 50 |
| HASF5621-F5719 | 19132091926 | 58,88 × 14 |
| HASF6474-F6567 | 19132092396 | 103,55 × 9 |
| HWHFLF56-JBM32 | 19132097372 | 63,99 × 50 |
| MAGI12765 | 19130575483 (wznowiona) | 13,99 × 50 |
| MATHKV32 | 19132097845 | 62,99 × 50 |
| MATHKY69 | 19132103977 | 199,94 × 50 |
| NER0239 | 19132148770 | 124,99 × 24 |
| NERF0576 | 19132109730 | 17,99 × 50 |
| NIC83264 | 19132116226 | 29,99 × 50 |
| NIC83321 | 19132116692 | 25,99 × 23 |
| NIC83431 | 18841823379 (wznowiona) | 149,99 × 50 |
| PLA71012 | 19132117213 | 57,00 × 50 |
| PLA71269 | 19132117831 | 38,86 × 50 |
| PLA71602 | 19132118294 | 218,87 × 50 |
| PLAMP50005 | 19132118842 | 62,99 × 50 |
| PLAMP50010 | 19132124368 | 64,99 × 50 |
| PLAMP50012 | 19132131092 | 64,99 × 50 |
| PLAMP50158 | 19132138113 | 99,90 × 50 |
| ZUR6701 | 19132143864 | 49,99 × 24 (stan już poprawiony przez BaseLinker z 40) |

Wszystkie: sygnatura = SKU, „DHL Inpost Poczta”, przelicznik CZ/SK/HU (3 reguły), Smart! (u trzech klasyfikacja przyszła po kilku minutach). Automat cen niewłączony.

- **Aktywacja trwa 0–40 min.** 12 ofert powstało jako INACTIVE bez błędów walidacji i aktywowało się samo (HASF0895 po ~45 min). Wznowienie NIC83431 (komenda ACTIVATE) wisiało w kolejce ~20 min, potem SUCCESS. Nie ponawiać — czekać.
- **NER0239**: sklep ma to samo zdjęcie dwa razy w galerii, a Allegro odrzuca ofertę z duplikatem (`VALIDATION_ERROR … przekazane więcej niż jeden raz`). Skrypt pomija powtórzone zdjęcia.
- **TEF82441GP — niewystawiony**: karta katalogu ma markę „bez marki”, a tytuł i opis mówią „Tefal” → odmowa z programu **Współpraca w Ochronie Praw** (używanie znaku towarowego przy produkcie innej marki). Wstrzymany (decyzja usera 18.11 „pomiń na razie”); później: inna karta z marką Tefal albo propozycja zmiany marki na karcie.
- **BARJCT72 — wstrzymany** (decyzja usera „pomiń na razie”), patrz wyżej.
