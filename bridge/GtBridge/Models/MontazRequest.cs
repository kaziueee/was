using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace GtBridge.Models
{
    // Montaz zestawu (kompletu, rodzaj 8) na zadanie z WMS - POST /api/montaz. Wola Node
    // (routes/zestawienia.js, przycisk „Zmontuj z K4”) po przeliczeniu planu montazu.
    //
    // Sfera nie ma publicznej operacji kompletacji (KompletacjaTypEnum/KompletacjaZdarzenia sa, obiektu
    // nie ma), wiec most robi to, co robi kompletacja w Subiekcie, dwoma dokumentami:
    //   RW (rozchod wewnetrzny) na skladniki  ->  PW (przychod wewnetrzny) na zestaw, po cenie z RW.
    // Powiazania PW -> RW (dok_DoDokId) przez Sfere ustawic sie nie da (DoDokumentuId tylko do odczytu),
    // dlatego numer drugiego dokumentu idzie do uwag obu.
    public class MontazRequest
    {
        // tw_Id zestawu (rodzaj 8) - pozycja PW.
        [JsonPropertyName("zestaw_id")]
        public int ZestawId { get; set; }

        // Ile kompletow - ilosc na PW.
        [JsonPropertyName("ilosc")]
        public decimal Ilosc { get; set; }

        // sl_Magazyn.mag_Id obu dokumentow (K4 = 4). Sfera bierze magazyn z sesji - most przestawia i przywraca.
        [JsonPropertyName("magazyn_id")]
        public int MagazynId { get; set; }

        // sl_Kategoria.kat_Id obu dokumentow (9 = „Komplet”, jak u automatu kompletacji); null = domyslna.
        [JsonPropertyName("kategoria_id")]
        public int? KategoriaId { get; set; }

        // Klucz idempotencji "WMS-MONTAZ:..." - na poczatku uwag obu dokumentow. Node przed ponowieniem
        // szuka po nim dokumentow w GT, zeby nie zmontowac drugi raz.
        [JsonPropertyName("klucz")]
        public string? Klucz { get; set; }

        // Reszta uwag ("montaz SYMBOL x2 | kto | kiedy"). Most dokleja "do RW/PW <numer>" drugiego dokumentu.
        [JsonPropertyName("opis")]
        public string? Opis { get; set; }

        // Skladniki z ilosciami LACZNIE na cala ilosc kompletow (nie na 1 sztuke) - pozycje RW.
        [JsonPropertyName("skladniki")]
        public List<MontazSkladnik> Skladniki { get; set; } = new();

        // true = zbuduj RW i PW w pamieci Subiekta, odczytaj i zamknij BEZ zapisu.
        [JsonPropertyName("podglad")]
        public bool Podglad { get; set; }

        // true = ROZMONTOWANIE (zwroty Allegro: zestaw wrocil na KFS i ma trafic na wozek jako skladniki):
        //   RW na zestaw (ilosc)  ->  PW na skladniki, wartosc RW rozdzielona wg "waga" skladnikow (koszt 1 szt.).
        // Ten sam klucz WMS-MONTAZ:, te same zabezpieczenia (PW nieudane = RW wycofane). Mozliwosc "rozmontowanie".
        [JsonPropertyName("rozmontowanie")]
        public bool Rozmontowanie { get; set; }
    }

    public class MontazSkladnik
    {
        [JsonPropertyName("tw_id")]
        public int TwId { get; set; }

        [JsonPropertyName("ilosc")]
        public decimal Ilosc { get; set; }

        // Tylko przy rozmontowaniu: waga do podzialu wartosci RW (zwykle koszt 1 szt. skladnika). Brak / 0 wszedzie =
        // podzial po ilosci.
        [JsonPropertyName("waga")]
        public decimal? Waga { get; set; }
    }

    public class MontazResponse
    {
        [JsonPropertyName("sukces")]
        public bool Sukces { get; set; }

        [JsonPropertyName("podglad")]
        public bool Podglad { get; set; }

        [JsonPropertyName("rw_id")]
        public int? RwId { get; set; }

        [JsonPropertyName("rw_numer")]
        public string? RwNumer { get; set; }

        [JsonPropertyName("pw_id")]
        public int? PwId { get; set; }

        [JsonPropertyName("pw_numer")]
        public string? PwNumer { get; set; }

        // Wartosc magazynowa RW (koszt skladnikow) i cena netto 1 kompletu na PW.
        [JsonPropertyName("wartosc_rw")]
        public decimal? WartoscRw { get; set; }

        [JsonPropertyName("cena_pw")]
        public decimal? CenaPw { get; set; }

        [JsonPropertyName("wartosc_pw")]
        public decimal? WartoscPw { get; set; }

        // Gdy PW sie nie udalo: czy RW zostalo wycofane (usuniete). false + rw_numer = RW zostalo
        // w GT bez PW - wymaga reki czlowieka (Node zapisuje to do audytu i awarii).
        [JsonPropertyName("rw_wycofane")]
        public bool? RwWycofane { get; set; }

        // Ostrzezenia, ktore nie przerywaja montazu (np. nie udalo sie dopisac numeru PW do uwag RW).
        [JsonPropertyName("ostrzezenia")]
        public List<string> Ostrzezenia { get; set; } = new();

        [JsonPropertyName("rw_pozycje")]
        public List<Dictionary<string, object?>> RwPozycje { get; set; } = new();

        // Rozmontowanie: ceny netto 1 szt. skladnikow na PW (tw_id, ilosc, cena).
        [JsonPropertyName("pw_pozycje")]
        public List<Dictionary<string, object?>> PwPozycje { get; set; } = new();

        [JsonPropertyName("blad")]
        public string? Blad { get; set; }

        [JsonPropertyName("rodzaj")]
        public string? Rodzaj { get; set; }
    }
}
