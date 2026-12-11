'use strict';

// Zwroty Allegro — przycisk „Zwróć pieniądze i wystaw KFS” (etap 2, desktop, biuro; 2026-12-08).
// Kolejność: zwrot wpłaty w Allegro → wnioski o zwrot prowizji → KFS w GT przez most. Pieniądze idą pierwsze, bo to
// obowiązek wobec klienta z terminem; KFS jest księgowością i może dogonić (przycisk „Ponów KFS”).
//
// Zabezpieczenia:
//  - ZWROTY_ALLEGRO_ZAPIS=1 w .env — bez tego tylko plan i podgląd (nic nie wychodzi do Allegro ani do GT),
//  - plan liczony od nowa z Allegro i GT przy każdym kliknięciu (zwroty-allegro-model.planObslugi), a klient
//    przysyła tylko kwotę, którą widział — inna = 409 (coś się zmieniło),
//  - podgląd KFS w Sferze PRZED zwrotem pieniędzy: KFS, która wyszłaby na inną kwotę niż zwrot (ceny FS ≠ cena
//    w zamówieniu, rabaty), zatrzymuje przycisk — tak nie oddamy pieniędzy za zwrot, którego nie da się zaksięgować,
//  - commandId zwrotu wyliczony z id zwrotu (Allegro przy powtórce oddaje ten sam zwrot) + jeden zwrot naraz,
//  - KFS z kluczem WMS-ZWROT:<id> w uwagach; przed wystawieniem szukamy go w GT (zgubiona odpowiedź mostu).

const db = require('../db/database');
const allegro = require('../pricing/allegro');
const gtBridge = require('./gt-bridge');
const gtSql = require('./gt-sql');
const audyt = require('./audyt');
const awarie = require('./awarie');
const M = require('./zwroty-allegro-model');
const Z = require('./zwroty-allegro');
const wozki = require('./wozki');

const zapisWlaczony = () => process.env.ZWROTY_ALLEGRO_ZAPIS === '1';
const wToku = new Set();

class BladAkcji extends Error {
  constructor(komunikat, status = 409, dane = {}) { super(komunikat); this.status = status; this.wms = true; this.dane = dane; }
}

const wiersz = (zwrotId) => db.prepare('SELECT * FROM zwroty_allegro WHERE zwrot_id = ?').get(String(zwrotId)) || null;
function zmien(zwrotId, pola) {
  const klucze = Object.keys(pola);
  db.prepare(`UPDATE zwroty_allegro SET ${klucze.map((k) => `${k} = @${k}`).join(', ')}, zmieniono = CURRENT_TIMESTAMP WHERE zwrot_id = @zwrot_id`)
    .run({ ...pola, zwrot_id: String(zwrotId) });
}

// Skrót do listy / karty: co WMS już zrobił przy tym zwrocie.
function opisAkcji(w) {
  if (!w) return null;
  const decyzje = w.decyzje_json ? JSON.parse(w.decyzje_json) : {};
  // Towar zamieniony na wariant U/P albo wysłany na K4R nie idzie na wózek (services/zwroty-allegro-decyzje.js).
  const towary = (w.towary_json ? JSON.parse(w.towary_json) : []).filter((t) => decyzje[t.tw_id]?.status !== 'ok');
  // Na wózku = KAŻDY towar zwrotu leży na wózku w obiegu (prawda z pozycje_wozka, nie własna flaga). Gdy coś
  // już na nim jest, pokazujemy który; przycisk „Odłóż” znika dopiero, gdy leży wszystko.
  // Pozycje wózka = towary z PZ zwrotu + składniki zestawów rozmontowanych z karty (leżą pod numerem PW rozmontowania).
  const wozekPozycje = [
    ...(w.pz_numer ? towary.map((t) => ({ tw_id: t.tw_id, dok: w.pz_numer })) : []),
    ...Object.values(decyzje).filter((d) => d.rodzaj === 'ROZM' && d.status === 'ok' && d.pw)
      .flatMap((d) => (d.skladniki || []).map((s) => ({ tw_id: s.tw_id, dok: d.pw }))),
  ];
  const naWozkach = wozekPozycje.map((p) => wozki.wozekPozycji(p.tw_id, p.dok));
  const aktywny = wozki.aktywnyWozek();
  return {
    refund_status: w.refund_status, refund_blad: w.refund_blad, kwota: w.kwota, waluta: w.waluta,
    kfs_status: w.kfs_status, kfs_numer: w.kfs_numer, kfs_blad: w.kfs_blad, pz_numer: w.pz_numer || null,
    towary: towary.map((t) => t.tw_id), decyzje,
    // co „Odłóż na wózek” wysyła: [{tw_id, dok}] bez tego, co już leży na wózku (zestaw przed rozmontowaniem front odsiewa)
    wozek_pozycje: wozekPozycje.filter((p, i) => !naWozkach[i]),
    claims: w.claims_json ? JSON.parse(w.claims_json) : [], kto: w.kto, utworzono: w.utworzono,
    brakuje: w.brakuje_json ? JSON.parse(w.brakuje_json) : [],   // zwrot częściowy: czego nie było w paczce
    wozek: naWozkach.find(Boolean) || null,
    na_wozku: naWozkach.length > 0 && naWozkach.every(Boolean),
    // dokąd pójdzie „Odłóż”: aktywny otwarty wózek albo nowy z najniższym wolnym numerem (POST /api/zwroty/wozki)
    wozek_cel: aktywny ? { id: aktywny.id, numer: aktywny.numer, nowy: false } : { id: null, numer: wozki.wolnyNumer(), nowy: true },
  };
}

// KFS z naszym kluczem (zgubiona odpowiedź mostu) i wszystkie korekty do tej FS (ktoś zrobił ręcznie).
async function kfsWGt(zwrotId, fsId) {
  const q = async (t, p) => (await gtSql.query(t, p)).recordset;
  const [nasze, doFs] = await Promise.all([
    q(`SELECT TOP 3 dok_Id id, dok_NrPelny numer FROM dok__Dokument WHERE dok_Typ = 6 AND dok_DataWyst >= DATEADD(day, -60, GETDATE())
       AND dok_Uwagi LIKE @k`, { k: `%${M.kluczKfs(zwrotId)}%` }),
    fsId ? q('SELECT dok_Id id, dok_NrPelny numer, dok_Uwagi uwagi FROM dok__Dokument WHERE dok_Typ = 6 AND dok_DoDokId = @fs', { fs: Number(fsId) }) : [],
  ]);
  return { nasze, doFs };
}

// PZ, którą Subiekt zrobił do naszej KFS (zwrot towaru na K4) — po niej pozycja wchodzi na wózek.
// Naszą KFS znajdujemy po kluczu WMS-ZWROT w uwagach; KFS wystawioną ręcznie (tryb „tylko zwrot”) — po jej dok_Id.
// Zwraca { id, numer } albo null.
async function pzDoKfs(zwrotId, kfsId = null) {
  const r = (await gtSql.query(`SELECT TOP 1 pz.dok_Id id, pz.dok_NrPelny numer FROM dok__Dokument k
    JOIN dok__Dokument pz ON pz.dok_DoDokId = k.dok_Id AND pz.dok_Typ = 10
    WHERE k.dok_Typ = 6 AND ${kfsId ? 'k.dok_Id = @kfs' : 'k.dok_DataWyst >= DATEADD(day, -60, GETDATE()) AND k.dok_Uwagi LIKE @k'}
    ORDER BY pz.dok_Id DESC`, kfsId ? { kfs: Number(kfsId) } : { k: `%${M.kluczKfs(zwrotId)}%` })).recordset;
  return r[0] ? { id: r[0].id, numer: String(r[0].numer).trim() } : null;
}
// Pola wiersza z PZ (pad zapytania = puste, „Odłóż” poczeka na następne otwarcie karty).
const polaPz = async (zwrotId, kfsId = null) => {
  const pz = await pzDoKfs(zwrotId, kfsId).catch(() => null);
  return { pz_numer: pz?.numer || null, pz_id: pz?.id || null };
};

// Plan + podgląd KFS w Sferze. Bez zapisu — woła go i ekran (okno potwierdzenia), i obsluz() przed zwrotem.
async function przygotuj(konto, zwrotId, { zDostawa = false, ilosci = null } = {}) {
  const zwrot = await Z.zwrotPoId(konto, zwrotId);
  const karta = await Z.karta(konto, zwrot);
  const plan = M.planObslugi(karta, { zDostawa, ilosci });
  let podglad = null;
  // Tryb „tylko zwrot”: KFS już jest (ręczna), więc ani mostu, ani podglądu Sfery nie potrzebujemy.
  if (plan.mozna && (plan.tryb === 'tylko_zwrot' || (plan.tryb === 'tylko_prowizja' && !plan.kfs))) {
    return { karta, plan, podglad: { istniejaca: plan.kfs_istniejaca }, akcja: opisAkcji(wiersz(zwrotId)), zapis_wlaczony: zapisWlaczony() };
  }
  if (plan.mozna && !(await gtBridge.obsluguje('kfs'))) {
    plan.mozna = false;
    plan.powody = ['Most GT nie umie jeszcze KFS — potrzebna nowa wersja mostu.'];
  }
  if (plan.mozna) {
    const odp = await gtBridge.wystawKfs({ ...plan.kfs, uwagi: 'podglad', podglad: true });
    if (!odp.ok) {
      plan.mozna = false;
      plan.powody = [`Podgląd KFS w Subiekcie: ${odp.dane?.blad || odp.blad || `HTTP ${odp.status}`}`];
    } else {
      const n = odp.dane?.naglowek || {};
      const brutto = Math.abs(Number(n.wartosc_brutto));
      podglad = { wartosc_brutto: Number.isFinite(brutto) ? brutto : null, do_dokumentu: n.do_dokumentu || null, waluta: n.waluta || null };
      if (!Number.isFinite(brutto) || Math.abs(brutto - plan.kwota) > 0.01) {
        plan.mozna = false;
        plan.powody = [`KFS wyszłaby na ${Number.isFinite(brutto) ? brutto.toFixed(2) : '?'} ${plan.waluta}, a ${plan.tryb === 'tylko_prowizja' ? 'wartość zamówienia' : 'zwrot wpłaty'} na ${plan.kwota.toFixed(2)} — `
          + 'ceny na FS różnią się od zamówienia. Do ręcznej obsługi.'];
      }
    }
  }
  return { karta, plan, podglad, akcja: opisAkcji(wiersz(zwrotId)), zapis_wlaczony: zapisWlaczony() };
}

// Wystawia KFS z zapisanego planu (wiersz.kfs_json). Wspólne dla obsluz() i „Ponów KFS”.
async function wystawKfs(w, kto) {
  const zgt = await kfsWGt(w.zwrot_id, w.fs_id);
  if (zgt.nasze.length) {
    zmien(w.zwrot_id, { kfs_status: 'ok', kfs_numer: zgt.nasze[0].numer, kfs_blad: null, ...(await polaPz(w.zwrot_id)) });
    return { numer: zgt.nasze[0].numer, juz_byla: true };
  }
  if (zgt.doFs.length) {
    const tekst = `Na FS jest już korekta ${zgt.doFs.map((k) => k.numer).join(', ')} — KFS nie wystawiona, sprawdź w Subiekcie.`;
    zmien(w.zwrot_id, { kfs_status: 'do_sprawdzenia', kfs_blad: tekst });
    throw new BladAkcji(tekst, 409);
  }
  const plan = JSON.parse(w.kfs_json);
  const uwagi = M.uwagiKfs({ platnoscId: w.platnosc_id, zwrotId: w.zwrot_id, numer: w.numer, kto, kiedy: new Date().toISOString().slice(0, 16).replace('T', ' ') });
  const odp = await gtBridge.wystawKfs({ ...plan, uwagi, podglad: false });
  if (odp.ok && odp.dane?.numer) {
    zmien(w.zwrot_id, { kfs_status: 'ok', kfs_numer: odp.dane.numer, kfs_blad: null, ...(await polaPz(w.zwrot_id)) });
    audyt.zapisz({ uzytkownik: kto, akcja: 'zwrot_allegro_kfs', wynik: 'ok', dok_gt_numer: odp.dane.numer,
      szczegoly: { zwrot: w.numer, zwrot_id: w.zwrot_id, fs: w.fs_numer, kwota: w.kwota } });
    return { numer: odp.dane.numer };
  }
  // Brak odpowiedzi mostu — KFS mogła powstać: sprawdzamy po kluczu, zamiast zgadywać.
  if (odp.status === 0) {
    const po = await kfsWGt(w.zwrot_id, null).catch(() => ({ nasze: [] }));
    if (po.nasze.length) {
      zmien(w.zwrot_id, { kfs_status: 'ok', kfs_numer: po.nasze[0].numer, kfs_blad: null, ...(await polaPz(w.zwrot_id)) });
      return { numer: po.nasze[0].numer };
    }
  }
  const blad = odp.dane?.blad || odp.blad || `HTTP ${odp.status}`;
  zmien(w.zwrot_id, { kfs_status: 'blad', kfs_blad: blad });
  audyt.zapisz({ uzytkownik: kto, akcja: 'zwrot_allegro_kfs', wynik: 'blad', szczegoly: { zwrot: w.numer, zwrot_id: w.zwrot_id, blad } });
  awarie.blad('zwroty-allegro', `KFS do zwrotu ${w.numer} nie powstała: ${blad}`, { zwrot_id: w.zwrot_id });
  throw new BladAkcji(`Pieniądze zwrócone, ale KFS nie powstała: ${blad}. Użyj „Ponów KFS”.`, 502);
}

// Wnioski o zwrot prowizji — każdy osobno, błąd jednego nie zatrzymuje reszty.
async function zlozWnioski(konto, lista) {
  const claims = [];
  for (const c of lista || []) {
    try {
      const r = (await allegro.zapytanie(konto, '/order/refund-claims', { metoda: 'POST', body: c, proby: 1, timeoutMs: 20_000 })).j;
      claims.push({ line_item: c.lineItem.id, ok: true, id: r?.id || null, status: r?.status || null });
    } catch (e) {
      claims.push({ line_item: c.lineItem.id, ok: false, blad: e.message });
    }
  }
  return claims;
}

// Główny przycisk. oczekiwanaKwota = kwota z okna potwierdzenia (inna niż z planu = 409).
async function obsluz(konto, zwrotId, { zDostawa = false, ilosci = null, oczekiwanaKwota, kto }) {
  if (!zapisWlaczony()) throw new BladAkcji('Zapis zwrotów jest wyłączony (ZWROTY_ALLEGRO_ZAPIS).', 503);
  const id = String(zwrotId);
  if (wToku.has(id)) throw new BladAkcji('Ten zwrot jest właśnie obsługiwany — poczekaj chwilę.');
  wToku.add(id);
  try {
    const istn = wiersz(id);
    if (istn && istn.refund_id) throw new BladAkcji('Ten zwrot WMS już obsłużył — zwrot wpłaty jest w Allegro.');
    const { karta, plan } = await przygotuj(konto, id, { zDostawa, ilosci });
    if (!plan.mozna) throw new BladAkcji(plan.powody.join(' '), 409, { powody: plan.powody });
    if (!(Math.abs(Number(oczekiwanaKwota) - plan.kwota) < 0.005)) {
      throw new BladAkcji(`Kwota zmieniła się od podglądu (${Number(oczekiwanaKwota).toFixed(2)} → ${plan.kwota.toFixed(2)}). Otwórz zwrot jeszcze raz.`);
    }

    const pola = {
      zwrot_id: id, konto, numer: karta.numer, zamowienie_id: karta.zamowienie_id, platnosc_id: karta.platnosc?.id || null,
      fs_id: karta.fs?.id || null, fs_numer: karta.fs?.numer || null, kwota: plan.kwota, waluta: plan.waluta, z_dostawa: plan.dostawa > 0 ? 1 : 0,
      kfs_json: plan.kfs ? JSON.stringify(plan.kfs) : null, kto,
      towary_json: JSON.stringify((plan.pozycje || karta.pozycje).filter((p) => p.fs).map((p) => ({ tw_id: p.fs.tw_id, symbol: p.fs.symbol, ilosc: p.ilosc }))),
      brakuje_json: plan.brakuje?.length ? JSON.stringify(plan.brakuje) : null,
    };
    db.prepare(`INSERT INTO zwroty_allegro (zwrot_id, konto, numer, zamowienie_id, platnosc_id, fs_id, fs_numer, kwota, waluta, z_dostawa, kfs_json, towary_json, kto, refund_status, brakuje_json)
      VALUES (@zwrot_id, @konto, @numer, @zamowienie_id, @platnosc_id, @fs_id, @fs_numer, @kwota, @waluta, @z_dostawa, @kfs_json, @towary_json, @kto, 'start', @brakuje_json)
      ON CONFLICT (zwrot_id) DO UPDATE SET kwota = excluded.kwota, z_dostawa = excluded.z_dostawa, kfs_json = excluded.kfs_json,
        towary_json = excluded.towary_json, brakuje_json = excluded.brakuje_json, kto = excluded.kto, refund_status = 'start', refund_blad = NULL, zmieniono = CURRENT_TIMESTAMP`).run(pola);
    const wpis = { uzytkownik: kto, akcja: 'zwrot_allegro', szczegoly: { zwrot: karta.numer, zwrot_id: id, konto, kwota: plan.kwota, waluta: plan.waluta, dostawa: plan.dostawa, fs: karta.fs?.numer || null,
      ...(plan.kfs_istniejaca ? { tryb: 'tylko_zwrot', kfs: plan.kfs_istniejaca.numer } : {}),
      ...(plan.brakuje?.length ? { brakuje: plan.brakuje.map((b) => `${b.symbol} ${b.przyszlo}/${b.zgloszono}`) } : {}) } };
    audyt.zapisz({ ...wpis, wynik: 'start' });

    // Pobranie nieodebrane: nic nie zwracamy. Brakujące wnioski o prowizję, potem KFS (całe zamówienie, karta z FS)
    // albo — gdy biuro już ją wystawiło — istniejąca KFS jako nasza (PZ, wózek). Błąd wniosku nie zatrzymuje KFS.
    if (plan.tryb === 'tylko_prowizja') {
      zmien(id, { refund_status: 'nie_dotyczy', refund_blad: null });
      const claims = await zlozWnioski(konto, plan.claims);
      zmien(id, { claims_json: JSON.stringify(claims) });
      const ok = claims.filter((c) => c.ok).length;
      audyt.zapisz({ ...wpis, wynik: ok === claims.length ? 'ok' : 'blad', szczegoly: { ...wpis.szczegoly, tryb: 'tylko_prowizja', claims } });
      const uwagi = [];
      if (ok < claims.length) uwagi.push(`Wnioski o prowizję: ${ok} z ${claims.length} przyjęte — reszta do złożenia ręcznie w Sales Center.`);
      let kfs = null;
      if (plan.kfs) {
        try { kfs = await wystawKfs(wiersz(id), kto); } catch (e) { uwagi.push(e.message.replace('Pieniądze zwrócone, ale ', '')); }
      } else if (plan.kfs_istniejaca) {
        const k = plan.kfs_istniejaca;
        zmien(id, { kfs_status: 'ok', kfs_numer: k.numer, kfs_blad: null, ...(await polaPz(id, k.id)) });
        kfs = { numer: k.numer, juz_byla: true };
      }
      if (!ok && !kfs) throw new BladAkcji(uwagi.join(' ') || 'Nic nie zostało zrobione.', 502, { claims });
      return { refund: null, claims, kfs, uwaga: uwagi.join(' ') || null, akcja: opisAkcji(wiersz(id)) };
    }

    // 1. Zwrot wpłaty
    let refund;
    try {
      refund = (await allegro.zapytanie(konto, '/payments/refunds', {
        metoda: 'POST', body: { ...plan.refund, commandId: M.commandIdZwrotu(id) }, proby: 2, timeoutMs: 30_000,
      })).j;
    } catch (e) {
      zmien(id, { refund_status: 'blad', refund_blad: e.message });
      audyt.zapisz({ ...wpis, wynik: 'blad', szczegoly: { ...wpis.szczegoly, blad: e.message } });
      throw new BladAkcji(`Allegro nie przyjęło zwrotu wpłaty: ${e.message}`, 502);
    }
    if (!refund?.id || ['CANCELED', 'VALIDATE_FAILED'].includes(refund.status)) {
      const blad = `zwrot ${refund?.status || 'bez id'}`;
      zmien(id, { refund_status: refund?.status || 'blad', refund_id: refund?.id || null, refund_blad: blad });
      throw new BladAkcji(`Allegro nie zrobiło zwrotu wpłaty (${blad}).`, 502);
    }
    zmien(id, { refund_id: refund.id, refund_status: refund.status, refund_blad: null });
    audyt.zapisz({ ...wpis, wynik: 'zwrot_wplaty', szczegoly: { ...wpis.szczegoly, refund_id: refund.id, status: refund.status, kwota_allegro: refund.totalValue?.amount } });

    // 2. Wnioski o zwrot prowizji (biuro składało je dotąd ręcznie przy każdym zwrocie). Błąd nie zatrzymuje KFS.
    const claims = await zlozWnioski(konto, plan.claims);
    zmien(id, { claims_json: JSON.stringify(claims) });

    // 3. KFS — tylko gdy Allegro oddało dokładnie tyle, ile wynika z planu.
    const kwotaAllegro = Number(refund.totalValue?.amount);
    if (plan.kfs_istniejaca) {
      // KFS wystawiło biuro wcześniej — zapisujemy ją jako naszą (po niej PZ, wózek i decyzje U/P/K4R).
      const k = plan.kfs_istniejaca;
      const rozne = Number.isFinite(kwotaAllegro) && Math.abs(kwotaAllegro - plan.kwota) > 0.01;
      const tekst = rozne ? `Allegro zwróciło ${kwotaAllegro.toFixed(2)}, a ${k.numer} jest na ${k.wartosc.toFixed(2)} — sprawdź korektę w Subiekcie.` : null;
      zmien(id, { kfs_status: rozne ? 'do_sprawdzenia' : 'ok', kfs_numer: k.numer, kfs_blad: tekst, ...(await polaPz(id, k.id)) });
      return { refund: { id: refund.id, status: refund.status, kwota: kwotaAllegro }, claims, kfs: { numer: k.numer, juz_byla: true }, uwaga: tekst, akcja: opisAkcji(wiersz(id)) };
    }
    if (Number.isFinite(kwotaAllegro) && Math.abs(kwotaAllegro - plan.kwota) > 0.01) {
      const tekst = `Allegro zwróciło ${kwotaAllegro.toFixed(2)}, plan był ${plan.kwota.toFixed(2)} — KFS do wystawienia ręcznie.`;
      zmien(id, { kfs_status: 'do_sprawdzenia', kfs_blad: tekst });
      return { refund: { id: refund.id, status: refund.status, kwota: kwotaAllegro }, claims, kfs: null, uwaga: tekst };
    }
    let kfs = null; let uwaga = null;
    try { kfs = await wystawKfs(wiersz(id), kto); } catch (e) { uwaga = e.message; }
    return { refund: { id: refund.id, status: refund.status, kwota: kwotaAllegro }, claims, kfs, uwaga, akcja: opisAkcji(wiersz(id)) };
  } finally {
    wToku.delete(id);
  }
}

// „Ponów KFS” — gdy pieniądze już poszły, a KFS nie powstała (most leżał, Sfera odmówiła).
async function ponowKfs(zwrotId, kto) {
  if (!zapisWlaczony()) throw new BladAkcji('Zapis zwrotów jest wyłączony (ZWROTY_ALLEGRO_ZAPIS).', 503);
  const id = String(zwrotId);
  const w = wiersz(id);
  if (!w || !(w.refund_id || w.refund_status === 'nie_dotyczy')) throw new BladAkcji('WMS nie robił zwrotu wpłaty przy tym zwrocie.');
  if (w.kfs_status === 'ok') throw new BladAkcji(`KFS już jest: ${w.kfs_numer}.`);
  if (wToku.has(id)) throw new BladAkcji('Ten zwrot jest właśnie obsługiwany — poczekaj chwilę.');
  wToku.add(id);
  try { return await wystawKfs(w, kto); } finally { wToku.delete(id); }
}

module.exports = { przygotuj, obsluz, ponowKfs, wiersz, opisAkcji, pzDoKfs, BladAkcji };
