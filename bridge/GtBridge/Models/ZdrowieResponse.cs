using System;
using System.Text.Json.Serialization;

namespace GtBridge.Models
{
    // Odpowiedz GET /api/zdrowie - obraz stanu mostu BEZ dotykania Sfery (zob. GtController).
    // Czyta to routes/status.js w WMS: "zyje" mowi, ze proces odpowiada, a "sfera" - jak
    // skonczyla sie OSTATNIA realna operacja. Rozdzial jest tu sednem: przy zawieszonej Sferze
    // proces zyje i odpowiada, wiec samo "odpowiada na HTTP" nie znaczy "most dziala".
    public class ZdrowieResponse
    {
        [JsonPropertyName("zyje")]
        public bool Zyje { get; set; }

        // "ok" | "blad" | "nieznany" (nieznany = od startu procesu nie bylo zadnej operacji)
        [JsonPropertyName("sfera")]
        public string Sfera { get; set; } = "nieznany";

        // Komunikat ostatniej operacji (np. "MM 1634/2026" albo tresc bledu Sfery)
        [JsonPropertyName("komunikat")]
        public string Komunikat { get; set; } = "";

        [JsonPropertyName("czas")]
        public DateTime? Czas { get; set; }

        // Niepuste = watek STA JEST w trakcie wywolania od tego czasu. Dlugo niepuste = wisi.
        [JsonPropertyName("zajety_od")]
        public DateTime? ZajetyOd { get; set; }

        [JsonPropertyName("operacja")]
        public string? Operacja { get; set; }

        // Ile zadan czeka na watek STA (rosnie, gdy biezace wywolanie sie nie konczy)
        [JsonPropertyName("w_kolejce")]
        public int WKolejce { get; set; }

        [JsonPropertyName("start_procesu")]
        public DateTime StartProcesu { get; set; }

        // Co ten most umie ponad podstawe - Node wlacza nowe sciezki dopiero, gdy je tu zobaczy,
        // wiec Node i most mozna wdrazac w dowolnej kolejnosci. "mm_pozycje" = MM wielopozycyjne,
        // "cena_poziom_1" = /api/towar/cena zmienia tez cene Detaliczna (strona sklepu stacjonarnego),
        // "kfs" = /api/kfs (korekta FS - zwroty Allegro z ekranu WMS), "wariant" = /api/towar/wariant (U/P),
        // "rozmontowanie" = /api/montaz z rozmontowanie=true (RW zestawu -> PW skladnikow).
        [JsonPropertyName("mozliwosci")]
        public string[] Mozliwosci { get; set; } = new[] { "mm_pozycje", "cena_poziom_1", "kfs", "wariant", "rozmontowanie" };
    }
}
