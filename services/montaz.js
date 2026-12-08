'use strict';

// Montaż zestawu na żądanie (Zestawienia → „Zestawy do zmontowania”, przycisk „Zmontuj z K4”).
//
// Automat kompletacji (Kompletacja.exe dbsoft, co 5 min) pomija ZK bez składników i do niego nie wraca.
// Tu człowiek montuje to, co zostało: most wystawia RW składników + PW zestawu po cenie z RW (Sfera nie ma
// kompletacji jako jednej operacji). Numer drugiego dokumentu idzie do uwag obu — powiązania dok_DoDokId
// Sfera ustawić nie pozwala.
//
// Backend jest jedynym źródłem prawdy (zasada 5): przed zapisem plan liczy się od nowa z GT, a montować
// wolno najwyżej tyle, ile plan daje „od razu z K4” — z dostępnych (stan − rezerwacja) składników, po
// odjęciu tego, co biorą starsze ZK (zasada 6). Zestaw w zestawie: podzestawy najpierw, każdy własną parą.

const gtZestawy = require('./gt-zestawy');
const gtBridge = require('./gt-bridge');
const { query } = require('./gt-sql');
const { planMontazu, pominieteDoMontazu, rozpiszMontaz, zawieraSkladnik } = require('./zestawy-model');
const { MAGAZYN_GT_ID } = require('../config/magazyny');
const { kursorPewny } = require('./kompletacja-kursor');
const audyt = require('./audyt');
const awarie = require('./awarie');
const { czyPrzejsciowyBladSfery, utworzPonawiacz } = require('./montaz-ponowienie');

const KATEGORIA_KOMPLET = Number(process.env.WMS_MONTAZ_KATEGORIA_ID) || 9;   // sl_Kategoria „Komplet” — jak automat

class BladMontazu extends Error {
  constructor(komunikat, status = 409, szczegoly = null) {
    super(komunikat);
    this.status = status;
    this.szczegoly = szczegoly;
  }
}

// Jeden montaż na zestaw naraz — podwójne kliknięcie albo dwa okna nie zmontują dwa razy z tych samych składników.
const wToku = new Set();

function czasPL(d = new Date()) {
  return new Intl.DateTimeFormat('pl-PL', {
    timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(d).replace(',', '');
}

// Dokumenty z danym kluczem montażu w GT — gdy most nie odpowiedział, nie wiemy, czy coś powstało.
async function dokumentyPoKluczu(klucz) {
  try {
    const { recordset } = await query(
      `SELECT dok_Id, dok_NrPelny FROM dok__Dokument WHERE dok_Uwagi = @k OR dok_Uwagi LIKE @wzorzec ORDER BY dok_Id`,
      { k: klucz, wzorzec: `${klucz} |%` });
    return recordset.map((r) => String(r.dok_NrPelny).trim());
  } catch {
    return null;
  }
}

// twId — zestaw; ilosc — ile kompletów (domyślnie wszystko, co da się teraz z K4); operator — z sesji.
// tylkoPominiete — montaż automatyczny (services/montaz-auto.js): limit ścięty do ZK, które automat
// kompletacji już pominął (pominieteDoMontazu), liczony na świeżym planie — nie na tym, który widział job.
// ponowienie — numer automatycznej próby po odmowie Sfery (tylko do audytu, montaz-ponowienie.js).
async function zmontuj({ twId, ilosc, operator, podglad = false, tylkoPominiete = false, ponowienie = null }) {
  const id = Number(twId);
  if (!(id > 0)) throw new BladMontazu('Brak zestawu.', 400);
  if (wToku.has(id)) throw new BladMontazu('Ten zestaw jest właśnie montowany — poczekaj chwilę.', 409);
  wToku.add(id);
  try {
    let dane;
    try { dane = await gtZestawy.pobierzDaneMontazu(); }
    catch { throw new BladMontazu('GT niedostępne — nie da się sprawdzić składników. Spróbuj ponownie.', 503); }

    if (tylkoPominiete && !kursorPewny(dane.automat)) {
      throw new BladMontazu('Nie wiadomo, do którego ZK doszedł automat kompletacji (brak świeżego zk.cfg) — montaż automatyczny wstrzymany.', 409);
    }
    const pozycja = planMontazu(dane).find((p) => p.id === id);
    if (!pozycja) throw new BladMontazu('Ten zestaw nie czeka już na montaż (zmontowany albo ZK zamknięte).', 409);
    const mozna = tylkoPominiete ? pominieteDoMontazu(pozycja) : pozycja.z.K4;
    if (tylkoPominiete && mozna <= 0) throw new BladMontazu('Nic do zmontowania z pominiętych ZK (automat jeszcze ich nie widział albo brak składników na K4).', 409);
    const ile = ilosc == null || ilosc === '' ? mozna : Number(ilosc);
    if (!Number.isInteger(ile) || ile <= 0) throw new BladMontazu(`Zła ilość: ${ilosc}.`, 400);
    if (ile > mozna) {
      throw new BladMontazu(mozna > 0
        ? `Z K4 da się teraz zmontować najwyżej ${mozna} szt. (do zmontowania ${pozycja.do_zmontowania}).`
        : 'Na K4 brakuje składników — najpierw je dowieź.', 409);
    }

    const pary = rozpiszMontaz(id, ile, dane);
    if (!pary) throw new BladMontazu('Skład zestawu (albo podzestawu) jest nieokreślony w GT.', 409);

    const kto = (operator && String(operator).trim()) || 'WMS';
    const znacznik = Date.now().toString(36);
    const wynik = [];
    for (let i = 0; i < pary.length; i++) {
      const para = pary[i];
      const t = dane.towary.get(para.zestaw) || {};
      const klucz = `WMS-MONTAZ:${para.zestaw}-${znacznik}${pary.length > 1 ? `-${i + 1}` : ''}`;
      const opis = `montaż ${t.symbol || para.zestaw} ×${para.ilosc} | ${kto} | ${czasPL()}`;
      const wpisBazowy = {
        uzytkownik: kto, akcja: 'montaz', artykul_gt_id: para.zestaw, artykul_symbol: t.symbol || null,
        magazyn: 'K4', ilosc: para.ilosc,
      };
      audyt.zapisz({ ...wpisBazowy, akcja: 'montaz_start', wynik: 'start', szczegoly: { klucz, skladniki: para.skladniki, podglad, ...(ponowienie ? { ponowienie } : {}) } });

      const odp = await gtBridge.zmontuj({
        zestaw_id: para.zestaw, ilosc: para.ilosc, magazyn_id: MAGAZYN_GT_ID.K4, kategoria_id: KATEGORIA_KOMPLET,
        klucz, opis, skladniki: para.skladniki, podglad,
      });
      const d = odp.dane || {};

      if (!odp.ok) {
        // Most nie odpowiedział — sprawdzamy w GT, czy po kluczu coś powstało, zamiast zgadywać.
        const powstale = odp.status === 0 ? await dokumentyPoKluczu(klucz) : null;
        const osierocone = d.rw_numer && d.rw_wycofane !== true;
        // Chwilowa odmowa Sfery, po której w GT nic nie zostało (RW nie powstało albo wycofane) — wolno ponowić.
        const przejsciowy = odp.status !== 0 && !osierocone && !podglad && czyPrzejsciowyBladSfery(d.blad || odp.blad);
        const komunikat = odp.status === 0
          ? `Brak połączenia z mostem GT. ${powstale && powstale.length ? `W GT są już: ${powstale.join(', ')} — sprawdź w Subiekcie.` : powstale ? 'W GT nic nie powstało.' : `Sprawdź w Subiekcie dokumenty z uwagą ${klucz}.`}`
          : `Subiekt odrzucił montaż ${t.symbol || para.zestaw}: ${d.blad || 'nieznany błąd'}`
            + (osierocone ? ` UWAGA: ${d.rw_numer} zostało w GT bez PW — usuń je w Subiekcie albo dopisz PW.` : d.rw_numer ? ` (${d.rw_numer} wycofane).` : '');
        audyt.zapisz({ ...wpisBazowy, akcja: 'montaz_blad', wynik: 'blad', dok_gt_numer: d.rw_numer || null,
          szczegoly: { klucz, blad: d.blad || odp.blad, rw_wycofane: d.rw_wycofane, w_gt: powstale } });
        if (osierocone || odp.status === 0) awarie.blad('montaz', komunikat, { klucz, odpowiedz: d });
        throw new BladMontazu(wynik.length ? `${komunikat} Wcześniej zmontowane: ${wynik.map((w) => `${w.symbol} (${w.pw_numer})`).join(', ')}.` : komunikat,
          odp.status === 0 ? 503 : odp.status === 409 ? 409 : 502, { wynik, klucz, przejsciowy });
      }

      audyt.zapisz({ ...wpisBazowy, wynik: podglad ? 'podglad' : 'ok', dok_gt_numer: d.pw_numer || null,
        szczegoly: { klucz, rw: d.rw_numer, pw: d.pw_numer, wartosc_rw: d.wartosc_rw, cena_pw: d.cena_pw, ostrzezenia: d.ostrzezenia, skladniki: para.skladniki } });
      wynik.push({ zestaw: para.zestaw, symbol: t.symbol || String(para.zestaw), ilosc: para.ilosc,
        rw_numer: d.rw_numer || null, pw_numer: d.pw_numer || null, cena_pw: d.cena_pw ?? null, ostrzezenia: d.ostrzezenia || [],
        rw_pozycje: podglad ? d.rw_pozycje : undefined });
    }
    return { zestaw: id, symbol: pozycja.symbol, ilosc: ile, podglad, pary: wynik };
  } finally {
    wToku.delete(id);
  }
}

// Automatyczny montaż po ściągnięciu składnika z K4G na K4 (Zebra → Uzupełnienia K4, kanał „Zestawy”,
// prośba usera 2026-12-04). Plan liczy się od nowa z GT: montujemy każdy zestaw, który ma ten składnik
// w składzie (także w podzestawie) i który da się TERAZ zmontować z K4 — po kolei, każdy przez zmontuj(),
// czyli z tymi samymi limitami (z.K4, starsze ZK, rezerwacje) co przycisk „Zmontuj z K4”. Zestaw, któremu
// brakuje jeszcze innych składników, tylko zgłaszamy. Błąd jednego zestawu nie zatrzymuje pozostałych.
// Odmowę z listy przejściowych (0x80040F20 / 0x80040F1E) ponawiamy w tle po 2, 5 i 15 min
// (montaz-ponowienie.js) — automat kompletacji do tego ZK już nie wróci.
const ponawiacz = utworzPonawiacz({
  zmontuj,
  dokumentyPoKluczu,
  zglosAwarie: (komunikat, dane) => awarie.blad('montaz', komunikat, dane),
  log: (tekst) => console.log(`[montaz] ${tekst}`),
});

async function zmontujPoUzupelnieniu({ skladnikId, operator }) {
  const sid = Number(skladnikId);
  if (!(sid > 0)) throw new BladMontazu('Brak składnika.', 400);
  let dane;
  try { dane = await gtZestawy.pobierzDaneMontazu(); }
  catch { throw new BladMontazu('GT niedostępne — nie da się sprawdzić zestawów. Zmontuj później z Zestawień.', 503); }
  const dotyczy = planMontazu(dane).filter((p) => zawieraSkladnik(p.id, sid, dane.sklady));
  const zmontowane = [], bledy = [];
  for (const p of dotyczy.filter((x) => x.z.K4 > 0)) {
    try {
      zmontowane.push(await zmontuj({ twId: p.id, operator }));
    } catch (e) {
      const s = (e && e.szczegoly) || {};
      const za = s.przejsciowy ? ponawiacz.zaplanuj({ zestaw: p.id, klucz: s.klucz, operator, symbol: p.symbol }) : null;
      bledy.push({ zestaw: p.id, symbol: p.symbol, blad: za ? `${e.message.trim()} Ponowię sam za ${za} min.` : e.message, ponowienie_za_min: za });
    }
  }
  const czekaja = dotyczy.filter((p) => !zmontowane.some((z) => z.zestaw === p.id) && !bledy.some((b) => b.zestaw === p.id))
    .map((p) => ({ zestaw: p.id, symbol: p.symbol, do_zmontowania: p.do_zmontowania }));
  return { zmontowane, bledy, czekaja };
}

module.exports = { zmontuj, zmontujPoUzupelnieniu, BladMontazu };
