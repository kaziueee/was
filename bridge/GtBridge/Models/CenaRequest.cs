using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace GtBridge.Models
{
    // Zmiana ceny sprzedazy istniejacego towaru - POST /api/towar/cena.
    // Dzis WYLACZNIE poziom 3 (Specjalna PLN = cena sklepu poszukiwaczefrajdy.pl). Zapis przez
    // Sfere, nie SQL: na tw_Cena wisi zaszyfrowany trigger InsERT (tr_tw_Cena_Updating), a GT
    // trzyma przy kazdym poziomie takze netto/zysk/narzut/marze - Sfera przelicza je jak reczna
    // edycja w Subiekcie (ustalenia 2026-12-01).
    public class CenaRequest
    {
        [JsonPropertyName("tw_id")]
        public int TwId { get; set; }

        // Poziom ceny 1..10 jak w tw_Cena; most przepuszcza tylko poziomy z listy dozwolonych.
        [JsonPropertyName("poziom")]
        public int Poziom { get; set; }

        [JsonPropertyName("brutto")]
        public decimal Brutto { get; set; }

        // Cena brutto, ktora WMS widzial przed decyzja. Gdy w Subiekcie jest juz inna (ktos ja
        // zmienil w miedzyczasie), most odmawia - nie nadpisujemy cudzej decyzji po cichu.
        // null = bez sprawdzenia.
        [JsonPropertyName("oczekiwana_brutto")]
        public decimal? OczekiwanaBrutto { get; set; }

        // true = ustaw w pamieci Subiekta, odczytaj netto i reszte poziomow, ZAMKNIJ BEZ ZAPISU.
        [JsonPropertyName("podglad")]
        public bool Podglad { get; set; }
    }

    public class CenaResponse
    {
        [JsonPropertyName("sukces")]
        public bool Sukces { get; set; }

        [JsonPropertyName("podglad")]
        public bool Podglad { get; set; }

        [JsonPropertyName("tw_id")]
        public int TwId { get; set; }

        [JsonPropertyName("symbol")]
        public string? Symbol { get; set; }

        [JsonPropertyName("poziom")]
        public int Poziom { get; set; }

        [JsonPropertyName("stara_brutto")]
        public decimal? StaraBrutto { get; set; }

        [JsonPropertyName("nowa_brutto")]
        public decimal? NowaBrutto { get; set; }

        [JsonPropertyName("nowa_netto")]
        public decimal? NowaNetto { get; set; }

        // Wszystkie poziomy PO zmianie (dowod, ze ruszyl sie tylko ten jeden).
        [JsonPropertyName("ceny")]
        public List<Dictionary<string, object?>> Ceny { get; set; } = new();

        [JsonPropertyName("blad")]
        public string? Blad { get; set; }

        // "biznesowy" (zly poziom, cena zmieniona w Subiekcie, brak towaru) / "techniczny".
        [JsonPropertyName("rodzaj")]
        public string? Rodzaj { get; set; }
    }
}
