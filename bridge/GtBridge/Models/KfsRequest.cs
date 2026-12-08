using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace GtBridge.Models
{
    // Faktura korygujaca (KFS) do ISTNIEJACEJ faktury sprzedazy - POST /api/kfs. Wola
    // scripts/kfs-wystaw.js. Wzor z gta.chm (SuDokument.NaPodstawie, przyklad 7): DodajKFS ->
    // NaPodstawie(dok_Id FS) -> na wybranych pozycjach IloscJmPoKorekcie / CenaNettoPrzedRabatemPoKorekcie.
    // Pozycje FS, ktorych nie podamy, zostaja bez zmian (Sfera wczytuje cala FS jako "przed korekta").
    public class KfsRequest
    {
        // dok__Dokument.dok_Id korygowanej FS.
        [JsonPropertyName("fs_id")]
        public int FsId { get; set; }

        // sl_PrzyczynaKorekty.pkr_Id dla zmienianych pozycji, chyba ze pozycja ma wlasna
        // (2 = pomylka w ilosci, 1 = pomylka w cenie, 8 = zwrot towaru).
        [JsonPropertyName("przyczyna_id")]
        public int? PrzyczynaId { get; set; }

        // Uwagi korekty - z kluczem "WMS-KFS:<klucz>", po ktorym skrypt sprawdza, czy korekta juz jest.
        [JsonPropertyName("uwagi")]
        public string? Uwagi { get; set; }

        [JsonPropertyName("pozycje")]
        public List<KfsPozycja> Pozycje { get; set; } = new();

        // Forma platnosci korekty: karta (sl_FormaPlatnosci, fp_Typ = 1; 11 = "Karta - EMAG_RO") i kwota
        // w walucie dokumentu - jak reczna KFS 4113/K4/2026 (zwrot kosztu wysylki eMAG). null = to, co ustawi Sfera.
        [JsonPropertyName("platnosc_karta_id")]
        public int? PlatnoscKartaId { get; set; }

        [JsonPropertyName("platnosc_karta_kwota")]
        public decimal? PlatnoscKartaKwota { get; set; }

        // true = zbuduj KFS w pamieci Subiekta, odczytaj przed/po i zamknij BEZ zapisu.
        [JsonPropertyName("podglad")]
        public bool Podglad { get; set; }
    }

    // Pozycje FS wskazujemy JEDNYM sposobem: tw_id (towar), lp (numer pozycji) albo usluga_jednorazowa
    // (jedyna pozycja bez towaru - tak GT zapisuje "Koszt wysylki" z importu eMAG).
    public class KfsPozycja
    {
        // Towar korygowanej pozycji. Gdy FS ma ten towar na kilku pozycjach, trzeba podac Lp.
        [JsonPropertyName("tw_id")]
        public int? TwId { get; set; }

        // true = jedyna usluga jednorazowa na FS (SuPozycjaKorekty.UslugaJednorazowa).
        [JsonPropertyName("usluga_jednorazowa")]
        public bool UslugaJednorazowa { get; set; }

        // Lp pozycji na FS (SuPozycjaKorekty.Lp) - opcjonalne, rozstrzyga duplikaty towaru.
        [JsonPropertyName("lp")]
        public int? Lp { get; set; }

        // Ilosc PO korekcie (0 = cala pozycja zwrocona); null = ilosc bez zmian.
        [JsonPropertyName("ilosc_po")]
        public decimal? IloscPo { get; set; }

        // Cena netto przed rabatem PO korekcie, w walucie FS; null = cena bez zmian.
        [JsonPropertyName("cena_netto_po")]
        public decimal? CenaNettoPo { get; set; }

        [JsonPropertyName("przyczyna_id")]
        public int? PrzyczynaId { get; set; }
    }

    public class KfsResponse
    {
        [JsonPropertyName("sukces")]
        public bool Sukces { get; set; }

        [JsonPropertyName("podglad")]
        public bool Podglad { get; set; }

        // NumerPelny po zapisie (np. "KFS 4113/K4/2026").
        [JsonPropertyName("numer")]
        public string? Numer { get; set; }

        [JsonPropertyName("naglowek")]
        public Dictionary<string, object?> Naglowek { get; set; } = new();

        // Wszystkie pozycje KFS: przed i po korekcie (odczyt z obiektu Sfery).
        [JsonPropertyName("pozycje")]
        public List<Dictionary<string, object?>> Pozycje { get; set; } = new();

        [JsonPropertyName("blad")]
        public string? Blad { get; set; }

        [JsonPropertyName("rodzaj")]
        public string? Rodzaj { get; set; }
    }
}
