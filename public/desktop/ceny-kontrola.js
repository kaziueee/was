'use strict';

// Ekran Ceny → „Kontrola stanów”: oferty na rynkach, które sprzedają, choć w GT nic nie ma („Zero w GT”), i oferty
// wystawione z WMS, których ilość od wystawienia stoi w miejscu („Zamrożone” — nikt ich nie synchronizuje).
// Liczy job w WMS-Pricing (pricing/kontrola-stanu.js, logika pricing/kontrola-stanu-model.js) co 30 min; API podaje
// gotowy wynik: GET /api/ceny/kontrola-stanu. Ekran nic nie zmienia na rynkach — pokazuje, co poprawić w
// BaseLinkerze / Sellasist albo wyłączyć ręcznie. Plik ładuje się PRZED app.js i używa jego funkcji (el, api,
// cenyEsc, cenyLiczba, formatDatetime, pokazKomunikat, cenyOtworzKarte) dopiero w chwili wywołania.

let kcDane = null, kcNr = 0, kcRodzaj = 'zero', kcPlatforma = '', kcSzukaj = '';

const KC_PLATFORMY = { amazon: 'Amazon', emag: 'eMAG', empik: 'Empik', kaufland: 'Kaufland', allegro: 'Allegro', erli: 'Erli', mediaexpert: 'Media Expert' };
const KC_RODZAJE = {
  zero: { nazwa: 'Zero w GT', opis: 'Aktywna oferta z ilością, a w GT dostępne (Razem − rezerwacje) ≤ 0 — każda sprzedaż to anulowanie' },
  zamrozona: { nazwa: 'Zamrożone ponad GT', opis: 'Wystawione z WMS, ilość bez zmian od wystawienia (ponad dobę) i większa niż dostępne w GT — oferty nikt nie synchronizuje' },
  wszystkie: { nazwa: 'Wszystkie', opis: '' },
};

async function odswiezCenyKontrola({ przelicz = false } = {}) {
  const nr = ++kcNr;
  if (!kcDane) el('kc-lista').innerHTML = '<p class="hint">Wczytuję kontrolę stanów…</p>';
  try {
    if (przelicz) {
      await api('/api/ceny/kontrola-stanu/odswiez', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      pokazKomunikat('Zlecone — repricer przeliczy kontrolę w ciągu ~1–2 min (Erli na żywo, oferty z ostatniej synchronizacji)', 'info');
      setTimeout(() => { if (cenyWidok === 'kontrola') odswiezCenyKontrola(); }, 120 * 1000);
    }
    const d = await api('/api/ceny/kontrola-stanu');
    if (nr !== kcNr) return;
    if (d.brak) {
      el('kc-pasek').innerHTML = '';
      el('kc-lista').innerHTML = `<p class="hint">Kontrola jeszcze się nie policzyła (pierwszy przebieg ~3 min po starcie repricera).${d.blad ? ` Błąd: ${cenyEsc(d.blad)}` : ''}</p>`;
      return;
    }
    kcDane = d;
    kcRenderuj();
  } catch (err) {
    if (nr !== kcNr) return;
    if (err.status === 404) { el('kc-lista').innerHTML = '<p class="hint">Kontrola stanów będzie dostępna po restarcie WMS (nowa trasa /api/ceny/kontrola-stanu).</p>'; return; }
    el('kc-lista').innerHTML = `<p class="hint">${cenyEsc(err.message)}</p>`;
  }
}

function kcWidoczne() {
  const q = kcSzukaj.trim().toUpperCase();
  return kcDane.wynik.lista.filter((x) => (kcRodzaj === 'wszystkie' || x.rodzaj === kcRodzaj)
    && (!kcPlatforma || x.platforma === kcPlatforma)
    && (!q || [x.sku, x.symbol, x.nazwa].some((v) => String(v || '').toUpperCase().includes(q))));
}

function kcRenderuj() {
  const w = kcDane.wynik;
  const wRodzaju = w.lista.filter((x) => kcRodzaj === 'wszystkie' || x.rodzaj === kcRodzaj);
  const platformy = {};
  for (const x of wRodzaju) platformy[x.platforma] = (platformy[x.platforma] || 0) + 1;
  const ile = { zero: w.liczniki.zero, zamrozona: w.liczniki.zamrozona, wszystkie: w.lista.length };
  el('kc-pasek').innerHTML = `
    <div class="ceny-rzad">${Object.entries(KC_RODZAJE).map(([k, r]) => `<button type="button" class="ceny-chip ${k === kcRodzaj ? 'aktywny' : ''}"
      data-kc-rodzaj="${k}" title="${cenyEsc(r.opis)}">${cenyEsc(r.nazwa)} <b>${ile[k]}</b></button>`).join('')}</div>
    <div class="ceny-rzad">
      <button type="button" class="ceny-chip ${kcPlatforma ? '' : 'aktywny'}" data-kc-platforma="">wszystkie rynki</button>
      ${Object.entries(platformy).sort((a, b) => b[1] - a[1]).map(([p, n]) => `<button type="button" class="ceny-chip ${p === kcPlatforma ? 'aktywny' : ''}"
        data-kc-platforma="${cenyEsc(p)}">${cenyEsc(KC_PLATFORMY[p] || p)} <b>${n}</b></button>`).join('')}
      <input type="search" id="kc-szukaj" placeholder="Szukaj SKU lub nazwy…" value="${cenyEsc(kcSzukaj)}" autocomplete="off">
      <button type="button" class="btn btn-small" id="kc-odswiez" title="Policz od nowa (Erli na żywo, reszta z ostatniej synchronizacji list)">↻ Przelicz</button>
    </div>
    <p class="hint">Policzone ${cenyEsc(formatDatetime(w.czas))} (${(w.ms / 1000).toFixed(1)} s) · sprawdzonych ofert ze stanem: ${w.sprawdzone}
      · Erli: ${w.erli_blad ? `<b class="cw-blokada">${cenyEsc(w.erli_blad)}</b>` : `${w.erli_produktow} aktywnych na żywo`}
      ${kcDane.zlecone ? ' · <b>przeliczenie zlecone</b>' : ''}${kcDane.blad ? ` · <b class="cw-blokada">ostatni przebieg: ${cenyEsc(kcDane.blad)}</b>` : ''}</p>`;
  el('kc-pasek').querySelectorAll('[data-kc-rodzaj]').forEach((b) => b.addEventListener('click', () => { kcRodzaj = b.dataset.kcRodzaj; kcPlatforma = ''; kcRenderuj(); }));
  el('kc-pasek').querySelectorAll('[data-kc-platforma]').forEach((b) => b.addEventListener('click', () => { kcPlatforma = b.dataset.kcPlatforma; kcRenderuj(); }));
  el('kc-szukaj').addEventListener('input', (e) => { kcSzukaj = e.target.value; kcRenderujListe(); });
  el('kc-odswiez').addEventListener('click', () => odswiezCenyKontrola({ przelicz: true }));
  kcRenderujListe();
}

function kcRenderujListe() {
  const lista = kcWidoczne();
  if (!lista.length) { el('kc-lista').innerHTML = '<p class="hint">Nic do pokazania — dobra wiadomość.</p>'; return; }
  const wiersz = (x) => {
    const wyst = x.wystawiona
      ? `${cenyEsc(formatDatetime(x.wystawiona.czas))} · ${x.wystawiona.ilosc} szt.${x.wystawiona.kto ? `<div class="cs-sz">${cenyEsc(x.wystawiona.kto)}</div>` : ''}`
      : '<span class="sc-szary">nie z WMS</span>';
    return `<tr>
      <td><span class="${x.rodzaj === 'zero' ? 'cw-blokada' : 'sc-czeka'}">${x.rodzaj === 'zero' ? '⛔ zero w GT' : '❄ zamrożona'}</span>
        ${x.rodzaj === 'zero' && x.zamrozona ? '<div class="cs-sz" title="Do tego ilość stoi od wystawienia — oferta nie jest synchronizowana">i zamrożona</div>' : ''}</td>
      <td>${cenyEsc(KC_PLATFORMY[x.platforma] || x.platforma)} ${cenyEsc(x.rynek)}</td>
      <td><button type="button" class="sc-link" data-kc-karta="${x.tw_id}" title="Karta SKU w Cenach"><b>${cenyEsc(x.sku)}</b></button>
        ${x.zestaw ? ' <span class="cs-sz" title="Zestaw (rodzaj 8) — dostępne liczone ze składników">zestaw</span>' : ''}
        ${x.symbol && x.symbol !== x.sku ? `<div class="cs-sz">GT: ${cenyEsc(x.symbol)}</div>` : ''}${x.nazwa ? `<div class="cs-sz">${cenyEsc(x.nazwa)}</div>` : ''}</td>
      <td class="num"><b>${x.ilosc}</b></td>
      <td class="num">${x.dostepne}</td>
      <td class="num">${x.nadwyzka > 0 ? `+${x.nadwyzka}` : '—'}</td>
      <td>${wyst}</td>
      <td class="cs-sz">${x.widziana ? cenyEsc(formatDatetime(x.widziana)) : '—'}</td>
    </tr>`;
  };
  el('kc-lista').innerHTML = `<div class="tabela-wrapper"><table class="tabela cs-tabela">
    <thead><tr><th>Problem</th><th>Rynek</th><th>SKU</th><th title="Ilość oferty na rynku (z ostatniej synchronizacji listy)">Na rynku</th>
      <th title="Dostępne w GT: K4+K4G+MAG+LS − rezerwacje; zestaw: więcej z własnego stanu i ze składników">Dostępne GT</th>
      <th title="O ile oferta obiecuje więcej, niż mamy">Ponad GT</th><th>Wystawiona z WMS</th><th title="Kiedy repricer ostatnio widział tę ilość na rynku">Dane rynku z</th></tr></thead>
    <tbody>${lista.map(wiersz).join('')}</tbody></table></div><p class="hint">${lista.length} ofert</p>`;
  el('kc-lista').querySelectorAll('[data-kc-karta]').forEach((b) => b.addEventListener('click', () => cenyOtworzKarte(Number(b.dataset.kcKarta))));
}
