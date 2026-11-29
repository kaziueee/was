'use strict';

// Ekran „Obsługa” — wątki Centrum Wiadomości Allegro obu kont z kontekstem (zamówienie, przesyłka, towar).
// PODGLĄD: nic stąd nie wysyła. Dane z GET /api/obsluga/* (routes/obsluga.js ← db/obsluga.db ← worker WMS-Pricing).
// Projekt: docs/obsluga-klienta-allegro.md. Plik ładuje się PRZED app.js i używa jego `el`/`api` dopiero przy wywołaniu;
// app.js woła odswiezObsluge() przy pierwszym wejściu na #obsluga.

let obWidok = 'czeka', obKonto = '', obKanal = '', obSzukaj = '', obWybrany = null, obWybranaSprawa = null, obNr = 0, obNrWatku = 0, obTimer = null;

const OB_PODTYP = {
  PACKAGE_DELAYED: 'paczka się spóźnia', PACKAGE_LOST: 'paczka zaginęła', PACKAGE_DAMAGED: 'paczka uszkodzona',
  PRODUCT_ARRIVED_DAMAGED: 'produkt uszkodzony', NO_PRODUCT_IN_THE_SHIPMENT: 'brak produktu w przesyłce',
  PROBLEM_WITH_SENDING_PRODUCT_BACK: 'problem z odesłaniem', NO_REFUND: 'brak zwrotu pieniędzy',
  NO_DOCUMENTATIONS: 'brak dokumentów', OTHER: 'inny problem',
};
const OB_ROLA = {
  BUYER: 'klient', USER: 'klient (bez zakupu)', SELLER: 'my', CONSULTANT: 'obsługa Allegro', ADMIN: 'Allegro (mediator)', CHATBOT: 'chatbot Allegro', SYSTEM: 'Allegro (system)',
};
const OB_REALIZACJA = {
  NEW: 'nowe', PROCESSING: 'w realizacji', READY_FOR_SHIPMENT: 'gotowe do wysyłki', READY_FOR_PICKUP: 'gotowe do odbioru',
  SENT: 'wysłane', PICKED_UP: 'odebrane', CANCELLED: 'anulowane', SUSPENDED: 'wstrzymane', RETURNED: 'zwrócone',
};
const OB_SLEDZENIE = {
  DELIVERED: ['doręczona', 'badge-ok'], IN_TRANSIT: ['w drodze', 'badge-info'], AVAILABLE_FOR_PICKUP: ['do odbioru', 'badge-info'],
  PENDING: ['nadana — czeka na przewoźnika', 'badge-neutral'], ISSUE: ['problem u przewoźnika', 'badge-err'],
  RETURNED: ['zwrócona do nas', 'badge-warn'],
};
const OB_SPRAWA = {
  CLAIM_SUBMITTED: ['reklamacja — czeka na decyzję', 'badge-err'], CLAIM_ACCEPTED: ['reklamacja uznana', 'badge-ok'],
  CLAIM_REJECTED: ['reklamacja odrzucona', 'badge-neutral'], DISPUTE_CLOSED: ['dyskusja zamknięta', 'badge-neutral'],
};
const OB_OCZEKIWANIE = { REFUND: 'zwrot pieniędzy', EXCHANGE: 'wymiana', REPAIR: 'naprawa', DIFFERENCE_REFUND: 'zwrot różnicy' };
const OB_RYNEK = { 'allegro-pl': 'PL', 'allegro-cz': 'CZ', 'allegro-sk': 'SK', 'allegro-hu': 'HU' };
const OB_KANAL = { amazon: 'Amazon', kaufland: 'Kaufland', empik: 'Empik', emag: 'eMAG', sklep: 'sklep', mail: 'e-mail' };
// Gdzie się odpowiada (ekran tylko podpowiada — wysyła człowiek).
const OB_GDZIE = {
  allegro: 'Odpowiadasz w panelu Allegro albo mailem na powiadomienie.',
  amazon: 'Odpowiadasz mailem na ten wątek (Odpowiedz w Thunderbirdzie — trafi do kupującego przez Amazon) albo w Seller Central.',
  kaufland: 'Odpowiadasz w panelu Kaufland (zgłoszenia) albo mailem na tę wiadomość.',
  empik: 'Odpowiadasz w panelu Empik (wiadomości do zamówienia).',
  sklep: 'Odpowiadasz mailem na adres klienta z formularza.',
  mail: 'Odpowiadasz w Thunderbirdzie (Odpowiedz).',
};
const obKanalBadge = (w) => (w.kanal && w.kanal !== 'allegro'
  ? `<span class="badge badge-info">${obEsc(OB_KANAL[w.kanal] || w.kanal)}${w.rynek_watku || (w.kanal === 'amazon' && w.rynek) ? ' ' + obEsc(w.rynek_watku || w.rynek) : ''}</span>` : '');

const obEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Allegro podaje czas w ISO z „Z” (UTC) — przeglądarka sama przelicza na czas lokalny.
function obCzas(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d)) return '–';
  const dwie = (n) => String(n).padStart(2, '0');
  const dzis = new Date();
  const tenSamDzien = d.toDateString() === dzis.toDateString();
  return (tenSamDzien ? 'dziś' : `${dwie(d.getDate())}.${dwie(d.getMonth() + 1)}`) + ` ${dwie(d.getHours())}:${dwie(d.getMinutes())}`;
}
function obIleTemu(iso) {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const h = (Date.now() - t) / 3600e3;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} dni`;
}
const obKwota = (x, w) => (x == null ? '–' : `${Number(x).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${w || ''}`.trim());
const obBadge = ([tekst, klasa]) => `<span class="badge ${klasa}">${obEsc(tekst)}</span>`;

// Wejście prosto na #obsluga rysuje panel, zanim auth.js rozpozna sesję (401 „Wymagane logowanie”) — po zalogowaniu
// wczytujemy jeszcze raz, jeśli ekran był już otwierany.
window.addEventListener('wms-zalogowano', () => { if (obPodlacz.zrobione) odswiezObsluge(); });

async function odswiezObsluge() {
  obPodlacz();
  await Promise.all([obPodsumowanie(), obLista()]);
  if (obWybrany) obPokazWatek(obWybrany, { cicho: true });
  else if (obWybranaSprawa) obPokazSprawe(obWybranaSprawa, { cicho: true });
}

function obPodlacz() {
  if (obPodlacz.zrobione) return;
  obPodlacz.zrobione = true;
  el('ob-konto').addEventListener('change', (e) => { obKonto = e.target.value; obLista(); });
  el('ob-kanal').addEventListener('change', (e) => { obKanal = e.target.value; obLista(); });
  let t = null;
  el('ob-szukaj').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { obSzukaj = e.target.value.trim(); obLista(); }, 300); });
  el('ob-odswiez').addEventListener('click', () => odswiezObsluge());
  el('ob-widoki').addEventListener('click', (e) => {
    const a = e.target.closest('[data-widok]');
    if (!a) return;
    e.preventDefault();
    obWidok = a.dataset.widok;
    el('ob-widoki').querySelectorAll('[data-widok]').forEach((x) => x.classList.toggle('aktywna', x === a));
    obLista();
  });
  el('ob-lista').addEventListener('click', (e) => {
    const w = e.target.closest('[data-watek]');
    if (w) return obPokazWatek(w.dataset.watek);
    const s = e.target.closest('[data-sprawa]');
    if (s) obPokazSprawe(s.dataset.sprawa);
  });
  el('ob-watek').addEventListener('click', (e) => {
    const zr = e.target.closest('[data-zrozum]');
    if (zr) { obZrozum(zr.dataset.zrozum, zr.dataset.id); return; }
    const sz = e.target.closest('[data-szkic]');
    if (sz) { obPrzygotujSzkic(sz.dataset.szkic, sz.dataset.id); return; }
    const kop = e.target.closest('[data-kopiuj]');
    if (kop) { obKopiuj(kop); return; }
    const w = e.target.closest('[data-idz-watek]');
    if (w) { e.preventDefault(); obPokazWatek(w.dataset.idzWatek); return; }
    const z = e.target.closest('[data-zalatwione]');
    if (z) { z.disabled = true; obOznaczZalatwione(z.dataset.zalatwione, z.dataset.cofnij === '1'); }
  });
  // Synchronizacja chodzi co ~2 min — lista odświeża się sama co minutę, gdy ekran jest widoczny.
  obTimer = setInterval(() => {
    if (document.hidden || el('panel-obsluga').classList.contains('hidden')) return;
    obPodsumowanie(); obLista({ cicho: true });
  }, 60_000);
}

async function obPodsumowanie() {
  try {
    const d = await api('/api/obsluga/podsumowanie');
    const kafle = d.konta.map((k) => {
      const dd = k.sprawy?.do_decyzji || 0;
      const rozm = (k.sprawy?.czeka || 0) - dd;      // sprawy, w których klient / mediator czeka na odpowiedź
      const spr = (dd ? ` · <b>${dd}</b> reklamacj${dd === 1 ? 'a' : 'e'} do decyzji${k.sprawy.najblizszy_termin ? ` (najbliższy termin ${obCzas(k.sprawy.najblizszy_termin)})` : ''}` : '')
        + (rozm > 0 ? ` · ${rozm} w reklamacjach/dyskusjach czeka na odpowiedź` : '');
      const najst = k.najstarsze_czeka ? ` · najstarszy ${obIleTemu(k.najstarsze_czeka)}` : '';
      return `<div class="ob-kafel${k.czeka || k.sprawy?.czeka ? ' ob-kafel-czeka' : ''}"><b>${obEsc(k.nazwa)}</b>: ${k.czeka || 0} czeka na nas`
        + `${k.czeka_problem ? ` (w tym ${k.czeka_problem} problem z zakupem)` : ''}${najst}${spr}</div>`;
    });
    const s = d.synchronizacja;
    const bledy = s?.wynik?.filter((x) => x.blad || x.bledy) || [];
    kafle.push(`<div class="ob-sync">${s ? `synchronizacja ${obCzas(s.czas)}` : 'synchronizacja jeszcze nie ruszyła'}`
      + `${bledy.length ? ` · <span class="ob-blad">błędy: ${obEsc(bledy.map((x) => x.konto).join(', '))}</span>` : ''}</div>`);
    el('ob-podsumowanie').innerHTML = kafle.join('');
  } catch (e) {
    el('ob-podsumowanie').innerHTML = `<div class="ob-blad">${obEsc(e.message)}</div>`;
  }
}

async function obLista({ cicho = false } = {}) {
  if (obWidok === 'sprawy') return obListaSpraw({ cicho });
  const nr = ++obNr;
  if (!cicho) el('ob-lista').innerHTML = '<p class="hint">Wczytuję…</p>';
  const q = new URLSearchParams({ widok: obWidok, limit: 300 });
  if (obKonto) q.set('konto', obKonto);
  if (obKanal) q.set('kanal', obKanal);
  if (obSzukaj) q.set('szukaj', obSzukaj);
  try {
    const d = await api('/api/obsluga/watki?' + q);
    if (nr !== obNr) return;
    if (!d.watki.length) {
      el('ob-lista').innerHTML = `<p class="hint">${obWidok === 'czeka' ? 'Nic nie czeka na odpowiedź.' : obWidok === 'zalatwione' ? 'Nic nie oznaczono jako załatwione.' : 'Brak wątków.'}</p>`;
      return;
    }
    el('ob-lista').innerHTML = d.watki.map(obWierszListy).join('');
  } catch (e) {
    if (nr === obNr) el('ob-lista').innerHTML = `<p class="hint ob-blad">${obEsc(e.message)}</p>`;
  }
}

function obWierszListy(w) {
  const problem = w.typ === 'POST_PURCHASE_ISSUE'
    ? `<span class="badge badge-err">${obEsc(OB_PODTYP[w.podtyp] || 'problem z zakupem')}</span>` : '';
  const rynek = w.rynek && (!w.kanal || w.kanal === 'allegro') ? `<span class="badge badge-neutral">${obEsc(OB_RYNEK[w.rynek] || w.rynek)}</span>` : '';
  const kiedy = w.czeka ? `<span class="ob-czeka">czeka ${obIleTemu(w.ostatnia_od_klienta)}</span>`
    : w.zalatwione ? `<span class="ob-szary">✓ ${obEsc(w.zalatwione_przez || '')} ${obCzas(w.zalatwione)}</span>` : `<span class="ob-szary">${obCzas(w.ostatnia)}</span>`;
  const zamkniety = w.status === 'CLOSED' ? '<span class="badge badge-neutral">zamknięty</span>' : '';
  return `<div class="ob-wiersz${w.id === obWybrany ? ' ob-wybrany' : ''}" data-watek="${obEsc(w.id)}">
    <div class="ob-wiersz-gora"><b>${obEsc(w.rozmowca_login || '(bez loginu)')}</b> <span class="ob-szary">${obEsc(w.konto_nazwa)}</span> ${obKanalBadge(w)} ${rynek} ${problem} ${zamkniety}<span class="ob-prawo">${kiedy}</span></div>
    ${w.temat && w.kanal && w.kanal !== 'allegro' ? `<div class="ob-wiersz-tekst"><b>${obEsc(w.temat)}</b></div>` : ''}
    <div class="ob-wiersz-tekst">${w.ostatni_autor === 'SELLER' ? '<span class="ob-szary">my: </span>' : ''}${obEsc(w.ostatni_tekst || '')}</div>
  </div>`;
}

async function obPokazWatek(id, { cicho = false } = {}) {
  obWybrany = id; obWybranaSprawa = null;
  el('ob-lista').querySelectorAll('[data-watek]').forEach((x) => x.classList.toggle('ob-wybrany', x.dataset.watek === id));
  const nr = ++obNrWatku;
  if (!cicho) el('ob-watek').innerHTML = '<p class="hint">Wczytuję wątek…</p>';
  try {
    const d = await api('/api/obsluga/watki/' + encodeURIComponent(id));
    if (nr !== obNrWatku) return;
    el('ob-watek').innerHTML = obWidokWatku(d);
    const rozmowa = el('ob-watek').querySelector('.ob-rozmowa');
    if (rozmowa && !cicho) rozmowa.scrollTop = rozmowa.scrollHeight;
  } catch (e) {
    if (nr === obNrWatku) el('ob-watek').innerHTML = `<p class="hint ob-blad">${obEsc(e.message)}</p>`;
  }
}

function obWidokWatku(d) {
  const w = d.watek;
  const naglowek = `<div class="ob-watek-naglowek">
    <b>${obEsc(w.rozmowca_login || '(bez loginu)')}</b> · ${obEsc(w.konto_nazwa)} ${obKanalBadge(w)}
    ${w.zamowienie_id && w.kanal && w.kanal !== 'allegro' ? `<span class="ob-szary">zamówienie ${obEsc(w.zamowienie_id)}</span>` : ''}
    ${w.typ === 'POST_PURCHASE_ISSUE' ? `<span class="badge badge-err">Problem z zakupem: ${obEsc(OB_PODTYP[w.podtyp] || w.podtyp || '')}</span>` : ''}
    ${w.status === 'CLOSED' ? '<span class="badge badge-neutral">zamknięty</span>' : ''}
    ${w.czeka ? `<span class="badge badge-warn">czeka na nas ${obIleTemu(w.ostatnia_od_klienta)}</span>` : '<span class="badge badge-ok">nie czeka</span>'}
    ${obPrzyciskZalatwione(w)}
  </div>`;
  const temat = w.temat && w.kanal !== 'allegro' ? `<div class="ob-wiad-temat">${obEsc(w.temat)}</div>` : '';
  const gdzie = `<p class="hint ob-uwaga">${obEsc(OB_GDZIE[w.kanal || 'allegro'] || '')}</p>`;
  const ucieta = (w.kanal || 'allegro') === 'allegro' && d.wiadomosci.length >= 20
    ? '<p class="hint">Allegro oddaje 20 ostatnich wiadomości wątku — starsze mogą tu nie być widoczne. Całość: panel Allegro.</p>' : '';
  const rozmowa = `${obPodsumowanieBox(d, 'watek', w.id)}<div class="ob-rozmowa">${ucieta}${d.wiadomosci.map((m) => obWiadomosc(m, d.tlumaczenia)).join('') || '<p class="hint">Brak wiadomości.</p>'}</div>`;
  return `${naglowek}${temat}${gdzie}<div class="ob-watek-uklad"><div>${rozmowa}${obSzkicBox(d, 'watek', w.id)}</div><div class="ob-kontekst">${obKontekst(d)}</div></div>`;
}

// „Załatwione” = zdejmij z „Czeka na nas” bez wysyłki (np. samo „dziękuję”). Wraca przy nowej wiadomości klienta.
function obPrzyciskZalatwione(w) {
  if (w.czeka) {
    return `<button type="button" class="btn btn-small ob-prawo" data-zalatwione="${obEsc(w.id)}"
      title="Nie wymaga odpowiedzi — zdejmij z „Czeka na nas”. Klient nic nie dostaje; wątek wróci, gdy znowu napisze.">✓ Załatwione</button>`;
  }
  if (w.zalatwione && w.ostatnia_od_klienta && w.ostatnia_od_klienta <= w.zalatwione) {
    return `<span class="ob-prawo ob-szary">załatwione: ${obEsc(w.zalatwione_przez || '?')}, ${obCzas(w.zalatwione)}
      <button type="button" class="btn btn-small" data-zalatwione="${obEsc(w.id)}" data-cofnij="1">Cofnij</button></span>`;
  }
  return '';
}

async function obOznaczZalatwione(id, cofnij) {
  try {
    await api(`/api/obsluga/watki/${encodeURIComponent(id)}/zalatwione`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cofnij: !!cofnij }),
    });
    await Promise.all([obPodsumowanie(), obLista({ cicho: true }), obPokazWatek(id, { cicho: true })]);
  } catch (e) {
    if (typeof pokazKomunikat === 'function') pokazKomunikat(e.message, 'blad'); else alert(e.message);
  }
}

function obWiadomosc(m, tlumaczenia = {}) {
  const nasza = m.autor_rola === 'SELLER';
  const info = m.autor_rola === 'CHATBOT' || m.autor_rola === 'SYSTEM';
  const klasa = nasza ? 'ob-wiad-my' : info ? 'ob-wiad-info' : (m.autor_rola === 'CONSULTANT' || m.autor_rola === 'ADMIN') ? 'ob-wiad-allegro' : 'ob-wiad-klient';
  const zal = (m.zalaczniki || []).length
    ? `<div class="ob-zal">📎 ${m.zalaczniki.map((z) => obEsc(z.nazwa || 'załącznik')).join(', ')} <span class="ob-szary">(podgląd ${m.typ === 'EMAIL' ? 'w poczcie' : 'w panelu Allegro'})</span></div>` : '';
  const typ = m.typ === 'MAIL' ? ' · mailem' : m.typ === 'ASK_QUESTION' ? ' · pytanie o ofertę' : m.typ === 'EMAIL' && m.autor_login ? ` · ${obEsc(m.autor_login)}` : '';
  return `<div class="ob-wiad ${klasa}">
    <div class="ob-wiad-gora">${obEsc(OB_ROLA[m.autor_rola] || m.autor_rola || '?')}${typ} · ${obCzas(m.czas)}</div>
    ${m.temat ? `<div class="ob-wiad-temat">${obEsc(m.temat)}</div>` : ''}
    <div class="ob-wiad-tekst">${obEsc(m.tekst)}</div>
    ${tlumaczenia[m.id] ? `<div class="ob-tlum"><span class="ob-szary">PL:</span> ${obEsc(tlumaczenia[m.id])}</div>` : ''}${zal}
  </div>`;
}

// Podsumowanie wątku (AI) nad rozmową + przycisk tłumaczenia. Nieaktualne = od podsumowania doszły wiadomości.
function obPodsumowanieBox(d, rodzaj, id) {
  if (!d.ai) return '';
  const p = d.podsumowanie;
  const lista = (tytul, x, klasa) => (x && x.length ? `<div class="${klasa}"><b>${tytul}</b><ul>${x.map((y) => `<li>${obEsc(y)}</li>`).join('')}</ul></div>` : '');
  return `<div class="ob-podsum" id="ob-podsum">
    <div class="ob-szkic-gora"><b>Podsumowanie</b>
      ${p ? `<span class="ob-szary ob-maly">${obEsc(formatDatetime(p.czas))}${p.aktualne ? '' : ' · <span class="ob-blad">doszły nowe wiadomości</span>'}</span>` : ''}
      <button type="button" class="btn btn-small ob-prawo" data-zrozum="${rodzaj}" data-id="${obEsc(id)}">🌐 ${p ? 'Odśwież' : 'Przetłumacz i podsumuj'}</button>
    </div>
    <div id="ob-podsum-wynik">${p ? `<div class="ob-wiad-tekst">${obEsc(p.tekst)}</div>${lista('Otwarte:', p.otwarte, 'ob-otwarte')}${lista('Uwaga:', p.uwagi, 'ob-potrzebuje')}` : ''}</div>
  </div>`;
}

async function obZrozum(rodzaj, id) {
  const przycisk = el('ob-podsum')?.querySelector('[data-zrozum]');
  if (przycisk) { przycisk.disabled = true; przycisk.textContent = '🌐 Tłumaczę…'; }
  try {
    await api(`/api/obsluga/${rodzaj === 'sprawa' ? 'sprawy' : 'watki'}/${encodeURIComponent(id)}/zrozum`, { method: 'POST' });
    // Przerysowujemy cały widok — tłumaczenia lądują pod każdą wiadomością (o ile wciąż oglądamy ten sam wątek).
    if (rodzaj === 'sprawa' && obWybranaSprawa === id) await obPokazSprawe(id, { cicho: true });
    if (rodzaj === 'watek' && obWybrany === id) await obPokazWatek(id, { cicho: true });
  } catch (e) {
    if (el('ob-podsum-wynik')) el('ob-podsum-wynik').innerHTML = `<p class="hint ob-blad">${obEsc(e.message)}</p>`;
    const p = el('ob-podsum')?.querySelector('[data-zrozum]');
    if (p) { p.disabled = false; p.textContent = '🌐 Spróbuj ponownie'; }
  }
}

function obKontekst(d) {
  const czesci = [];
  for (const s of d.sprawy || []) {
    const st = OB_SPRAWA[s.status] || [s.status || 'sprawa', 'badge-neutral'];
    const termin = s.termin_decyzji && s.status === 'CLAIM_SUBMITTED' ? ` · decyzja do <b>${obCzas(s.termin_decyzji)}</b>` : '';
    const ocz = (s.oczekiwania || []).map((o) => OB_OCZEKIWANIE[o] || o).join(', ');
    czesci.push(`<div class="ob-karta"><div>${obBadge(st)}${termin}</div>
      <div class="ob-szary">${s.typ === 'DISPUTE' ? 'dyskusja' : 'reklamacja'} ${obEsc(s.numer || '')} · otwarta ${obCzas(s.otwarto)}</div>
      ${ocz ? `<div>klient chce: <b>${obEsc(ocz)}</b></div>` : ''}
      ${s.powod_opis ? `<div class="ob-wiad-tekst">${obEsc(s.powod_opis)}</div>` : ''}</div>`);
  }
  if (!d.zamowienia.length && d.watek.kanal && d.watek.kanal !== 'allegro') {
    czesci.push(`<p class="hint">${d.watek.zamowienie_id ? `Zamówienie ${obEsc(OB_KANAL[d.watek.kanal] || '')}: <b>${obEsc(d.watek.zamowienie_id)}</b>. ` : ''}Szczegóły zamówień z tego kanału jeszcze nie są podpięte.</p>`);
  } else if (!d.zamowienia.length) {
    czesci.push(`<p class="hint">${d.watek.rozmowca_rola === 'USER' ? 'Klient nic u nas nie kupił (pytanie przed zakupem).'
      : d.kontekst_pobrano ? 'Brak zamówień tego klienta na tym koncie.' : 'Zamówienia klienta jeszcze się nie zsynchronizowały.'}</p>`);
  }
  for (const z of d.zamowienia) {
    const pozycje = z.pozycje.map((p) => {
      const t = d.towary[p.oferta_id];
      const stan = t ? (t.dostepne == null ? ' · stan: GT nie odpowiada' : ` · <b>${obEsc(t.symbol || '')}</b> dostępne ${t.dostepne}`) : '';
      return `<li>${p.ilosc} × ${obEsc(p.nazwa || p.oferta_id)} <span class="ob-szary">${obKwota(p.cena, p.waluta)}${stan}</span></li>`;
    }).join('');
    const przesylki = z.przesylki.map((p) => {
      const st = OB_SLEDZENIE[p.status] || [p.status || 'brak statusu', 'badge-neutral'];
      return `<div>${obEsc(p.przewoznik || '')} <code>${obEsc(p.numer)}</code> ${obBadge(st)}
        ${p.status_czas ? `<span class="ob-szary">${obCzas(p.status_czas)}</span>` : ''}</div>`;
    }).join('') || '<div class="ob-szary">brak numeru przesyłki</div>';
    const wWatku = z.id === d.watek.zamowienie_id ? ' <span class="badge badge-info">dotyczy wątku</span>' : '';
    czesci.push(`<div class="ob-karta">
      <div><b>Zamówienie</b> ${obCzas(z.kupiono)} ${OB_RYNEK[z.rynek] ? `<span class="badge badge-neutral">${OB_RYNEK[z.rynek]}</span>` : ''}${wWatku}</div>
      <div>${obEsc(OB_REALIZACJA[z.realizacja] || z.realizacja || '')} · ${obKwota(z.kwota, z.waluta)} · ${obEsc(z.dostawa || '')}</div>
      <ul class="ob-pozycje">${pozycje}</ul>
      ${przesylki}
      <div class="ob-szary ob-maly">nr ${obEsc(z.id)}</div>
    </div>`);
  }
  if (d.gt_ok === false) czesci.push('<p class="hint ob-blad">GT nie odpowiada — stan towaru nieznany.</p>');
  if (d.kontekst_pobrano) czesci.push(`<p class="hint ob-maly">zamówienia pobrane ${obCzas(d.kontekst_pobrano)}</p>`);
  return czesci.join('');
}

// --- Reklamacje i dyskusje ---------------------------------------------------------------------------------------

async function obListaSpraw({ cicho = false } = {}) {
  const nr = ++obNr;
  if (!cicho) el('ob-lista').innerHTML = '<p class="hint">Wczytuję…</p>';
  const q = new URLSearchParams({ widok: 'otwarte', limit: 300 });
  if (obKonto) q.set('konto', obKonto);
  if (obSzukaj) { q.set('szukaj', obSzukaj); q.set('widok', 'wszystkie'); }
  try {
    const d = await api('/api/obsluga/sprawy?' + q);
    if (nr !== obNr) return;
    el('ob-lista').innerHTML = d.sprawy.length ? d.sprawy.map(obWierszSprawy).join('')
      : '<p class="hint">Brak otwartych reklamacji i dyskusji.</p>';
  } catch (e) {
    if (nr === obNr) el('ob-lista').innerHTML = `<p class="hint ob-blad">${obEsc(e.message)}</p>`;
  }
}

function obWierszSprawy(s) {
  const st = OB_SPRAWA[s.status] || [s.status || 'sprawa', 'badge-neutral'];
  const rynek = s.rynek ? `<span class="badge badge-neutral">${obEsc(OB_RYNEK[s.rynek] || s.rynek)}</span>` : '';
  const termin = s.status === 'CLAIM_SUBMITTED' && s.termin_decyzji
    ? `<span class="ob-czeka">decyzja do ${obCzas(s.termin_decyzji)}</span>`
    : s.czeka ? '<span class="ob-czeka">klient czeka</span>' : `<span class="ob-szary">${obCzas(s.ostatnia)}</span>`;
  const ocz = (s.oczekiwania || []).map((o) => OB_OCZEKIWANIE[o] || o).join(', ');
  const tekst = s.ostatni_tekst || s.powod_opis || '';
  return `<div class="ob-wiersz${s.id === obWybranaSprawa ? ' ob-wybrany' : ''}" data-sprawa="${obEsc(s.id)}">
    <div class="ob-wiersz-gora"><b>${obEsc(s.kupujacy_login || '(bez loginu)')}</b> <span class="ob-szary">${obEsc(s.konto_nazwa)}</span> ${rynek} ${obBadge(st)}<span class="ob-prawo">${termin}</span></div>
    <div class="ob-wiersz-tekst">${ocz ? `<b>chce: ${obEsc(ocz)}</b> · ` : ''}${s.ostatni_autor === 'SELLER' ? '<span class="ob-szary">my: </span>' : ''}${obEsc(tekst)}</div>
  </div>`;
}

async function obPokazSprawe(id, { cicho = false } = {}) {
  obWybranaSprawa = id; obWybrany = null;
  el('ob-lista').querySelectorAll('[data-sprawa]').forEach((x) => x.classList.toggle('ob-wybrany', x.dataset.sprawa === id));
  const nr = ++obNrWatku;
  if (!cicho) el('ob-watek').innerHTML = '<p class="hint">Wczytuję sprawę…</p>';
  try {
    const d = await api('/api/obsluga/sprawy/' + encodeURIComponent(id));
    if (nr !== obNrWatku) return;
    el('ob-watek').innerHTML = obWidokSprawy(d);
    const rozmowa = el('ob-watek').querySelector('.ob-rozmowa');
    if (rozmowa && !cicho) rozmowa.scrollTop = rozmowa.scrollHeight;
  } catch (e) {
    if (nr === obNrWatku) el('ob-watek').innerHTML = `<p class="hint ob-blad">${obEsc(e.message)}</p>`;
  }
}

function obWidokSprawy(d) {
  const s = d.sprawa;
  const st = OB_SPRAWA[s.status] || [s.status || 'sprawa', 'badge-neutral'];
  const termin = s.status === 'CLAIM_SUBMITTED' && s.termin_decyzji ? ` · decyzja do <b>${obCzas(s.termin_decyzji)}</b>` : '';
  const ocz = (s.oczekiwania || []).map((o) => OB_OCZEKIWANIE[o] || o).join(', ');
  const naglowek = `<div class="ob-watek-naglowek">
    <b>${obEsc(s.kupujacy_login || '(bez loginu)')}</b> · ${obEsc(s.konto_nazwa)} · ${s.typ === 'DISPUTE' ? 'dyskusja' : 'reklamacja'} ${obEsc(s.numer || '')}
    ${obBadge(st)}${termin}
    ${s.czeka ? '<span class="badge badge-warn">czeka na nas</span>' : '<span class="badge badge-ok">nie czeka</span>'}
  </div>
  <p class="hint ob-uwaga">Decyzję (uznanie / odrzucenie) i odpowiedź w tej sprawie składa się w panelu Allegro.</p>`;
  const opis = `<div class="ob-karta"><div>otwarta ${obCzas(s.otwarto)}${ocz ? ` · klient chce: <b>${obEsc(ocz)}</b>` : ''}${s.zwrot_wymagany === 1 ? ' · wymagany zwrot towaru' : ''}</div>
    ${s.powod_opis ? `<div class="ob-wiad-tekst">${obEsc(s.powod_opis)}</div>` : ''}</div>`;
  const rozmowa = `${obPodsumowanieBox(d, 'sprawa', s.id)}<div class="ob-rozmowa">${d.wiadomosci.map((m) => obWiadomosc({ ...m, typ: null }, d.tlumaczenia)).join('')
    || '<p class="hint">Rozmowa jeszcze się nie zsynchronizowała.</p>'}</div>`;
  const watki = d.watki.length ? `<div class="ob-karta"><b>Wątki tego klienta</b>${d.watki.map((w) =>
    `<div><a href="#obsluga" data-idz-watek="${obEsc(w.id)}">${w.typ === 'POST_PURCHASE_ISSUE' ? 'Problem z zakupem' : 'wiadomość'} · ${obCzas(w.ostatnia)}</a>${w.czeka ? ' <span class="ob-czeka">czeka</span>' : ''}</div>`).join('')}</div>` : '';
  const kontekst = obKontekst({ ...d, sprawy: [], watek: { rozmowca_rola: 'BUYER', zamowienie_id: s.zamowienie_id }, kontekst_pobrano: null });
  return `${naglowek}<div class="ob-watek-uklad"><div>${opis}${rozmowa}${obSzkicBox(d, 'sprawa', s.id)}</div><div class="ob-kontekst">${watki}${kontekst}</div></div>`;
}

// --- Szkic odpowiedzi AI (obsluga/szkic.js) -------------------------------------------------------------------------
// Tylko tekst do skopiowania: odpowiedź wysyła człowiek w panelu Allegro (albo mailem).

const OB_KATEGORIA = {
  gdzie_paczka: 'gdzie paczka', zwrot: 'zwrot', reklamacja: 'reklamacja', anulowanie_zmiana: 'anulowanie / zmiana',
  faktura: 'faktura', pytanie_o_produkt: 'pytanie o produkt', platnosc: 'płatność', zakonczone: 'zakończone przez klienta', inne: 'inne',
};

function obSzkicBox(d, rodzaj, id) {
  if (!d.ai) {
    return '<div class="ob-szkic"><p class="hint">Szkice AI: brak klucza Claude API na serwerze.</p></div>';
  }
  return `<div class="ob-szkic" id="ob-szkic">
    <div class="ob-szkic-gora"><b>Szkic odpowiedzi (AI)</b>
      <input type="text" id="ob-wskazowka" placeholder="Wskazówka dla AI (opcjonalnie), np. zaproponuj wysłanie ponownie" maxlength="500">
      <button type="button" class="btn btn-small btn-primary" data-szkic="${rodzaj}" data-id="${obEsc(id)}">✨ Przygotuj szkic</button>
    </div>
    <div id="ob-szkic-wynik">${d.szkic ? obWynikSzkicu(d.szkic) : ''}</div>
  </div>`;
}

function obWynikSzkicu(s) {
  const potrz = (s.potrzebuje || []).length
    ? `<div class="ob-potrzebuje"><b>Przed wysłaniem ustal:</b><ul>${s.potrzebuje.map((p) => `<li>${obEsc(p)}</li>`).join('')}</ul></div>` : '';
  const pew = { wysoka: 'badge-ok', srednia: 'badge-warn', niska: 'badge-err' }[s.pewnosc] || 'badge-neutral';
  const inny = s.jezyk && s.jezyk !== 'pl';
  return `<div class="ob-szkic-meta">
      <span class="badge badge-info">${obEsc(OB_KATEGORIA[s.kategoria] || s.kategoria || '')}</span>
      <span class="badge ${pew}">pewność: ${obEsc(s.pewnosc || '?')}</span>
      <span class="ob-szary ob-maly">${obEsc(s.model || '')}${s.czas ? ` · ${obEsc(formatDatetime(s.czas))}` : ''}${s.kto ? ` · ${obEsc(s.kto)}` : ''}</span>
    </div>
    ${potrz}
    <label class="ob-maly">Do wysłania${inny ? ` (${obEsc(s.jezyk)})` : ''} — możesz poprawić przed skopiowaniem:</label>
    <textarea class="ob-szkic-tekst" id="ob-szkic-tekst" rows="6">${obEsc(s.szkic)}</textarea>
    <div class="ob-szkic-przyciski"><button type="button" class="btn btn-small" data-kopiuj="ob-szkic-tekst">📋 Kopiuj</button>
      <span class="ob-szary ob-maly">Szkic AI — przeczytaj przed wysłaniem. Wysyłasz w panelu Allegro.</span></div>
    ${inny ? `<details class="ob-szkic-pl" open><summary>Po polsku (dla Ciebie)</summary><div class="ob-wiad-tekst">${obEsc(s.szkic_pl)}</div></details>` : ''}`;
}

async function obPrzygotujSzkic(rodzaj, id) {
  const wynik = el('ob-szkic-wynik');
  const przycisk = el('ob-szkic').querySelector('[data-szkic]');
  przycisk.disabled = true;
  wynik.innerHTML = '<p class="hint">AI pisze szkic… (kilka–kilkanaście sekund)</p>';
  try {
    const d = await api(`/api/obsluga/${rodzaj === 'sprawa' ? 'sprawy' : 'watki'}/${encodeURIComponent(id)}/szkic`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wskazowka: el('ob-wskazowka').value || '' }),
    });
    // Odpowiedź może przyjść, gdy ktoś już przełączył się na inny wątek — wtedy nie nadpisujemy cudzego widoku.
    if (!el('ob-szkic') || el('ob-szkic').querySelector('[data-szkic]')?.dataset.id !== id) return;
    el('ob-szkic-wynik').innerHTML = obWynikSzkicu({ ...d.szkic, kto: operator() });
  } catch (e) {
    if (el('ob-szkic-wynik')) el('ob-szkic-wynik').innerHTML = `<p class="hint ob-blad">${obEsc(e.message)}</p>`;
  } finally {
    const p = el('ob-szkic')?.querySelector('[data-szkic]');
    if (p) p.disabled = false;
  }
}

async function obKopiuj(przycisk) {
  const pole = el(przycisk.dataset.kopiuj);
  try {
    await navigator.clipboard.writeText(pole.value);
    przycisk.textContent = '✓ Skopiowane';
  } catch {
    pole.select(); document.execCommand('copy');
    przycisk.textContent = '✓ Skopiowane';
  }
  setTimeout(() => { przycisk.textContent = '📋 Kopiuj'; }, 2000);
}
