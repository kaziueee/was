using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using GtBridge.Models;
using Microsoft.Extensions.Options;

namespace GtBridge.Services
{
    // Docelowa integracja z Subiekt GT przez Sfere (COM / OLE Automation),
    // biblioteka "InsERT GT dla aplikacji - Biblioteka obiektowa".
    //
    // Uzywamy late-bound COM (Type.GetTypeFromProgID + dynamic), zeby projekt
    // dalo sie zbudowac rowniez na maszynie bez zainstalowanego Subiekta GT -
    // dziala wylacznie na serwerze (Windows), gdzie biblioteka Sfery jest zarejestrowana.
    //
    // Logowanie i WystawMmAsync zaimplementowane wg modelu obiektowego z gta.chm
    // (obiekt GT, Uruchom, Dodatki.Szyfruj, SuDokumentyManager.DodajMM, SuDokument,
    // SuPozycje.Dodaj). Pozostale metody (lokalizacje/stany/inwentaryzacja) - patrz nizej.
    public sealed partial class SferaGtService : ISferaGtService, IDisposable
    {
        private readonly SferaOptions _opcje;
        private readonly StanMostu _stan;
        private dynamic? _subiekt;

        // Sfera (COM automation InsERT GT) wymaga apartamentu STA. Watki ASP.NET Core
        // sa MTA, wiec utworzenie obiektu COM wprost konczy sie 0x8000FFFF (E_UNEXPECTED,
        // "katastrofalny blad"). Dlatego CALA praca z COM (tworzenie i uzycie obiektu)
        // idzie na jeden dedykowany watek STA - on tez naturalnie serializuje wywolania
        // (Sfera nie jest watkowo-bezpieczna).
        private readonly BlockingCollection<Action> _zadania = new();
        private readonly Thread _watekSta;

        // Ukryty Subiekt.exe obslugujacy _subiekt (dziecko tego procesu) - pid i czas startu, zeby
        // straznik mogl rozpoznac JEGO awarie w dzienniku Windows. Zob. ProcesySubiekta.
        private readonly object _blokadaPid = new();
        private int? _pidSubiekta;
        private DateTime? _startSubiekta;

        // Straznik: co minute sprawdza, czy Windows nie zapisal awarii Subiekta mostu. Bez niego
        // martwa sesja wychodzila na jaw dopiero przy pierwszym MM (13.11: Subiekt padl o 19:40,
        // pierwsze MM padloby nastepnego dnia rano). Nie dotyka COM ani watku STA.
        private static readonly TimeSpan CoIleStraznik = TimeSpan.FromMinutes(1);
        private static readonly TimeSpan OknoStraznika = TimeSpan.FromMinutes(3);
        private readonly Timer _straznik;
        private int _straznikPracuje;
        private bool _straznikBladZgloszony;

        public SferaGtService(IOptions<SferaOptions> opcje, StanMostu stan)
        {
            _opcje = opcje.Value;
            _stan = stan;
            _watekSta = new Thread(PetlaSta) { IsBackground = true, Name = "SferaSTA" };
            _watekSta.SetApartmentState(ApartmentState.STA);
            _watekSta.Start();
            _straznik = new Timer(SprawdzCzySubiektZyje, null, CoIleStraznik, CoIleStraznik);
        }

        // Petla watku STA - wykonuje kolejno zadania z kolejki. Kazde zadanie ma
        // wlasny try/catch (w NaWatkuSta), wiec petla nie umiera na bledzie.
        private void PetlaSta()
        {
            foreach (var zadanie in _zadania.GetConsumingEnumerable())
            {
                zadanie();
            }
        }

        // Wykonuje funkcje na watku STA i czeka na wynik (lub propaguje wyjatek).
        //
        // Czekamy BEZ timeoutu - i tak zostaje, bo wywolania COM nie da sie przerwac: timeout
        // zwolnilby tylko watek HTTP, a zadanie dalej blokowaloby kolejke STA (zmiana zachowania
        // bez zysku). Zamiast tego RAPORTUJEMY: `opis` trafia do StanMostu (widzi go /api/zdrowie
        // jako "zajety_od"), wiec zawieszenie da sie zobaczyc z zewnatrz zamiast zgadywac.
        private T NaWatkuSta<T>(Func<T> funkcja, string opis = "operacja")
        {
            Exception? blad = null;
            T wynik = default!;
            using var gotowe = new ManualResetEventSlim(false);
            _stan.ZadanieWKolejce();
            _zadania.Add(() =>
            {
                _stan.ZadanieStart(opis);
                try { wynik = funkcja(); }
                catch (Exception e) { blad = e; }
                finally { _stan.ZadanieKoniec(); gotowe.Set(); }
            });
            gotowe.Wait();
            if (blad != null) throw blad;
            return wynik;
        }

        // Wartosci enumow Sfery (gta.chm) - uzywamy ich liczbowo, bo late-bound COM
        // nie zna stalych InsERT.* z type library.
        private const int ProduktSubiekt = 1;            // ProduktEnum.gtaProduktSubiekt
        private const int AutentykacjaMieszana = 0;      // AutentykacjaEnum.gtaAutentykacjaMieszana
        private const int UruchomDopasujOperatora = 2;   // UruchomDopasujEnum.gtaUruchomDopasujOperatora
        private const int UruchomNowy = 2;               // UruchomEnum.gtaUruchomNowy
        private const int UruchomWTle = 4;               // UruchomEnum.gtaUruchomWTle
        private const int DokumentStatusWywolany = 1;    // SubiektDokumentStatusEnum.gtaSubiektDokumentStatusWywolany
        private const int SubiektDokumentMM = -27;       // SubiektDokumentEnum.gtaSubiektDokumentMM (0xFFFFFFE5)
        private const int SubiektDokumentZK = -8;        // SubiektDokumentEnum.gtaSubiektDokumentZK (0xFFFFFFF8)
        private const int SubiektDokumentKFS = -26;      // SubiektDokumentEnum.gtaSubiektDokumentKFS (0xFFFFFFE6)
        private const int DokTypZK = 16;                 // dok__Dokument.dok_Typ ZK - tak oddaje go SuDokument.Typ po Wczytaj

        // Laczy sie z Subiektem GT przez Sfere (obiekt InsERT.GT -> Subiekt). Uruchamia
        // dedykowana instancje w tle (gtaUruchomNowy | gtaUruchomWTle) - bez okna UI.
        // Polaczenie jest cache'owane (_subiekt). Hasla szyfrujemy w runtime przez
        // InsERT.Dodatki.Szyfruj - Sfera nie przyjmuje hasel jawnych. Zob. gta.chm >
        // obiekt GT, metoda Uruchom, Dodatki.Szyfruj.
        // Wolane wylacznie z watku STA (przez NaWatkuSta) - obiekt COM tworzony i
        // uzywany na tym samym watku STA, czego wymaga Sfera.
        private dynamic Polacz()
        {
            if (_subiekt != null)
            {
                return _subiekt;
            }

            // Zalogowanie do Sfery to zdarzenie rzadkie i wazne diagnostycznie: sesja zyje potem
            // przez CALY proces (pole _subiekt), wiec z logu widac, ktora sesja obslugiwala dany MM.
            Dziennik.Zapisz("sfera", $"Loguje sie do Sfery: baza={_opcje.Baza} serwer={_opcje.Serwer} operator={_opcje.Operator}");

            var typGt = Type.GetTypeFromProgID(_opcje.ProgId)
                ?? throw new InvalidOperationException(
                    $"Nie znaleziono zarejestrowanego komponentu COM '{_opcje.ProgId}'. " +
                    "Sprawdz, czy Subiekt GT wraz z Sfera sa zainstalowane na tym serwerze " +
                    "(Pomoc > gta.chm > Sfera dla aplikacji > Pierwsze kroki).");

            var typDodatki = Type.GetTypeFromProgID("InsERT.Dodatki")
                ?? throw new InvalidOperationException(
                    "Nie znaleziono komponentu COM 'InsERT.Dodatki' (potrzebny do szyfrowania hasel Sfery).");

            dynamic gt = Activator.CreateInstance(typGt)
                ?? throw new InvalidOperationException($"Nie udalo sie utworzyc instancji '{_opcje.ProgId}'.");
            dynamic dodatki = Activator.CreateInstance(typDodatki)
                ?? throw new InvalidOperationException("Nie udalo sie utworzyc instancji 'InsERT.Dodatki'.");

            gt.Produkt = ProduktSubiekt;
            gt.Autentykacja = AutentykacjaMieszana;
            gt.Serwer = _opcje.Serwer;
            gt.Uzytkownik = _opcje.Uzytkownik;
            gt.UzytkownikHaslo = dodatki.Szyfruj(Sekrety.Haslo(_opcje.UzytkownikHaslo, _opcje.UzytkownikHasloDpapi));
            gt.Baza = _opcje.Baza;
            gt.Operator = _opcje.Operator;
            var hasloOperatora = Sekrety.Haslo(_opcje.OperatorHaslo, _opcje.OperatorHasloDpapi);
            if (!string.IsNullOrEmpty(hasloOperatora))
            {
                gt.OperatorHaslo = dodatki.Szyfruj(hasloOperatora);
            }

            _subiekt = gt.Uruchom(UruchomDopasujOperatora, UruchomNowy | UruchomWTle);
            ZapamietajPidSubiekta();
            Dziennik.Zapisz("sfera", $"Zalogowano - nowa sesja Subiekta (dziala w tle, bez okna), pid={_pidSubiekta?.ToString() ?? "?"}");
            return _subiekt;
        }

        // Po zalogowaniu: najmlodszy Subiekt.exe, ktorego rodzicem jest most, to ten od _subiekt.
        private void ZapamietajPidSubiekta()
        {
            int? pid = null;
            DateTime? start = null;
            try
            {
                foreach (var kandydat in ProcesySubiekta.Dzieci())
                {
                    try
                    {
                        using var p = Process.GetProcessById(kandydat);
                        if (start == null || p.StartTime > start) { pid = kandydat; start = p.StartTime; }
                    }
                    catch { /* proces zdazyl zniknac */ }
                }
            }
            catch (Exception ex) { Dziennik.Zapisz("sfera", $"Nie ustalilem pid Subiekta mostu: {ex.Message}"); }
            lock (_blokadaPid) { _pidSubiekta = pid; _startSubiekta = start; }
        }

        // HRESULT-y ZERWANEJ sesji: proces Subiekta, z ktorym rozmawiamy, nie zyje albo odlaczyl
        // obiekty. Taka sesja juz nie wroci - kazde kolejne wywolanie skonczy sie tym samym bledem
        // (12.11: cztery MM pod rzad w 0-13 ms), wiec trzeba ja porzucic i zalogowac sie od nowa.
        private static readonly HashSet<uint> BledyZerwania = new()
        {
            0x80010108, // RPC_E_DISCONNECTED - obiekt odlaczyl sie od klientow (12.11.2026)
            0x800706BA, // RPC_S_SERVER_UNAVAILABLE - serwer RPC niedostepny (14.09, 08.10, 02.11)
            0x800706BE, // RPC_S_CALL_FAILED - wywolanie zdalne nie powiodlo sie
            0x80010007, // RPC_E_SERVER_DIED - serwer padl w trakcie wywolania
            0x80010012, // RPC_E_SERVER_DIED_DNE - serwer padl, wywolanie nie doszlo
        };

        private static bool CzyZerwanie(Exception ex) =>
            ex is COMException com && BledyZerwania.Contains((uint)com.ErrorCode);

        // Porzuca martwa sesje: zwalnia obiekt COM i ubija Subiekta mostu (inaczej zostaje sierota,
        // jak 12.11 pid 31172). Kolejne Polacz() zaloguje sie od nowa. Wolane na watku STA.
        private void PorzucSesje(string powod)
        {
            var stary = _subiekt;
            _subiekt = null;
            lock (_blokadaPid) { _pidSubiekta = null; _startSubiekta = null; }
            if (stary != null)
            {
                try { Marshal.FinalReleaseComObject(stary); } catch { /* martwy obiekt - trudno */ }
            }
            ProcesySubiekta.UbijDzieci(powod);
            Dziennik.Zapisz("sfera", $"Sesja Sfery porzucona ({powod}) - przy nastepnej operacji logowanie od nowa");
        }

        // Nowy dokument MM, ze sprawdzeniem sesji. Pierwsze wywolanie COM w MM to wlasnie to -
        // na martwej sesji pada TU, zanim cokolwiek powstanie w GT (Dodaj tworzy dokument tylko
        // w pamieci Subiekta, do bazy trafia dopiero Zapisz). Dlatego TYLKO tutaj wolno od razu
        // powtorzyc na nowej sesji: magazynier nie zobaczy bledu. Zerwanie pozniej (po Dodaj)
        // NIE jest powtarzane w moscie - mogl powstac dokument; ponawia job WMS, ktory najpierw
        // szuka w GT dokumentu po kluczu WMS-RUCH (gt-dokumenty.znajdzMMpoKluczu).
        private dynamic NowyDokumentMm()
        {
            try
            {
                return Polacz().Dokumenty.Dodaj(SubiektDokumentMM);
            }
            catch (Exception ex) when (CzyZerwanie(ex))
            {
                Dziennik.Zapisz("sfera", $"Sesja Sfery zerwana przed MM (0x{(uint)((COMException)ex).ErrorCode:X8}) - loguje sie od nowa i powtarzam");
                PorzucSesje("zerwana przed MM");
                return Polacz().Dokumenty.Dodaj(SubiektDokumentMM);
            }
        }

        // Callback straznika (watek puli, nie STA). Patrz _straznik.
        private void SprawdzCzySubiektZyje(object? _)
        {
            if (Interlocked.Exchange(ref _straznikPracuje, 1) == 1) return;
            try
            {
                int? pid;
                DateTime? start;
                lock (_blokadaPid) { pid = _pidSubiekta; start = _startSubiekta; }
                if (pid == null || start == null) return;

                bool padl;
                try { padl = ProcesySubiekta.PadlWedlugDziennika(pid.Value, start.Value, OknoStraznika); }
                catch (Exception ex)
                {
                    // Raz na proces - straznik chodzi co minute, a brak dostepu do dziennika
                    // to stan trwaly, nie zdarzenie.
                    if (!_straznikBladZgloszony)
                    {
                        _straznikBladZgloszony = true;
                        Dziennik.Zapisz("straznik", $"Nie moge czytac dziennika Windows - straznik nieaktywny: {ex.Message}");
                    }
                    return;
                }
                if (!padl) return;

                lock (_blokadaPid)
                {
                    if (_pidSubiekta != pid) return; // w miedzyczasie sesja zostala juz wymieniona
                    _pidSubiekta = null;
                    _startSubiekta = null;
                }
                Dziennik.Zapisz("straznik", $"Subiekt mostu pid={pid} padl (Application Error 1000) - porzucam sesje i loguje sie od nowa");
                _stan.ZapiszBlad("Subiekt mostu padl - loguje sie od nowa");

                // Ubicie POZA watkiem STA: gdyby STA wisial w wywolaniu do zombie, smierc procesu
                // zwroci mu blad RPC i odblokuje kolejke.
                ProcesySubiekta.UbijDzieci("Subiekt mostu padl");
                NaWatkuSta<object?>(() => { PorzucSesje("Subiekt mostu padl"); return null; }, "porzucenie sesji");
                TestPolaczeniaAsync().GetAwaiter().GetResult(); // loguje sie od nowa i ustawia StanMostu
            }
            catch (Exception ex)
            {
                Dziennik.Zapisz("straznik", $"Blad straznika: {ex.Message}");
            }
            finally
            {
                Volatile.Write(ref _straznikPracuje, 0);
            }
        }

        // Wystawia dokument MM (przesuniecie miedzymagazynowe) w GT przez Sfere.
        // Dziala dla dowolnego kierunku miedzy magazynami GT (K4/K4G/MAG/LS) - kierunek
        // okreslaja MagazynNadawczyId (zrodlo) i MagazynOdbiorczyId (cel) z request.
        // StatusDokumentu = Wywolany => realny skutek magazynowy (przerzuca stany).
        // Nie rzuca - bledy (w tym brak towaru na magazynie, brak licencji Sfery) zwraca
        // w DokumentResponse.Blad, zeby Node mogl zostawic ruch jako 'pending'.
        public Task<DokumentResponse> WystawMmAsync(MmRequest request)
        {
            // Log przed i po KAZDYM MM - to jedyny slad, ktory przezyje restart mostu. Kluczem
            // laczacym z WMS sa Uwagi ("WMS-RUCH:<id>"), stad ida do linii logu.
            var wielo = request.Pozycje != null && request.Pozycje.Count > 0;
            var etykieta = wielo
                ? $"MM {request.Pozycje!.Count} poz. ({string.Join(", ", request.Pozycje.Select(p => $"{p.ArtykulGtId}x{p.Ilosc}"))}) mag {request.MagazynZrodlowyId}->{request.MagazynDocelowyId} [{request.Uwagi}]"
                : $"MM tw={request.ArtykulGtId} x{request.Ilosc} mag {request.MagazynZrodlowyId}->{request.MagazynDocelowyId} [{request.Uwagi}]";
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("mm", $"START {etykieta}");
            try
            {
                var odpowiedz = NaWatkuSta(() =>
                {
                  try
                  {
                    dynamic dok = NowyDokumentMm();
                    dok.MagazynNadawczyId = request.MagazynZrodlowyId;
                    dok.MagazynOdbiorczyId = request.MagazynDocelowyId;

                    // MM wielopozycyjne: kazda pozycja osobna linia (ten sam towar moze wystapic
                    // kilka razy - kazda linia to jeden ruch WMS). Pojedyncze: jak dotad.
                    int liczba = 0;
                    if (wielo)
                    {
                        foreach (var p in request.Pozycje!)
                        {
                            if (p.Ilosc <= 0) throw new ArgumentException($"Pozycja MM z iloscia {p.Ilosc} (tw {p.ArtykulGtId})");
                            dynamic poz = dok.Pozycje.Dodaj(long.Parse(p.ArtykulGtId));
                            poz.IloscJm = p.Ilosc;
                            liczba++;
                        }
                    }
                    else
                    {
                        long towarId = long.Parse(request.ArtykulGtId);
                        dynamic pozycja = dok.Pozycje.Dodaj(towarId);
                        pozycja.IloscJm = request.Ilosc;
                        liczba = 1;
                    }

                    // Uwagi dokumentu (Faza A#3): gotowy tekst z Node ("WMS-RUCH:<id> | kto | kiedy").
                    // Zawiera klucz idempotencji (jesli odpowiedz HTTP zaginie, ponowienie odnajdzie
                    // ten dokument po kluczu - services/gt-dokumenty.js znajdzMMpoKluczu - zamiast
                    // wystawic drugi MM) oraz slad kto/kiedy zrobil przesuniecie.
                    // UWAGA: nazwa wlasciwosci Uwagi wg gta.chm > SuDokument - zweryfikowac na
                    // serwerze przy pierwszym tescie MM (gdyby COM rzucil "brak skladowej Uwagi").
                    if (!string.IsNullOrEmpty(request.Uwagi))
                    {
                        dok.Uwagi = request.Uwagi;
                    }

                    dok.StatusDokumentu = DokumentStatusWywolany;
                    dok.Zapisz();

                    string numer = dok.NumerPelny;
                    return new DokumentResponse { Sukces = true, NumerDokumentu = numer, Pozycji = liczba };
                  }
                  catch (Exception ex) when (CzyZerwanie(ex))
                  {
                      // Zerwanie w trakcie MM: nie powtarzamy (patrz NowyDokumentMm), ale martwej
                      // sesji nie trzymamy - nastepne MM zaloguje sie od nowa.
                      PorzucSesje("zerwana w trakcie MM");
                      throw;
                  }
                }, etykieta);
                _stan.ZapiszOk($"MM {odpowiedz.NumerDokumentu}");
                Dziennik.Zapisz("mm", $"OK {odpowiedz.NumerDokumentu} po {zegar.ElapsedMilliseconds} ms :: {etykieta}");
                return Task.FromResult(odpowiedz);
            }
            catch (Exception ex)
            {
                var blad = OpisBledu(ex);
                bool biznesowy = CzyBiznesowy(ex);
                // Odmowa biznesowa NIE jest awaria mostu: Sfera odpowiedziala, sesja zyje, kolejne
                // MM przejda. Zapisujemy ja jako osobny stan, zeby ikona w trayu i kropka "Most"
                // w WMS zostaly zielone - czerwien rezerwujemy dla awarii, ktore wymagaja reakcji.
                if (biznesowy) _stan.ZapiszOdmowa($"MM odrzucone: {blad}");
                else _stan.ZapiszBlad($"MM: {blad}");
                // Pelny wyjatek (typ + HRESULT + stos) tylko do pliku - Node dostaje sam opis.
                Dziennik.Zapisz("mm", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {ex.GetType().Name}"
                    + (ex is COMException c ? $" HRESULT=0x{(uint)c.ErrorCode:X8}" : "") + $" :: {ex.Message}");
                return Task.FromResult(new DokumentResponse
                {
                    Sukces = false,
                    Blad = blad,
                    Rodzaj = biznesowy ? "biznesowy" : "techniczny",
                });
            }
        }

        // Lekki test polaczenia: loguje sie do Sfery (Polacz na watku STA) i nic nie wystawia.
        // Aktualizuje StanMostu, zeby ikona od razu pokazala wynik. Nie rzuca.
        //
        // Przy istniejacej sesji dotyka jej (odczyt managera Dokumenty - nic nie tworzy). Wczesniej
        // test oddawal sama zapamietana sesje, wiec przy martwym Subiekcie mowil "OK" - i "Testuj
        // polaczenie" w trayu klamal dokladnie wtedy, gdy byl potrzebny.
        public Task<DokumentResponse> TestPolaczeniaAsync()
        {
            try
            {
                NaWatkuSta<object?>(() =>
                {
                    if (_subiekt != null)
                    {
                        try { object _ = _subiekt.Dokumenty; return null; }
                        catch (Exception ex) when (CzyZerwanie(ex)) { PorzucSesje("test: sesja zerwana"); }
                    }
                    Polacz();
                    return null;
                }, "test polaczenia");
                _stan.ZapiszOk("Test polaczenia OK");
                Dziennik.Zapisz("test", "Test polaczenia OK");
                return Task.FromResult(new DokumentResponse { Sukces = true });
            }
            catch (Exception ex)
            {
                var blad = OpisBledu(ex);
                _stan.ZapiszBlad($"Test: {blad}");
                Dziennik.Zapisz("test", $"BLAD :: {blad} :: {ex.GetType().Name} :: {ex.Message}");
                return Task.FromResult(new DokumentResponse { Sukces = false, Blad = blad });
            }
        }

        // Odmowa zalozenia kompletu z powodu danych (symbol zajety, za dluga nazwa) - wykrywana
        // przez most przed wywolaniem Sfery, wiec rozpoznajemy ja po typie, nie po HRESULT.
        private sealed class OdmowaKompletu : Exception
        {
            public OdmowaKompletu(string komunikat) : base(komunikat) { }
        }

        // Zaklada nowy komplet (towar rodzaj 8) przez Sfere: TowaryManager.DodajKomplet ->
        // Symbol/Nazwa/GrupaId/KodyKreskowe.Podstawowy/DoSklepuInternetowego -> Skladniki.Dodaj ->
        // Ceny.Element(poziom) -> PoleWlasne(nazwa) -> Zapisz (gta.chm, model obiektowy Towar).
        //
        // Dlaczego Sfera, a nie SQL: na tw__Towar wisi 13 triggerow (synchronizacje, wyszukiwarka,
        // historia zmian), a klucze tw__Towar/tw_Cena/tw_Komplet/pw_Dane nadaje licznik ins_ident -
        // ominiecie go juz raz zepsulo zapis pol wlasnych (incydent pw_Dane 2026-07-20). Sfera robi
        // dokladnie to, co reczny zapis w Subiekcie. Przepis: docs/zestawy-tworzenie.md.
        //
        // Po ustawieniu pol ODCZYTUJEMY z obiektu ceny/sklad/pola i oddajemy je w odpowiedzi -
        // mapowanie Ceny.Element(i) -> poziom tw_Cena nie jest opisane w gta.chm, wiec weryfikujemy
        // je w trybie Podglad (bez Zapisz) zamiast zakladac.
        public Task<KompletResponse> ZalozKompletAsync(KompletRequest request)
        {
            var etykieta = $"KOMPLET {request.Symbol} '{request.Nazwa}' skladniki=" +
                string.Join("+", request.Skladniki.ConvertAll(s => $"{s.TwId}x{s.Ilosc}")) +
                (request.Podglad ? " [PODGLAD]" : "");
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("komplet", $"START {etykieta}");
            try
            {
                if (string.IsNullOrWhiteSpace(request.Symbol) || request.Symbol.Length > 20)
                    throw new OdmowaKompletu("Symbol pusty albo dluzszy niz 20 znakow.");
                if (string.IsNullOrWhiteSpace(request.Nazwa) || request.Nazwa.Length > 50)
                    throw new OdmowaKompletu("Nazwa pusta albo dluzsza niz 50 znakow (tw_Nazwa).");
                if (request.Skladniki.Count == 0)
                    throw new OdmowaKompletu("Komplet bez skladnikow.");

                var odpowiedz = NaWatkuSta(() =>
                {
                    dynamic? tw = null;
                    try
                    {
                        dynamic subiekt = Polacz();
                        if ((bool)subiekt.Towary.Istnieje(request.Symbol))
                            throw new OdmowaKompletu($"Towar o symbolu {request.Symbol} juz istnieje.");

                        tw = subiekt.TowaryManager.DodajKomplet();
                        tw.Symbol = request.Symbol;
                        tw.Nazwa = request.Nazwa;
                        if (request.GrupaId.HasValue) tw.GrupaId = request.GrupaId.Value;
                        if (!string.IsNullOrWhiteSpace(request.Ean)) tw.KodyKreskowe.Podstawowy = request.Ean;
                        tw.DoSklepuInternetowego = request.SklepInternetowy;

                        foreach (var s in request.Skladniki)
                        {
                            dynamic skl = tw.Skladniki.Dodaj(s.TwId);
                            skl.Ilosc = (double)s.Ilosc;
                        }

                        // Najpierw koszt (przelicza poziomy wg narzutow), potem nasze ceny na wierzch.
                        if (request.CenaKartotekowa.HasValue) tw.CenaKartotekowa = (double)request.CenaKartotekowa.Value;

                        foreach (var c in request.Ceny)
                        {
                            dynamic cena = tw.Ceny.Element(c.Poziom);
                            if (c.Brutto.HasValue) cena.Brutto = (double)c.Brutto.Value;
                            else if (c.Netto.HasValue) cena.Netto = (double)c.Netto.Value;
                        }

                        foreach (var (nazwa, wartosc) in request.PolaWlasne)
                        {
                            // Parametryzowany atrybut COM (PoleWlasne("Nazwa") = wartosc) - przez
                            // IDispatch, bo binder dynamic C# nie ustawia wlasciwosci z argumentem.
                            ((object)tw).GetType().InvokeMember("PoleWlasne",
                                System.Reflection.BindingFlags.SetProperty, null, (object)tw,
                                new object[] { nazwa, wartosc });
                        }

                        var wynik = new KompletResponse { Sukces = true, Podglad = request.Podglad };
                        OdczytajKomplet(tw, request, wynik);

                        if (request.Podglad)
                        {
                            Dziennik.Zapisz("komplet", $"PODGLAD bez zapisu :: {etykieta}");
                        }
                        else
                        {
                            tw.Zapisz();
                            wynik.TwId = (int)tw.Identyfikator;
                        }
                        return wynik;
                    }
                    catch (Exception ex) when (CzyZerwanie(ex))
                    {
                        PorzucSesje("zerwana przy komplecie");
                        tw = null;
                        throw;
                    }
                    finally
                    {
                        // Zamknij bez Zapisz = porzucenie zmian (tryb Podglad i sciezka bledu).
                        if (tw != null) { try { tw.Zamknij(); } catch { /* zamykamy mimo bledu */ } }
                    }
                }, etykieta);

                _stan.ZapiszOk(request.Podglad ? $"Podglad kompletu {request.Symbol}" : $"Komplet {request.Symbol} tw_Id={odpowiedz.TwId}");
                Dziennik.Zapisz("komplet", $"OK tw_Id={odpowiedz.TwId?.ToString() ?? "-"} po {zegar.ElapsedMilliseconds} ms :: {etykieta}");
                return Task.FromResult(odpowiedz);
            }
            catch (Exception ex)
            {
                // 0x800411EF "Wartosc musi byc unikalna" - Sfera odrzuca zajety EAN (test Z_KAJTEK
                // 2026-11-18); nic nie zapisuje, liczniki GT nietkniete.
                bool biznesowy = ex is OdmowaKompletu
                    || (ex is COMException ce && (uint)ce.ErrorCode == 0x800411EF);
                var blad = biznesowy ? ex.Message : OpisBledu(ex);
                if (biznesowy) _stan.ZapiszOdmowa($"Komplet odrzucony: {blad}");
                else _stan.ZapiszBlad($"Komplet: {blad}");
                Dziennik.Zapisz("komplet", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {ex.GetType().Name}"
                    + (ex is COMException c ? $" HRESULT=0x{(uint)c.ErrorCode:X8}" : "") + $" :: {ex.Message}");
                return Task.FromResult(new KompletResponse
                {
                    Sukces = false,
                    Podglad = request.Podglad,
                    Blad = blad,
                    Rodzaj = biznesowy ? "biznesowy" : "techniczny",
                });
            }
        }

        // Odczyt kompletu z obiektu Sfery (przed Zapisz) - kazdy odczyt osobno, zeby jeden brakujacy
        // atrybut nie wywrocil calej operacji; blad odczytu laduje jako tekst w wartosci.
        private static void OdczytajKomplet(dynamic tw, KompletRequest request, KompletResponse wynik)
        {
            static object? Bezp(Func<object?> f)
            {
                try { return f(); } catch (Exception e) { return $"! {e.Message}"; }
            }

            int liczbaCen = 0;
            try { liczbaCen = (int)tw.Ceny.Liczba; } catch { /* zostaje 0 */ }
            for (int i = 1; i <= liczbaCen; i++)
            {
                dynamic c = tw.Ceny.Element(i);
                wynik.Ceny.Add(new Dictionary<string, object?>
                {
                    ["element"] = i,
                    ["id"] = Bezp(() => (object?)c.Id),
                    ["nazwa"] = Bezp(() => (object?)c.Nazwa),
                    ["waluta"] = Bezp(() => (object?)c.Waluta),
                    ["netto"] = Bezp(() => (object?)c.Netto),
                    ["brutto"] = Bezp(() => (object?)c.Brutto),
                });
            }

            int liczbaSkl = 0;
            try { liczbaSkl = (int)tw.Skladniki.Liczba; } catch { /* zostaje 0 */ }
            for (int i = 1; i <= liczbaSkl; i++)
            {
                dynamic s = tw.Skladniki.Element(i);
                wynik.Skladniki.Add(new Dictionary<string, object?>
                {
                    ["tw_id"] = Bezp(() => (object?)s.TowarId),
                    ["ilosc"] = Bezp(() => (object?)s.Ilosc),
                });
            }

            wynik.Pola["symbol"] = Bezp(() => (object?)tw.Symbol);
            wynik.Pola["nazwa"] = Bezp(() => (object?)tw.Nazwa);
            wynik.Pola["rodzaj"] = Bezp(() => (object?)tw.Rodzaj);
            wynik.Pola["grupa_id"] = Bezp(() => (object?)tw.GrupaId);
            wynik.Pola["cena_kartotekowa"] = Bezp(() => (object?)tw.CenaKartotekowa);
            wynik.Pola["ean"] = Bezp(() => (object?)tw.KodyKreskowe.Podstawowy);
            wynik.Pola["sklep_internetowy"] = Bezp(() => (object?)tw.DoSklepuInternetowego);
            wynik.Pola["vat_sprzedaz_id"] = Bezp(() => (object?)tw.SprzedazVatId);
            wynik.Pola["vat_zakup_id"] = Bezp(() => (object?)tw.ZakupVatId);
            wynik.Pola["jm"] = Bezp(() => (object?)tw.SprzedazJm);
            foreach (var nazwa in request.PolaWlasne.Keys)
            {
                wynik.Pola[$"pole_wlasne:{nazwa}"] = Bezp(() => ((object)tw).GetType().InvokeMember("PoleWlasne",
                    System.Reflection.BindingFlags.GetProperty, null, (object)tw, new object[] { nazwa }));
            }
        }

        // Odmowa zmiany ceny z powodu danych (zly poziom, cena zmieniona w Subiekcie, brak towaru).
        private sealed class OdmowaCeny : Exception
        {
            public OdmowaCeny(string komunikat) : base(komunikat) { }
        }

        // Poziomy, ktore most wolno zmienic, z nazwa i waluta, jakie MUSZA miec w tej bazie
        // (tw_Parametr.twp_NazwaCeny3 / twp_WalutaCeny3). Inna nazwa = inna konfiguracja Subiekta
        // i zapis poszedlby w obca cene - odmawiamy zamiast zgadywac.
        // 1 = Detaliczna (strona sklepu stacjonarnego /sklep/, 2026-12-04), 3 = Specjalna (cena sklepu internetowego).
        private static readonly Dictionary<int, (string Nazwa, string Waluta)> PoziomyCenDozwolone = new()
        {
            [1] = ("Detaliczna", "PLN"),
            [3] = ("Specjalna", "PLN"),
        };

        // Cena sprzedazy istniejacego towaru przez Sfere: Towary.Wczytaj(tw_Id) -> Ceny.Element(poziom).Brutto ->
        // Zapisz (gta.chm, SuTowar). Mapowanie Ceny.Element(i) = poziom i potwierdzone 2026-11-18 (komplety).
        // Straznicy przed Zapisz: oczekiwana stara cena (nie nadpisujemy cudzej zmiany), nazwa i waluta poziomu,
        // pozostale poziomy bez zmian (zmiana jednej ceny nie moze przestawic innych).
        public Task<CenaResponse> UstawCeneAsync(CenaRequest request)
        {
            var etykieta = $"CENA tw_id={request.TwId} poziom={request.Poziom} brutto={request.Brutto}" +
                (request.OczekiwanaBrutto.HasValue ? $" (bylo {request.OczekiwanaBrutto})" : "") +
                (request.Podglad ? " [PODGLAD]" : "");
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("cena", $"START {etykieta}");
            try
            {
                if (request.TwId <= 0) throw new OdmowaCeny("Brak tw_Id.");
                if (!PoziomyCenDozwolone.TryGetValue(request.Poziom, out var oczekiwany))
                    throw new OdmowaCeny($"Poziom ceny {request.Poziom} nie jest dozwolony (most zmienia tylko: {string.Join(", ", PoziomyCenDozwolone.Keys)}).");
                if (request.Brutto <= 0 || request.Brutto >= 100000)
                    throw new OdmowaCeny($"Cena brutto {request.Brutto} poza zakresem (0; 100 000).");
                if (decimal.Round(request.Brutto, 2) != request.Brutto)
                    throw new OdmowaCeny($"Cena brutto {request.Brutto} ma wiecej niz 2 miejsca po przecinku.");

                var odpowiedz = NaWatkuSta(() =>
                {
                    dynamic? tw = null;
                    dynamic subiekt = Polacz();
                    try
                    {
                        if (!(bool)subiekt.Towary.Istnieje(request.TwId))
                            throw new OdmowaCeny($"Towar tw_Id={request.TwId} nie istnieje.");
                        tw = subiekt.Towary.Wczytaj(request.TwId);
                        int id = Convert.ToInt32(tw.Identyfikator);
                        if (id != request.TwId) throw new OdmowaCeny($"Wczytany towar ma tw_Id={id}, a nie {request.TwId}.");

                        var przed = OdczytajCeny((object)tw);
                        dynamic cena = tw.Ceny.Element(request.Poziom);
                        string nazwa = Convert.ToString(cena.Nazwa) ?? "";
                        string waluta = (Convert.ToString(cena.Waluta) ?? "").Trim();
                        if (!string.Equals(nazwa.Trim(), oczekiwany.Nazwa, StringComparison.OrdinalIgnoreCase)
                            || !string.Equals(waluta, oczekiwany.Waluta, StringComparison.OrdinalIgnoreCase))
                            throw new OdmowaCeny($"Poziom {request.Poziom} to w tej bazie \"{nazwa}\" {waluta}, oczekiwano \"{oczekiwany.Nazwa}\" {oczekiwany.Waluta}.");

                        decimal stara = decimal.Round(Convert.ToDecimal(cena.Brutto), 2);
                        if (request.OczekiwanaBrutto.HasValue && Math.Abs(stara - request.OczekiwanaBrutto.Value) > 0.005m)
                            throw new OdmowaCeny($"Cena w Subiekcie to {stara}, a nie {request.OczekiwanaBrutto} - ktos ja zmienil, odswiez widok.");

                        cena.Brutto = (double)request.Brutto;

                        var po = OdczytajCeny((object)tw);
                        foreach (var (poziom, wartosci) in przed)
                        {
                            if (poziom == request.Poziom) continue;
                            if (!po.TryGetValue(poziom, out var teraz) || Math.Abs(teraz.Brutto - wartosci.Brutto) > 0.005m
                                || Math.Abs(teraz.Netto - wartosci.Netto) > 0.005m)
                                throw new OdmowaCeny($"Zmiana poziomu {request.Poziom} przestawila poziom {poziom} - nie zapisuje.");
                        }

                        var wynik = new CenaResponse
                        {
                            Sukces = true,
                            Podglad = request.Podglad,
                            TwId = id,
                            Symbol = Convert.ToString(tw.Symbol),
                            Poziom = request.Poziom,
                            StaraBrutto = stara,
                            NowaBrutto = decimal.Round(Convert.ToDecimal(cena.Brutto), 2),
                            NowaNetto = decimal.Round(Convert.ToDecimal(cena.Netto), 2),
                        };
                        foreach (var (poziom, w) in po)
                            wynik.Ceny.Add(new Dictionary<string, object?>
                            {
                                ["poziom"] = poziom, ["nazwa"] = w.Nazwa, ["waluta"] = w.Waluta, ["netto"] = w.Netto, ["brutto"] = w.Brutto,
                            });

                        if (!request.Podglad) tw.Zapisz();
                        return wynik;
                    }
                    catch (Exception ex) when (CzyZerwanie(ex))
                    {
                        PorzucSesje("zerwana przy cenie");
                        tw = null;
                        throw;
                    }
                    finally
                    {
                        // Zamknij bez Zapisz = porzucenie zmian (podglad i sciezka bledu).
                        if (tw != null) { try { tw.Zamknij(); } catch { /* zamykamy mimo bledu */ } }
                    }
                }, etykieta);

                var opis = $"{odpowiedz.Symbol} poziom {odpowiedz.Poziom}: {odpowiedz.StaraBrutto} -> {odpowiedz.NowaBrutto}";
                _stan.ZapiszOk(request.Podglad ? $"Podglad ceny {opis}" : $"Cena {opis}");
                Dziennik.Zapisz("cena", $"OK {(request.Podglad ? "PODGLAD " : "")}{opis} netto={odpowiedz.NowaNetto} po {zegar.ElapsedMilliseconds} ms :: {etykieta}");
                return Task.FromResult(odpowiedz);
            }
            catch (Exception ex)
            {
                bool biznesowy = ex is OdmowaCeny || CzyBiznesowy(ex);
                var blad = ex is OdmowaCeny ? ex.Message : OpisBledu(ex);
                if (biznesowy) _stan.ZapiszOdmowa($"Cena odrzucona: {blad}");
                else _stan.ZapiszBlad($"Cena: {blad}");
                Dziennik.Zapisz("cena", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {ex.GetType().Name}"
                    + (ex is COMException c ? $" HRESULT=0x{(uint)c.ErrorCode:X8}" : "") + $" :: {ex.Message}");
                return Task.FromResult(new CenaResponse
                {
                    Sukces = false,
                    Podglad = request.Podglad,
                    TwId = request.TwId,
                    Poziom = request.Poziom,
                    Blad = blad,
                    Rodzaj = biznesowy ? "biznesowy" : "techniczny",
                });
            }
        }

        // Wszystkie poziomy cen towaru z obiektu Sfery: poziom -> (nazwa, waluta, netto, brutto).
        private static Dictionary<int, (string Nazwa, string Waluta, decimal Netto, decimal Brutto)> OdczytajCeny(object obiekt)
        {
            dynamic tw = obiekt;
            var wynik = new Dictionary<int, (string, string, decimal, decimal)>();
            int liczba = (int)tw.Ceny.Liczba;
            for (int i = 1; i <= liczba; i++)
            {
                dynamic c = tw.Ceny.Element(i);
                wynik[i] = (Convert.ToString(c.Nazwa) ?? "", (Convert.ToString(c.Waluta) ?? "").Trim(),
                    decimal.Round(Convert.ToDecimal(c.Netto), 2), decimal.Round(Convert.ToDecimal(c.Brutto), 2));
            }
            return wynik;
        }

        // Odmowa ZK z powodu danych wykrytych przez most przed Sfera (brak pozycji, ilosc <= 0).
        // Korekta (KFS) do istniejacej FS przez Sfere - schemat z gta.chm (SuDokument.NaPodstawie,
        // przyklad 7): Dokumenty.Dodaj(gtaSubiektDokumentKFS) -> NaPodstawie(dok_Id FS) -> Sfera
        // wczytuje wszystkie pozycje FS jako "przed korekta" (tylko do odczytu), a my ustawiamy na
        // wybranych IloscJmPoKorekcie / CenaNettoPrzedRabatemPoKorekcie / PrzyczynaKorektyId.
        // Magazyn, kontrahent, waluta i kurs przychodza z FS - niczego tu nie przestawiamy.
        // Skutek magazynowy (PZ zwrotu przy zmniejszeniu ilosci) robi Subiekt sam przy Zapisz.
        // Zerwania nie powtarzamy - skrypt przed ponowieniem szuka KFS po kluczu "WMS-KFS:" w uwagach.
        public Task<KfsResponse> WystawKfsAsync(KfsRequest request)
        {
            var etykieta = $"KFS do fs={request.FsId} pozycji={request.Pozycje.Count} [{request.Uwagi}]" + (request.Podglad ? " [PODGLAD]" : "");
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("kfs", $"START {etykieta}");
            try
            {
                if (request.FsId <= 0) throw new OdmowaZk("Brak faktury do korekty.");
                if (request.Pozycje.Count == 0) throw new OdmowaZk("Korekta bez pozycji.");
                foreach (var p in request.Pozycje)
                {
                    int wskazan = (p.TwId > 0 ? 1 : 0) + (p.UslugaJednorazowa ? 1 : 0) + (p.Lp > 0 && !(p.TwId > 0) && !p.UslugaJednorazowa ? 1 : 0);
                    if (wskazan != 1 || (p.IloscPo is null && p.CenaNettoPo is null) || p.IloscPo < 0 || p.CenaNettoPo < 0)
                        throw new OdmowaZk($"Zla pozycja korekty: {OpisPozycji(p)} ilosc_po={p.IloscPo} cena_po={p.CenaNettoPo}.");
                }
                if ((request.PlatnoscKartaId is null) != (request.PlatnoscKartaKwota is null) || request.PlatnoscKartaKwota < 0)
                    throw new OdmowaZk("Platnosc karta: podaj razem platnosc_karta_id i platnosc_karta_kwota (>= 0).");

                var odpowiedz = NaWatkuSta(() =>
                {
                    dynamic? dok = null;
                    dynamic subiekt = Polacz();
                    try
                    {
                        dok = subiekt.Dokumenty.Dodaj(SubiektDokumentKFS);
                        dok.NaPodstawie(request.FsId);

                        int liczba = (int)dok.Pozycje.Liczba;
                        var uzyte = new HashSet<int>();
                        foreach (var p in request.Pozycje)
                        {
                            var pasujace = new List<int>();
                            for (int i = 1; i <= liczba; i++)
                            {
                                dynamic e = dok.Pozycje.Element(i);
                                if (p.TwId > 0 && JakoInt((object)e.TowarId) != p.TwId) continue;
                                if (p.UslugaJednorazowa && !(bool)e.UslugaJednorazowa) continue;
                                if (p.Lp.HasValue && JakoInt((object)e.Lp) != p.Lp.Value) continue;
                                pasujace.Add(i);
                            }
                            if (pasujace.Count == 0)
                                throw new OdmowaZk($"Na FS nie ma pozycji {OpisPozycji(p)}.");
                            if (pasujace.Count > 1)
                                throw new OdmowaZk($"{OpisPozycji(p)} pasuje do {pasujace.Count} pozycji FS - podaj lp.");
                            if (!uzyte.Add(pasujace[0]))
                                throw new OdmowaZk($"Pozycja {OpisPozycji(p)} podana dwa razy.");

                            dynamic poz = dok.Pozycje.Element(pasujace[0]);
                            if (p.IloscPo.HasValue)
                            {
                                if (p.IloscPo.Value > (decimal)(double)poz.IloscJm)
                                    throw new OdmowaZk($"{OpisPozycji(p)}: ilosc po korekcie {p.IloscPo} wieksza niz na FS ({(double)poz.IloscJm}).");
                                poz.IloscJmPoKorekcie = (double)p.IloscPo.Value;
                            }
                            if (p.CenaNettoPo.HasValue) poz.CenaNettoPrzedRabatemPoKorekcie = (double)p.CenaNettoPo.Value;
                            var przyczyna = p.PrzyczynaId ?? request.PrzyczynaId;
                            if (przyczyna.HasValue) poz.PrzyczynaKorektyId = przyczyna.Value;
                        }
                        dok.Przelicz();

                        if (request.PlatnoscKartaId.HasValue)
                        {
                            dok.PlatnoscKartaId = request.PlatnoscKartaId.Value;
                            dok.PlatnoscKartaKwota = (double)request.PlatnoscKartaKwota!.Value;
                        }
                        if (!string.IsNullOrEmpty(request.Uwagi)) dok.Uwagi = request.Uwagi;

                        var wynik = new KfsResponse { Sukces = true, Podglad = request.Podglad };
                        OdczytajKfs(dok, wynik);

                        if (request.Podglad)
                        {
                            Dziennik.Zapisz("kfs", $"PODGLAD bez zapisu :: {etykieta}");
                        }
                        else
                        {
                            dok.Zapisz();
                            wynik.Numer = (string)dok.NumerPelny;
                        }
                        return wynik;
                    }
                    catch (Exception ex) when (CzyZerwanie(ex))
                    {
                        PorzucSesje("zerwana przy KFS");
                        dok = null;
                        throw;
                    }
                    finally
                    {
                        if (dok != null) { try { dok.Zamknij(); } catch { /* zamykamy mimo bledu */ } }
                    }
                }, etykieta);

                _stan.ZapiszOk(request.Podglad ? "Podglad KFS" : $"KFS {odpowiedz.Numer}");
                Dziennik.Zapisz("kfs", $"OK {odpowiedz.Numer ?? "-"} po {zegar.ElapsedMilliseconds} ms :: {etykieta}");
                return Task.FromResult(odpowiedz);
            }
            catch (Exception ex)
            {
                bool biznesowy = ex is OdmowaZk || CzyBiznesowy(ex);
                var blad = ex is OdmowaZk ? ex.Message : OpisBledu(ex);
                if (biznesowy) _stan.ZapiszOdmowa($"KFS odrzucone: {blad}");
                else _stan.ZapiszBlad($"KFS: {blad}");
                Dziennik.Zapisz("kfs", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {ex.GetType().Name}"
                    + (ex is COMException c ? $" HRESULT=0x{(uint)c.ErrorCode:X8}" : "") + $" :: {ex.Message}");
                return Task.FromResult(new KfsResponse
                {
                    Sukces = false,
                    Podglad = request.Podglad,
                    Blad = blad,
                    Rodzaj = biznesowy ? "biznesowy" : "techniczny",
                });
            }
        }

        private static string OpisPozycji(KfsPozycja p) =>
            (p.TwId > 0 ? $"tw_Id={p.TwId}" : p.UslugaJednorazowa ? "usluga jednorazowa" : "") + (p.Lp.HasValue ? $" Lp={p.Lp}" : "");

        // Atrybuty pozycji korekty bywaja puste (DBNull) - np. TowarId na pozycji bez towaru.
        private static int? JakoInt(object? v) =>
            v is null || v is DBNull ? null : Convert.ToInt32(v);

        private static void OdczytajKfs(dynamic dok, KfsResponse wynik)
        {
            static object? Bezp(Func<object?> f)
            {
                try { return f(); } catch (Exception e) { return $"! {e.Message}"; }
            }

            wynik.Naglowek["typ"] = Bezp(() => (object?)dok.Typ);
            wynik.Naglowek["do_dokumentu"] = Bezp(() => (object?)dok.DoDokumentuNumerPelny);
            wynik.Naglowek["do_dokumentu_id"] = Bezp(() => (object?)dok.DoDokumentuId);
            wynik.Naglowek["kontrahent_id"] = Bezp(() => (object?)dok.KontrahentId);
            wynik.Naglowek["magazyn_id"] = Bezp(() => (object?)dok.MagazynNadawczyId);
            wynik.Naglowek["waluta"] = Bezp(() => (object?)dok.WalutaSymbol);
            wynik.Naglowek["kurs"] = Bezp(() => (object?)dok.WalutaKurs);
            wynik.Naglowek["data_wystawienia"] = Bezp(() => (object?)dok.DataWystawienia);
            wynik.Naglowek["ujecie_korekty_typ"] = Bezp(() => (object?)dok.UjecieKorektyTyp);
            wynik.Naglowek["wystawil"] = Bezp(() => (object?)dok.Wystawil);
            wynik.Naglowek["wartosc_netto"] = Bezp(() => (object?)dok.WartoscNetto);
            wynik.Naglowek["wartosc_brutto"] = Bezp(() => (object?)dok.WartoscBrutto);
            wynik.Naglowek["wartosc_vat"] = Bezp(() => (object?)dok.WartoscVat);
            wynik.Naglowek["numer"] = Bezp(() => (object?)dok.NumerPelny);
            wynik.Naglowek["kwota_do_zaplaty"] = Bezp(() => (object?)dok.KwotaDoZaplaty);
            wynik.Naglowek["platnosc_karta_id"] = Bezp(() => (object?)dok.PlatnoscKartaId);
            wynik.Naglowek["platnosc_karta_kwota"] = Bezp(() => (object?)dok.PlatnoscKartaKwota);
            wynik.Naglowek["platnosc_gotowka_kwota"] = Bezp(() => (object?)dok.PlatnoscGotowkaKwota);
            wynik.Naglowek["platnosc_kredyt_kwota"] = Bezp(() => (object?)dok.PlatnoscKredytKwota);
            wynik.Naglowek["platnosc_przelew_kwota"] = Bezp(() => (object?)dok.PlatnoscPrzelewKwota);

            int liczba = 0;
            try { liczba = (int)dok.Pozycje.Liczba; } catch { /* zostaje 0 */ }
            for (int i = 1; i <= liczba; i++)
            {
                dynamic p = dok.Pozycje.Element(i);
                wynik.Pozycje.Add(new Dictionary<string, object?>
                {
                    ["lp"] = Bezp(() => (object?)p.Lp),
                    ["usluga_jednorazowa"] = Bezp(() => (object?)p.UslugaJednorazowa),
                    ["opis"] = Bezp(() => (object?)p.Opis),
                    ["tw_id"] = Bezp(() => (object?)p.TowarId),
                    ["symbol"] = Bezp(() => (object?)p.TowarSymbol),
                    ["ilosc"] = Bezp(() => (object?)p.IloscJm),
                    ["ilosc_po"] = Bezp(() => (object?)p.IloscJmPoKorekcie),
                    ["cena_netto"] = Bezp(() => (object?)p.CenaNettoPrzedRabatem),
                    ["cena_netto_po"] = Bezp(() => (object?)p.CenaNettoPrzedRabatemPoKorekcie),
                    ["wartosc_netto"] = Bezp(() => (object?)p.WartoscNettoPoRabacie),
                    ["wartosc_netto_po"] = Bezp(() => (object?)p.WartoscNettoPoRabaciePoKorekcie),
                    ["vat_procent"] = Bezp(() => (object?)p.VatProcent),
                    ["przyczyna_id"] = Bezp(() => (object?)p.PrzyczynaKorektyId),
                    ["magazyn_id"] = Bezp(() => (object?)p.MagazynId),
                });
            }
        }


        private sealed class OdmowaZk : Exception
        {
            public OdmowaZk(string komunikat) : base(komunikat) { }
        }

        // Zamowienie od klienta (ZK) przez Sfere: Dokumenty.Dodaj(gtaSubiektDokumentZK) -> KontrahentId
        // -> WalutaSymbol + PobierzKursWalutyWgParametrow -> Rezerwacja -> Pozycje.Dodaj (IloscJm,
        // VatId, CenaNettoPrzedRabatem) -> Przelicz -> Zapisz (gta.chm: SuDokument, SuPozycja).
        //
        // Magazyn dokumentu Sfera bierze z biezacego magazynu sesji (Subiekt.MagazynId), wiec
        // przestawiamy go na czas budowy ZK i zawsze przywracamy - sesje dziela MM z WMS.
        //
        // Ceny i kurs ODCZYTUJEMY z obiektu po ustawieniu (tryb Podglad = bez Zapisz): gta.chm nie
        // mowi wprost, czy CenaNettoPrzedRabatem na dokumencie walutowym jest w walucie, czy w PLN -
        // sprawdzamy to na podgladzie zamiast zakladac (zasada usera: nie zgadujemy, jak dziala GT).
        // ZK nie ma skutku magazynowego (tylko rezerwacje), a zerwania sesji nie powtarzamy -
        // skrypt przed ponowieniem szuka ZK po kluczu "WMS-ZK:" w uwagach.
        public Task<ZkResponse> ZalozZkAsync(ZkRequest request)
        {
            var etykieta = $"ZK kh={request.KontrahentId} mag={request.MagazynId} {request.Waluta ?? "PLN"} vat={request.VatId?.ToString() ?? "kartoteka"} " +
                $"pozycji={request.Pozycje.Count} [{request.Uwagi}]" + (request.Podglad ? " [PODGLAD]" : "");
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("zk", $"START {etykieta}");
            try
            {
                if (request.KontrahentId <= 0) throw new OdmowaZk("Brak kontrahenta.");
                if (request.MagazynId <= 0) throw new OdmowaZk("Brak magazynu.");
                if (request.Pozycje.Count == 0) throw new OdmowaZk("ZK bez pozycji.");
                foreach (var p in request.Pozycje)
                {
                    if (p.TwId <= 0 || p.Ilosc <= 0 || p.CenaNetto < 0)
                        throw new OdmowaZk($"Zla pozycja: tw_Id={p.TwId} ilosc={p.Ilosc} cena={p.CenaNetto}.");
                }

                var odpowiedz = NaWatkuSta(() =>
                {
                    dynamic? dok = null;
                    dynamic subiekt = Polacz();
                    int? staryMagazyn = null;
                    bool sesjaPorzucona = false;
                    try
                    {
                        staryMagazyn = (int)subiekt.MagazynId;
                        if (staryMagazyn != request.MagazynId) subiekt.MagazynId = request.MagazynId;

                        dok = subiekt.Dokumenty.Dodaj(SubiektDokumentZK);
                        dok.KontrahentId = request.KontrahentId;
                        dok.LiczonyOdCenNetto = true;
                        if (!string.IsNullOrWhiteSpace(request.Waluta) && request.Waluta != "PLN")
                        {
                            dok.WalutaSymbol = request.Waluta;
                            dok.PobierzKursWalutyWgParametrow();
                        }
                        dok.Rezerwacja = request.Rezerwacja;

                        dok.AutoPrzeliczanie = false;
                        foreach (var p in request.Pozycje)
                        {
                            dynamic poz = dok.Pozycje.Dodaj((long)p.TwId);
                            poz.IloscJm = (double)p.Ilosc;
                            if (request.VatId.HasValue) poz.VatId = request.VatId.Value;
                            poz.RabatProcent = 0.0;
                            poz.CenaNettoPrzedRabatem = (double)p.CenaNetto;
                        }
                        dok.Przelicz();

                        if (!string.IsNullOrEmpty(request.Uwagi)) dok.Uwagi = request.Uwagi;
                        if (!string.IsNullOrEmpty(request.NumerOryginalny)) dok.NumerOryginalny = request.NumerOryginalny;

                        var wynik = new ZkResponse { Sukces = true, Podglad = request.Podglad };
                        OdczytajZk(dok, wynik);

                        if (request.Podglad)
                        {
                            Dziennik.Zapisz("zk", $"PODGLAD bez zapisu :: {etykieta}");
                        }
                        else
                        {
                            dok.Zapisz();
                            wynik.Numer = (string)dok.NumerPelny;
                        }
                        return wynik;
                    }
                    catch (Exception ex) when (CzyZerwanie(ex))
                    {
                        PorzucSesje("zerwana przy ZK");
                        sesjaPorzucona = true;
                        dok = null;
                        throw;
                    }
                    finally
                    {
                        // Zamknij bez Zapisz = porzucenie (podglad i sciezka bledu); po Zapisz zamyka obiekt.
                        if (dok != null) { try { dok.Zamknij(); } catch { /* zamykamy mimo bledu */ } }
                        if (!sesjaPorzucona && staryMagazyn.HasValue && staryMagazyn != request.MagazynId)
                        {
                            try { subiekt.MagazynId = staryMagazyn.Value; }
                            catch (Exception ex) { Dziennik.Zapisz("zk", $"Nie przywrocilem magazynu sesji {staryMagazyn}: {ex.Message}"); }
                        }
                    }
                }, etykieta);

                _stan.ZapiszOk(request.Podglad ? "Podglad ZK" : $"ZK {odpowiedz.Numer}");
                Dziennik.Zapisz("zk", $"OK {odpowiedz.Numer ?? "-"} po {zegar.ElapsedMilliseconds} ms :: {etykieta}");
                return Task.FromResult(odpowiedz);
            }
            catch (Exception ex)
            {
                bool biznesowy = ex is OdmowaZk || CzyBiznesowy(ex);
                var blad = ex is OdmowaZk ? ex.Message : OpisBledu(ex);
                if (biznesowy) _stan.ZapiszOdmowa($"ZK odrzucone: {blad}");
                else _stan.ZapiszBlad($"ZK: {blad}");
                Dziennik.Zapisz("zk", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {ex.GetType().Name}"
                    + (ex is COMException c ? $" HRESULT=0x{(uint)c.ErrorCode:X8}" : "") + $" :: {ex.Message}");
                return Task.FromResult(new ZkResponse
                {
                    Sukces = false,
                    Podglad = request.Podglad,
                    Blad = blad,
                    Rodzaj = biznesowy ? "biznesowy" : "techniczny",
                });
            }
        }

        // Usuniecie ZK zalozonego przez WMS: Dokumenty.Wczytaj(dok_Id) -> sprawdzenie typu i klucza
        // w uwagach -> Usun(false). Wzor sprawdzony 22.11 i 26.11 na Z_KAJTEK (VBS: Wczytaj + Usun False).
        // Straznik po stronie mostu: usuwamy tylko ZK, a klucz "WMS-..." musi byc w jego uwagach - most
        // nie skasuje ZK z Sellasist ani recznego, nawet przy pomylce w dok_Id. Status (niezrealizowane,
        // bez FS) sprawdza wolajacy SQL-em, bo to stan bazy, nie obiektu Sfery.
        public Task<ZkUsunResponse> UsunZkAsync(ZkUsunRequest request) =>
            OperacjaNaZkWms(request.DokId, request.Klucz, "ZK-USUN", "Usuniete", dok =>
            {
                dok.Usun(false);
                return false;   // po Usun obiekt jest nieaktualny - nie zamykamy
            });

        // RW-sierota automatu kompletacji (RW skladnikow, do ktorego nie powstalo PW zestawu - automat zawisl albo
        // PW odrzucone). Sfera, nie SQL: na dokumentach magazynowych wisza ruchy (dok_MagRuch) i triggery InsERT.
        // Straznik po stronie mostu: dokument musi byc RW, BEZ uwag (automat ich nie wpisuje; nasze RW montazu
        // maja klucz WMS-MONTAZ, reczne zwykle opis) i z numerem podanym przez wolajacego. Reszte (magazyn K4 -
        // SuDokument nie wystawia magazynu, to ustawienie sesji; wystawil automat; brak PW wskazujacego na RW)
        // sprawdza SQL-em scripts/rw-sieroty.js.
        public Task<ZkUsunResponse> RwSierotaAsync(RwSierotaRequest request)
        {
            var usun = request.UsunTowary ?? new List<int>();
            var etykieta = $"RW-SIEROTA dok_id={request.DokId} {request.Numer} {(usun.Count > 0 ? "pozycje " + string.Join(",", usun) : "caly dokument")}";
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("rw", $"START {etykieta}");
            try
            {
                if (request.DokId <= 0) throw new OdmowaZk("Brak dok_Id.");
                var oczekiwany = request.Numer?.Trim() ?? "";
                if (oczekiwany.Length == 0) throw new OdmowaZk("Brak numeru dokumentu.");

                var numer = NaWatkuSta(() =>
                {
                    dynamic? dok = null;
                    dynamic subiekt = Polacz();
                    try
                    {
                        dok = subiekt.Dokumenty.Wczytaj(request.DokId);
                        int typ = (int)dok.Typ;
                        if (typ != DokTypRW && typ != SubiektDokumentRW) throw new OdmowaZk($"dok_Id {request.DokId} to nie RW (typ {typ}).");
                        string nr = (Convert.ToString(dok.NumerPelny) ?? "").Trim();
                        if (nr != oczekiwany) throw new OdmowaZk($"dok_Id {request.DokId} to {nr}, nie {oczekiwany}.");
                        string uwagi = (Convert.ToString(dok.Uwagi) ?? "").Trim();
                        if (uwagi.Length > 0) throw new OdmowaZk($"{nr} ma uwagi ({uwagi}) - to nie RW automatu.");

                        if (usun.Count == 0)
                        {
                            dok.Usun(false);
                            dok = null;   // po Usun obiekt jest nieaktualny
                            return nr;
                        }

                        // Od konca, bo indeksy przesuwaja sie po usunieciu.
                        dynamic pozycje = dok.Pozycje;
                        int liczba = (int)pozycje.Liczba;
                        var trafione = new HashSet<int>();
                        for (int i = liczba; i >= 1; i--)
                        {
                            dynamic el = pozycje.Element(i);
                            int tw = Convert.ToInt32(el.TowarId);
                            if (!usun.Contains(tw)) continue;
                            UsunPozycje(pozycje, el, i);
                            trafione.Add(tw);
                        }
                        var brak = usun.Where(t => !trafione.Contains(t)).ToList();
                        if (brak.Count > 0) throw new OdmowaZk($"Na {nr} nie ma pozycji towarow: {string.Join(",", brak)}.");
                        if ((int)pozycje.Liczba == 0) throw new OdmowaZk($"Usuniecie tych pozycji oprozniloby {nr} - usun caly dokument.");
                        dok.Zapisz();
                        return nr;
                    }
                    catch (Exception ex) when (CzyZerwanie(ex))
                    {
                        PorzucSesje("zerwana przy RW-SIEROTA");
                        dok = null;
                        throw;
                    }
                    finally
                    {
                        if (dok != null) { try { dok.Zamknij(); } catch { /* zamykamy mimo bledu */ } }
                    }
                }, etykieta);

                _stan.ZapiszOk($"RW-sierota {numer}");
                Dziennik.Zapisz("rw", $"OK {numer} po {zegar.ElapsedMilliseconds} ms :: {etykieta}");
                return Task.FromResult(new ZkUsunResponse { Sukces = true, Numer = numer });
            }
            catch (Exception ex)
            {
                bool biznesowy = ex is OdmowaZk || CzyBiznesowy(ex);
                var blad = ex is OdmowaZk ? ex.Message : OpisBledu(ex);
                if (biznesowy) _stan.ZapiszOdmowa($"RW-sierota odrzucone: {blad}");
                else _stan.ZapiszBlad($"RW-sierota: {blad}");
                Dziennik.Zapisz("rw", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {ex.GetType().Name}"
                    + (ex is COMException c ? $" HRESULT=0x{(uint)c.ErrorCode:X8}" : "") + $" :: {ex.Message}");
                return Task.FromResult(new ZkUsunResponse { Sukces = false, Blad = blad, Rodzaj = biznesowy ? "biznesowy" : "techniczny" });
            }
        }

        private const int DokTypRW = 13;                 // dok__Dokument.dok_Typ RW

        // SuPozycje nie ma Usun(indeks) (Z_KAJTEK 08.12: RuntimeBinderException). Probujemy kolejno warianty,
        // ktore Sfera moze wystawiac; brak metody = kolejny, reszta bledow leci dalej.
        private static void UsunPozycje(dynamic pozycje, dynamic element, int indeks)
        {
            var proby = new List<Action>
            {
                () => element.Usun(),
                () => pozycje.Usun(element),
                () => pozycje.Usun((object)indeks),
            };
            Microsoft.CSharp.RuntimeBinder.RuntimeBinderException? ostatni = null;
            foreach (var p in proby)
            {
                try { p(); return; }
                catch (Microsoft.CSharp.RuntimeBinder.RuntimeBinderException ex) { ostatni = ex; }
            }
            throw new OdmowaZk($"Sfera nie pozwala usunac pozycji dokumentu ({ostatni?.Message}).");
        }

        // Numer oryginalu (dok_NrPelnyOryg, varchar 30) w ZK z WMS: Wczytaj -> straznik -> NumerOryginalny -> Zapisz.
        public Task<ZkUsunResponse> UstawNumerOryginalnyZkAsync(ZkNumerRequest request)
        {
            var numer = request.NumerOryginalny?.Trim() ?? "";
            return OperacjaNaZkWms(request.DokId, request.Klucz, $"ZK-NUMER {numer}", "Numer oryginalu w", dok =>
            {
                if (numer.Length == 0 || numer.Length > 30) throw new OdmowaZk($"Numer oryginalu musi miec 1-30 znakow (jest {numer.Length}).");
                dok.NumerOryginalny = numer;
                dok.Zapisz();
                return true;    // po Zapisz obiekt zamykamy jak po zalozeniu
            });
        }

        // Wspolna sciezka operacji na ZK zalozonym przez WMS. Straznik po stronie mostu: tylko ZK, a klucz "WMS-..."
        // musi byc w jego uwagach - most nie ruszy ZK z Sellasist ani recznego, nawet przy pomylce w dok_Id.
        // akcja zwraca true, gdy obiekt trzeba jeszcze zamknac (Zamknij), false - gdy juz nie istnieje (Usun).
        private Task<ZkUsunResponse> OperacjaNaZkWms(int dokId, string? kluczSurowy, string nazwa, string opisOk, Func<dynamic, bool> akcja)
        {
            var etykieta = $"{nazwa} dok_id={dokId} [{kluczSurowy}]";
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("zk", $"START {etykieta}");
            try
            {
                if (dokId <= 0) throw new OdmowaZk("Brak dok_Id.");
                var klucz = kluczSurowy?.Trim() ?? "";
                if (!klucz.StartsWith("WMS-", StringComparison.Ordinal) || klucz.Length < 8)
                    throw new OdmowaZk("Klucz musi zaczynac sie od \"WMS-\" - most rusza tylko dokumenty WMS.");

                var numer = NaWatkuSta(() =>
                {
                    dynamic? dok = null;
                    dynamic subiekt = Polacz();
                    try
                    {
                        dok = subiekt.Dokumenty.Wczytaj(dokId);
                        // SuDokument.Typ po Wczytaj oddaje kod z bazy (dok_Typ: ZK = 16, FS = 2), nie wyliczenie
                        // z Dokumenty.Dodaj (-8) - sprawdzone 30.11 na Z_KAJTEK. Przyjmujemy oba zapisy ZK.
                        int typ = (int)dok.Typ;
                        if (typ != DokTypZK && typ != SubiektDokumentZK) throw new OdmowaZk($"dok_Id {dokId} to nie ZK (typ {typ}).");
                        string uwagi = Convert.ToString(dok.Uwagi) ?? "";
                        if (!uwagi.Contains(klucz, StringComparison.Ordinal))
                            throw new OdmowaZk($"W uwagach dok_Id {dokId} nie ma klucza {klucz} - to nie ZK z WMS.");
                        string nr = Convert.ToString(dok.NumerPelny) ?? "";
                        if (!akcja(dok)) dok = null;
                        return nr;
                    }
                    catch (Exception ex) when (CzyZerwanie(ex))
                    {
                        PorzucSesje($"zerwana przy {nazwa}");
                        dok = null;
                        throw;
                    }
                    finally
                    {
                        if (dok != null) { try { dok.Zamknij(); } catch { /* zamykamy mimo bledu */ } }
                    }
                }, etykieta);

                _stan.ZapiszOk($"{opisOk} {numer}");
                Dziennik.Zapisz("zk", $"OK {opisOk} {numer} po {zegar.ElapsedMilliseconds} ms :: {etykieta}");
                return Task.FromResult(new ZkUsunResponse { Sukces = true, Numer = numer });
            }
            catch (Exception ex)
            {
                bool biznesowy = ex is OdmowaZk || CzyBiznesowy(ex);
                var blad = ex is OdmowaZk ? ex.Message : OpisBledu(ex);
                if (biznesowy) _stan.ZapiszOdmowa($"{nazwa} odrzucone: {blad}");
                else _stan.ZapiszBlad($"{nazwa}: {blad}");
                Dziennik.Zapisz("zk", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {ex.GetType().Name}"
                    + (ex is COMException c ? $" HRESULT=0x{(uint)c.ErrorCode:X8}" : "") + $" :: {ex.Message}");
                return Task.FromResult(new ZkUsunResponse { Sukces = false, Blad = blad, Rodzaj = biznesowy ? "biznesowy" : "techniczny" });
            }
        }

        // Odmowa montazu z powodu danych (zly klucz, brak skladnikow w zadaniu, RW bez wartosci).
        private sealed class OdmowaMontazu : Exception
        {
            public OdmowaMontazu(string komunikat) : base(komunikat) { }
        }

        private const int SubiektDokumentPW = -5;        // SubiektDokumentEnum.gtaSubiektDokumentPW
        private const int SubiektDokumentRW = -6;        // SubiektDokumentEnum.gtaSubiektDokumentRW
        private const int SuDokumentOpisUwagi = 1;       // SuDokumentOpisEnum.sdoUwagi (ZmienOpisDokumentu)
        private const int UwagiMaks = 500;               // dok__Dokument.dok_Uwagi varchar(500)

        // Montaz zestawu na zadanie WMS (przycisk „Zmontuj z K4”): RW skladnikow -> PW zestawu po cenie z RW.
        // Kolejnosc jak w kompletacji Subiekta: najpierw rozchod skladnikow (to on wycenia koszt FIFO), potem
        // przychod zestawu z cena = wartosc RW / ilosc. Gdy PW sie nie uda, RW jest usuwane - skladniki nie
        // moga zniknac bez zestawu. Numer drugiego dokumentu idzie do uwag obu (powiazania dok_DoDokId Sfera
        // nie pozwala ustawic). Zerwania sesji nie powtarzamy: Node przed ponowieniem szuka dokumentow po kluczu.
        public Task<MontazResponse> ZmontujAsync(MontazRequest request)
        {
            var klucz = request.Klucz?.Trim() ?? "";
            var etykieta = $"{(request.Rozmontowanie ? "ROZMONTOWANIE" : "MONTAZ")} zestaw={request.ZestawId} x{request.Ilosc} mag={request.MagazynId} skladnikow={request.Skladniki.Count} [{klucz}]"
                + (request.Podglad ? " [PODGLAD]" : "");
            var zegar = Stopwatch.StartNew();
            Dziennik.Zapisz("montaz", $"START {etykieta}");
            var w = new MontazResponse { Podglad = request.Podglad };
            try
            {
                if (!klucz.StartsWith("WMS-MONTAZ:", StringComparison.Ordinal) || klucz.Length < 14)
                    throw new OdmowaMontazu("Klucz musi zaczynac sie od \"WMS-MONTAZ:\".");
                if (request.ZestawId <= 0) throw new OdmowaMontazu("Brak zestawu.");
                if (request.Ilosc <= 0 || request.Ilosc != Math.Floor(request.Ilosc)) throw new OdmowaMontazu($"Zla ilosc kompletow: {request.Ilosc}.");
                if (request.MagazynId <= 0) throw new OdmowaMontazu("Brak magazynu.");
                if (request.Skladniki.Count == 0) throw new OdmowaMontazu("Montaz bez skladnikow.");
                foreach (var s in request.Skladniki)
                {
                    if (s.TwId <= 0 || s.Ilosc <= 0) throw new OdmowaMontazu($"Zly skladnik: tw_Id={s.TwId} ilosc={s.Ilosc}.");
                    if (s.TwId == request.ZestawId) throw new OdmowaMontazu("Zestaw nie moze byc wlasnym skladnikiem.");
                    if (s.Waga.HasValue && s.Waga.Value < 0) throw new OdmowaMontazu($"Ujemna waga skladnika tw_Id={s.TwId}.");
                }
                if (request.Rozmontowanie && request.Skladniki.Select(s => s.TwId).Distinct().Count() != request.Skladniki.Count)
                    throw new OdmowaMontazu("Skladnik powtorzony w rozmontowaniu.");
                string opis = string.IsNullOrWhiteSpace(request.Opis) ? "" : " | " + request.Opis.Trim();

                NaWatkuSta<object?>(() =>
                {
                    dynamic subiekt = Polacz();
                    dynamic? rw = null, pw = null;
                    int? staryMagazyn = null;
                    bool sesjaPorzucona = false;
                    try
                    {
                        staryMagazyn = (int)subiekt.MagazynId;
                        if (staryMagazyn != request.MagazynId) subiekt.MagazynId = request.MagazynId;

                        // 1. RW na skladniki (montaz) albo na zestaw (rozmontowanie)
                        rw = subiekt.Dokumenty.Dodaj(SubiektDokumentRW);
                        if (request.KategoriaId.HasValue) rw.KategoriaId = request.KategoriaId.Value;
                        if (request.Rozmontowanie)
                        {
                            dynamic poz = rw.Pozycje.Dodaj((long)request.ZestawId);
                            poz.IloscJm = (double)request.Ilosc;
                        }
                        else foreach (var s in request.Skladniki)
                        {
                            dynamic poz = rw.Pozycje.Dodaj((long)s.TwId);
                            poz.IloscJm = (double)s.Ilosc;
                        }
                        rw.Uwagi = Utnij($"{klucz}{opis}");
                        rw.StatusDokumentu = DokumentStatusWywolany;

                        if (request.Podglad)
                        {
                            OdczytajPozycjeMontazu(rw, w);
                            w.WartoscRw = NaDecimal(rw.WartoscMagazynowa);
                            rw.Zamknij();
                            rw = null;
                            // PW tylko po to, zeby Sfera przyjela pozycje - bez zapisu.
                            pw = subiekt.Dokumenty.Dodaj(SubiektDokumentPW);
                            if (request.Rozmontowanie)
                            {
                                var ceny = CenyRozmontowania(w.WartoscRw ?? 0m, request.Skladniki);
                                for (int i = 0; i < request.Skladniki.Count; i++)
                                {
                                    dynamic pozPwR = pw.Pozycje.Dodaj((long)request.Skladniki[i].TwId);
                                    pozPwR.IloscJm = (double)request.Skladniki[i].Ilosc;
                                    w.PwPozycje.Add(new Dictionary<string, object?> { ["tw_id"] = request.Skladniki[i].TwId, ["ilosc"] = request.Skladniki[i].Ilosc, ["cena"] = ceny[i] });
                                }
                            }
                            else
                            {
                                dynamic pozPw = pw.Pozycje.Dodaj((long)request.ZestawId);
                                pozPw.IloscJm = (double)request.Ilosc;
                            }
                            w.Sukces = true;
                            Dziennik.Zapisz("montaz", $"PODGLAD bez zapisu :: {etykieta}");
                            return null;
                        }

                        rw.Zapisz();
                        w.RwId = Convert.ToInt32(rw.Identyfikator);
                        w.RwNumer = Convert.ToString(rw.NumerPelny);
                        OdczytajPozycjeMontazu(rw, w);
                        rw.Zamknij();
                        rw = null;
                        Dziennik.Zapisz("montaz", $"RW {w.RwNumer} (dok_Id {w.RwId}) zapisane :: {etykieta}");

                        // 2. PW na zestaw po cenie z RW
                        try
                        {
                            decimal wartosc = WartoscMagazynowaDokumentu(subiekt, w.RwId.Value);
                            w.WartoscRw = wartosc;
                            if (wartosc <= 0) throw new OdmowaMontazu($"{w.RwNumer} bez wartosci magazynowej - nie wiem, po ile przyjac {(request.Rozmontowanie ? "skladniki" : "zestaw")}.");

                            pw = subiekt.Dokumenty.Dodaj(SubiektDokumentPW);
                            if (request.KategoriaId.HasValue) pw.KategoriaId = request.KategoriaId.Value;
                            if (request.Rozmontowanie)
                            {
                                var ceny = CenyRozmontowania(wartosc, request.Skladniki);
                                for (int i = 0; i < request.Skladniki.Count; i++)
                                {
                                    dynamic pozPwR = pw.Pozycje.Dodaj((long)request.Skladniki[i].TwId);
                                    pozPwR.IloscJm = (double)request.Skladniki[i].Ilosc;
                                    pozPwR.CenaNettoPrzedRabatem = (double)ceny[i];
                                    w.PwPozycje.Add(new Dictionary<string, object?> { ["tw_id"] = request.Skladniki[i].TwId, ["ilosc"] = request.Skladniki[i].Ilosc, ["cena"] = ceny[i] });
                                }
                            }
                            else
                            {
                                decimal cena = Math.Round(wartosc / request.Ilosc, 2, MidpointRounding.AwayFromZero);
                                w.CenaPw = cena;
                                dynamic pozPw = pw.Pozycje.Dodaj((long)request.ZestawId);
                                pozPw.IloscJm = (double)request.Ilosc;
                                pozPw.CenaNettoPrzedRabatem = (double)cena;
                            }
                            pw.Uwagi = Utnij($"{klucz}{opis} | do {w.RwNumer}");
                            pw.StatusDokumentu = DokumentStatusWywolany;
                            pw.Zapisz();
                            w.PwId = Convert.ToInt32(pw.Identyfikator);
                            w.PwNumer = Convert.ToString(pw.NumerPelny);
                            try { w.WartoscPw = NaDecimal(pw.WartoscMagazynowa); } catch { /* tylko informacja */ }
                            pw.Zamknij();
                            pw = null;
                        }
                        catch (Exception exPw) when (!CzyZerwanie(exPw))
                        {
                            if (pw != null) { try { pw.Zamknij(); } catch { /* porzucamy */ } pw = null; }
                            w.RwWycofane = WycofajDokumentMontazu(subiekt, w.RwId.Value, klucz);
                            Dziennik.Zapisz("montaz", $"PW nieudane - RW {w.RwNumer} {(w.RwWycofane == true ? "usuniete" : "ZOSTALO W GT")} :: {etykieta}");
                            throw;
                        }

                        // 3. Numer PW do uwag RW (zapisany dokument - przez ZmienOpisDokumentu, bez ponownego zapisu RW).
                        try { subiekt.SuDokumentyManager.ZmienOpisDokumentu(w.RwId.Value, SuDokumentOpisUwagi, Utnij($"{klucz}{opis} | do {w.PwNumer}")); }
                        catch (Exception ex) when (!CzyZerwanie(ex)) { w.Ostrzezenia.Add($"Nie dopisalem numeru PW do uwag {w.RwNumer}: {OpisBledu(ex)}"); }

                        w.Sukces = true;
                        return null;
                    }
                    catch (Exception ex) when (CzyZerwanie(ex))
                    {
                        PorzucSesje("zerwana przy montazu");
                        sesjaPorzucona = true;
                        rw = null;
                        pw = null;
                        throw;
                    }
                    finally
                    {
                        if (rw != null) { try { rw.Zamknij(); } catch { /* zamykamy mimo bledu */ } }
                        if (pw != null) { try { pw.Zamknij(); } catch { /* zamykamy mimo bledu */ } }
                        if (!sesjaPorzucona && staryMagazyn.HasValue && staryMagazyn != request.MagazynId)
                        {
                            try { subiekt.MagazynId = staryMagazyn.Value; }
                            catch (Exception ex) { Dziennik.Zapisz("montaz", $"Nie przywrocilem magazynu sesji {staryMagazyn}: {ex.Message}"); }
                        }
                    }
                }, etykieta);

                _stan.ZapiszOk(request.Podglad ? "Podglad montazu" : $"Montaz {w.RwNumer} + {w.PwNumer}");
                Dziennik.Zapisz("montaz", $"OK {w.RwNumer ?? "-"} + {w.PwNumer ?? "-"} wartosc={w.WartoscRw} cena={w.CenaPw} po {zegar.ElapsedMilliseconds} ms :: {etykieta}"
                    + (w.Ostrzezenia.Count > 0 ? " :: " + string.Join("; ", w.Ostrzezenia) : ""));
                return Task.FromResult(w);
            }
            catch (Exception ex)
            {
                bool biznesowy = ex is OdmowaMontazu || CzyBiznesowy(ex);
                var blad = ex is OdmowaMontazu ? ex.Message : OpisBledu(ex);
                if (biznesowy) _stan.ZapiszOdmowa($"Montaz odrzucony: {blad}");
                else _stan.ZapiszBlad($"Montaz: {blad}");
                Dziennik.Zapisz("montaz", $"{(biznesowy ? "ODMOWA" : "BLAD")} po {zegar.ElapsedMilliseconds} ms :: {etykieta} :: {blad} :: {ex.GetType().Name}"
                    + (ex is COMException c ? $" HRESULT=0x{(uint)c.ErrorCode:X8}" : "") + $" :: {ex.Message}"
                    + (w.RwNumer != null ? $" :: RW {w.RwNumer} wycofane={w.RwWycofane}" : ""));
                w.Sukces = false;
                w.Blad = blad;
                w.Rodzaj = biznesowy ? "biznesowy" : "techniczny";
                return Task.FromResult(w);
            }
        }

        // Rozmontowanie: cena netto 1 szt. kazdego skladnika = wartosc RW x jego udzial (waga x ilosc / suma), do grosza,
        // najmniej 0,01 (PW z cena 0 zostawiloby skladnik bez kosztu). Wagi to koszt 1 szt. z WMS (srednia dostaw);
        // gdy ktorejs brakuje - podzial po ilosci. Suma po zaokragleniu moze odejsc od RW o grosze (Subiekt tak samo).
        internal static List<decimal> CenyRozmontowania(decimal wartosc, IList<MontazSkladnik> skladniki)
        {
            bool wagi = skladniki.All(s => (s.Waga ?? 0m) > 0m);
            decimal Waga(MontazSkladnik s) => wagi ? s.Waga!.Value : 1m;
            decimal suma = skladniki.Sum(s => Waga(s) * s.Ilosc);
            return skladniki.Select(s => Math.Max(0.01m, Math.Round(wartosc * Waga(s) / suma, 2, MidpointRounding.AwayFromZero))).ToList();
        }

        private static string Utnij(string tekst) => tekst.Length <= UwagiMaks ? tekst : tekst.Substring(0, UwagiMaks);

        private static decimal NaDecimal(object? v) => v == null ? 0m : Convert.ToDecimal(v);

        // Wartosc magazynowa zapisanego dokumentu - czytana z bazy (Wczytaj), bo obiekt sprzed Zapisz moze
        // jeszcze nie znac kosztu rozchodu (wycena dostaw FIFO dzieje sie przy zapisie).
        private static decimal WartoscMagazynowaDokumentu(dynamic subiekt, int dokId)
        {
            dynamic? dok = null;
            try
            {
                dok = subiekt.Dokumenty.Wczytaj(dokId);
                decimal w = NaDecimal(dok.WartoscMagazynowa);
                if (w > 0) return w;
                decimal suma = 0;
                int liczba = (int)dok.Pozycje.Liczba;
                for (int i = 1; i <= liczba; i++) suma += NaDecimal(dok.Pozycje.Element(i).WartoscMagazynowa);
                return suma;
            }
            finally
            {
                if (dok != null) { try { dok.Zamknij(); } catch { /* tylko odczyt */ } }
            }
        }

        // Usuwa RW montazu, gdy PW sie nie udalo. Tylko dokument z naszym kluczem w uwagach. true = usuniete.
        private static bool WycofajDokumentMontazu(dynamic subiekt, int dokId, string klucz)
        {
            try
            {
                dynamic dok = subiekt.Dokumenty.Wczytaj(dokId);
                string uwagi = Convert.ToString(dok.Uwagi) ?? "";
                if (!uwagi.StartsWith(klucz, StringComparison.Ordinal))
                {
                    try { dok.Zamknij(); } catch { /* tylko odczyt */ }
                    Dziennik.Zapisz("montaz", $"Nie usuwam dok_Id {dokId} - w uwagach nie ma klucza {klucz}");
                    return false;
                }
                dok.Usun(false);
                return true;
            }
            catch (Exception ex)
            {
                Dziennik.Zapisz("montaz", $"Nie udalo sie usunac RW dok_Id {dokId}: {ex.GetType().Name} :: {ex.Message}");
                return false;
            }
        }

        private static void OdczytajPozycjeMontazu(dynamic dok, MontazResponse wynik)
        {
            static object? Bezp(Func<object?> f)
            {
                try { return f(); } catch (Exception e) { return $"! {e.Message}"; }
            }
            int liczba = 0;
            try { liczba = (int)dok.Pozycje.Liczba; } catch { /* zostaje 0 */ }
            for (int i = 1; i <= liczba; i++)
            {
                dynamic p = dok.Pozycje.Element(i);
                wynik.RwPozycje.Add(new Dictionary<string, object?>
                {
                    ["tw_id"] = Bezp(() => (object?)p.TowarId),
                    ["symbol"] = Bezp(() => (object?)p.TowarSymbol),
                    ["ilosc"] = Bezp(() => (object?)p.IloscJm),
                    ["cena_mag"] = Bezp(() => (object?)p.CenaMagazynowa),
                    ["wartosc_mag"] = Bezp(() => (object?)p.WartoscMagazynowa),
                    ["magazyn_id"] = Bezp(() => (object?)p.MagazynId),
                });
            }
        }

        // Odczyt ZK z obiektu Sfery - kazdy atrybut osobno, zeby jeden brakujacy nie wywrocil calosci.
        private static void OdczytajZk(dynamic dok, ZkResponse wynik)
        {
            static object? Bezp(Func<object?> f)
            {
                try { return f(); } catch (Exception e) { return $"! {e.Message}"; }
            }

            wynik.Naglowek["typ"] = Bezp(() => (object?)dok.Typ);
            wynik.Naglowek["kontrahent_id"] = Bezp(() => (object?)dok.KontrahentId);
            wynik.Naglowek["odbiorca_id"] = Bezp(() => (object?)dok.OdbiorcaId);
            wynik.Naglowek["magazyn_id"] = Bezp(() => (object?)dok.MagazynNadawczyId);
            wynik.Naglowek["waluta"] = Bezp(() => (object?)dok.WalutaSymbol);
            wynik.Naglowek["kurs"] = Bezp(() => (object?)dok.WalutaKurs);
            wynik.Naglowek["kurs_data"] = Bezp(() => (object?)dok.WalutaDataKursu);
            wynik.Naglowek["kurs_tabela_banku"] = Bezp(() => (object?)dok.WalutaTabelaBanku);
            wynik.Naglowek["poziom_cen"] = Bezp(() => (object?)dok.PoziomCenyId);
            wynik.Naglowek["rezerwacja"] = Bezp(() => (object?)dok.Rezerwacja);
            wynik.Naglowek["data_wystawienia"] = Bezp(() => (object?)dok.DataWystawienia);
            wynik.Naglowek["kategoria_id"] = Bezp(() => (object?)dok.KategoriaId);
            wynik.Naglowek["wystawil"] = Bezp(() => (object?)dok.Wystawil);
            wynik.Naglowek["wartosc_netto"] = Bezp(() => (object?)dok.WartoscNetto);
            wynik.Naglowek["wartosc_brutto"] = Bezp(() => (object?)dok.WartoscBrutto);
            wynik.Naglowek["wartosc_vat"] = Bezp(() => (object?)dok.WartoscVat);
            wynik.Naglowek["numer"] = Bezp(() => (object?)dok.NumerPelny);

            int liczba = 0;
            try { liczba = (int)dok.Pozycje.Liczba; } catch { /* zostaje 0 */ }
            for (int i = 1; i <= liczba; i++)
            {
                dynamic p = dok.Pozycje.Element(i);
                wynik.Pozycje.Add(new Dictionary<string, object?>
                {
                    ["tw_id"] = Bezp(() => (object?)p.TowarId),
                    ["symbol"] = Bezp(() => (object?)p.TowarSymbol),
                    ["ilosc"] = Bezp(() => (object?)p.IloscJm),
                    ["vat_id"] = Bezp(() => (object?)p.VatId),
                    ["vat_procent"] = Bezp(() => (object?)p.VatProcent),
                    ["cena_netto"] = Bezp(() => (object?)p.CenaNettoPrzedRabatem),
                    ["rabat"] = Bezp(() => (object?)p.RabatProcent),
                    ["wartosc_netto"] = Bezp(() => (object?)p.WartoscNettoPoRabacie),
                    ["magazyn_id"] = Bezp(() => (object?)p.MagazynId),
                });
            }
        }

        // HRESULT-y, przy ktorych Sfera po prostu ODMOWILA wystawienia dokumentu - dane sie nie
        // zgadzaja, ale GT i sesja dzialaja normalnie. Takie odmowy nie zapalaja czerwonej kropki
        // "Most" w WMS (zob. DokumentResponse.Rodzaj) i nie sa powodem do restartu mostu.
        // Lista jest WASKA celowo: wszystko, czego nie rozpoznajemy, zostaje bledem technicznym,
        // bo lepiej raz zapalic alarm za duzo niz przegapic realna awarie Sfery.
        private static readonly HashSet<uint> BledyBiznesowe = new()
        {
            0x80040F60, // brak towaru na magazynie zrodlowym (za malo sztuk do przesuniecia)
        };

        private static bool CzyBiznesowy(Exception ex) =>
            ex is COMException com && BledyBiznesowe.Contains((uint)com.ErrorCode);

        // Tlumaczy wyjatki COM Sfery na czytelny komunikat (HRESULT-y z gta.chm).
        private static string OpisBledu(Exception ex)
        {
            string opis = ex switch
            {
                COMException com => (uint)com.ErrorCode switch
                {
                    0x80040F60 => "Brak towaru na magazynie zrodlowym (za malo sztuk do przesuniecia).",
                    0x80040F62 => "Dokument zostal usuniety z danych.",
                    0x800411EF => "Wartosc musi byc unikalna (np. EAN uzywany juz przez inny towar).",
                    0x800411F2 => "Brak waznej licencji Sfery w podmiocie GT.",
                    0x80041248 => "Licencja Sfery wygasla.",
                    0x80041797 => "Uzytkownik SQL nie ma uprawnienia VIEW SERVER STATE.",
                    0x800414F6 => "Zla strona kodowa w systemie Windows (wymagana 1250 ANSI - Europa Srodkowa).",
                    0x800414F7 => "Zle ustawienia regionalne (wymagany jezyk polski).",
                    _ => $"Blad Sfery 0x{(uint)com.ErrorCode:X8}: {com.Message}",
                },
                _ => ex.Message,
            };
            return opis;
        }

        public Task<DokumentResponse> ZapiszLokalizacjeAsync(LokRequest request)
        {
            // TODO: Polacz().TowaryManager - znalezc Towar po request.ArtykulGtId i zapisac:
            //   request.MiejsceNaMagazynie -> Towar.Pole1 (tw__Towar.tw_Pole1, standardowe pole dodatkowe)
            //   request.LokalizacjaGorna   -> Towar.Pole8 (tw__Towar.tw_Pole8, standardowe pole dodatkowe)
            //   request.LokalizacjaZapas   -> dynamiczne pole wlasne nr 9 (pwd_Tekst09, przez TwCechy/PolaDynamiczne)
            // null = nie zmieniaj danego pola, "" = wyczysc. Na koniec zapisac towar.
            throw new NotImplementedException(
                "ZapiszLokalizacjeAsync wymaga implementacji na serwerze z dostepem do Sfery. " +
                "Zob. Pomoc > gta.chm > Model obiektowy > Towar > Pole1..Pole8, TwCechy.");
        }

        public Task<List<StanPozycja>> PobierzStanyAsync(string magazynId)
        {
            // TODO: Polacz().TowaryManager - przejsc po towarach i odczytac stan
            // dla magazynu magazynId (wlasciwosc stanu per magazyn).
            throw new NotImplementedException(
                "PobierzStanyAsync wymaga implementacji na serwerze z dostepem do Sfery. " +
                "Zob. Pomoc > gta.chm > Model obiektowy > TowaryManager / Towar.");
        }

        public Task<ArtykulInfo?> PobierzArtykulAsync(string artykulGtId)
        {
            // TODO: Polacz().TowaryManager - znalezc towar po Id == artykulGtId,
            // odczytac Symbol, Nazwa oraz kod EAN (TwKodyKreskowe).
            throw new NotImplementedException(
                "PobierzArtykulAsync wymaga implementacji na serwerze z dostepem do Sfery. " +
                "Zob. Pomoc > gta.chm > Model obiektowy > TowaryManager / Towar.");
        }

        public Task<DokumentResponse> WystawRwAsync(InwentaryzacjaDokumentRequest request)
            => WystawDokumentInwentaryzacyjny("RW", request);

        public Task<DokumentResponse> WystawPwAsync(InwentaryzacjaDokumentRequest request)
            => WystawDokumentInwentaryzacyjny("PW", request);

        private Task<DokumentResponse> WystawDokumentInwentaryzacyjny(string rodzaj, InwentaryzacjaDokumentRequest request)
        {
            // TODO: Polacz().SuDokumentyManager - utworzyc SuDokument typu RW/PW dla
            // request.Magazyn, dodac SuPozycja dla kazdej pozycji z request.Pozycje
            // (artykul + ilosc roznicy), zapisac/zatwierdzic i zwrocic numer dokumentu.
            throw new NotImplementedException(
                $"Wystaw{rodzaj}Async wymaga implementacji na serwerze z dostepem do Sfery. " +
                "Zob. Pomoc > gta.chm > Model obiektowy > SuDokumentyManager / SuDokument / SuPozycja.");
        }

        public void Dispose()
        {
            // Zamkniecie Subiekta musi sie odbyc na tym samym watku STA, ktory go utworzyl.
            // UWAGA: jesli watek STA stoi w zawieszonym wywolaniu COM, to zadanie nigdy nie
            // ruszy i Dispose bedzie czekac w nieskonczonosc. Od 2026-11-13 ratuje to straznik
            // zamykania w Program.cs (po 20 s ubija Subiekta mostu i konczy proces twardo).
            // Log ponizej pozwala to rozpoznac po fakcie: jest "zamykam", nie ma "zamkniete".
            Dziennik.Zapisz("proces", "Zamykam sesje Sfery (Dispose)");
            _straznik.Dispose();
            try
            {
                NaWatkuSta<object?>(() =>
                {
                    if (_subiekt != null)
                    {
                        try { _subiekt.Zakoncz(); } catch { /* zamykamy mimo bledu */ }
                        Marshal.ReleaseComObject(_subiekt);
                        _subiekt = null;
                    }
                    return null;
                }, "zamkniecie sesji");
                Dziennik.Zapisz("proces", "Sesja Sfery zamknieta");
            }
            catch (Exception ex) { Dziennik.Zapisz("proces", $"Blad przy zamykaniu sesji: {ex.Message}"); }
            // Zdrowy Subiekt po Zakoncz() konczy sie sam; martwy (po crashu) - nie. Nie zostawiamy sieroty.
            ProcesySubiekta.UbijDzieci("zamykanie mostu");
            _zadania.CompleteAdding();
        }
    }
}
