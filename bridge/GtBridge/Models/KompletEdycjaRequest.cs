using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace GtBridge.Models
{
    // Edycja ISTNIEJACEGO kompletu (rodzaj 8) przez Sfere - POST /api/komplet/edytuj.
    // Zakres celowo waski: usuniecie skladnikow i zmiana nazwy. Ceny, koszt i pola wlasne zostaja
    // nietkniete (zmiana CenaKartotekowa przelicza poziomy wg narzutow - nie ruszamy cen po cichu).
    public class KompletEdycjaRequest
    {
        [JsonPropertyName("symbol")]
        public string Symbol { get; set; } = "";

        // null = nazwa bez zmian; max 50 znakow (tw_Nazwa).
        [JsonPropertyName("nazwa")]
        public string? Nazwa { get; set; }

        // tw_Id skladnikow do usuniecia z kompletu (caly wiersz, niezaleznie od ilosci).
        [JsonPropertyName("usun_skladniki")]
        public List<int> UsunSkladniki { get; set; } = new();

        // true = zmiany w pamieci Subiekta, odczyt i Zamknij BEZ Zapisz.
        [JsonPropertyName("podglad")]
        public bool Podglad { get; set; }
    }

    public class KompletEdycjaResponse
    {
        [JsonPropertyName("sukces")] public bool Sukces { get; set; }
        [JsonPropertyName("podglad")] public bool Podglad { get; set; }
        [JsonPropertyName("tw_id")] public int? TwId { get; set; }
        [JsonPropertyName("przed")] public List<Dictionary<string, object?>> Przed { get; set; } = new();
        [JsonPropertyName("po")] public List<Dictionary<string, object?>> Po { get; set; } = new();
        [JsonPropertyName("pola")] public Dictionary<string, object?> Pola { get; set; } = new();
        // Nazwy metod kolekcji Skladniki z biblioteki typow (diagnostyka - nie zgadujemy API).
        [JsonPropertyName("metody_skladnikow")] public List<string> MetodySkladnikow { get; set; } = new();
        [JsonPropertyName("blad")] public string? Blad { get; set; }
        [JsonPropertyName("rodzaj")] public string? Rodzaj { get; set; }
    }
}
