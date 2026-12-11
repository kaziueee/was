'use strict';

// Zwroty Allegro — czysta logika podglądu paczki zwrotnej (etap 1, 2026-12-08, docs/zwroty-allegro.md).
// Bez SQLite, GT i sieci: dostaje surowe odpowiedzi Allegro (zwrot, zamówienie, zwroty wpłat) i to, co GT
// wie o FS / KFS, a oddaje kartę do pokazania na Zebrze. Testy: test/zwroty-allegro-model.test.js.
//
// Fakty z produkcji (08.12), na których to stoi:
//  - FS do zamówienia Allegro ma w dok_Uwagi DOKŁADNIE payment.id (34 162 z 34 204 FS z listopada), KFS
//    przepisuje je z FS. Szukamy więc FS po payment.id, nie po numerze zamówienia.
//  - offer.external.id pozycji zamówienia = symbol GT (sygnatura oferty).
//  - pozycja KFS wskazuje pozycję FS przez ob_DoId; ob_Znak = -1 i ob_Ilosc = ile sztuk zdjęto.
//  - karta na KFS = karta z FS (259 z 269 w listopadzie; reszta to pomyłki ręczne).

const zaokr = (x) => Math.round(Number(x) * 100) / 100;
// Kwota w tekście dla człowieka: przecinek, dwa miejsca („954,00”) — jak na ekranach WMS.
const zl = (x) => Number(x).toFixed(2).replace('.', ',');
const kwota = (p) => (p && p.amount != null ? Number(p.amount) : null);
const normSymbol = (s) => String(s || '').trim().toUpperCase();
const bezSufiksu = (s) => normSymbol(s).replace(/-\d+$/, '');

const STATUSY = {
  CREATED: 'zgłoszony, nienadany',
  DISPATCHED: 'nadany',
  IN_TRANSIT: 'w drodze',
  DELIVERED: 'dostarczony do nas',
  FINISHED: 'zwrot wpłaty zrobiony',
  FINISHED_APT: 'zwrot wpłaty zrobiło Allegro',
  REJECTED: 'odmowa zwrotu wpłaty',
  COMMISSION_REFUND_CLAIMED: 'wpłata zwrócona, wniosek o prowizję',
  COMMISSION_REFUNDED: 'wpłata i prowizja zwrócone',
  WAREHOUSE_DELIVERED: 'w magazynie Allegro',
  WAREHOUSE_VERIFICATION: 'weryfikacja w magazynie Allegro',
  // paczka nieodebrana (nasz zwrot „syntetyczny”, nie zwrot klienta z Allegro)
  NIEODEBRANA_WRACA: 'nieodebrana — wraca do nas',
  NIEODEBRANA_BRAK: 'śledzenie nie pokazuje zwrotu do nadawcy',
};

const POWODY = {
  NONE: 'bez podania powodu',
  MISTAKE: 'kupiony przez pomyłkę',
  DONT_LIKE_IT: 'nie podoba się',
  TRANSPORT: 'uszkodzony w transporcie',
  DAMAGED: 'uszkodzony',
  NOT_AS_DESCRIBED: 'niezgodny z opisem',
  DIFFERENT: 'inny niż zamówiony',
  OVERDUE_DELIVERY: 'za późna dostawa',
  INCOMPLETE: 'niekompletny',
  HIDDEN_FLAW: 'wada ukryta',
  OTHER_FLAW: 'inna wada',
  COUNTERFEIT: 'podróbka',
  NOT_NEW: 'nie jest nowy',
  NIEODEBRANA: 'paczka nieodebrana — wróciła do nas',
};
// Powody, przy których towar może nie nadawać się z powrotem na półkę — przyjęcie powinno go obejrzeć
// uważniej. Nic nie blokują, tylko podświetlają pozycję.
const POWODY_WADA = new Set(['TRANSPORT', 'DAMAGED', 'NOT_AS_DESCRIBED', 'DIFFERENT', 'INCOMPLETE', 'HIDDEN_FLAW',
  'OTHER_FLAW', 'COUNTERFEIT', 'NOT_NEW']);

// Statusy, po których wpłata jest już zwrócona albo odmówiona — nic tu po nas.
const ZROBIONE = new Set(['FINISHED', 'FINISHED_APT', 'COMMISSION_REFUND_CLAIMED', 'COMMISSION_REFUNDED', 'REJECTED']);

const RYNKI = { 'allegro-pl': 'PL', 'allegro-cz': 'CZ', 'allegro-sk': 'SK', 'allegro-hu': 'HU' };

// Statusy zwrotu wpłaty, które znaczą „pieniądze poszły albo idą”. CANCELED / VALIDATE_FAILED nie.
const REFUND_LICZY_SIE = new Set(['SUCCESS', 'PARTIAL', 'IN_PROGRESS', 'VALIDATED', 'NEW', 'WAITING']);

// --- paczki nieodebrane (prośba usera 09.12) -----------------------------------------------------------
// Klient nie odebrał paczki, przewoźnik odesłał ją do nas („zwrot do nadawcy”), a zwrotu w Allegro nikt nie
// zgłosił. Ślad jest tylko w śledzeniu NASZEJ przesyłki: kod RETURNED albo sam opis (zależnie od przewoźnika),
// potem DELIVERED = doręczona z powrotem do nas. Na naklejce zostaje nasz numer zamówienia (728370), a numer
// przewoźnika (ORLEN 2602003675025) nie występuje w Allegro — stąd szukanie po numerze zamówienia.
// Taki „zwrot” ma id `N-<id zamówienia>` i przechodzi tę samą kartę, plan, KFS i wózek co zwrot klienta.
const PREFIKS_NIEODEBRANEJ = 'N-';
const idNieodebranej = (zamowienieId) => PREFIKS_NIEODEBRANEJ + zamowienieId;
const czyNieodebrana = (id) => String(id || '').startsWith(PREFIKS_NIEODEBRANEJ);
const zamowienieZId = (id) => (czyNieodebrana(id) ? String(id).slice(PREFIKS_NIEODEBRANEJ.length) : null);
const RE_ZWROT_DO_NADAWCY = /zwr[óo]con\w* do nadawcy|zwrot do nadawcy|return(ed)? to sender|vr[áa]cen\w* odes[íi]lateli|visszak[üu]ld/i;

// Stan naszej przesyłki ze statusów śledzenia: w_drodze / doreczona (do klienta) / zwrocona (wraca do nas) /
// wrocila (doręczona z powrotem). DELIVERED liczy się jako powrót do nas tylko PO zwrocie do nadawcy.
function ocenSledzenie(statusy) {
  const lista = (Array.isArray(statusy) ? statusy : []).filter((x) => x && Number.isFinite(Date.parse(x.occurredAt)))
    .map((x, i) => ({ ...x, i })).sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || a.i - b.i);
  const iZwrot = lista.findIndex((x) => x.code === 'RETURNED' || RE_ZWROT_DO_NADAWCY.test(String(x.description || '')));
  if (iZwrot < 0) {
    const d = lista.find((x) => x.code === 'DELIVERED');
    return { stan: d ? 'doreczona' : 'w_drodze', zwrocona: null, wrocila: null };
  }
  const powrot = lista.slice(iZwrot + 1).find((x) => x.code === 'DELIVERED');
  return { stan: powrot ? 'wrocila' : 'zwrocona', zwrocona: lista[iZwrot].occurredAt, wrocila: powrot ? powrot.occurredAt : null };
}

// Zwrot zgłoszony w Allegro, którego klient NIE nadał, a do nas wróciła paczka z zamówieniem (9XOK/2026, 10.12: zwrot
// „zgłoszony, nienadany”, nieodebrana paczka InPost z powrotem u nas). Towar jest u nas, więc zwrot obsługujemy jak
// dostarczony: dowodem jest śledzenie NASZEJ przesyłki („wróciła”, z joba paczek) albo „Paczka jest u nas”.
// Statusy po dostarczeniu i po zwrocie wpłaty zostają nietknięte.
// Ten sam przycisk łapie zwrot NADANY, którego śledzenie Allegro się spóźnia (RXJ7/2026, 11.12: ORLEN „w drodze”,
// a paczka zwrotna leży u nas) — wtedy `paczka_zamowienia = 'zwrotna'` (zwrot ma list i nie jest już tylko zgłoszony).
const PRZED_DORECZENIEM = new Set(['CREATED', 'DISPATCHED', 'IN_TRANSIT']);
function zwrotZPaczkaZamowienia(zwrot, { uNas = null, wrocila = null } = {}) {
  if (!zwrot || zwrot.rodzaj === 'nieodebrana' || !PRZED_DORECZENIEM.has(zwrot.status)) return zwrot;
  if (!uNas && !wrocila) return zwrot;
  return {
    ...zwrot,
    status: 'DELIVERED',
    status_allegro: zwrot.status,
    paczka_zamowienia: wrocila ? 'wrocila' : (zwrotNadany(zwrot) ? 'zwrotna' : 'u_nas'),
    dostarczony: wrocila || uNas.kiedy,
    u_nas: uNas ? { kiedy: uNas.kiedy, kto: uNas.kto || null, potwierdzona: !wrocila } : null,
  };
}
// Klient nadał paczkę zwrotną: Allegro zna jej list, a status poszedł dalej niż „zgłoszony”.
function zwrotNadany(zwrot) {
  return zwrot?.status !== 'CREATED' && (zwrot?.parcels || []).some((p) => p?.waybill || p?.transportingWaybill);
}
// Czy przycisk „Paczka jest u nas” ma sens: paczka nieodebrana bez śladu doręczenia do nas albo zwrot klienta jeszcze
// nie dostarczony (klient mógł nie nadać, a wróciła paczka z zamówieniem). Jedno miejsce dla Zebry i desktopu.
function uNasMozna(zwrot) {
  if (!zwrot) return false;
  if (zwrot.rodzaj === 'nieodebrana') return zwrot.status === 'NIEODEBRANA_WRACA' || (zwrot.status === 'NIEODEBRANA_BRAK' && !zwrot.ma_zwrot);
  return PRZED_DORECZENIEM.has(zwrot.status);
}

// Numer zamówienia z naklejki / z ręki: „728370”, „p_728370” albo „f_737592” → możliwe numery oryginału ZK, które wpisuje
// integracja. Przedrostki są dwa (OKITRADE, ZK z 60 dni 10.12: p_ 42 204, f_ 1 453) przy wspólnej numeracji, a na naklejce
// jest sam numer — więc pytamy o oba, podany przedrostek pierwszy. 737592 (f_) nie dawał się znaleźć.
const PRZEDROSTKI_ZAMOWIENIA = ['p_', 'f_'];
// Konto Allegro z pola ZK integracji („Allegro - ekajtek_pl”, „Allegro - NaTropieZabawek”) → nazwa konta w WMS.
function kontoZIntegracji(tekst) {
  const t = String(tekst || '').toLowerCase();
  return t.includes('ekajtek') ? 'EKAJTEK' : t.includes('natropie') ? 'NATROPIE' : null;
}
function numerZamowieniaZKodu(kod) {
  const m = /^([PF])?_?(\d{5,8})$/.exec(String(kod || '').trim().toUpperCase());
  if (!m) return null;
  const pierwszy = m[1] ? `${m[1].toLowerCase()}_` : 'p_';
  return [pierwszy, ...PRZEDROSTKI_ZAMOWIENIA.filter((x) => x !== pierwszy)].map((x) => `${x}${m[2]}`);
}

// „Zwrot” nieodebranej paczki w kształcie zwrotu klienta z Allegro: wszystkie pozycje zamówienia, powód
// NIEODEBRANA, status DELIVERED dopiero, gdy paczka wróciła do nas (przycisk i tak wymaga DELIVERED).
// uNas = { kiedy, kto }: człowiek potwierdził, że paczka jest u nas (skan na magazynie / biuro). Od 10.12 liczy się
// zawsze, nie tylko przy zwrocie do nadawcy w śledzeniu: DPD HU pokazuje same nieudane doręczenia i transport
// (720345), a klient potrafi odesłać doręczoną paczkę bez zgłoszenia zwrotu (720127, DHL HU). Paczkę ma w ręku człowiek.
function zwrotNieodebranej(zamowienie, przesylki, ocena, { maZwrot = false, uNas = null } = {}) {
  const potwierdzona = ocena.stan !== 'wrocila' && !!uNas;
  const status = ocena.stan === 'wrocila' || potwierdzona ? 'DELIVERED' : ocena.stan === 'zwrocona' ? 'NIEODEBRANA_WRACA' : 'NIEODEBRANA_BRAK';
  return {
    id: idNieodebranej(zamowienie.id),
    rodzaj: 'nieodebrana',
    referenceNumber: null,
    createdAt: ocena.zwrocona || null,
    orderId: zamowienie.id,
    buyer: { login: zamowienie?.buyer?.login || null },
    marketplaceId: zamowienie?.marketplace?.id || 'allegro-pl',
    status,
    items: (zamowienie.lineItems || []).map((l) => ({ offerId: l?.offer?.id, quantity: l.quantity, name: l?.offer?.name || '',
      price: l.price, reason: { type: 'NIEODEBRANA' } })),
    parcels: (przesylki || []).map((x) => ({ waybill: x.waybill, carrierId: x.carrierId, createdAt: x.createdAt })),
    dostarczony: ocena.wrocila || (potwierdzona ? uNas.kiedy : null),
    u_nas: uNas ? { kiedy: uNas.kiedy, kto: uNas.kto || null, potwierdzona } : null,
    sledzenie: ocena.stan || null,
    ma_zwrot: !!maZwrot,
  };
}

// --- kod ze skanu -------------------------------------------------------------------------------------

// Co wpisać do parcels.waybill / parcels.transportingWaybill / referenceNumber. Skaner oddaje kod naklejki
// przewoźnika (InPost: 24 cyfry; ORLEN/DPD/DHL w transportingWaybill; Allegro: krótki kod w waybill).
// Kod przyjmujemy tak, jak przyszedł (po trim/uppercase z onScan), plus wersję bez znaków spoza [A-Z0-9]
// (spacje, myślniki z ręcznego wpisania). Etykieta DPD niesie w kodzie 28 znaków: '%' + 7 znaków kodu
// pocztowego + 14 cyfr numeru paczki + 6 cyfr usługi — numer paczki wycinamy. DO SPRAWDZENIA na prawdziwej
// paczce (test-skan.html), czy DataWedge oddaje go w tej postaci.
function kandydaciKodu(surowy) {
  const kod = String(surowy || '').trim().toUpperCase();
  if (!kod) return [];
  const goly = kod.replace(/[^A-Z0-9]/g, '');
  const wynik = [kod, goly];
  const dpd = /^%?[A-Z0-9]{7}(\d{14})\d{6}$/.exec(kod);
  if (dpd) wynik.push(dpd[1]);
  return [...new Set(wynik.filter((k) => k.length >= 4))];
}

// Numer zwrotu z Allegro („5090/2026”, „073G/2026”) — magazynier może go przepisać z kartki w paczce.
const wygladaNaNumerZwrotu = (kod) => /^[A-Z0-9]{3,6}\/\d{4}$/.test(String(kod || '').trim().toUpperCase());

// --- dopasowanie pozycji zwrotu do pozycji FS ------------------------------------------------------------

// Pozycja zwrotu → pozycja zamówienia (po offerId) → pozycja FS (po symbolu = external.id).
// Kolejność dopasowania do FS, od najpewniejszego:
//   'symbol' — tw_Symbol = external.id,
//   'sufiks' — external.id z końcówką -<cyfry> (SKU-1, decyzja usera 07.12: to ten sam towar),
//   'cena'   — jedyna niewykorzystana pozycja towarowa FS z tą samą ceną jednostkową w walucie,
//   'jedyna' — FS ma jedną pozycję towarową, a zwrot jedną pozycję.
// Pozycja FS raz dopasowana nie jest brana drugi raz (dwie oferty tego samego towaru w zamówieniu).
function dopasujPozycje(itemsZwrotu, lineItems, pozycjeFs) {
  const li = Array.isArray(lineItems) ? lineItems : [];
  const fsTowary = (pozycjeFs || []).filter((p) => p.tw_rodzaj !== 2 && p.tw_id != null);
  const zajete = new Set();
  const wolne = () => fsTowary.filter((p) => !zajete.has(p.ob_id));
  const items = Array.isArray(itemsZwrotu) ? itemsZwrotu : [];

  return items.map((it) => {
    const linia = li.find((l) => String(l?.offer?.id) === String(it.offerId)) || null;
    const sku = linia?.offer?.external?.id ? String(linia.offer.external.id).trim() : null;
    const cena = kwota(linia?.price) ?? kwota(it.price);
    const waluta = linia?.price?.currency || it.price?.currency || null;

    let fs = null; let dopasowanie = null;
    if (sku) {
      fs = wolne().find((p) => normSymbol(p.symbol) === normSymbol(sku)) || null;
      if (fs) dopasowanie = 'symbol';
      if (!fs && bezSufiksu(sku) !== normSymbol(sku)) {
        fs = wolne().find((p) => normSymbol(p.symbol) === bezSufiksu(sku)) || null;
        if (fs) dopasowanie = 'sufiks';
      }
    }
    if (!fs && cena != null) {
      const tePasuja = wolne().filter((p) => p.cena_waluta != null && Math.abs(Number(p.cena_waluta) - cena) < 0.005);
      if (tePasuja.length === 1) { fs = tePasuja[0]; dopasowanie = 'cena'; }
    }
    if (!fs && items.length === 1 && fsTowary.length === 1 && !zajete.has(fsTowary[0].ob_id)) {
      fs = fsTowary[0]; dopasowanie = 'jedyna';
    }
    if (fs) zajete.add(fs.ob_id);

    const powod = it?.reason?.type || null;
    return {
      offer_id: String(it.offerId || ''),
      nazwa: it.name || linia?.offer?.name || '',
      ilosc: Number(it.quantity) || 0,
      cena,
      waluta,
      wartosc: cena != null ? zaokr(cena * (Number(it.quantity) || 0)) : null,
      powod,
      powod_opis: POWODY[powod] || powod || '',
      komentarz: String(it?.reason?.userComment || '').trim(),
      do_obejrzenia: POWODY_WADA.has(powod),
      line_item_id: linia?.id || null,
      sku,
      fs: fs ? {
        ob_id: fs.ob_id, tw_id: fs.tw_id, symbol: fs.symbol, nazwa: fs.nazwa, lp: fs.lp,
        ilosc: Number(fs.ilosc) || 0, skorygowano: Number(fs.skorygowano) || 0,
        rodzaj: fs.tw_rodzaj == null ? null : Number(fs.tw_rodzaj),   // 8 = zestaw: na wózek dopiero po rozmontowaniu
      } : null,
      dopasowanie,
    };
  });
}

// --- kwoty ----------------------------------------------------------------------------------------------

// Ile zwrócić (podgląd). Towar = cena z zamówienia × zwracane sztuki — tak samo liczy Allegro przy zwrocie
// typu QUANTITY. Dostawę pokazujemy osobno: czy ją zwracamy, to decyzja usera (docs/zwroty-allegro.md, pkt 2).
// `caly` = zwrot obejmuje wszystkie sztuki zamówienia (wtedy ustawa każe oddać najtańszą dostawę).
function kwotyZwrotu(pozycje, zamowienie) {
  const towary = zaokr(pozycje.reduce((s, p) => s + (p.wartosc || 0), 0));
  const li = zamowienie?.lineItems || [];
  const sztZamowienia = li.reduce((s, l) => s + (Number(l.quantity) || 0), 0);
  const sztZwrotu = pozycje.reduce((s, p) => s + p.ilosc, 0);
  const dostawa = kwota(zamowienie?.delivery?.cost) || 0;
  const waluta = pozycje.find((p) => p.waluta)?.waluta || zamowienie?.summary?.totalToPay?.currency || null;
  const zaplacono = kwota(zamowienie?.payment?.paidAmount);
  return {
    towary,
    dostawa: zaokr(dostawa),
    caly: sztZamowienia > 0 && sztZwrotu >= sztZamowienia,
    waluta,
    zaplacono: zaplacono != null ? zaokr(zaplacono) : null,
  };
}

// Zwroty wpłat zrobione już do tego zamówienia (ktoś w Sales Center, Allegro samo, albo wcześniejszy zwrot).
function zwrotyWplat(refunds) {
  const lista = (Array.isArray(refunds) ? refunds : []).map((r) => ({
    id: r.id,
    status: r.status,
    kwota: kwota(r.totalValue),
    waluta: r?.totalValue?.currency || null,
    data: r.createdAt || null,
    z_dostawa: !!r.delivery,
    liczy_sie: REFUND_LICZY_SIE.has(r.status),
  }));
  return { lista, suma: zaokr(lista.filter((r) => r.liczy_sie).reduce((s, r) => s + (r.kwota || 0), 0)) };
}

// --- karta (forma płatności) ----------------------------------------------------------------------------

// Nazwa karty, jaką powinna mieć FS tego zamówienia: „<Konto>-<WALUTA>-Allegro-<operator>”
// (sl_FormaPlatnosci, np. „Natropie-CZK-Allegro-Finance”). Operator: AF = Finance, PAYU = PayU,
// P24 = Przelewy24. Nieznany operator → null (nie sprawdzamy, nie zgadujemy).
const KONTO_KARTY = { EKAJTEK: 'Ekajtek', NATROPIE: 'Natropie' };
const WALUTA_KARTY = { PLN: 'PLN', CZK: 'CZK', EUR: 'EURO', HUF: 'HUF' };
const OPERATOR_KARTY = { AF: 'Finance', PAYU: 'PayU', P24: 'Przelewy24' };
function oczekiwanaKarta(konto, waluta, operator) {
  const k = KONTO_KARTY[konto]; const w = WALUTA_KARTY[waluta]; const o = OPERATOR_KARTY[String(operator || '').toUpperCase()];
  return k && w && o ? `${k}-${w}-Allegro-${o}` : null;
}

// --- karta zwrotu (całość) ------------------------------------------------------------------------------

// Składa wszystko, co pokazuje Zebra, i listę ostrzeżeń. `gt` = { fs, pozycje, kfs } albo null, gdy GT
// nie odpowiedziało (wtedy mówimy „nie wiem”, nie „brak FS”). `refunds` = null: Allegro nie odpowiedziało
// o zwroty wpłat — wtedy też „nie wiem”, nie „nic nie zwrócono”.
// prowizja = wnioski o zwrot prowizji już złożone w Allegro do pozycji tego zamówienia ([{ line_item, status }]),
// null = nie pytaliśmy / Allegro nie odpowiedziało. Liczy się przy pobraniu nieodebranym (tam to jedyna akcja).
function kartaZwrotu({ konto, zwrot, zamowienie, refunds, gt, dostarczony = null, prowizja = null }) {
  const wplatyZnane = Array.isArray(refunds);
  const pozycje = dopasujPozycje(zwrot?.items, zamowienie?.lineItems, gt?.pozycje);
  const kwoty = kwotyZwrotu(pozycje, zamowienie);
  const wplaty = zwrotyWplat(refunds || []);
  const platnosc = zamowienie?.payment || null;
  const fs = gt?.fs || null;
  const karta = oczekiwanaKarta(konto, kwoty.waluta, platnosc?.provider);

  const ostrzezenia = [];
  const dodaj = (kod, tekst) => ostrzezenia.push({ kod, tekst });
  if (zwrot?.rejection) dodaj('odmowa', 'Zwrot wpłaty odrzucony w Allegro.');
  if (wplaty.suma > 0) dodaj('zwrocono', `Wpłata już zwrócona: ${zl(wplaty.suma)} ${kwoty.waluta || ''}`.trim() + '.');
  if (!gt) dodaj('gt', 'GT nie odpowiada — nie wiem, czy jest FS i KFS.');
  else if (!fs) dodaj('brak_fs', 'Nie znalazłem FS do tego zamówienia (po numerze płatności).');
  if (gt && fs && gt.fs_wiecej) dodaj('wiele_fs', 'Do tej płatności jest więcej niż jedna FS — pokazuję najstarszą.');
  if (!wplatyZnane) dodaj('wplaty', 'Nie udało się sprawdzić zwrotów wpłat w Allegro.');
  const kfsJest = !!(gt && fs && (gt.kfs || []).length);
  const zaPobraniem = platnosc?.type === 'CASH_ON_DELIVERY';
  // Pobranie nieodebrane (user 09.12): klient nic nie zapłacił, więc nie ma czego zwracać — zostaje sam wniosek
  // o zwrot prowizji. KFS wystawia biuro jak dotąd; jej obecność to tu informacja, nie uwaga.
  const pobranieNieodebrane = zwrot?.rodzaj === 'nieodebrana' && zaPobraniem;
  if (kfsJest && !pobranieNieodebrane) dodaj('kfs', `Jest już korekta: ${gt.kfs.map((k) => k.numer).join(', ')}.`);
  // KFS bez zwrotu wpłaty: w Subiekcie zwrot zaksięgowany, a klient pieniędzy nie dostał (G5RP/2026, 08.12:
  // KFS 4370 z 07.12, w Allegro tylko wpływ 78,88). Przy pobraniu zwrot idzie przelewem poza Allegro,
  // więc tam brak wpisu niczego nie dowodzi.
  const kfsBezZwrotu = kfsJest && wplatyZnane && wplaty.suma === 0 && !zaPobraniem && !ZROBIONE.has(zwrot?.status);
  if (kfsBezZwrotu) dodaj('kfs_bez_zwrotu', 'KFS jest, ale w Allegro nie ma zwrotu wpłaty — klient nie dostał pieniędzy.');
  // Pozycję „już skorygowaną” wymieniamy tylko przy korekcie CZĘŚCIOWEJ zwrotu — gdy KFS zdjęła wszystko,
  // linia „Jest już korekta” mówi to samo, a lista pozycji tylko zasłaniała ekran (073G/2026, 08.12).
  const skorygowane = pozycje.filter((p) => p.fs && p.fs.ilosc > 0 && p.fs.skorygowano >= p.fs.ilosc);
  for (const p of pozycje) {
    if (gt && fs && !p.fs) dodaj('pozycja_bez_fs', `${p.sku || p.nazwa}: nie ma tego towaru na FS.`);
    if (skorygowane.includes(p) && skorygowane.length < pozycje.length) dodaj('pozycja_skorygowana', `${p.fs.symbol}: cała pozycja FS już skorygowana.`);
  }
  if (fs && karta && fs.karta_nazwa && fs.karta_nazwa !== karta) {
    dodaj('karta', `Karta na FS „${fs.karta_nazwa}”, a z zamówienia wychodzi „${karta}”. KFS weźmie kartę z FS.`);
  }
  if (zaPobraniem) { if (!pobranieNieodebrane) dodaj('platnosc', 'Za pobraniem — zwrot przelewem na konto klienta, poza Allegro (WMS go nie widzi).'); }
  else if (platnosc && platnosc.type && platnosc.type !== 'ONLINE') dodaj('platnosc', `Płatność ${platnosc.type} — zwrot wpłaty może iść poza Allegro Finanse.`);
  if (!(zwrot?.parcels || []).length && !zwrot?.paczka_zamowienia) dodaj('bez_paczki', 'Allegro nie zna listu tej paczki (klient odesłał sam?).');
  if (zwrot?.rodzaj === 'nieodebrana') {
    if (zwrot.status === 'NIEODEBRANA_BRAK') dodaj('nieodebrana_brak', zwrot.sledzenie === 'doreczona'
      ? 'Śledzenie pokazuje doręczenie do klienta. Jeśli klient odesłał paczkę i leży u nas — „Paczka jest u nas”.'
      : 'Śledzenie paczki nie pokazuje zwrotu do nadawcy. Jeśli paczka leży u nas — „Paczka jest u nas”.');
    if (zwrot.ma_zwrot) dodaj('nieodebrana_zwrot', 'Do tego zamówienia klient zgłosił zwrot w Allegro — obsłuż go jako zwrot.');
  }

  // Co z tym zrobić (kolor na Zebrze i filtr na desktopie): obsłużony = pieniądze wróciły do klienta (zwrot
  // wpłaty w Allegro albo status po zwrocie; przy pobraniu wystarczy KFS — przelewu nie widzimy),
  // gotowy = dostarczony i nic do wyjaśnienia, reszta = do wyjaśnienia. Sama KFS bez zwrotu wpłaty przy
  // płatności online to NIE obsłużony (G5RP/2026).
  const liniePozycji = pozycje.map((p) => p.line_item_id).filter(Boolean);
  const zlozone = Array.isArray(prowizja) ? new Set(prowizja.map((c) => c.line_item)) : null;
  const prowizjaStan = pobranieNieodebrane ? {
    znana: !!zlozone,
    zlozone: zlozone ? liniePozycji.filter((id) => zlozone.has(id)).length : null,
    pozycji: liniePozycji.length,
  } : null;
  const obsluzony = pobranieNieodebrane
    ? !!(prowizjaStan.znana && prowizjaStan.pozycji > 0 && prowizjaStan.zlozone >= prowizjaStan.pozycji && kfsJest)
    : ZROBIONE.has(zwrot?.status) || wplaty.suma > 0 || (kfsJest && zaPobraniem);
  const stan = obsluzony ? 'obsluzony' : (zwrot?.status === 'DELIVERED' && !ostrzezenia.length ? 'gotowy' : 'do_wyjasnienia');

  // Czy klient dostał pieniądze — jedno pole dla obu ekranów (prośba usera 08.12: „od razu widać, czy zwrot
  // środków jest zrobiony”). zrobiony = zwrot wpłaty w Allegro albo status Allegro po zwrocie; poza_allegro =
  // pobranie (przelew na konto klienta, Allegro go nie zna); nie_wiem = Allegro nie odpowiedziało.
  const ostatniZwrot = wplaty.lista.filter((r) => r.liczy_sie).map((r) => r.data).filter(Boolean).sort().pop() || null;
  const zwrotWplaty = wplaty.suma > 0 ? { stan: 'zrobiony', kwota: wplaty.suma, waluta: kwoty.waluta, data: ostatniZwrot }
    : ['FINISHED', 'FINISHED_APT', 'COMMISSION_REFUND_CLAIMED', 'COMMISSION_REFUNDED'].includes(zwrot?.status) ? { stan: 'zrobiony', kwota: null, waluta: kwoty.waluta, data: null }
    : pobranieNieodebrane ? { stan: 'nie_dotyczy' }
    : zaPobraniem ? { stan: 'poza_allegro' }
    : !wplatyZnane ? { stan: 'nie_wiem' }
    : { stan: 'brak' };

  return {
    id: zwrot?.id || null,
    stan,
    zwrot_wplaty: zwrotWplaty,
    konto,
    rodzaj: zwrot?.rodzaj || 'zwrot',
    numer: zwrot?.referenceNumber || (zwrot?.rodzaj === 'nieodebrana' ? 'nieodebrana' : null),
    u_nas: zwrot?.u_nas || null,
    sledzenie: zwrot?.sledzenie || null,
    ma_zwrot: !!zwrot?.ma_zwrot,
    // zwrot klienta nienadany, a wróciła paczka z zamówieniem — 'wrocila' (śledzenie) / 'u_nas' (potwierdzenie człowieka)
    paczka_zamowienia: zwrot?.paczka_zamowienia || null,
    status_allegro: zwrot?.status_allegro ? (STATUSY[zwrot.status_allegro] || zwrot.status_allegro) : null,
    u_nas_mozna: uNasMozna(zwrot),
    pobranie_nieodebrane: pobranieNieodebrane,
    prowizja: prowizjaStan,
    zlozone_prowizje: zlozone ? [...zlozone] : null,
    rynek: RYNKI[zwrot?.marketplaceId] || zwrot?.marketplaceId || null,
    status: zwrot?.status || null,
    status_opis: STATUSY[zwrot?.status] || zwrot?.status || '',
    utworzony: zwrot?.createdAt || null,
    dostarczony: dostarczony || null,
    zaktualizowany: zwrot?.updatedAt || null,
    zamowienie_id: zwrot?.orderId || null,
    // Login kupującego (prośba usera 09.12 — szukanie klienta w Sales Center); e-maila i adresu dalej nie podajemy.
    login: zwrot?.buyer?.login || null,
    // Nasz numer zamówienia = numer oryginału ZK, który wpisuje integracja (`p_733380`).
    nr_zamowienia: gt?.zk?.nr_oryg ? String(gt.zk.nr_oryg).replace(/^[pf]_/i, '') : null,   // jak na naklejce: 728370, nie p_728370 (user 09.12)
    zk_numer: gt?.zk?.numer || null,
    paczki: (zwrot?.parcels || []).map((p) => ({
      list: p.waybill || null,
      list_przewoznika: p.transportingWaybill || null,
      przewoznik: p.transportingCarrierId || p.carrierId || null,
    })),
    pozycje,
    kwoty,
    wplaty,
    platnosc: platnosc ? { id: platnosc.id || null, typ: platnosc.type || null, operator: platnosc.provider || null } : null,
    dane_do_przelewu: !!zwrot?.refund?.bankAccount,
    fs: fs ? { id: fs.id, numer: fs.numer, data: fs.data, waluta: fs.waluta, karta_id: fs.karta_id, karta_nazwa: fs.karta_nazwa } : null,
    // Pozycja transportu na FS (usługa TRANSPORT) — potrzebna, gdy zwracamy też koszt dostawy (KFS zdejmuje ją do 0).
    fs_dostawa: fs ? dostawaNaFs(gt?.pozycje) : null,
    kfs: gt ? (gt.kfs || []) : null,
    karta_oczekiwana: karta,
    gt_ok: !!gt,
    ostrzezenia,
  };
}

// Krótki wiersz listy („dostarczone do nas”, „w drodze”) — bez odpytywania zamówienia i GT.
// Data doręczenia paczki zwrotnej do nas z odpowiedzi /order/carriers/{id}/tracking: pierwszy status DELIVERED.
// Allegro nie trzyma jej w samym zwrocie (updatedAt zmienia się wszystkim naraz), a 14 dni na zwrot wpłaty biegnie
// od otrzymania towaru. Brak śledzenia albo brak DELIVERED = null (nie zgadujemy).
function dataDoreczenia(tracking) {
  const daty = [];
  for (const w of tracking?.waybills || []) {
    for (const st of w?.trackingDetails?.statuses || []) {
      if (st?.code === 'DELIVERED' && st.occurredAt && Number.isFinite(Date.parse(st.occurredAt))) daty.push(st.occurredAt);
    }
  }
  return daty.length ? daty.sort()[0] : null;
}

// Pary (przewoźnik, list) do śledzenia: najpierw list Allegro (ALLEGRO ma pełne statusy), potem przewoźnik fizyczny.
function listyDoSledzenia(zwrot) {
  const out = [];
  for (const p of zwrot?.parcels || []) {
    if (p.carrierId && p.waybill) out.push([p.carrierId, p.waybill]);
    if (p.transportingCarrierId && p.transportingWaybill) out.push([p.transportingCarrierId, p.transportingWaybill]);
  }
  return out;
}

function skrotZwrotu(konto, z) {
  return {
    id: z.id,
    konto,
    rodzaj: z.rodzaj || 'zwrot',
    numer: z.referenceNumber || (z.rodzaj === 'nieodebrana' ? 'nieodebrana' : null),
    rynek: RYNKI[z.marketplaceId] || z.marketplaceId || null,
    status: z.status,
    status_opis: STATUSY[z.status] || z.status,
    utworzony: z.createdAt || null,
    dostarczony: z.dostarczony || null,
    zaktualizowany: z.updatedAt || null,
    login: z?.buyer?.login || null,
    pozycje: (z.items || []).map((i) => ({ nazwa: i.name || '', ilosc: Number(i.quantity) || 0, powod: i?.reason?.type || null })),
    przewoznik: (z.parcels || [])[0] ? ((z.parcels[0].transportingCarrierId || z.parcels[0].carrierId) || null) : null,
    list: (z.parcels || [])[0]?.waybill || null,
  };
}

// Pozycja dostawy na FS: usługa (tw_Rodzaj 2) — w FS z Allegro to „TRANSPORT” (tw_Id 29843). Gdy usług jest
// kilka, bierzemy TRANSPORT; bez niego nie zgadujemy.
function dostawaNaFs(pozycjeFs) {
  const uslugi = (pozycjeFs || []).filter((p) => p.tw_rodzaj === 2 && Number(p.ilosc) > 0);
  const t = uslugi.find((p) => normSymbol(p.symbol) === 'TRANSPORT') || (uslugi.length === 1 ? uslugi[0] : null);
  return t ? { tw_id: t.tw_id, lp: t.lp, ilosc: Number(t.ilosc) || 0, cena_waluta: t.cena_waluta != null ? Number(t.cena_waluta) : null,
    skorygowano: Number(t.skorygowano) || 0 } : null;
}

// --- przycisk „Zwróć pieniądze i wystaw KFS” (etap 2, desktop, biuro) --------------------------------------

const PRZYCZYNA_ZWROT_TOWARU = 8;       // sl_PrzyczynaKorekty „zwrot towaru” — tak biuro wystawia KFS do Allegro
// Waluty Allegro (09.12, prośba usera): KFS w walucie FS — kurs Sfera przejmuje z FS, kwota karty i wartość z podglądu
// są w walucie dokumentu (podgląd OKITRADE 09.12: OLL1/2026 SK, FS 138923/K4/2026 → −24,17 EUR, karta
// „Ekajtek-EURO-Allegro-Finance”, kurs 4,4673 jak na FS). Podgląd i tak musi równać się zwrotowi co do grosza.
const WALUTY_PRZYCISKU = new Set(['PLN', 'EUR', 'CZK', 'HUF']);

// Plan obsługi zwrotu z karty (kartaZwrotu). Nic nie wysyła — zwraca, co trzeba zrobić, albo listę powodów,
// dla których przycisku nie ma (wtedy biuro robi to ręcznie jak dotąd). Kwoty liczymy z zamówienia Allegro,
// nie z ekranu; KFS wybiera pozycje FS z dopasowania (symbol / SKU-n / cena).
//   zDostawa — biuro zaznaczyło zwrot kosztu dostawy (ma sens tylko przy zwrocie całego zamówienia).
// Tryb „tylko zwrot wpłaty” (prośba usera 08.12, G5RP/2026): biuro wystawiło KFS ręcznie, a pieniądze w Allegro nie
// wróciły (ostrzeżenie kfs_bez_zwrotu). Przycisk robi wtedy sam zwrot + wniosek o prowizję, a KFS bierze istniejącą —
// pod warunkiem, że jest jedna, pokrywa zwracane sztuki i jej wartość równa się kwocie zwrotu co do grosza.
const UWAGI_TYLKO_ZWROT = new Set(['kfs', 'kfs_bez_zwrotu']);
// Wartość istniejącej KFS w walucie zwrotu. dok_WartBrutto jest w PLN, więc przy walucie bierzemy kwotę karty
// (w walucie dokumentu) — biuro wpisuje na KFS do Allegro całość na kartę. KFS w innej walucie = null (nie porównujemy).
function wartoscKfs(k, waluta) {
  const wk = String(k.waluta || 'PLN').trim() || 'PLN';
  if (wk !== waluta) return null;
  const v = waluta === 'PLN' ? Number(k.wartosc_pln) : Number(k.kwota_karta);
  return Number.isFinite(v) ? zaokr(Math.abs(v)) : null;
}

// Pobranie nieodebrane (user 09.12): klient nic nie zapłacił — bez zwrotu wpłaty. Do zrobienia: wnioski o zwrot
// prowizji na pozycje, które ich nie mają, i KFS, gdy jeszcze jej nie ma — tak jak biuro: cała FS z TRANSPORT,
// przyczyna 8, karta z FS na pełną kwotę (KFS 3878, 4019, 4105, 4164). Jedną istniejącą KFS zapisujemy jako naszą.
function planProwizji(karta) {
  const powody = [];
  if (karta.status !== 'DELIVERED') powody.push('Paczka nie jest jeszcze u nas (' + (karta.status_opis || karta.status) + ').');
  if (karta.stan === 'obsluzony') powody.push('Pobranie już obsłużone: wnioski o prowizję złożone i KFS jest.');
  else if ((karta.ostrzezenia || []).length) powody.push(`Zwrot ma uwagi: ${karta.ostrzezenia.map((o) => o.tekst).join(' ')}`);
  if (!karta.prowizja?.znana) powody.push('Nie udało się sprawdzić w Allegro, czy wnioski o prowizję już są — spróbuj za chwilę.');
  if (!karta.zamowienie_id) powody.push('Brak numeru zamówienia.');
  const pozycje = karta.pozycje || [];
  for (const p of pozycje) if (!p.line_item_id) powody.push(`${p.nazwa}: nie znalazłem pozycji w zamówieniu Allegro.`);
  const kfsy = karta.kfs || [];
  const kfsPotrzebna = karta.gt_ok !== false && kfsy.length === 0;
  const waluta = karta.kwoty?.waluta || null;
  const dostawa = karta.kwoty?.dostawa > 0 ? zaokr(karta.kwoty.dostawa) : 0;
  if (kfsPotrzebna) {
    if (!karta.fs?.id) powody.push('Brak FS do korekty.');
    else {
      if (!karta.fs.karta_id) powody.push('FS bez formy płatności „karta” — KFS nie dostałaby karty.');
      if (karta.fs.waluta && karta.fs.waluta !== waluta) powody.push(`Waluta FS (${karta.fs.waluta}) inna niż zamówienia (${waluta}).`);
      for (const p of pozycje) {
        if (!p.fs) powody.push(`${p.sku || p.nazwa}: nie ma tego towaru na FS.`);
        else if (!(p.ilosc > 0) || p.ilosc > p.fs.ilosc - p.fs.skorygowano) powody.push(`${p.fs.symbol}: ${p.ilosc} szt., a na FS do skorygowania ${p.fs.ilosc - p.fs.skorygowano}.`);
        if (!(p.cena > 0)) powody.push(`${p.sku || p.nazwa}: brak ceny w zamówieniu.`);
      }
      if (dostawa > 0 && (!karta.fs_dostawa || karta.fs_dostawa.skorygowano >= karta.fs_dostawa.ilosc)) powody.push('Na FS nie ma pozycji transportu do skorygowania.');
    }
  }
  if (karta.gt_ok === false) powody.push('GT nie odpowiada — nie wiem, czy KFS już jest.');
  if (powody.length) return { mozna: false, tryb: 'tylko_prowizja', powody };
  const zlozone = new Set(karta.zlozone_prowizje || []);
  const claims = pozycje.filter((p) => !zlozone.has(p.line_item_id)).map((p) => ({ lineItem: { id: p.line_item_id }, quantity: p.ilosc }));
  const towary = zaokr(pozycje.reduce((s, p) => s + (p.cena || 0) * p.ilosc, 0));
  const kwota = kfsPotrzebna ? zaokr(towary + dostawa) : 0;
  let kfs = null;
  if (kfsPotrzebna) {
    const kfsPozycje = pozycje.map((p) => ({ tw_id: p.fs.tw_id, lp: p.fs.lp, ilosc_po: p.fs.ilosc - p.ilosc, przyczyna_id: PRZYCZYNA_ZWROT_TOWARU }));
    if (dostawa > 0) kfsPozycje.push({ tw_id: karta.fs_dostawa.tw_id, lp: karta.fs_dostawa.lp, ilosc_po: 0, przyczyna_id: PRZYCZYNA_ZWROT_TOWARU });
    kfs = { fs_id: Number(karta.fs.id), przyczyna_id: PRZYCZYNA_ZWROT_TOWARU, pozycje: kfsPozycje, platnosc_karta_id: Number(karta.fs.karta_id), platnosc_karta_kwota: kwota };
  }
  return {
    mozna: true, powody: [], tryb: 'tylko_prowizja', kwota, towary, dostawa: kfsPotrzebna ? dostawa : 0, waluta,
    refund: null, claims, kfs,
    kfs_istniejaca: kfsy.length === 1 ? { id: Number(kfsy[0].id), numer: String(kfsy[0].numer).trim(), wartosc: null, waluta: null } : null,
  };
}

// ilosci = { [line_item_id]: szt. } — co FAKTYCZNIE przyszło w paczce, gdy mniej niż zgłoszył klient (7LYN/2026, 10.12:
// klient zgłosił klocki + pingwina, w paczce same klocki). Pozycja z 0 wypada ze zwrotu wpłaty, wniosku i KFS;
// koszt dostawy oddajemy tylko przy zwrocie całego zamówienia, więc częściowa paczka go wyklucza.
function pozycjeWPaczce(pozycje, ilosci) {
  if (!ilosci || typeof ilosci !== 'object') return { pozycje, brakuje: [], blad: null };
  const out = []; const brakuje = []; let blad = null;
  for (const p of pozycje) {
    const surowe = ilosci[p.line_item_id];
    const n = surowe == null || surowe === '' ? p.ilosc : Number(surowe);
    if (!Number.isInteger(n) || n < 0 || n > p.ilosc) { blad = `${p.fs?.symbol || p.sku || p.nazwa}: w paczce może być od 0 do ${p.ilosc} szt.`; continue; }
    if (n < p.ilosc) brakuje.push({ line_item_id: p.line_item_id, symbol: p.fs?.symbol || p.sku || p.nazwa, zgloszono: p.ilosc, przyszlo: n });
    if (n > 0) out.push({ ...p, ilosc: n });
  }
  return { pozycje: out, brakuje, blad };
}

function planObslugi(karta, { zDostawa = false, ilosci = null } = {}) {
  const powody = [];
  if (!karta) return { mozna: false, powody: ['Brak danych zwrotu.'] };
  if (karta.pobranie_nieodebrane) return planProwizji(karta);
  const paczka = pozycjeWPaczce(karta.pozycje || [], karta.rodzaj === 'nieodebrana' ? null : ilosci);
  if (paczka.blad) powody.push(paczka.blad);
  const czesciowy = paczka.brakuje.length > 0;
  const tylkoZwrot = karta.stan === 'do_wyjasnienia' && (karta.ostrzezenia || []).some((o) => o.kod === 'kfs_bez_zwrotu');
  if (karta.status !== 'DELIVERED') powody.push('Paczka nie jest jeszcze u nas (Allegro: ' + (karta.status_opis || karta.status) + ').');
  if (tylkoZwrot) {
    const inne = (karta.ostrzezenia || []).filter((o) => !UWAGI_TYLKO_ZWROT.has(o.kod));
    if (inne.length) powody.push(`Zwrot ma jeszcze inne uwagi: ${inne.map((o) => o.tekst).join(' ')}`);
    if ((karta.kfs || []).length !== 1) powody.push(`Do FS jest ${(karta.kfs || []).length} korekt — który zwrot dotyczy której, rozstrzygnij ręcznie.`);
  } else if (karta.stan !== 'gotowy') powody.push(karta.stan === 'obsluzony' ? 'Zwrot jest już obsłużony.' : 'Zwrot ma uwagi — do ręcznej obsługi.');
  if (!karta.platnosc?.id || karta.platnosc?.typ !== 'ONLINE') powody.push('Płatność nie przez Allegro Finanse — zwrot poza przyciskiem.');
  if (!karta.zamowienie_id) powody.push('Brak numeru zamówienia.');
  const waluta = karta.kwoty?.waluta;
  if (!WALUTY_PRZYCISKU.has(waluta)) powody.push(`Waluta ${waluta || '?'} — przycisk obsługuje PLN, EUR, CZK i HUF.`);
  if (!karta.fs?.id) powody.push('Brak FS do korekty.');
  else if (!tylkoZwrot) {
    if (!karta.fs.karta_id) powody.push('FS bez formy płatności „karta” — KFS nie dostałaby karty.');
    if (karta.fs.waluta && karta.fs.waluta !== waluta) powody.push(`Waluta FS (${karta.fs.waluta}) inna niż zamówienia (${waluta}).`);
  }
  const pozycje = paczka.pozycje;
  if (!pozycje.length) powody.push(czesciowy ? 'W paczce nie ma żadnej pozycji — nie ma czego zwracać.' : 'Zwrot bez pozycji.');
  for (const p of pozycje) {
    if (!p.line_item_id) powody.push(`${p.nazwa}: nie znalazłem pozycji w zamówieniu Allegro.`);
    if (!p.fs) powody.push(`${p.sku || p.nazwa}: nie ma tego towaru na FS.`);
    else if (tylkoZwrot) { if (!(p.ilosc > 0) || p.fs.skorygowano < p.ilosc) powody.push(`${p.fs.symbol}: zwrot ${p.ilosc} szt., a KFS skorygowała ${p.fs.skorygowano}.`); }
    else if (!(p.ilosc > 0) || p.ilosc > p.fs.ilosc - p.fs.skorygowano) powody.push(`${p.fs.symbol}: zwrot ${p.ilosc} szt., a na FS do skorygowania ${p.fs.ilosc - p.fs.skorygowano}.`);
    if (!(p.cena > 0)) powody.push(`${p.sku || p.nazwa}: brak ceny w zamówieniu.`);
  }
  const caly = karta.kwoty?.caly && !czesciowy;
  const dostawa = zDostawa && caly && karta.kwoty?.dostawa > 0 ? zaokr(karta.kwoty.dostawa) : 0;
  if (zDostawa && !caly) powody.push(czesciowy ? 'Koszt dostawy zwracamy tylko przy zwrocie całego zamówienia — w paczce nie ma wszystkiego.'
    : 'Koszt dostawy zwracamy tylko przy zwrocie całego zamówienia.');
  if (!tylkoZwrot && dostawa > 0 && (!karta.fs_dostawa || karta.fs_dostawa.skorygowano >= karta.fs_dostawa.ilosc)) powody.push('Na FS nie ma pozycji transportu do skorygowania.');
  if (powody.length) return { mozna: false, powody, tryb: tylkoZwrot ? 'tylko_zwrot' : 'pelny', brakuje: paczka.brakuje };

  const towary = zaokr(pozycje.reduce((s, p) => s + p.cena * p.ilosc, 0));
  const kwota = zaokr(towary + dostawa);
  if (tylkoZwrot) {
    const k = karta.kfs[0];
    const wartosc = wartoscKfs(k, waluta);
    if (wartosc == null || !(Math.abs(wartosc - kwota) < 0.005)) {
      return { mozna: false, tryb: 'tylko_zwrot', brakuje: paczka.brakuje, powody: [`${String(k.numer).trim()} jest na ${wartosc == null ? '?' : wartosc.toFixed(2)} ${waluta}, a zwrot wpłaty wyszedłby na ${kwota.toFixed(2)} — `
        + (karta.kwoty?.caly && karta.kwoty?.dostawa > 0 && !zDostawa ? 'zaznacz koszt dostawy albo zwróć ręcznie.' : 'zwróć ręcznie w Sales Center.')] };
    }
  }
  const refund = {
    payment: { id: karta.platnosc.id },
    order: { id: karta.zamowienie_id },
    reason: 'REFUND',
    lineItems: pozycje.map((p) => ({ id: p.line_item_id, type: 'QUANTITY', quantity: p.ilosc })),
    ...(dostawa > 0 ? { delivery: { value: { amount: dostawa.toFixed(2), currency: waluta } } } : {}),
  };
  const kfsPozycje = pozycje.map((p) => ({ tw_id: p.fs.tw_id, lp: p.fs.lp, ilosc_po: p.fs.ilosc - p.ilosc, przyczyna_id: PRZYCZYNA_ZWROT_TOWARU }));
  if (dostawa > 0) kfsPozycje.push({ tw_id: karta.fs_dostawa.tw_id, lp: karta.fs_dostawa.lp, ilosc_po: 0, przyczyna_id: PRZYCZYNA_ZWROT_TOWARU });
  const claims = pozycje.map((p) => ({ lineItem: { id: p.line_item_id }, quantity: p.ilosc }));
  if (tylkoZwrot) {
    const k = karta.kfs[0];
    return { mozna: true, powody: [], tryb: 'tylko_zwrot', kwota, towary, dostawa, waluta, refund, claims, kfs: null, pozycje, brakuje: paczka.brakuje,
      kfs_istniejaca: { id: Number(k.id), numer: String(k.numer).trim(), wartosc: wartoscKfs(k, waluta), waluta } };
  }
  return {
    mozna: true,
    powody: [],
    tryb: 'pelny',
    kwota, towary, dostawa, waluta,
    pozycje, brakuje: paczka.brakuje,
    refund,
    claims,
    kfs: {
      fs_id: Number(karta.fs.id),
      przyczyna_id: PRZYCZYNA_ZWROT_TOWARU,
      pozycje: kfsPozycje,
      platnosc_karta_id: Number(karta.fs.karta_id),
      platnosc_karta_kwota: kwota,
    },
  };
}

// Uwagi KFS: payment.id na początku — tak jak w KFS wystawianych ręcznie (Subiekt przepisuje je z FS),
// żeby nic, co czyta pierwsze 36 znaków, nie zauważyło różnicy; dalej klucz WMS-ZWROT do idempotencji.
const kluczKfs = (zwrotId) => `WMS-ZWROT:${zwrotId}`;
function uwagiKfs({ platnoscId, zwrotId, numer, kto, kiedy }) {
  return [platnoscId, kluczKfs(zwrotId), `zwrot ${numer || ''}`.trim(), kto || '', kiedy || ''].filter(Boolean).join(' | ').slice(0, 500);
}

// commandId Allegro (UUID) wyliczany z id zwrotu — ponowione kliknięcie albo zgubiona odpowiedź nie zrobi
// drugiego zwrotu pieniędzy: Allegro przy tym samym commandId oddaje ten sam zwrot.
function commandIdZwrotu(zwrotId, rodzaj = 'refund') {
  const h = require('crypto').createHash('sha1').update(`wms-zwrot:${rodzaj}:${zwrotId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ── Decyzja o towarze po KFS (2026-12-08): dobry → wózek; uszkodzony → wariant U; poprezentacyjny → wariant P;
// reklamacja → MM na K4R. Konwencja wariantów w GT (pomiar OKITRADE 08.12): symbol bazy + „U” / „P”, nazwa bazy +
// „ uszk” / „ popr”, bez EAN-u. Cenę wpisuje biuro (decyzja usera); podpowiedź = Specjalna bazy × średni stosunek
// istniejących wariantów do bazy (U ~84%, P ~75%), w dół do ,99.
const WARIANTY = {
  U: { sufiks: 'U', dopisek: ' uszk', opis: 'uszkodzony', procent: 0.85 },
  P: { sufiks: 'P', dopisek: ' popr', opis: 'poprezentacyjny', procent: 0.75 },
};
const MAX_SYMBOL = 20;   // tw_Symbol varchar(20)
const MAX_NAZWA = 50;    // tw_Nazwa varchar(50)

function symbolWariantu(symbolBazy, sufiks) {
  const s = String(symbolBazy || '').trim();
  if (!s || !WARIANTY[sufiks]) return null;
  return (s + sufiks).length <= MAX_SYMBOL ? s + sufiks : null;
}

// Dopisek zostaje zawsze — przy długiej nazwie ucinamy bazę, nie „ uszk”.
function nazwaWariantu(nazwaBazy, sufiks) {
  const w = WARIANTY[sufiks];
  if (!w) return null;
  const baza = String(nazwaBazy || '').trim().replace(/\s+/g, ' ');
  return (baza.slice(0, MAX_NAZWA - w.dopisek.length).trimEnd() + w.dopisek);
}

function podpowiedzCenyWariantu(specjalnaBazy, sufiks) {
  const w = WARIANTY[sufiks];
  const c = Number(specjalnaBazy);
  if (!w || !(c > 0)) return null;
  const x = Math.floor(c * w.procent + 0.01 + 1e-9) - 0.01;
  return x > 0 ? Math.round(x * 100) / 100 : null;
}

// Klucz montażu (RW bazy → PW wariantu) w uwagach dokumentów — po nim szukamy dokumentów, gdy most nie odpowie.
const kluczWariantu = (zwrotId, twId) => `WMS-MONTAZ:wariant-${String(zwrotId).slice(0, 12)}-${Number(twId)}`;

// Rozmontowanie zestawu ze zwrotu (RW zestawu → PW składników przez most). Ten przedrostek w uwagach PW mówi
// WMS-owi, że składniki leżą na wózku zwrotów (gt-dokumenty: kubełek „zwrot”, nie „przyjęcie wewnętrzne”) —
// powiązania PW → RW (dok_DoDokId), po którym rozpoznajemy rozmontowania z Subiekta, Sfera ustawić nie pozwala.
const PREFIKS_ROZMONTOWANIA = 'WMS-MONTAZ:rozm-';
const kluczRozmontowania = (zwrotId, twId) => `${PREFIKS_ROZMONTOWANIA}${String(zwrotId).slice(0, 12)}-${Number(twId)}`;

// Ile sztuk tego towaru z PZ zwrotu jeszcze „leży w strefie zwrotów” (nie rozłożone, nie zamienione, nie na K4R).
// Decyzja (U/P/K4R) zamyka kubełek zwrotu, więc wolno ją podjąć tylko na nierozłożonej reszcie — towar rozłożony
// na półkę zmienia się z karty produktu, inaczej WMS zdjąłby go z półki, nie ze strefy.
function resztaDoDecyzji(iloscZwrotu, rozlozono) {
  return Math.max(0, (Number(iloscZwrotu) || 0) - (Number(rozlozono) || 0));
}

// Symbole GT z zamówienia (external.id oferty, też bez końcówki -<cyfry>) — do wyboru FS, gdy płatność ma ich kilka.
function symboleZamowienia(zamowienie) {
  const out = new Set();
  for (const l of zamowienie?.lineItems || []) {
    const e = String(l?.offer?.external?.id || '').trim().toUpperCase();
    if (!e) continue;
    out.add(e);
    out.add(e.replace(/-\d+$/, ''));
  }
  return [...out];
}

// FS, na której są towary zamówienia: jedyna z największą liczbą trafionych symboli (> 0). Remis / zero = null.
function fsDlaTowarow(fsy, pozycje, symbole) {
  const szukane = new Set(symbole.map((s) => String(s).trim().toUpperCase()));
  const trafien = new Map();
  for (const p of pozycje) if (szukane.has(String(p.symbol || '').trim().toUpperCase())) trafien.set(Number(p.fs), (trafien.get(Number(p.fs)) || 0) + 1);
  let max = 0, wybrana = null, remis = false;
  for (const f of fsy) {
    const n = trafien.get(Number(f.id)) || 0;
    if (n > max) { max = n; wybrana = f; remis = false; } else if (n === max && n > 0) remis = true;
  }
  return max > 0 && !remis ? wybrana : null;
}

module.exports = {
  symboleZamowienia, fsDlaTowarow,
  STATUSY, POWODY, POWODY_WADA, RYNKI,
  idNieodebranej, czyNieodebrana, zamowienieZId, ocenSledzenie, numerZamowieniaZKodu, kontoZIntegracji, pozycjeWPaczce, zwrotZPaczkaZamowienia, uNasMozna, zwrotNieodebranej,
  kandydaciKodu, wygladaNaNumerZwrotu, dopasujPozycje, kwotyZwrotu, zwrotyWplat, oczekiwanaKarta, kartaZwrotu, skrotZwrotu,
  dostawaNaFs, dataDoreczenia, listyDoSledzenia, planObslugi, uwagiKfs, kluczKfs, commandIdZwrotu, PRZYCZYNA_ZWROT_TOWARU,
  WARIANTY, symbolWariantu, nazwaWariantu, podpowiedzCenyWariantu, kluczWariantu, resztaDoDecyzji,
  PREFIKS_ROZMONTOWANIA, kluczRozmontowania,
};
