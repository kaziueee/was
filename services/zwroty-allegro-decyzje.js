'use strict';

// Zwroty Allegro — co dalej z towarem po KFS (karta zwrotu na desktopie, biuro; 2026-12-08, prośba usera).
//
//  - dobry          → „Odłóż na wózek N” (services/zwroty-allegro-akcje.js, wózki zwrotów),
//  - uszkodzony     → wariant U: towar <symbol>U (nowy przez most, jeśli go jeszcze nie ma) + RW bazy → PW wariantu,
//  - poprezentacyjny→ wariant P: to samo z <symbol>P,
//  - reklamacja     → MM z K4 na K4R (zwykły ruch WMS z kolejką i ponawianiem),
//  - zestaw         → rozmontowanie (prośba usera 10.12: „żeby mógł trafić na wózek”): RW zestawu → PW składników przez
//                     most (tryb montażu „rozmontowanie”), koszt RW rozdzielony wg średniej dostaw składników. PW ma klucz
//                     PREFIKS_ROZMONTOWANIA, po którym gt-dokumenty wkłada składniki do strefy zwrotów — i „Odłóż na wózek”
//                     bierze je z tego PW. Zestaw sam nigdy nie wisi w strefie (nie ma lokalizacji), więc bez ruchu WMS.
//
// KFS wprowadza towar PZ-em na K4, więc w WMS wisi on w strefie zwrotów (kubełek PZ ← KFS). Każda decyzja ten kubełek
// ZAMYKA ruchem podpisanym PZ (zrodlo_dok / zrodlo_dok_id, mag_zrodlo_pula 'K4'): RW w GT kubełka nie zmniejsza
// (rozbicie nie odejmuje rozchodów od dokumentów), więc bez ruchu baza pokazywałaby „Rozłóż 1” po sztuce, która
// już jest wariantem. Z tego samego powodu decyzja wolno tylko na NIEROZŁOŻONEJ reszcie — sztuki rozłożonej na półkę
// tu nie ruszamy (zmienia się ją z karty produktu).
//
// Zasada usera (08.12): po każdej akcji wyraźny sukces albo błąd z przyczyną — wynik to lista kroków {krok, ok, tekst}.

const db = require('../db/database');
const gtBridge = require('./gt-bridge');
const gtSql = require('./gt-sql');
const gtDokumenty = require('./gt-dokumenty');
const cennik = require('./cennik');
const audyt = require('./audyt');
const awarie = require('./awarie');
const M = require('./zwroty-allegro-model');
const C = require('./cena-sklepu-model');
const { MAGAZYN_GT_ID } = require('../config/magazyny');
const { wykonajRuchGT } = require('./ruchy-gt');
const { wiersz, BladAkcji } = require('./zwroty-allegro-akcje');

const MAG = 'K4';
const KATEGORIA = Number(process.env.WMS_WARIANT_KATEGORIA_ID) || 10;   // sl_Kategoria „Magazyn” — tak biuro robi RW/PW wariantów
const KATEGORIA_KOMPLET = 9;   // sl_Kategoria „Komplet” — jak montaż (services/montaz.js) i automat kompletacji
const ZESTAW = 8;              // tw_Rodzaj kompletu
// Pola własne kartoteki przepisywane do wariantu (nazwy z pw_Pole). Nieznane w danej bazie most zgłasza w „pominiete”.
// Lista = wszystkie pola towaru w OKITRADE (pw_Pole, pwp_TypObiektu -14, 08.12) — wariant to ten sam przedmiot.
const POLA_WLASNE = ['Waga opakowania Tworzywa', 'Waga opakowania Karton', 'Waga opakowania Zbiorcze', 'Ilość w opakowaniu zbiorczym',
  'Baterie', 'Waga produktu', 'Wymiary', 'Docinanie kartonu', 'Waga gabarytowa DHL', 'Waga gabarytowa karton DHL'];

const zapisWlaczony = () => process.env.ZWROTY_ALLEGRO_ZAPIS === '1';
const wToku = new Set();
const q = async (t, p) => (await gtSql.query(t, p)).recordset;

function czasPL(d = new Date()) {
  return new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    .format(d).replace(',', '');
}
const zl = (x) => (x == null ? '—' : Number(x).toFixed(2).replace('.', ','));

const decyzje = (w) => (w?.decyzje_json ? JSON.parse(w.decyzje_json) : {});
function zapiszDecyzje(zwrotId, twId, dane) {
  const w = wiersz(zwrotId);
  const d = decyzje(w);
  d[twId] = { ...(d[twId] || {}), ...dane, kiedy: new Date().toISOString() };
  db.prepare('UPDATE zwroty_allegro SET decyzje_json = ?, zmieniono = CURRENT_TIMESTAMP WHERE zwrot_id = ?').run(JSON.stringify(d), String(zwrotId));
  return d[twId];
}

const TOWAR_SQL = `SELECT t.tw_Id id, t.tw_Symbol symbol, t.tw_Nazwa nazwa, t.tw_Rodzaj rodzaj, c.tc_CenaBrutto3 specjalna, v.vat_Stawka vat,
    ISNULL(s.st_Stan, 0) stan, ISNULL(s.st_StanRez, 0) rez
  FROM tw__Towar t
  LEFT JOIN tw_Cena c ON c.tc_IdTowar = t.tw_Id
  LEFT JOIN sl_StawkaVAT v ON v.vat_Id = t.tw_IdVatSp
  LEFT JOIN tw_Stan s ON s.st_TowId = t.tw_Id AND s.st_MagId = @mag`;
const towar = (r) => (!r ? null : {
  tw_id: r.id, symbol: String(r.symbol || '').trim(), nazwa: String(r.nazwa || '').trim(), rodzaj: Number(r.rodzaj),
  specjalna: r.specjalna == null ? null : Number(r.specjalna), vat: r.vat == null ? null : Number(r.vat),
  stan: Number(r.stan) || 0, rez: Number(r.rez) || 0, dostepne: Math.max(0, (Number(r.stan) || 0) - (Number(r.rez) || 0)),
});   // brak wiersza = null („nie ma takiego towaru”); pad zapytania rzuca — to jest „nie wiem”
const towarPoId = async (id) => towar((await q(`${TOWAR_SQL} WHERE t.tw_Id = @id`, { id: Number(id), mag: MAGAZYN_GT_ID.K4 }))[0]);
const towarPoSymbolu = async (s) => towar((await q(`${TOWAR_SQL} WHERE t.tw_Symbol = @s`, { s, mag: MAGAZYN_GT_ID.K4 }))[0]);

// Dokumenty z kluczem montażu wariantu (zgubiona odpowiedź mostu albo powtórka) — RW i PW.
async function dokumentyPoKluczu(klucz) {
  const r = await q(`SELECT dok_Id id, dok_Typ typ, dok_NrPelny numer FROM dok__Dokument WHERE dok_Uwagi = @k OR dok_Uwagi LIKE @w ORDER BY dok_Id`,
    { k: klucz, w: `${klucz} |%` });
  const nr = (typ) => r.filter((d) => d.typ === typ).map((d) => String(d.numer).trim())[0] || null;
  return { rw: nr(13), pw: nr(12), wszystkie: r.map((d) => String(d.numer).trim()) };
}

// Wspólne warunki obu decyzji. Zwraca kontekst albo rzuca BladAkcji z przyczyną.
async function kontekst(zwrotId, twId) {
  const w = wiersz(zwrotId);
  if (!w || w.kfs_status !== 'ok') throw new BladAkcji('Najpierw zwrot pieniędzy i KFS — towar wchodzi do WMS dopiero z PZ do korekty.');
  if (!w.pz_numer) throw new BladAkcji('Subiekt nie zrobił jeszcze PZ do KFS (albo WMS jej nie widzi) — otwórz zwrot ponownie za chwilę.');
  const t = (w.towary_json ? JSON.parse(w.towary_json) : []).find((x) => Number(x.tw_id) === Number(twId));
  if (!t) throw new BladAkcji('Tego towaru nie ma w tym zwrocie.', 400);
  const dec = decyzje(w)[twId];
  if (dec?.status === 'ok') throw new BladAkcji(`Ten towar jest już obsłużony: ${dec.opis || dec.rodzaj}.`);
  const rozlozono = gtDokumenty.iloscRozlozonaZDokumentu(String(twId), MAG, w.pz_numer, w.pz_id);
  const reszta = M.resztaDoDecyzji(t.ilosc, rozlozono);
  return { w, t, dec, reszta, ilosc: Number(t.ilosc) || 1 };
}

// Ruch zamykający kubełek zwrotu: WMS-owy zapis „z tej PZ zeszło N szt.” (typ WARIANT nie idzie do kolejki MM).
function ruchZamykajacy({ w, t, ilosc, dokNumer, kto }) {
  return Number(db.prepare(`INSERT INTO ruchy (typ, artykul_gt_id, artykul_symbol, mag_zrodlo_pula, zrodlo_dok, zrodlo_dok_id, ilosc, dok_gt_numer, status, operator)
    VALUES ('WARIANT', ?, ?, ?, ?, ?, ?, ?, 'ok', ?)`)
    .run(String(t.tw_id), t.symbol || String(t.tw_id), MAG, w.pz_numer, w.pz_id || null, ilosc, dokNumer || null, kto || null).lastInsertRowid);
}

// Dane do okna decyzji: baza, oba warianty (istnieją? podpowiedź ceny), koszt i VAT do marży, czy da się na K4R.
async function plan(konto, zwrotId, twId) {
  const k = await kontekst(zwrotId, twId);
  let baza;
  try { baza = await towarPoId(twId); } catch { throw new BladAkcji('GT niedostępne — spróbuj za chwilę.', 503); }
  if (!baza) throw new BladAkcji('Nie ma tego towaru w Subiekcie.', 404);
  const koszt = await cennik.wycenaHurtem([twId]).then((m) => m.get(Number(twId))?.koszt ?? null).catch(() => null);
  const powody = [];
  if (baza.rodzaj === ZESTAW) return planRozmontowania(k, baza, koszt, powody);
  if (k.reszta < k.ilosc) powody.push(`Z tego zwrotu rozłożono już ${k.ilosc - k.reszta} szt. na półkę — zmień to z karty produktu.`);
  if (baza.dostepne < k.ilosc) powody.push(`Na K4 dostępne ${baza.dostepne} szt. (stan ${baza.stan}, rezerwacje ${baza.rez}) — RW / MM nie przejdzie.`);
  if (baza.rodzaj !== 1) powody.push('To nie jest zwykły towar (zestaw / usługa) — tylko ręcznie w Subiekcie.');
  const warianty = {};
  for (const s of Object.keys(M.WARIANTY)) {
    const symbol = M.symbolWariantu(baza.symbol, s);
    const ist = symbol ? await towarPoSymbolu(symbol).catch(() => undefined) : null;
    warianty[s] = {
      sufiks: s, opis: M.WARIANTY[s].opis, symbol, nazwa: ist?.nazwa || M.nazwaWariantu(baza.nazwa, s),
      istnieje: ist ? { tw_id: ist.tw_id, specjalna: ist.specjalna, rodzaj: ist.rodzaj } : ist === undefined ? 'nie_wiem' : null,
      podpowiedz: ist?.specjalna > 0 ? ist.specjalna : M.podpowiedzCenyWariantu(baza.specjalna, s),
      blad: !symbol ? `Symbol ${baza.symbol}${s} byłby dłuższy niż 20 znaków.` : ist && ist.rodzaj !== 1 ? `${symbol} istnieje, ale to nie zwykły towar.` : null,
    };
  }
  return {
    towar: { tw_id: baza.tw_id, symbol: baza.symbol, nazwa: baza.nazwa, ilosc: k.ilosc, reszta: k.reszta },
    pz: k.w.pz_numer, baza: { specjalna: baza.specjalna, vat: baza.vat, stan: baza.stan, rez: baza.rez, dostepne: baza.dostepne, koszt },
    warianty, powody, decyzja: k.dec || null,
    most_wariant: await gtBridge.obsluguje('wariant'), zapis_wlaczony: zapisWlaczony(),
  };
}

// Skład zestawu z tw_Komplet: składnik × kpl_Liczba na 1 komplet (wiersze z 0 nic nie wnoszą — pomijamy).
async function skladZestawu(zestawId) {
  return (await q(`SELECT k.kpl_IdSkladnik tw_id, k.kpl_Liczba liczba, t.tw_Symbol symbol, t.tw_Nazwa nazwa, t.tw_Rodzaj rodzaj
    FROM tw_Komplet k JOIN tw__Towar t ON t.tw_Id = k.kpl_IdSkladnik WHERE k.kpl_IdKomplet = @id ORDER BY k.kpl_Id`, { id: Number(zestawId) }))
    .map((r) => ({ tw_id: Number(r.tw_id), liczba: Number(r.liczba) || 0, symbol: String(r.symbol || '').trim(), nazwa: String(r.nazwa || '').trim(), rodzaj: Number(r.rodzaj) }))
    .filter((r) => r.liczba > 0);
}

// Okno „Rozmontuj na składniki”: skład, ile każdego wejdzie na PW i po ile (podział kosztu RW wg średniej dostaw —
// dokładną wartość RW zna dopiero Subiekt przy zapisie, tu szacunek z kosztu zestawu).
async function planRozmontowania(k, baza, koszt, powody) {
  let sklad;
  try { sklad = await skladZestawu(baza.tw_id); } catch { throw new BladAkcji('GT niedostępne — spróbuj za chwilę.', 503); }
  const wyceny = await cennik.wycenaHurtem(sklad.map((s) => s.tw_id)).catch(() => new Map());
  const skladniki = sklad.map((s) => ({ ...s, ilosc: s.liczba * k.ilosc, koszt: wyceny.get(s.tw_id)?.koszt ?? null }));
  if (!skladniki.length) powody.push('Zestaw nie ma składu w Subiekcie (tw_Komplet) — nie wiem, na co go rozmontować.');
  if (skladniki.some((s) => s.rodzaj === ZESTAW)) powody.push('W zestawie jest inny zestaw — rozmontuj ręcznie w Subiekcie.');
  if (skladniki.some((s) => s.rodzaj !== 1 && s.rodzaj !== ZESTAW)) powody.push('W składzie jest usługa albo inny nie-towar — rozmontuj ręcznie w Subiekcie.');
  if (skladniki.some((s) => !Number.isInteger(s.ilosc))) powody.push('Skład ma ułamkowe ilości — rozmontuj ręcznie w Subiekcie.');
  if (baza.stan < k.ilosc) powody.push(`Na K4 jest ${baza.stan} szt. zestawu, a zwrot ma ${k.ilosc} — może już rozmontowany w Subiekcie? Wtedy składniki odłóż z zakładki „Do rozłożenia”.`);
  else if (baza.dostepne < k.ilosc) powody.push(`Zestaw jest zarezerwowany na K4 (stan ${baza.stan}, rezerwacje ${baza.rez}) — rozmontowanie zabrałoby sztukę z cudzego zamówienia.`);
  return {
    towar: { tw_id: baza.tw_id, symbol: baza.symbol, nazwa: baza.nazwa, ilosc: k.ilosc, reszta: k.reszta },
    pz: k.w.pz_numer, baza: { specjalna: baza.specjalna, vat: baza.vat, stan: baza.stan, rez: baza.rez, dostepne: baza.dostepne, koszt },
    zestaw: true, skladniki, powody, decyzja: k.dec || null,
    most_rozmontowanie: await gtBridge.obsluguje('rozmontowanie'), zapis_wlaczony: zapisWlaczony(),
  };
}

function zablokuj(klucz) {
  if (wToku.has(klucz)) throw new BladAkcji('Ten towar jest właśnie obsługiwany — poczekaj chwilę.');
  wToku.add(klucz);
  return () => wToku.delete(klucz);
}

// Uszkodzony / poprezentacyjny → wariant U / P. cena = Specjalna wariantu wpisana przez biuro.
async function wariant(konto, zwrotId, { twId, sufiks, cena, kto }) {
  if (!zapisWlaczony()) throw new BladAkcji('Zapis zwrotów jest wyłączony (ZWROTY_ALLEGRO_ZAPIS).', 503);
  if (!M.WARIANTY[sufiks]) throw new BladAkcji('Wybierz U (uszkodzony) albo P (poprezentacyjny).', 400);
  const c = C.walidujCene(cena);
  if (c.blad) throw new BladAkcji(c.blad, 400);
  if (!(await gtBridge.obsluguje('wariant'))) throw new BladAkcji('Most GT nie umie jeszcze zakładać wariantów — potrzebna nowa wersja mostu.', 503);
  const zwolnij = zablokuj(`${zwrotId}:${twId}`);
  const kroki = [];
  const opis = `${M.WARIANTY[sufiks].opis} → ${sufiks}`;
  try {
    const p = await plan(konto, zwrotId, twId);
    if (p.zestaw) throw new BladAkcji('To zestaw — najpierw „Rozmontuj na składniki”, potem decyzja przy składniku.');
    if (p.powody.length) throw new BladAkcji(p.powody.join(' '));
    const wr = p.warianty[sufiks];
    if (wr.blad) throw new BladAkcji(wr.blad);
    if (wr.istnieje === 'nie_wiem') throw new BladAkcji('GT nie odpowiedziało, czy wariant już istnieje — spróbuj za chwilę.', 503);
    const { w, t } = await kontekst(zwrotId, twId);
    const ilosc = p.towar.ilosc;
    zapiszDecyzje(zwrotId, twId, { rodzaj: sufiks, opis, status: 'w_toku', kto, blad: null });

    // 1. Towar-wariant: nowy przez most albo istniejący (wtedy najwyżej zmiana Specjalnej).
    let wariantTw = wr.istnieje?.tw_id || null;
    if (!wariantTw) {
      const odp = await gtBridge.zalozWariant({ baza_tw_id: Number(twId), sufiks, nazwa: wr.nazwa, cena_specjalna_brutto: c.cena, pola_wlasne: POLA_WLASNE, podglad: false });
      if (odp.ok && odp.dane?.tw_id) {
        wariantTw = odp.dane.tw_id;
        const pom = Object.keys(odp.dane.pominiete || {});
        kroki.push({ krok: `Towar ${wr.symbol}`, ok: true, tekst: `założony w Subiekcie, Specjalna ${zl(c.cena)} zł`
          + (pom.length ? ` (nie przepisane: ${pom.join(', ')})` : '') });
      } else {
        // Brak odpowiedzi mostu — towar mógł powstać; sprawdzamy po symbolu, zamiast zgadywać.
        const po = odp.status === 0 ? await towarPoSymbolu(wr.symbol).catch(() => null) : null;
        if (po) { wariantTw = po.tw_id; kroki.push({ krok: `Towar ${wr.symbol}`, ok: true, tekst: 'założony (most nie odpowiedział, ale towar jest w Subiekcie)' }); }
        else throw new BladAkcji(`Towar ${wr.symbol} nie powstał: ${odp.dane?.blad || odp.blad || `HTTP ${odp.status}`}`, odp.status === 0 ? 503 : 409);
      }
    } else if (!(Math.abs((wr.istnieje.specjalna || 0) - c.cena) < 0.005)) {
      const odp = await gtBridge.ustawCene({ tw_id: wariantTw, poziom: 3, brutto: c.cena, oczekiwana_brutto: wr.istnieje.specjalna || 0 });
      if (!odp.ok) throw new BladAkcji(`${wr.symbol} już jest w Subiekcie, ale zmiana Specjalnej ${zl(wr.istnieje.specjalna)} → ${zl(c.cena)} nie przeszła: ${odp.dane?.blad || odp.blad || `HTTP ${odp.status}`}. Stan nie został ruszony.`);
      kroki.push({ krok: `Towar ${wr.symbol}`, ok: true, tekst: `już był — Specjalna ${zl(wr.istnieje.specjalna)} → ${zl(c.cena)} zł` });
    } else {
      kroki.push({ krok: `Towar ${wr.symbol}`, ok: true, tekst: `już był, Specjalna ${zl(c.cena)} zł bez zmian` });
    }
    zapiszDecyzje(zwrotId, twId, { wariant: { tw_id: wariantTw, symbol: wr.symbol } });

    // 2. RW bazy → PW wariantu (most „montażu”: PW po wartości z RW). Przed — szukamy po kluczu (powtórka).
    const klucz = M.kluczWariantu(zwrotId, twId);
    let rw = null; let pw = null;
    const byly = await dokumentyPoKluczu(klucz).catch(() => null);
    if (byly?.rw && byly?.pw) {
      ({ rw, pw } = byly);
      kroki.push({ krok: 'RW / PW', ok: true, tekst: `już były: ${rw} → ${pw}` });
    } else {
      if (byly?.wszystkie.length) throw new BladAkcji(`W Subiekcie jest tylko część dokumentów (${byly.wszystkie.join(', ')}) z uwagą ${klucz} — dokończ ręcznie.`);
      const odp = await gtBridge.zmontuj({
        zestaw_id: wariantTw, ilosc, magazyn_id: MAGAZYN_GT_ID.K4, kategoria_id: KATEGORIA, klucz,
        opis: `${M.WARIANTY[sufiks].opis} ${t.symbol} → ${wr.symbol} ×${ilosc} | zwrot ${w.numer} | ${kto || 'WMS'} | ${czasPL()}`,
        skladniki: [{ tw_id: Number(twId), ilosc }], podglad: false,
      });
      const d = odp.dane || {};
      if (odp.ok && d.pw_numer) { rw = d.rw_numer; pw = d.pw_numer; }
      else {
        const po = odp.status === 0 ? await dokumentyPoKluczu(klucz).catch(() => null) : null;
        if (po?.rw && po?.pw) ({ rw, pw } = po);
        else {
          const sierota = d.rw_numer && d.rw_wycofane !== true;
          const tekst = `RW / PW nie powstały: ${d.blad || odp.blad || `HTTP ${odp.status}`}`
            + (sierota ? ` UWAGA: ${d.rw_numer} zostało bez PW — usuń je w Subiekcie.` : d.rw_numer ? ` (${d.rw_numer} wycofane)` : '')
            + (po?.wszystkie?.length ? ` W Subiekcie są: ${po.wszystkie.join(', ')}.` : '');
          if (sierota || odp.status === 0) awarie.blad('zwroty-allegro', `Wariant ${wr.symbol} do zwrotu ${w.numer}: ${tekst}`, { zwrot_id: zwrotId, klucz });
          throw new BladAkcji(tekst, odp.status === 0 ? 503 : 409);
        }
      }
      kroki.push({ krok: 'RW / PW', ok: true, tekst: `${rw} (${t.symbol} −${ilosc}) → ${pw} (${wr.symbol} +${ilosc})` });
    }

    // 3. Kubełek zwrotu bazy zamknięty ruchem WMS; PW wariantu pojawia się w „Przyjęciach wewnętrznych” do rozłożenia.
    const ruchId = ruchZamykajacy({ w, t: { tw_id: twId, symbol: t.symbol }, ilosc, dokNumer: rw, kto });
    kroki.push({ krok: 'WMS', ok: true, tekst: `${t.symbol} zdjęty ze strefy zwrotów; ${wr.symbol} czeka w przyjęciach wewnętrznych (PW) — rozłóż Zebrą` });

    zapiszDecyzje(zwrotId, twId, { status: 'ok', blad: null, rw, pw, ruch_id: ruchId, cena: c.cena });
    audyt.zapisz({ uzytkownik: kto, akcja: 'zwrot_allegro_wariant', wynik: 'ok', artykul_gt_id: String(twId), artykul_symbol: t.symbol,
      magazyn: MAG, ilosc, dok_gt_numer: pw, szczegoly: { zwrot: w.numer, zwrot_id: zwrotId, wariant: wr.symbol, wariant_tw_id: wariantTw, rw, pw, cena: c.cena } });
    return { ok: true, kroki, decyzja: decyzje(wiersz(zwrotId))[twId] };
  } catch (e) {
    // Tylko decyzja w toku albo nieudana dostaje błąd — „już obsłużony” nie może nadpisać udanej.
    if (e.wms && wiersz(zwrotId) && decyzje(wiersz(zwrotId))[twId]?.status !== 'ok') {
      zapiszDecyzje(zwrotId, twId, { status: 'blad', blad: e.message });
      audyt.zapisz({ uzytkownik: kto, akcja: 'zwrot_allegro_wariant', wynik: 'blad', artykul_gt_id: String(twId), szczegoly: { zwrot_id: zwrotId, sufiks, blad: e.message } });
    }
    e.dane = { ...(e.dane || {}), kroki };
    throw e;
  } finally {
    zwolnij();
  }
}

// Reklamacja → MM z K4 na K4R. Ruch z puli podpisany PZ zwrotu (zamyka kubełek), dokument GT przez zwykłą kolejkę ruchów.
async function reklamacja(konto, zwrotId, { twId, kto }) {
  if (!zapisWlaczony()) throw new BladAkcji('Zapis zwrotów jest wyłączony (ZWROTY_ALLEGRO_ZAPIS).', 503);
  const zwolnij = zablokuj(`${zwrotId}:${twId}`);
  const kroki = [];
  try {
    const k = await kontekst(zwrotId, twId);
    let baza;
    try { baza = await towarPoId(twId); } catch { throw new BladAkcji('GT niedostępne — spróbuj za chwilę.', 503); }
    if (!baza) throw new BladAkcji('Nie ma tego towaru w Subiekcie.', 404);
    if (k.reszta < k.ilosc) throw new BladAkcji(`Z tego zwrotu rozłożono już ${k.ilosc - k.reszta} szt. na półkę — przenieś na K4R z karty produktu.`);
    if (baza.dostepne < k.ilosc) throw new BladAkcji(`Na K4 dostępne ${baza.dostepne} szt. (stan ${baza.stan}, rezerwacje ${baza.rez}) — MM nie przejdzie.`);

    const ruchId = Number(db.prepare(`INSERT INTO ruchy (typ, artykul_gt_id, artykul_symbol, lok_zrodlo_id, mag_zrodlo_pula, zrodlo_dok, zrodlo_dok_id,
        mag_cel_zewnetrzny, ilosc, status, operator) VALUES ('MM', ?, ?, NULL, ?, ?, ?, 'K4R', ?, 'pending', ?)`)
      .run(String(twId), baza.symbol, MAG, k.w.pz_numer, k.w.pz_id || null, k.ilosc, kto || null).lastInsertRowid);
    zapiszDecyzje(zwrotId, twId, { rodzaj: 'K4R', opis: 'reklamacja → K4R', status: 'ok', ruch_id: ruchId, kto, blad: null });
    kroki.push({ krok: 'WMS', ok: true, tekst: `${baza.symbol} zdjęty ze strefy zwrotów (ruch #${ruchId})` });

    let r = null;
    try { r = await wykonajRuchGT(ruchId); } catch (e) { r = { status: 'pending', blad_opis: e.message }; }
    const mm = r?.dok_gt_numer || null;
    if (r?.status === 'ok' && mm) {
      kroki.push({ krok: 'MM K4 → K4R', ok: true, tekst: mm });
      zapiszDecyzje(zwrotId, twId, { mm });
    } else {
      kroki.push({ krok: 'MM K4 → K4R', ok: false, tekst: `jeszcze nie w Subiekcie: ${r?.blad_opis || 'most nie odpowiedział'} — ruch #${ruchId} czeka w kolejce i dogoni sam (Log zmian)` });
    }
    audyt.zapisz({ uzytkownik: kto, akcja: 'zwrot_allegro_reklamacja', wynik: mm ? 'ok' : 'pending', artykul_gt_id: String(twId), artykul_symbol: baza.symbol,
      magazyn: MAG, lokalizacja: 'K4 → K4R', ilosc: k.ilosc, ruch_id: ruchId, dok_gt_numer: mm, szczegoly: { zwrot: k.w.numer, zwrot_id: zwrotId, pz: k.w.pz_numer } });
    return { ok: !!mm, kroki, decyzja: decyzje(wiersz(zwrotId))[twId] };
  } catch (e) {
    e.dane = { ...(e.dane || {}), kroki };
    throw e;
  } finally {
    zwolnij();
  }
}

// Zestaw → składniki: RW zestawu → PW składników (most, klucz PREFIKS_ROZMONTOWANIA). Składniki trafiają do strefy
// zwrotów pod numerem PW i stamtąd na wózek (karta zwrotu: „Odłóż na wózek”).
async function rozmontuj(konto, zwrotId, { twId, kto }) {
  if (!zapisWlaczony()) throw new BladAkcji('Zapis zwrotów jest wyłączony (ZWROTY_ALLEGRO_ZAPIS).', 503);
  if (!(await gtBridge.obsluguje('rozmontowanie'))) throw new BladAkcji('Most GT nie umie jeszcze rozmontowywać zestawów — potrzebna nowa wersja mostu.', 503);
  const zwolnij = zablokuj(`${zwrotId}:${twId}`);
  const kroki = [];
  try {
    const p = await plan(konto, zwrotId, twId);
    if (!p.zestaw) throw new BladAkcji('To nie jest zestaw — nie ma czego rozmontowywać.', 400);
    if (p.powody.length) throw new BladAkcji(p.powody.join(' '));
    const { w } = await kontekst(zwrotId, twId);
    const ilosc = p.towar.ilosc;
    const skladniki = p.skladniki.map((s) => ({ tw_id: s.tw_id, symbol: s.symbol, ilosc: s.ilosc }));
    zapiszDecyzje(zwrotId, twId, { rodzaj: 'ROZM', opis: 'rozmontowany na składniki', status: 'w_toku', kto, blad: null });

    const klucz = M.kluczRozmontowania(zwrotId, twId);
    let rw = null; let pw = null;
    const byly = await dokumentyPoKluczu(klucz).catch(() => null);
    if (byly?.rw && byly?.pw) {
      ({ rw, pw } = byly);
      kroki.push({ krok: 'RW / PW', ok: true, tekst: `już były: ${rw} → ${pw}` });
    } else {
      if (byly?.wszystkie.length) throw new BladAkcji(`W Subiekcie jest tylko część dokumentów (${byly.wszystkie.join(', ')}) z uwagą ${klucz} — dokończ ręcznie.`);
      const odp = await gtBridge.zmontuj({
        rozmontowanie: true, zestaw_id: Number(twId), ilosc, magazyn_id: MAGAZYN_GT_ID.K4, kategoria_id: KATEGORIA_KOMPLET, klucz,
        opis: `rozmontowanie ${p.towar.symbol} ×${ilosc} | zwrot ${w.numer} | ${kto || 'WMS'} | ${czasPL()}`,
        skladniki: p.skladniki.map((s) => ({ tw_id: s.tw_id, ilosc: s.ilosc, waga: s.koszt > 0 ? s.koszt : null })),
        podglad: false,
      });
      const d = odp.dane || {};
      if (odp.ok && d.pw_numer) { rw = d.rw_numer; pw = d.pw_numer; }
      else {
        const po = odp.status === 0 ? await dokumentyPoKluczu(klucz).catch(() => null) : null;
        if (po?.rw && po?.pw) ({ rw, pw } = po);
        else {
          const sierota = d.rw_numer && d.rw_wycofane !== true;
          const tekst = `RW / PW nie powstały: ${d.blad || odp.blad || `HTTP ${odp.status}`}`
            + (sierota ? ` UWAGA: ${d.rw_numer} zostało bez PW — usuń je w Subiekcie.` : d.rw_numer ? ` (${d.rw_numer} wycofane)` : '')
            + (po?.wszystkie?.length ? ` W Subiekcie są: ${po.wszystkie.join(', ')}.` : '');
          if (sierota || odp.status === 0) awarie.blad('zwroty-allegro', `Rozmontowanie ${p.towar.symbol} do zwrotu ${w.numer}: ${tekst}`, { zwrot_id: zwrotId, klucz });
          throw new BladAkcji(tekst, odp.status === 0 ? 503 : 409);
        }
      }
      kroki.push({ krok: 'RW / PW', ok: true, tekst: `${rw} (${p.towar.symbol} −${ilosc}) → ${pw} (${skladniki.map((s) => `${s.symbol} +${s.ilosc}`).join(', ')})` });
    }
    kroki.push({ krok: 'WMS', ok: true, tekst: 'składniki w strefie zwrotów — „Odłóż na wózek” w karcie zwrotu' });

    zapiszDecyzje(zwrotId, twId, { status: 'ok', blad: null, rw, pw, skladniki });
    audyt.zapisz({ uzytkownik: kto, akcja: 'zwrot_allegro_rozmontowanie', wynik: 'ok', artykul_gt_id: String(twId), artykul_symbol: p.towar.symbol,
      magazyn: MAG, ilosc, dok_gt_numer: pw, szczegoly: { zwrot: w.numer, zwrot_id: zwrotId, rw, pw, skladniki } });
    return { ok: true, kroki, decyzja: decyzje(wiersz(zwrotId))[twId] };
  } catch (e) {
    if (e.wms && wiersz(zwrotId) && decyzje(wiersz(zwrotId))[twId]?.status !== 'ok' && decyzje(wiersz(zwrotId))[twId]?.rodzaj === 'ROZM') {
      zapiszDecyzje(zwrotId, twId, { status: 'blad', blad: e.message });
      audyt.zapisz({ uzytkownik: kto, akcja: 'zwrot_allegro_rozmontowanie', wynik: 'blad', artykul_gt_id: String(twId), szczegoly: { zwrot_id: zwrotId, blad: e.message } });
    }
    e.dane = { ...(e.dane || {}), kroki };
    throw e;
  } finally {
    zwolnij();
  }
}

module.exports = { plan, wariant, reklamacja, rozmontuj, POLA_WLASNE };
