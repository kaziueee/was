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
// Ustawa: 14 dni na zwrot wpłaty od otrzymania towaru. Allegro nie podaje daty doręczenia paczki, a `updatedAt`
// się do tego nie nadaje (08.12: wszystkie 27 dostarczonych miały zmianę „dziś”), więc liczymy dni od ZGŁOSZENIA
// zwrotu — to górna granica: paczka dotarła później. Od 10 dni wiersz świeci na czerwono.
const ZA_UWAGA_DNI = 10;

const ZA_FILTRY = [
  ['do_obslugi', 'Do obsługi', (z) => z.status === 'DELIVERED' && z.karta?.stan !== 'obsluzony'],
  ['gotowe', 'Dostarczone bez uwag', (z) => z.karta?.stan === 'gotowy'],
  ['wyjasnic', 'Do wyjaśnienia', (z) => z.status === 'DELIVERED' && (z.karta?.stan === 'do_wyjasnienia' || z.karta?.blad)],
  ['dostarczone', 'Dostarczone — wszystkie', (z) => z.status === 'DELIVERED'],
  ['w_drodze', 'W drodze / nadane', (z) => z.status !== 'DELIVERED'],
  ['wszystkie', 'Wszystkie', () => true],
];

function zaDniOd(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? Math.floor((Date.now() - t) / 864e5) : null;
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
    tb.innerHTML = '<tr><td colspan="8" class="hint">Nic w tym widoku.</td></tr>';
    return;
  }
  tb.innerHTML = widoczne.map((z) => {
    const k = z.karta;
    const [stanTxt, stanKl] = k?.blad ? ['błąd odczytu', 'badge-err']
      : (k ? ZA_STAN[k.stan] : [z.status_opis, 'badge-info']);
    const szt = z.pozycje.reduce((s, p) => s + p.ilosc, 0);
    const towar = z.pozycje[0]?.nazwa || '';
    const dni = zaDniOd(z.utworzony);
    const pilne = z.status === 'DELIVERED' && dni != null && k?.stan !== 'obsluzony' && dni >= ZA_UWAGA_DNI;
    return `<tr class="za-tr${z.id === zaWybrany ? ' wybrany' : ''}" data-id="${zaEsc(z.id)}" data-konto="${zaEsc(z.konto)}">`
      + `<td><span class="badge ${stanKl}">${zaEsc(stanTxt)}</span>${k?.ostrzezenia?.length ? ` <span class="za-ile-ostrz" title="${zaEsc(k.ostrzezenia.map((o) => o.tekst).join('\n'))}">⚠ ${k.ostrzezenia.length}</span>` : ''}</td>`
      + `<td><strong>${zaEsc(z.numer || '–')}</strong><div class="za-szary za-konto">${zaEsc(ZA_KONTA[z.konto] || z.konto)} · ${zaEsc(z.rynek || '')}</div></td>`
      + `<td class="za-towar" title="${zaEsc(z.pozycje.map((p) => p.nazwa).join('\n'))}">${zaEsc(towar)}${z.pozycje.length > 1 ? ` <span class="za-szary">+${z.pozycje.length - 1}</span>` : ''}</td>`
      + `<td>${szt}</td>`
      + `<td class="za-kw">${k?.kwoty ? `${zaKw(k.kwoty.towary)} ${zaEsc(k.kwoty.waluta || '')}` : '<span class="za-szary">–</span>'}</td>`
      + `<td>${k?.fs ? zaEsc(k.fs.numer) : (k && !k.blad ? '<span class="za-szary">brak</span>' : '')}</td>`
      + `<td>${zaEsc(z.przewoznik || 'bez listu')}</td>`
      + `<td class="${pilne ? 'za-pilne' : ''}" title="${zaEsc(zaData(z.utworzony))}">${dni != null ? `${dni} dni` : '–'}</td>`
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
      + (tw ? `<img class="za-zdj" src="/api/produkty/${Number(tw)}/zdjecie?rozmiar=mini" alt="" loading="lazy" onerror="this.remove()">` : '')
      + `<div class="za-poz-towar"><div class="za-sym">${zaEsc(p.fs?.symbol || p.sku || '')}</div>`
      + `<div class="za-poz-nazwa">${zaEsc(p.fs?.nazwa || p.nazwa)}</div>`
      + `<div class="za-poz-liczby">${p.ilosc} szt. × ${zaKw(p.cena)} = <strong>${zaKw(p.wartosc)} ${zaEsc(p.waluta || '')}</strong> · ${fs}</div></div>`
      + `</div>`
      + `<div class="za-poz-powod"><span class="${p.do_obejrzenia ? 'za-wada' : 'za-szary'}">Powód: ${zaEsc(p.powod_opis)}</span>`
      + (p.komentarz ? `<blockquote class="za-koment">„${zaEsc(p.komentarz)}”</blockquote>` : '')
      + `</div></div>`;
  }).join('');
  const wplaty = (k.wplaty?.lista || []).map((r) =>
    `<li>${zaData(r.data)} · ${zaKw(r.kwota)} ${zaEsc(r.waluta || '')} · ${zaEsc(r.status)}${r.z_dostawa ? ' · z dostawą' : ''}</li>`).join('');
  const kfs = k.kfs == null ? 'nie wiem (GT nie odpowiada)'
    : (k.kfs.length ? k.kfs.map((x) => `${zaEsc(x.numer)} (${zaEsc(x.data || '')}, ${zaKw(x.wartosc_pln)} zł)`).join(', ') : 'jeszcze nie ma');
  const paczki = k.paczki.map((p) => `${zaEsc(p.przewoznik || '?')} ${zaEsc(p.list || '')}${p.list_przewoznika ? ` / ${zaEsc(p.list_przewoznika)}` : ''}`).join(', ') || 'Allegro nie zna listu';
  return `<div class="za-karta">`
    + `<div class="za-karta-nagl"><h3>Zwrot ${zaEsc(k.numer || '')}</h3><span class="badge ${stanKl}">${zaEsc(stanTxt)}</span></div>`
    + `<p class="za-szary">${zaEsc(ZA_KONTA[k.konto] || k.konto)} · Allegro ${zaEsc(k.rynek || '')} · ${zaEsc(k.status_opis)} · zgłoszony ${zaData(k.utworzony)}</p>`
    + (k.ostrzezenia.length ? `<ul class="za-ostrzezenia">${k.ostrzezenia.map((o) => `<li>${zaEsc(o.tekst)}</li>`).join('')}</ul>` : '')
    + `<div class="za-pozycje">${pozycje}</div>`
    + `<dl class="za-dl">`
    + `<dt>Do zwrotu za towar</dt><dd><strong>${zaKw(k.kwoty.towary)} ${zaEsc(w)}</strong>${k.kwoty.zaplacono != null ? ` <span class="za-szary">(zapłacone ${zaKw(k.kwoty.zaplacono)})</span>` : ''}</dd>`
    + `<dt>Dostawa</dt><dd>${zaKw(k.kwoty.dostawa)} ${zaEsc(w)}${k.kwoty.dostawa > 0 ? (k.kwoty.caly ? ' — zwrot całego zamówienia (do decyzji, czy oddać)' : ' — zwrot częściowy') : ''}</dd>`
    + `<dt>Zwroty wpłat</dt><dd>${wplaty ? `<ul class="za-lista-wplat">${wplaty}</ul>` : 'brak'}</dd>`
    + `<dt>Płatność</dt><dd>${zaEsc(k.platnosc?.typ || '–')} / ${zaEsc(k.platnosc?.operator || '–')}${k.dane_do_przelewu ? ' · klient podał konto do przelewu' : ''}</dd>`
    + `<dt>FS</dt><dd>${k.fs ? `${zaEsc(k.fs.numer)} (${zaEsc(k.fs.data || '')}, ${zaEsc(k.fs.waluta || '')})` : (k.gt_ok ? 'nie znaleziona' : 'GT nie odpowiada')}</dd>`
    + `<dt>Karta</dt><dd>${zaEsc(k.fs?.karta_nazwa || '–')}${k.karta_oczekiwana && k.fs?.karta_nazwa !== k.karta_oczekiwana ? ` <span class="za-ostrz">(z zamówienia: ${zaEsc(k.karta_oczekiwana)})</span>` : ''}</dd>`
    + `<dt>KFS</dt><dd>${kfs}</dd>`
    + `<dt>Paczka</dt><dd>${paczki}</dd>`
    + `</dl></div>`;
}

function zaRenderSzczegoly(karty) {
  el('za-szczegoly').innerHTML = karty.map(zaHtmlKarty).join('');
}
