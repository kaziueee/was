using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using GtBridge.Models;
using Microsoft.Extensions.Logging;

namespace GtBridge.Services
{
    // Implementacja do lokalnego developmentu - bez dostepu do Subiekt GT/Sfery.
    // Loguje wywolania i zwraca prawdopodobne odpowiedzi, zeby mozna bylo
    // przetestowac integracje po stronie Node (routes/ruchy.js) end-to-end.
    public class MockSferaGtService : ISferaGtService
    {
        private readonly ILogger<MockSferaGtService> _logger;
        private readonly StanMostu _stan;
        private int _licznikDokumentow = 1;

        public MockSferaGtService(ILogger<MockSferaGtService> logger, StanMostu stan)
        {
            _logger = logger;
            _stan = stan;
        }

        public Task<DokumentResponse> WystawMmAsync(MmRequest request)
        {
            _logger.LogInformation(
                "MOCK MM: artykul={ArtykulGtId} ilosc={Ilosc} {Zrodlo} -> {Cel} (operator={Operator}, uwagi={Uwagi})",
                request.ArtykulGtId, request.Ilosc, request.MagazynZrodlowy, request.MagazynDocelowy, request.Operator, request.Uwagi);

            var numer = $"MM {_licznikDokumentow++}/{DateTime.Now:yyyy}/MOCK";
            _stan.ZapiszOk($"MM {numer}");
            var pozycji = request.Pozycje != null && request.Pozycje.Count > 0 ? request.Pozycje.Count : 1;
            return Task.FromResult(new DokumentResponse { Sukces = true, NumerDokumentu = numer, Pozycji = pozycji });
        }

        public Task<DokumentResponse> TestPolaczeniaAsync()
        {
            _logger.LogInformation("MOCK test polaczenia");
            _stan.ZapiszOk("Test polaczenia OK (mock)");
            return Task.FromResult(new DokumentResponse { Sukces = true });
        }

        public Task<DokumentResponse> ZapiszLokalizacjeAsync(LokRequest request)
        {
            _logger.LogInformation(
                "MOCK LOK: artykul={ArtykulGtId} miejsce='{Miejsce}' gorna='{Gorna}' zapas='{Zapas}'",
                request.ArtykulGtId, request.MiejsceNaMagazynie, request.LokalizacjaGorna, request.LokalizacjaZapas);

            return Task.FromResult(new DokumentResponse { Sukces = true });
        }

        public Task<List<StanPozycja>> PobierzStanyAsync(string magazynId)
        {
            _logger.LogInformation("MOCK stan: magazyn={MagazynId}", magazynId);
            return Task.FromResult(new List<StanPozycja>());
        }

        public Task<ArtykulInfo?> PobierzArtykulAsync(string artykulGtId)
        {
            _logger.LogInformation("MOCK artykul: id={ArtykulGtId}", artykulGtId);

            return Task.FromResult<ArtykulInfo?>(new ArtykulInfo
            {
                ArtykulGtId = artykulGtId,
                ArtykulSymbol = $"MOCK-{artykulGtId}",
                ArtykulNazwa = "Artykul testowy (mock)",
                ArtykulEan = null,
            });
        }

        public Task<KompletEdycjaResponse> EdytujKompletAsync(KompletEdycjaRequest request) =>
            Task.FromResult(new KompletEdycjaResponse { Sukces = true, Podglad = request.Podglad });

        public Task<KompletResponse> ZalozKompletAsync(KompletRequest request)
        {
            _logger.LogInformation("MOCK KOMPLET: {Symbol} '{Nazwa}' skladnikow={Liczba} podglad={Podglad}",
                request.Symbol, request.Nazwa, request.Skladniki.Count, request.Podglad);
            return Task.FromResult(new KompletResponse
            {
                Sukces = true,
                Podglad = request.Podglad,
                TwId = request.Podglad ? null : 999000 + _licznikDokumentow++,
            });
        }

        public Task<ZkResponse> ZalozZkAsync(ZkRequest request)
        {
            _logger.LogInformation("MOCK ZK: kh={Kontrahent} mag={Magazyn} pozycji={Liczba} podglad={Podglad}",
                request.KontrahentId, request.MagazynId, request.Pozycje.Count, request.Podglad);
            return Task.FromResult(new ZkResponse
            {
                Sukces = true,
                Podglad = request.Podglad,
                Numer = request.Podglad ? null : $"ZK {_licznikDokumentow++}/{DateTime.Now:yyyy}/MOCK",
            });
        }

        public Task<ZkUsunResponse> UsunZkAsync(ZkUsunRequest request)
        {
            _logger.LogInformation("MOCK ZK usun: dok_id={DokId} klucz={Klucz}", request.DokId, request.Klucz);
            return Task.FromResult(new ZkUsunResponse { Sukces = true, Numer = $"ZK {request.DokId}/MOCK" });
        }

        public Task<CenaResponse> UstawCeneAsync(CenaRequest request)
        {
            _logger.LogInformation("MOCK CENA: tw_id={TwId} poziom={Poziom} brutto={Brutto} podglad={Podglad}",
                request.TwId, request.Poziom, request.Brutto, request.Podglad);
            return Task.FromResult(new CenaResponse
            {
                Sukces = true,
                Podglad = request.Podglad,
                TwId = request.TwId,
                Poziom = request.Poziom,
                StaraBrutto = request.OczekiwanaBrutto,
                NowaBrutto = request.Brutto,
                NowaNetto = decimal.Round(request.Brutto / 1.23m, 2),
            });
        }

        public Task<ZkUsunResponse> RwSierotaAsync(RwSierotaRequest request)
        {
            _logger.LogInformation("MOCK RW-sierota: dok_id={DokId} numer={Numer}", request.DokId, request.Numer);
            return Task.FromResult(new ZkUsunResponse { Sukces = true, Numer = request.Numer });
        }

        public Task<ZkUsunResponse> UstawNumerOryginalnyZkAsync(ZkNumerRequest request)
        {
            _logger.LogInformation("MOCK ZK numer: dok_id={DokId} numer={Numer}", request.DokId, request.NumerOryginalny);
            return Task.FromResult(new ZkUsunResponse { Sukces = true, Numer = $"ZK {request.DokId}/MOCK" });
        }

        public Task<MontazResponse> ZmontujAsync(MontazRequest request)
        {
            _logger.LogInformation("MOCK MONTAZ: zestaw={Zestaw} x{Ilosc} skladnikow={Liczba} klucz={Klucz} podglad={Podglad}",
                request.ZestawId, request.Ilosc, request.Skladniki.Count, request.Klucz, request.Podglad);
            if (request.Podglad) return Task.FromResult(new MontazResponse { Sukces = true, Podglad = true });
            var rok = DateTime.Now.Year;
            return Task.FromResult(new MontazResponse
            {
                Sukces = true,
                RwNumer = $"RW {_licznikDokumentow++}/{rok}/MOCK",
                PwNumer = $"PW {_licznikDokumentow++}/{rok}/MOCK",
                WartoscRw = 10m * request.Ilosc,
                CenaPw = 10m,
            });
        }

        public Task<KfsResponse> WystawKfsAsync(KfsRequest request)
        {
            _logger.LogInformation("MOCK KFS: fs={Fs} pozycji={Liczba} podglad={Podglad}",
                request.FsId, request.Pozycje.Count, request.Podglad);
            return Task.FromResult(new KfsResponse
            {
                Sukces = true,
                Podglad = request.Podglad,
                Numer = request.Podglad ? null : $"KFS {_licznikDokumentow++}/{DateTime.Now:yyyy}/MOCK",
            });
        }

        public Task<WariantResponse> ZalozWariantAsync(WariantRequest request)
        {
            _logger.LogInformation("MOCK WARIANT: baza={Baza}+{Sufiks} podglad={Podglad}", request.BazaTwId, request.Sufiks, request.Podglad);
            return Task.FromResult(new WariantResponse
            {
                Sukces = true, Podglad = request.Podglad, Symbol = $"MOCK{request.BazaTwId}{request.Sufiks}", Nazwa = request.Nazwa,
                TwId = request.Podglad ? null : 900000 + _licznikDokumentow++,
            });
        }

        public Task<DokumentResponse> WystawRwAsync(InwentaryzacjaDokumentRequest request)
        {
            _logger.LogInformation("MOCK RW: magazyn={Magazyn} pozycji={Liczba}", request.Magazyn, request.Pozycje.Count);
            var numer = $"RW {_licznikDokumentow++}/{DateTime.Now:yyyy}/MOCK";
            return Task.FromResult(new DokumentResponse { Sukces = true, NumerDokumentu = numer });
        }

        public Task<DokumentResponse> WystawPwAsync(InwentaryzacjaDokumentRequest request)
        {
            _logger.LogInformation("MOCK PW: magazyn={Magazyn} pozycji={Liczba}", request.Magazyn, request.Pozycje.Count);
            var numer = $"PW {_licznikDokumentow++}/{DateTime.Now:yyyy}/MOCK";
            return Task.FromResult(new DokumentResponse { Sukces = true, NumerDokumentu = numer });
        }
    }
}
