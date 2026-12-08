# Automatyczne akcje BaseLinkera — co robią i czego uczą przed nowym systemem zamówień

Przegląd z 2026-12-03 (panel `orders_macros.php`, konto Kajtek-Plus). Cel: spisać, co dziś robi BaseLinker za pomocą akcji
automatycznych, żeby nowy system obsługi zamówień odtworzył te zachowania świadomie, a nie przez przypadek, i nie powtórzył
ich słabości.

## Skala

- **182 akcje w 23 grupach**, z czego **168 włączonych** i 14 wyłączonych.
- **51 statusów zamówień** w 7 grupach: Pobrane, Nowe, Kompletacja, Realizacja, Zrealizowane, Anulowane (+ „Wstrzymane”, „Awaryjny”).
- Największe grupy: **Kartony 36**, W realizacji 20, Nowe Zamówienie 16, Akcje samodzielne 12, Wydruk listów InPost 11.

Prawie cała logika to **łańcuchy statusów**: akcja ustawia status, a ustawienie statusu wyzwala kolejną akcję.

## Przepływ zamówienia (tak, jak działa dziś)

```
Pobrane zamówienia ──(czeka na wpłatę? → po opłaceniu / pobranie)──► Nowe
Nowe ──(sposób wysyłki / źródło / kraj)──► Nowe DHL | DPD | Inpost | Poczta | UPS | Orlen | Euro | Kolory | Pigu | Hurt | KleinPacket
„Rozpocznij realizację” (profil: Magazyn #1/#2/#3, Biuro K4) ──► druk karty zamówienia + W realizacji
W realizacji ──(ta sama reguła co wyżej)──► Kompletacja DHL | DPD | … (11 wariantów)
Spakowano zamówienie ──► Generowanie listu
Generowanie listu ──(przewoźnik + najlepiej dopasowany karton)──► utwórz przesyłkę + drukuj etykietę
Utworzono przesyłkę ──(PL → Generowanie PA/FS, zagranica → FV OSS/WSTO, hurt → Synchronizacja dokumentów)
Wgrano plik z fakturą (API) w „Synchronizacja dokumentów” ──► Wysłane | Wysłane Hurt | Przekazano do dostawy (eMAG)
Przekazano do dostawy + 1 dzień roboczy ──► Wysłane;  Doręczono (eMAG/Pigu) ──► Skompletowane
```

Kroki między „Pobrane zamówienia” a „Nowe” oraz przejście po fakturze robi **SubLinker**, nie akcje BaseLinkera
(sekcja niżej).

Pobocza: VIES dla zamówień spoza PL (Vies Aktywny / Nieaktywny / Błąd), „Błąd akcji automatycznej” jako status-śmietnik,
edycja potwierdzonego zamówienia cofa je do „Pobrane zamówienia” (cały łańcuch rusza od nowa).

## Co robi SubLinker (Subiekt GT ↔ BaseLinker)

Część przepływu nie jest w akcjach BaseLinkera, tylko w SubLinkerze (Infologic) na SRV. Konfiguracja instancji
BaseLinkera: `C:\ProgramData\Infologic\Sublinker\8f4a4fb0-….json` (zawiera sekrety — czytać tylko wybrane klucze).
Odczyt 2026-12-03:

| Krok | Ustawienie | Co robi |
|---|---|---|
| **Sprawdza stan** | `ZKMagStockCheckBeforeCreate`, `InsertDocsToSpecificMagId = 4` | Zamówienie z „Pobrane zamówienia” sprawdza na **K4**. Brak stanu → status **„Przywózka”** (`GroupAndMoveOrderWithSourceStatuses`), ZK i tak powstaje (`ZKCreateWhenStockCheckError`) z rezerwacją (`ZKMagStockReserve`) |
| **Wraca z przywózki** | `AdditionalQuantityCheckSettings`: Przywózka, K4 → „Czeka na wpłatę” | Zamówienie w „Przywózce” jest sprawdzane ponownie; gdy towar dotrze na K4, przechodzi do „Czeka na wpłatę”, a dalej akcje BL (opłacone / pobranie → Nowe) |
| **Przerzuca po ZK** | `MoveDocAfterCreateToStatus…` | Po założeniu ZK w Subiekcie przenosi zamówienie dalej w statusach |
| **Przerzuca po FS** | `UploadFsPdfToBLAfterCreate`, pole „FV/PA SGT” | Po wystawieniu FS wgrywa PDF do BaseLinkera; zdarzenie „Wgrano plik z fakturą (API)” uruchamia akcje BL w „Synchronizacja dokumentów” → Wysłane / Wysłane Hurt / Przekazano do dostawy |
| Błędy | `GroupAndMoveOrdersWithErrors` | Błąd synchronizacji → status „Błąd synchronizacji” |
| Anulowanie | `DeleteZKStatusNameList`: Anulowane | Usuwa ZK, gdy zamówienie przejdzie w „Anulowane” |
| Stany na kanały | `MagQuantitiesSettings`: K4, MAG, LS, K4G (zestawy wirtualnie ze składników) | Wysyła stan do BaseLinkera; lokalizacja z „Miejsce na magazynie” (`tw_Pole1`) |

Instancje Sellasist (`8977a99f…`, `8c490903…`) działają tak samo na statusach Sellasist: „Utwórz ZK [SGT]” →
„Uzupełnienie” / „Nieopłacone”, brak stanu → „Brak stanu”, „Wystaw FV/PA [SGT]” → „Gotowe do wysłania”, błąd FV →
„Błąd FV [SGT]”.

**Wniosek:** reguły zamówienia są rozproszone w trzech miejscach (akcje BL, SubLinker, Subiekt) i łączą się wyłącznie
nazwami statusów. Zmiana nazwy statusu w BL może po cichu wyłączyć krok w SubLinkerze. Nowy system powinien mieć te kroki
(stan → rezerwacja/ZK → przywózka → płatność → … → FS) w jednym miejscu, a z Subiektem rozmawiać przez most, jak WMS.

## Co robią akcje — kategorie

| Kategoria | Ile | Co robi | Przykład |
|---|---|---|---|
| **Kanał wysyłki w statusie** | ~32 | Kopiuje sposób wysyłki do nazwy statusu, dwa razy (Nowe X, Kompletacja X) | „Przesyłka zawiera frazę Allegro Kurier DHL” → Nowe DHL → Komletacja DHL |
| **Karton** | 36 | Dla każdego kartonu osobna akcja wpisuje tekst do pola dodatkowego „Karton” | „Najlepiej dopasowany karton = P0” → „Karton: P0- 69,5x35,5x8” |
| **Etykieta i gabaryt** | ~40 | Tworzy przesyłkę u przewoźnika i drukuje etykietę; gabaryt (A/B/C, Pocztex S–2XL) z ręcznych list kartonów | 13 akcji z warunkiem „najlepiej dopasowany karton ∈ {…}” |
| **Dokumenty sprzedaży** | ~10 | PA/FS dla PL, FV OSS/WSTO dla zagranicy, czekanie na plik faktury z Subiekta (API), druk faktury | „Wgrano plik z fakturą” → Wysłane |
| **Płatności** | 3 | Czeka na wpłatę → Nowe po opłaceniu albo przy pobraniu | |
| **Rynki — wyjątki** | ~20 | eMAG: pole „NoweKolory”, koszt wysyłki 0, VAT 21/27%, żądanie anulowania, Przekazano → Wysłane po dniu; Kaufland CZ → OlzaLogistic, DE → EuroHermes; Amazon DE ≤ 1 kg → KleinPacket; FunFinders → Amazon Easy Ship; Pigu; Empik → DPD | |
| **Hurt** | ~8 | Rozpoznanie po polu „Hurt” zawiera „Asobi” albo po NIP `CZ23283351`; własne statusy i ścieżka dokumentów | |
| **Anulowania Allegro** | 2 | Anulowane + zwrot płatności + zwrot prowizji | |
| **Komunikaty dla pakującego** | 6 | Okno przy pakowaniu: uwagi sprzedawcy, „zamówienie anulowane / już wysłane”, „drukuj fakturę”, instrukcja dla konkretnego SKU | SKU `HASE9707` → „TYLKO WERSJA NIEMIECKA”, `EP02255` + Francja → „dodaj instrukcję” |
| **Źródło** | 9 | Wpisuje do pola „Źródło” stały tekst per kanał (dla Subiekta) | Fenom → „Fenom/Kup na…” |
| **Maile do klienta** | 3 | W realizacji / Wysłane dla sklepu i telefonu | |
| **Druk karty zamówienia** | 4 | Osobna akcja na każde stanowisko (Magazyn #1/#2/#3, Biuro K4) | |

## Słabości, których nowy system nie powinien powtórzyć

1. **Status niesie informację, której nie powinien.** Przewoźnik jest zakodowany w nazwie statusu (11 × „Nowe X” i 11 ×
   „Kompletacja X”), więc każdy nowy przewoźnik to 2 statusy + 2–4 akcje. Kolejki magazynu to w praktyce filtry po
   przewoźniku, nie osobne etapy.
2. **Dopasowanie po tekście.** Routing wysyłki to „sposób wysyłki zawiera frazę …” — zmiana nazwy metody na rynku
   (Allegro robi to regularnie) po cichu wyłącza ścieżkę i zamówienie zostaje w „Nowe”.
3. **Ręczne listy, które muszą się zgadzać z innymi ręcznymi listami.** Karton ma osobną akcję tekstu (36), osobną
   listę w akcji gabarytu (13 akcji × 4 przewoźników) i osobne ustawienia w Fenomie i Sellasist. 03.12 znalazło się w nich:
   D46 w paczkomacie C, P0/N1/D1 bez żadnego gabarytu (zamówienie stawało bez etykiety), teksty typu P0 → „P1- 70x38x8”,
   D2 → „D1- 90x40x10”.
4. **Twarde identyfikatory w regułach**: NIP `CZ23283351`, fraza „Asobi”, SKU `HASE9707`, `EP02255`. Każdy to reguła
   biznesowa ukryta w panelu, bez opisu i bez właściciela.
5. **Duplikaty per konto.** Te same akcje skopiowane dla ekajtek i NaTropieZabawek (np. Allegro One / International / DHL
   — po dwie identyczne poza źródłem).
6. **Niejawna kolejność i łańcuchy.** Akcja zmienia status → wyzwala następne; przy błędzie zostaje ogólny status
   „Błąd akcji automatycznej” bez przyczyny. Nie widać, która reguła zadziałała, a która nie.
7. **Martwy kod.** 14 wyłączonych akcji (cała ścieżka KleinPacket, „Spakowano → Generowanie PA/FS”, część „Utworzono
   przesyłkę → status”) i pusta metoda „Poczta Polska odbiór w punkcie” w Fenomie. Nie wiadomo, czy to celowe.
8. **Dobór kartonu zależy od wymiarów w katalogu BaseLinkera** („warunek obsługiwany tylko, gdy wszystkie produkty mają
   wymiary”). Bez wymiarów nie ma kartonu, a bez kartonu nie ma etykiety.

## Wnioski do projektu nowego systemu

- **Etap ≠ atrybut.** Kilka etapów (Pobrane → Do opłacenia → Nowe → Kompletacja → Pakowanie → Etykieta → Dokument →
  Wysłane → Doręczone, + Wstrzymane/Anulowane/Błąd). Przewoźnik, usługa, karton, gabaryt, typ dokumentu i „hurt” to
  **pola zamówienia**, a kolejki to filtry.
- **Tabela mapowań zamiast fraz.** `sposób wysyłki z rynku (id/kod) → przewoźnik + usługa + konto`. Nieznana metoda =
  zamówienie trafia do kolejki „do zmapowania”, nie przepada po cichu.
- **Karton i gabaryt liczone, nie wpisywane.** Dobór kartonu już mamy w WMS (`config/kartony.js`, `dobierzKartonZListy`,
  wymiary z GT `pwd_Tekst07`). Gabaryt = karton porównany z **limitami przewoźnika** (tabela: paczkomat A 64×38×8, B 64×38×19,
  C 64×38×41, Pocztex S–2XL, …). Jedna lista kartonów, zero list per akcja. Brak wymiarów = jawny powód blokady.
- **Reguły jako dane z priorytetem i testami.** Wyjątki (hurt CZ, SKU z instrukcją, KleinPacket DE ≤ 1 kg, eMAG VAT)
  jako wpisy w tabeli reguł z opisem i właścicielem, sprawdzane testami na przykładowych zamówieniach — wzorem czystych
  modułów `*-model.js` w WMS.
- **Konto jako parametr**, nie kopia reguły (ekajtek / NaTropie / eMAG BG/HU/RO).
- **Dziennik zdarzeń per zamówienie**: która reguła, co zmieniła, jaki błąd. Błąd = konkretna przyczyna + kolejka do
  ręcznej obsługi, nie jeden status-śmietnik.
- **Akcje idempotentne** (utworzenie przesyłki, dokument, druk) — ponowienie nie tworzy drugiej etykiety ani drugiej
  faktury (ta sama lekcja co kolejka MM w WMS: klucz `WMS-RUCH:` i wykrywanie duplikatów).

## Inwentarz zachowań do odtworzenia (checklista)

- [ ] Sprawdzenie stanu na K4 przy pobraniu zamówienia; brak → „Przywózka” i ponowne sprawdzanie, aż towar dotrze (dziś SubLinker).
- [ ] ZK z rezerwacją w Subiekcie przy każdym zamówieniu, usunięcie ZK przy anulowaniu (dziś SubLinker).
- [ ] Wstrzymanie do opłacenia; pobranie (COD) przepuszcza od razu.
- [ ] Routing wysyłki dla: Allegro (DHL, DPD, One Box/Punkt/Kurier, UPS, Orlen, InPost, Pocztex, International, Packeta),
      Fenom (DHL/DPD/InPost kurier, pobranie), Empik (DPD, salon Empik), Erli (InPost), Amazon (EuroHermes, KleinPacket,
      Easy Ship PL), Kaufland DE/CZ, eMAG (Paxy), Pigu.
- [ ] Druk karty zamówienia przy starcie realizacji, per stanowisko.
- [ ] Dobór kartonu + tekst dla pakującego.
- [ ] Etykieta z gabarytem zależnym od kartonu i przewoźnika; druk najnowszej etykiety.
- [ ] Dokument: PA/FS (PL), FV OSS/WSTO (UE), hurt; czekanie na plik faktury z Subiekta; druk faktury bez NIP.
- [ ] VIES dla kontrahentów z UE.
- [ ] Hurt: Asobi, NIP CZ — osobna ścieżka dokumentów i statusów.
- [ ] eMAG: pole „NoweKolory”, koszt wysyłki 0, VAT kraju, anulowanie na żądanie, Przekazano → Wysłane po 1 dniu.
- [ ] Allegro: anulowanie = status + zwrot płatności + zwrot prowizji.
- [ ] Komunikaty przy pakowaniu (uwagi, anulowane/wysłane, instrukcje per SKU).
- [ ] Edycja potwierdzonego zamówienia cofa je na początek.
- [ ] Pole „Źródło” dla Subiekta; maile „w realizacji” / „wysłane” dla sklepu i zamówień telefonicznych.
- [ ] Archiwizacja zamówień osobistych po 88 dniach w „Skompletowane” (mail).

## Do wyjaśnienia z userem

- Czy 14 wyłączonych akcji (KleinPacket, „Spakowano → PA/FS”, „Utworzono przesyłkę → status”) to celowo wygaszone ścieżki?
- Kto ustawia „Synchronizacja dokumentów” dla zwykłych zamówień? Akcje BL robią to tylko dla hurtu; dla reszty
  najpewniej SubLinker (`MoveDocAfterCreateToStatus`) — potwierdzić w jego panelu.
- „Wstrzymane” nie ma żadnej automatyki ani w BL, ani w SubLinkerze — ręczny status?
- „Przywózka” w akcjach BL to tylko warunek edycji; ustawia i zdejmuje ją SubLinker (wyjaśnione 03.12).
