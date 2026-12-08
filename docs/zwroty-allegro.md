# Zwroty Allegro: przyjęcie paczki, zwrot wpłaty i KFS z jednego miejsca. Analiza (2026-12-08)

Cel (prośba usera 08.12): zakładka „Zwroty”, w której magazynier skanuje list przewozowy paczki zwrotnej, otwiera ją
i jednym zatwierdzeniem: (1) zwraca klientowi wpłatę w Allegro, (2) wystawia KFS w Subiekcie z tą samą formą
płatności co FS/ZK, (3) odkłada towar na wózek zwrotów. Potem kolejne rynki.

Wszystko poniżej sprawdzone **na żywych danych** 08.12 (API Allegro obu kont, tylko odczyt, + OKITRADE SELECT-em),
chyba że napisano „do sprawdzenia”.

## Jak to wygląda dziś

| | Ekajtek | NaTropie |
|---|---|---|
| zwroty zgłoszone w 30 dni (`/order/customer-returns`) | 336 | 38 |
| zwroty wpłat w 30 dni (`/payments/refunds`) | 525 (474 `REFUND`, 39 `OVERPAID`) | 79 |
| wnioski o rabat transakcyjny (zwrot prowizji) | 2271 łącznie, `type: MANUAL` | 341 |
| rynki zwrotów | PL 300, CZ 23, SK 7, HU 6 | PL 37, HU 1 |
| płatność zamówień (próbka 40) | `ONLINE` / Allegro Finanse 40 | AF 37, PayU 1 |

**Biuro robi dziś trzy rzeczy ręcznie na każdy zwrot, zwykle tego samego dnia**:
1. zwrot wpłaty w Sales Center,
2. wniosek o zwrot prowizji (`refund-claims`, `type: MANUAL` — Allegro nie składa go sam),
3. KFS w Subiekcie.

W listopadzie było **269 KFS do zamówień Allegro**: Kasia 225, Agata 20, Karina 16, Anna 8. Z 213 zwrotów
z ostatnich 30 dni, które mają już zwrot wpłaty i KFS, mediana od zgłoszenia zwrotu do zwrotu wpłaty to 3,7 dnia,
a od zwrotu wpłaty do KFS 0 dni.

Jak wygląda KFS do Allegro (listopad, 269 szt.):
- **przyczyna 8 „zwrot towaru”** na pozycji towaru: 256. Ilość w pozycji KFS = liczba zwróconych sztuk.
  Inna przyczyna (cena / ilość) w 13 KFS;
- **PZ na K4 Subiekt dorabia sam** (257 z 269). Te PZ zasilają dzisiejszą listę zwrotów i wózki w WMS
  (`routes/zwroty.js`, zwroty liczone na żywo z PZ←KFS);
- **koszt dostawy** wchodzi jako pozycja `TRANSPORT` (tw_Id 29843, usługa), gdy biuro go zwraca. W zwrotach
  wpłat dostawa występuje w 84 z 525;
- **uwagi KFS = `payment.id` Allegro**, nie numer zamówienia. To samo pole ma FS (Subiekt przepisuje je
  z FS do KFS), więc FS do korekty znajdujemy po `dok_Uwagi` = `payment.id` (`dok_Typ = 2`);
- **forma płatności = karta, cała kwota**. Gotówka, przelew i kredyt są zawsze zerowe. Karta jest w KFS taka
  sama jak w FS w 259 z 269. 10 pomyłek, np. FS „Natropie-PLN-Allegro-Finance” → KFS „Ekajtek-PLN-…”
  (od września 20 takich), karty CZK zamienione z EUR. Karty Allegro (`sl_FormaPlatnosci`) są per konto ×
  waluta × operator: `Ekajtek-PLN-Allegro-Finance` (fp_Id 7), `…-PayU`, `…-Przelewy24`, CZK, EURO, HUF,
  to samo dla Natropie (fp_Id 20–42). **Automat bierze `dok_KartaId` z korygowanej FS**, więc tych pomyłek nie robi.
- Waluta KFS = waluta FS (PLN 175, CZK 61, HUF 19, EUR 14); kwota karty w walucie dokumentu.

## Co daje API Allegro (swagger 08.12, `developer.allegro.pl/swagger.yaml`)

| Do czego | Wywołanie | Uprawnienie | Mamy? |
|---|---|---|---|
| lista / szczegóły zwrotów | `GET /order/customer-returns`, `/{id}` (**beta.v1**) | `orders:read` | ✅ |
| **szukanie po liście przewozowym** | `?parcels.waybill=` i `?parcels.transportingWaybill=` | `orders:read` | ✅ |
| zmiany od ostatniego razu | `?updatedAt.gte=` (od 13.11.2026) | `orders:read` | ✅ |
| PDF ze szczegółami zwrotu | `GET …/{id}/files`, `Accept: application/pdf` | `orders:read` | ✅ |
| **zwrot wpłaty** | `POST /payments/refunds` (public.v1) | **`payments:write`** | ❌ |
| odmowa zwrotu wpłaty | `POST /order/customer-returns/{id}/rejection` | **`orders:write`** | ❌ |
| **wniosek o zwrot prowizji** | `POST /order/refund-claims {lineItem.id, quantity}` | **`orders:write`** | ❌ |
| zamówienie (pozycje, płatność, dostawa) | `GET /order/checkout-forms/{id}` | `orders:read` | ✅ |

Token aplikacji „WMS Price” ma dziś `orders:read`, `payments:read`, `disputes`, `messaging`. **Bez dodania
`payments:write` i `orders:write` w apps.developer.allegro.pl i ponownej autoryzacji obu kont
(`node pricing/allegro-autoryzuj.js EKAJTEK|NATROPIE`) da się zbudować tylko podgląd.** To robi user, jak 29.11.

Najważniejsze pola zwrotu: `id`, `orderId`, `referenceNumber` (np. `5090/2026`), `status`, `marketplaceId`,
`items[] {offerId, quantity, name, price, reason.type, reason.userComment}`, `parcels[] {waybill,
transportingWaybill, carrierId, transportingCarrierId}`, `refund.bankAccount` (dane do zwrotu przy pobraniu /
przelewie / Allegro Pay), `rejection`, `isFulfillment` (u nas zawsze false).

Statusy zwrotów z 30 dni (oba konta): `COMMISSION_REFUNDED` 210, `CREATED` 95 (zgłoszony, nie nadany),
`IN_TRANSIT` 37, `DISPATCHED` 10, **`DELIVERED` 9 (paczka u nas, czeka na obsługę)**, `FINISHED` 6,
`REJECTED` 5, `COMMISSION_REFUND_CLAIMED` 2. Powody: brak podanego 147, „nie podoba się” 130, pomyłka 62,
„inny niż w opisie” 15, opóźniona dostawa 14, podróbka 7, „nie nowy” 3. 308 zwrotów ma 1 pozycję, 24 dwie,
pojedyncze po 3–10.

Zwrot wpłaty (`InitializeRefund`): `payment.id`, `order.id`, `commandId` (UUID, idempotencja), `reason`
(`REFUND` przy odstąpieniu, `COMPLAINT` przy reklamacji), `lineItems[] {id, type: QUANTITY, quantity}`,
opcjonalnie `delivery.value`, `sellerComment`. Odpowiedź: `status` (`NEW`, `IN_PROGRESS`, `SUCCESS`…),
`totalValue`. Waluta = waluta zamówienia (dziś 86 zwrotów w CZK, 29 w HUF, 22 w EUR — działa tak samo).

### Skan listu przewozowego

Szukanie po liście zadziała, ale trzeba pytać o **oba pola**, bo naklejka na paczce to list fizycznego przewoźnika:
- InPost (144 z 336) — 24 cyfry w `waybill`,
- „Allegro Delivery” (`carrierId: ALLEGRO`, 74) — `waybill` to krótki kod Allegro (`A006G9EII1`),
  a przewoźnik fizyczny (ORLEN 18, DPD 14, DHL 10) ma swój numer w `transportingWaybill` (13–14 znaków),
- Poczta Polska, ZigZag, DPD CZ/SK/HU — swoje formaty.

**Do sprawdzenia na pierwszej prawdziwej paczce**: co dokładnie oddaje skaner z naklejki (InPost bywa z prefiksem,
DPD ma kod z dopiskiem). Ekran `test-skan.html` na Zebrze to pokaże.

**81 z 336 zwrotów nie ma paczki albo przewoźnika** (klient odsyła sam, albo jeszcze nie nadał). Dla nich
skan listu nic nie znajdzie, więc ekran musi umieć szukać też po numerze zwrotu (`referenceNumber`), loginie
albo po zeskanowanym towarze: EAN → tw_Id → otwarte zwroty z tym towarem.

## Proponowany przepływ

```
paczka → Zebra „Zwroty → Przyjmij paczkę” → skan listu
  → WMS: zwrot Allegro (waybill / transportingWaybill) + zamówienie + FS w GT (po payment.id)
  → ekran: zdjęcia i nazwy pozycji (offerId → tw_Id z FS), powód i komentarz klienta, kwota do zwrotu
  → magazynier na każdej pozycji: „jest, sprawny” / „uszkodzony” / „brak” / „inny towar” (+ zdjęcie?)
  → wszystko sprawne i kompletne → [Zwróć wpłatę i wystaw KFS]
       1. POST /payments/refunds (kwota z API, nie z ekranu; commandId = stały UUID z id zwrotu)
       2. POST /order/refund-claims na każdą pozycję (zwrot prowizji — dziś robi to biuro)
       3. most POST /api/kfs: NaPodstawie(FS), pozycje ilość po = ilość − zwrócone, przyczyna 8,
          karta = dok_KartaId z FS, kwota = kwota zwrotu w walucie FS, uwagi = payment.id | WMS-ZWROT:<id>
       4. Subiekt sam robi PZ na K4 → pozycja wpada na aktywny wózek (dzisiejsze POST /api/zwroty/wozki)
  → coś nie tak → „do decyzji biura” (desktop): biuro zwraca / zwraca część / odmawia (rejection)
```

Zasady, które z tego wynikają (wzorem kolejki ruchów i Amazon Pending):
- **Kwotę liczy backend** z `checkout-form` (cena pozycji × sztuki, dostawa wg reguły niżej). Klient wysyła tylko
  „id zwrotu + które pozycje przyjęte” (zasada 5).
- **Kolejność: zwrot wpłaty → KFS.** Pieniądze to obowiązek wobec klienta i termin (14 dni od otrzymania towaru);
  KFS to księgowość i może dogonić później. Zapis ma stan `zwrot_wplaty: ok` / `kfs: pending`, a job ponawia KFS
  jak dzisiejsze MM (`ruchy-retry.js`). Przed zwrotem wpłaty robimy **podgląd KFS** w moście (`podglad: true`),
  żeby nie oddać pieniędzy za zwrot, którego potem nie da się zaksięgować (brak FS, towar spoza FS).
- **Idempotencja z trzech stron**: `commandId` u Allegro, `GET /payments/refunds?order.id=` przed wysyłką (zwrot
  mógł zrobić ktoś w Sales Center), KFS z kluczem `WMS-ZWROT:<id zwrotu>` w uwagach + sprawdzenie „FS ma już KFS
  z przyczyną 8 na ten towar”. W listopadzie biuro robiło to ręcznie, więc w okresie przejściowym obie drogi
  będą się przeplatać.
- **Most `/api/kfs` jest gotowy, ale niezacommitowany** (worktree `zk-correction-89b76d`, test Z_KAJTEK 26–27.11:
  KFS + automatyczne PZ, karta EMAG_RO). Trzeba go dokończyć (skrypt/serwis Node, commit, `aktualizuj-most.cmd`).
  Bez karty Sfera wpisuje gotówkę, więc karta jest obowiązkowa.
- Uprawnienia: przyjęcie paczki — magazynier; zwrot wpłaty — rola do ustalenia (niżej); odmowa — biuro.
- Synchronizacja zwrotów w workerze WMS-Pricing (jak `obsluga/sync-allegro.js`), co kilka minut po `updatedAt.gte`,
  do tabeli w `obsluga.db`. Skan pyta API na żywo (to jedno zapytanie), lista „w drodze / dostarczone” czyta tabelę.
  Ekran „Obsługa” zyskuje przy okazji kontekst zwrotu przy wątku klienta.

## Uszkodzony towar → wariant „U” na sklep i Allegro (pkt 7 usera, 08.12)

Prośba: uszkodzony → zdjęcie → SKU, jeśli go nie ma → kopia oferty ze zdjęciem uszkodzenia na Fenom → wystawienie
na Allegro.

Stan dziś:
- **Wariantów „U” jest w GT 1566** (symbol bazowy + `U`, nazwa „… uszk”, EAN pusty), 136 ma stan (429 szt.).
  Najczęściej SKU już jest, zakładamy go tylko wtedy, gdy brak.
- Stan przechodzi na wariant **parą RW bazy → PW wariantu**: listopad 13 PW / 171 szt., grudzień już 5 / 55.
  To ta sama para, którą robi `/api/montaz` (przycisk „Zmontuj z K4”, rozbicie Tech Decka 07.12). Wzorzec ruchu
  na zwrocie: KFS koryguje towar BAZOWY, bo ten był sprzedany (PZ wraca na bazę), potem RW bazy + PW wariantu U na K4.
- **Zakładanie towaru przez Sferę** (`TowaryManager.DodajTowar`) jest dziś tylko w kopii mostu
  `C:\Users\Adm\most-towar` (07.12), nie ma go w repo ani w produkcyjnym moście. Trzeba go przenieść,
  wzorem `/api/komplet`: kopia kartoteki bazy, symbol+U, nazwa „… uszk”, bez EAN-u, Specjalna −25%
  (konwencja z 07.12), flaga sklepu (bez niej BaseLinker wyłącza ofertę).
- **Zdjęcie z Zebry**: TC52 ma aparat, a PWA może zrobić zdjęcie przez `<input type="file" capture>`. Zdjęcie
  zapisujemy w WMS przy zwrocie. Przyda się też jako dowód przy odmowie zwrotu wpłaty i przy reklamacji u dostawcy.
- **Karta Fenom**: 20% nowych kart sklepu to warianty U/P, prawie zawsze kopia bazy. Mają te same cechy i zdjęcia,
  zdjęcie uszkodzenia na końcu, nazwę „… - uszkodzone opakowanie”, kategorię bazową + OUTLET 550, kanały 1, 3, 7
  (bez Ceneo) i opis z „UWAGA! Produkt posiada uszkodzone opakowanie…”. **Fenom nie ma API**: panel działa
  tylko z sesji przeglądarki (`/admin/Product/copy?copyFrom=`, `PictureAjax/Upload`, `AddOrUpdate`). Automat z serwera
  musiałby logować się do panelu osobnym kontem albo Fenom musi dodać endpoint w `ExtConnector` (ma gotowe
  `ShopService.CreateProduct`, nie wystawione publicznie). **Do decyzji: które z dwóch.**
- **Oferta Allegro** (`sale:offers:write` już mamy): kopia oferty bazy (`POST /sale/product-offers` z tym samym
  produktem), `external.id` = SKU U, Stan **„Po zwrocie”** + Stan opakowania **„uszkodzone”** (przy „Nowy” Allegro
  odrzuca, zasada z 07.12), osobna oferta z niższą ceną, galeria ze zdjęciem uszkodzenia (`POST /sale/images`).
  Ograniczenia:
  - **limit 2 aktywnych naszych ofert na karcie produktu** (kara). Gdy baza stoi na ekajtek i NaTropie, oferta U
    byłaby trzecia. Na NaTropie U nie wystawiamy;
  - stan na Allegro idzie przez BaseLinker, więc nowy SKU U trzeba tam powiązać. WMS nie ma tokenu BL,
    więc dziś robi to user;
  - typowo 1 sztuka, więc oferta żyje krótko. Po sprzedaży zostaje karta.
- Kolejka: zakładanie wariantu, karty i oferty idzie **poza ekranem przyjęcia**. Magazynier robi zdjęcie i wybiera
  „uszkodzony — na sprzedaż jako U”, a reszta trafia do kolejki biura / automatu (desktop), bo każdy krok może
  czekać na coś innego (Fenom, Base).

## Reklamacja → K4R i lista reklamacji do dostawców (pkt 8 usera, 08.12)

„REK” w GT to **K4R „Magazyn Reklamacje”** (mag_Id 9). WMS już umie MM K4 → K4R (`/ruchy/mm` z celem zewnętrznym).

Stan dziś: **na K4R leży 491 szt. / 178 towarów**, wpływa 40–66 szt. miesięcznie (MM z K4), a **prawie nic nie
wychodzi** (od sierpnia 6 MM z K4R, 0 WZ/RW). Reklamacji do dostawców nikt dziś nie rozlicza dokumentem, więc
lista ma realną wartość.

**Dostawca: z DOKŁADNEJ dostawy, nie z kartoteki.** `tw_IdPodstDostawca` jest puste u wszystkich 178. Za to GT zna
serię: pozycja FS → rozchód `dok_MagRuch` (`mr_PozId`, `mr_SeriaId`) → przychód tej serii → PZ → `dok_DoDokId` = **FZ**
→ dostawca. Sprawdzone 08.12 na 46 pozycjach FS z ostatnich KFS: **45 ma FZ i dostawcę** (np. „PZ 1635/2026 ←
FZ 116/K4/2026 | GRANT & BOWMAN”). Na reklamacji jest więc numer faktury zakupu, data i cena z tej dostawy, a nie
„ostatni dostawca”. Dla towaru na K4R bez FS (dzisiejsze 178) zostaje ostatnia dostawa PZ←FZ: ma ją 146 z 178.
Na czele Hermanex (22 towary, 142 szt.), YIWU Jeagreat, Letkidsbekids, Ostoy, Grant & Bowman.

Przepływ:
- przy przyjęciu paczki „reklamacja / wada” → zdjęcie + opis wady → zwrot wpłaty z `reason: COMPLAINT` (albo
  decyzja biura) → KFS jak przy zwrocie → **MM K4 → K4R** zamiast wózka;
- tabela `reklamacje_dostawcy` w WMS: towar, sztuki, zdjęcia, opis wady, FZ i dostawca z serii, cena zakupu,
  zwrot Allegro / zamówienie, status (`do_zgloszenia` → `zgloszona` → `uznana` / `odrzucona` → `rozliczona`);
- ekran desktop „Reklamacje do dostawców”: lista **pogrupowana po dostawcy** z wartością, eksport (CSV / PDF ze
  zdjęciami) albo szkic maila. Rozliczenie (KFZ od dostawcy, towar wraca / utylizacja RW z K4R) zamyka pozycję
  i ściąga stan z K4R;
- jednorazowo: zaciągnąć na listę dzisiejsze 178 towarów z K4R (dostawca z ostatniej dostawy, bez zdjęć).

Reklamacja w sensie Allegro to też osobny kanał: `/sale/issues` typu CLAIM (obsługuje go już ekran „Obsługa”).
Towar z takiej sprawy wraca tą samą paczką, więc przyjęcie powinno pokazać, że do zamówienia jest otwarta reklamacja.

**Następne rynki**: w modelu trzeba od razu oddzielić „źródło zwrotu” (Allegro: API zwrotów + zwrot wpłaty) od
części wspólnej (FS → KFS z kartą z FS → PZ → wózek). Karty rynków już są w `sl_FormaPlatnosci`
(AMAZON_*, EMAG_*, KAUFLAND_DE, EMPIK, MEDIAEXPERT, ERLI); KFS do nich to dziś ~290 / 3 mies.

## Decyzje dla usera

1. **Kto naciska „Zwróć wpłatę”** — magazynier od razu przy paczce (gdy wszystko sprawne i kompletne), czy
   magazynier tylko przyjmuje, a pieniądze zwraca biuro z kolejki jednym kliknięciem?
2. **Dostawa**: przy zwrocie całego zamówienia zwracamy koszt dostawy do klienta (najtańszej oferowanej — tak
   każe ustawa przy odstąpieniu)? Przy częściowym — nie? (dziś: dostawa w 84 z 525 zwrotów wpłat)
3. **Towar uszkodzony / niekompletny / inny** — zawsze do biura, czy są przypadki do automatu (np. pomniejszony zwrot)?
4. **Zwrot prowizji** robimy automatycznie w tym samym kroku (dziś biuro, ręcznie, na każdy zwrot)?
5. Uszkodzony towar po przyjęciu: od razu MM K4 → BRK/K4R z ekranu przyjęcia, czy jak dziś przez „Edytuj”?
6. Dodanie uprawnień `payments:write` + `orders:write` do aplikacji „WMS Price” i ponowna autoryzacja kont
   (bez tego tylko podgląd).
7. Fenom dla wariantu U: automat loguje się do panelu osobnym kontem, czy prosimy Fenom o endpoint zakładania
   produktu w `ExtConnector`?
8. Oferta U na Allegro, gdy na karcie stoją już 2 nasze oferty: nie wystawiamy, czy kończymy ofertę NaTropie?
9. Cena wariantu U: zawsze Specjalna −25% (konwencja 07.12), czy wpisuje człowiek przy przyjęciu?
10. Reklamacje do dostawców: w jakiej formie je wysyłamy (CSV, PDF ze zdjęciami, mail) i kto prowadzi status?

## Etapy

1. **Podgląd — ZROBIONY 08.12** (bez zapisu): Zebra → Ścieżki → „Paczka zwrotna Allegro”: skan listu (albo numeru
   zwrotu) → karta zwrotu z pozycjami, FS, kartą, kwotą, zwróconą wpłatą i KFS; lista dostarczonych / w drodze z 60 dni.
   Bez własnej tabeli — Allegro na żywo. Sprawdzone na produkcji: list Allegro, InPost, ORLEN (transportingWaybill),
   numer zwrotu; dostarczony 5090/2026 → FS 128276/K4/2026, karta zgodna, bez ostrzeżeń. Szczegóły w CLAUDE.md.
   Desktop: Zwroty → „Paczki Allegro” (tabela + karta, filtry „do obsługi / gotowe / do wyjaśnienia”). 08.12: 27
   dostarczonych, 25 gotowych do zwrotu wpłaty, 2 z KFS mimo statusu DELIVERED (np. OL21/2026 za pobraniem — zwrot
   przelewem, poza Allegro Finanse).
2. **Przycisk dla biura — ZBUDOWANY 08.12** (desktop, zwrot wpłaty + prowizja + KFS jednym kliknięciem, PLN, zwroty bez
   uwag; włącza go `ZWROTY_ALLEGRO_ZAPIS=1` po dodaniu uprawnień Allegro). Dawny plan: **KFS z mostu** po przyjęciu (biuro dalej zwraca wpłatę ręcznie) — odpada wpisywanie KFS i pomyłki kart.
3. **Zwrot wpłaty + zwrot prowizji przez API** (po uprawnieniach i decyzjach 1–4); pierwszy na jednym zwrocie z ręki.
4. Wózek automatycznie z PZ, kolejka biura.
5. **Reklamacje do dostawców** — da się zrobić niezależnie od Allegro i od razu: lista z K4R (dziś 491 szt.)
   z dostawcą z dostawy, potem zasilana z przyjęć.
6. Uszkodzony → wariant U: zdjęcie z Zebry, SKU przez Sferę, RW/PW, karta Fenom, oferta Allegro.
7. Kolejne rynki.

## Wariant U / P po zwrocie — plan (08.12 wieczór)

Prośba usera: dobry towar → wózek → półka (zrobione: „Odłóż na wózek N”). Uszkodzony → nowe SKU z **U**,
poprezentacyjny → z **P**, ustalić cenę, „najlepiej przez kopiowanie w GT”, pod warunkiem że takiego SKU jeszcze nie ma;
na pozycję RW (baza) i PW (wariant).

Ustalenia z 08.12:
- **Sfera nie ma „kopiuj towar”** (gta.chm: TowaryManager = DodajTowar/DodajKomplet/…, bez kopii). „Kopia” = `DodajTowar`
  + przepisanie pól bazy: Nazwa (+ „ uszk” / „ popr” — konwencja w GT), Opis, Charakterystyka, GrupaId, ProducentId,
  DostawcaId, SprzedazVatId, Masa, Ceny (z nową Specjalną), Cechy, PoleWlasne (wymiary, wagi, op. zbiorcze),
  DoSklepuInternetowego. **Bez** EAN-u (konwencja: wariant bez kodu) i **bez** Pole1/Pole8 (lokalizacje WMS).
  DodajTowar jest dziś tylko w kopii mostu `C:\Users\Adm\most-towar` (07.12) — trzeba przenieść do repo jako
  osobny endpoint (`/api/towar/wariant`), test na Z_KAJTEK przed produkcją.
- **Ile jest dziś:** 1566 wariantów U w GT, P ~200. **Ceny względem Specjalnej bazy:** U średnio 84% (276 około 90%,
  209 około 75%, 59 równo), P średnio 75%. Reguły ceny brak — **decyzja usera**.
- **Jak robi to biuro:** hurtem, para RW bazy + PW wariantów na K4 z uwagą „uszkodzone/poprezentacyjne”
  (07.12: RW 19573 + PW 19553, kilkanaście towarów). Automat zrobi parę na towar tym samym mostem `/api/montaz`
  (RW składnika = baza, PW „zestawu” = wariant, cena PW z RW) — jak przy rozbiciu Tech Decka 07.12.
- **Pułapka w WMS:** lista „Zwroty do rozłożenia” liczy zwrot (PZ←KFS) jako rozłożony tylko po ruchach WMS z
  `zrodlo_dok` tej PZ — RW w GT jej nie zdejmie, więc baza zostałaby widmem „do rozłożenia” (przy innym stanie bazy
  na K4). Trzeba zamknąć pozycję zwrotu po stronie WMS (sposób do ustalenia przy budowie: „nowy rodzaj ruchu =
  zapomniany konsument”). Wariant z PW wpada na listę przyjęć wewnętrznych (StPW) i rozkłada się zwykłą drogą.

### Zrobione (08.12 noc)

- Most: `POST /api/towar/wariant` (`bridge/GtBridge/Services/SferaWariant.cs`), możliwość `wariant` w `/api/zdrowie`.
  Przepisuje pola z listy (nieudane wraca w `pominiete` i trafia na ekran), wszystkie poziomy cen bazy, potem
  Specjalna = cena biura; pola własne po nazwie (`pw_Pole`).
- WMS: `services/zwroty-allegro-decyzje.js` — przyciski przy towarze w karcie zwrotu (po KFS): U / P / K4R. Pułapka
  z widmem zamknięta ruchem `WARIANT` podpisanym PZ (dla K4R robi to sam MM z puli).
- Podpowiedź ceny: U 85%, P 75% Specjalnej bazy w dół do ,99; biuro zmienia przed zapisem (marża na żywo).
- Detaliczna (poziom 1) wariantu = Detaliczna bazy (most kopiuje wszystkie poziomy). Do decyzji, czy obniżać i ją.
- Test na Z_KAJTEK 08.12: CHIJM909U założony (pola własne i grupa zgodne z bazą, bez EAN-u), RW/PW 2289/2026
  (kategoria 10, cena PW 9,83 = koszt bazy), GLH920575U istniejący (Specjalna 29,99 → 15,99, RW/PW 2290/2026),
  HWHHDP05 → MM 191/2026 na K4R. Oba warianty na liście przyjęć wewnętrznych, kubełki zwrotów zamknięte.
- Tryb „tylko zwrot” (prośba usera po G5RP/2026: KFS 4370/K4/2026 wystawiona ręcznie 07.12, zwrotu wpłaty brak):
  przycisk „Zwróć pieniądze (KFS już jest)…” — zwrot + wniosek o prowizję, istniejąca KFS i jej PZ zapisane w
  `zwroty_allegro`, więc dalej wózek i U/P/K4R. Bez przycisku, gdy KFS jest kilka, nie pokrywa sztuk albo jej wartość
  ≠ kwota zwrotu (wtedy podpowiedź: zaznacz dostawę albo zwróć ręcznie).
- Dalej: karta Fenom i oferta Allegro dla U („Po zwrocie” + opakowanie uszkodzone), lista reklamacji z K4R do dostawców.
