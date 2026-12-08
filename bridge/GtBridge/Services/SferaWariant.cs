using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using GtBridge.Models;

namespace GtBridge.Services
{
    // Wariant towaru U / P jako "kopia" kartoteki bazy (zwroty Allegro, 2026-12-08). Sfera nie ma kopiowania towaru,
    // wiec: Towary.Wczytaj(baza) -> TowaryManager.DodajTowar() -> przepisanie pol -> ceny bazy -> Specjalna z zapytania
    // -> pola wlasne -> Zapisz. Przez Sfere, nie SQL (13 triggerow na tw__Towar, klucze z ins_ident - zob. zestawy).
    // Pole, ktorego Sfera nie pozwolila przepisac, trafia do "pominiete" - nie przemilczamy.
    public sealed partial class SferaGtService
    {
        private sealed class OdmowaWariantu : Exception
        {
            public OdmowaWariantu(string komunikat) : base(komunikat) { }
        }

        // Proste atrybuty obiektu Towar (gta.chm, TowarMembers) przepisywane 1:1 z bazy. Bez: Symbol, Nazwa (wariant ma
        // swoje), KodyKreskowe (warianty bez EAN-u), Pole1..Pole8 (lokalizacje WMS i pola innych kategorii), Uwagi.
        private static readonly string[] PolaWariantu =
        {
            "Opis", "Charakterystyka", "GrupaId", "ProducentId", "DostawcaId", "SymbolUDostawcy", "SprzedazVatId",
            "VatZakJakPrzySp", "Masa", "MasaNetto", "Objetosc", "PKWiU", "IntrastatKodWgCN", "IntrastatKrajPochodzeniaId",
            "DoSklepuInternetowego", "DoSerwisuAukcyjnego",
        };

        public Task<WariantResponse> ZalozWariantAsync(WariantRequest request)
        {
            var etykieta = $"WARIANT baza={request.BazaTwId}+{request.Sufiks} '{request.Nazwa}' spec={request.CenaSpecjalnaBrutto}" + (request.Podglad ? " [PODGLAD]" : "");
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("wariant", $"START {etykieta}");
            try
            {
                if (request.BazaTwId <= 0) throw new OdmowaWariantu("Brak towaru bazowego.");
                if (request.Sufiks != "U" && request.Sufiks != "P") throw new OdmowaWariantu("Sufiks musi byc U albo P.");
                if (string.IsNullOrWhiteSpace(request.Nazwa) || request.Nazwa.Length > 50)
                    throw new OdmowaWariantu("Nazwa pusta albo dluzsza niz 50 znakow (tw_Nazwa).");
                if (request.CenaSpecjalnaBrutto <= 0 || request.CenaSpecjalnaBrutto >= 100000 || decimal.Round(request.CenaSpecjalnaBrutto, 2) != request.CenaSpecjalnaBrutto)
                    throw new OdmowaWariantu($"Cena Specjalna {request.CenaSpecjalnaBrutto} poza zakresem albo wiecej niz 2 miejsca po przecinku.");
                var oczekiwany = PoziomyCenDozwolone[3];

                var odpowiedz = NaWatkuSta(() =>
                {
                    dynamic? baza = null; dynamic? tw = null;
                    dynamic subiekt = Polacz();
                    try
                    {
                        if (!(bool)subiekt.Towary.Istnieje(request.BazaTwId)) throw new OdmowaWariantu($"Towar tw_Id={request.BazaTwId} nie istnieje.");
                        baza = subiekt.Towary.Wczytaj(request.BazaTwId);
                        if (Convert.ToInt32(baza.Rodzaj) != 1) throw new OdmowaWariantu("Towar bazowy nie jest zwyklym towarem (rodzaj 1).");
                        string symbol = (Convert.ToString(baza.Symbol) ?? "").Trim() + request.Sufiks;
                        if (symbol.Length > 20) throw new OdmowaWariantu($"Symbol {symbol} dluzszy niz 20 znakow.");
                        if ((bool)subiekt.Towary.Istnieje(symbol)) throw new OdmowaWariantu($"Towar {symbol} juz istnieje.");

                        tw = subiekt.TowaryManager.DodajTowar();
                        tw.Symbol = symbol;
                        tw.Nazwa = request.Nazwa;
                        var wynik = new WariantResponse { Sukces = true, Podglad = request.Podglad, Symbol = symbol, Nazwa = request.Nazwa };

                        foreach (var pole in PolaWariantu)
                        {
                            try
                            {
                                object? w = ((object)baza).GetType().InvokeMember(pole, System.Reflection.BindingFlags.GetProperty, null, (object)baza, null);
                                if (w == null || w is DBNull) continue;
                                ((object)tw).GetType().InvokeMember(pole, System.Reflection.BindingFlags.SetProperty, null, (object)tw, new[] { w });
                            }
                            catch (Exception e) { wynik.Pominiete[pole] = (e.InnerException ?? e).Message; }
                        }

                        // Koszt najpierw (przelicza poziomy wg narzutow), potem ceny bazy na wierzch, na koncu Specjalna.
                        try { tw.CenaKartotekowa = baza.CenaKartotekowa; } catch (Exception e) { wynik.Pominiete["CenaKartotekowa"] = e.Message; }
                        int liczba = 0;
                        try { liczba = (int)baza.Ceny.Liczba; } catch { /* zostaje 0 */ }
                        for (int i = 1; i <= liczba; i++)
                        {
                            try { tw.Ceny.Element(i).Brutto = baza.Ceny.Element(i).Brutto; }
                            catch (Exception e) { wynik.Pominiete[$"Cena {i}"] = e.Message; }
                        }
                        dynamic spec = tw.Ceny.Element(3);
                        string nazwaCeny = (Convert.ToString(spec.Nazwa) ?? "").Trim();
                        string waluta = (Convert.ToString(spec.Waluta) ?? "").Trim();
                        if (!string.Equals(nazwaCeny, oczekiwany.Nazwa, StringComparison.OrdinalIgnoreCase) || !string.Equals(waluta, oczekiwany.Waluta, StringComparison.OrdinalIgnoreCase))
                            throw new OdmowaWariantu($"Poziom 3 to w tej bazie \"{nazwaCeny}\" {waluta}, oczekiwano \"{oczekiwany.Nazwa}\" {oczekiwany.Waluta}.");
                        spec.Brutto = (double)request.CenaSpecjalnaBrutto;

                        foreach (var nazwa in request.PolaWlasne)
                        {
                            try
                            {
                                object? w = ((object)baza).GetType().InvokeMember("PoleWlasne", System.Reflection.BindingFlags.GetProperty, null, (object)baza, new object[] { nazwa });
                                if (w == null || w is DBNull || (w is string sw && sw.Length == 0)) continue;
                                ((object)tw).GetType().InvokeMember("PoleWlasne", System.Reflection.BindingFlags.SetProperty, null, (object)tw, new object[] { nazwa, w });
                            }
                            catch (Exception e) { wynik.Pominiete[$"Pole wlasne {nazwa}"] = (e.InnerException ?? e).Message; }
                        }

                        // Odczyt z nowego towaru (przed Zapisz) - do porownania z baza po stronie Node.
                        static object? Bezp(Func<object?> f) { try { return f(); } catch (Exception e) { return $"! {e.Message}"; } }
                        foreach (var pole in PolaWariantu)
                        {
                            var p = pole;
                            wynik.Pola[p] = Bezp(() => ((object)tw).GetType().InvokeMember(p, System.Reflection.BindingFlags.GetProperty, null, (object)tw, null));
                        }
                        foreach (var nazwa in request.PolaWlasne)
                        {
                            var n = nazwa;
                            wynik.Pola[$"pw:{n}"] = Bezp(() => ((object)tw).GetType().InvokeMember("PoleWlasne", System.Reflection.BindingFlags.GetProperty, null, (object)tw, new object[] { n }));
                        }
                        foreach (var (poziom, w) in OdczytajCeny((object)tw))
                            wynik.Ceny.Add(new Dictionary<string, object?> { ["poziom"] = poziom, ["nazwa"] = w.Nazwa, ["waluta"] = w.Waluta, ["netto"] = w.Netto, ["brutto"] = w.Brutto });

                        if (!request.Podglad)
                        {
                            tw.Zapisz();
                            wynik.TwId = Convert.ToInt32(tw.Identyfikator);
                        }
                        return wynik;
                    }
                    catch (Exception ex) when (CzyZerwanie(ex))
                    {
                        PorzucSesje("zerwana przy wariancie");
                        tw = null; baza = null;
                        throw;
                    }
                    finally
                    {
                        // Zamknij bez Zapisz = porzucenie zmian (podglad i sciezka bledu). Baza tylko czytana.
                        if (tw != null) { try { tw.Zamknij(); } catch { /* zamykamy mimo bledu */ } }
                        if (baza != null) { try { baza.Zamknij(); } catch { /* jw. */ } }
                    }
                }, etykieta);

                _stan.ZapiszOk(request.Podglad ? $"Podglad wariantu {odpowiedz.Symbol}" : $"Wariant {odpowiedz.Symbol} tw_Id={odpowiedz.TwId}");
                Dziennik.Zapisz("wariant", $"OK {(request.Podglad ? "PODGLAD " : "")}{odpowiedz.Symbol} tw_Id={odpowiedz.TwId?.ToString() ?? "-"} pominiete={odpowiedz.Pominiete.Count} po {zegar.ElapsedMilliseconds} ms :: {etykieta}");
                return Task.FromResult(odpowiedz);
            }
            catch (Exception ex)
            {
                bool biznesowy = ex is OdmowaWariantu || CzyBiznesowy(ex);
                var blad = ex is OdmowaWariantu ? ex.Message : OpisBledu(ex);
                if (biznesowy) _stan.ZapiszOdmowa($"Wariant odrzucony: {blad}");
                else _stan.ZapiszBlad($"Wariant: {blad}");
                Dziennik.Zapisz("wariant", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {ex.GetType().Name}"
                    + (ex is COMException c ? $" HRESULT=0x{(uint)c.ErrorCode:X8}" : "") + $" :: {ex.Message}");
                return Task.FromResult(new WariantResponse { Sukces = false, Podglad = request.Podglad, Blad = blad, Rodzaj = biznesowy ? "biznesowy" : "techniczny" });
            }
        }
    }
}
