'use strict';

// Zwroty Allegro — podgląd paczki zwrotnej (etap 1, 2026-12-08, docs/zwroty-allegro.md). TYLKO ODCZYT:
// Allegro (zwroty, zamówienie, zwroty wpłat) + GT SELECT-em (FS po payment.id, jej pozycje, KFS).
// Nic tu nie zwraca pieniędzy ani nie wystawia dokumentów — to etapy 2–3, po uprawnieniach i decyzjach usera.
//
// Allegro pytamy na żywo, bez własnej tabeli: skan to kilka zapytań (dwa konta × list Allegro / list
// przewoźnika), a limit zasobu to 25 zapytań/s na użytkownika. Wszystko to I/O, więc w głównym wątku
// WMS-Node (zasada 7 dotyczy liczenia, nie czekania na sieć).

const allegro = require('../pricing/allegro');
const gtSql = require('./gt-sql');
const M = require('./zwroty-allegro-model');
const paczki = require('./paczki-nieodebrane');

const OPCJE = { accept: allegro.BETA, proby: 2, timeoutMs: 15_000 };
const OPCJE_PUB = { proby: 2, timeoutMs: 15_000 };
// Lista bierze zwroty z tylu dni. W Allegro wiszą w DELIVERED zwroty z 2024 r. (obsłużone poza Allegro,
// status nigdy się nie zmienił) — bez okna zapychały limit listy (200 na ekajtek, 08.12).
const OKNO_LISTY_DNI = 60;
const q = async (tekst, parametry) => (await gtSql.query(tekst, parametry)).recordset;

function konta() {
  if (!allegro.skonfigurowany()) throw Object.assign(new Error('Allegro nie jest skonfigurowane (ALLEGRO_CLIENT_ID)'), { status: 503, wms: true });
  const k = allegro.kontaAutoryzowane();
  if (!k.length) throw Object.assign(new Error('Żadne konto Allegro nie jest podpięte'), { status: 503, wms: true });
  return k;
}

const zwrotyZ = (j) => (j && Array.isArray(j.customerReturns) ? j.customerReturns : []);

// Szukanie zwrotu po zeskanowanym kodzie: list Allegro (`waybill`), list przewoźnika fizycznego
// (`transportingWaybill` — ORLEN/DPD/DHL przy „Allegro Delivery”), numer zwrotu (`referenceNumber`).
// Oba konta równolegle. Wynik: [{ konto, zwrot }] bez duplikatów.
async function szukaj(kod) {
  // Allegro odrzuca list dłuższy niż 30 znaków (400) — e-mail i długie kody idą od razu do szukania po kliencie.
  const kandydaci = String(kod || '').includes('@') ? [] : M.kandydaciKodu(kod).filter((c) => c.length <= 30);
  if (!kandydaci.length && !String(kod || '').trim()) return [];
  const pytania = [];
  for (const konto of konta()) {
    for (const c of kandydaci) {
      pytania.push([konto, { 'parcels.waybill': c }]);
      pytania.push([konto, { 'parcels.transportingWaybill': c }]);
      if (M.wygladaNaNumerZwrotu(c)) pytania.push([konto, { referenceNumber: c }]);
    }
  }
  const wyniki = await Promise.allSettled(pytania.map(([konto, query]) =>
    allegro.api(konto, '/order/customer-returns', { ...OPCJE, query: { ...query, limit: 20 } })
      .then((j) => zwrotyZ(j).map((zwrot) => ({ konto, zwrot })))));
  const bledy = wyniki.filter((w) => w.status === 'rejected');
  if (wyniki.length && bledy.length === wyniki.length) throw bledy[0].reason;
  const widziane = new Map();
  for (const w of wyniki) if (w.status === 'fulfilled') for (const r of w.value) widziane.set(r.zwrot.id, r);
  if (!widziane.size) {
    // Paczka nieodebrana: na naklejce jest nasz numer zamówienia (728370) albo list Allegro, który job już zna.
    const zam = await zamowieniePoKodzie(kod).catch((e) => { console.warn('[zwroty-allegro] nr zamówienia:', e.message); return null; });
    if (zam) for (const t of await zwrotyZamowienia(zam, { tylkoZwrocone: false })) widziane.set(t.zwrot.id, t);
  }
  if (!widziane.size) {
    // Dane klienta (prośba usera 09.12): login Allegro albo e-mail (Allegro podaje go zamaskowany, …@allegromail.pl —
    // ten sam jest w kartotece kontrahenta w Subiekcie). Zamówienia klienta → ich zwroty albo paczki nieodebrane.
    const zam = await zamowieniaKlienta(kod).catch((e) => { console.warn('[zwroty-allegro] klient:', e.message); return []; });
    const wyniki = await poKilka(zam, 4, (z) => zwrotyZamowienia(z, { tylkoZwrocone: true }).catch(() => []));
    for (const t of wyniki.flat()) widziane.set(t.zwrot.id, t);
  }
  return [...widziane.values()].map((t) => ({ ...t, zwrot: zPaczka(t.konto, t.zwrot) }))
    .sort((a, b) => String(b.zwrot.createdAt).localeCompare(String(a.zwrot.createdAt)));
}

// Zwroty klienta do zamówienia, a bez nich — paczka nieodebrana (przy szukaniu po kliencie tylko taka, którą śledzenie
// pokazuje jako zwróconą do nadawcy; po numerze zamówienia zawsze, z ostrzeżeniem, gdy śladu zwrotu brak).
async function zwrotyZamowienia({ konto, zamowienie }, { tylkoZwrocone }) {
  const zwroty = await allegro.api(konto, '/order/customer-returns', { ...OPCJE, query: { orderId: zamowienie.id, limit: 20 } })
    .then(zwrotyZ).catch(() => []);
  if (zwroty.length) return zwroty.map((zwrot) => ({ konto, zwrot }));
  const zwrot = await zwrotNieodebranej(konto, zamowienie);
  return tylkoZwrocone && zwrot.status === 'NIEODEBRANA_BRAK' ? [] : [{ konto, zwrot }];
}

// Zamówienia klienta z 90 dni (najnowsze 10 na konto): e-mail → kontrahent w GT → FS → payment.id → zamówienie;
// login → filtr Allegro buyer.login.
const DNI_KLIENTA = 90;
async function zamowieniaKlienta(kod) {
  const k = String(kod || '').trim();
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(k)) {
    const fs = await q(`
      SELECT TOP 10 d.dok_Uwagi uwagi, z.pwd_Tekst01 konto, z.pwd_Tekst04 zamowienie_id FROM dok__Dokument d
      JOIN kh__Kontrahent kh ON kh.kh_Id = d.dok_PlatnikId
      LEFT JOIN pw_Dane z ON z.pwd_IdObiektu = d.dok_DoDokId AND z.pwd_TypObiektu = ${TYP_PW_ZK}
      WHERE d.dok_Typ = 2 AND kh.kh_EMail = @e AND d.dok_DataWyst >= DATEADD(day, -${DNI_KLIENTA}, GETDATE())
      ORDER BY d.dok_Id DESC`, { e: k });
    const out = [];
    const widziane = new Set();
    for (const r of fs) {
      const z = await zamowienieZZk(r).catch(() => null);
      if (z && !widziane.has(z.zamowienie.id)) { widziane.add(z.zamowienie.id); out.push(z); }
    }
    return out;
  }
  if (!/^[^\s@]{3,60}$/.test(k)) return [];   // loginy gości mają dwukropek (Klient:…)
  const od = new Date(Date.now() - DNI_KLIENTA * 864e5).toISOString();
  const wyniki = await Promise.all(konta().map((konto) => allegro.api(konto, '/order/checkout-forms',
    { ...OPCJE_PUB, query: { 'buyer.login': k, 'lineItems.boughtAt.gte': od, sort: '-lineItems.boughtAt', limit: 10 } })
    .then((j) => (j?.checkoutForms || []).filter((z) => String(z?.buyer?.login || '').toLowerCase() === k.toLowerCase()).map((zamowienie) => ({ konto, zamowienie })))
    .catch(() => [])));
  return wyniki.flat();
}

// Zamówienie Allegro po naszym numerze (ZK p_728370 / f_737592 → FS → payment.id) albo po liście z joba paczek.
async function zamowieniePoKodzie(kod) {
  const znana = paczki.poLiscie(kod);
  if (znana) {
    const zamowienie = await allegro.api(znana.konto, `/order/checkout-forms/${encodeURIComponent(znana.zamowienie_id)}`, OPCJE_PUB);
    return { konto: znana.konto, zamowienie };
  }
  const nr = M.numerZamowieniaZKodu(kod);   // ['p_…', 'f_…'] — przedrostek integracji nie jest na naklejce
  if (!nr) return null;
  const zk = await q(`
    SELECT TOP 1 zk.dok_Id id, z.pwd_Tekst01 konto, z.pwd_Tekst04 zamowienie_id,
      (SELECT TOP 1 f.dok_Uwagi FROM dok__Dokument f WHERE f.dok_DoDokId = zk.dok_Id AND f.dok_Typ = 2 ORDER BY f.dok_Id) uwagi
    FROM dok__Dokument zk LEFT JOIN pw_Dane z ON z.pwd_IdObiektu = zk.dok_Id AND z.pwd_TypObiektu = ${TYP_PW_ZK}
    WHERE zk.dok_Typ = 16 AND zk.dok_NrPelnyOryg IN (${nr.map((_, i) => `@n${i}`).join(', ')})
    ORDER BY CASE zk.dok_NrPelnyOryg ${nr.map((_, i) => `WHEN @n${i} THEN ${i}`).join(' ')} END, zk.dok_Id`,
  Object.fromEntries(nr.map((x, i) => [`n${i}`, x])));
  if (!zk.length) return null;
  return zamowienieZZk(zk[0]);
}

// ZK integracji Allegro trzyma w polach dodatkowych (pw_Dane, typ -8) konto (Tekst01, „Allegro - ekajtek_pl”) i id
// zamówienia Allegro (Tekst04) — 99,9% ZK z 60 dni (10.12). To pewniejsze niż payment.id z FS: gdy klient płacił drugi
// raz, FS ma pierwszą płatność, a zamówienie — drugą, i filtr Allegro po płatności nic nie zwraca (729639).
const TYP_PW_ZK = -8;
async function zamowienieZZk({ konto, zamowienie_id: zid, uwagi }) {
  const id = String(zid || '').trim();
  if (/^[0-9a-f-]{30,40}$/i.test(id)) {
    const kolejnosc = [M.kontoZIntegracji(konto), ...konta()].filter((k, i, a) => k && a.indexOf(k) === i && konta().includes(k));
    for (const k of kolejnosc) {
      const z = await allegro.api(k, `/order/checkout-forms/${encodeURIComponent(id)}`, OPCJE_PUB).catch(() => null);
      if (z?.id) return { konto: k, zamowienie: z };
    }
  }
  const platnosc = String(uwagi || '').trim();
  if (!/^[0-9a-f-]{30,40}$/i.test(platnosc)) return null;
  for (const k of konta()) {
    const j = await allegro.api(k, '/order/checkout-forms', { ...OPCJE_PUB, query: { 'payment.id': platnosc, limit: 5 } }).catch(() => null);
    const z = (j?.checkoutForms || [])[0];
    if (z) return { konto: k, zamowienie: z };
  }
  return null;
}

// „Zwrot” nieodebranej paczki: przesyłki zamówienia + ich śledzenie na żywo (najświeższy stan, nie z joba).
async function zwrotNieodebranej(konto, zamowienie) {
  const przesylki = await allegro.api(konto, `/order/checkout-forms/${encodeURIComponent(zamowienie.id)}/shipments`, OPCJE_PUB)
    .then((j) => j?.shipments || []).catch(() => []);
  let ocena = { stan: 'w_drodze', zwrocona: null, wrocila: null };
  for (const p of przesylki) {
    if (!p.waybill || !p.carrierId) continue;
    const t = await allegro.api(konto, `/order/carriers/${encodeURIComponent(p.carrierId)}/tracking`, { ...OPCJE_PUB, query: { waybill: p.waybill } }).catch(() => null);
    const st = (t?.waybills || []).find((w) => w.waybill === p.waybill)?.trackingDetails?.statuses;
    const o = st ? M.ocenSledzenie(st) : null;
    if (o && (o.stan === 'wrocila' || (o.stan === 'zwrocona' && ocena.stan !== 'wrocila')
      || (o.stan === 'doreczona' && ocena.stan === 'w_drodze'))) ocena = o;   // doręczona = klient mógł odesłać sam (720127)
  }
  const maZwrot = await allegro.api(konto, '/order/customer-returns', { ...OPCJE, query: { orderId: zamowienie.id, limit: 5 } })
    .then((j) => zwrotyZ(j).length > 0).catch(() => false);
  return M.zwrotNieodebranej(zamowienie, przesylki, ocena, { maZwrot, uNas: paczki.uNas(konto, zamowienie.id) });
}

// Skrót z wiersza joba (lista bez szczegółów) — bez pytania Allegro.
function skrotZWiersza(w) {
  let pozycje = [];
  try { pozycje = JSON.parse(w.pozycje_json || '[]'); } catch { /* pusto */ }
  const rynek = Object.entries(M.RYNKI).find(([, kod]) => kod === w.rynek)?.[0] || 'allegro-pl';
  return M.skrotZwrotu(w.konto, {
    id: M.idNieodebranej(w.zamowienie_id), rodzaj: 'nieodebrana', createdAt: w.zwrocona || null, sledzenie: w.stan, dostarczony: w.wrocila || w.u_nas_kiedy || null,
    status: w.stan === 'wrocila' || w.u_nas_kiedy ? 'DELIVERED' : 'NIEODEBRANA_WRACA', marketplaceId: rynek, buyer: { login: w.login },
    items: pozycje.map((x) => ({ name: x.nazwa, quantity: x.ilosc, reason: { type: 'NIEODEBRANA' } })),
    parcels: [{ waybill: w.waybill, carrierId: w.przewoznik }],
  });
}

// Lista zwrotów w danym statusie z obu kont (domyślnie „dostarczone do nas” i „w drodze”).
// `szczegoly` (desktop, biuro): dostarczone dostają od razu pełną kartę (zamówienie, zwroty wpłat, FS/KFS),
// żeby tabela mówiła, które czekają na obsługę. Najwyżej 4 karty naraz — ~27 dostarczonych to ~80 zapytań
// do Allegro i ~80 do GT. Zebra tego nie bierze (lista ma się otwierać od razu).
// CREATED (zgłoszony, nienadany) pytamy zawsze: zamówienie z takim zwrotem nie wchodzi jako paczka nieodebrana, a sam
// zwrot pokazujemy tylko, gdy wróciła do nas paczka z zamówieniem (zPaczka → DELIVERED, 9XOK).
async function lista(statusy = ['DELIVERED', 'IN_TRANSIT', 'DISPATCHED', 'CREATED'], { teraz = Date.now(), szczegoly = false } = {}) {
  const od = new Date(teraz - OKNO_LISTY_DNI * 864e5).toISOString();
  const pytania = [];
  for (const konto of konta()) for (const status of statusy) pytania.push([konto, status]);
  const wyniki = await Promise.allSettled(pytania.map(([konto, status]) =>
    allegro.api(konto, '/order/customer-returns', { ...OPCJE, query: { status, 'createdAt.gte': od, limit: 1000 } })
      .then((j) => zwrotyZ(j).map((z) => ({ konto, z })))));
  const bledy = wyniki.filter((w) => w.status === 'rejected');
  if (bledy.length === wyniki.length) throw bledy[0].reason;
  const wszystkie = wyniki.flatMap((w) => (w.status === 'fulfilled' ? w.value : []));
  // Paczki nieodebrane z joba — bez tych, do których klient zgłosił zwrot (ten zwrot jest na liście albo czeka na nadanie).
  const zamZeZwrotem = new Set(wszystkie.map(({ z }) => z.orderId));
  const surowe = wszystkie.map(({ konto, z }) => ({ konto, z: z.status === 'CREATED' ? zPaczka(konto, z) : z }))
    .filter(({ z }) => z.status !== 'CREATED');
  const out = surowe.map(({ konto, z }) => M.skrotZwrotu(konto, z));
  const nieodebrane = paczki.nieodebrane({ dni: OKNO_LISTY_DNI }).filter((w) => !zamZeZwrotem.has(w.zamowienie_id));
  out.push(...nieodebrane.map(skrotZWiersza));
  if (szczegoly) {
    const doKart = surowe.filter(({ z }) => z.status === 'DELIVERED');
    for (const w of nieodebrane.filter((x) => x.stan === 'wrocila' || x.u_nas_kiedy)) doKart.push({ konto: w.konto, nieodebrana: w.zamowienie_id, z: { id: M.idNieodebranej(w.zamowienie_id) } });
    const karty = await poKilka(doKart, 4, ({ konto, z, nieodebrana }) => (nieodebrana ? zwrotPoId(konto, z.id) : Promise.resolve(z))
      .then((zw) => karta(konto, zw)).catch((e) => ({ id: z.id, blad: e.message })));
    const poId = new Map(karty.map((k) => [k.id, k]));
    for (const r of out) if (poId.has(r.id)) { r.karta = poId.get(r.id); r.dostarczony = r.karta.dostarczony || null; }
  }
  // Najstarsze zgłoszenia na górze — przy dostarczonych to te, którym najbliżej do terminu zwrotu wpłaty.
  // Nie po updatedAt: Allegro zmienia go wszystkim naraz (08.12 każdy DELIVERED miał zmianę „dziś”).
  out.sort((a, b) => String(a.utworzony).localeCompare(String(b.utworzony)));
  return { zwroty: out, niepelna: bledy.length > 0 };
}

// map z limitem równoległości (kolejność wyników = kolejność wejścia).
async function poKilka(lista, n, fn) {
  const wynik = new Array(lista.length);
  let i = 0;
  const pracownik = async () => { while (i < lista.length) { const moj = i++; wynik[moj] = await fn(lista[moj]); } };
  await Promise.all(Array.from({ length: Math.min(n, lista.length) }, pracownik));
  return wynik;
}

// Zwrot klienta nienadany, a nasza paczka z zamówieniem wróciła albo człowiek ją potwierdził → jak dostarczony (9XOK).
function zPaczka(konto, zwrot) {
  if (!zwrot || zwrot.rodzaj === 'nieodebrana' || !zwrot.orderId) return zwrot;
  const w = paczki.wierszZamowienia(konto, zwrot.orderId);
  return M.zwrotZPaczkaZamowienia(zwrot, { uNas: paczki.uNas(konto, zwrot.orderId), wrocila: w?.stan === 'wrocila' ? w.wrocila : null });
}

async function zwrotPoId(konto, id) {
  if (!konta().includes(konto)) throw Object.assign(new Error('Nieznane konto Allegro'), { status: 404, wms: true });
  if (M.czyNieodebrana(id)) {
    const zamowienie = await allegro.api(konto, `/order/checkout-forms/${encodeURIComponent(M.zamowienieZId(id))}`, OPCJE_PUB);
    return zwrotNieodebranej(konto, zamowienie);
  }
  return zPaczka(konto, await allegro.api(konto, `/order/customer-returns/${encodeURIComponent(id)}`, OPCJE));
}

// --- GT (SELECT) ---------------------------------------------------------------------------------------

// FS po payment.id (dok_Uwagi — tak zapisuje ją integracja), pozycje z ceną w walucie FS i to, ile z każdej
// pozycji zdjęły już KFS (pozycja KFS → ob_DoId = pozycja FS, ob_Znak -1). Wyjątek = GT nie odpowiada.
async function daneGt(paymentId, symbole = [], zamowienieId = null) {
  if (!paymentId && !zamowienieId) return { fs: null, pozycje: [], kfs: [] };
  const KOLUMNY_FS = `d.dok_Id id, d.dok_NrPelny numer, d.dok_DataWyst data, d.dok_Waluta waluta,
           d.dok_KartaId karta_id, fp.fp_Nazwa karta_nazwa, zk.dok_NrPelny zk_numer, zk.dok_NrPelnyOryg zk_oryg`;
  let fsy = !paymentId ? [] : await q(`
    SELECT TOP 10 d.dok_Id id, d.dok_NrPelny numer, d.dok_DataWyst data, d.dok_Waluta waluta,
           d.dok_KartaId karta_id, fp.fp_Nazwa karta_nazwa, zk.dok_NrPelny zk_numer, zk.dok_NrPelnyOryg zk_oryg
    FROM dok__Dokument d LEFT JOIN sl_FormaPlatnosci fp ON fp.fp_Id = d.dok_KartaId
    LEFT JOIN dok__Dokument zk ON zk.dok_Id = d.dok_DoDokId AND zk.dok_Typ = 16
    WHERE d.dok_Typ = 2 AND d.dok_Uwagi = @p
    ORDER BY d.dok_Id`, { p: String(paymentId) });
  // FS z inną płatnością niż zamówienie (klient płacił drugi raz, 729639) — po id zamówienia z pól ZK. Tylko gdy płatność
  // nic nie dała: pw_Dane nie ma indeksu na Tekst04 (~100 ms).
  if (!fsy.length && zamowienieId) {
    fsy = await q(`
      SELECT TOP 10 ${KOLUMNY_FS}
      FROM pw_Dane z JOIN dok__Dokument zk ON zk.dok_Id = z.pwd_IdObiektu AND zk.dok_Typ = 16
      JOIN dok__Dokument d ON d.dok_DoDokId = zk.dok_Id AND d.dok_Typ = 2
      LEFT JOIN sl_FormaPlatnosci fp ON fp.fp_Id = d.dok_KartaId
      WHERE z.pwd_TypObiektu = ${TYP_PW_ZK} AND z.pwd_Tekst04 = @z
      ORDER BY d.dok_Id`, { z: String(zamowienieId) });
  }
  // Jedna płatność potrafi opłacić kilka zamówień (N3OY 09.12: 2 ZK, 2 FS). Wtedy FS tego zamówienia = ta, na której są
  // jego towary; dopiero gdy towary nie rozstrzygają, zostaje najstarsza z ostrzeżeniem.
  let fs = fsy[0] || null;
  let fsWiecej = fsy.length > 1;
  if (fsWiecej && symbole.length) {
    const ids = fsy.map((f) => Number(f.id)).filter(Number.isInteger);
    const poz = await q(`SELECT o.ob_DokHanId fs, t.tw_Symbol symbol FROM dok_Pozycja o JOIN tw__Towar t ON t.tw_Id = o.ob_TowId
      WHERE o.ob_DokHanId IN (${ids.join(',')})`);
    const wybrana = M.fsDlaTowarow(fsy, poz, symbole);
    if (wybrana) { fs = wybrana; fsWiecej = false; }
  }
  if (!fs) return { fs: null, pozycje: [], kfs: [] };
  const [pozycje, kfs] = await Promise.all([
    q(`
      SELECT o.ob_Id ob_id, o.ob_TowId tw_id, t.tw_Symbol symbol, t.tw_Nazwa nazwa, t.tw_Rodzaj tw_rodzaj,
             o.ob_DokHanLp lp, o.ob_Ilosc ilosc, o.ob_CenaWaluta cena_waluta
      FROM dok_Pozycja o LEFT JOIN tw__Towar t ON t.tw_Id = o.ob_TowId
      WHERE o.ob_DokHanId = @fs ORDER BY o.ob_DokHanLp`, { fs: fs.id }),
    q(`
      SELECT k.dok_Id id, k.dok_NrPelny numer, k.dok_DataWyst data, k.dok_WartBrutto wartosc_pln, k.dok_Waluta waluta, k.dok_KwKarta kwota_karta
      FROM dok__Dokument k WHERE k.dok_Typ = 6 AND k.dok_DoDokId = @fs ORDER BY k.dok_Id`, { fs: fs.id }),
  ]);
  if (kfs.length) {
    const ids = kfs.map((k) => Number(k.id)).filter(Number.isInteger);
    const korekty = await q(`
      SELECT o.ob_DoId do_id, SUM(-o.ob_Znak * o.ob_Ilosc) szt
      FROM dok_Pozycja o WHERE o.ob_DokHanId IN (${ids.join(',')}) GROUP BY o.ob_DoId`);
    const mapa = new Map(korekty.map((r) => [Number(r.do_id), Number(r.szt) || 0]));
    for (const p of pozycje) p.skorygowano = mapa.get(Number(p.ob_id)) || 0;
  }
  const zk = fs.zk_numer ? { numer: String(fs.zk_numer).trim(), nr_oryg: String(fs.zk_oryg || '').trim() || null } : null;
  delete fs.zk_numer; delete fs.zk_oryg;
  return {
    zk,
    fs: { ...fs, data: fs.data ? new Date(fs.data).toISOString().slice(0, 10) : null },
    fs_wiecej: fsWiecej,
    pozycje,
    kfs: kfs.map((k) => ({ ...k, data: k.data ? new Date(k.data).toISOString().slice(0, 10) : null })),
  };
}

// Data doręczenia paczki zwrotnej (śledzenie przesyłki w Allegro). Raz znaleziona się nie zmienia — pamięć do
// restartu, żeby lista ~30 dostarczonych nie pytała o śledzenie przy każdym odświeżeniu. Paczka jeszcze w drodze
// = bez pytania. Błąd = null (ekran pokaże „—”), karta działa dalej.
const doreczenia = new Map();
const W_DRODZE = new Set(['CREATED', 'DISPATCHED', 'IN_TRANSIT']);
async function doreczenie(konto, zwrot) {
  if (zwrot?.rodzaj === 'nieodebrana') return zwrot.dostarczony || null;
  if (!zwrot?.id || W_DRODZE.has(zwrot.status)) return null;
  if (doreczenia.has(zwrot.id)) return doreczenia.get(zwrot.id);
  for (const [przewoznik, list] of M.listyDoSledzenia(zwrot)) {
    try {
      const t = await allegro.api(konto, `/order/carriers/${encodeURIComponent(przewoznik)}/tracking`, { ...OPCJE_PUB, query: { waybill: list } });
      const data = M.dataDoreczenia(t);
      if (data) { doreczenia.set(zwrot.id, data); return data; }
    } catch { /* następny list albo „nie wiem” */ }
  }
  return null;
}

// Pełna karta jednego zwrotu: zamówienie + zwroty wpłat z Allegro, FS/KFS z GT. Pad GT nie gasi karty
// (model mówi wtedy „nie wiem”), pad zamówienia tak — bez niego nie ma ani kwoty, ani payment.id.
// Wnioski o zwrot prowizji już złożone do pozycji zamówienia. Allegro nie filtruje po lineItem.id (ignoruje),
// więc pytamy po ofercie i dopasowujemy pozycję. Anulowane się nie liczą. Błąd = null („nie wiem”).
async function wnioskiProwizji(konto, zamowienie) {
  const linie = zamowienie?.lineItems || [];
  const ids = new Set(linie.map((l) => l.id));
  const oferty = [...new Set(linie.map((l) => l?.offer?.id).filter(Boolean))];
  try {
    const wyniki = await Promise.all(oferty.map((o) => allegro.api(konto, '/order/refund-claims', { ...OPCJE_PUB, query: { 'lineItem.offer.id': o, limit: 100 } })));
    return wyniki.flatMap((j) => j?.refundClaims || [])
      .filter((c) => ids.has(c?.lineItem?.id) && c.status !== 'CANCELLED')
      .map((c) => ({ line_item: c.lineItem.id, status: c.status, id: c.id }));
  } catch { return null; }
}

async function karta(konto, zwrot) {
  const [zamowienie, refunds, dostarczony] = await Promise.all([
    allegro.api(konto, `/order/checkout-forms/${encodeURIComponent(zwrot.orderId)}`, OPCJE_PUB),
    allegro.api(konto, '/payments/refunds', { ...OPCJE_PUB, query: { 'order.id': zwrot.orderId, limit: 50 } })
      .then((j) => j?.refunds || []).catch(() => null),
    zwrot?.paczka_zamowienia ? Promise.resolve(zwrot.dostarczony || null) : doreczenie(konto, zwrot),
  ]);
  let gt = null;
  const pobranieNieodebrane = zwrot?.rodzaj === 'nieodebrana' && zamowienie?.payment?.type === 'CASH_ON_DELIVERY';
  const [gtWynik, prowizja] = await Promise.all([
    daneGt(zamowienie?.payment?.id, M.symboleZamowienia(zamowienie), zamowienie?.id).catch((e) => { console.warn('[zwroty-allegro] GT:', e.message); return null; }),
    pobranieNieodebrane ? wnioskiProwizji(konto, zamowienie) : Promise.resolve(null),
  ]);
  gt = gtWynik;
  return M.kartaZwrotu({ konto, zwrot, zamowienie, refunds, gt, dostarczony, prowizja });
}

// „Paczka jest u nas” (Zebra / desktop): paczka do zamówienia, którą człowiek ma w ręku — nieodebrana, odesłana przez
// klienta bez zgłoszenia (śledzenie nie zawsze to pokazuje, 10.12) albo zwrot zgłoszony, ale nienadany (9XOK, 10.12).
async function oznaczUNas(konto, id, kto) {
  const zwrot = await zwrotPoId(konto, id);
  // Zwrot klienta nienadany (9XOK): wróciła paczka z zamówieniem — potwierdzenie jak przy nieodebranej, po zamówieniu.
  if (!M.czyNieodebrana(id)) {
    if (zwrot.paczka_zamowienia) return { zwrot, juz_bylo: true };
    if (!M.uNasMozna(zwrot)) throw Object.assign(new Error(`Zwrot jest już ${M.STATUSY?.[zwrot.status] || zwrot.status} — potwierdzenie niepotrzebne.`), { status: 409, wms: true });
    paczki.oznaczUNas(konto, zwrot.orderId, kto);
    return { zwrot: await zwrotPoId(konto, id), juz_bylo: false };
  }
  if (zwrot.ma_zwrot) throw Object.assign(new Error('Do tego zamówienia jest zwrot klienta w Allegro — obsłuż go zamiast paczki.'), { status: 409, wms: true });
  const juz = paczki.uNas(konto, zwrot.orderId);
  if (zwrot.status !== 'DELIVERED' || !juz) paczki.oznaczUNas(konto, zwrot.orderId, kto);
  return { zwrot: await zwrotPoId(konto, id), juz_bylo: !!juz || zwrot.status === 'DELIVERED' };
}

module.exports = { szukaj, lista, zwrotPoId, karta, daneGt, oznaczUNas };
