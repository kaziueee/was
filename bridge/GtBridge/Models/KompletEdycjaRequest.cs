using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace GtBridge.Models
{
    // Edycja ISTNIEJACEGO kompletu (rodzaj 8) przez Sfere - POST /api/komplet/edytuj.
    // Usuniecie skladnikow, zmiana nazwy, ilosc skladnika / nowy skladnik (2026-12-04) oraz koszt
    // i ceny - TYLKO gdy podane w zadaniu. Pola wlasne zostaja nietkniete. Zmiana CenaKartotekowa
    // przelicza poziomy wg narzutow, wiec ceny z zadania ustawiamy PO niej (jak przy zakladaniu).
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

        // Ilosc skladnika: istniejacy dostaje nowa ilosc, brakujacy jest dodawany (Skladniki.Dodaj).
        [JsonPropertyName("ustaw_skladniki")]
        public List<KompletSkladnik> UstawSkladniki { get; set; } = new();

        // null = koszt bez zmian.
        [JsonPropertyName("cena_kartotekowa")]
        public decimal? CenaKartotekowa { get; set; }

        // Ceny poziomow (Ceny.Element(i) = poziom i, jak w KompletRequest); pusta lista = bez zmian.
        [JsonPropertyName("ceny")]
        public List<KompletCena> Ceny { get; set; } = new();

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
