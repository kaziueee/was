'use strict';

// Ekran „Obsługa” — wątki Centrum Wiadomości Allegro obu kont z kontekstem (zamówienie, przesyłka, towar).
// PODGLĄD: nic stąd nie wysyła. Dane z GET /api/obsluga/* (routes/obsluga.js ← db/obsluga.db ← worker WMS-Pricing).
// Projekt: docs/obsluga-klienta-allegro.md. Plik ładuje się PRZED app.js i używa jego `el`/`api` dopiero przy wywołaniu;
// app.js woła odswiezObsluge() przy pierwszym wejściu na #obsluga.

let obSort = (() => { try { return localStorage.getItem('ob-sort') || 'priorytet'; } catch { return 'priorytet'; } })();
let obFiltr = 'do_obslugi', obKonto = '', obSzukaj = '', obWybrany = null, obWybranaSprawa = null, obNr = 0, obNrWatku = 0, obTimer = null, obLiczniki = null;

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
  Shipped: 'wysłane', Unshipped: 'do wysłania', PartiallyShipped: 'wysłane częściowo', Pending: 'czeka na płatność',
  Canceled: 'anulowane', Unfulfillable: 'nie do realizacji',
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
const OB_RYNEK = { 'allegro-pl': 'PL', 'allegro-cz': 'CZ', 'allegro-sk': 'SK', 'allegro-hu': 'HU',
  'amazon-DE': 'Amazon DE', 'amazon-FR': 'Amazon FR', 'amazon-IT': 'Amazon IT', 'amazon-ES': 'Amazon ES', 'amazon-NL': 'Amazon NL', 'amazon-PL': 'Amazon PL' };
const OB_KANAL = { amazon: 'Amazon', kaufland: 'Kaufland', empik: 'Empik', mediaexpert: 'Media Expert', emag: 'eMAG', sklep: 'sklep', mail: 'e-mail' };
// Gdzie się odpowiada (ekran tylko podpowiada — wysyła człowiek).
const OB_GDZIE = {
  allegro: 'Odpowiadasz w panelu Allegro albo mailem na powiadomienie.',
  amazon: 'Odpowiadasz mailem na ten wątek (Odpowiedz w Thunderbirdzie — trafi do kupującego przez Amazon) albo w Seller Central.',
  kaufland: 'Odpowiadasz w panelu Kaufland (zgłoszenia) albo mailem na tę wiadomość.',
  empik: 'Odpowiadasz w panelu Empik (wiadomości do zamówienia).',
  mediaexpert: 'Odpowiadasz w panelu Media Expert (wiadomości do zamówienia).',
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
  await Promise.all([obRysujNav(), obLista()]);
  if (!el('ob-widok-szczegoly').classList.contains('hidden')) {
    if (obWybrany) obPokazWatek(obWybrany, { cicho: true });
    else if (obWybranaSprawa) obPokazSprawe(obWybranaSprawa, { cicho: true });
  }
}

// Lewa kolumna: filtry z licznikami „czeka na nas” (GET /api/obsluga/liczniki).
const OB_NAV = [
  { f: 'do_obslugi', t: 'Do obsługi', l: (d) => d.do_obslugi, mocny: true },
  { f: 'oczekuje', t: 'Oczekuje na klienta', l: (d) => d.oczekuje },
  { f: 'zalatwione', t: 'Załatwione (30 dni)', l: (d) => d.zalatwione },
  { f: 'odfiltrowane', t: 'Odfiltrowane (AI)', l: (d) => d.odfiltrowane, dop: (d) => (d.do_triazu ? `AI ocenia jeszcze ${d.do_triazu}` : '') },
  { f: 'wszystkie', t: 'Wszystkie', l: (d) => d.wszystkie },
  { naglowek: 'Kanały', opis: 'liczba = czeka na nas' },
  { f: 'kanal:allegro', t: 'Allegro', k: 'allegro', l: (d) => d.kanaly.allegro },
  { f: 'allegro:wiadomosci', t: 'Wiadomości', pod: true, l: (d) => d.allegro.wiadomosci },
  { f: 'allegro:problemy', t: 'Problemy z zakupem', pod: true, l: (d) => d.allegro.problemy },
  { f: 'allegro:reklamacje', t: 'Reklamacje i dyskusje', pod: true, l: (d) => d.allegro.reklamacje, dop: (d) => (d.allegro.do_decyzji ? `${d.allegro.do_decyzji} do decyzji` : '') },
  { f: 'kanal:amazon', t: 'Amazon', k: 'amazon', l: (d) => d.kanaly.amazon },
  { f: 'kanal:kaufland', t: 'Kaufland', k: 'kaufland', l: (d) => d.kanaly.kaufland },
  { f: 'kanal:empik', t: 'Empik', k: 'empik', l: (d) => d.kanaly.empik },
  { f: 'kanal:mediaexpert', t: 'Media Expert', k: 'mediaexpert', l: (d) => d.kanaly.mediaexpert },
  { f: 'kanal:sklep', t: 'Sklep (formularz)', k: 'sklep', l: (d) => d.kanaly.sklep },
  { f: 'kanal:mail', t: 'E-mail', k: 'mail', l: (d) => d.kanaly.mail },
];
const OB_IKONA = { allegro: ['A', 'ob-ik-allegro'], amazon: ['a', 'ob-ik-amazon'], kaufland: ['K', 'ob-ik-kaufland'], empik: ['E', 'ob-ik-empik'],
  emag: ['e', 'ob-ik-emag'], mediaexpert: ['M', 'ob-ik-mediaexpert'], sklep: ['S', 'ob-ik-sklep'], mail: ['@', 'ob-ik-mail'] };
const obIkona = (k) => { const [z, c] = OB_IKONA[k] || ['?', '']; return `<span class="ob-ik ${c}">${z}</span>`; };

async function obRysujNav() {
  try { obLiczniki = await api('/api/obsluga/liczniki'); } catch (e) { obLiczniki = null; }
  const d = obLiczniki;
  el('ob-nav').innerHTML = OB_NAV.map((n) => {
    if (n.naglowek) return `<div class="ob-nav-naglowek">${obEsc(n.naglowek)}${n.opis ? ` <span class="ob-szary ob-maly">${obEsc(n.opis)}</span>` : ''}</div>`;
    const ile = d ? n.l(d) : null;
    const dop = d && n.dop ? n.dop(d) : '';
    return `<a href="#obsluga" class="ob-nav-poz${n.pod ? ' ob-nav-pod' : ''}${obFiltr === n.f ? ' aktywna' : ''}" data-filtr="${n.f}">
      ${n.k ? obIkona(n.k) : ''}<span class="ob-nav-tekst">${obEsc(n.t)}${dop ? `<span class="ob-nav-dop">${obEsc(dop)}</span>` : ''}</span>
      ${ile != null ? `<span class="ob-nav-licz${ile && (n.mocny || n.k || n.pod) ? ' ob-nav-licz-czeka' : ''}">${ile}</span>` : ''}</a>`;
  }).join('') + `<p class="hint ob-maly ob-nav-stopka">Odpowiadasz jak dotąd — w panelu Allegro / Amazon / Empik albo mailem; ekran zobaczy to przy następnej synchronizacji.
    ${d ? `<br>Allegro: ${obCzas(d.synchronizacja)} · poczta: ${obCzas(d.poczta)}` : ''}</p>`;
}

function obPodlacz() {
  if (obPodlacz.zrobione) return;
  obPodlacz.zrobione = true;
  el('ob-konto').addEventListener('change', (e) => { obKonto = e.target.value; obLista(); });
  el('ob-sort').value = obSort;
  el('ob-sort').addEventListener('change', (e) => obUstawSort(e.target.value));
  let t = null;
  el('ob-szukaj').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { obSzukaj = e.target.value.trim(); obLista(); }, 300); });
  el('ob-odswiez').addEventListener('click', () => odswiezObsluge());
  el('ob-wroc').addEventListener('click', () => obPokazListe());
  el('ob-nav').addEventListener('click', (e) => {
    const a = e.target.closest('[data-filtr]');
    if (!a) return;
    e.preventDefault();
    obFiltr = a.dataset.filtr;
    el('ob-nav').querySelectorAll('[data-filtr]').forEach((x) => x.classList.toggle('aktywna', x === a));
    obPokazListe();
    obLista();
  });
  el('ob-lista').addEventListener('click', (e) => {
    if (e.target.closest('[data-sort-czas]')) { obUstawSort(obSort === 'najnowsze' ? 'najstarsze' : 'najnowsze'); return; }
    if (e.target.id === 'ob-hurt-zalatwione') { e.target.disabled = true; obHurtZalatwione(); return; }
    if (e.target.id === 'ob-hurt-odznacz') { obZaznaczone.clear(); el('ob-lista').querySelectorAll('.ob-zazn, #ob-zazn-wszystkie').forEach((x) => { x.checked = false; }); obOdswiezHurt(); return; }
    if (e.target.id === 'ob-zazn-wszystkie') {
      el('ob-lista').querySelectorAll('.ob-zazn').forEach((x) => { x.checked = e.target.checked; if (e.target.checked) obZaznaczone.add(x.dataset.zazn); else obZaznaczone.delete(x.dataset.zazn); });
      obOdswiezHurt(); return;
    }
    const z = e.target.closest('.ob-zazn');
    if (z) { if (z.checked) obZaznaczone.add(z.dataset.zazn); else obZaznaczone.delete(z.dataset.zazn); obOdswiezHurt(); return; }
    if (e.target.closest('.ob-td-zazn, #ob-hurt')) return;
    const w = e.target.closest('[data-watek]');
    if (w) return obOtworz('watek', w.dataset.watek);
    const s = e.target.closest('[data-sprawa]');
    if (s) obOtworz('sprawa', s.dataset.sprawa);
  });
  el('ob-watek').addEventListener('click', (e) => {
    const pdf = e.target.closest('[data-pdf]');
    if (pdf) { e.preventDefault(); obOtworzPdf(pdf.getAttribute('href')); return; }
    const org = e.target.closest('[data-pokaz-oryginal]');
    if (org) { obPrzelaczOryginal(org); return; }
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
  // Lista i liczniki odświeżają się same co minutę, gdy widać listę (szczegółów nie przerysowujemy pod ręką).
  obTimer = setInterval(() => {
    if (document.hidden || el('panel-obsluga').classList.contains('hidden')) return;
    obRysujNav();
    if (!el('ob-widok-lista').classList.contains('hidden') && !obZaznaczone.size) obLista({ cicho: true });
  }, 60_000);
}

function obOtworz(rodzaj, id) {
  obListaScroll = el('ob-widok-lista').scrollTop || window.scrollY;
  el('ob-widok-lista').classList.add('hidden');
  el('ob-widok-szczegoly').classList.remove('hidden');
  const n = OB_NAV.find((x) => x.f === obFiltr);
  el('ob-wroc-tytul').textContent = n ? n.t : '';
  window.scrollTo(0, 0);
  if (rodzaj === 'sprawa') obPokazSprawe(id); else obPokazWatek(id);
}
let obListaScroll = 0;
function obPokazListe() {
  if (el('ob-widok-lista').classList.contains('hidden')) {
    el('ob-widok-szczegoly').classList.add('hidden');
    el('ob-widok-lista').classList.remove('hidden');
    window.scrollTo(0, obListaScroll || 0);
    obLista({ cicho: true });
    obRysujNav();
  }
}

const OB_TRIAZ = { klient: 'klient', kontrahent: 'kontrahent', oferta: 'oferta / reklama', spam: 'spam', powiadomienie: 'powiadomienie' };
const obZaznaczone = new Set();
function obOdswiezHurt() {
  const bar = el('ob-hurt');
  if (!bar) return;
  bar.classList.toggle('hidden', !obZaznaczone.size);
  el('ob-hurt-ile').textContent = `Zaznaczone: ${obZaznaczone.size}`;
}
async function obHurtZalatwione() {
  const idy = [...obZaznaczone];
  if (!idy.length) return;
  try {
    const d = await api('/api/obsluga/zalatwione-hurt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ watki: idy }) });
    if (typeof pokazKomunikat === 'function') pokazKomunikat(`Oznaczono jako załatwione: ${d.zalatwione}`, 'ok');
  } catch (e) { if (typeof pokazKomunikat === 'function') pokazKomunikat(e.message, 'blad'); }
  await Promise.all([obRysujNav(), obLista({ cicho: true })]);
}

const OB_STATUS = {
  do_obslugi: ['Do obsługi', 'badge-warn'], do_decyzji: ['Do decyzji', 'badge-err'], oczekuje: ['Oczekuje na klienta', 'badge-info'],
  zalatwione: ['Załatwione', 'badge-ok'], zamkniety: ['Zamknięty', 'badge-neutral'], otwarty: ['Otwarty', 'badge-neutral'],
};
const OB_PRIORYTET = { wysoki: ['▲ wysoki', 'ob-prio-wys'], sredni: ['● średni', 'ob-prio-sr'], niski: ['○ niski', 'ob-prio-nis'] };

// Kolejność listy (pamiętana w tej przeglądarce). Klik w nagłówek „Ostatnia wiadomość” przełącza najnowsze ↔ najstarsze.
function obUstawSort(v) {
  obSort = ['najnowsze', 'najstarsze'].includes(v) ? v : 'priorytet';
  try { localStorage.setItem('ob-sort', obSort); } catch { /* tryb prywatny */ }
  if (el('ob-sort')) el('ob-sort').value = obSort;
  obLista();
}

async function obLista({ cicho = false } = {}) {
  const nr = ++obNr;
  if (!cicho) el('ob-lista').innerHTML = '<p class="hint">Wczytuję…</p>';
  const q = new URLSearchParams({ filtr: obFiltr, limit: 300, sort: obSort });
  if (obKonto) q.set('konto', obKonto);
  if (obSzukaj) q.set('szukaj', obSzukaj);
  try {
    const d = await api('/api/obsluga/lista?' + q);
    if (nr !== obNr) return;
    if (!d.wiersze.length) {
      el('ob-lista').innerHTML = `<p class="hint">${obFiltr === 'do_obslugi' ? 'Nic nie czeka na odpowiedź. 🎉' : 'Brak wątków w tym filtrze.'}</p>`;
      return;
    }
    obZaznaczone.clear();
    el('ob-lista').innerHTML = `<div class="ob-hurt hidden" id="ob-hurt"><span id="ob-hurt-ile"></span>
        <button type="button" class="btn btn-small btn-primary" id="ob-hurt-zalatwione">✓ Załatwione</button>
        <button type="button" class="btn btn-small" id="ob-hurt-odznacz">Odznacz</button>
        <span class="ob-szary ob-maly">bez wysyłania czegokolwiek; wątek wróci, gdy klient znowu napisze</span></div>
      <table class="ob-tab"><thead><tr>
        <th class="ob-th-zazn"><input type="checkbox" id="ob-zazn-wszystkie" title="Zaznacz wszystkie wątki na liście"></th>
        <th>Klient</th><th>Tytuł</th><th>Priorytet</th><th>Status</th><th>Obsługuje</th><th class="ob-th-sort" data-sort-czas title="Sortuj po dacie (najnowsze / najstarsze)">Ostatnia wiadomość ${obSort === 'najnowsze' ? '▼' : obSort === 'najstarsze' ? '▲' : '⇅'}</th>
      </tr></thead><tbody>${d.wiersze.map(obWierszTabeli).join('')}</tbody></table>`;
  } catch (e) {
    if (nr === obNr) el('ob-lista').innerHTML = `<p class="hint ob-blad">${obEsc(e.message)}</p>`;
  }
}

function obRynekKrotko(r) {
  if (!r) return '';
  const k = OB_RYNEK[r] || r;
  return String(k).replace(/^Amazon\s+/, '');
}

function obWierszTabeli(r) {
  const atr = r.rodzaj === 'sprawa' ? `data-sprawa="${obEsc(r.id)}"` : `data-watek="${obEsc(r.id)}"`;
  const tagi = [];
  if (r.typ === 'POST_PURCHASE_ISSUE') tagi.push(`<span class="badge badge-err">${obEsc(OB_PODTYP[r.podtyp] || 'problem z zakupem')}</span>`);
  if (r.rodzaj === 'sprawa') tagi.push(`<span class="badge badge-err">${r.typ === 'DISPUTE' ? 'dyskusja' : 'reklamacja'}</span>`);
  for (const o of r.oczekiwania || []) tagi.push(`<span class="badge badge-neutral">chce: ${obEsc(OB_OCZEKIWANIE[o] || o)}</span>`);
  if (r.kategoria) tagi.push(`<span class="badge badge-info">${obEsc(OB_KATEGORIA[r.kategoria] || r.kategoria)}</span>`);
  if (r.triaz && r.triaz !== 'klient') tagi.push(`<span class="badge ${r.odfiltrowany ? 'badge-neutral' : 'badge-info'}" title="${obEsc(r.triaz_powod || '')}">AI: ${obEsc(OB_TRIAZ[r.triaz] || r.triaz)}</span>`);
  if (r.triaz_odp === 0 && r.triaz === 'klient') tagi.push(`<span class="badge badge-neutral" title="${obEsc(r.triaz_powod || '')}">AI: nie wymaga odpowiedzi</span>`);
  if (r.odfiltrowany && r.triaz_powod) tagi.push(`<span class="ob-szary ob-maly">${obEsc(r.triaz_powod)}</span>`);
  if (r.zamowienie) tagi.push(`<span class="ob-szary ob-maly">zam. ${obEsc(r.zamowienie)}</span>`);
  const st = OB_STATUS[r.status] || [r.status, 'badge-neutral'];
  const pr = OB_PRIORYTET[r.priorytet] || OB_PRIORYTET.niski;
  const godz = r.czeka_od ? (Date.now() - Date.parse(r.czeka_od)) / 3600e3 : 0;
  const zalegly = r.czeka && godz > 24 ? `<span class="ob-czeka">zaległy +${obIleTemu(r.czeka_od)}</span>` : r.czeka ? `<span class="ob-czeka-lekko">czeka ${obIleTemu(r.czeka_od)}</span>` : '';
  const termin = r.termin_decyzji ? `<div class="ob-czeka ob-maly">decyzja do ${obCzas(r.termin_decyzji)}</div>` : '';
  const rynek = obRynekKrotko(r.rynek);
  const zazn = r.rodzaj === 'watek' ? `<input type="checkbox" class="ob-zazn" data-zazn="${obEsc(r.id)}">` : '';
  return `<tr class="ob-tr${r.czeka && !r.odfiltrowany ? ' ob-tr-czeka' : ''}${r.odfiltrowany ? ' ob-tr-odfiltr' : ''}" ${atr}>
    <td class="ob-td-zazn">${zazn}</td>
    <td class="ob-td-klient">${obIkona(r.kanal)}<div><div class="ob-klient">${obEsc(r.klient || '(bez loginu)')}</div>
      <div class="ob-szary ob-maly">${obEsc(r.konto_nazwa || '')}${rynek ? ` · <span class="ob-rynek">${obEsc(rynek)}</span>` : ''}</div></div></td>
    <td class="ob-td-tytul"><div class="ob-tytul">${obEsc(r.tytul || '(bez tytułu)')}</div><div class="ob-tagi">${tagi.join(' ')}</div></td>
    <td><span class="${pr[1]}">${pr[0]}</span></td>
    <td>${obBadge(st)}${termin}</td>
    <td class="ob-szary">${obEsc(r.agent || '—')}</td>
    <td class="ob-td-ost"><div class="ob-ost-tekst">${r.ostatni_autor === 'SELLER' ? '<span class="ob-szary">my: </span>' : ''}${obEsc(r.ostatni_tekst || '')}</div>
      <div class="ob-maly">${obSort !== 'priorytet' ? `<span class="ob-szary">${obCzas(r.wplynela || r.ostatnia)}</span> ${zalegly}` : zalegly || `<span class="ob-szary">${obCzas(r.ostatnia)}</span>`}</div></td>
  </tr>`;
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
    obTlumaczSam(d, 'watek', id);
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
    await Promise.all([obRysujNav(), obPokazWatek(id, { cicho: true })]);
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
    ${(m.produkty || []).length ? `<div class="ob-wiad-produkty">📦 ${m.produkty.map(obEsc).join(' · ')}</div>` : ''}
    ${obTekstWiadomosci(m, tlumaczenia[m.id])}${zal}
  </div>`;
}

// Przetłumaczona wiadomość: polski jako główny tekst, oryginał pod przyciskiem (zostaje schowany po przerysowaniu).
function obTekstWiadomosci(m, pl) {
  if (!pl) return `<div class="ob-wiad-tekst">${obEsc(m.tekst)}</div>`;
  return `<div class="ob-wiad-tekst" data-pl>${obEsc(pl)}</div>
    <div class="ob-wiad-tekst ob-oryginal hidden" data-oryg>${obEsc(m.tekst)}</div>
    <button type="button" class="ob-link-oryginal" data-pokaz-oryginal>🌐 przetłumaczone · <u>pokaż oryginał</u></button>`;
}

function obPrzelaczOryginal(btn) {
  const w = btn.closest('.ob-wiad');
  const oryg = w.querySelector('[data-oryg]');
  const pokaz = oryg.classList.contains('hidden');
  oryg.classList.toggle('hidden', !pokaz);
  w.querySelector('[data-pl]').classList.toggle('hidden', pokaz);
  btn.innerHTML = pokaz ? '🌐 oryginał · <u>pokaż tłumaczenie</u>' : '🌐 przetłumaczone · <u>pokaż oryginał</u>';
}

// Po otwarciu wątku z nieprzetłumaczonymi wiadomościami tłumaczymy sami — raz na wątek w tej karcie (Allegro oddaje
// do 40 najnowszych do tłumaczenia, więc starsze mogłyby wołać o tłumaczenie w kółko).
const obAutoTlum = new Set();
function obTlumaczSam(d, rodzaj, id) {
  const klucz = rodzaj + ':' + id;
  if (!d.ai || !(d.do_tlumaczenia > 0) || obAutoTlum.has(klucz)) return;
  obAutoTlum.add(klucz);
  obZrozum(rodzaj, id);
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
  const wynik = el('ob-podsum-wynik');
  if (wynik && !wynik.textContent.trim()) wynik.innerHTML = '<p class="hint">Tłumaczę wiadomości i podsumowuję wątek (kilka sekund)…</p>';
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

function obWysylkaKarta(w) {
  if (!w) return '';
  const nr = w.numer_listu
    ? (w.link ? `<a href="${obEsc(w.link)}" target="_blank" rel="noopener noreferrer"><code>${obEsc(w.numer_listu)}</code></a>` : `<code>${obEsc(w.numer_listu)}</code>`)
    : '<span class="ob-szary">jeszcze nie nadana</span>';
  const fv = w.faktura
    ? (w.faktura_pdf ? `<a class="btn btn-small" href="/api/obsluga/faktura?numer=${encodeURIComponent(w.faktura)}" target="_blank" rel="noopener" data-pdf>📄 ${obEsc(w.faktura)}</a>` : obEsc(w.faktura))
    : '<span class="ob-szary">jeszcze nie wystawiona</span>';
  return `<div class="ob-karta"><div><b>Wysyłka i faktura</b> <span class="ob-szary ob-maly">Sellasist · ${obEsc(w.status || '')}</span></div>
    <div>${obEsc(w.przewoznik || '')}: ${nr}</div>
    <div>Faktura: ${fv}</div>
    ${w.numer_listu ? '<div class="ob-szary ob-maly">status u przewoźnika — w linku (DHL nie jest podpięty)</div>' : ''}</div>`;
}

// PDF przez fetch (auth.js dokleja token sesji tylko do fetch — zwykły link dostałby 401), potem nowa karta z blobem.
async function obOtworzPdf(url) {
  const okno = window.open('', '_blank');
  try {
    const r = await fetch(url);
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.blad || `Błąd ${r.status}`); }
    const blob = await r.blob();
    const link = URL.createObjectURL(blob);
    if (okno) okno.location = link; else window.location = link;
  } catch (e) {
    if (okno) okno.close();
    if (typeof pokazKomunikat === 'function') pokazKomunikat(e.message, 'blad'); else alert(e.message);
  }
}

function obKontekst(d) {
  const czesci = [obWysylkaKarta(d.wysylka)];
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
      return `<li>${p.ilosc} × ${obEsc(p.nazwa || p.oferta_id)} <span class="ob-szary">${obKwota(p.cena, p.waluta)}${stan}</span>${p.anulowanie_klienta ? ' <span class="badge badge-err">klient prosi o anulowanie</span>' : ''}</li>`;
    }).join('');
    const przesylki = z.przesylki.map((p) => {
      const st = OB_SLEDZENIE[p.status] || [p.status || 'brak statusu', 'badge-neutral'];
      return `<div>${obEsc(p.przewoznik || '')} <code>${obEsc(p.numer)}</code> ${obBadge(st)}
        ${p.status_czas ? `<span class="ob-szary">${obCzas(p.status_czas)}</span>` : ''}</div>`;
    }).join('') || (z.konto === 'AMAZON'
      ? `<div class="ob-szary">${z.termin_wysylki ? `wysłać do ${obCzas(z.termin_wysylki)}` : ''}${z.dostawa_od || z.dostawa_do ? ` · dostawa ${obCzas(z.dostawa_od)} – ${obCzas(z.dostawa_do)}` : ''} · numer przesyłki: w Seller Central</div>`
      : '<div class="ob-szary">brak numeru przesyłki</div>');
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
    obTlumaczSam(d, 'sprawa', id);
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
