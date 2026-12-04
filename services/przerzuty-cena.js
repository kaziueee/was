'use strict';

// Cena Detaliczna (poziom 1) ze strony sklepu stacjonarnego /sklep/ (prośba usera 2026-12-04: „edycja detalicznej
// albo szybką ikoną wyrównanie do Specjalnej, szara marża obok”). Ta sama ścieżka co „Cena sklepu”
// (routes/ceny-sklep.js), tylko inny poziom ceny:
//   - zapis WYŁĄCZNIE przez most (Sfera, POST /api/towar/cena) — nigdy SQL-em (trigger na tw_Cena, GT przelicza
//     netto / zysk / narzut / marżę przy poziomie); most sam sprawdza nazwę poziomu („Detaliczna” PLN), starą cenę
//     i to, że inne poziomy się nie ruszyły;
//   - cenę i koszt czytamy z GT na nowo przy każdym zapisie; `oczekiwana` ≠ cena w GT = 409 (ktoś zmienił
//     w Subiekcie albo na drugim komputerze);
//   - ostrzeżenia (strata, marża < 30%, skok > 30%, brak kosztu) nie blokują, ale bez `potwierdz` = 409.

const { query } = require('./gt-sql');
const gtBridge = require('./gt-bridge');
const { wycenaHurtem } = require('./cennik');
const cenaModel = require('./cena-sklepu-model');
const audyt = require('./audyt');
const katalog = require('./przerzuty-katalog');
const M = require('./przerzuty-model');
const { BladPrzerzutu } = require('./przerzuty');

const blad = (kod, tekst, dane) => new BladPrzerzutu(kod, tekst, dane);

// Czy most umie zapisać Detaliczną (stary most zna tylko Specjalną).
function mostUmie() {
  return gtBridge.obsluguje('cena_poziom_1').catch(() => false);
}

async function stanZGt(twId) {
  let r, koszt;
  try {
    r = await query(`
      SELECT t.tw_Id, t.tw_Symbol, t.tw_Rodzaj, c.tc_CenaBrutto1 AS cena, c.tc_CenaBrutto3 AS spec, v.vat_Stawka AS vat
      FROM tw__Towar t
      LEFT JOIN tw_Cena c ON c.tc_IdTowar = t.tw_Id
      LEFT JOIN sl_StawkaVAT v ON v.vat_Id = t.tw_IdVatSp
      WHERE t.tw_Id = @id`, { id: twId });
    koszt = (await wycenaHurtem([twId])).get(twId)?.koszt;
  } catch (e) {
    throw blad(503, 'Subiekt nie odpowiada — cena nie została zmieniona. Spróbuj za chwilę.');
  }
  const w = (r.recordset ?? r)[0];
  if (!w) throw blad(404, `Nie ma towaru tw_Id=${twId}`);
  return {
    symbol: String(w.tw_Symbol || '').trim(), cena: Number(w.cena) || 0, spec: Number(w.spec) || 0,
    vat: w.vat == null ? 23 : Number(w.vat), koszt: koszt > 0 ? Number(koszt) : null,
  };
}

// { tw_id, cena, oczekiwana, potwierdz? } → { symbol, cena, marza, pozycja }
async function ustawDetaliczna({ tw_id, cena, oczekiwana, potwierdz = false }, kto) {
  const twId = Number(tw_id);
  if (!Number.isInteger(twId) || twId <= 0) throw blad(400, 'tw_id musi być liczbą całkowitą');
  const c = cenaModel.walidujCene(cena);
  if (c.blad) throw blad(400, Number(String(cena).replace(',', '.')) === 0 ? 'Cena musi być większa od zera' : c.blad);
  const ocz = oczekiwana == null || oczekiwana === '' ? null : Number(oczekiwana);
  if (ocz == null || !Number.isFinite(ocz) || ocz < 0) throw blad(400, 'Brak ceny, którą widziałeś przed zmianą (oczekiwana)');
  if (!(await mostUmie())) throw blad(503, 'Most do Subiekta nie umie jeszcze zmieniać ceny Detalicznej — potrzebna aktualizacja mostu.');

  const gt = await stanZGt(twId);
  if (Math.abs(gt.cena - ocz) > 0.005) {
    throw blad(409, `Cena Detaliczna w Subiekcie to ${cenaModel.zl(gt.cena)}, a nie ${cenaModel.zl(ocz)} — ktoś ją zmienił, odśwież listę`,
      { zmieniona: true, cena: gt.cena });
  }
  if (Math.abs(gt.cena - c.cena) < 0.005) throw blad(409, `${cenaModel.zl(c.cena)} to już obecna cena`);

  const ocena = cenaModel.ocenReczna({ brutto: c.cena, teraz: gt.cena, koszt: gt.koszt, vat: gt.vat });
  if (ocena.ostrzezenia.length && potwierdz !== true) {
    throw blad(409, 'Ta zmiana wymaga potwierdzenia', { potwierdzenie: true, ostrzezenia: ocena.ostrzezenia.map((o) => o.tekst), marza: ocena.marza });
  }

  const r = await gtBridge.ustawCene({ tw_id: twId, poziom: M.POZIOM_DETALICZNA, brutto: c.cena, oczekiwana_brutto: gt.cena });
  if (!r.ok) {
    if (r.status === 0) throw blad(503, 'Most do Subiekta nie odpowiada — cena nie została zmieniona.');
    throw blad(r.status === 409 ? 409 : 502, `Subiekt nie przyjął ceny: ${r.dane?.blad || r.blad || r.status}`);
  }

  const przed = cenaModel.wycena(gt.cena, gt.koszt, gt.vat);
  audyt.zapisz({
    uzytkownik: kto, akcja: 'cena_detaliczna', artykul_gt_id: twId, artykul_symbol: gt.symbol,
    przed: { detaliczna: gt.cena, marza: przed.marza }, po: { detaliczna: c.cena, marza: ocena.marza },
    wynik: 'ok', szczegoly: { specjalna: gt.spec, ostrzezenia: ocena.ostrzezenia.map((o) => o.kod), z_ekranu: 'sklep' },
  });
  console.log(new Date().toISOString(), `[przerzuty] cena Detaliczna ${gt.symbol}: ${gt.cena} → ${c.cena} (${kto || '?'})`);
  const p = katalog.ustawCeneWPamieci(twId, c.cena);
  return { symbol: gt.symbol, cena: c.cena, marza: ocena.marza, pozycja: p ? { cena: p.cena, marza: p.marza } : null };
}

module.exports = { ustawDetaliczna, mostUmie };
