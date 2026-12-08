using System.Collections.Generic;
using System.Threading.Tasks;
using GtBridge.Models;

namespace GtBridge.Services
{
    // Operacje na Subiekcie GT przez Sfere - implementowane przez SferaGtService (COM)
    // lub MockSferaGtService (lokalny development bez dostepu do Sfery)
    public interface ISferaGtService
    {
        Task<DokumentResponse> WystawMmAsync(MmRequest request);

        Task<DokumentResponse> ZapiszLokalizacjeAsync(LokRequest request);

        Task<List<StanPozycja>> PobierzStanyAsync(string magazynId);

        Task<ArtykulInfo?> PobierzArtykulAsync(string artykulGtId);

        Task<DokumentResponse> WystawRwAsync(InwentaryzacjaDokumentRequest request);

        Task<DokumentResponse> WystawPwAsync(InwentaryzacjaDokumentRequest request);

        // Lekki test polaczenia z GT (dla przycisku "Testuj polaczenie" w ikonie trayu):
        // loguje sie do Sfery (Polacz) i nic nie wystawia. Nie rzuca - zwraca Sukces/Blad.
        Task<DokumentResponse> TestPolaczeniaAsync();

        // Zaklada nowy komplet (rodzaj 8) ze skladem, cenami, EAN-em i polami wlasnymi.
        // Nie rzuca - bledy w KompletResponse.Blad. Podglad = bez zapisu (patrz KompletRequest).
        Task<KompletResponse> ZalozKompletAsync(KompletRequest request);

        // Zaklada zamowienie od klienta (ZK). Nie rzuca - bledy w ZkResponse.Blad.
        // Podglad = ZK zbudowane i odczytane, zamkniete bez zapisu (patrz ZkRequest).
        Task<ZkResponse> ZalozZkAsync(ZkRequest request);

        // Usuwa ZK zalozone przez WMS (klucz "WMS-..." w uwagach). Nie rzuca - bledy w ZkUsunResponse.Blad.
        Task<ZkUsunResponse> UsunZkAsync(ZkUsunRequest request);

        // RW-sierota automatu kompletacji: usuniecie RW albo jego wybranych pozycji (scripts/rw-sieroty.js).
        Task<ZkUsunResponse> RwSierotaAsync(RwSierotaRequest request);

        // Wpisuje numer oryginalu w ZK zalozonym przez WMS (straznik jak przy usuwaniu).
        Task<ZkUsunResponse> UstawNumerOryginalnyZkAsync(ZkNumerRequest request);

        // Zmienia cene sprzedazy istniejacego towaru (dzis tylko poziom 3 = Specjalna / sklep).
        // Nie rzuca - bledy w CenaResponse.Blad. Podglad = bez zapisu (patrz CenaRequest).
        Task<CenaResponse> UstawCeneAsync(CenaRequest request);

        // Montaz zestawu: RW skladnikow + PW zestawu po cenie z RW (przycisk „Zmontuj z K4” w WMS).
        // Nie rzuca - bledy w MontazResponse.Blad. Podglad = oba dokumenty zbudowane i zamkniete bez zapisu.
        Task<MontazResponse> ZmontujAsync(MontazRequest request);

        // Usuwa skladniki / zmienia nazwe istniejacego kompletu. Nie rzuca. Podglad = bez zapisu.
        Task<KompletEdycjaResponse> EdytujKompletAsync(KompletEdycjaRequest request);

        // Wystawia korekte (KFS) do istniejacej FS. Nie rzuca - bledy w KfsResponse.Blad.
        // Podglad = KFS zbudowane i odczytane, zamkniete bez zapisu (patrz KfsRequest).
        Task<KfsResponse> WystawKfsAsync(KfsRequest request);

        // Nowy towar-wariant (U/P) jako kopia kartoteki bazy (zwroty Allegro). Nie rzuca. Podglad = bez zapisu.
        Task<WariantResponse> ZalozWariantAsync(WariantRequest request);
    }
}
