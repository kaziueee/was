'use strict';

// Przerzuty K4 -> sklep (MAG): zamowienia sklepu, zbiorka na Zebrze i wysylka MM.
//
// Do sklepu jedzie WYLACZNIE MM K4 -> MAG, a zbiera sie TYLKO z K4 (decyzja usera 2026-12-04).
// Towar z palet K4G nie jest czescia tego procesu: czego brakuje na K4, pokazuje sie jako
// zapotrzebowanie (kanal "Sklep") na liscie Uzupelnien K4 (services/uzupelnienia.js) - magazynier
// zwozi go zwyklym MM K4G -> K4, a potem zbiera z K4 jak kazdy inny towar.
// Czysta logika w services/przerzuty-model.js; tu SQLite, GT i kolejka ruchow.
//
// ZAMOWIENIE NICZEGO NIE REZERWUJE (decyzja usera 2026-12-03). Ani w GT (zadnego ZK - sklep
// i internet sprzedaja z tego samego K4), ani w WMS. Co pojedzie do sklepu, rozstrzyga:
//   1. pobranie na Zebrze - magazynier mowi SKAD wzial (polka WMS / strefa z dokumentem / pula)
//      i ILE; walidowane od razu wzgledem aktualnych zrodel (UX - szybki feedback),
//   2. wysylka - te same reguly jeszcze raz, dla WSZYSTKICH pobran naraz, bo od pobrania mogla
//      minac godzina, a towar w tym czasie sprzedal sie w internecie (zasada 5: backend).
// Dopiero przy wysylce powstaja ruchy MM - po jednym na pobranie, w zwyklej kolejce ruchow
// (services/ruchy-gt.js): ponawianie, limit odmow Sfery, wykrywanie duplikatow dzialaja tak samo
// jak dla MM z ekranu Ruch. Numer przerzutu idzie do Uwag dokumentu ("Przerzut #12 do MAG").
//
// Zrodla pobrania (zrodlaTowaru):
//   lok  - wiersz WMS na K4 (polka). MM z lokalizacji: ta sama regula stanow co /ruchy/mm
//          (K4 zostaje z 0 - dom SKU przezywa stan 0),
//   pula - stan GT bez miejsca w WMS. Na K4 rozbity na dokumenty (strefa dostaw / zwrotow /
//          przywozka / PW - rozbijStanK4) i reszte "do sprawdzenia"; MM z dokumentem jest nim
//          podpisany (zrodlo_dok_id), wiec kubelek strefy maleje jak przy rozlozeniu (inaczej
//          po wydaniu nowosci do sklepu ekran dalej podpowiadalby "Rozloz N" - incydent MM 1941).
//          Bez dokumentu wolno wziac najwyzej `reszte` (ta sama zasada co POST /ruchy/rozloz).

const db = require('../db/database');
const { query } = require('./gt-sql');
const gtProdukty = require('./gt-produkty');
const gtDokumenty = require('./gt-dokumenty');
const { wykonajRuchGT } = require('./ruchy-gt');
const audyt = require('./audyt');
const awarie = require('./awarie');
const { MAGAZYNY_SKLEPY } = require('../config/magazyny');
const { bezAdnotacjiStref } = require('./adnotacja-stref');
const M = require('./przerzuty-model');

const RODZAJ_OPIS = {
  dostawa: 'strefa dostaw',
  zwrot: 'strefa zwrotów',
  przywozka: 'przywózka',
  przyjecie_wewn: 'przyjęcie wewn. (PW)',
};

class BladPrzerzutu extends Error {
  constructor(kod, komunikat, dane) { super(komunikat); this.kod = kod; this.dane = dane; }
}
const blad = (kod, komunikat, dane) => new BladPrzerzutu(kod, komunikat, dane);

// --- zrodla ---

function wierszeWms(twId) {
  return db.prepare(`
    SELECT s.id AS stan_id, s.lokalizacja_id AS lok_id, s.ilosc, l.kod, l.magazyn
    FROM stany_lokalizacji s JOIN lokalizacje l ON l.id = s.lokalizacja_id
    WHERE s.artykul_gt_id = ? AND l.magazyn = 'K4'
  `).all(String(twId));
}

// Pola lokalizacyjne GT (tekst czlowieka) - podpowiedz "gdzie szukac", gdy WMS nie zna miejsca.
async function polaGt(twIds) {
  const ids = [...new Set(twIds.map(Number).filter(Number.isInteger))];
  if (!ids.length) return new Map();
  try {
    const par = {};
    const lista = ids.map((id, i) => { par[`t${i}`] = id; return `@t${i}`; }).join(',');
    const r = await query(`SELECT tw_Id, tw_Pole1 FROM tw__Towar WHERE tw_Id IN (${lista})`, par);
    // tw_Pole1 bez dopisku stref (+StD20) - to podpowiedz adresu, nie licznik strefy
    return new Map(r.recordset.map((w) => [String(w.tw_Id), {
      k4: bezAdnotacjiStref(String(w.tw_Pole1 || '')).trim() || null,
    }]));
  } catch { return new Map(); }
}

// Wszystkie miejsca na K4, z ktorych da sie dzis wziac towar do sklepu. GT niedostepne = wyjatek
// (503 w trasie) - bez stanu GT nie wiemy, ile wolno wydac (zasada 6). K4G tylko informacyjnie
// (`k4g` = dostepne na paletach): stamtad sie nie zbiera, towar musi najpierw zjechac w Uzupelnieniach.
async function zrodlaTowaru(twId) {
  const id = String(twId);
  const stany = (await gtProdukty.pobierzStanyGt([id])).get(id);
  const stanK4 = Number(stany?.K4?.ilosc) || 0;
  const dostepne = { K4: Math.max(stanK4 - (Number(stany?.K4?.rezerwacja) || 0), 0) };
  const k4g = Math.max((Number(stany?.K4G?.ilosc) || 0) - (Number(stany?.K4G?.rezerwacja) || 0), 0);
  const wms = wierszeWms(id);
  const zrodla = [];

  for (const w of wms.filter((x) => x.ilosc > 0)) {
    zrodla.push({ klucz: `lok:${w.lok_id}`, typ: 'lok', magazyn: 'K4', lok_id: w.lok_id, kod: w.kod,
      ilosc: w.ilosc, etykieta: `K4 ${w.kod}` });
  }
  let rozb = null;
  try {
    const dok = (await gtDokumenty.pobierzDostawyK4([id])).get(id) || [];
    const sumaWms = wms.reduce((s, w) => s + Math.max(w.ilosc, 0), 0);
    rozb = gtDokumenty.rozbijStanK4(stanK4, sumaWms, dok, { artykul_gt_id: id, magazyn: 'K4' });
  } catch (e) {
    awarie.blad('przerzuty', `rozbicie K4 ${id}: ${e.message}`);
  }
  if (rozb) {
    for (const d of rozb.wszystkie.filter((x) => x.ilosc > 0)) {
      const nr = d.fz_nr || d.pz_nr;
      zrodla.push({ klucz: `dok:${d.dok_id ?? d.pz_nr}`, typ: 'pula', magazyn: 'K4', zrodlo_dok: d.pz_nr,
        zrodlo_dok_id: d.dok_id ?? null, rodzaj: d.rodzaj, ilosc: d.ilosc,
        etykieta: `K4 ${RODZAJ_OPIS[d.rodzaj] || d.rodzaj} · ${nr}` });
    }
    if (rozb.reszta > 0) {
      zrodla.push({ klucz: 'pula:K4', typ: 'pula', magazyn: 'K4', rodzaj: 'nieprzypisane', ilosc: rozb.reszta,
        etykieta: 'K4 — bez miejsca w WMS' });
    }
  }
  return { zrodla, dostepne, stan: { K4: stanK4 }, k4g };
}

// Ile sztuk chca otwarte zamowienia sklepu (Map<tw_Id, szt>) - dla listy Uzupelnien K4. Liczy
// sie cala zamowiona ilosc, takze juz pobrana na wozek: dopoki MM nie poszlo, GT dalej widzi
// te sztuki na K4. Pozycja oznaczona "brak" chce juz tylko tego, co zdazono pobrac.
function zapotrzebowanieSklepu() {
  const w = db.prepare(`
    SELECT p.artykul_gt_id AS tw,
      SUM(CASE WHEN p.brak THEN COALESCE(b.szt, 0) ELSE MAX(p.ilosc, COALESCE(b.szt, 0)) END) AS szt
    FROM przerzuty_pozycje p
    JOIN przerzuty z ON z.id = p.przerzut_id
    LEFT JOIN (SELECT pozycja_id, SUM(ilosc) AS szt FROM przerzuty_pobrania GROUP BY pozycja_id) b ON b.pozycja_id = p.id
    WHERE z.status IN (${M.OTWARTE.map(() => '?').join(', ')})
    GROUP BY p.artykul_gt_id`).all(...M.OTWARTE);
  return new Map(w.filter((r) => r.szt > 0).map((r) => [String(r.tw), r.szt]));
}

// --- zamowienia (strona sklepu) ---

function naglowek(id) {
  return db.prepare('SELECT * FROM przerzuty WHERE id = ?').get(Number(id));
}

async function utworz({ pozycje, uwagi, mag_cel = 'MAG', kto }) {
  const cel = String(mag_cel || 'MAG').toUpperCase();
  if (!MAGAZYNY_SKLEPY.includes(cel)) throw blad(400, `Magazyn docelowy musi być jednym z: ${MAGAZYNY_SKLEPY.join(', ')}`);
  if (!Array.isArray(pozycje) || !pozycje.length) throw blad(400, 'Zamówienie jest puste');
  if (pozycje.length > 500) throw blad(400, 'Najwyżej 500 pozycji w jednym zamówieniu');
  const sumy = new Map();
  for (const p of pozycje) {
    const tw = Number(p?.tw_id);
    const ilo = Number(p?.ilosc);
    if (!Number.isInteger(tw) || tw <= 0) throw blad(400, 'Pozycja bez poprawnego tw_id');
    if (!Number.isInteger(ilo) || ilo <= 0 || ilo > 10000) throw blad(400, `Ilość musi być liczbą całkowitą 1–10000 (${p.ilosc})`);
    sumy.set(tw, (sumy.get(tw) || 0) + ilo);
  }
  // Tozsamosc i rodzaj z GT (master kartoteki) - symbol/nazwa od klienta nic nie znacza.
  const ids = [...sumy.keys()];
  const par = {};
  const lista = ids.map((id, i) => { par[`t${i}`] = id; return `@t${i}`; }).join(',');
  let towary;
  try {
    towary = (await query(`SELECT tw_Id, tw_Symbol, tw_Nazwa, tw_PodstKodKresk, tw_Rodzaj FROM tw__Towar WHERE tw_Id IN (${lista})`, par)).recordset;
  } catch (e) {
    throw blad(503, 'Subiekt nie odpowiada — nie da się sprawdzić towarów. Spróbuj za chwilę.');
  }
  const mapa = new Map(towary.map((t) => [Number(t.tw_Id), t]));
  for (const id of ids) {
    const t = mapa.get(id);
    if (!t) throw blad(400, `Towaru ${id} nie ma w Subiekcie`);
    if (Number(t.tw_Rodzaj) !== 1) throw blad(409, `${String(t.tw_Symbol).trim()} to zestaw albo usługa — do sklepu zamów jego składniki`);
  }
  db.exec('BEGIN');
  let id;
  try {
    id = Number(db.prepare('INSERT INTO przerzuty (mag_cel, uwagi, utworzyl) VALUES (?, ?, ?)')
      .run(cel, uwagi ? String(uwagi).slice(0, 500) : null, kto ?? null).lastInsertRowid);
    const ins = db.prepare('INSERT INTO przerzuty_pozycje (przerzut_id, artykul_gt_id, symbol, nazwa, ean, ilosc) VALUES (?, ?, ?, ?, ?, ?)');
    for (const [tw, ilo] of sumy) {
      const t = mapa.get(tw);
      ins.run(id, String(tw), String(t.tw_Symbol || '').trim(), String(t.tw_Nazwa || '').trim(), String(t.tw_PodstKodKresk || '').trim() || null, ilo);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  // miniatury dla Zebry - lista zbiorki ma je miec od pierwszego otwarcia
  try { require('./zdjecia').rozgrzej(ids.map((tw) => String(mapa.get(tw).tw_Symbol || '').trim())); } catch { /* podglad */ }
  audyt.zapisz({ uzytkownik: kto, akcja: 'przerzut_zamowienie', magazyn: cel, ilosc: [...sumy.values()].reduce((a, b) => a + b, 0),
    lokalizacja: `K4 → ${cel}`, przed: { przerzut: id, pozycji: sumy.size } });
  return id;
}

// „Usuń” zamówienie (status anulowane, audyt zostaje). Nowe - od ręki; w zbiórce - tylko z tezWZbiorce
// (ktoś potwierdził, że pobrany towar wraca na półkę; pobrania przepadają). Wysłane - nigdy (MM jest w GT).
function anuluj(id, kto, { tezWZbiorce = false } = {}) {
  const z = naglowek(id);
  if (!z) throw blad(404, 'Nie ma takiego zamówienia');
  if (z.status === 'w_zbiorce') {
    if (!tezWZbiorce) throw blad(409, `Zamówienie już zbiera ${z.zbiera || 'magazyn'} — potwierdź usunięcie`, { w_zbiorce: true, zbiera: z.zbiera });
    return anulujZbiorke(id, kto);
  }
  if (z.status !== 'nowe') throw blad(409, z.status === 'wyslane'
    ? 'Zamówienie już pojechało (MM jest w Subiekcie) — nie da się go usunąć'
    : 'Zamówienia w tym stanie nie da się usunąć');
  db.prepare("UPDATE przerzuty SET status = 'anulowane', anulowal = ?, anulowano = CURRENT_TIMESTAMP WHERE id = ? AND status = 'nowe'").run(kto ?? null, z.id);
  audyt.zapisz({ uzytkownik: kto, akcja: 'przerzut_anulowany', magazyn: z.mag_cel, przed: { przerzut: z.id } });
}

// Lista zamowien z podsumowaniem zbiorki (bez GT - liczby z WMS).
function lista({ statusy = null, limit = 100 } = {}) {
  const warunek = statusy?.length ? `WHERE z.status IN (${statusy.map(() => '?').join(',')})` : '';
  // polaczone_z_utworzono - zeby sklep mogl napisac „Połączone z 12/12/26” (numer liczy sie z daty zamowienia)
  const zam = db.prepare(`SELECT z.*, p.utworzono AS polaczone_z_utworzono FROM przerzuty z
    LEFT JOIN przerzuty p ON p.id = z.polaczone_z ${warunek} ORDER BY z.id DESC LIMIT ?`)
    .all(...(statusy || []), Math.min(Number(limit) || 100, 500));
  if (!zam.length) return [];
  const ids = zam.map((z) => z.id);
  const ph = ids.map(() => '?').join(',');
  const poz = db.prepare(`SELECT * FROM przerzuty_pozycje WHERE przerzut_id IN (${ph})`).all(...ids);
  const pobr = db.prepare(`SELECT pozycja_id, przerzut_id, ilosc, ruch_id FROM przerzuty_pobrania WHERE przerzut_id IN (${ph})`).all(...ids);
  return zam.map((z) => ({
    ...z,
    status_opis: M.STATUSY[z.status] || z.status,
    ...M.podsumujZbiorke(poz.filter((p) => p.przerzut_id === z.id), pobr.filter((b) => b.przerzut_id === z.id)),
  }));
}

// Szczegoly: pozycje ze stanem zbiorki, pobraniami (i ich ruchami po wysylce), miejscem do
// sortowania trasy. gt=true dociaga pola lokalizacyjne GT dla pozycji, ktorych WMS nie zna.
async function szczegoly(id, { gt = false } = {}) {
  const z = naglowek(id);
  if (!z) throw blad(404, 'Nie ma takiego zamówienia');
  const pozycje = db.prepare('SELECT * FROM przerzuty_pozycje WHERE przerzut_id = ? ORDER BY id').all(z.id);
  const pobrania = db.prepare(`
    SELECT b.*, r.status AS ruch_status, r.dok_gt_numer, r.blad_opis
    FROM przerzuty_pobrania b LEFT JOIN ruchy r ON r.id = b.ruch_id
    WHERE b.przerzut_id = ? ORDER BY b.id`).all(z.id);
  const pola = gt ? await polaGt(pozycje.map((p) => p.artykul_gt_id)) : new Map();
  const wynik = pozycje.map((p) => {
    const wms = wierszeWms(p.artykul_gt_id);
    const k4 = wms.find((w) => w.magazyn === 'K4');
    const pg = pola.get(String(p.artykul_gt_id));
    // miejsce do trasy: WMS ma pierwszenstwo; gdy milczy - tekst z pol GT (oznaczony wg_gt),
    // zeby pozycja bez domu WMS nie ladowala zawsze na koncu trasy
    const miejsce = k4 ? { magazyn: 'K4', kod: k4.kod } : (pg?.k4 ? { magazyn: 'K4', kod: pg.k4, wg_gt: true } : null);
    return {
      ...p,
      ...M.stanPozycji(p, pobrania),
      miejsce,
      miejsca_wms: wms.map((w) => ({ magazyn: w.magazyn, kod: w.kod, ilosc: w.ilosc })),
      pola_gt: pg || null,
      pobrania: pobrania.filter((b) => b.pozycja_id === p.id),
    };
  });
  wynik.sort(M.porownajZbiorke);
  return { ...z, status_opis: M.STATUSY[z.status] || z.status, ...M.podsumujZbiorke(pozycje, pobrania), pozycje: wynik };
}

// --- zbiorka (Zebra) ---

function rozpocznij(id, kto, { przejmij = false } = {}) {
  const z = naglowek(id);
  if (!z) throw blad(404, 'Nie ma takiego zamówienia');
  if (z.status === 'w_zbiorce' && z.zbiera && z.zbiera !== kto && !przejmij) {
    throw blad(409, `Zamówienie zbiera ${z.zbiera}`, { zbiera: z.zbiera, mozna_przejac: true });
  }
  if (!M.OTWARTE.includes(z.status)) throw blad(409, `Zamówienie jest ${M.STATUSY[z.status]?.toLowerCase() || z.status}`);
  if (z.status === 'nowe' || z.zbiera !== kto) {
    db.prepare("UPDATE przerzuty SET status = 'w_zbiorce', zbiera = ?, zbiorka_od = COALESCE(zbiorka_od, CURRENT_TIMESTAMP) WHERE id = ?")
      .run(kto ?? null, z.id);
    audyt.zapisz({ uzytkownik: kto, akcja: 'przerzut_zbiorka', magazyn: z.mag_cel,
      przed: { przerzut: z.id, przejal_od: z.zbiera && z.zbiera !== kto ? z.zbiera : undefined } });
  }
}

// --- laczenie zamowien dla zbierajacego (Zebra, prosba usera 2026-12-05) ---
// Zaznaczone zamowienia sklepu scalaja sie w najstarsze (pozycje, pobrania, uwagi), ono przechodzi do zbiorki tej
// osoby, a pozostale dostaja status 'polaczone' z polaczone_z - sklep widzi u siebie „Połączone z …”. Jedno MM
// na calosc (grupa PRZ<id>-K4), bo to po prostu jedno zamowienie. Wszystko synchronicznie w jednej transakcji.
function polacz(ids, kto) {
  const lista = [...new Set((Array.isArray(ids) ? ids : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  const zam = lista.map((id) => naglowek(id));
  if (zam.some((z) => !z)) throw blad(404, 'Któregoś zamówienia już nie ma — odśwież listę');
  const bladLacz = M.sprawdzPolaczenie(zam, kto);
  if (bladLacz) throw blad(409, bladLacz);
  zam.sort((a, b) => a.id - b.id);
  const [cel, ...reszta] = zam;
  const pozycje = db.prepare(`SELECT * FROM przerzuty_pozycje WHERE przerzut_id IN (${zam.map(() => '?').join(',')}) ORDER BY przerzut_id, id`)
    .all(...zam.map((z) => z.id));
  const uwagi = zam.map((z) => (z.uwagi ? `#${z.id}: ${z.uwagi}` : '')).filter(Boolean).join(' | ').slice(0, 500) || null;
  db.exec('BEGIN');
  try {
    for (const s of M.scalPozycje(pozycje)) {
      // pozycja, ktora zostaje: pierwsza z zamowienia docelowego, a gdy go tam nie bylo - pierwsza z brzegu
      const [glowna, ...inne] = s.ids;
      db.prepare('UPDATE przerzuty_pozycje SET przerzut_id = ?, ilosc = ?, brak = ? WHERE id = ?').run(cel.id, s.ilosc, s.brak ? 1 : 0, glowna);
      db.prepare(`UPDATE przerzuty_pobrania SET przerzut_id = ?, pozycja_id = ? WHERE pozycja_id IN (${s.ids.map(() => '?').join(',')})`)
        .run(cel.id, glowna, ...s.ids);
      if (inne.length) db.prepare(`DELETE FROM przerzuty_pozycje WHERE id IN (${inne.map(() => '?').join(',')})`).run(...inne);
    }
    const zbiera = db.prepare(`UPDATE przerzuty SET status = 'polaczone', polaczone_z = ?, polaczyl = ?, polaczono = CURRENT_TIMESTAMP WHERE id = ?`);
    for (const z of reszta) zbiera.run(cel.id, kto ?? null, z.id);
    db.prepare("UPDATE przerzuty SET status = 'w_zbiorce', zbiera = ?, zbiorka_od = COALESCE(zbiorka_od, CURRENT_TIMESTAMP), uwagi = ? WHERE id = ?")
      .run(kto ?? null, uwagi, cel.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  audyt.zapisz({ uzytkownik: kto, akcja: 'przerzut_polaczony', magazyn: cel.mag_cel,
    przed: { przerzut: cel.id, polaczone: reszta.map((z) => z.id) } });
  return cel.id;
}

// --- przerzut z hali (Zebra „Do sklepu → Nowy”, prosba usera 2026-12-04) ---
// Magazynier zaklada przerzut sam: chodzi po hali, skanuje towar, potwierdza ilosc (przy kilku miejscach najpierw
// wybiera miejsce) i wysyla MM jak przy zamowieniu sklepu. Zamowienie powstaje od razu w zbiorce; pozycja powstaje
// ze skanu z iloscia 0, a „zamowiona” ilosc rosnie z kazdym pobraniem (dodajPobranie) - limitem jest zrodlo
// (polka / stan GT - rezerwacje), nie zamowienie. Wysylka, MM grupowe i walidacja stanow - bez zmian (wyslij).
function utworzZHali(kto) {
  const id = Number(db.prepare(`INSERT INTO przerzuty (mag_cel, status, utworzyl, zbiera, zbiorka_od, uwagi, zrodlo)
    VALUES ('MAG', 'w_zbiorce', ?, ?, CURRENT_TIMESTAMP, 'Przerzut z hali', 'hala')`).run(kto ?? null, kto ?? null).lastInsertRowid);
  audyt.zapisz({ uzytkownik: kto, akcja: 'przerzut_z_hali', magazyn: 'MAG', przed: { przerzut: id } });
  return id;
}

// Skan w przerzucie z hali: towar wg GT (tw_Id), pozycja istniejaca albo nowa (ilosc 0). → id pozycji.
// { kod } = EAN / symbol ze skanu; { tw_id } = towar wybrany z listy na Zebrze (po skanie lokalizacji albo
// wpisanej nazwie - lista z /api/lokalizacje/skan). Tozsamosc i rodzaj i tak z GT, nie z przegladarki.
async function pozycjaZeSkanu(id, { kod, tw_id } = {}, kto) {
  const z = wymagajZbiorki(id, kto);
  if (z.zrodlo !== 'hala') throw blad(409, 'Do zamówienia sklepu nie da się dokładać towaru z hali');
  const twId = tw_id != null && String(tw_id).trim() !== '' ? Number(tw_id) : null;
  if (twId == null && !String(kod || '').trim()) throw blad(400, 'Brak kodu');
  if (twId != null && !Number.isInteger(twId)) throw blad(400, 'Zły identyfikator towaru');
  let tw;
  try {
    const r = twId != null
      ? await query('SELECT tw_Id, tw_Symbol, tw_Nazwa, tw_PodstKodKresk, tw_Rodzaj FROM tw__Towar WHERE tw_Id = @id', { id: twId })
      : await query('SELECT TOP 1 tw_Id, tw_Symbol, tw_Nazwa, tw_PodstKodKresk, tw_Rodzaj FROM tw__Towar WHERE tw_Symbol = @kod OR tw_PodstKodKresk = @kod',
        { kod: String(kod).trim() });
    tw = r.recordset[0];
  } catch { throw blad(503, 'Subiekt nie odpowiada — nie da się rozpoznać towaru'); }
  if (!tw) throw blad(404, twId != null ? 'Subiekt nie zna tego towaru' : `Nie znam kodu ${kod}`, { nieznany_kod: twId == null });
  const jest = db.prepare('SELECT id FROM przerzuty_pozycje WHERE przerzut_id = ? AND artykul_gt_id = ?').get(z.id, String(tw.tw_Id));
  if (jest) return jest.id;
  if (Number(tw.tw_Rodzaj) !== 1) throw blad(409, `${String(tw.tw_Symbol).trim()} to zestaw albo usługa — weź jego składniki`);
  return Number(db.prepare('INSERT INTO przerzuty_pozycje (przerzut_id, artykul_gt_id, symbol, nazwa, ean, ilosc) VALUES (?, ?, ?, ?, ?, 0)')
    .run(z.id, String(tw.tw_Id), String(tw.tw_Symbol || '').trim(), String(tw.tw_Nazwa || '').trim(),
      tw.tw_PodstKodKresk ? String(tw.tw_PodstKodKresk).trim() : null).lastInsertRowid);
}

function wymagajZbiorki(id, kto) {
  const z = naglowek(id);
  if (!z) throw blad(404, 'Nie ma takiego zamówienia');
  if (z.status !== 'w_zbiorce') throw blad(409, z.status === 'nowe' ? 'Najpierw zacznij zbiórkę' : `Zamówienie jest ${M.STATUSY[z.status]?.toLowerCase() || z.status}`);
  if (z.zbiera && kto && z.zbiera !== kto) throw blad(409, `Zamówienie zbiera teraz ${z.zbiera} — przejmij je, żeby zbierać`);
  return z;
}

function pozycja(z, pozId) {
  const p = db.prepare('SELECT * FROM przerzuty_pozycje WHERE id = ? AND przerzut_id = ?').get(Number(pozId), z.id);
  if (!p) throw blad(404, 'Nie ma takiej pozycji w zamówieniu');
  return p;
}

// Skan na ekranie zbiorki -> ktora pozycja. Tozsamosc rozstrzyga GT (tw_Id), nie kopia symbolu
// w zamowieniu (CLAUDE.md "Tozsamosc towaru"); gdy GT milczy, probujemy kopii.
async function znajdzPozycjePoKodzie(id, kod) {
  const z = naglowek(id);
  if (!z) throw blad(404, 'Nie ma takiego zamówienia');
  const pozycje = db.prepare('SELECT * FROM przerzuty_pozycje WHERE przerzut_id = ?').all(z.id);
  let tw = null;
  try { tw = await gtProdukty.znajdzTowarPoKodzie(String(kod).trim()); } catch { tw = null; }
  const k = String(kod).trim().toUpperCase();
  const p = tw
    ? pozycje.find((x) => String(x.artykul_gt_id) === String(tw.artykul_gt_id))
    : pozycje.find((x) => String(x.symbol).toUpperCase() === k || String(x.ean || '') === k);
  if (!p) throw blad(404, tw ? `${tw.symbol} nie ma w tym zamówieniu` : `Nie znam kodu ${kod} w tym zamówieniu`);
  return p.id;
}

async function zrodlaPozycji(id, pozId) {
  const z = naglowek(id);
  if (!z) throw blad(404, 'Nie ma takiego zamówienia');
  const p = pozycja(z, pozId);
  const zr = await zrodlaZPobraniami(z, p.artykul_gt_id);
  const pobrania = db.prepare('SELECT * FROM przerzuty_pobrania WHERE pozycja_id = ?').all(p.id);
  const pola = (await polaGt([p.artykul_gt_id])).get(String(p.artykul_gt_id)) || null;
  return { pozycja: { ...p, ...M.stanPozycji(p, pobrania) }, ...zr, pola_gt: pola, pobrania, hala: z.zrodlo === 'hala' };
}

// Zrodla z odjetym tym, co TO zamowienie juz pobralo (a jeszcze nie wyslalo) - ekran pokazuje
// "zostalo na polce", a nie stan sprzed zbiorki.
async function zrodlaZPobraniami(z, twId) {
  let zr;
  try { zr = await zrodlaTowaru(twId); } catch (e) {
    throw blad(503, 'Subiekt nie odpowiada — nie wiem, ile wolno wydać. Spróbuj za chwilę.');
  }
  const wziete = db.prepare(`SELECT klucz, magazyn, SUM(ilosc) AS ilosc FROM przerzuty_pobrania
    WHERE przerzut_id = ? AND artykul_gt_id = ? AND ruch_id IS NULL GROUP BY klucz, magazyn`).all(z.id, String(twId));
  const zrodla = zr.zrodla.map((s) => {
    const juz = wziete.filter((w) => w.klucz === s.klucz).reduce((a, w) => a + Number(w.ilosc), 0);
    return { ...s, pobrano: juz, zostalo: Math.max(Math.min(s.ilosc, zr.dostepne[s.magazyn] ?? 0) - juz, 0) };
  });
  return { zrodla, dostepne: zr.dostepne, stan: zr.stan, k4g: zr.k4g, wziete };
}

// bez_skanu = magazynier zatwierdzil bez skanu towaru (prosba usera 2026-12-04 - np. zdarta naklejka);
// zapisujemy to przy pobraniu, zeby po fakcie bylo widac, ktorych sztuk nikt nie potwierdzil skanem.
async function dodajPobranie(id, pozId, { klucz, ilosc, bez_skanu = false }, kto) {
  const z = wymagajZbiorki(id, kto);
  const p = pozycja(z, pozId);
  const ilo = Number(ilosc);
  if (!Number.isInteger(ilo) || ilo <= 0) throw blad(400, 'Ilość musi być liczbą całkowitą > 0');
  const juzPoz = db.prepare('SELECT COALESCE(SUM(ilosc), 0) AS s FROM przerzuty_pobrania WHERE pozycja_id = ?').get(p.id).s;
  const zHali = z.zrodlo === 'hala';   // przerzut z hali: zamowione = to, co pobrano (limit daje zrodlo, nie zamowienie)
  if (!zHali && juzPoz + ilo > p.ilosc) throw blad(409, `Zamówiono ${p.ilosc} szt., zebrano już ${juzPoz} — można dołożyć najwyżej ${Math.max(p.ilosc - juzPoz, 0)}`);
  const zr = await zrodlaZPobraniami(z, p.artykul_gt_id);
  const zrodlo = zr.zrodla.find((s) => s.klucz === klucz);
  if (!zrodlo) throw blad(409, 'Tego miejsca już nie ma na liście — odśwież pozycję');
  const bledy = M.sprawdzPobrania(
    [...zr.wziete.map((w) => ({ klucz: w.klucz, magazyn: w.magazyn, ilosc: Number(w.ilosc) })), { klucz, magazyn: zrodlo.magazyn, ilosc: ilo }],
    zr.zrodla, zr.dostepne);
  if (bledy.length) throw blad(409, bledy.join(' · '));
  db.prepare(`INSERT INTO przerzuty_pobrania (przerzut_id, pozycja_id, artykul_gt_id, klucz, typ, magazyn, lok_id, lok_kod,
      zrodlo_dok, zrodlo_dok_id, opis, ilosc, kto, bez_skanu) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(z.id, p.id, String(p.artykul_gt_id), klucz, zrodlo.typ, zrodlo.magazyn, zrodlo.lok_id ?? null, zrodlo.kod ?? null,
      zrodlo.zrodlo_dok ?? null, zrodlo.zrodlo_dok_id ?? null, zrodlo.etykieta, ilo, kto ?? null, bez_skanu === true ? 1 : 0);
  if (zHali) db.prepare('UPDATE przerzuty_pozycje SET ilosc = ? WHERE id = ?').run(juzPoz + ilo, p.id);
  // dolozenie towaru zdejmuje "brak" - magazynier jednak go znalazl
  if (p.brak) db.prepare('UPDATE przerzuty_pozycje SET brak = 0, brak_kto = NULL WHERE id = ?').run(p.id);
}

function cofnijPobranie(id, pobranieId, kto) {
  const z = wymagajZbiorki(id, kto);
  const b = db.prepare('SELECT * FROM przerzuty_pobrania WHERE id = ? AND przerzut_id = ?').get(Number(pobranieId), z.id);
  if (!b) throw blad(404, 'Nie ma takiego pobrania');
  if (b.ruch_id) throw blad(409, 'To pobranie już pojechało MM-em — cofnięcie tylko przez Log zmian');
  db.prepare('DELETE FROM przerzuty_pobrania WHERE id = ?').run(b.id);
  // przerzut z hali: „zamowione” = suma pobran, wiec cofniecie je zmniejsza
  if (z.zrodlo === 'hala') {
    db.prepare(`UPDATE przerzuty_pozycje SET ilosc = (SELECT COALESCE(SUM(ilosc), 0) FROM przerzuty_pobrania WHERE pozycja_id = ?) WHERE id = ?`)
      .run(b.pozycja_id, b.pozycja_id);
  }
}

function ustawBrak(id, pozId, brak, kto) {
  const z = wymagajZbiorki(id, kto);
  const p = pozycja(z, pozId);
  db.prepare('UPDATE przerzuty_pozycje SET brak = ?, brak_kto = ? WHERE id = ?').run(brak ? 1 : 0, brak ? (kto ?? null) : null, p.id);
}

// --- wysylka ---

const wTokuWysylki = new Set();

// Tworzy ruchy MM dla wszystkich niewyslanych pobran i oznacza zamowienie jako wyslane. Najpierw
// walidacja CALOSCI (wszystko albo nic - lepiej, zeby magazynier poprawil jedno pobranie, niz zeby
// polowa towaru pojechala, a polowa wisiala). Dokumenty GT dogania kolejka w tle - odpowiedz nie
// czeka na Sfere (30 pozycji = 30 MM po ~0,5 s).
async function wyslij(id, kto) {
  const klucz = Number(id);
  if (wTokuWysylki.has(klucz)) throw blad(409, 'Wysyłka tego zamówienia już trwa');
  wTokuWysylki.add(klucz);
  try {
    const z = wymagajZbiorki(id, kto);
    const pobrania = db.prepare('SELECT * FROM przerzuty_pobrania WHERE przerzut_id = ? AND ruch_id IS NULL ORDER BY id').all(z.id);
    if (!pobrania.length) throw blad(409, 'Nic nie zebrano — zeskanuj i pobierz towar albo anuluj zamówienie');

    const bledy = [];
    const twIds = [...new Set(pobrania.map((b) => b.artykul_gt_id))];
    for (const tw of twIds) {
      let zr;
      try { zr = await zrodlaTowaru(tw); } catch {
        throw blad(503, 'Subiekt nie odpowiada — wysyłka wstrzymana, nic nie zostało wydane. Spróbuj za chwilę.');
      }
      const moje = pobrania.filter((b) => b.artykul_gt_id === tw);
      const b = M.sprawdzPobrania(moje, zr.zrodla, zr.dostepne);
      if (b.length) {
        const sym = db.prepare('SELECT symbol FROM przerzuty_pozycje WHERE id = ?').get(moje[0].pozycja_id)?.symbol || tw;
        bledy.push({ artykul_gt_id: tw, symbol: sym, bledy: b });
      }
    }
    if (bledy.length) {
      throw blad(409, `Stan zmienił się od pobrania: ${bledy.map((x) => `${x.symbol} — ${x.bledy.join('; ')}`).join(' · ')}. `
        + 'Popraw te pobrania (cofnij i weź z innego miejsca albo mniej) i wyślij jeszcze raz.', { bledy });
    }

    const ruchy = [];
    db.exec('BEGIN');
    try {
      // status sprawdzany jeszcze raz W transakcji - miedzy walidacja (await GT) a zapisem
      // ktos mogl wyslac albo przejac zamowienie
      const teraz = db.prepare('SELECT status, zbiera FROM przerzuty WHERE id = ?').get(z.id);
      if (teraz.status !== 'w_zbiorce' || (teraz.zbiera && kto && teraz.zbiera !== kto)) throw blad(409, 'Zamówienie zmieniło się w międzyczasie — odśwież');
      const symbole = new Map(db.prepare('SELECT id, symbol, nazwa, ean FROM przerzuty_pozycje WHERE przerzut_id = ?').all(z.id).map((p) => [p.id, p]));
      // Do sklepu jedzie WYLACZNIE MM K4 -> MAG; wszystkie ruchy zamowienia dziela grupe PRZn-K4,
      // czyli jeden dokument (gdy most umie MM wielopozycyjne - services/ruchy-gt.js).
      const wstaw = db.prepare(`INSERT INTO ruchy (typ, artykul_gt_id, artykul_symbol, lok_zrodlo_id, mag_zrodlo_pula, zrodlo_dok, zrodlo_dok_id,
          mag_cel_zewnetrzny, ilosc, status, operator, przerzut_id, mm_grupa)
        VALUES ('MM', ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`);
      for (const b of pobrania) {
        if (b.magazyn !== 'K4') throw blad(409, 'Pobranie spoza K4 — cofnij je i weź towar z K4');
        const poz = symbole.get(b.pozycja_id);
        let symbol = poz?.symbol || b.artykul_gt_id;
        if (b.typ === 'lok') {
          // ta sama regula stanow co POST /ruchy/mm (cel zewnetrzny): K4 zostaje z 0 (dom SKU przezywa stan 0)
          const st = db.prepare('SELECT * FROM stany_lokalizacji WHERE lokalizacja_id = ? AND artykul_gt_id = ?').get(b.lok_id, b.artykul_gt_id);
          if (!st || st.ilosc < b.ilosc) throw blad(409, `${poz?.symbol}: na ${b.lok_kod} jest już tylko ${st ? st.ilosc : 0} szt. — odśwież`);
          symbol = st.artykul_symbol || symbol;
          db.prepare('UPDATE stany_lokalizacji SET ilosc = ?, ostatnia_zmiana = CURRENT_TIMESTAMP, operator = ? WHERE id = ?')
            .run(Math.max(st.ilosc - b.ilosc, 0), kto ?? null, st.id);
        }
        // pula: po stronie WMS nie ma czego odejmowac (stan bez miejsca); podpis dokumentem
        // zmniejsza kubelek strefy (rozlozone-dokumenty liczy ruchy z puli po zrodlo_dok_id)
        const ruchId = Number(wstaw.run(b.artykul_gt_id, symbol, b.typ === 'lok' ? b.lok_id : null, b.typ === 'lok' ? null : 'K4',
          b.zrodlo_dok, b.zrodlo_dok_id, z.mag_cel, b.ilosc, kto ?? null, z.id, M.grupaMM(z.id, 'K4')).lastInsertRowid);
        db.prepare('UPDATE przerzuty_pobrania SET ruch_id = ? WHERE id = ?').run(ruchId, b.id);
        ruchy.push({ ruchId, b, symbol });
      }
      // przerzut z hali: zeskanowane, a nigdy niepobrane pozycje (ilosc 0) nie sa brakiem - po prostu znikaja
      if (z.zrodlo === 'hala') db.prepare('DELETE FROM przerzuty_pozycje WHERE przerzut_id = ? AND ilosc = 0').run(z.id);
      // pozycje niezebrane do konca koncza jako brak - sklep widzi, czego nie dostal
      db.prepare(`UPDATE przerzuty_pozycje SET brak = 1, brak_kto = COALESCE(brak_kto, ?) WHERE przerzut_id = ?
        AND ilosc > (SELECT COALESCE(SUM(ilosc), 0) FROM przerzuty_pobrania b WHERE b.pozycja_id = przerzuty_pozycje.id)`).run(kto ?? null, z.id);
      db.prepare("UPDATE przerzuty SET status = 'wyslane', wyslal = ?, wyslano = CURRENT_TIMESTAMP WHERE id = ?").run(kto ?? null, z.id);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    // Dokumenty GT w tle, po kolei (most i tak obsluguje Sfere jednym watkiem). Blad = ruch
    // zostaje 'pending' i dogoni go job ponawiania - jak kazdy MM.
    (async () => {
      for (const { ruchId, b, symbol } of ruchy) {
        try {
          const w = await wykonajRuchGT(ruchId);
          audyt.zapisz({ uzytkownik: kto, akcja: 'przerzut_MM', artykul_gt_id: b.artykul_gt_id, artykul_symbol: symbol,
            magazyn: 'K4', lokalizacja: `${b.lok_kod || b.opis || 'K4'} → ${z.mag_cel}`,
            ilosc: b.ilosc,
            wynik: w?.status, ruch_id: ruchId, dok_gt_numer: w?.dok_gt_numer, przed: { przerzut: z.id } });
        } catch (e) {
          awarie.blad('przerzuty', `MM ruchu #${ruchId} (przerzut #${z.id}): ${e.message}`);
        }
      }
    })();
    return { ruchy: ruchy.length, szt: ruchy.reduce((s, r) => s + r.b.ilosc, 0) };
  } finally {
    wTokuWysylki.delete(klucz);
  }
}

// Anulowanie przez magazyn (np. sklep zamowil pomylkowo, a ktos juz zaczal zbierac) - tylko
// dopoki nic nie pojechalo. Pobrania przepadaja: towar fizycznie wraca na polke, WMS nic nie zmienial.
function anulujZbiorke(id, kto) {
  const z = naglowek(id);
  if (!z) throw blad(404, 'Nie ma takiego zamówienia');
  if (!M.OTWARTE.includes(z.status)) throw blad(409, 'Tego zamówienia nie da się już anulować');
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM przerzuty_pobrania WHERE przerzut_id = ? AND ruch_id IS NULL').run(z.id);
    db.prepare("UPDATE przerzuty SET status = 'anulowane', anulowal = ?, anulowano = CURRENT_TIMESTAMP WHERE id = ?").run(kto ?? null, z.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  audyt.zapisz({ uzytkownik: kto, akcja: 'przerzut_anulowany', magazyn: z.mag_cel, przed: { przerzut: z.id, zbieral: z.zbiera } });
}

module.exports = {
  BladPrzerzutu, zrodlaTowaru, zapotrzebowanieSklepu, utworz, utworzZHali, pozycjaZeSkanu, anuluj, anulujZbiorke, lista, szczegoly, rozpocznij,
  znajdzPozycjePoKodzie, zrodlaPozycji, dodajPobranie, cofnijPobranie, ustawBrak, wyslij, polacz,
};
