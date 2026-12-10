'use strict';

// Moduł analiz sprzedaży — zapytania do db/sprzedaz.db wspólne dla API (routes/analiza.js) i raportu mailem
// (services/analiza-raport.js): jedna definicja liczb dla ekranu i maila. Nigdy GT; pricing.db best-effort.
//   przychód netto = cała faktura (towary + wysyłka klienta) + dopłata Allegro do ceny (poza fakturą,
//   services/analiza-billing.js), suma na górze = internet (Sklep poza sumą — robi to
//   wyświetlanie, tu zwracamy wszystkie kanały), rok temu = −364 dni (docs/analiza-sprzedazy.md).

const { db, meta } = require('../db/sprzedaz');
const am = require('./analiza-model');
const { NAZWY_KANALOW, nazwaKanalu, grupaKanalu } = require('./analiza-kanal');
const { dzisLokalnie } = require('./sprzedaz-model');
const { interwalMsZMinut } = require('./interwal');
const { KOLUMNY, kluczKolumny } = require('../pricing/kolumny');

const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;
const BAZY = {
  zam: { kol: 'data_zam', warunek: '1 = 1' },                                         // też ZK bez FS
  fs: { kol: 'data_fs', warunek: "status IN ('zafakturowane', 'paragon')" },
};
const POZA_SUMA = ['SKLEP'];   // jak /shared/sprzedaz-wspolne.js — paragony z MAG osobno

function parametry(q = {}) {
  const dzien = DATA_RE.test(String(q.dzien || '')) ? q.dzien : dzisLokalnie();
  const zakresNazwa = am.ZAKRESY.includes(q.zakres) ? q.zakres : 'dzien';
  const baza = BAZY[q.baza] ? q.baza : 'zam';
  return { dzien, zakresNazwa, baza, zakres: am.zakres(zakresNazwa, dzien, { dzis: dzisLokalnie() }), ...BAZY[baza] };
}

function stanWczytania() {
  return {
    historia_od: meta.get('historia_od')?.wartosc || null,
    historia_wczytana: meta.get('historia_wczytana')?.wartosc || null,
    biezacy: meta.get('biezacy')?.wartosc || null,
    nocny: meta.get('nocny')?.wartosc || null,
    blad: meta.get('blad')?.wartosc || null,
  };
}

function kanalyZakresu({ kol, warunek }, [od, doDnia]) {
  // netto = przychód netto CAŁEJ faktury: towary + wysyłka zapłacona przez klienta (jak FS i ERP Dashboard) + dopłata
  // Allegro do ceny, której faktura nie zna (services/analiza-billing.js; `doplata` = ile z tego to dopłata)
  const wiersze = db.prepare(`SELECT kanal, rynek, COUNT(*) zam, SUM(szt) szt, SUM(netto + IFNULL(wysylka_netto, 0) + IFNULL(doplata_netto, 0)) netto, SUM(zysk) zysk,
      SUM(IFNULL(doplata_netto, 0)) doplata,
      SUM(CASE WHEN zysk_zrodlo LIKE 'handlowa%' THEN netto + IFNULL(wysylka_netto, 0) + IFNULL(doplata_netto, 0) ELSE 0 END) handl,
      SUM(CASE WHEN status = 'zamowione' THEN 1 ELSE 0 END) zamowione
    FROM zamowienia WHERE ${kol} BETWEEN ? AND ? AND ${warunek} GROUP BY kanal, rynek`).all(od, doDnia);
  const kanaly = {};
  for (const w of wiersze) {
    const k = kanaly[w.kanal] ||= { zam: 0, szt: 0, netto: 0, zysk: 0, handl: 0, zamowione: 0, doplata: 0, rynki: {} };
    for (const p of ['zam', 'szt', 'netto', 'zysk', 'handl', 'zamowione', 'doplata']) k[p] += Number(w[p]) || 0;
    if (w.rynek) {
      const r = k.rynki[w.rynek] ||= { zam: 0, szt: 0, netto: 0, zysk: 0, doplata: 0 };
      for (const p of ['zam', 'szt', 'netto', 'zysk', 'doplata']) r[p] += Number(w[p]) || 0;
    }
  }
  const zw = db.prepare('SELECT SUM(szt) szt, SUM(netto) netto FROM zwroty WHERE data BETWEEN ? AND ?').get(od, doDnia);
  return { kanaly, zwroty: { szt: Number(zw?.szt) || 0, netto: Number(zw?.netto) || 0 } };
}

// Suma kanałów bez tych „poza sumą” (internet).
function sumaInternetu(kanaly) {
  const s = { zam: 0, szt: 0, netto: 0, zysk: 0, handl: 0, zamowione: 0, doplata: 0 };
  for (const [k, g] of Object.entries(kanaly)) { if (POZA_SUMA.includes(k)) continue; for (const p of Object.keys(s)) s[p] += g[p] || 0; }
  return s;
}

function podsumowanie(p) {
  const cur = kanalyZakresu(p, p.zakres.cur), prev = kanalyZakresu(p, p.zakres.prev);
  // dni nietypowe (przestój integracji, Black Friday) — tylko dla krótkich zakresów, gdzie psują porównanie
  let nietypowe = [];
  if (p.zakresNazwa === 'dzien' || p.zakresNazwa === 't7') {
    const dni = [...am.dniZakresu(p.zakres.prev), ...am.dniZakresu(p.zakres.cur)];
    const liczby = new Map(db.prepare(`SELECT ${p.kol} dzien, COUNT(*) n FROM zamowienia
      WHERE ${p.kol} BETWEEN ? AND ? AND status != 'paragon' GROUP BY ${p.kol}`)
      .all(am.dodajDni(p.zakres.prev[0], -3), am.dodajDni(p.zakres.cur[1], 3)).map((x) => [x.dzien, x.n]));
    nietypowe = am.dniNietypowe(liczby, dni, { dzis: dzisLokalnie() });
  }
  const st = stanWczytania();
  return {
    dzien: p.dzien, zakres: p.zakresNazwa, baza: p.baza, okresy: p.zakres, cur, prev, nietypowe,
    historia_pelna: !!(st.historia_od && st.historia_od <= p.zakres.prev[0]), wczytanie: st, nazwy: NAZWY_KANALOW,
    platformy: Object.fromEntries(Object.keys(NAZWY_KANALOW).map((k) => [k, grupaKanalu(k)])),
  };
}

// --- porównanie po kanałach ---------------------------------------------------------------------------------------
// kanal (decyzja usera 2026-10-30: „wybieram Amazon DE i widzę spadki na kategoriach”):
//   ''                 wszystkie (internet)
//   'k:DE'             jeden kanał (klucz z zamowienia.kanal)
//   'k:ALLEGRO_X|CZ'   kanał Allegro na jednym rynku
//   'p:Amazon'         cała platforma (analiza-kanal.grupaKanalu — wszystkie rynki Amazona)
// → fragment SQL (alias z.) i argumenty; null = nieznany zapis (traktujemy jak „wszystkie”).
const KANAL_RE = /^(k:[A-Z0-9_]+(\|[A-Z]{2})?|p:[A-Za-z]+)$/;
function warunekKanalu(kanal) {
  if (!kanal || !KANAL_RE.test(kanal)) return { sql: '', args: [], kanal: '' };
  if (kanal.startsWith('p:')) {
    const pl = kanal.slice(2);
    // klucze ze słownika kanałów, nie SELECT DISTINCT po 400 tys. zamówień w wątku Zebr (kanalDokumentu zwraca tylko te)
    const klucze = Object.keys(NAZWY_KANALOW).filter((k) => grupaKanalu(k) === pl);
    return { sql: klucze.length ? ` AND z.kanal IN (${klucze.map(() => '?').join(',')})` : ' AND 0', args: klucze, kanal };
  }
  const [k, r] = kanal.slice(2).split('|');
  return r ? { sql: ' AND z.kanal = ? AND z.rynek = ?', args: [k, r], kanal } : { sql: ' AND z.kanal = ?', args: [k], kanal };
}

// Grupy towarów (kartoteka GT) w zakresie vs ten sam zakres sprzed 364 dni, opcjonalnie w jednym kanale. Bez paragonów
// Sklepu — jak przegląd produktów. Przychód z pozycji (towar + jego część wysyłki + dopłata), więc suma grup = suma
// produktów, nie zamówień.
function grupy(p, { kanal = '' } = {}) {
  const w = warunekKanalu(kanal);
  const zbierz = ([od, doDnia]) => new Map(db.prepare(`SELECT IFNULL(NULLIF(t.grupa, ''), '(bez grupy)') g, SUM(x.szt) szt,
      SUM(x.netto + IFNULL(x.wysylka, 0) + IFNULL(x.doplata, 0)) netto, SUM(x.zysk) zysk, COUNT(DISTINCT x.tw_id) sku
    FROM pozycje x JOIN zamowienia z ON z.id = x.zam_id LEFT JOIN towary t ON t.tw_id = x.tw_id
    WHERE z.${p.kol} BETWEEN ? AND ? AND ${p.warunek.replace('status', 'z.status')} AND z.status != 'paragon'${w.sql}
    GROUP BY g`).all(od, doDnia, ...w.args).map((x) => [x.g, x]));
  const cur = zbierz(p.zakres.cur), prev = zbierz(p.zakres.prev), pusty = { szt: 0, netto: 0, zysk: 0, sku: 0 };
  const lista = [...new Set([...cur.keys(), ...prev.keys()])].map((g) => {
    const a = cur.get(g) || pusty, b = prev.get(g) || pusty;
    return { grupa: g, cur: { szt: a.szt, netto: a.netto, zysk: a.zysk || 0, sku: a.sku }, prev: { szt: b.szt, netto: b.netto, zysk: b.zysk || 0, sku: b.sku } };
  }).sort((a, b) => b.cur.netto - a.cur.netto);
  return { dzien: p.dzien, zakres: p.zakresNazwa, baza: p.baza, okresy: p.zakres, kanal: w.kanal, grupy: lista };
}

// --- produkty --------------------------------------------------------------------------------------------------
const lista = (ids) => ids.map(() => '?').join(',');

// Tempo sprzedaży (FS + zużycie w zestawach) z tabeli `tempa`, którą przelicza job (services/analiza-dane.js).
function tempa(ids) {
  const m = new Map(ids.map((id) => [id, { szt30: 0, szt180: 0, szt365: 0 }]));
  if (!ids.length) return m;
  for (const r of db.prepare(`SELECT tw_id, szt30, szt180, szt365 FROM tempa WHERE tw_id IN (${lista(ids)})`).all(...ids)) {
    m.set(r.tw_id, { szt30: r.szt30, szt180: r.szt180, szt365: r.szt365 });
  }
  return m;
}

// Repricer: oferty towaru (aktywne) z ostatnią obserwacją Buy Boxa + przypisana strategia. pricing.db pisze osobny
// proces — czytamy best-effort: brak bazy albo błąd = bez sekcji repricera, a nie błąd całego ekranu.
function repricer(ids) {
  const wynik = new Map();
  if (!ids.length) return wynik;
  try {
    const { db: pdb } = require('../pricing/db');
    const waluty = Object.fromEntries(KOLUMNY.map((k) => [k.klucz, k.waluta]));
    const oferty = pdb.prepare(`SELECT o.tw_id, o.platforma, o.rynek, o.auto, o.cena,
        (SELECT b.bb_nasz FROM obserwacje b WHERE b.oferta_id = o.id ORDER BY b.czas DESC LIMIT 1) bb
      FROM oferty o WHERE o.aktywna = 1 AND o.tw_id IN (${lista(ids)})`).all(...ids);
    for (const o of oferty) {
      const k = kluczKolumny(o.platforma, o.rynek);
      if (!waluty[k]) continue;
      const t = wynik.get(o.tw_id) || wynik.set(o.tw_id, { oferty: {}, strategia: null }).get(o.tw_id);
      const x = t.oferty[k] ||= { k, auto: false, bb: null, cena: o.cena, n: 0, waluta: waluty[k] };
      x.n += 1; x.auto = x.auto || !!o.auto; if (o.bb === 1 || x.bb == null) x.bb = o.bb;
    }
    for (const s of pdb.prepare(`SELECT st.tw_id, s.nazwa, s.aktywna, st.do FROM strategie_towarow st JOIN strategie s ON s.id = st.strategia_id
        WHERE st.tw_id IN (${lista(ids)})`).all(...ids)) {
      const t = wynik.get(s.tw_id) || wynik.set(s.tw_id, { oferty: {}, strategia: null }).get(s.tw_id);
      t.strategia = { nazwa: s.nazwa, aktywna: !!s.aktywna, do: s.do };
    }
  } catch (e) {
    console.error('[analiza] repricer:', e.message);
    return null;
  }
  return wynik;
}

// Repricer dla WSZYSTKICH towarów (Sprzedaż → Stan, kolumna „Repricer”, prośba usera 2026-11-28): przypisana strategia
// i ile aktywnych ofert ma włączony automat. Osobno od paczki stanu, bo automat przełącza się w każdej chwili, a paczkę
// wątek analiz liczy raz na godzinę. Na SRV samo GROUP BY po ~42 tys. ofert trwa ~175 ms — dlatego liczy to wątek
// analiz co minutę (services/analiza-stan.js odswiezRepricer), a API podaje gotowy wynik. Kanały spoza kolumn repricera
// pomijamy jak w repricer(); w wl/wyl są indeksy do `kanaly` (nazwy wprost dawały 818 kB). null = repricer niedostępny.
function repricerWszystkie() {
  try {
    const { db: pdb } = require('../pricing/db');
    const kanaly = KOLUMNY.map((k) => k.nazwa), idx = new Map(KOLUMNY.map((k, i) => [k.klucz, i]));
    const wynik = {};
    for (const o of pdb.prepare(`SELECT tw_id, platforma, rynek, COUNT(*) n, SUM(auto) a, SUM(konk_sledz IS NOT NULL) sc, MAX(konk_sledz) sl FROM oferty
        WHERE aktywna = 1 AND tw_id IS NOT NULL GROUP BY tw_id, platforma, rynek`).all()) {
      const k = kluczKolumny(o.platforma, o.rynek);
      if (!idx.has(k)) continue;
      const t = wynik[o.tw_id] ||= { n: 0, a: 0, wl: [], wyl: [] };
      t.n += o.n; t.a += o.a || 0;
      if (o.sc) { t.sc = (t.sc || 0) + o.sc; t.sl = o.sl; }   // ścisk: oferty śledzące sprzedawcę (Allegro PL)
      (o.a ? t.wl : t.wyl).push(idx.get(k));
    }
    for (const s of pdb.prepare(`SELECT st.tw_id, s.nazwa, s.aktywna, st.do FROM strategie_towarow st JOIN strategie s ON s.id = st.strategia_id`).all()) {
      (wynik[s.tw_id] ||= { n: 0, a: 0, wl: [], wyl: [] }).s = { nazwa: s.nazwa, aktywna: !!s.aktywna, do: s.do };
    }
    return { domyslna: require('../pricing/strategie').DOMYSLNA.nazwa, kanaly, towary: wynik };
  } catch (e) {
    console.error('[analiza] repricer (stan):', e.message);
    return null;
  }
}

// Stan dostępny ze zdjęcia: Razem − rezerwacje (zestaw: kompletów ze składników). Wiersze sprzed 2026-10-21 nie mają
// kolumny — wtedy Razem − rezerwacja K4 (rezerwacje poza K4 są rzadkie).
const dostepneZeStanu = (s) => (!s ? null : s.dostepne != null ? s.dostepne : Math.max(0, (s.razem || 0) - (s.rez_k4 || 0)));

// Ostatnie zdjęcie stanów każdego towaru.
function stanyTowarow(ids) {
  const m = new Map();
  if (!ids.length) return m;
  for (const s of db.prepare(`SELECT * FROM stany WHERE tw_id IN (${lista(ids)}) ORDER BY dzien DESC`).all(...ids)) if (!m.has(s.tw_id)) m.set(s.tw_id, s);
  return m;
}

// Karta towaru: kartoteka, stan, tempo, dni zapasu, flagi, repricer. t = { tw_id, szt, netto, zysk, kanaly }.
function uzupelnijTowary(lista_, { zRepricerem = true } = {}) {
  const ids = lista_.map((t) => t.tw_id);
  const dzis = dzisLokalnie();
  const towary = new Map(ids.length ? db.prepare(`SELECT * FROM towary WHERE tw_id IN (${lista(ids)})`).all(...ids).map((x) => [x.tw_id, x]) : []);
  const stany = stanyTowarow(ids), tp = tempa(ids), rep = zRepricerem ? repricer(ids) : null;
  const st = stanWczytania();
  const rok = !!(st.historia_od && st.historia_od <= am.dodajDni(dzis, -365));     // flagi z roku tylko przy pełnej historii
  return {
    rok,
    produkty: lista_.map((t) => {
      const k = towary.get(t.tw_id) || {}, s = stany.get(t.tw_id) || null, x = tp.get(t.tw_id);
      const stan = dostepneZeStanu(s);
      const flagi = s ? am.flagiTowaru({ stan, ...x, pierwszePrzyjecie: k.pierwsze_przyjecie, dzis })
        .filter((f) => rok || !['nadmiar', 'zalega'].includes(f)) : [];
      const r = rep ? rep.get(t.tw_id) : null;
      return {
        ...t, kanaly: (t.kanaly || []).sort((a, b) => b.netto - a.netto),
        symbol: k.symbol || null, nazwa: k.nazwa || null, grupa: k.grupa || null, zestaw: k.rodzaj === 8,
        stan: s ? { dostepne: stan, razem: s.razem, rez: s.rez ?? s.rez_k4, dzien: s.dzien, czas: s.czas } : null,
        szt30: x.szt30, dni_zapasu: stan != null ? am.dniZapasu(stan, x.szt30) : null, flagi,
        repricer: !zRepricerem || rep === null ? null : { oferty: Object.values(r?.oferty || {}), strategia: r?.strategia || null },
      };
    }),
  };
}

// Przegląd produktów = tylko sprzedaż z K4 (FS i ZK) — bez paragonów Sklepu z MAG (decyzja usera 2026-10-20).
// Sklep zostaje osobnym wierszem w tabeli kanałów („poza sumą”), ale nie miesza listy produktów.
function produkty(p, { sort = 'zysk', limit = 500, zRepricerem = true, kanal = '' } = {}) {
  const wk = warunekKanalu(kanal);
  const wiersze = db.prepare(`SELECT x.tw_id, z.kanal, SUM(x.szt) szt, SUM(x.netto + IFNULL(x.wysylka, 0) + IFNULL(x.doplata, 0)) netto, SUM(x.zysk) zysk,
      SUM(IFNULL(x.doplata, 0)) doplata, MAX(CASE WHEN z.zysk_zrodlo LIKE 'handlowa%' THEN 1 ELSE 0 END) handl
    FROM pozycje x JOIN zamowienia z ON z.id = x.zam_id
    WHERE z.${p.kol} BETWEEN ? AND ? AND ${p.warunek.replace('status', 'z.status')} AND z.status != 'paragon'${wk.sql}
    GROUP BY x.tw_id, z.kanal`).all(...p.zakres.cur, ...wk.args);
  const tw = new Map();
  for (const w of wiersze) {
    const t = tw.get(w.tw_id) || tw.set(w.tw_id, { tw_id: w.tw_id, szt: 0, netto: 0, zysk: 0, doplata: 0, kanaly: [] }).get(w.tw_id);
    t.szt += w.szt; t.netto += w.netto; t.zysk += w.zysk || 0; t.doplata += w.doplata || 0;
    t.kanaly.push({ k: w.kanal, szt: w.szt, netto: w.netto, zysk: w.zysk, handl: !!w.handl, doplata: w.doplata || 0 });
  }
  const wszystkie = [...tw.values()].sort((a, b) => b[sort] - a[sort]);
  const { rok, produkty: lista_ } = uzupelnijTowary(wszystkie.slice(0, limit), { zRepricerem });
  return { dzien: p.dzien, zakres: p.zakresNazwa, baza: p.baza, kanal: wk.kanal, razem: wszystkie.length, nazwy: NAZWY_KANALOW, historia_rok: rok, produkty: lista_ };
}

// Telefon → „Live” (decyzja usera 2026-10-24): ostatnie zamówienia po kolei, w kolejności ich wpływu — bez grupowania po
// produkcie. Kolejność = dzień i numer ZK (rośnie z każdym zamówieniem; FS bez ZK — dzień FS, na końcu dnia), po indeksie
// idx_zam_live (db/sprzedaz.js), więc odświeżanie co minutę nie sortuje 400 tys. zamówień w wątku Zebr. Bez paragonów
// Sklepu (przegląd = internet). przed — kursor „dzień|zk|fs” ostatniego pokazanego zamówienia (następna strona).
// co ile minut job dosypuje zamówienia — telefon podpisuje tym świeżość listy
const JOB_MIN = interwalMsZMinut(process.env.ANALIZA_INTERWAL_MIN, am.INTERWAL_JOBA_MIN, 'ANALIZA_INTERWAL_MIN') / 60_000;
const KLUCZ_LIVE = ['COALESCE(z.data_zk, z.data_fs, z.data_zam)', 'COALESCE(z.zk_id, 0)', 'COALESCE(z.fs_id, 0)'];
const KURSOR_RE = /^(\d{4}-\d{2}-\d{2})\|(\d+)\|(\d+)$/;
function live({ przed = null, limit = 40 } = {}) {
  const k = KURSOR_RE.exec(przed || '');
  const kursor = k ? [k[1], Number(k[2]), Number(k[3])] : null;
  // dzień <= kursora pozwala indeksowi zacząć od właściwego miejsca; krotka rozstrzyga w obrębie dnia
  const warunek = kursor ? `AND ${KLUCZ_LIVE[0]} <= ? AND (${KLUCZ_LIVE.join(', ')}) < (?, ?, ?)` : '';
  const zam = db.prepare(`SELECT z.id, z.numer, z.status, z.kanal, z.rynek, z.waluta, z.data_zam, z.godz_zam, z.data_zk, z.data_fs, z.pierwszy,
      z.szt, z.netto, z.wysylka_netto, z.doplata_netto, z.zysk, z.zysk_zrodlo, ${KLUCZ_LIVE[0]} k_dzien, ${KLUCZ_LIVE[1]} k_zk, ${KLUCZ_LIVE[2]} k_fs
    FROM zamowienia z WHERE z.status != 'paragon' ${warunek}
    ORDER BY ${KLUCZ_LIVE.map((x) => x + ' DESC').join(', ')} LIMIT ?`).all(...(kursor ? [kursor[0], ...kursor] : []), limit);
  const ids = zam.map((z) => z.id);
  const poz = new Map();
  if (ids.length) {
    for (const p of db.prepare(`SELECT p.zam_id, p.tw_id, p.szt, p.netto, p.wysylka, p.doplata, p.cena_wal, p.zysk, t.symbol, t.nazwa, t.rodzaj
        FROM pozycje p LEFT JOIN towary t ON t.tw_id = p.tw_id WHERE p.zam_id IN (${lista(ids)}) ORDER BY p.netto DESC`).all(...ids)) {
      (poz.get(p.zam_id) || poz.set(p.zam_id, []).get(p.zam_id)).push(p);
    }
  }
  // stan, zapas w dniach i flagi (kończy się / nowość / zalega; nadmiar wyłączony) — ta sama karta towaru co przegląd produktów
  const tow = new Map(uzupelnijTowary([...new Set([...poz.values()].flat().map((p) => p.tw_id))].map((tw_id) => ({ tw_id })), { zRepricerem: false })
    .produkty.map((t) => [t.tw_id, t]));
  const ost = zam[zam.length - 1];
  return {
    zamowienia: zam.map((z) => {
      const g = am.godzinaZamowienia(z);
      // wplyw — dzień w kolejności listy (dzień ZK); dzien — dzień zamówienia (Allegro z UUID bywa dzień wcześniej)
      return { id: z.id, numer: z.numer, status: z.status, kanal: z.kanal, kanal_nazwa: nazwaKanalu(z.kanal, z.rynek), waluta: z.waluta,
        wplyw: z.k_dzien, dzien: g.dzien, godz: g.godz, godz_zrodlo: g.zrodlo, szt: z.szt, netto: z.netto + (z.wysylka_netto || 0) + (z.doplata_netto || 0), zysk: z.zysk,
        doplata: z.doplata_netto || 0,
        zysk_handlowy: /^handlowa/.test(z.zysk_zrodlo || ''),
        // opłaty Allegro: 'billing' = rzeczywiste, 'czesc' = dostawa jeszcze szacowana (przychodzi 1–3 dni po zamówieniu)
        oplaty: /^billing_czesc/.test(z.zysk_zrodlo || '') ? 'czesc' : /^billing/.test(z.zysk_zrodlo || '') ? 'billing' : null,
        pozycje: (poz.get(z.id) || []).map((p) => ({ tw_id: p.tw_id, symbol: p.symbol, nazwa: p.nazwa, zestaw: p.rodzaj === 8, szt: p.szt,
          cena_wal: p.cena_wal, netto: p.netto + (p.wysylka || 0) + (p.doplata || 0), zysk: p.zysk, dostepne: tow.get(p.tw_id)?.stan?.dostepne ?? null,
          dni_zapasu: tow.get(p.tw_id)?.dni_zapasu ?? null, flagi: tow.get(p.tw_id)?.flagi || [] })) };
    }),
    kursor: zam.length === limit && ost ? `${ost.k_dzien}|${ost.k_zk}|${ost.k_fs}` : null,
    dane_z: meta.get('biezacy')?.wartosc || null, co_min: JOB_MIN,
  };
}

module.exports = { repricerWszystkie, BAZY, POZA_SUMA, parametry, warunekKanalu, grupy, stanWczytania, kanalyZakresu, sumaInternetu, podsumowanie, produkty, live, uzupelnijTowary, tempa, stanyTowarow,
  dostepneZeStanu };
