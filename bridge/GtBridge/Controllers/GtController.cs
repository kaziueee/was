using System.Collections.Generic;
using System.Threading.Tasks;
using GtBridge.Models;
using GtBridge.Services;
using Microsoft.AspNetCore.Mvc;

namespace GtBridge.Controllers
{
    // Endpointy z CLAUDE.md ("Most C# - endpointy localhost:5000"), wywolywane
    // przez services/gt-bridge.js po stronie Node.
    [ApiController]
    [Route("api")]
    public class GtController : ControllerBase
    {
        private readonly ISferaGtService _sfera;
        private readonly StanMostu _stan;

        public GtController(ISferaGtService sfera, StanMostu stan)
        {
            _sfera = sfera;
            _stan = stan;
        }

        // GET /api/zdrowie - stan mostu dla WMS (routes/status.js) i do diagnostyki z przegladarki.
        //
        // CELOWO nie dotyka Sfery: oddaje wylacznie to, co most JUZ wie (wynik ostatniej operacji
        // + czy watek STA jest czyms zajety i od kiedy). Health-check wolajacy Sfere dokladalby
        // zadania do tej samej kolejki STA, ktora przy awarii jest zaklinowana - czyli pogarszalby
        // stan, ktory ma mierzyc. Dlatego "zdrowie" = obserwacja, nie ping.
        //
        // Powod istnienia (incydent 2026-08-05): WMS pytal most zwyklym GET / i KAZDA odpowiedz
        // HTTP uznawal za "most dziala", wiec kropka byla zielona przez cala awarie Sfery.
        [HttpGet("zdrowie")]
        public ActionResult<ZdrowieResponse> Zdrowie()
        {
            var (stan, komunikat, czas, zajetyOd, operacja, wKolejce) = _stan.OdczytajPelny();
            return Ok(new ZdrowieResponse
            {
                Zyje = true,
                // "odmowa" = ostatni dokument odrzucila Sfera z powodu danych (brak towaru), ale
                // most dziala. WMS traktuje to jak stan zdrowy (front zapala alarm tylko na
                // "blad"), a komunikat i tak niesie tresc odmowy - zob. StanPolaczenia.Odmowa.
                Sfera = stan switch
                {
                    StanPolaczenia.Ok => "ok",
                    StanPolaczenia.Blad => "blad",
                    StanPolaczenia.Odmowa => "odmowa",
                    _ => "nieznany",
                },
                Komunikat = komunikat,
                Czas = czas,
                ZajetyOd = zajetyOd,
                Operacja = operacja,
                WKolejce = wKolejce,
                StartProcesu = _stan.StartProcesu,
            });
        }

        [HttpPost("mm")]
        public async Task<ActionResult<DokumentResponse>> Mm([FromBody] MmRequest request)
        {
            var wynik = await _sfera.WystawMmAsync(request);
            return wynik.Sukces ? Ok(wynik) : StatusCode(502, wynik);
        }

        // POST /api/komplet - nowy komplet (rodzaj 8) w GT. Wola scripts/zestaw-zaloz.js po
        // walidacjach w Node. Odmowa biznesowa = 409, awaria = 502 (jak /api/mm).
        [HttpPost("komplet")]
        public async Task<ActionResult<KompletResponse>> Komplet([FromBody] KompletRequest request)
        {
            var wynik = await _sfera.ZalozKompletAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        // POST /api/zk - zamowienie od klienta. Wola scripts/zk-zaloz.js. Odmowa = 409, awaria = 502.
        [HttpPost("zk")]
        public async Task<ActionResult<ZkResponse>> Zk([FromBody] ZkRequest request)
        {
            var wynik = await _sfera.ZalozZkAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        // POST /api/zk/usun - usuniecie ZK zalozonego przez WMS (klucz "WMS-..." w uwagach).
        // Odmowa (nie nasze ZK, zly typ) = 409, awaria = 502.
        [HttpPost("zk/usun")]
        public async Task<ActionResult<ZkUsunResponse>> ZkUsun([FromBody] ZkUsunRequest request)
        {
            var wynik = await _sfera.UsunZkAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        // POST /api/rw-sierota - RW automatu kompletacji bez PW zestawu: usuniecie calego RW albo wybranych pozycji.
        // Straznik: RW bez uwag, numer zgodny z dok_Id (magazyn, wystawiajacy i brak PW - SQL w scripts/rw-sieroty.js). Odmowa = 409, awaria = 502.
        [HttpPost("rw-sierota")]
        public async Task<ActionResult<ZkUsunResponse>> RwSierota([FromBody] RwSierotaRequest request)
        {
            var wynik = await _sfera.RwSierotaAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        // POST /api/zk/numer-oryginalny - numer oryginalu w ZK z WMS (straznik jak przy usuwaniu).
        [HttpPost("zk/numer-oryginalny")]
        public async Task<ActionResult<ZkUsunResponse>> ZkNumer([FromBody] ZkNumerRequest request)
        {
            var wynik = await _sfera.UstawNumerOryginalnyZkAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        // POST /api/towar/cena - cena sprzedazy towaru (dzis tylko poziom 3 = cena sklepu).
        // Odmowa (zly poziom, cena zmieniona w Subiekcie, brak towaru) = 409, awaria = 502.
        [HttpPost("towar/cena")]
        public async Task<ActionResult<CenaResponse>> Cena([FromBody] CenaRequest request)
        {
            var wynik = await _sfera.UstawCeneAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        // POST /api/montaz - montaz zestawu (RW skladnikow + PW zestawu). Wola routes/zestawienia.js
        // (przycisk „Zmontuj z K4”). Odmowa = 409, awaria = 502 - w obu przypadkach odpowiedz niesie
        // rw_numer/rw_wycofane, gdy RW zdazylo powstac.
        [HttpPost("montaz")]
        public async Task<ActionResult<MontazResponse>> Montaz([FromBody] MontazRequest request)
        {
            var wynik = await _sfera.ZmontujAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        // POST /api/komplet/edytuj - usuniecie skladnikow / zmiana nazwy istniejacego kompletu.
        [HttpPost("komplet/edytuj")]
        public async Task<ActionResult<KompletEdycjaResponse>> KompletEdytuj([FromBody] KompletEdycjaRequest request)
        {
            var wynik = await _sfera.EdytujKompletAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        // POST /api/kfs - korekta istniejacej FS (zwroty Allegro: services/zwroty-allegro-akcje.js). Odmowa = 409, awaria = 502.
        [HttpPost("kfs")]
        public async Task<ActionResult<KfsResponse>> Kfs([FromBody] KfsRequest request)
        {
            var wynik = await _sfera.WystawKfsAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        // POST /api/towar/wariant - wariant U/P jako kopia kartoteki bazy (zwroty Allegro). Odmowa = 409, awaria = 502.
        [HttpPost("towar/wariant")]
        public async Task<ActionResult<WariantResponse>> Wariant([FromBody] WariantRequest request)
        {
            var wynik = await _sfera.ZalozWariantAsync(request);
            if (wynik.Sukces) return Ok(wynik);
            return StatusCode(wynik.Rodzaj == "biznesowy" ? 409 : 502, wynik);
        }

        [HttpPost("lok")]
        public async Task<ActionResult<DokumentResponse>> Lok([FromBody] LokRequest request)
        {
            var wynik = await _sfera.ZapiszLokalizacjeAsync(request);
            return wynik.Sukces ? Ok(wynik) : StatusCode(502, wynik);
        }

        [HttpGet("stan/{magId}")]
        public async Task<ActionResult<List<StanPozycja>>> Stan(string magId)
        {
            return Ok(await _sfera.PobierzStanyAsync(magId));
        }

        [HttpGet("artykul/{id}")]
        public async Task<ActionResult<ArtykulInfo>> Artykul(string id)
        {
            var artykul = await _sfera.PobierzArtykulAsync(id);
            return artykul is null ? NotFound() : Ok(artykul);
        }

        [HttpPost("inwentaryzacja/rw")]
        public async Task<ActionResult<DokumentResponse>> Rw([FromBody] InwentaryzacjaDokumentRequest request)
        {
            var wynik = await _sfera.WystawRwAsync(request);
            return wynik.Sukces ? Ok(wynik) : StatusCode(502, wynik);
        }

        [HttpPost("inwentaryzacja/pw")]
        public async Task<ActionResult<DokumentResponse>> Pw([FromBody] InwentaryzacjaDokumentRequest request)
        {
            var wynik = await _sfera.WystawPwAsync(request);
            return wynik.Sukces ? Ok(wynik) : StatusCode(502, wynik);
        }
    }
}
