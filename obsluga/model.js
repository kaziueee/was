'use strict';

// Obsługa klienta — czysta logika (bez SQLite i sieci; testy test/obsluga-model.test.js).
// Projekt: docs/obsluga-klienta-allegro.md. Kształty danych Allegro potwierdzone sondą na żywo 2026-11-29.
//
// Minimalizacja danych (projekt, „Kontekst przy wątku”): z zamówienia bierzemy WYŁĄCZNIE to, czego potrzebuje
// odpowiedź — status, rynek, metodę dostawy, pozycje, kwotę, przesyłki. Bez imienia, nazwiska, adresu, telefonu
// i e-maila kupującego. Login zostaje, bo po nim wątek łączy się z zamówieniem.

// Role autorów wiadomości (sonda): BUYER, SELLER, CONSULTANT (obsługa Allegro), CHATBOT, SYSTEM.
// Uczestnik wątku bywa też USER (pisze ktoś, kto u nas nie kupił — pytanie przed zakupem).
// „Czeka na nas” = ostatnia wiadomość od człowieka po drugiej stronie. Chatbot i system tylko informują —
// nie zmieniają tego, kto ma ruch.
const ROLE_KLIENTA = new Set(['BUYER', 'USER', 'CONSULTANT']);
const ROLE_INFORMACYJNE = new Set(['CHATBOT', 'SYSTEM']);

const czas = (x) => (x ? Date.parse(x) : NaN);

// Rozmówca = uczestnik inny niż nasze konto (login z pricing/allegro.js KONTA).
function rozmowca(watek, loginKonta) {
  const lista = Array.isArray(watek?.participants) ? watek.participants : [];
  const l = String(loginKonta || '').toLowerCase();
  return lista.find((p) => String(p?.login || '').toLowerCase() !== l) || null;
}

// Wątek z API (beta.v1) → wiersz tabeli `watki` (bez pól liczonych z wiadomości).
function watekZApi(w, konto, loginKonta) {
  if (!w?.id) return null;
  const r = rozmowca(w, loginKonta);
  const zam = Array.isArray(w.orders) && w.orders[0]?.id ? String(w.orders[0].id) : null;
  return {
    id: String(w.id), konto,
    typ: w.type || null, podtyp: w.subType || null, status: w.status || null,
    przeczytany: w.read === true ? 1 : w.read === false ? 0 : null,
    utworzony: w.createdAt || null, ostatnia: w.lastMessageDateTime || null,
    rozmowca_login: r?.login || null, rozmowca_rola: r?.role || null,
    zamowienie_id: zam,
  };
}

// Wiadomość z API → wiersz `wiadomosci`. Tekst zapisujemy w całości (do 2000 znaków — limit Allegro).
function wiadomoscZApi(m, konto, watekId) {
  if (!m?.id) return null;
  const zal = Array.isArray(m.attachments) ? m.attachments.map((a) => ({
    id: a?.id ?? null, nazwa: a?.fileName ?? a?.name ?? null, typ: a?.mimeType ?? null, rozmiar: a?.size ?? null,
  })) : [];
  return {
    id: String(m.id), watek_id: String(m.thread?.id || watekId), konto,
    czas: m.createdAt || null, typ: m.type || null, status: m.status || null,
    autor_login: m.author?.login || null, autor_rola: m.author?.role || null,
    tekst: typeof m.text === 'string' ? m.text : '',
    temat: m.subject || null,
    oferta_id: m.relatesTo?.offer?.id ? String(m.relatesTo.offer.id) : null,
    zamowienie_id: m.relatesTo?.order?.id ? String(m.relatesTo.order.id) : null,
    zalaczniki: JSON.stringify(zal),
    ma_dodatkowe: m.hasAdditionalAttachments ? 1 : 0,
  };
}

// Kto ma ruch w wątku, z wiadomości posortowanych dowolnie. → { czeka, ostatni_autor, ostatnia_od_klienta }
// Zamknięty wątek nie czeka (Problem z zakupem zamknięty przez Allegro / kupującego).
function stanRozmowy(wiadomosci, { status = null } = {}) {
  const ludzkie = (wiadomosci || [])
    .filter((m) => m && !ROLE_INFORMACYJNE.has(m.autor_rola) && Number.isFinite(czas(m.czas)))
    .sort((a, b) => czas(a.czas) - czas(b.czas));
  const ost = ludzkie[ludzkie.length - 1] || null;
  const odKlienta = [...ludzkie].reverse().find((m) => ROLE_KLIENTA.has(m.autor_rola)) || null;
  const czeka = !!ost && ROLE_KLIENTA.has(ost.autor_rola) && status !== 'CLOSED';
  return { czeka: czeka ? 1 : 0, ostatni_autor: ost?.autor_rola || null, ostatnia_od_klienta: odKlienta?.czas || null };
}

// Czy wątek trzeba dociągnąć: nowy albo zmieniła się data ostatniej wiadomości.
function trzebaPobracWiadomosci(zapisany, zApi) {
  if (!zapisany) return true;
  return String(zapisany.ostatnia || '') !== String(zApi.ostatnia || '');
}

// Sprawa z /sale/issues (beta.v1) → wiersz `sprawy`.
function sprawaZApi(s, konto) {
  if (!s?.id) return null;
  const ocz = Array.isArray(s.expectations) ? s.expectations.map((e) => e?.name).filter(Boolean) : [];
  return {
    id: String(s.id), konto,
    typ: s.type || null, numer: s.referenceNumber || null, temat: s.subject || null,
    status: s.currentState?.status || null,
    termin_statusu: s.currentState?.statusDueDate || null,
    termin_decyzji: s.decisionDueDate || null,
    czat_aktywny: s.currentState?.chatActive === true ? 1 : 0,
    zwrot_wymagany: s.currentState?.returnRequired === true ? 1 : s.currentState?.returnRequired === false ? 0 : null,
    otwarto: s.openedDate || null,
    zamowienie_id: s.checkoutForm?.id ? String(s.checkoutForm.id) : null,
    kupujacy_login: s.buyer?.login || null,
    oferta_id: s.offer?.id ? String(s.offer.id) : null,
    ilosc: Number.isFinite(Number(s.offer?.quantity)) ? Number(s.offer.quantity) : null,
    powod: s.reason?.type || null,
    powod_opis: s.reason?.description || null,
    oczekiwania: JSON.stringify(ocz),
    wiadomosci: Number(s.chat?.messagesCount) || 0,
    ostatnia: s.chat?.lastMessage?.createdAt || null,
  };
}

// Wiadomość z rozmowy w sprawie (/sale/issues/{id}/chat — sonda 2026-11-29: id, text, attachments[{fileName, url}],
// author{login, role}, createdAt; role BUYER / SELLER / SYSTEM / ADMIN = mediator Allegro). Adresu załącznika nie trzymamy (link z tokenem Allegro).
function wiadomoscSprawyZApi(m, konto, sprawaId) {
  if (!m?.id) return null;
  const zal = Array.isArray(m.attachments) ? m.attachments.map((a) => ({ nazwa: a?.fileName ?? null })) : [];
  return {
    id: String(m.id), sprawa_id: String(sprawaId), konto,
    czas: m.createdAt || null, autor_login: m.author?.login || null, autor_rola: m.author?.role || null,
    tekst: typeof m.text === 'string' ? m.text : '', zalaczniki: JSON.stringify(zal),
  };
}

// Kto ma ruch w sprawie. Reklamacja złożona (CLAIM_SUBMITTED) czeka na naszą DECYZJĘ zawsze, niezależnie od rozmowy;
// poza tym — jak w wątku: ostatnia nie-systemowa wiadomość od kupującego, a czat jest jeszcze otwarty.
const SPRAWY_DO_DECYZJI = new Set(['CLAIM_SUBMITTED']);
function stanSprawy(sprawa, wiadomosci) {
  const ludzkie = (wiadomosci || []).filter((x) => x && x.autor_rola !== 'SYSTEM' && Number.isFinite(czas(x.czas)))
    .sort((a, b) => czas(a.czas) - czas(b.czas));
  const ost = ludzkie[ludzkie.length - 1] || null;
  const decyzja = SPRAWY_DO_DECYZJI.has(sprawa?.status);
  // ADMIN = mediator Allegro w sprawie (sonda 2026-11-29: 25 takich wiadomości) — jego pytanie też czeka na nas.
  const rozmowa = !!ost && (ost.autor_rola === 'BUYER' || ost.autor_rola === 'ADMIN') && sprawa?.czat_aktywny === 1;
  return { czeka: decyzja || rozmowa ? 1 : 0, ostatni_autor: ost?.autor_rola || null };
}

// Rozmowę w sprawie dociągamy, gdy sprawa nowa albo zmieniła się liczba wiadomości / data ostatniej.
function trzebaPobracRozmoweSprawy(zapisana, zApi) {
  if (!zapisana || !zapisana.rozmowa_pobrano) return true;
  return Number(zapisana.wiadomosci) !== Number(zApi.wiadomosci) || String(zapisana.ostatnia || '') !== String(zApi.ostatnia || '');
}

// Zamówienie (checkout form) → wiersz `zamowienia`, TYLKO pola potrzebne do odpowiedzi.
function zamowienieZApi(o, konto) {
  if (!o?.id) return null;
  const pozycje = (Array.isArray(o.lineItems) ? o.lineItems : []).map((l) => ({
    oferta_id: l?.offer?.id ? String(l.offer.id) : null,
    nazwa: l?.offer?.name || null,
    ilosc: Number(l?.quantity) || 0,
    cena: l?.price?.amount != null ? Number(l.price.amount) : null,
    waluta: l?.price?.currency || null,
    kupiono: l?.boughtAt || null,
  }));
  const daty = pozycje.map((p) => p.kupiono).filter(Boolean).sort();
  return {
    id: String(o.id), konto,
    kupujacy_login: o.buyer?.login || null,
    status: o.status || null,
    realizacja: o.fulfillment?.status || null,
    rynek: o.marketplace?.id || null,
    dostawa: o.delivery?.method?.name || null,
    kwota: o.summary?.totalToPay?.amount != null ? Number(o.summary.totalToPay.amount) : null,
    waluta: o.summary?.totalToPay?.currency || null,
    kupiono: daty[0] || null,
    zmieniono: o.updatedAt || null,
    pozycje: JSON.stringify(pozycje),
  };
}

// Odpowiedź śledzenia → { status, czas, opis } ostatniego zdarzenia albo null.
function ostatniStatus(waybillZApi) {
  const st = waybillZApi?.trackingDetails?.statuses;
  if (!Array.isArray(st) || !st.length) return null;
  const z = st.map((x) => ({ status: x?.code || null, czas: x?.occurredAt || x?.occurredDate || null, opis: x?.description || null }))
    .filter((x) => x.status);
  if (!z.length) return null;
  z.sort((a, b) => (czas(a.czas) || 0) - (czas(b.czas) || 0));
  return z[z.length - 1];
}

// Czy śledzenie trzeba odświeżyć. Doręczona przesyłka się nie zmienia; reszta — co `coMs` (domyślnie 30 min).
const KONCOWE = new Set(['DELIVERED', 'RETURNED']);
function trzebaSledzic(zapisana, teraz = Date.now(), coMs = 30 * 60_000) {
  if (!zapisana) return true;
  if (KONCOWE.has(zapisana.status)) return false;
  const t = czas(zapisana.sprawdzono);
  return !Number.isFinite(t) || teraz - t >= coMs;
}

// Od kiedy synchronizować: ostatnia udana synchronizacja minus zakładka; za pierwszym razem `dniStart` wstecz.
function oknoOd(znacznik, { teraz = Date.now(), dniStart = 60, zakladkaMs = 15 * 60_000 } = {}) {
  const t = czas(znacznik);
  return Number.isFinite(t) ? t - zakladkaMs : teraz - dniStart * 86400e3;
}

module.exports = {
  ROLE_KLIENTA, ROLE_INFORMACYJNE,
  rozmowca, watekZApi, wiadomoscZApi, stanRozmowy, trzebaPobracWiadomosci,
  sprawaZApi, wiadomoscSprawyZApi, stanSprawy, trzebaPobracRozmoweSprawy, zamowienieZApi, ostatniStatus, trzebaSledzic, oknoOd,
};
