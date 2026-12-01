'use strict';

// Ekran Ceny → „Cena sklepu” (2026-12-01): cena SPECJALNA w Subiekcie (poziom 3) = cena sklepu poszukiwaczefrajdy.pl.
// Lista liczy worker WMS-Pricing (pricing/cena-sklepu.js) co 30 min; GET /api/ceny/sklep podaje gotowy wynik.
// Zapis: POST /api/ceny/sklep/cena → most (Sfera) — najpierw podgląd z ostrzeżeniami, potem potwierdzenie.
// Marża = handlowa, od netto (jak tc_Marza w GT); podłoga i podpowiedź = 30% (decyzje usera 2026-12-01).
// Tylko admin — zamkiem jest backend (routes/ceny-sklep.js), chip chowa pokazZakladkeAdmina.
// Plik ładuje się PRZED app.js i używa jego funkcji (el, api, cenyEsc, cenyLiczba, formatDatetime, pokazKomunikat)
// dopiero w chwili wywołania.

let skDane = null, skNr = 0, skStatus = null, skSzukaj = '', skSort = 'marza', skIle = 300, skStrona = 0;
const SK_KAFLI = 30;             // widok „Droższe niż Allegro”: tyle propozycji naraz (prośba usera 2026-12-01)
const skOdznaczone = new Set();  // kafle, które user odznaczył (domyślnie każda propozycja jest zaznaczona)
const skNowe = new Map();        // tw_id → wpisana nowa cena (tekst) — przeżywa przerysowanie listy
const skZaznaczone = new Set();

const SK_STATUSY = {
  drozej_allegro: { nazwa: 'Droższe niż Allegro', opis: 'Sklep droższy o ponad 2% od naszej najtańszej oferty Allegro PL — propozycja: cena Allegro (,99), nie poniżej marży 30%' },
  zero: { nazwa: 'Zero', opis: 'Specjalna = 0 — sklep nie ma ceny, a wystawianie na rynki jest zablokowane' },
  strata: { nazwa: 'Strata', opis: 'Specjalna poniżej kosztu zakupu (średnia dostaw na stanie)' },
  pod_podloga: { nazwa: 'Marża < 30%', opis: 'Marża handlowa (od netto) poniżej podłogi 30%' },
  brak_kosztu: { nazwa: 'Brak kosztu', opis: 'Koszt zakupu nieznany — marży nie da się policzyć' },
  ok: { nazwa: 'OK', opis: 'Marża co najmniej 30%' },
  bez_flagi: { nazwa: 'Bez flagi sklepu', opis: 'Stan na K4/K4G, ale w Subiekcie bez „do sklepu internetowego” — łącznik i BaseLinker ich nie biorą' },
  wszystkie: { nazwa: 'Wszystkie', opis: '' },
};
const SK_SORTY = { marza: 'marża rosnąco', stan: 'stan malejąco', sku: 'SKU' };

// Marża z ceny — tylko podgląd w trakcie pisania; backend liczy od nowa przy zapisie (services/cena-sklepu-model.js).
function skWycena(brutto, koszt, vat) {
  if (!(brutto > 0)) return null;
  const netto = Math.round((brutto / (1 + (vat ?? 23) / 100)) * 100) / 100;
  if (!(koszt > 0)) return { netto, zysk: null, marza: null };
  const zysk = netto - koszt;
  return { netto, zysk, marza: (zysk / netto) * 100 };
}
const skCena = (t) => { const s = String(t ?? '').trim().replace(/\s/g, '').replace(',', '.'); return /^\d+(\.\d{1,2})?$/.test(s) ? Number(s) : null; };
const skProc = (m) => (m == null ? '—' : `${cenyLiczba(m, 1)}%`);
const skKlasaMarzy = (m) => (m == null ? '' : m < 0 ? 'cw-blokada' : m < 30 ? 'sc-czeka' : '');

async function odswiezCenySklep({ przelicz = false } = {}) {
  const nr = ++skNr;
  if (!skDane) el('sk-lista').innerHTML = '<p class="hint">Wczytuję ceny sklepu…</p>';
  try {
    if (przelicz) {
      await api('/api/ceny/sklep/odswiez', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      pokazKomunikat('Zlecone — lista przeliczy się w ciągu ~1–2 min', 'info');
      setTimeout(() => { if (cenyWidok === 'sklep') odswiezCenySklep(); }, 90 * 1000);
    }
    const d = await api('/api/ceny/sklep');
    if (nr !== skNr) return;
    if (d.brak) {
      el('sk-pasek').innerHTML = '';
      el('sk-lista').innerHTML = `<p class="hint">Lista jeszcze się nie policzyła (pierwszy przebieg ~3 min po starcie repricera).${d.blad ? ` Błąd: ${cenyEsc(d.blad)}` : ''}</p>`;
      return;
    }
    skDane = d;
    if (!skStatus) skStatus = ['drozej_allegro', 'zero', 'strata', 'pod_podloga'].find((k) => d.wynik.liczniki[k]) || 'wszystkie';
    skRenderuj();
  } catch (err) {
    if (nr !== skNr) return;
    if (err.status === 404) { el('sk-lista').innerHTML = '<p class="hint">Cena sklepu będzie dostępna po restarcie WMS (nowa trasa /api/ceny/sklep).</p>'; return; }
    if (err.status === 403) { el('sk-lista').innerHTML = '<p class="hint">Cena sklepu jest tylko dla administratora.</p>'; return; }
    el('sk-lista').innerHTML = `<p class="hint">${cenyEsc(err.message)}</p>`;
  }
}

function skPasuje(x, status) {
  if (status === 'wszystkie') return true;
  if (status === 'bez_flagi') return !x.sklep;
  if (status === 'drozej_allegro') return x.sklep && x.propozycja_allegro?.cena != null;
  return x.status === status;
}

function skWidoczne() {
  const q = skSzukaj.trim().toUpperCase();
  const lista = skDane.wynik.lista.filter((x) => skPasuje(x, skStatus)
    && (!q || [x.symbol, x.nazwa, x.ean, x.grupa].some((v) => String(v || '').toUpperCase().includes(q))));
  const por = {
    marza: (a, b) => (a.marza ?? -1e9) - (b.marza ?? -1e9) || a.symbol.localeCompare(b.symbol),
    stan: (a, b) => b.stan - a.stan || a.symbol.localeCompare(b.symbol),
    sku: (a, b) => a.symbol.localeCompare(b.symbol),
  }[skSort];
  return lista.sort(por);
}

function skRenderuj() {
  const w = skDane.wynik;
  const ile = { ...w.liczniki, wszystkie: w.lista.length };
  el('sk-pasek').innerHTML = `
    <div class="ceny-rzad">${Object.entries(SK_STATUSY).map(([k, s]) => `<button type="button" class="ceny-chip ${k === skStatus ? 'aktywny' : ''}"
      data-sk-status="${k}" title="${cenyEsc(s.opis)}">${cenyEsc(s.nazwa)} <b>${ile[k] || 0}</b></button>`).join('')}</div>
    <div class="ceny-rzad">
      <input type="search" id="sk-szukaj" placeholder="Szukaj SKU, EAN, nazwy, grupy…" value="${cenyEsc(skSzukaj)}" autocomplete="off">
      <select id="sk-sort" title="Kolejność">${Object.entries(SK_SORTY).map(([k, n]) => `<option value="${k}" ${k === skSort ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <button type="button" class="btn btn-small" id="sk-podpowiedz" title="Wpisz w zaznaczonych cenę dla marży 30% (końcówka ,99)">Podpowiedź 30% w zaznaczonych</button>
      <button type="button" class="btn btn-small btn-primary" id="sk-zapisz-zazn">Zapisz zaznaczone</button>
      <button type="button" class="btn btn-small" id="sk-odswiez" title="Policz listę od nowa (Subiekt)">↻ Przelicz</button>
    </div>
    <p class="hint">Policzone ${cenyEsc(formatDatetime(w.czas))} (${(w.ms / 1000).toFixed(1)} s) · towary ze stanem dostępnym na K4+K4G ·
      koszt = średnia dostaw na stanie · marża handlowa od netto · podłoga ${w.podloga}% · konkurencja (Google, Ceneo): wkrótce
      ${skDane.zlecone ? ' · <b>przeliczenie zlecone</b>' : ''}${skDane.blad ? ` · <b class="cw-blokada">ostatni przebieg: ${cenyEsc(skDane.blad)}</b>` : ''}</p>`;
  el('sk-pasek').querySelectorAll('[data-sk-status]').forEach((b) => b.addEventListener('click', () => { skStatus = b.dataset.skStatus; skIle = 300; skStrona = 0; skRenderuj(); }));
  el('sk-szukaj').addEventListener('input', (e) => { skSzukaj = e.target.value; skIle = 300; skRenderujListe(); });
  el('sk-sort').addEventListener('change', (e) => { skSort = e.target.value; skRenderujListe(); });
  el('sk-odswiez').addEventListener('click', () => odswiezCenySklep({ przelicz: true }));
  el('sk-podpowiedz').addEventListener('click', skWpiszPodpowiedzi);
  el('sk-zapisz-zazn').addEventListener('click', () => skZapisz([...skZaznaczone]));
  skRenderujListe();
}

function skKomorkaNowej(x) {
  const t = skNowe.get(x.tw_id) ?? '';
  const c = skCena(t);
  const w = c != null ? skWycena(c, x.koszt, x.vat) : null;
  return `<input type="text" class="sk-nowa" data-sk-nowa="${x.tw_id}" value="${cenyEsc(t)}" placeholder="cena" inputmode="decimal" size="7">
    <div class="cs-sz" data-sk-ocena="${x.tw_id}">${w ? `<span class="${skKlasaMarzy(w.marza)}">${skProc(w.marza)}</span>${w.zysk != null ? ` · ${cenyLiczba(w.zysk)} zł` : ''}` : (t && c == null ? '<span class="cw-blokada">zła cena</span>' : '')}</div>`;
}

function skRenderujListe() {
  if (skStatus === 'drozej_allegro') return skRenderujKafle();
  const lista = skWidoczne();
  if (!lista.length) { el('sk-lista').innerHTML = '<p class="hint">Nic do pokazania.</p>'; return; }
  const widac = lista.slice(0, skIle);
  const wiersz = (x) => `<tr data-sk-wiersz="${x.tw_id}">
      <td><input type="checkbox" data-sk-zazn="${x.tw_id}" ${skZaznaczone.has(x.tw_id) ? 'checked' : ''}></td>
      <td><b>${cenyEsc(x.symbol)}</b>${x.zestaw ? ' <span class="cs-sz">zestaw</span>' : ''}${x.sklep ? '' : ' <span class="sc-czeka" title="W Subiekcie bez flagi „do sklepu internetowego”">bez flagi</span>'}
        <div class="cs-sz">${cenyEsc(x.nazwa)}</div>${x.grupa ? `<div class="cs-sz">${cenyEsc(x.grupa)}</div>` : ''}</td>
      <td class="num">${x.stan}</td>
      <td class="num">${x.koszt != null ? cenyLiczba(x.koszt) : '—'}${x.koszt_zrodlo && x.koszt_zrodlo !== 'dostawy' ? `<div class="cs-sz">${cenyEsc(x.koszt_zrodlo)}</div>` : ''}</td>
      <td class="num"><b>${x.teraz > 0 ? cenyLiczba(x.teraz) : '<span class="cw-blokada">0</span>'}</b></td>
      <td class="num"><span class="${skKlasaMarzy(x.marza)}">${skProc(x.marza)}</span>${x.zysk != null ? `<div class="cs-sz">${cenyLiczba(x.zysk)} zł</div>` : ''}</td>
      <td class="num">${x.konkurencja != null ? `${cenyLiczba(x.konkurencja)}<div class="cs-sz">${cenyEsc(x.konkurencja_zrodlo || '')}</div>` : '<span class="sc-szary">—</span>'}</td>
      <td class="num">${x.podpowiedz != null ? `<button type="button" class="sc-link" data-sk-wstaw="${x.tw_id}" title="Wpisz jako nową cenę">${cenyLiczba(x.podpowiedz)}</button>` : '—'}</td>
      <td>${skKomorkaNowej(x)}</td>
      <td><button type="button" class="btn btn-small" data-sk-zapisz="${x.tw_id}">Zapisz</button></td>
    </tr>`;
  el('sk-lista').innerHTML = `<div class="tabela-wrapper"><table class="tabela cs-tabela">
    <thead><tr><th><input type="checkbox" id="sk-zazn-wszystkie" title="Zaznacz widoczne"></th><th>Towar</th>
      <th title="Dostępne na K4+K4G (stan − rezerwacje)">Stan</th><th title="Koszt zakupu netto: średnia dostaw na stanie (bez stanu — kartoteka)">Koszt</th>
      <th title="Cena Specjalna brutto w Subiekcie = cena sklepu">Specjalna</th><th title="Marża handlowa od netto i zysk na sztuce">Marża</th>
      <th title="Najniższa cena konkurencji (Google, Ceneo) — wkrótce">Konkurencja</th><th title="Cena dla marży 30%, końcówka ,99">Podpowiedź 30%</th>
      <th>Nowa cena</th><th></th></tr></thead>
    <tbody>${widac.map(wiersz).join('')}</tbody></table></div>
    <p class="hint">${widac.length < lista.length ? `Pokazano ${widac.length} z ${lista.length} — <button type="button" class="sc-link" id="sk-wiecej">pokaż wszystkie</button>` : `${lista.length} towarów`}
      ${skZaznaczone.size ? ` · zaznaczonych: <b>${skZaznaczone.size}</b>` : ''}</p>`;
  const lst = el('sk-lista');
  lst.querySelector('#sk-wiecej')?.addEventListener('click', () => { skIle = Infinity; skRenderujListe(); });
  lst.querySelector('#sk-zazn-wszystkie').addEventListener('change', (e) => {
    for (const x of widac) { if (e.target.checked) skZaznaczone.add(x.tw_id); else skZaznaczone.delete(x.tw_id); }
    skRenderujListe();
  });
  lst.querySelectorAll('[data-sk-zazn]').forEach((c) => c.addEventListener('change', () => {
    const id = Number(c.dataset.skZazn);
    if (c.checked) skZaznaczone.add(id); else skZaznaczone.delete(id);
  }));
  lst.querySelectorAll('[data-sk-nowa]').forEach((i) => i.addEventListener('input', () => {
    const id = Number(i.dataset.skNowa);
    if (i.value.trim()) { skNowe.set(id, i.value); skZaznaczone.add(id); } else skNowe.delete(id);
    const x = skDane.wynik.lista.find((y) => y.tw_id === id);
    const c = skCena(i.value), w = c != null ? skWycena(c, x.koszt, x.vat) : null;
    lst.querySelector(`[data-sk-ocena="${id}"]`).innerHTML = w ? `<span class="${skKlasaMarzy(w.marza)}">${skProc(w.marza)}</span>${w.zysk != null ? ` · ${cenyLiczba(w.zysk)} zł` : ''}`
      : (i.value.trim() ? '<span class="cw-blokada">zła cena</span>' : '');
    const box = lst.querySelector(`[data-sk-zazn="${id}"]`); if (box) box.checked = skZaznaczone.has(id);
  }));
  lst.querySelectorAll('[data-sk-nowa]').forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') skZapisz([Number(i.dataset.skNowa)]); }));
  lst.querySelectorAll('[data-sk-wstaw]').forEach((b) => b.addEventListener('click', () => {
    const id = Number(b.dataset.skWstaw);
    const x = skDane.wynik.lista.find((y) => y.tw_id === id);
    skNowe.set(id, cenyLiczba(x.podpowiedz)); skZaznaczone.add(id); skRenderujListe();
  }));
  lst.querySelectorAll('[data-sk-zapisz]').forEach((b) => b.addEventListener('click', () => skZapisz([Number(b.dataset.skZapisz)])));
}

function skWpiszPodpowiedzi() {
  let n = 0;
  for (const id of skZaznaczone) {
    const x = skDane.wynik.lista.find((y) => y.tw_id === id);
    if (x?.podpowiedz != null) { skNowe.set(id, cenyLiczba(x.podpowiedz)); n++; }
  }
  pokazKomunikat(n ? `Wpisano podpowiedź w ${n} towarach — sprawdź i „Zapisz zaznaczone”` : 'Zaznacz towary (z kosztem), żeby wpisać podpowiedź', n ? 'info' : 'blad');
  skRenderujListe();
}

// Zapis: podgląd (ostrzeżenia, ceny zmienione w Subiekcie) → okno potwierdzenia → zapis z potwierdz: true.
async function skZapisz(ids) {
  const zmiany = [];
  for (const id of ids) {
    const x = skDane.wynik.lista.find((y) => y.tw_id === id);
    const t = skNowe.get(id) ?? (x?.propozycja_allegro?.cena != null ? cenyLiczba(x.propozycja_allegro.cena) : null);
    if (!x || !t) continue;
    zmiany.push({ tw_id: id, cena: t, oczekiwana: x.teraz });
  }
  if (!zmiany.length) { pokazKomunikat('Wpisz nową cenę (albo kliknij podpowiedź) w zaznaczonych towarach', 'blad'); return; }
  if (zmiany.length > 50) { pokazKomunikat(`Najwyżej 50 towarów naraz (zaznaczono ${zmiany.length})`, 'blad'); return; }
  const wyslij = (extra) => fetch('/api/ceny/sklep/cena', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zmiany, ...extra }) })
    .then(async (r) => ({ status: r.status, d: await r.json().catch(() => ({})) }));
  try {
    const p = await wyslij({ podglad: true });
    if (p.status !== 200) { pokazKomunikat(p.d.blad || `Błąd ${p.status}`, 'blad'); return; }
    const linie = p.d.pozycje.map((q) => {
      const naz = q.symbol || `tw_Id ${q.tw_id}`;
      if (q.blad) return `✖ ${naz}: ${q.blad}`;
      const o = q.ocena;
      return `${o.ostrzezenia.length ? '⚠' : '✔'} ${naz}: ${cenyLiczba(q.teraz)} → ${cenyLiczba(q.cena)} zł, marża ${skProc(o.marza)}${o.zysk != null ? ` (${cenyLiczba(o.zysk)} zł)` : ''}`
        + (o.ostrzezenia.length ? ` — ${o.ostrzezenia.map((z) => z.tekst).join('; ')}` : '');
    });
    const doZapisu = p.d.pozycje.filter((q) => !q.blad).length;
    if (!doZapisu) { alert(`Nic do zapisania:\n\n${linie.join('\n')}`); return; }
    if (!confirm(`Zapisać cenę sklepu (Specjalna w Subiekcie) dla ${doZapisu} towarów?\n\n${linie.slice(0, 40).join('\n')}${linie.length > 40 ? `\n… i ${linie.length - 40} więcej` : ''}`)) return;
    const r = await wyslij({ potwierdz: true });
    const d = r.d;
    if (!Array.isArray(d.pozycje)) { pokazKomunikat(d.blad || `Błąd ${r.status}`, 'blad'); return; }
    for (const q of d.pozycje) if (q.zapisano) { skNowe.delete(q.tw_id); skZaznaczone.delete(q.tw_id); }
    for (const w of d.wiersze || []) {
      const i = skDane.wynik.lista.findIndex((y) => y.tw_id === w.tw_id);
      // Świeży wiersz z backendu nie zna konkurencji ani Allegro (liczy je worker) — zostawiamy stare, a propozycję
      // wyrównania zdejmujemy: cena właśnie została ustawiona, worker policzy ją od nowa przy najbliższym przebiegu.
      const s = skDane.wynik.lista[i];
      if (i >= 0) skDane.wynik.lista[i] = { ...s, ...w, konkurencja: s.konkurencja, konkurencja_zrodlo: s.konkurencja_zrodlo,
        konkurencja_czas: s.konkurencja_czas, allegro: s.allegro, allegro_konto: s.allegro_konto, allegro_link: s.allegro_link, propozycja_allegro: null };
    }
    const bledy = d.pozycje.filter((q) => q.blad);
    pokazKomunikat(`Zapisano ${d.zapisane} z ${d.pozycje.length}. Sklep dostanie cenę przez BaseLinkera.`
      + (bledy.length ? ` Nie zapisano: ${bledy.map((q) => `${q.symbol || q.tw_id} (${q.blad})`).join('; ')}` : ''), bledy.length ? 'blad' : 'ok');
    skRenderujListe();
  } catch (err) { pokazKomunikat(err.message, 'blad'); }
}

// Widok „Droższe niż Allegro”: kafle ze zdjęciem po SK_KAFLI, od największej różnicy. Każda propozycja zaznaczona;
// cenę da się poprawić w polu. „Zatwierdź” zapisuje zaznaczone z tej strony tą samą drogą co tabela (podgląd →
// potwierdzenie → most), więc reguły pilnuje backend.
const skRoznica = (x) => (x.allegro > 0 ? (x.teraz / x.allegro - 1) * 100 : 0);
const skKwota = (v) => `${cenyLiczba(v)} zł`;

function skRenderujKafle() {
  const lista = skWidoczne().sort((a, b) => skRoznica(b) - skRoznica(a));
  if (!lista.length) { el('sk-lista').innerHTML = '<p class="hint">Sklep nigdzie nie jest droższy od Allegro o ponad 2% — nic do wyrównania.</p>'; return; }
  const stron = Math.ceil(lista.length / SK_KAFLI);
  if (skStrona >= stron) skStrona = stron - 1;
  const strona = lista.slice(skStrona * SK_KAFLI, (skStrona + 1) * SK_KAFLI);
  const zazn = strona.filter((x) => !skOdznaczone.has(x.tw_id));
  const kafel = (x) => {
    const p = x.propozycja_allegro;
    const t = skNowe.get(x.tw_id) ?? cenyLiczba(p.cena);
    const c = skCena(t), w = c != null ? skWycena(c, x.koszt, x.vat) : null;
    const zaz = !skOdznaczone.has(x.tw_id);
    return `<div class="sk-kafel ${zaz ? '' : 'sk-odznaczony'}" data-sk-kafel="${x.tw_id}">
      <label class="sk-kafel-zazn"><input type="checkbox" data-sk-kzazn="${x.tw_id}" ${zaz ? 'checked' : ''}></label>
      <img class="sk-kafel-img" src="/api/produkty/${x.tw_id}/zdjecie?rozmiar=mini" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
      <div class="sk-kafel-tresc">
        <div><b>${cenyEsc(x.symbol)}</b> <span class="cs-sz">stan ${x.stan}</span></div>
        <div class="cs-sz sk-kafel-nazwa">${cenyEsc(x.nazwa)}</div>
        <div class="sk-kafel-ceny">
          <span title="Specjalna teraz">Sklep <b>${skKwota(x.teraz)}</b> <span class="${skKlasaMarzy(x.marza)}">${skProc(x.marza)}</span></span>
          <span title="Nasza najtańsza aktywna oferta Allegro PL">Allegro ${x.allegro_link ? `<a href="${cenyEsc(x.allegro_link)}" target="_blank" rel="noopener">${skKwota(x.allegro)}</a>` : skKwota(x.allegro)}
            <span class="cs-sz">${cenyEsc(String(x.allegro_konto || '').toLowerCase())} · +${cenyLiczba(skRoznica(x), 0)}%</span></span>
        </div>
        <div class="sk-kafel-nowa">→ <input type="text" data-sk-knowa="${x.tw_id}" value="${cenyEsc(t)}" inputmode="decimal" size="7"> zł
          <span data-sk-kocena="${x.tw_id}">${w ? `<span class="${skKlasaMarzy(w.marza)}">${skProc(w.marza)}</span>${w.zysk != null ? ` · ${cenyLiczba(w.zysk)} zł` : ''}` : '<span class="cw-blokada">zła cena</span>'}</span>
          ${p.kod === 'do_podlogi' ? '<div class="cs-sz sc-czeka" title="Cena Allegro dałaby marżę poniżej 30% — propozycja zatrzymana na podłodze">podłoga 30% (Allegro taniej)</div>' : ''}</div>
      </div>
    </div>`;
  };
  el('sk-lista').innerHTML = `
    <div class="ceny-rzad sk-kafle-pasek">
      <button type="button" class="btn btn-small btn-primary" id="sk-zatwierdz">Zatwierdź zaznaczone (${zazn.length})</button>
      <button type="button" class="btn btn-small" id="sk-kzazn-wsz">Zaznacz wszystkie</button>
      <button type="button" class="btn btn-small" id="sk-kzazn-zad">Odznacz wszystkie</button>
      <span class="hint">Strona ${skStrona + 1} z ${stron} · ${lista.length} propozycji · od największej różnicy · cena w sklepie po ok. 10–12 min</span>
      <button type="button" class="btn btn-small" id="sk-poprz" ${skStrona ? '' : 'disabled'}>← Poprzednie</button>
      <button type="button" class="btn btn-small" id="sk-nast" ${skStrona < stron - 1 ? '' : 'disabled'}>Następne ${SK_KAFLI} →</button>
    </div>
    <div class="sk-kafle">${strona.map(kafel).join('')}</div>`;
  const lst = el('sk-lista');
  lst.querySelector('#sk-poprz').addEventListener('click', () => { skStrona--; skRenderujKafle(); });
  lst.querySelector('#sk-nast').addEventListener('click', () => { skStrona++; skRenderujKafle(); });
  lst.querySelector('#sk-kzazn-wsz').addEventListener('click', () => { strona.forEach((x) => skOdznaczone.delete(x.tw_id)); skRenderujKafle(); });
  lst.querySelector('#sk-kzazn-zad').addEventListener('click', () => { strona.forEach((x) => skOdznaczone.add(x.tw_id)); skRenderujKafle(); });
  lst.querySelector('#sk-zatwierdz').addEventListener('click', () => skZapisz(strona.filter((x) => !skOdznaczone.has(x.tw_id)).map((x) => x.tw_id)));
  lst.querySelectorAll('[data-sk-kzazn]').forEach((c) => c.addEventListener('change', () => {
    const id = Number(c.dataset.skKzazn);
    if (c.checked) skOdznaczone.delete(id); else skOdznaczone.add(id);
    c.closest('.sk-kafel').classList.toggle('sk-odznaczony', !c.checked);
    lst.querySelector('#sk-zatwierdz').textContent = `Zatwierdź zaznaczone (${strona.filter((x) => !skOdznaczone.has(x.tw_id)).length})`;
  }));
  lst.querySelectorAll('[data-sk-knowa]').forEach((i) => i.addEventListener('input', () => {
    const id = Number(i.dataset.skKnowa);
    skNowe.set(id, i.value);
    const x = skDane.wynik.lista.find((y) => y.tw_id === id);
    const c = skCena(i.value), w = c != null ? skWycena(c, x.koszt, x.vat) : null;
    lst.querySelector(`[data-sk-kocena="${id}"]`).innerHTML = w ? `<span class="${skKlasaMarzy(w.marza)}">${skProc(w.marza)}</span>${w.zysk != null ? ` · ${cenyLiczba(w.zysk)} zł` : ''}`
      : '<span class="cw-blokada">zła cena</span>';
  }));
}
