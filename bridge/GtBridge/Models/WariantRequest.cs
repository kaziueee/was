using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace GtBridge.Models
{
    // POST /api/towar/wariant - nowy towar-wariant istniejacego (U = uszkodzony, P = poprezentacyjny) jako "kopia"
    // kartoteki bazy: Sfera nie ma kopiowania towaru (gta.chm: TowaryManager = DodajTowar/DodajKomplet/...), wiec most
    // zaklada towar przez DodajTowar i przepisuje pola bazy. Bez EAN-u (warianty w GT go nie maja) i bez Pole1..8
    // (lokalizacje WMS). Wola services/zwroty-allegro-wariant.js (zwroty Allegro, 2026-12-08).
    public class WariantRequest
    {
        // tw_Id towaru bazowego (rodzaj 1).
        [JsonPropertyName("baza_tw_id")]
        public int BazaTwId { get; set; }

        // "U" albo "P" - dopisywane do symbolu bazy.
        [JsonPropertyName("sufiks")]
        public string Sufiks { get; set; } = "";

        // Nazwa wariantu (tw_Nazwa, max 50) - sklada Node: nazwa bazy + " uszk" / " popr" (konwencja w GT).
        [JsonPropertyName("nazwa")]
        public string Nazwa { get; set; } = "";

        // Cena Specjalna (poziom 3, sklep) brutto PLN - wpisuje biuro (decyzja usera 08.12).
        [JsonPropertyName("cena_specjalna_brutto")]
        public decimal CenaSpecjalnaBrutto { get; set; }

        // Nazwy pol wlasnych (rozszerzonych) do przepisania z bazy, np. "Wymiary", "Waga produktu".
        [JsonPropertyName("pola_wlasne")]
        public List<string> PolaWlasne { get; set; } = new();

        // true = towar zbudowany i odczytany, zamkniety BEZ zapisu.
        [JsonPropertyName("podglad")]
        public bool Podglad { get; set; }
    }

    public class WariantResponse
    {
        [JsonPropertyName("sukces")]
        public bool Sukces { get; set; }

        [JsonPropertyName("podglad")]
        public bool Podglad { get; set; }

        [JsonPropertyName("tw_id")]
        public int? TwId { get; set; }

        [JsonPropertyName("symbol")]
        public string? Symbol { get; set; }

        [JsonPropertyName("nazwa")]
        public string? Nazwa { get; set; }

        // Poziomy cen po ustawieniu (odczyt z obiektu Sfery).
        [JsonPropertyName("ceny")]
        public List<Dictionary<string, object?>> Ceny { get; set; } = new();

        // Przepisane pola (odczyt z nowego towaru) - do porownania z baza.
        [JsonPropertyName("pola")]
        public Dictionary<string, object?> Pola { get; set; } = new();

        // Pola bazy, ktorych nie udalo sie przepisac (nazwa: przyczyna) - nie przemilczamy.
        [JsonPropertyName("pominiete")]
        public Dictionary<string, string> Pominiete { get; set; } = new();

        [JsonPropertyName("blad")]
        public string? Blad { get; set; }

        [JsonPropertyName("rodzaj")]
        public string? Rodzaj { get; set; }
    }
}
