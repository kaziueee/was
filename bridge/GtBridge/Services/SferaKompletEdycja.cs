using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Threading.Tasks;
using GtBridge.Models;

namespace GtBridge.Services
{
    // Edycja istniejacego kompletu (2026-12-02, strzalki N1 sie koncza - z kompletow NERF8631Z*
    // wypada NERF8636). Przez Sfere, nie SQL: tw_Komplet ma klucze z ins_ident i triggery.
    public sealed partial class SferaGtService
    {
        [ComImport, Guid("00020400-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDispatchInfo
        {
            [PreserveSig] int GetTypeInfoCount(out int count);
            [PreserveSig] int GetTypeInfo(int iTInfo, int lcid, out ITypeInfo typeInfo);
        }

        // Nazwy metod/wlasciwosci obiektu COM z jego biblioteki typow.
        private static List<string> MetodyCom(object obiekt)
        {
            var wynik = new List<string>();
            try
            {
                if (obiekt is not IDispatchInfo disp) return wynik;
                if (disp.GetTypeInfo(0, 0, out var ti) != 0 || ti == null) return wynik;
                ti.GetTypeAttr(out IntPtr pAttr);
                var attr = Marshal.PtrToStructure<TYPEATTR>(pAttr);
                for (int i = 0; i < attr.cFuncs; i++)
                {
                    ti.GetFuncDesc(i, out IntPtr pFunc);
                    var fd = Marshal.PtrToStructure<FUNCDESC>(pFunc);
                    ti.GetDocumentation(fd.memid, out string nazwa, out _, out _, out _);
                    var rodzaj = fd.invkind == INVOKEKIND.INVOKE_FUNC ? "()" : "";
                    var wpis = $"{nazwa}{rodzaj}/{fd.cParams}";
                    if (!wynik.Contains(wpis)) wynik.Add(wpis);
                    ti.ReleaseFuncDesc(pFunc);
                }
                ti.ReleaseTypeAttr(pAttr);
            }
            catch (Exception e) { wynik.Add("! " + e.Message); }
            return wynik;
        }

        private static List<Dictionary<string, object?>> SkladnikiKompletu(dynamic tw)
        {
            var lista = new List<Dictionary<string, object?>>();
            int n = (int)tw.Skladniki.Liczba;
            for (int i = 1; i <= n; i++)
            {
                dynamic s = tw.Skladniki.Element(i);
                lista.Add(new Dictionary<string, object?> { ["tw_id"] = (int)s.TowarId, ["ilosc"] = (double)s.Ilosc });
            }
            return lista;
        }

        public Task<KompletEdycjaResponse> EdytujKompletAsync(KompletEdycjaRequest request)
        {
            var etykieta = $"KOMPLET-EDYCJA {request.Symbol} usun={string.Join(",", request.UsunSkladniki)}" +
                (request.UstawSkladniki.Count > 0 ? " ustaw=" + string.Join("+", request.UstawSkladniki.ConvertAll(x => $"{x.TwId}x{x.Ilosc}")) : "") +
                (request.CenaKartotekowa.HasValue ? $" koszt={request.CenaKartotekowa}" : "") +
                (request.Ceny.Count > 0 ? " ceny=" + string.Join(",", request.Ceny.ConvertAll(c => $"{c.Poziom}:{c.Brutto?.ToString() ?? "n" + c.Netto}")) : "") +
                (request.Nazwa != null ? $" nazwa='{request.Nazwa}'" : "") + (request.Podglad ? " [PODGLAD]" : "");
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("komplet", $"START {etykieta}");
            string krok = "start"; List<string> metodyTw = new(), metodySkl = new(), metodyTowary = new(), metodyEl = new();
            try
            {
                if (string.IsNullOrWhiteSpace(request.Symbol)) throw new OdmowaKompletu("Brak symbolu.");
                if (request.Nazwa != null && (request.Nazwa.Trim().Length == 0 || request.Nazwa.Length > 50))
                    throw new OdmowaKompletu("Nazwa pusta albo dluzsza niz 50 znakow (tw_Nazwa).");
                if (request.UstawSkladniki.Exists(x => x.Ilosc <= 0))
                    throw new OdmowaKompletu("Ilosc skladnika musi byc > 0 (do usuniecia sluzy usun_skladniki).");
                if (request.UstawSkladniki.Exists(x => request.UsunSkladniki.Contains(x.TwId)))
                    throw new OdmowaKompletu("Ten sam skladnik w usun_skladniki i ustaw_skladniki.");
                if (request.Ceny.Exists(c => c.Poziom < 1 || c.Poziom > 10 || (c.Brutto.HasValue == c.Netto.HasValue)))
                    throw new OdmowaKompletu("Cena: poziom 1..10 i dokladnie jedno z brutto/netto.");

                var odpowiedz = NaWatkuSta(() =>
                {
                    dynamic? tw = null;
                    try
                    {
                        dynamic subiekt = Polacz();
                        krok = "Towary-metody"; metodyTowary = MetodyCom((object)subiekt.Towary);
                        krok = "Towary.Istnieje";
                        if (!(bool)subiekt.Towary.Istnieje(request.Symbol))
                            throw new OdmowaKompletu($"Brak towaru o symbolu {request.Symbol}.");
                        krok = "Towary.Wczytaj";
                        tw = subiekt.Towary.Wczytaj(request.Symbol);
                        krok = "tw-metody"; metodyTw = MetodyCom((object)tw);
                        krok = "Skladniki-metody"; metodySkl = MetodyCom((object)tw.Skladniki);
                        var wynik = new KompletEdycjaResponse { Podglad = request.Podglad };
                        krok = "Identyfikator"; wynik.TwId = (int)tw.Identyfikator;
                        wynik.MetodySkladnikow = metodySkl;
                        krok = "Rodzaj"; int rodzaj = (int)tw.Rodzaj;
                        wynik.Pola["rodzaj"] = rodzaj;
                        wynik.Pola["nazwa_przed"] = (string)tw.Nazwa;
                        krok = "Skladniki-odczyt"; wynik.Przed = SkladnikiKompletu(tw);
                        krok = "Usun";

                        foreach (var id in request.UsunSkladniki)
                        {
                            int n = (int)tw.Skladniki.Liczba, indeks = 0;
                            for (int i = 1; i <= n; i++)
                                if ((int)tw.Skladniki.Element(i).TowarId == id) { indeks = i; break; }
                            if (indeks == 0) throw new OdmowaKompletu($"Skladnika tw_Id={id} nie ma w komplecie.");
                            if (n <= 1) throw new OdmowaKompletu("Nie usuwam ostatniego skladnika kompletu.");
                            dynamic el = tw.Skladniki.Element(indeks);
                            krok = "Element-metody"; metodyEl = MetodyCom((object)el);
                            krok = "Element.Usun";
                            if (!metodyEl.Contains("Usun()/0")) throw new OdmowaKompletu("Skladnik kompletu nie ma metody Usun() - zobacz metody_elementu.");
                            el.Usun();
                        }
                        int nowe = 0;
                        foreach (var u in request.UstawSkladniki)
                        {
                            krok = $"Ustaw {u.TwId}";
                            int n = (int)tw.Skladniki.Liczba, indeks = 0;
                            for (int i = 1; i <= n; i++)
                                if ((int)tw.Skladniki.Element(i).TowarId == u.TwId) { indeks = i; break; }
                            if (indeks > 0) tw.Skladniki.Element(indeks).Ilosc = (double)u.Ilosc;
                            else
                            {
                                dynamic skl = tw.Skladniki.Dodaj(u.TwId);
                                skl.Ilosc = (double)u.Ilosc;
                                nowe++;
                            }
                        }
                        krok = "Nazwa"; if (request.Nazwa != null) tw.Nazwa = request.Nazwa;
                        krok = "CenaKartotekowa"; if (request.CenaKartotekowa.HasValue) tw.CenaKartotekowa = (double)request.CenaKartotekowa.Value;
                        foreach (var c in request.Ceny)
                        {
                            krok = $"Cena {c.Poziom}";
                            dynamic cena = tw.Ceny.Element(c.Poziom);
                            if (c.Brutto.HasValue) cena.Brutto = (double)c.Brutto.Value;
                            else cena.Netto = (double)c.Netto!.Value;
                        }
                        krok = "odczyt-po";

                        wynik.Po = SkladnikiKompletu(tw);
                        wynik.Pola["nazwa_po"] = (string)tw.Nazwa;
                        wynik.Pola["metody_elementu"] = metodyEl;
                        krok = "odczyt-ceny";
                        var ceny = new List<Dictionary<string, object?>>();
                        int lc = (int)tw.Ceny.Liczba;
                        for (int i = 1; i <= lc; i++)
                        {
                            dynamic c = tw.Ceny.Element(i);
                            ceny.Add(new Dictionary<string, object?> { ["poziom"] = i, ["netto"] = (double)c.Netto, ["brutto"] = (double)c.Brutto });
                        }
                        wynik.Pola["ceny_po"] = ceny;
                        wynik.Pola["koszt_po"] = (double)tw.CenaKartotekowa;
                        int oczekiwane = wynik.Przed.Count - request.UsunSkladniki.Count + nowe;
                        if (wynik.Po.Count != oczekiwane)
                            throw new OdmowaKompletu($"Po zmianie {wynik.Po.Count} skladnikow, oczekiwano {oczekiwane} - nie zapisuje.");
                        foreach (var u in request.UstawSkladniki)
                            if (!wynik.Po.Exists(p => (int)p["tw_id"]! == u.TwId && Math.Abs((double)p["ilosc"]! - (double)u.Ilosc) < 1e-9))
                                throw new OdmowaKompletu($"Skladnik {u.TwId} po zmianie nie ma ilosci {u.Ilosc} - nie zapisuje.");

                        krok = "Zapisz"; if (!request.Podglad) tw.Zapisz();
                        wynik.Sukces = true;
                        return wynik;
                    }
                    catch (Exception ex) when (CzyZerwanie(ex))
                    {
                        PorzucSesje("zerwana przy edycji kompletu");
                        tw = null;
                        throw;
                    }
                    finally
                    {
                        if (tw != null) { try { tw.Zamknij(); } catch { } }
                    }
                }, etykieta);

                _stan.ZapiszOk(request.Podglad ? $"Podglad edycji {request.Symbol}" : $"Edycja kompletu {request.Symbol}");
                Dziennik.Zapisz("komplet", $"OK po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: przed={odpowiedz.Przed.Count} po={odpowiedz.Po.Count}");
                return Task.FromResult(odpowiedz);
            }
            catch (Exception ex)
            {
                var inner = ex is System.Reflection.TargetInvocationException tie && tie.InnerException != null ? tie.InnerException : ex;
                bool biznesowy = inner is OdmowaKompletu;
                var blad = biznesowy ? inner.Message : OpisBledu(inner);
                if (biznesowy) _stan.ZapiszOdmowa($"Edycja kompletu odrzucona: {blad}"); else _stan.ZapiszBlad($"Edycja kompletu: {blad}");
                Dziennik.Zapisz("komplet", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {inner.GetType().Name} :: {inner.Message}");
                var r = new KompletEdycjaResponse { Sukces = false, Podglad = request.Podglad, Blad = $"[{krok}] {blad}", Rodzaj = biznesowy ? "biznesowy" : "techniczny", MetodySkladnikow = metodySkl };
                r.Pola["metody_elementu"] = metodyEl;
                return Task.FromResult(r);
            }
        }
    }
}
