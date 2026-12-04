// Strona sklepu: przegląd towaru z K4/K4G w zakładkach, koszyk i zamówienie przerzutu na MAG.
// Wszystkie reguły (kto może, ile wolno, co jest zestawem) pilnuje backend — /api/przerzuty.
// Koszyk siedzi w localStorage tej przeglądarki (wygoda jednego stanowiska); wysłane zamówienie
// żyje już w WMS i widać je na każdym urządzeniu.
(() => {
  const $ = (id) => document.getElementById(id);
  const KOSZYK_KLUCZ = 'sklep_koszyk_v1';
  const LIMIT = 100;
  const MIARY = {
    nowosci: { tyt: 'Dostawa', sort: 'dostawa' },
    sklep: { tyt: 'Sklep 30 / 90 d', sort: 'sklep30' },
    hity: { tyt: 'Internet 30 d', sort: 'net30' },
    wszystko: { tyt: 'Sprzedaż 30 d', sort: 'net30' },
  };

  // marża handlowa od netto (backend liczy z kosztu zakupu; sam koszt do przeglądarki nie przychodzi)
  const proc = (m) => (m == null ? '—' : `${String(Math.round(m * 10) / 10).replace('.', ',')}%`);
  const marzaHtml = (m) => `<div class="male marza ${m != null && m < 0 ? 'marza-strata' : ''}" title="marża od netto">marża ${proc(m)}</div>`;

  const stan = { widok: 'nowosci', q: '', grupa: '', brakMag: false, dni: 30, sort: '', offset: 0, pozycje: [], total: 0, opisy: {}, zStatus: 'otwarte' };
  let koszyk = wczytajKoszyk();
  let zadanieNr = 0;

  // --- pomocnicze ---
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const szt = (n) => (n == null ? '—' : String(Math.round(Number(n) * 100) / 100).replace('.', ','));
  const zl = (n) => (n == null ? '—' : Number(n).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' zł');
  // znaczniki z bazy są w UTC bez strefy (CLAUDE.md „Czas”)
  const czas = (s) => {
    if (!s) return '';
    const d = new Date(String(s).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'));
    return isNaN(d) ? String(s) : d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };
  const dataKrotka = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}` : '—');

  function komunikat(tekst, typ = '') {
    const k = $('komunikat');
    if (!tekst) { k.classList.add('hidden'); return; }
    k.textContent = tekst;
    k.className = `komunikat ${typ}`;
  }

  async function api(url, opcje = {}) {
    const res = await fetch(url, { ...opcje, headers: { 'Content-Type': 'application/json', ...(opcje.headers || {}) } });
    let dane = null;
    try { dane = await res.json(); } catch { /* brak body */ }
    if (!res.ok) throw new Error(dane?.blad || `Błąd ${res.status}`);
    return dane;
  }

  function wczytajKoszyk() {
    try { return JSON.parse(localStorage.getItem(KOSZYK_KLUCZ) || '[]').filter((p) => p && p.tw_id); } catch { return []; }
  }
  function zapiszKoszyk() {
    try { localStorage.setItem(KOSZYK_KLUCZ, JSON.stringify(koszyk)); } catch { /* prywatne okno - koszyk tylko w pamięci */ }
  }

  // Miniatura po tw_Id (backend bierze świeży symbol z GT). Pierwsze pobranie z Sellasist bywa
  // wolne (503 przy zimnym cache) — dwa ponowienia po 4 i 12 s, potem szara ramka „brak zdjęcia”.
  function zdjecie(tw) {
    return `<img class="zdj" src="/api/produkty/${Number(tw)}/zdjecie" alt="" loading="lazy" data-podglad="${Number(tw)}">`;
  }
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('zdj')) return;
    const proba = Number(img.dataset.proba || 0);
    if (proba >= 2) { img.replaceWith(Object.assign(document.createElement('span'), { className: 'zdj zdj-brak', textContent: 'brak zdjęcia' })); return; }
    img.dataset.proba = proba + 1;
    setTimeout(() => { if (img.isConnected) img.src = `/api/produkty/${img.dataset.podglad}/zdjecie?p=${proba + 1}`; }, proba ? 12000 : 4000);
  }, true);

  // --- zakładki ---
  function ustawWidok(w) {
    stan.widok = w;
    stan.offset = 0;
    stan.sort = '';
    stan.grupa = '';
    for (const b of document.querySelectorAll('#zakladki button')) b.classList.toggle('wl', b.dataset.widok === w);
    const zam = w === 'zamowienia';
    $('sekcja-katalog').classList.toggle('hidden', zam);
    $('sekcja-zamowienia').classList.toggle('hidden', !zam);
    komunikat('');
    try { localStorage.setItem('sklep_widok', w); } catch { /* bez pamięci */ }
    if (zam) { wczytajZamowienia(); return; }
    $('f-dni').classList.toggle('hidden', w !== 'nowosci');
    // w „Hitach” i „Sprzedanych u nas” brak na MAG wynika z definicji zakładki — przełącznik tylko by mylił
    $('f-brak-wrap').classList.toggle('hidden', w === 'hity' || w === 'sklep');
    $('th-miara').textContent = MIARY[w].tyt;
    $('th-miara').dataset.sort = MIARY[w].sort;
    $('opis-widoku').textContent = stan.opisy[w]?.opis || '';
    wczytaj();
  }

  // --- katalog ---
  async function wczytaj({ dalej = false, odswiez = false } = {}) {
    const nr = ++zadanieNr;
    if (!dalej) { stan.offset = 0; $('lista').innerHTML = '<tr><td colspan="8" class="pusto">Ładuję…</td></tr>'; }
    const p = new URLSearchParams({ widok: stan.widok, q: stan.q, grupa: stan.grupa, dni: stan.dni, offset: stan.offset, limit: LIMIT });
    if (stan.brakMag && stan.widok !== 'hity' && stan.widok !== 'sklep') p.set('brakMag', '1');
    if (stan.sort) p.set('sort', stan.sort);
    if (odswiez) p.set('odswiez', '1');
    try {
      const d = await api(`/api/przerzuty/katalog?${p}`);
      if (nr !== zadanieNr) return;   // w międzyczasie ktoś kliknął inną zakładkę
      stan.pozycje = dalej ? stan.pozycje.concat(d.pozycje) : d.pozycje;
      stan.total = d.total;
      stan.cenaEdycja = !!d.cena_edycja;
      rysujGrupy(d.grupy);
      rysujListe();
      const sp = d.sprzedaz_na ? '' : ' · dane sprzedaży jeszcze się liczą (do 10 min po starcie)';
      $('licznik-wynikow').textContent = `${stan.pozycje.length} z ${d.total} · stany z Subiekta ${czas(d.stan_na)}${sp}`;
      $('wiecej').classList.toggle('hidden', stan.pozycje.length >= d.total);
      komunikat('');
    } catch (e) {
      if (nr !== zadanieNr) return;
      $('lista').innerHTML = '';
      komunikat(e.message);
    }
  }

  function rysujGrupy(grupy) {
    const sel = $('f-grupa');
    const bylo = stan.grupa;
    sel.innerHTML = '<option value="">Wszystkie grupy</option>' + grupy.map((g) =>
      `<option value="${esc(g.nazwa)}">${esc(g.nazwa || '(bez grupy)')} · ${g.n}</option>`).join('');
    sel.value = bylo;
  }

  function wKoszyku(tw) { return koszyk.find((p) => p.tw_id === tw); }

  function miara(p) {
    switch (stan.widok) {
      case 'nowosci': return `${dataKrotka(p.dost_data)}<div class="male">${szt(p.dost_ilosc)} szt.</div>`;
      case 'sklep': return `<b>${szt(p.sklep30)}</b> / ${szt(p.sklep90)}`;
      case 'hity': return `<b>${szt(p.net30)}</b>`;
      default: return `<span title="internet">${szt(p.net30)}</span><div class="male" title="sklep">sklep ${szt(p.sklep30)}</div>`;
    }
  }

  function rysujListe() {
    const tb = $('lista');
    if (!stan.pozycje.length) {
      tb.innerHTML = '<tr><td colspan="8" class="pusto">Nic tu nie ma przy tych filtrach.</td></tr>';
      return;
    }
    tb.innerHTML = stan.pozycje.map((p) => {
      const k = wKoszyku(p.tw_id);
      const zn = (p.nowy ? '<span class="znaczek zn-nowy">NOWY</span>' : '')
        + (p.w_zamowieniu ? `<span class="znaczek zn-zam" title="w otwartych zamówieniach: #${p.w_zamowieniu.zam.join(', #')}">zamówione ${szt(p.w_zamowieniu.szt)}</span>` : '');
      const dost = (p.k4 || 0) + (p.k4g || 0);
      return `<tr data-tw="${p.tw_id}">
        <td>${zdjecie(p.tw_id)}</td>
        <td><div class="t-nazwa">${esc(p.nazwa)}${zn}</div><div class="t-meta">${esc(p.symbol)}${p.grupa ? ' · ' + esc(p.grupa) : ''}</div></td>
        <td class="num"><b>${szt(dost)}</b>${p.k4g > 0 ? `<div class="male" title="na paletach K4 Góra — magazyn zwiezie je na dół przed wysyłką">z palet ${szt(p.k4g)}</div>` : ''}</td>
        <td class="num ${p.mag <= 0 ? 'mag-zero' : ''}">${szt(p.mag)}</td>
        <td class="num miara">${miara(p)}</td>
        <td class="num spec">${zl(p.spec)}${p.spec > 0 ? marzaHtml(p.marza_spec) : ''}</td>
        <td class="num cena">${komorkaCeny(p)}</td>
        <td><div class="dodaj">
          <input type="number" min="1" max="${dost}" step="1" value="${k ? k.ilosc : p.propozycja}" aria-label="ilość">
          <button type="button" class="btn-dodaj ${k ? 'w-koszyku' : ''}">${k ? '✓ Zmień' : 'Dodaj'}</button>
        </div></td></tr>`;
    }).join('');
  }

  // Detaliczna: cena (przycisk = edycja, gdy wolno) + ikona „=” (wyrównaj do Specjalnej) + szara marża.
  function komorkaCeny(p) {
    const rozna = p.spec > 0 && Math.abs((p.cena || 0) - p.spec) >= 0.005;
    if (!stan.cenaEdycja) return `${zl(p.cena)}${p.cena > 0 ? marzaHtml(p.marza) : ''}`;
    return `<div class="cena-wiersz">`
      + (rozna ? `<button type="button" class="cena-wyr" title="Ustaw Detaliczną równo ze Specjalną (${zl(p.spec)})">=</button>` : '')
      + `<button type="button" class="cena-edytuj" title="Zmień cenę Detaliczną">${zl(p.cena)}</button></div>`
      + (p.cena > 0 ? marzaHtml(p.marza) : '');
  }

  function edytujCene(td, p) {
    td.innerHTML = `<div class="cena-form"><input type="text" inputmode="decimal" value="${p.cena > 0 ? String(p.cena.toFixed(2)).replace('.', ',') : ''}" aria-label="nowa cena Detaliczna">`
      + '<button type="button" class="cena-ok" title="Zapisz">✓</button><button type="button" class="cena-anuluj" title="Anuluj">✕</button></div>';
    const inp = td.querySelector('input');
    inp.focus(); inp.select();
    const zapisz = () => zapiszCene(p, inp.value, td);
    td.querySelector('.cena-ok').addEventListener('click', zapisz);
    td.querySelector('.cena-anuluj').addEventListener('click', () => { td.innerHTML = komorkaCeny(p); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); zapisz(); }
      if (e.key === 'Escape') td.innerHTML = komorkaCeny(p);
    });
  }

  // Zapis przez backend (Sfera). Ostrzeżenia (strata, marża < 30%, duży skok) wracają jako 409 z listą —
  // pytamy i wysyłamy jeszcze raz z potwierdzeniem.
  async function zapiszCene(p, wpisana, td, potwierdz = false) {
    const przed = p.cena;
    if (td) td.classList.add('zapis');
    try {
      const res = await fetch('/api/przerzuty/cena-detaliczna', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tw_id: p.tw_id, cena: String(wpisana).trim(), oczekiwana: przed ?? 0, potwierdz }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.status === 409 && d.potwierdzenie) {
        if (td) td.classList.remove('zapis');
        if (confirm(`${p.symbol}: nowa cena Detaliczna ${wpisana} zł\n\n• ${d.ostrzezenia.join('\n• ')}\n\nZapisać mimo to?`)) return zapiszCene(p, wpisana, td, true);
        return;
      }
      if (!res.ok) {
        if (d.zmieniona && d.cena != null) { p.cena = d.cena; p.marza = null; }
        throw new Error(d.blad || `Błąd ${res.status}`);
      }
      p.cena = d.cena;
      p.marza = d.marza;
      komunikat(`Cena Detaliczna ${d.symbol}: ${zl(przed)} → ${zl(d.cena)} — zapisana w Subiekcie.`, 'ok');
      odswiezKomorke(p, td);
    } catch (e) {
      komunikat(e.message);
      odswiezKomorke(p, td);
    }
  }
  // tylko komórka ceny — przerysowanie całej listy skasowałoby ilości wpisane w innych wierszach
  function odswiezKomorke(p, td) {
    const cel = td && td.isConnected ? td : document.querySelector(`#lista tr[data-tw="${p.tw_id}"] td.cena`);
    if (!cel) return;
    cel.classList.remove('zapis');
    cel.innerHTML = komorkaCeny(p);
  }

  $('lista').addEventListener('click', (e) => {
    const img = e.target.closest('[data-podglad]');
    if (img) { pokazPodglad(img.dataset.podglad); return; }
    const cenaBtn = e.target.closest('.cena-edytuj, .cena-wyr');
    if (cenaBtn) {
      const tr = cenaBtn.closest('tr');
      const p = stan.pozycje.find((x) => x.tw_id === Number(tr.dataset.tw));
      if (!p) return;
      if (cenaBtn.classList.contains('cena-wyr')) zapiszCene(p, String(p.spec.toFixed(2)).replace('.', ','), cenaBtn.closest('td'));
      else edytujCene(cenaBtn.closest('td'), p);
      return;
    }
    const btn = e.target.closest('.btn-dodaj');
    if (!btn) return;
    const tr = btn.closest('tr');
    const tw = Number(tr.dataset.tw);
    const p = stan.pozycje.find((x) => x.tw_id === tw);
    const ilo = Math.floor(Number(tr.querySelector('input').value));
    if (!p || !(ilo > 0)) return;
    dodajDoKoszyka(p, ilo);
  });
  // Towar już w koszyku, a ilość w wierszu inna niż w koszyku → przycisk „Aktualizuj” (klik aktualizuje koszyk).
  $('lista').addEventListener('input', (e) => {
    if (!e.target.matches('.dodaj input')) return;
    const tr = e.target.closest('tr');
    const k = wKoszyku(Number(tr.dataset.tw));
    if (!k) return;
    const btn = tr.querySelector('.btn-dodaj');
    const inna = Math.floor(Number(e.target.value)) !== k.ilosc;
    btn.textContent = inna ? 'Aktualizuj' : '✓ Zmień';
    btn.classList.toggle('do-odswiezenia', inna);
    btn.classList.toggle('w-koszyku', !inna);
  });
  $('lista').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('.dodaj input')) e.target.closest('tr').querySelector('.btn-dodaj').click();
  });

  function pokazPodglad(tw) {
    const box = $('podglad');
    box.querySelector('img').src = `/api/produkty/${Number(tw)}/zdjecie?rozmiar=duze`;
    box.classList.remove('hidden');
  }
  $('podglad').addEventListener('click', () => $('podglad').classList.add('hidden'));

  // --- koszyk ---
  function dodajDoKoszyka(p, ilo) {
    const dost = (p.k4 || 0) + (p.k4g || 0);
    const k = wKoszyku(p.tw_id);
    if (k) Object.assign(k, { ilosc: ilo, dostepne: dost, mag: p.mag });
    else koszyk.push({ tw_id: p.tw_id, symbol: p.symbol, nazwa: p.nazwa, ilosc: ilo, dostepne: dost, mag: p.mag });
    zapiszKoszyk();
    rysujKoszyk();
    rysujListe();
  }

  function rysujKoszyk() {
    const lista = $('koszyk-lista');
    lista.innerHTML = koszyk.map((p, i) => `
      <div class="k-poz" data-i="${i}">
        <div class="n">${esc(p.nazwa)}</div>
        <div class="ster"><button data-akcja="minus">−</button><input type="number" min="1" value="${p.ilosc}"><button data-akcja="plus">+</button><button data-akcja="usun" title="usuń">✕</button></div>
        <div class="s">${esc(p.symbol)} · na magazynie ${szt(p.dostepne)} · MAG ${szt(p.mag)}</div>
        ${p.ilosc > p.dostepne ? `<div class="ostrz">Na magazynie jest ${szt(p.dostepne)} — magazyn zbierze tyle, ile znajdzie.</div>` : ''}
      </div>`).join('');
    const pozycji = koszyk.length, sztuk = koszyk.reduce((s, p) => s + p.ilosc, 0);
    $('koszyk-pusto').classList.toggle('hidden', pozycji > 0);
    $('koszyk-wyslij').disabled = !pozycji;
    $('koszyk-wyslij').textContent = pozycji ? `Wyślij zamówienie (${pozycji} poz., ${sztuk} szt.)` : 'Wyślij zamówienie';
    $('fab-licz').textContent = pozycji;
  }

  $('koszyk-lista').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-akcja]');
    if (!b) return;
    const i = Number(b.closest('.k-poz').dataset.i);
    const p = koszyk[i];
    if (b.dataset.akcja === 'usun') koszyk.splice(i, 1);
    else if (b.dataset.akcja === 'plus') p.ilosc += 1;
    else if (b.dataset.akcja === 'minus') p.ilosc = Math.max(1, p.ilosc - 1);
    zapiszKoszyk(); rysujKoszyk(); rysujListe();
  });
  $('koszyk-lista').addEventListener('change', (e) => {
    if (!e.target.matches('input')) return;
    const i = Number(e.target.closest('.k-poz').dataset.i);
    koszyk[i].ilosc = Math.max(1, Math.floor(Number(e.target.value)) || 1);
    zapiszKoszyk(); rysujKoszyk(); rysujListe();
  });
  $('koszyk-wyczysc').addEventListener('click', () => {
    if (koszyk.length && !confirm('Wyczyścić koszyk?')) return;
    koszyk = []; zapiszKoszyk(); rysujKoszyk(); rysujListe();
  });
  $('koszyk-wyslij').addEventListener('click', async () => {
    if (!koszyk.length) return;
    const btn = $('koszyk-wyslij');
    btn.disabled = true;
    try {
      const d = await api('/api/przerzuty', { method: 'POST', body: JSON.stringify({
        pozycje: koszyk.map((p) => ({ tw_id: p.tw_id, ilosc: p.ilosc })), uwagi: $('koszyk-uwagi').value.trim() || null,
      }) });
      koszyk = []; zapiszKoszyk();
      $('koszyk-uwagi').value = '';
      rysujKoszyk();
      $('koszyk').classList.remove('otwarty');
      komunikat(`Zamówienie #${d.id} wysłane do magazynu — pojawiło się na Zebrze.`, 'ok');
      odswiezLicznik();
      if (stan.widok !== 'zamowienia') wczytaj();
    } catch (e) {
      komunikat(e.message);
    } finally {
      rysujKoszyk();
    }
  });
  $('koszyk-fab').addEventListener('click', () => $('koszyk').classList.add('otwarty'));
  $('koszyk-zwin').addEventListener('click', () => $('koszyk').classList.remove('otwarty'));

  // --- zamówienia ---
  async function wczytajZamowienia() {
    const box = $('z-lista');
    box.innerHTML = '<p class="pusto">Ładuję…</p>';
    try {
      const d = await api(`/api/przerzuty?status=${stan.zStatus}`);
      if (!d.zamowienia.length) { box.innerHTML = '<p class="pusto">Brak zamówień.</p>'; return; }
      box.innerHTML = d.zamowienia.map((z) => `
        <div class="zam" data-id="${z.id}">
          <div class="zam-nag">
            <span class="zam-nr">#${z.id}</span>
            <span class="chip st-${z.status}">${esc(z.status_opis)}</span>
            <span>${z.pozycji} poz. · ${z.szt_zamowione} szt.</span>
            ${z.status === 'wyslane' || z.status === 'w_zbiorce' ? `<span class="male">zebrano ${z.szt_zebrane} szt.</span>` : ''}
            <span class="male">${esc(z.utworzyl || '')} · ${czas(z.utworzono)}</span>
            ${z.zbiera ? `<span class="male">zbiera: ${esc(z.zbiera)}</span>` : ''}
            ${z.wyslano ? `<span class="male">wysłane ${czas(z.wyslano)}</span>` : ''}
          </div>
          <div class="zam-szcz hidden"></div>
        </div>`).join('');
    } catch (e) {
      box.innerHTML = '';
      komunikat(e.message);
    }
  }

  $('z-lista').addEventListener('click', async (e) => {
    const anul = e.target.closest('[data-anuluj]');
    if (anul) {
      if (!confirm(`Anulować zamówienie #${anul.dataset.anuluj}?`)) return;
      try { await api(`/api/przerzuty/${anul.dataset.anuluj}/anuluj`, { method: 'POST', body: '{}' }); komunikat('Zamówienie anulowane.', 'ok'); wczytajZamowienia(); odswiezLicznik(); }
      catch (err) { komunikat(err.message); }
      return;
    }
    const nag = e.target.closest('.zam-nag');
    if (!nag) return;
    const zam = nag.closest('.zam');
    const szcz = zam.querySelector('.zam-szcz');
    if (!szcz.classList.contains('hidden')) { szcz.classList.add('hidden'); return; }
    szcz.classList.remove('hidden');
    szcz.innerHTML = '<p class="pusto">Ładuję…</p>';
    try {
      const z = await api(`/api/przerzuty/${zam.dataset.id}`);
      const wyslane = z.status === 'wyslane';
      szcz.innerHTML = `
        ${z.uwagi ? `<p class="male">Uwagi: ${esc(z.uwagi)}</p>` : ''}
        <table><thead><tr><th>Towar</th><th class="num">Zamówiono</th><th class="num">${wyslane ? 'Wysłano' : 'Zebrano'}</th><th>Stan</th></tr></thead><tbody>
        ${z.pozycje.map((p) => {
          const dok = p.pobrania.map((b) => b.dok_gt_numer).filter(Boolean);
          let st = '';
          if (p.status === 'zebrane') st = `<span class="ok-txt">${wyslane ? 'wysłane' : 'zebrane'}</span>`;
          else if (p.brak) st = `<span class="brak-txt">brak ${p.zostalo} szt.</span>`;
          else if (p.zebrano) st = 'w trakcie';
          return `<tr><td>${esc(p.nazwa)}<div class="male">${esc(p.symbol)}${dok.length ? ' · ' + esc([...new Set(dok)].join(', ')) : ''}</div></td>
            <td class="num">${p.ilosc}</td><td class="num">${p.zebrano}</td><td>${st}</td></tr>`;
        }).join('')}
        </tbody></table>
        <div class="zam-akcje">${z.status === 'nowe' ? `<button class="btn-cichy" data-anuluj="${z.id}">Anuluj zamówienie</button>` : ''}</div>`;
    } catch (err) {
      szcz.innerHTML = `<p class="brak-txt">${esc(err.message)}</p>`;
    }
  });

  for (const b of document.querySelectorAll('#z-filtr button')) {
    b.addEventListener('click', () => {
      stan.zStatus = b.dataset.s;
      for (const x of document.querySelectorAll('#z-filtr button')) x.classList.toggle('wl', x === b);
      wczytajZamowienia();
    });
  }
  $('z-odswiez').addEventListener('click', wczytajZamowienia);

  async function odswiezLicznik() {
    try {
      const d = await api('/api/przerzuty?status=otwarte');
      const n = d.zamowienia.length;
      $('licz-otwarte').textContent = n;
      $('licz-otwarte').classList.toggle('hidden', !n);
    } catch { /* licznik nie jest ważny */ }
  }

  // --- filtry ---
  let tSzukaj = null;
  $('f-szukaj').addEventListener('input', () => {
    clearTimeout(tSzukaj);
    tSzukaj = setTimeout(() => { stan.q = $('f-szukaj').value.trim(); wczytaj(); }, 250);
  });
  $('f-grupa').addEventListener('change', () => { stan.grupa = $('f-grupa').value; wczytaj(); });
  $('f-dni').addEventListener('change', () => { stan.dni = Number($('f-dni').value); wczytaj(); });
  $('f-brak').addEventListener('change', () => { stan.brakMag = $('f-brak').checked; wczytaj(); });
  $('f-odswiez').addEventListener('click', () => wczytaj({ odswiez: true }));
  $('wiecej').addEventListener('click', () => { stan.offset = stan.pozycje.length; wczytaj({ dalej: true }); });
  document.querySelector('#tabela thead').addEventListener('click', (e) => {
    const th = e.target.closest('th[data-sort]');
    if (!th) return;
    stan.sort = stan.sort === th.dataset.sort ? '' : th.dataset.sort;
    for (const x of document.querySelectorAll('#tabela th')) x.classList.toggle('sort', x === th && !!stan.sort);
    wczytaj();
  });
  for (const b of document.querySelectorAll('#zakladki button')) b.addEventListener('click', () => ustawWidok(b.dataset.widok));

  // --- start (po zalogowaniu) ---
  async function start() {
    rysujKoszyk();
    try { stan.opisy = (await api('/api/przerzuty/slowniki')).widoki; } catch (e) { komunikat(e.message); }
    let w = 'nowosci';
    try { w = localStorage.getItem('sklep_widok') || w; } catch { /* bez pamięci */ }
    ustawWidok(['nowosci', 'sklep', 'hity', 'wszystko', 'zamowienia'].includes(w) ? w : 'nowosci');
    odswiezLicznik();
  }
  // WMS.gotowe rozwiązuje się raz; po zmianie profilu (bez przeładowania) przychodzi samo zdarzenie
  let wystartowano = false;
  const startRaz = () => { if (wystartowano) { ustawWidok(stan.widok); odswiezLicznik(); return; } wystartowano = true; start(); };
  window.WMS.gotowe.then(startRaz);
  window.addEventListener('wms-zalogowano', () => { if (wystartowano) startRaz(); });
})();
