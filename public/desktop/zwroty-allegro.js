'use strict';

// Zwroty → „Paczki Allegro” (desktop) — PODGLĄD, etap 1 z docs/zwroty-allegro.md. Ten sam backend co Zebra
// (/api/zwroty-allegro), tylko lista bierze ?szczegoly=1: każdy DOSTARCZONY zwrot przychodzi z pełną kartą
// (FS, KFS, zwroty wpłat, ostrzeżenia), więc biuro widzi w tabeli, co czeka na zwrot pieniędzy, a co już
// zrobione. Nic stąd nie zapisuje. Stan („dostarczony / do wyjaśnienia / obsłużony”) liczy backend
// (zwroty-allegro-model.kartaZwrotu), front tylko maluje.
// Plik ładuje się PRZED app.js i używa jego `el`/`api` dopiero przy wywołaniu (wzorzec obsluga.js);
// app.js woła odswiezZwrotyAllegro() przy pierwszym wejściu na #zwroty/zwroty-allegro.

// Osobne liczniki listy i szczegółów: klik w zwrot w trakcie ładowania listy nie może jej porzucić.
let zaDane = null, zaWybrany = null, zaNrListy = 0, zaNr = 0, zaPodpiete = false;
let zaFiltr = (() => { try { return localStorage.getItem('za-filtr') || 'do_obslugi'; } catch { return 'do_obslugi'; } })();

const zaEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const zaKw = (n) => (n == null ? '–' : Number(n).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const ZA_KONTA = { EKAJTEK: 'ekajtek', NATROPIE: 'NaTropie' };
const ZA_STAN = {
  // klucz backendu `gotowy` = dostarczony, nieobsłużony, bez ostrzeżeń; na ekranie „dostarczony” (decyzja usera 08.12)
  gotowy: ['dostarczony', 'badge-ok'],
  do_wyjasnienia: ['do wyjaśnienia', 'badge-warn'],
  obsluzony: ['obsłużony', 'badge-neutral'],
};
// Ustawa: 14 dni na zwrot wpłaty od otrzymania towaru. Datę doręczenia daje śledzenie paczki (backend, status
// DELIVERED); `updatedAt` zwrotu się do tego nie nadaje (Allegro zmienia go wszystkim naraz). Kolumna
// „Dostarczony” (prośba usera 09.12) jest ważniejsza od „Zgłoszony” — klient może zgłosić i długo nie wysłać.
// Od 10 dni od doręczenia (bez daty doręczenia — od zgłoszenia) wiersz świeci na czerwono.
const ZA_UWAGA_DNI = 10;

const ZA_FILTRY = [
  ['do_obslugi', 'Do obsługi', (z) => z.status === 'DELIVERED' && z.karta?.stan !== 'obsluzony'],
  ['gotowe', 'Dostarczone bez uwag', (z) => z.karta?.stan === 'gotowy'],
  ['wyjasnic', 'Do wyjaśnienia', (z) => z.status === 'DELIVERED' && (z.karta?.stan === 'do_wyjasnienia' || z.karta?.blad)],
  ['dostarczone', 'Dostarczone — wszystkie', (z) => z.status === 'DELIVERED'],
  ['w_drodze', 'W drodze / nadane', (z) => z.status !== 'DELIVERED'],
  ['nieodebrane', 'Paczki nieodebrane', (z) => z.rodzaj === 'nieodebrana'],
  ['wszystkie', 'Wszystkie', () => true],
];

// „Zwrot:” w szczegółach — czy klient dostał pieniądze (pole zwrot_wplaty liczy backend). Prośba usera 08.12:
// sam napis, czerwony „niewykonany” / zielony „wykonany”.
function zaZwrotWplaty(k) {
  const z = k?.zwrot_wplaty;
  if (!z) return '–';
  if (z.stan === 'zrobiony') return `<span class="za-zw za-zw--ok">wykonany</span>`
    + (z.kwota != null ? ` <span class="za-szary">${zaKw(z.kwota)} ${zaEsc(z.waluta || '')}${z.data ? `, ${zaData(z.data)}` : ''}</span>` : '');
  if (z.stan === 'brak') return '<span class="za-zw za-zw--brak">niewykonany</span>';
  if (z.stan === 'poza_allegro') return '<span class="za-szary">za pobraniem — przelewem, poza Allegro</span>';
  if (z.stan === 'nie_dotyczy') {
    const p = k.prowizja;
    const pr = !p?.znana ? 'nie wiem, czy wnioski o prowizję są złożone'
      : p.zlozone >= p.pozycji ? `<span class="za-zw za-zw--ok">wniosek o prowizję złożony</span>` : `<span class="za-zw za-zw--brak">wniosek o prowizję: ${p.zlozone}/${p.pozycji}</span>`;
    return `<span class="za-szary">pobranie nieodebrane — klient nic nie zapłacił, nie ma czego zwracać</span> · ${pr}`;
  }
  return '<span class="za-szary">nie wiem (Allegro nie odpowiedziało)</span>';
}

function zaDniOd(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? Math.floor((Date.now() - t) / 864e5) : null;
}

const zaDni = (n) => (n == null ? '<span class="za-szary">–</span>' : n === 0 ? 'dziś' : n === 1 ? '1 dzień' : `${n} dni`);

function zaDataGodz(iso) {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d) ? d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–';
}

function zaData(iso) {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d) ? d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' }) : '–';
}

function zaPodepnij() {
  if (zaPodpiete) return;
  zaPodpiete = true;
  el('za-odswiez').addEventListener('click', () => odswiezZwrotyAllegro());
  el('za-filtr').addEventListener('change', (e) => {
    zaFiltr = e.target.value;
    try { localStorage.setItem('za-filtr', zaFiltr); } catch { /* bez pamięci */ }
    zaRenderTabela();
  });
  el('za-szczegoly').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-za]');
    if (!b) return;
    if (b.dataset.za === 'obsluz') zaOtworzOkno(b.dataset.konto, b.dataset.id);
    if (b.dataset.za === 'kfs') zaPonowKfs(b.dataset.konto, b.dataset.id, b);
    if (b.dataset.za === 'u-nas') zaUNas(b.dataset.konto, b.dataset.id, b);
    if (b.dataset.za === 'wozek') zaOdlozNaWozek(b);
    if (b.dataset.za === 'decyzja') zaOtworzDecyzje(b.dataset.konto, b.dataset.id, Number(b.dataset.tw), b.dataset.rodzaj);
  });
  el('za-dec-anuluj').addEventListener('click', zaZamknijDecyzje);
  el('za-dec-ok').addEventListener('click', zaWykonajDecyzje);
  el('za-okno-tresc').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-za="wozek"]');
    if (b) zaOdlozNaWozek(b);
  });
  el('za-okno-anuluj').addEventListener('click', zaZamknijOkno);
  el('za-okno-ok').addEventListener('click', zaWykonaj);
  el('za-szukaj').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const kod = e.target.value.trim();
    if (kod) zaSzukaj(kod);
  });
}

async function odswiezZwrotyAllegro() {
  zaPodepnij();
  const moje = ++zaNrListy;
  el('za-licznik').textContent = 'Ładuję z Allegro i Subiektu…';
  if (!zaDane) el('za-tbody').innerHTML = '';
  try {
    const dane = await api('/api/zwroty-allegro/lista?szczegoly=1');
    if (moje !== zaNrListy) return;
    zaDane = dane;
    zaRenderTabela();
  } catch (e) {
    if (moje !== zaNrListy) return;
    el('za-licznik').textContent = '';
    pokazKomunikat(`Zwroty Allegro: ${e.message}`, 'blad');
  }
}

function zaRenderTabela() {
  const zw = zaDane?.zwroty || [];
  const sel = el('za-filtr');
  sel.innerHTML = ZA_FILTRY.map(([k, nazwa, f]) =>
    `<option value="${k}"${k === zaFiltr ? ' selected' : ''}>${zaEsc(nazwa)} (${zw.filter(f).length})</option>`).join('');
  const filtr = (ZA_FILTRY.find(([k]) => k === zaFiltr) || ZA_FILTRY[0])[2];
  const widoczne = zw.filter(filtr);
  el('za-licznik').textContent = `${widoczne.length} z ${zw.length}${zaDane?.niepelna ? ' · jedno konto nie odpowiedziało' : ''}`;
  const tb = el('za-tbody');
  if (!widoczne.length) {
    tb.innerHTML = '<tr><td colspan="7" class="hint">Nic w tym widoku.</td></tr>';
    return;
  }
  tb.innerHTML = widoczne.map((z) => {
    const k = z.karta;
    const [stanTxt, stanKl] = k?.blad ? ['błąd odczytu', 'badge-err']
      : (k ? ZA_STAN[k.stan] : [z.status_opis, 'badge-info']);
    const szt = z.pozycje.reduce((s, p) => s + p.ilosc, 0);
    const towar = z.pozycje[0]?.nazwa || '';
    const dni = zaDniOd(z.utworzony);
    const dniDost = zaDniOd(z.dostarczony);
    const odKiedy = dniDost != null ? dniDost : dni;
    const pilne = z.status === 'DELIVERED' && odKiedy != null && k?.stan !== 'obsluzony' && odKiedy >= ZA_UWAGA_DNI;
    return `<tr class="za-tr${z.id === zaWybrany ? ' wybrany' : ''}" data-id="${zaEsc(z.id)}" data-konto="${zaEsc(z.konto)}">`
      + `<td><span class="badge ${stanKl}">${zaEsc(stanTxt)}</span>${k?.ostrzezenia?.length ? ` <span class="za-ile-ostrz" title="${zaEsc(k.ostrzezenia.map((o) => o.tekst).join('\n'))}">⚠ ${k.ostrzezenia.length}</span>` : ''}</td>`
      + `<td><strong>${z.rodzaj === 'nieodebrana' ? 'Nieodebrana' : zaEsc(z.numer || '–')}</strong><div class="za-szary za-konto">${zaEsc(ZA_KONTA[z.konto] || z.konto)} · ${zaEsc(z.rynek || '')}</div>`
      + `${z.login ? `<div class="za-szary za-konto">${zaEsc(z.login)}</div>` : ''}</td>`
      + `<td class="za-towar" title="${zaEsc(z.pozycje.map((p) => p.nazwa).join('\n'))}">${zaEsc(towar)}${z.pozycje.length > 1 ? ` <span class="za-szary">+${z.pozycje.length - 1}</span>` : ''}</td>`
      + `<td>${szt}</td>`
      + `<td>${zaEsc(z.przewoznik || 'bez listu')}</td>`
      + `<td class="za-dni${pilne && dniDost == null ? ' za-pilne' : ''}" title="${zaEsc(zaData(z.utworzony))}">${zaDni(dni)}</td>`
      + `<td class="za-dni${pilne && dniDost != null ? ' za-pilne' : ''}" title="${zaEsc(z.dostarczony ? zaDataGodz(z.dostarczony) : (z.status === 'DELIVERED' ? 'śledzenie przesyłki nie podaje daty doręczenia' : 'jeszcze w drodze'))}">${zaDni(dniDost)}</td>`
      + `</tr>`;
  }).join('');
  for (const tr of tb.querySelectorAll('tr.za-tr')) {
    tr.addEventListener('click', () => zaOtworz(tr.dataset.konto, tr.dataset.id));
  }
}

async function zaOtworz(konto, id) {
  zaWybrany = id;
  for (const tr of document.querySelectorAll('#za-tbody tr.za-tr')) tr.classList.toggle('wybrany', tr.dataset.id === id);
  const zListy = (zaDane?.zwroty || []).find((z) => z.id === id)?.karta;
  if (zListy && !zListy.blad) { zaRenderSzczegoly([zListy]); return; }
  const moje = ++zaNr;
  el('za-szczegoly').innerHTML = '<p class="hint">Ładuję…</p>';
  try {
    const dane = await api(`/api/zwroty-allegro/${encodeURIComponent(konto)}/${encodeURIComponent(id)}`);
    if (moje === zaNr) zaRenderSzczegoly(dane.karty);
  } catch (e) {
    if (moje === zaNr) el('za-szczegoly').innerHTML = `<p class="komunikat blad">${zaEsc(e.message)}</p>`;
  }
}

async function zaSzukaj(kod) {
  const moje = ++zaNr;
  el('za-szczegoly').innerHTML = '<p class="hint">Szukam…</p>';
  try {
    const dane = await api(`/api/zwroty-allegro/szukaj?kod=${encodeURIComponent(kod)}`);
    if (moje !== zaNr) return;
    el('za-szukaj').value = '';
    if (dane.karty.length) { zaWybrany = dane.karty[0].id; zaRenderTabela(); zaRenderSzczegoly(dane.karty); return; }
    if ((dane.lista || []).length) {
      el('za-szczegoly').innerHTML = `<p class="hint">„${zaEsc(kod)}” pasuje do ${dane.lista.length} zwrotów:</p>`
        + dane.lista.map((z) => `<p><a href="#" class="za-wybor" data-konto="${zaEsc(z.konto)}" data-id="${zaEsc(z.id)}">${zaEsc(z.numer)}</a> · ${zaEsc(ZA_KONTA[z.konto] || z.konto)} · ${zaEsc(z.status_opis)}</p>`).join('');
      for (const a of el('za-szczegoly').querySelectorAll('a.za-wybor')) {
        a.addEventListener('click', (e) => { e.preventDefault(); zaOtworz(a.dataset.konto, a.dataset.id); });
      }
      return;
    }
    el('za-szczegoly').innerHTML = `<p class="komunikat blad">Nie znalazłem zwrotu Allegro dla „${zaEsc(kod)}”.</p>`;
  } catch (e) {
    if (moje === zaNr) el('za-szczegoly').innerHTML = `<p class="komunikat blad">${zaEsc(e.message)}</p>`;
  }
}

function zaHtmlKarty(k) {
  const w = k.kwoty?.waluta || '';
  const [stanTxt, stanKl] = ZA_STAN[k.stan] || [k.status_opis, 'badge-info'];
  // Pozycja = wiersz, nie kolumny tabeli: w wąskim panelu komentarz klienta ściśnięty do jednej kolumny
  // zajmował pół ekranu w pionie (prośba usera 08.12). Teraz towar i liczby w jednej linii, powód pod spodem
  // na całą szerokość.
  const pozycje = k.pozycje.map((p) => {
    const tw = p.fs?.tw_id;
    const fs = p.fs ? `FS Lp ${zaEsc(p.fs.lp ?? '?')} · skorygowano ${p.fs.skorygowano}/${p.fs.ilosc}${p.dopasowanie !== 'symbol' ? ` · <span class="za-ostrz">dopasowane po: ${zaEsc(p.dopasowanie)}</span>` : ''}`
      : '<span class="za-ostrz">nie ma tego towaru na FS</span>';
    return `<div class="za-pozycja${p.do_obejrzenia ? ' za-pozycja--wada' : ''}">`
      + `<div class="za-poz-gora">`
      + (tw ? `<a href="/api/produkty/${Number(tw)}/zdjecie?rozmiar=duze" target="_blank" rel="noopener" class="za-zdj-link" title="Duże zdjęcie">`
        + `<img class="za-zdj" src="/api/produkty/${Number(tw)}/zdjecie?rozmiar=mini" alt="" loading="lazy" onerror="this.parentNode.remove()"></a>` : '')
      + `<div class="za-poz-towar"><div class="za-sym">${zaEsc(p.fs?.symbol || p.sku || '')}</div>`
      + `<div class="za-poz-nazwa">${zaEsc(p.fs?.nazwa || p.nazwa)}</div>`
      + `<div class="za-poz-liczby">${p.ilosc} szt. × ${zaKw(p.cena)} = <strong>${zaKw(p.wartosc)} ${zaEsc(p.waluta || '')}</strong> · ${fs}</div></div>`
      + `</div>`
      + `<div class="za-poz-powod"><span class="${p.do_obejrzenia ? 'za-wada' : 'za-szary'}">Powód: ${zaEsc(p.powod_opis)}</span>`
      + (p.komentarz ? `<blockquote class="za-koment">„${zaEsc(p.komentarz)}”</blockquote>` : '')
      + `</div></div>`;
  }).join('');
  const kfs = k.kfs == null ? 'nie wiem (GT nie odpowiada)'
    : (k.kfs.length ? k.kfs.map((x) => `${zaEsc(x.numer)} (${zaEsc(x.data || '')}, ${zaKw(x.wartosc_pln)} zł)`).join(', ') : 'jeszcze nie ma');
  const paczki = k.paczki.map((p) => `${zaEsc(p.przewoznik || '?')} ${zaEsc(p.list || '')}${p.list_przewoznika ? ` / ${zaEsc(p.list_przewoznika)}` : ''}`).join(', ') || 'Allegro nie zna listu';
  return `<div class="za-karta">`
    + `<div class="za-karta-nagl"><h3>${k.rodzaj === 'nieodebrana' ? zaTytulPaczki(k) : `Zwrot ${zaEsc(k.numer || '')}`}</h3><span class="badge ${stanKl}">${zaEsc(stanTxt)}</span></div>`
    + `<p class="za-szary">${zaEsc(ZA_KONTA[k.konto] || k.konto)} · Allegro ${zaEsc(k.rynek || '')} · ${zaEsc(k.status_opis)}</p>`
    + `<dl class="za-dl za-dl--daty">`
    + `<dt>Zgłoszony</dt><dd>${zaDataGodz(k.utworzony)} <span class="za-szary">(${zaDni(zaDniOd(k.utworzony))})</span></dd>`
    + `<dt>Dostarczony</dt><dd>${k.dostarczony ? `<strong>${zaDataGodz(k.dostarczony)}</strong> <span class="za-szary">(${zaDni(zaDniOd(k.dostarczony))})</span>`
      : `<span class="za-szary">${k.status === 'DELIVERED' ? 'śledzenie przesyłki nie podaje daty' : 'jeszcze nie'}</span>`}`
      + (k.u_nas?.potwierdzona ? ` <span class="za-szary">· potwierdził${k.u_nas.kto ? ` ${zaEsc(k.u_nas.kto)}` : ''}${k.paczka_zamowienia ? '' : ' (śledzenie nie pokazuje powrotu)'}</span>` : '') + `</dd>`
    + (k.paczka_zamowienia === 'zwrotna' ? `<dt>Paczka</dt><dd class="za-ostrz">Paczka zwrotna jest u nas, a Allegro pokazuje jeszcze „${zaEsc(k.status_allegro || '')}” (śledzenie się spóźnia).</dd>`
      : k.paczka_zamowienia ? `<dt>Paczka</dt><dd class="za-ostrz">Klient nie nadał zwrotu (Allegro: ${zaEsc(k.status_allegro || '')}) — wróciła paczka z zamówieniem${k.paczka_zamowienia === 'wrocila' ? ' (śledzenie przewoźnika)' : ''}.</dd>` : '')
    + `<dt>Kupujący</dt><dd>${k.login ? `<strong>${zaEsc(k.login)}</strong>` : '–'}</dd>`
    + `<dt>Zamówienie</dt><dd>${k.nr_zamowienia ? `<strong>${zaEsc(k.nr_zamowienia)}</strong>` : '–'}${k.zk_numer ? ` <span class="za-szary">(${zaEsc(k.zk_numer)})</span>` : ''}</dd>`
    + `</dl>`
    + (k.ostrzezenia.length ? `<ul class="za-ostrzezenia">${k.ostrzezenia.map((o) => `<li>${zaEsc(o.tekst)}</li>`).join('')}</ul>` : '')
    + `<div class="za-pozycje">${pozycje}</div>`
    + `<dl class="za-dl">`
    + `<dt>Do zwrotu za towar</dt><dd><strong>${zaKw(k.kwoty.towary)} ${zaEsc(w)}</strong>${k.kwoty.zaplacono != null ? ` <span class="za-szary">(zapłacone ${zaKw(k.kwoty.zaplacono)})</span>` : ''}</dd>`
    + `<dt>Dostawa</dt><dd>${zaKw(k.kwoty.dostawa)} ${zaEsc(w)}${k.kwoty.dostawa > 0 ? (k.kwoty.caly ? ' — zwrot całego zamówienia (do decyzji, czy oddać)' : ' — zwrot częściowy') : ''}</dd>`
    + `<dt>Zwrot</dt><dd>${zaZwrotWplaty(k)}</dd>`
    + `<dt>Płatność</dt><dd>${zaEsc(k.platnosc?.typ || '–')} / ${zaEsc(k.platnosc?.operator || '–')}${k.dane_do_przelewu ? ' · klient podał konto do przelewu' : ''}</dd>`
    + `<dt>FS</dt><dd>${k.fs ? `${zaEsc(k.fs.numer)} (${zaEsc(k.fs.data || '')}, ${zaEsc(k.fs.waluta || '')})` : (k.gt_ok ? 'nie znaleziona' : 'GT nie odpowiada')}</dd>`
    + `<dt>Karta</dt><dd>${zaEsc(k.fs?.karta_nazwa || '–')}${k.karta_oczekiwana && k.fs?.karta_nazwa !== k.karta_oczekiwana ? ` <span class="za-ostrz">(z zamówienia: ${zaEsc(k.karta_oczekiwana)})</span>` : ''}</dd>`
    + `<dt>KFS</dt><dd>${kfs}</dd>`
    + `<dt>Paczka</dt><dd>${paczki}</dd>`
    + `</dl>`
    + zaHtmlAkcji(k)
    + `</div>`;
}

function zaRenderSzczegoly(karty) {
  el('za-szczegoly').innerHTML = karty.map(zaHtmlKarty).join('');
}

// --- przyciski: zwrot pieniędzy + KFS (biuro, decyzja usera 08.12) -------------------------------------------
// Front tylko pokazuje i pyta. Co da się zrobić i za ile, liczy backend (GET …/plan); POST …/obsluz liczy to
// jeszcze raz i odmawia, gdy kwota różni się od tej z okna.

const zaBiuro = () => ['admin', 'biuro'].includes((window.WMS && WMS.user() && WMS.user().rola) || '');
let zaOkno = null;   // { konto, id, zDostawa, ilosci, plan, karta } — ilosci: co przyszło w paczce (zwrot częściowy)

// Tytuł karty paczki bez zwrotu w Allegro: doręczona klientowi = odesłał sam (bez zgłoszenia), inaczej nieodebrana.
function zaTytulPaczki(k) {
  if (k.sledzenie === 'doreczona') return `Paczka odesłana przez klienta (bez zgłoszenia zwrotu)${k.status === 'DELIVERED' ? ' — u nas' : ''}`;
  return `Paczka nieodebrana — ${k.status === 'DELIVERED' ? 'wróciła do nas' : k.status === 'NIEODEBRANA_WRACA' ? 'wraca do nas' : 'czy jest u nas?'}`;
}

function zaHtmlAkcji(k) {
  const dane = `data-konto="${zaEsc(k.konto)}" data-id="${zaEsc(k.id)}"`;
  // Paczka bez zwrotu w Allegro, której powrotu śledzenie nie pokazuje (InPost, Allegro CZ, DPD HU, klient odesłał
  // doręczoną) — człowiek potwierdza, że jest u nas.
  if (k.u_nas_mozna) {
    const opis = k.rodzaj !== 'nieodebrana' && k.status !== 'CREATED' && k.paczki.some((p) => p.list || p.list_przewoznika)
        ? 'Allegro pokazuje zwrot jako jeszcze nie dostarczony. Jeśli paczka zwrotna już do nas dotarła — potwierdź.'
      : k.rodzaj !== 'nieodebrana' ? 'Zwrot jeszcze nie dostarczony. Jeśli klient go nie nadał, a do nas wróciła paczka z zamówieniem (nieodebrana) — potwierdź.'
      : k.status === 'NIEODEBRANA_WRACA' ? 'Przewoźnik pokazuje zwrot do nadawcy, ale nie doręczenie do nas.'
      : k.sledzenie === 'doreczona' ? 'Śledzenie pokazuje doręczenie do klienta.' : 'Śledzenie nie pokazuje zwrotu do nas.';
    return `<div class="za-akcja"><span class="za-szary">${opis} Gdy paczka leży u nas:</span> `
      + `<button type="button" class="btn btn-primary" data-za="u-nas" ${dane}>Paczka jest u nas</button></div>`;
  }
  if (!zaBiuro()) return '';
  const a = k.akcja;
  // Pobranie nieodebrane: przycisk zostaje, dopóki brakuje wniosku albo KFS (także po wcześniejszym samym wniosku).
  const pobranieDoZrobienia = k.pobranie_nieodebrane && k.status === 'DELIVERED' && k.stan === 'gotowy';
  const btnPobranie = () => {
    const wn = (k.prowizja?.zlozone || 0) < (k.prowizja?.pozycji || 0), kf = !(k.kfs || []).length;
    const tekst = wn && kf ? 'Złóż wniosek o prowizję i wystaw KFS…' : kf ? 'Wystaw KFS…' : 'Złóż wniosek o zwrot prowizji…';
    return `<button type="button" class="btn btn-primary" data-za="obsluz" ${dane}>${tekst}</button>`;
  };
  if (a && a.refund_status && a.refund_status !== 'start' && a.refund_status !== 'blad') {
    const claimsOk = (a.claims || []).filter((c) => c.ok).length;
    const kfs = a.kfs_status === 'ok' ? `KFS ${zaEsc(a.kfs_numer)}`
      : a.kfs_status === 'blad' ? `<span class="za-wada">KFS nie powstała: ${zaEsc(a.kfs_blad || '')}</span>`
      : a.kfs_status === 'do_sprawdzenia' ? `<span class="za-ostrz">${zaEsc(a.kfs_blad || 'KFS do sprawdzenia')}</span>` : 'KFS w toku';
    return `<div class="za-akcja za-akcja--zrobione">WMS: ${a.refund_status === 'nie_dotyczy' ? 'pobranie nieodebrane, bez zwrotu wpłaty' : `zwrot wpłaty ${zaKw(a.kwota)} ${zaEsc(a.waluta || '')} (${zaEsc(a.refund_status)})`}`
      + ` · prowizja: ${claimsOk}/${(a.claims || []).length} wniosków · ${kfs}`
      + zaBledyWnioskow(a.claims)
      + `<span class="za-szary"> · ${zaEsc(a.kto || '')}</span>`
      + ((a.brakuje || []).length ? `<div class="za-ostrz">Zwrot częściowy — w paczce nie było: ${a.brakuje.map((b) => `${zaEsc(b.symbol)} ${b.zgloszono - b.przyszlo} szt.`).join(', ')} (bez zwrotu pieniędzy i KFS).</div>` : '')
      + (a.kfs_status === 'blad' ? ` <button type="button" class="btn btn-small" data-za="kfs" ${dane}>Ponów KFS</button>` : '')
      + (pobranieDoZrobienia && a.kfs_status !== 'blad' ? `<div>${btnPobranie()}</div>` : '')
      + zaHtmlWozek(k, a, dane)
      + zaHtmlDecyzje(k, a, dane)
      + `</div>`;
  }
  // KFS wystawiona ręcznie, a pieniądze nie wróciły (G5RP 08.12) — przycisk robi sam zwrot; czy wolno, mówi plan.
  const tylkoZwrot = k.stan === 'do_wyjasnienia' && (k.ostrzezenia || []).some((o) => o.kod === 'kfs_bez_zwrotu');
  if (k.pobranie_nieodebrane) return pobranieDoZrobienia ? `<div class="za-akcja">${btnPobranie()}</div>` : '';
  if (k.status !== 'DELIVERED' || (k.stan !== 'gotowy' && !tylkoZwrot)) return '';
  return `<div class="za-akcja">`
    + (a && a.refund_blad ? `<div class="za-wada">Poprzednia próba: ${zaEsc(a.refund_blad)}</div>` : '')
    + `<button type="button" class="btn btn-primary" data-za="obsluz" ${dane}>${tylkoZwrot ? 'Zwróć pieniądze (KFS już jest)…' : 'Zwróć pieniądze i wystaw KFS…'}</button></div>`;
}

// „Odłóż na wózek N” — towar zwrotu (PZ z KFS) na aktywny otwarty wózek albo nowy, bez wchodzenia na
// zakładkę „Do rozłożenia” (prośba usera 08.12). Ta sama trasa co tam (POST /api/zwroty/wozki), więc numery,
// rozkładanie na Zebrze i kontrola, czy pozycja jest jeszcze do rozłożenia, zostają w jednym miejscu.
// Zestaw (rodzaj 8) nie ma miejsca na półce, więc na wózek idą jego składniki — po „Rozmontuj na składniki” (prośba usera
// 10.12). Do tego czasu przycisk odkłada resztę towarów, a przy zestawie stoi podpowiedź.
function zaHtmlWozek(k, a, dane) {
  if (a.kfs_status !== 'ok') return '';
  if (a.na_wozku) return `<div class="za-wozek">Towar na wózku: <strong>${zaEsc(a.wozek?.etykieta || '')}</strong></div>`;
  if (!a.pz_numer) return '<div class="za-wozek za-szary">PZ zwrotu jeszcze nie widać — odłóż z zakładki „Do rozłożenia”.</div>';
  const zestawy = new Set(k.pozycje.filter((p) => p.fs?.rodzaj === 8).map((p) => Number(p.fs.tw_id)));
  const czeka = (a.towary || []).filter((tw) => zestawy.has(Number(tw)));
  const pozycje = (a.wozek_pozycje || []).filter((p) => !(zestawy.has(Number(p.tw_id)) && p.dok === a.pz_numer));
  const uwaga = czeka.length ? `<div class="za-szary">Zestaw nie trafi na wózek w całości — najpierw „Rozmontuj na składniki” niżej, potem odłożysz składniki.</div>` : '';
  if (!pozycje.length) return uwaga ? `<div class="za-wozek">${uwaga}</div>` : '';
  const cel = a.wozek_cel || {};
  const dokumenty = [...new Set(pozycje.map((p) => p.dok))].join(', ');
  return `<div class="za-wozek">${a.wozek ? `Część na ${zaEsc(a.wozek.etykieta)}. ` : ''}`
    + `<button type="button" class="btn btn-primary btn-small" data-za="wozek" ${dane}`
    + ` data-pozycje="${zaEsc(JSON.stringify(pozycje))}" data-wozek="${cel.nowy ? '' : zaEsc(cel.id)}">`
    + `Odłóż na ${cel.nowy ? 'nowy ' : ''}wózek ${zaEsc(cel.numer)}</button>`
    + ` <span class="za-szary">${zaEsc(dokumenty)}</span>${uwaga}</div>`;
}

async function zaOdlozNaWozek(b) {
  b.disabled = true; b.textContent = 'Odkładam…';
  const body = { pozycje: JSON.parse(b.dataset.pozycje || '[]').map((p) => ({ artykul_gt_id: String(p.tw_id), zrodlo_dok: p.dok })) };
  if (b.dataset.wozek) body.wozek_id = Number(b.dataset.wozek);
  try {
    const r = await api('/api/zwroty/wozki', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const odrz = (r.odrzucone || []).map((o) => o.powod).join('; ');
    pokazKomunikat(`Na ${r.etykieta}${r.utworzony ? ' (nowy)' : ''}: ${r.dodane} poz.${odrz ? ` · pominięte: ${odrz}` : ''}`, 'ok');
  } catch (e) {
    pokazKomunikat(`Wózek: ${e.message}`, 'blad');
  }
  if (zaOkno && b.closest('#za-okno')) zaZamknijOkno();
  zaOdswiezKarte(b.dataset.konto, b.dataset.id);
}

// Zasada usera 08.12: po każdej akcji wyraźnie sukces albo błąd — nieudany wniosek o prowizję z przyczyną,
// a nie samo „0/1” (wniosek złożysz wtedy ręcznie w Sales Center).
function zaBledyWnioskow(claims) {
  const zle = (claims || []).filter((c) => !c.ok);
  if (!zle.length) return '';
  return `<div class="za-wada">Wniosek o prowizję nie przeszedł: ${zle.map((c) => zaEsc(c.blad || '?')).join('; ')} — złóż go ręcznie w Sales Center.</div>`;
}

// Pobranie nieodebrane: przycisk mówi, co faktycznie zrobi — wnioski, KFS albo jedno i drugie.
function zaTekstProwizji(plan) {
  const w = plan.claims?.length ? 'wniosek o zwrot prowizji' : '';
  const k = plan.kfs ? 'KFS' : '';
  return w && k ? 'Złóż wniosek i wystaw KFS' : k ? 'Wystaw KFS' : 'Złóż wniosek o zwrot prowizji';
}

function zaZamknijOkno() { el('za-okno').classList.add('hidden'); zaOkno = null; }

async function zaOtworzOkno(konto, id) {
  zaOkno = { konto, id, zDostawa: false, ilosci: {}, plan: null, karta: null, gotowe: false };
  el('za-okno').classList.remove('hidden');
  el('za-okno-ok').textContent = 'Zwróć pieniądze i wystaw KFS';
  await zaWczytajPlan();
}

async function zaWczytajPlan() {
  const o = zaOkno; if (!o) return;
  el('za-okno-tresc').innerHTML = '<p class="hint">Liczę i sprawdzam KFS w Subiekcie (podgląd, bez zapisu)…</p>';
  el('za-okno-ok').disabled = true;
  try {
    const qs = new URLSearchParams();
    if (o.zDostawa) qs.set('z_dostawa', '1');
    if (Object.keys(o.ilosci).length) qs.set('ilosci', JSON.stringify(o.ilosci));
    const d = await api(`/api/zwroty-allegro/${encodeURIComponent(o.konto)}/${encodeURIComponent(o.id)}/plan${qs.toString() ? `?${qs}` : ''}`);
    if (zaOkno !== o) return;
    o.plan = d.plan; o.karta = d.karta;
    zaRenderOkno(d);
  } catch (e) {
    if (zaOkno === o) el('za-okno-tresc').innerHTML = `<p class="komunikat blad">${zaEsc(e.message)}</p>`;
  }
}

function zaRenderOkno(d) {
  const { plan, karta, podglad } = d;
  const w = plan.waluta || karta.kwoty?.waluta || '';
  el('za-okno-tytul').textContent = `${karta.rodzaj === 'nieodebrana' ? 'Paczka nieodebrana' : `Zwrot ${karta.numer || ''}`} — ${ZA_KONTA[karta.konto] || karta.konto}`;
  const dostawaMozliwa = karta.kwoty?.caly && karta.kwoty?.dostawa > 0 && !(plan.brakuje || []).length;
  const chk = dostawaMozliwa
    ? `<label class="za-okno-dostawa"><input type="checkbox" id="za-okno-dostawa"${zaOkno.zDostawa ? ' checked' : ''}> Oddaj też koszt dostawy ${zaKw(karta.kwoty.dostawa)} ${zaEsc(w)} (zwrot całego zamówienia)</label>` : '';
  const tylkoZwrot = plan.tryb === 'tylko_zwrot';
  const prowizja = plan.tryb === 'tylko_prowizja';
  // Co faktycznie przyszło w paczce (7LYN/2026: klient zgłosił dwie rzeczy, odesłał jedną). Domyślnie wszystko.
  const wPaczce = prowizja || karta.rodzaj === 'nieodebrana' ? '' : `<div class="za-okno-paczka"><div class="za-szary">Co przyszło w paczce? Zmień, jeśli czegoś brakuje — zwrócę tylko to, co przyszło:</div>`
    + karta.pozycje.filter((p) => p.line_item_id).map((p) => {
      const n = zaOkno.ilosci[p.line_item_id] ?? p.ilosc;
      const opcje = Array.from({ length: p.ilosc + 1 }, (_, i) => p.ilosc - i).map((i) => `<option value="${i}"${i === n ? ' selected' : ''}>${i === 0 ? 'nie ma (0)' : `${i} szt.`}</option>`).join('');
      return `<label class="za-okno-poz${n < p.ilosc ? ' za-brak' : ''}"><select data-za-paczka="${zaEsc(p.line_item_id)}">${opcje}</select> ${zaEsc(p.fs?.symbol || p.sku || p.nazwa)} <span class="za-szary">z ${p.ilosc} zgłoszonych</span></label>`;
    }).join('') + '</div>';
  const brakTxt = (plan.brakuje || []).length ? `<p class="komunikat blad">Zwrot częściowy — nie było w paczce: ${plan.brakuje.map((b) => `${zaEsc(b.symbol)} ${b.zgloszono - b.przyszlo} szt.`).join(', ')}. Tego nie zwracam ani nie koryguję.</p>` : '';
  el('za-okno-ok').textContent = prowizja ? zaTekstProwizji(plan) : tylkoZwrot ? 'Zwróć pieniądze' : 'Zwróć pieniądze i wystaw KFS';
  if (prowizja && plan.mozna) {
    const poz = karta.pozycje.map((p) => `<li>${zaEsc(p.fs?.symbol || p.sku || p.nazwa)} — ${p.ilosc} szt.</li>`).join('');
    el('za-okno-tresc').innerHTML = `<p>Pobranie nieodebrane — klient nic nie zapłacił, więc nie ma czego zwracać.</p>`
      + `<dl class="za-dl"><dt>Prowizja</dt><dd>${plan.claims.length ? `wniosek o zwrot prowizji na <strong>${plan.claims.length} poz.</strong>` : 'wnioski już złożone'}`
      + `${plan.claims.length && karta.prowizja?.zlozone ? ` <span class="za-szary">(już złożone: ${karta.prowizja.zlozone})</span>` : ''}</dd>`
      + `<dt>Pozycje</dt><dd><ul class="za-lista-wplat">${poz}</ul></dd>`
      + `<dt>KFS</dt><dd>${plan.kfs
        ? `do ${zaEsc(karta.fs?.numer || '')} na <strong>${zaKw(plan.kwota)} ${zaEsc(w)}</strong> <span class="za-szary">(towar ${zaKw(plan.towary)}${plan.dostawa ? ` + dostawa ${zaKw(plan.dostawa)}` : ''}), przyczyna „zwrot towaru”, karta ${zaEsc(karta.fs?.karta_nazwa || '')}`
          + `${podglad?.wartosc_brutto != null ? ` · podgląd Subiekta: ${zaKw(podglad.wartosc_brutto)}` : ''}</span>`
        : plan.kfs_istniejaca ? `jest: <strong>${zaEsc(plan.kfs_istniejaca.numer)}</strong> — zapiszę ją przy zwrocie (PZ, wózek)`
        : 'kilka korekt do FS — nie łączę żadnej'}</dd></dl>`
      + (d.zapis_wlaczony ? '' : '<p class="komunikat blad">Zapis wyłączony na serwerze (ZWROTY_ALLEGRO_ZAPIS) — to tylko podgląd.</p>');
    el('za-okno-ok').disabled = !d.zapis_wlaczony;
    return;
  }
  if (!plan.mozna) {
    el('za-okno-tresc').innerHTML = wPaczce + (prowizja ? '' : chk) + `<p class="komunikat blad">Przycisk nie zrobi tego zwrotu:</p><ul class="za-ostrzezenia">${plan.powody.map((x) => `<li>${zaEsc(x)}</li>`).join('')}</ul>`
      + `<p class="hint">${prowizja ? 'Wniosek o zwrot prowizji złóż w Sales Center.' : tylkoZwrot ? 'Zwróć pieniądze w Sales Center.' : 'Zwróć pieniądze w Sales Center i wystaw KFS w Subiekcie jak dotąd.'}</p>`;
  } else {
    const poz = (plan.pozycje || karta.pozycje).map((p) => `<li>${zaEsc(p.fs?.symbol || p.sku)} — ${p.ilosc} szt. × ${zaKw(p.cena)} ${zaEsc(w)}</li>`).join('');
    el('za-okno-tresc').innerHTML = wPaczce + brakTxt + chk
      + `<dl class="za-dl">`
      + `<dt>Zwrot wpłaty</dt><dd><strong>${zaKw(plan.kwota)} ${zaEsc(w)}</strong> <span class="za-szary">(towar ${zaKw(plan.towary)}${plan.dostawa ? ` + dostawa ${zaKw(plan.dostawa)}` : ''}) · Allegro, ${zaEsc(karta.platnosc?.operator || '')}</span></dd>`
      + `<dt>Pozycje</dt><dd><ul class="za-lista-wplat">${poz}</ul></dd>`
      + `<dt>Prowizja</dt><dd>wniosek o zwrot prowizji na ${plan.claims.length} poz.</dd>`
      + (tylkoZwrot
        ? `<dt>KFS</dt><dd>już jest: <strong>${zaEsc(plan.kfs_istniejaca.numer)}</strong> na ${zaKw(plan.kfs_istniejaca.wartosc)} ${zaEsc(plan.kfs_istniejaca.waluta || w)} — nowej nie wystawiam</dd>`
        : `<dt>KFS</dt><dd>do ${zaEsc(karta.fs?.numer || '')}, przyczyna „zwrot towaru”, karta ${zaEsc(karta.fs?.karta_nazwa || '')} ${zaKw(plan.kfs.platnosc_karta_kwota)} ${zaEsc(w)}`
          + `${podglad?.wartosc_brutto != null ? ` <span class="za-szary">(podgląd Subiekta: ${zaKw(podglad.wartosc_brutto)})</span>` : ''}</dd>`)
      + `</dl>`
      + (d.zapis_wlaczony ? '<p class="hint">Pieniądze trafią do klienta od razu — tego nie da się cofnąć z WMS.</p>'
        : '<p class="komunikat blad">Zapis wyłączony na serwerze (ZWROTY_ALLEGRO_ZAPIS) — to tylko podgląd.</p>');
    el('za-okno-ok').disabled = !d.zapis_wlaczony;
  }
  const c = el('za-okno-dostawa');
  if (c) c.addEventListener('change', () => { zaOkno.zDostawa = c.checked; zaWczytajPlan(); });
  document.querySelectorAll('#za-okno-tresc [data-za-paczka]').forEach((sel) => sel.addEventListener('change', () => {
    zaOkno.ilosci[sel.dataset.zaPaczka] = Number(sel.value);
    const pelna = karta.pozycje.every((p) => (zaOkno.ilosci[p.line_item_id] ?? p.ilosc) === p.ilosc);
    if (!pelna) zaOkno.zDostawa = false;   // częściowa paczka = bez kosztu dostawy (plan i tak by go odrzucił)
    zaWczytajPlan();
  }));
}

async function zaWykonaj() {
  const o = zaOkno; if (!o) return;
  if (o.gotowe) { zaZamknijOkno(); return; }
  if (!o.plan?.mozna) return;
  el('za-okno-ok').disabled = true;
  el('za-okno-ok').textContent = o.plan.tryb === 'tylko_prowizja' ? 'Wykonuję…' : 'Zwracam…';
  try {
    const r = await api(`/api/zwroty-allegro/${encodeURIComponent(o.konto)}/${encodeURIComponent(o.id)}/obsluz`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ z_dostawa: o.zDostawa, ilosci: Object.keys(o.ilosci).length ? o.ilosci : null, oczekiwana_kwota: o.plan.kwota }),
    });
    const claimsOk = (r.claims || []).filter((c) => c.ok).length;
    el('za-okno-tresc').innerHTML = (r.refund ? `<p class="komunikat ok">Zwrot wpłaty ${zaKw(r.refund?.kwota)} ${zaEsc(o.plan.waluta)} przyjęty przez Allegro (${zaEsc(r.refund?.status || '')}).</p>` : '')
      + ((r.claims || []).length ? `<p class="komunikat ${claimsOk === r.claims.length ? 'ok' : 'blad'}">Wnioski o zwrot prowizji: ${claimsOk}/${r.claims.length}.</p>` : '')
      + zaBledyWnioskow(r.claims)
      + (r.kfs && !r.uwaga ? `<p class="komunikat ok">KFS: ${zaEsc(r.kfs.numer)}${r.kfs.juz_byla ? ' (wystawiona wcześniej)' : ''}</p>`
        : r.uwaga || !r.refund ? (r.uwaga ? `<p class="komunikat blad">${zaEsc(r.uwaga)}</p>` : '')
        : '<p class="komunikat blad">KFS nie powstała.</p>')
      + (r.akcja ? zaHtmlWozek(o.karta || { pozycje: [] }, r.akcja, `data-konto="${zaEsc(o.konto)}" data-id="${zaEsc(o.id)}"`) : '');
  } catch (e) {
    el('za-okno-tresc').innerHTML = `<p class="komunikat blad">${zaEsc(e.message)}</p>`;
  }
  o.gotowe = true;
  el('za-okno-ok').disabled = false;
  el('za-okno-ok').textContent = 'Zamknij';
  zaOdswiezKarte(o.konto, o.id);
  odswiezZwrotyAllegro();
}

async function zaOdswiezKarte(konto, id) {
  try {
    const d = await api(`/api/zwroty-allegro/${encodeURIComponent(konto)}/${encodeURIComponent(id)}`);
    if (zaWybrany === id) zaRenderSzczegoly(d.karty);
  } catch { /* zostaje stara karta */ }
}

async function zaUNas(konto, id, btn) {
  btn.disabled = true; btn.textContent = 'Zapisuję…';
  try {
    const r = await api(`/api/zwroty-allegro/${encodeURIComponent(konto)}/${encodeURIComponent(id)}/u-nas`, { method: 'POST' });
    pokazKomunikat(r.juz_bylo ? 'Paczka była już oznaczona jako u nas.' : 'Zapisane: paczka jest u nas.', 'ok');
  } catch (e) {
    pokazKomunikat(`Nie zapisano: ${e.message}`, 'blad');
  }
  zaOdswiezKarte(konto, id);
}

async function zaPonowKfs(konto, id, btn) {
  btn.disabled = true; btn.textContent = 'Wystawiam…';
  try {
    const r = await api(`/api/zwroty-allegro/${encodeURIComponent(konto)}/${encodeURIComponent(id)}/kfs`, { method: 'POST' });
    pokazKomunikat(`KFS ${r.numer} wystawiona.`, 'ok');
  } catch (e) {
    pokazKomunikat(`KFS: ${e.message}`, 'blad');
  }
  zaOdswiezKarte(konto, id);
}

// --- co dalej z towarem po KFS (prośba usera 08.12) ------------------------------------------------------------
// Dobry → „Odłóż na wózek” wyżej. Uszkodzony → wariant U, poprezentacyjny → P (towar <symbol>U/P — nowy, jeśli go nie
// ma — i RW bazy → PW wariantu; cenę Specjalną wpisuje biuro), reklamacja → MM K4 → K4R. Co wolno i za ile, liczy
// backend (GET …/decyzja/:tw); wynik wraca listą kroków, każdy z wyraźnym „zrobione” albo błędem z przyczyną.
const ZA_DEC = {
  U: { przycisk: 'Uszkodzony → U', tytul: 'uszkodzony → wariant U' },
  P: { przycisk: 'Poprezentacyjny → P', tytul: 'poprezentacyjny → wariant P' },
  K4R: { przycisk: 'Reklamacja → K4R', tytul: 'reklamacja → magazyn K4R' },
  ROZM: { przycisk: 'Rozmontuj na składniki', tytul: 'rozmontowanie zestawu na składniki', zestaw: true },
};
let zaDec = null;   // { konto, id, tw, rodzaj, plan, gotowe }

function zaHtmlDecyzje(k, a, dane) {
  if (a.kfs_status !== 'ok' || !a.pz_numer) return '';
  const wPaczce = new Set((a.towary || []).map(Number));   // zwrot częściowy: decyzje tylko o tym, co przyszło
  const wiersze = k.pozycje.filter((p) => p.fs?.tw_id && (!wPaczce.size || wPaczce.has(Number(p.fs.tw_id)))).map((p) => {
    const tw = Number(p.fs.tw_id);
    const d = (a.decyzje || {})[tw];
    const sym = `<span class="za-sym">${zaEsc(p.fs.symbol || '')}</span>`;
    if (d && d.status === 'ok') {
      const co = d.rodzaj === 'K4R' ? `reklamacja → K4R${d.mm ? ` · ${zaEsc(d.mm)}` : ' · MM w kolejce'}`
        : d.rodzaj === 'ROZM' ? `rozmontowany · ${zaEsc(d.rw || '')} → ${zaEsc(d.pw || '')} · ${(d.skladniki || []).map((x) => `${zaEsc(x.symbol)} ×${x.ilosc}`).join(', ')} · składniki odłóż na wózek`
        : `${zaEsc(d.wariant?.symbol || d.rodzaj)} · ${zaEsc(d.rw || '')} → ${zaEsc(d.pw || '')} · Specjalna ${zaKw(d.cena)} zł · rozłóż Zebrą z „Przyjęć wewnętrznych”`;
      return `<div class="za-dec-wiersz">${sym} <span class="badge badge-ok">zrobione</span> ${co}</div>`;
    }
    const rodzaje = Object.keys(ZA_DEC).filter((r) => !!ZA_DEC[r].zestaw === (p.fs.rodzaj === 8));
    return `<div class="za-dec-wiersz">${sym} `
      + rodzaje.map((r) => `<button type="button" class="btn btn-small" data-za="decyzja" ${dane} data-tw="${tw}" data-rodzaj="${r}">${ZA_DEC[r].przycisk}</button>`).join(' ')
      + (d && d.status === 'blad' ? `<div class="za-wada">Poprzednia próba (${zaEsc(ZA_DEC[d.rodzaj]?.tytul || d.rodzaj || '')}): ${zaEsc(d.blad || '')}</div>` : '')
      + `</div>`;
  }).join('');
  return wiersze ? `<div class="za-decyzje"><div class="za-szary">Nie wraca na półkę albo to zestaw? Wybierz przy towarze:</div>${wiersze}</div>` : '';
}

function zaZamknijDecyzje() { el('za-dec').classList.add('hidden'); zaDec = null; }

async function zaOtworzDecyzje(konto, id, tw, rodzaj) {
  zaDec = { konto, id, tw, rodzaj, plan: null, gotowe: false };
  const o = zaDec;
  el('za-dec').classList.remove('hidden');
  el('za-dec-tytul').textContent = ZA_DEC[rodzaj].tytul;
  el('za-dec-ok').disabled = true;
  el('za-dec-ok').textContent = rodzaj === 'K4R' ? 'Przenieś na K4R' : rodzaj === 'ROZM' ? 'Rozmontuj (RW/PW)' : `Utwórz ${rodzaj} i przenieś (RW/PW)`;
  el('za-dec-tresc').innerHTML = '<p class="hint">Sprawdzam w Subiekcie…</p>';
  try {
    const p = await api(`/api/zwroty-allegro/${encodeURIComponent(konto)}/${encodeURIComponent(id)}/decyzja/${tw}`);
    if (zaDec !== o) return;
    o.plan = p;
    zaRenderDecyzje();
  } catch (e) {
    if (zaDec === o) el('za-dec-tresc').innerHTML = `<p class="komunikat blad">${zaEsc(e.message)}</p>`;
  }
}

// Marża jak w „Cenie sklepu”: od netto, koszt = średnia dostaw bazy (PW wariantu dostaje wartość z RW).
function zaMarza(cena, koszt, vat) {
  const c = Number(String(cena).replace(',', '.'));
  if (!(c > 0) || !(koszt > 0)) return '';
  const netto = c / (1 + (Number(vat) || 0) / 100);
  const m = ((netto - koszt) / netto) * 100;
  return `<span class="${m < 0 ? 'za-wada' : m < 30 ? 'za-ostrz' : 'za-szary'}">marża ${m.toFixed(1).replace('.', ',')}% · zysk ${zaKw(netto - koszt)} zł netto</span>`;
}

function zaRenderDecyzje() {
  const o = zaDec; const p = o.plan; const t = p.towar;
  el('za-dec-tytul').textContent = `${t.symbol} — ${ZA_DEC[o.rodzaj].tytul}`;
  const blokady = [...p.powody];
  if (!p.zapis_wlaczony) blokady.push('Zapis wyłączony na serwerze (ZWROTY_ALLEGRO_ZAPIS).');
  let html = `<dl class="za-dl"><dt>Towar</dt><dd>${zaEsc(t.symbol)} — ${zaEsc(t.nazwa)}</dd>`
    + `<dt>Ilość</dt><dd>${t.ilosc} szt. <span class="za-szary">(K4: stan ${p.baza.stan}, rezerwacje ${p.baza.rez})</span></dd>`;
  if (o.rodzaj === 'K4R') {
    html += `<dt>Dokument</dt><dd>MM K4 → K4R, ze strefy zwrotów (${zaEsc(p.pz)})</dd></dl>`;
  } else if (o.rodzaj === 'ROZM') {
    if (!p.zestaw) blokady.push('To nie jest zestaw.');
    else if (!p.most_rozmontowanie) blokady.push('Most GT nie umie jeszcze rozmontowywać zestawów — potrzebna nowa wersja mostu.');
    html += `<dt>Składniki</dt><dd>${(p.skladniki || []).map((x) => `${zaEsc(x.symbol)} — ${zaEsc(x.nazwa)} <strong>×${x.ilosc}</strong>`
      + (x.koszt ? ` <span class="za-szary">· koszt ${zaKw(x.koszt)} zł</span>` : '')).join('<br>') || '—'}</dd>`
      + `<dt>Dokumenty</dt><dd>RW ${zaEsc(t.symbol)} −${t.ilosc} → PW składników (K4, wartość z RW rozdzielona wg kosztu składników)</dd>`
      + `<dt>Potem</dt><dd>składniki w strefie zwrotów — „Odłóż na wózek” w karcie zwrotu</dd></dl>`;
  } else {
    const w = p.warianty[o.rodzaj];
    if (!p.most_wariant) blokady.push('Most GT nie umie jeszcze zakładać wariantów — potrzebna nowa wersja mostu.');
    if (w.blad) blokady.push(w.blad);
    if (w.istnieje === 'nie_wiem') blokady.push('GT nie odpowiedziało, czy wariant już istnieje.');
    html += `<dt>Wariant</dt><dd><strong>${zaEsc(w.symbol || '—')}</strong> — ${zaEsc(w.nazwa)} `
      + (w.istnieje && w.istnieje !== 'nie_wiem' ? `<span class="badge badge-info">już jest w Subiekcie</span>` : '<span class="badge badge-warn">nowy — założę kopię karty</span>') + `</dd>`
      + `<dt>Specjalna bazy</dt><dd>${zaKw(p.baza.specjalna)} zł${p.baza.koszt ? ` <span class="za-szary">· koszt ${zaKw(p.baza.koszt)} zł netto</span>` : ''}</dd>`
      + `<dt>Cena ${zaEsc(w.symbol || '')}</dt><dd><input type="text" id="za-dec-cena" class="za-dec-cena" inputmode="decimal" value="${w.podpowiedz != null ? zaKw(w.podpowiedz) : ''}"> zł `
      + `<span id="za-dec-marza">${zaMarza(w.podpowiedz, p.baza.koszt, p.baza.vat)}</span>`
      + `<div class="za-szary">Specjalna (sklep). ${w.istnieje && w.istnieje !== 'nie_wiem' ? `Teraz ${zaKw(w.istnieje.specjalna)} zł — inna cena zmieni ją w Subiekcie.` : 'Podpowiedź: tyle, ile zwykle kosztuje ten rodzaj wariantu.'}</div></dd>`
      + `<dt>Dokumenty</dt><dd>RW ${zaEsc(t.symbol)} −${t.ilosc} → PW ${zaEsc(w.symbol || '')} +${t.ilosc} (K4, wartość z RW)</dd></dl>`;
  }
  if (blokady.length) html += `<ul class="za-ostrzezenia">${blokady.map((x) => `<li>${zaEsc(x)}</li>`).join('')}</ul>`;
  el('za-dec-tresc').innerHTML = html;
  el('za-dec-ok').disabled = blokady.length > 0;
  const pole = el('za-dec-cena');
  if (pole) pole.addEventListener('input', () => { el('za-dec-marza').innerHTML = zaMarza(pole.value, p.baza.koszt, p.baza.vat); });
}

const zaHtmlKroki = (kroki) => (kroki || []).map((k) => `<p class="komunikat ${k.ok ? 'ok' : 'blad'}">${k.ok ? '✓' : '✗'} ${zaEsc(k.krok)}: ${zaEsc(k.tekst)}</p>`).join('');

async function zaWykonajDecyzje() {
  const o = zaDec; if (!o) return;
  if (o.gotowe) { zaZamknijDecyzje(); return; }
  const body = { tw_id: o.tw };
  if (o.rodzaj === 'U' || o.rodzaj === 'P') { body.sufiks = o.rodzaj; body.cena = el('za-dec-cena')?.value; }
  el('za-dec-ok').disabled = true;
  el('za-dec-ok').textContent = 'Robię…';
  const sciezka = o.rodzaj === 'K4R' ? 'reklamacja' : o.rodzaj === 'ROZM' ? 'rozmontuj' : 'wariant';
  try {
    const r = await api(`/api/zwroty-allegro/${encodeURIComponent(o.konto)}/${encodeURIComponent(o.id)}/${sciezka}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    el('za-dec-tresc').innerHTML = `<p class="komunikat ${r.ok ? 'ok' : 'blad'}">${r.ok ? 'Gotowe.' : 'Zrobione częściowo — zobacz niżej.'}</p>` + zaHtmlKroki(r.kroki);
  } catch (e) {
    // Błąd zawsze z przyczyną; kroki = co zdążyło się zrobić przed błędem.
    el('za-dec-tresc').innerHTML = zaHtmlKroki(e.dane?.kroki) + `<p class="komunikat blad">✗ ${zaEsc(e.message)}</p>`;
  }
  o.gotowe = true;
  el('za-dec-ok').disabled = false;
  el('za-dec-ok').textContent = 'Zamknij';
  zaOdswiezKarte(o.konto, o.id);
}
