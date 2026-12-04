using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace GtBridge.Models
{
    // Zadanie wystawienia dokumentu MM (przesuniecie miedzymagazynowe) w GT
    public class MmRequest
    {
        [JsonPropertyName("artykul_gt_id")]
        public string ArtykulGtId { get; set; } = "";

        // Symbole magazynow (K4/K4G/MAG/LS) - do logow/diagnostyki.
        [JsonPropertyName("magazyn_zrodlowy")]
        public string MagazynZrodlowy { get; set; } = "";

        [JsonPropertyName("magazyn_docelowy")]
        public string MagazynDocelowy { get; set; } = "";

        // Id magazynow GT (sl_Magazyn.mag_Id) - tym posluguje sie Sfera
        // (SuDokument.MagazynNadawczyId / MagazynOdbiorczyId). Node rozwiazuje
        // symbol -> id z sl_Magazyn (zob. config/magazyny.js).
        [JsonPropertyName("magazyn_zrodlowy_id")]
        public int MagazynZrodlowyId { get; set; }

        [JsonPropertyName("magazyn_docelowy_id")]
        public int MagazynDocelowyId { get; set; }

        [JsonPropertyName("ilosc")]
        public decimal Ilosc { get; set; }

        [JsonPropertyName("operator")]
        public string? Operator { get; set; }

        // Gotowa tresc Uwag dokumentu (Faza A#3), budowana po stronie Node:
        // "WMS-RUCH:<id> | kto | kiedy". Most tylko wpisuje ja do dok_Uwagi. Zawiera klucz
        // idempotencji (Node odnajduje po nim dokument przy ponowieniu, zamiast wystawic drugi
        // MM po zgubionej odpowiedzi HTTP) oraz slad kto/kiedy zrobil przesuniecie.
        [JsonPropertyName("uwagi")]
        public string? Uwagi { get; set; }

        // MM wielopozycyjne (przerzuty do sklepu: jeden dokument na zamowienie i magazyn zrodlowy).
        // Gdy niepuste, ArtykulGtId/Ilosc sa ignorowane i dokument dostaje WSZYSTKIE pozycje w tej
        // kolejnosci (ten sam towar moze wystapic kilka razy; Node i tak scala pozycje po towarze). Node uzywa
        // tego pola tylko wtedy, gdy /api/zdrowie zglasza "mm_pozycje" (stary most ignorowalby pole
        // i wystawil MM z jedna pozycja).
        [JsonPropertyName("pozycje")]
        public List<MmPozycja>? Pozycje { get; set; }
    }

    public class MmPozycja
    {
        [JsonPropertyName("artykul_gt_id")]
        public string ArtykulGtId { get; set; } = "";

        [JsonPropertyName("ilosc")]
        public decimal Ilosc { get; set; }
    }
}
