'use strict';

// Ekran Ceny → „Kontrola stanów”: oferty na rynkach, które sprzedają, choć w GT nic nie ma („Zero w GT”), i oferty
// wystawione z WMS, których ilość od wystawienia stoi w miejscu („Zamrożone” — nikt ich nie synchronizuje).
// Liczy job w WMS-Pricing (pricing/kontrola-stanu.js, logika pricing/kontrola-stanu-model.js) co 30 min; API podaje
// gotowy wynik: GET /api/ceny/kontrola-stanu. „Wyzeruj” (pojedynczo albo zaznaczone) zamyka ofertę przy zerze w GT:
// POST /api/ceny/kontrola-stanu/zeruj — backend sprawdza GT i rynek na żywo (pricing/zerowanie.js). Automat robi to
// samo w workerze (PRICING_KONTROLA_ZERUJ); ostatnie zerowania i stan automatu: GET /kontrola-stanu/zerowania. Plik ładuje się PRZED app.js i używa jego funkcji (el, api,
// cenyEsc, cenyLiczba, formatDatetime, pokazKomunikat, cenyOtworzKarte) dopiero w chwili wywołania.

let kcDane = null, kcNr = 0, kcRodzaj = 'zero', kcPlatforma = '', kcSzukaj = '', kcZer = null, kcZaznaczone = new Set(), kcTrwa = false;

const KC_PLATFORMY = { amazon: 'Amazon', emag: 'eMAG', empik: 'Empik', kaufland: 'Kaufland', allegro: 'Allegro', erli: 'Erli', mediaexpert: 'Media Expert', vonhalsky: 'Von Halsky' };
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
      pokazKomunikat('Zlecone — repricer przeliczy kontrolę w ciągu ~1–2 min (Erli, Media Expert i Von Halsky na żywo, oferty z ostatniej synchronizacji)', 'info');
      setTimeout(() => { if (cenyWidok === 'kontrola') odswiezCenyKontrola(); }, 120 * 1000);
    }
    const [d, z] = await Promise.all([api('/api/ceny/kontrola-stanu'), api('/api/ceny/kontrola-stanu/zerowania').catch(() => null)]);
    if (nr !== kcNr) return;
    kcZer = z;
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

const kcKlucz = (x) => `${x.platforma}|${x.rynek}|${String(x.sku || '').trim().toUpperCase()}`;
const kcDaSieZerowac = (x) => x.rodzaj === 'zero' && !!kcZer?.obslugiwane?.includes(x.platforma);

// Ostatnie zerowanie pozycji (z 7 dni) — dopisek w wierszu. Lista bierze ilość z synchronizacji rynku (Amazon i Empik
// raz na dobę), więc: dane rynku STARSZE niż nasze zerowanie = lista jeszcze nie wie; NOWSZE, a ilość dalej jest =
// integracja przywraca (ta sama reguła co automat, pricing/zerowanie-model.js).
const kcUtc = (t) => new Date(String(t).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(t)) ? '' : 'Z'));
function kcZerowanie(x) {
  const h = (kcZer?.historia || []).filter((z) => kcKlucz(z) === kcKlucz(x));
  if (!h.length) return '';
  const z = h[h.length - 1];
  const kiedy = kcUtc(z.czas);
  const ok = h.filter((y) => y.status === 'ok').pop();
  const wraca = ok && x.rodzaj === 'zero' && x.widziana && kcUtc(x.widziana) > kcUtc(ok.czas);
  const etykieta = { ok: '✓ wyzerowana', odmowa: '✗ odmowa', blad: '✗ błąd', juz_zero: 'już 0', gt_ma_stan: 'GT ma stan', podglad: 'podgląd' }[z.status] || z.status;
  return `<div class="cs-sz" title="${cenyEsc(z.opis || '')}">${cenyEsc(etykieta)} ${cenyEsc(formatDatetime(kiedy.toISOString()))}
    ${z.tryb === 'auto' ? '(automat)' : z.kto ? `(${cenyEsc(z.kto)})` : ''}${wraca ? ' · <b class="cw-blokada">integracja przywraca — powiąż w BaseLinkerze / Sellasist</b>'
      : ['ok', 'juz_zero'].includes(z.status) && x.widziana && kcUtc(x.widziana) <= kiedy ? ' · lista z danych rynku sprzed zerowania' : ''}</div>`;
}

async function kcZeruj(klucze) {
  if (kcTrwa || !klucze.length) return;
  const pozycje = kcDane.wynik.lista.filter((x) => klucze.includes(kcKlucz(x)));
  const opis = pozycje.slice(0, 12).map((x) => `• ${KC_PLATFORMY[x.platforma] || x.platforma} ${x.rynek} ${x.sku}: ${x.ilosc} szt. → 0`).join('\n');
  if (!confirm(`Wyzerować ${pozycje.length} ofert na rynkach?\n\n${opis}${pozycje.length > 12 ? `\n… i ${pozycje.length - 12} więcej` : ''}`
    + '\n\nPrzed zapisem WMS sprawdzi stan w GT i ofertę na rynku. Allegro: oferta zostanie zakończona.')) return;
  kcTrwa = true;
  kcRenderujListe();
  try {
    const d = await api('/api/ceny/kontrola-stanu/zeruj', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ klucze }) });
    const ok = d.wyniki.filter((w) => w.status === 'ok').length;
    const zle = d.wyniki.filter((w) => !['ok', 'juz_zero'].includes(w.status));
    pokazKomunikat(`Wyzerowane: ${ok} z ${d.wyniki.length}${zle.length ? ` · nie: ${zle.map((w) => `${w.klucz.split('|').slice(1).join(' ')} — ${w.opis}`).join('; ')}` : ''}`, zle.length ? 'error' : 'success');
    kcZaznaczone.clear();
  } catch (err) {
    pokazKomunikat(`Zerowanie: ${err.message}`, 'error');
  } finally {
    kcTrwa = false;
    await odswiezCenyKontrola();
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
      <button type="button" class="btn btn-small" id="kc-odswiez" title="Policz od nowa (Erli, Media Expert i Von Halsky na żywo, reszta z ostatniej synchronizacji list)">↻ Przelicz</button>
    </div>
    <p class="hint">Policzone ${cenyEsc(formatDatetime(w.czas))} (${(w.ms / 1000).toFixed(1)} s) · sprawdzonych ofert ze stanem: ${w.sprawdzone}
      · Erli: ${w.erli_blad ? `<b class="cw-blokada">${cenyEsc(w.erli_blad)}</b>` : `${w.erli_produktow} aktywnych na żywo`}
      ${w.me_ofert != null || w.me_blad ? ` · Media Expert: ${w.me_blad ? `<b class="cw-blokada">${cenyEsc(w.me_blad)}</b>` : `${w.me_ofert} aktywnych na żywo`}` : ''}
      ${w.vh_ofert != null || w.vh_blad ? ` · Von Halsky: ${w.vh_blad ? `<b class="cw-blokada">${cenyEsc(w.vh_blad)}</b>` : `${w.vh_ofert} aktywnych na żywo`}` : ''}
      ${kcDane.zlecone ? ' · <b>przeliczenie zlecone</b>' : ''}
      · automat zamykania: ${kcZer?.auto?.wlaczony ? (kcZer.auto.podglad ? '<b>podgląd</b> (nic nie wysyła)' : `<b>włączony</b> (${cenyEsc(kcZer.auto.platformy.join(', '))})`) : 'wyłączony'}
      ${kcZer?.auto?.ostatni ? ` — ostatnio ${cenyEsc(formatDatetime(kcZer.auto.ostatni.czas))}: wyzerowane ${kcZer.auto.ostatni.zapisane}${kcZer.auto.ostatni.przywraca ? `, ${kcZer.auto.ostatni.przywraca} wraca po zerowaniu` : ''}` : ''}${kcDane.blad ? ` · <b class="cw-blokada">ostatni przebieg: ${cenyEsc(kcDane.blad)}</b>` : ''}</p>`;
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
    const k = kcKlucz(x);
    const zeruj = kcDaSieZerowac(x)
      ? `<label class="cs-sz"><input type="checkbox" data-kc-zazn="${cenyEsc(k)}" ${kcZaznaczone.has(k) ? 'checked' : ''} ${kcTrwa ? 'disabled' : ''}></label>
         <button type="button" class="btn btn-small" data-kc-zeruj="${cenyEsc(k)}" ${kcTrwa ? 'disabled' : ''} title="Ustaw 0 szt. na rynku (Allegro: zakończ ofertę). Przed zapisem sprawdzam GT i rynek na żywo.">Wyzeruj</button>`
      : x.rodzaj === 'zero' ? '<span class="cs-sz">ręcznie w panelu</span>' : '';
    return `<tr>
      <td>${zeruj}${kcZerowanie(x)}</td>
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
    <thead><tr><th>Zamknij</th><th>Problem</th><th>Rynek</th><th>SKU</th><th title="Ilość oferty na rynku (z ostatniej synchronizacji listy)">Na rynku</th>
      <th title="Dostępne w GT: K4+K4G+MAG+LS − rezerwacje; zestaw: więcej z własnego stanu i ze składników">Dostępne GT</th>
      <th title="O ile oferta obiecuje więcej, niż mamy">Ponad GT</th><th>Wystawiona z WMS</th><th title="Kiedy repricer ostatnio widział tę ilość na rynku">Dane rynku z</th></tr></thead>
    <tbody>${lista.map(wiersz).join('')}</tbody></table></div>
    <p class="hint">${lista.length} ofert${lista.some(kcDaSieZerowac) ? ` · <button type="button" class="btn btn-small" id="kc-zaznacz">Zaznacz wszystkie do zerowania</button>
      <button type="button" class="btn btn-small btn-danger" id="kc-zeruj-zazn" ${kcZaznaczone.size && !kcTrwa ? '' : 'disabled'}>${kcTrwa ? 'Zeruję…' : `Wyzeruj zaznaczone (${kcZaznaczone.size})`}</button>` : ''}</p>`;
  el('kc-lista').querySelectorAll('[data-kc-karta]').forEach((b) => b.addEventListener('click', () => cenyOtworzKarte(Number(b.dataset.kcKarta))));
  el('kc-lista').querySelectorAll('[data-kc-zeruj]').forEach((b) => b.addEventListener('click', () => kcZeruj([b.dataset.kcZeruj])));
  el('kc-lista').querySelectorAll('[data-kc-zazn]').forEach((c) => c.addEventListener('change', () => {
    if (c.checked) kcZaznaczone.add(c.dataset.kcZazn); else kcZaznaczone.delete(c.dataset.kcZazn);
    kcRenderujListe();
  }));
  el('kc-zaznacz')?.addEventListener('click', () => { for (const x of lista) if (kcDaSieZerowac(x)) kcZaznaczone.add(kcKlucz(x)); kcRenderujListe(); });
  el('kc-zeruj-zazn')?.addEventListener('click', () => kcZeruj([...kcZaznaczone].slice(0, 30)));
}
