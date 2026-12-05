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
  const dataLok = (s) => { const d = new Date(String(s || '').replace(' ', 'T') + 'Z'); return isNaN(d) ? null : d; };
  // „05.12.2026 14:32” — data i godzina złożenia zamówienia (czas lokalny)
  const dataGodz = (s) => {
    const d = dataLok(s);
    return d ? d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', '') : '—';
  };
  // numer zamówienia po ludzku (prośba usera 05.12): „12/12/26” = #12, złożone w grudniu 2026
  const nrZam = (z) => {
    const d = dataLok(z.utworzono);
    return d ? `${z.id}/${d.getMonth() + 1}/${String(d.getFullYear()).slice(2)}` : `#${z.id}`;
  };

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
    const przyw = w === 'przywozka';
    const spr = w === 'sprawdzenie';
    $('sekcja-katalog').classList.toggle('hidden', zam || przyw || spr);
    $('sekcja-zamowienia').classList.toggle('hidden', !zam);
    $('sekcja-przywozka').classList.toggle('hidden', !przyw);
    $('sekcja-sprawdzenie').classList.toggle('hidden', !spr);
    document.body.classList.toggle('widok-przywozka', przyw || spr);   // koszyk zamówień nic tu nie znaczy
    komunikat('');
    try { localStorage.setItem('sklep_widok', w); } catch { /* bez pamięci */ }
    if (zam) { wczytajZamowienia(); return; }
    if (przyw) { wczytajPrzywozke(); return; }
    if (spr) { wczytajSprawdzenie(); return; }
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
      // kolejność w wierszu (prośba usera 05.12): data i godzina → numer → szczegóły, status po prawej
      box.innerHTML = d.zamowienia.map((z) => {
        const kto = [z.utworzyl ? `złożył ${esc(z.utworzyl)}` : '', z.zbiera ? `zbiera ${esc(z.zbiera)}` : '',
          z.wyslano ? `wysłane ${czas(z.wyslano)}` : '',
          z.polaczone_z ? `magazyn połączył je z <b>${esc(nrZam({ id: z.polaczone_z, utworzono: z.polaczone_z_utworzono }))}</b> — tam są jego pozycje` : '']
          .filter(Boolean).join(' · ');
        return `
        <div class="zam" data-id="${z.id}">
          <div class="zam-nag zam-wiersz">
            <span class="zam-data">${dataGodz(z.utworzono)}</span>
            <span class="zam-nr" title="zamówienie #${z.id}">${nrZam(z)}</span>
            <span class="zam-info">
              <span>${z.status === 'polaczone' ? 'połączone' : `${z.pozycji} poz. · ${z.szt_zamowione} szt.`}${z.status === 'wyslane' || z.status === 'w_zbiorce' ? ` · zebrano ${z.szt_zebrane} szt.` : ''}</span>
              ${kto ? `<span class="male">${kto}</span>` : ''}
            </span>
            <span class="zam-prawa">
              ${z.zrodlo === 'hala' ? '<span class="chip st-anulowane" title="przerzut założony przez magazyn na Zebrze">z hali</span>' : ''}
              <span class="chip st-${z.status}">${esc(z.status_opis)}</span>
              ${z.status === 'nowe' || z.status === 'w_zbiorce'
                ? `<button type="button" class="btn-cichy zam-usun" data-anuluj="${z.id}" data-nr="${nrZam(z)}" data-status="${z.status}" data-zbiera="${esc(z.zbiera || '')}" data-zebrano="${z.szt_zebrane || 0}">Usuń</button>` : ''}
            </span>
          </div>
          <div class="zam-szcz hidden"></div>
        </div>`;
      }).join('');
    } catch (e) {
      box.innerHTML = '';
      komunikat(e.message);
    }
  }

  $('z-lista').addEventListener('click', async (e) => {
    const anul = e.target.closest('[data-anuluj]');
    if (anul) {
      // zamówienie w zbiórce: magazyn już chodzi z wózkiem — usunięcie trzeba świadomie potwierdzić (backend
      // bez zbiorka:true odmawia), a pobrany towar wraca na półkę
      const id = anul.dataset.anuluj;
      const nr = anul.dataset.nr || `#${id}`;
      const wZbiorce = anul.dataset.status === 'w_zbiorce';
      const pytanie = wZbiorce
        ? `Zamówienie ${nr} zbiera już ${anul.dataset.zbiera || 'magazyn'} (zebrano ${anul.dataset.zebrano} szt.).\n\nUsunąć je? Pobrany towar trzeba odłożyć z powrotem na półkę.`
        : `Usunąć zamówienie ${nr}?`;
      if (!confirm(pytanie)) return;
      try {
        await api(`/api/przerzuty/${id}/anuluj`, { method: 'POST', body: JSON.stringify({ zbiorka: wZbiorce }) });
        komunikat(`Zamówienie ${nr} usunięte.`, 'ok');
        wczytajZamowienia(); odswiezLicznik();
        if (stan.widok !== 'zamowienia') wczytaj();
      } catch (err) { komunikat(err.message); }
      return;
    }
    const nag = e.target.closest('.zam-nag');
    if (!nag || e.target.closest('button')) return;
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
        <div class="zam-akcje"></div>`;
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

  // --- przywózka ze sklepu na K4 (MAG -> K4) ---
  // Lista z /api/przerzuty/przywozka (to, czego K4 brakuje, a jest na MAG). Znalezione sztuki trzymamy w localStorage
  // tej przeglądarki, dopóki MM nie wyjdzie (kompletowanie bywa przerywane). Wysłać można pełne albo niepełne MM.
  const PW_KLUCZ = 'sklep_przywozka_v1';
  const pw = { pozycje: [], znalezione: wczytajZnalezione(), wysylka: false };
  function wczytajZnalezione() {
    try { return JSON.parse(localStorage.getItem(PW_KLUCZ) || '{}') || {}; } catch { return {}; }
  }
  function zapiszZnalezione() {
    try { localStorage.setItem(PW_KLUCZ, JSON.stringify(pw.znalezione)); } catch { /* tylko w pamięci */ }
  }
  const pwIle = (tw) => Number(pw.znalezione[tw]?.ilosc) || 0;
  const zdjecieDuze = (tw) => `<img class="zdj pw-zdj" src="/api/produkty/${Number(tw)}/zdjecie" alt="" loading="lazy" data-podglad="${Number(tw)}">`;

  async function wczytajPrzywozke() {
    $('pw-lista').innerHTML = '<p class="pusto">Ładuję listę z Subiekta…</p>';
    try {
      const d = await api('/api/przerzuty/przywozka');
      pw.pozycje = d.pozycje;
      // znalezione towary, których już nie ma na liście (ktoś przywiózł inną drogą) — nie trzymamy
      for (const tw of Object.keys(pw.znalezione)) if (!pw.pozycje.some((p) => p.tw_id === Number(tw))) delete pw.znalezione[tw];
      zapiszZnalezione();
      rysujPrzywozke();
      ustawLicznikPrzywozki(pw.pozycje.length);
      if (d.zestawy_blad) komunikat('Nie udało się policzyć składników zestawów — lista może być niepełna.', 'info');
    } catch (e) {
      $('pw-lista').innerHTML = '';
      komunikat(e.message);
    }
    wczytajHistoriePrzywozek();
    fokusSkan();
  }

  function rysujPrzywozke() {
    const box = $('pw-lista');
    if (!pw.pozycje.length) {
      box.innerHTML = '<p class="pusto">Hala ma wszystko, czego potrzebuje — nic nie trzeba wysyłać. 🎉</p>';
    } else {
      // znalezione w komplecie spadają na koniec (kolejność reszty bez zmian) — na górze zostaje to, czego jeszcze szukasz
      const pelna = (p) => pwIle(p.tw_id) >= p.potrzeba;
      const doSzukania = pw.pozycje.filter((p) => !pelna(p));
      const znalezione = pw.pozycje.filter(pelna);
      const karta = (p) => {
        const ile = pwIle(p.tw_id);
        const st = ile >= p.potrzeba ? 'pw-ok' : ile > 0 ? 'pw-czesc' : '';
        const dlaczego = [p.brak_k4 ? `brakuje na hali ${p.brak_k4}` : '', p.na_zestawy ? `na zestawy ${p.na_zestawy}` : '',
          p.w_drodze ? `już wysłane ${p.w_drodze} (czeka na Subiekta)` : ''].filter(Boolean).join(' · ');
        return `<div class="pw-karta ${st}" data-tw="${p.tw_id}">
          ${zdjecieDuze(p.tw_id)}
          <div class="pw-opis">
            <div class="pw-nazwa">${esc(p.nazwa)}</div>
            <div class="t-meta">${esc(p.symbol)}${p.ean ? ` · EAN ${esc(p.ean)}` : ' · <b>bez EAN-u</b>'}${p.grupa ? ' · ' + esc(p.grupa) : ''}</div>
            <div class="male">${esc(dlaczego)} · na MAG ${szt(p.mag)}</div>
          </div>
          <div class="pw-ile">
            <div class="pw-licz"><b>${ile}</b> / ${p.potrzeba}</div>
            <div class="pw-ster">
              <button type="button" data-pw="minus" title="o jedną mniej">−</button>
              <button type="button" data-pw="plus" title="o jedną więcej">+</button>
              <button type="button" data-pw="mam" class="pw-mam" title="Potwierdź ręcznie — mam wszystkie sztuki">Mam</button>
            </div>
            ${pw.znalezione[p.tw_id]?.reczne ? '<div class="male">potwierdzone ręcznie</div>' : ''}
          </div>
        </div>`;
      };
      box.innerHTML = doSzukania.map(karta).join('')
        + (znalezione.length ? `<div class="pw-sep">✓ Znalezione (${znalezione.length})</div>` + znalezione.map(karta).join('') : '');
    }
    rysujStopkePrzywozki();
  }

  function rysujStopkePrzywozki() {
    const n = pw.pozycje.length;
    const pelne = pw.pozycje.filter((p) => pwIle(p.tw_id) >= p.potrzeba).length;
    const jakies = pw.pozycje.filter((p) => pwIle(p.tw_id) > 0).length;
    const sztuk = pw.pozycje.reduce((s, p) => s + pwIle(p.tw_id), 0);
    $('pw-podsum').innerHTML = n ? `Znalezione: <b>${pelne}</b> z ${n} pozycji · ${sztuk} szt.` : '';
    const btn = $('pw-wyslij');
    const wszystko = n > 0 && pelne === n;
    btn.disabled = pw.wysylka || !jakies;
    btn.classList.toggle('pw-niepelne', jakies > 0 && !wszystko);
    btn.textContent = wszystko ? `Wyślij MM na K4 (${sztuk} szt.)` : jakies ? `Wyślij niepełne MM (${jakies} z ${n} poz.)` : 'Wyślij MM';
  }

  function ustawIle(tw, ilosc, reczne = false) {
    const p = pw.pozycje.find((x) => x.tw_id === Number(tw));
    if (!p) return;
    const ile = Math.max(0, Math.min(Math.floor(ilosc), p.mag_dost || p.potrzeba));
    if (ile <= 0) delete pw.znalezione[tw];
    else pw.znalezione[tw] = { ilosc: ile, reczne: reczne || !!pw.znalezione[tw]?.reczne };
    zapiszZnalezione();
    rysujPrzywozke();
  }

  $('pw-lista').addEventListener('click', (e) => {
    const img = e.target.closest('[data-podglad]');
    if (img) { pokazPodglad(img.dataset.podglad); return; }
    const b = e.target.closest('[data-pw]');
    if (!b) return;
    const tw = Number(b.closest('.pw-karta').dataset.tw);
    const p = pw.pozycje.find((x) => x.tw_id === tw);
    if (b.dataset.pw === 'plus') ustawIle(tw, pwIle(tw) + 1, true);
    else if (b.dataset.pw === 'minus') ustawIle(tw, pwIle(tw) - 1);
    else if (b.dataset.pw === 'mam') ustawIle(tw, p.potrzeba, true);
    fokusSkan();
  });

  // Skaner przy komputerze wpisuje kod i Enter. Towar rozpoznaje backend (tw_Id wg Subiekta).
  function fokusSkan() { if (stan.widok === 'przywozka' && !document.activeElement?.matches('input:not(#pw-skan), textarea')) $('pw-skan').focus(); }
  let audio = null;
  function dzwiek(ok) {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = ok ? 1200 : 300; g.gain.value = 0.08;
      o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + (ok ? 0.08 : 0.35));
    } catch { /* bez dźwięku */ }
  }
  $('pw-skan').addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const kod = $('pw-skan').value.trim();
    $('pw-skan').value = '';
    if (!kod) return;
    try {
      const t = await api('/api/przerzuty/przywozka/skan', { method: 'POST', body: JSON.stringify({ kod }) });
      const p = pw.pozycje.find((x) => x.tw_id === t.tw_id);
      if (!p) { dzwiek(false); komunikat(`${t.symbol} — ${t.nazwa}: tego towaru nie ma na liście do przywiezienia.`); return; }
      // podwójny skan tej samej sztuki nie może wysłać za dużo — ponad potrzebę tylko świadomie, przyciskiem „+”
      if (pwIle(p.tw_id) >= p.potrzeba) { dzwiek(false); komunikat(`${p.symbol}: masz już wszystkie potrzebne sztuki (${p.potrzeba}). Więcej dodasz przyciskiem „+”.`, 'info'); return; }
      komunikat('');
      ustawIle(p.tw_id, pwIle(p.tw_id) + 1);
      dzwiek(true);
      // pozycja w komplecie właśnie spadła na koniec listy — nie przewijamy tam, zostajesz przy tym, czego szukasz
      const karta = pwIle(p.tw_id) < p.potrzeba && document.querySelector(`.pw-karta[data-tw="${p.tw_id}"]`);
      if (karta) { karta.scrollIntoView({ block: 'center', behavior: 'smooth' }); karta.classList.add('pw-blysk'); setTimeout(() => karta.classList.remove('pw-blysk'), 900); }
    } catch (err) {
      dzwiek(false);
      komunikat(err.message);
    }
  });

  $('pw-wyczysc').addEventListener('click', () => {
    if (Object.keys(pw.znalezione).length && !confirm('Wyczyścić wszystko, co zostało oznaczone jako znalezione?')) return;
    pw.znalezione = {}; zapiszZnalezione(); rysujPrzywozke(); fokusSkan();
  });
  $('pw-odswiez').addEventListener('click', wczytajPrzywozke);

  $('pw-wyslij').addEventListener('click', async () => {
    const braki = pw.pozycje.filter((p) => pwIle(p.tw_id) < p.potrzeba);
    if (braki.length) {
      const lista = braki.slice(0, 15).map((p) => `• ${p.symbol} ${p.nazwa}: ${pwIle(p.tw_id)} z ${p.potrzeba}`).join('\n');
      if (!confirm(`Wysłać NIEPEŁNE MM na K4?\n\nNie znaleziono:\n${lista}${braki.length > 15 ? `\n… i ${braki.length - 15} więcej` : ''}\n\nTo, czego brakuje, zostanie na liście.`)) return;
    }
    pw.wysylka = true;
    rysujStopkePrzywozki();
    try {
      const d = await api('/api/przerzuty/przywozka/wyslij', { method: 'POST', body: JSON.stringify({
        pozycje: pw.pozycje.map((p) => ({ tw_id: p.tw_id, potrzeba: p.potrzeba, ilosc: pwIle(p.tw_id), reczne: !!pw.znalezione[p.tw_id]?.reczne })),
        uwagi: $('pw-uwagi').value.trim() || null,
      }) });
      pw.znalezione = {}; zapiszZnalezione();
      $('pw-uwagi').value = '';
      if (d.wyslana) {
        komunikat(`Przywózka #${d.id} wysłana: ${d.dokumenty.join(', ')} · ${d.szt} szt. MAG → K4${d.pelna ? '' : ` (niepełna — brakowało ${d.braki.length} poz.)`}.`, 'ok');
      } else {
        komunikat(`Przywózka #${d.id} NIE została wysłana — Subiekt nie wystawił MM: ${d.blad || 'brak odpowiedzi'}. Czeka w „Niewysłanych” poniżej: spróbuj „Ponów próbę” albo anuluj i zrób MM ręcznie w Subiekcie.`);
      }
      await wczytajPrzywozke();
    } catch (e) {
      komunikat(e.message);
    } finally {
      pw.wysylka = false;
      rysujStopkePrzywozki();
    }
  });

  async function wczytajHistoriePrzywozek() {
    const box = $('pw-historia');
    try {
      const d = await api('/api/przerzuty/przywozka/historia?limit=20');
      // niewysłane osobno, na górze: każda czeka na decyzję człowieka (Ponów / Anuluj) — job ich nie ponawia
      const nie = d.przywozki.filter((z) => z.stan === 'niewyslana');
      $('pw-niewyslane').innerHTML = nie.length ? `<h3 class="pw-h pw-h-nie">Niewysłane (${nie.length})</h3>` + nie.map((z) => `
        <div class="pw-nie" data-id="${z.id}">
          <div><b>#${z.id}</b> · ${z.pozycje.filter((p) => p.ilosc > 0).length} poz. · ${z.szt} szt. · <span class="male">${esc(z.wyslal || '')} · ${czas(z.wyslano)}</span>
            <div class="male">${esc(z.pozycje.filter((p) => p.ilosc > 0).map((p) => `${p.symbol} ×${p.ilosc}`).join(', '))}</div>
            <div class="brak-txt pw-nie-blad">${esc(z.blad || 'MM jeszcze nie powstał')}</div></div>
          <div class="pw-nie-akcje">
            <button type="button" class="btn-glowny" data-pw-ponow="${z.id}" ${z.w_toku ? 'disabled' : ''}>${z.w_toku ? 'Wysyłam…' : 'Ponów próbę'}</button>
            <button type="button" class="btn-cichy" data-pw-anuluj="${z.id}">Anuluj</button>
          </div>
        </div>`).join('') : '';
      const reszta = d.przywozki.filter((z) => z.stan !== 'niewyslana');
      if (!reszta.length) { box.innerHTML = '<p class="pusto">Nic jeszcze nie wysłano.</p>'; return; }
      box.innerHTML = reszta.map((z) => {
        const braki = z.pozycje.filter((p) => p.ilosc < p.potrzeba);
        const dok = z.dokumenty.length ? esc(z.dokumenty.join(', ')) : '';
        const chip = z.stan === 'anulowana' ? '<span class="chip st-anulowane">anulowana</span>'
          : `<span class="chip ${z.pelna ? 'st-wyslane' : 'st-w_zbiorce'}">${z.pelna ? 'pełna' : 'niepełna'}</span>`;
        return `<details class="zam pw-hist">
          <summary class="zam-nag"><span class="zam-nr">#${z.id}</span>
            ${chip}
            <span>${z.pozycje.filter((p) => p.ilosc > 0).length} poz. · ${z.szt} szt.</span><span>${dok}</span>
            <span class="male">${esc(z.wyslal || '')} · ${czas(z.wyslano)}</span></summary>
          <div class="zam-szcz">${z.uwagi ? `<p class="male">Uwagi: ${esc(z.uwagi)}</p>` : ''}
            <table><thead><tr><th>Towar</th><th class="num">Potrzeba</th><th class="num">Wysłano</th><th></th></tr></thead><tbody>
            ${z.pozycje.map((p) => `<tr><td>${esc(p.nazwa)}<div class="male">${esc(p.symbol)}</div></td><td class="num">${p.potrzeba}</td><td class="num">${p.ilosc}</td>
              <td>${p.ilosc < p.potrzeba ? `<span class="brak-txt">nie znaleziono ${p.potrzeba - p.ilosc}</span>` : (p.reczne ? '<span class="male">ręcznie</span>' : '')}</td></tr>`).join('')}
            </tbody></table>${braki.length ? '' : ''}</div></details>`;
      }).join('');
    } catch (e) {
      box.innerHTML = `<p class="brak-txt">${esc(e.message)}</p>`;
    }
  }

  $('pw-niewyslane').addEventListener('click', async (e) => {
    const pon = e.target.closest('[data-pw-ponow]');
    const anu = e.target.closest('[data-pw-anuluj]');
    if (!pon && !anu) return;
    const id = (pon || anu).dataset.pwPonow || (pon || anu).dataset.pwAnuluj;
    if (anu && !confirm(`Anulować przywózkę #${id}?\n\nMM nie zostanie wystawiony z WMS. Zrób tak, jeśli towar pojechał ręcznym MM w Subiekcie albo został na sklepie — wtedy znów pojawi się na liście.`)) return;
    (pon || anu).disabled = true;
    if (pon) pon.textContent = 'Wysyłam…';
    try {
      const d = await api(`/api/przerzuty/przywozka/${id}/${pon ? 'ponow' : 'anuluj'}`, { method: 'POST', body: '{}' });
      if (anu) komunikat(`Przywózka #${id} anulowana.`, 'ok');
      else if (d.wyslana) komunikat(`Przywózka #${id} wysłana: ${d.dokumenty.join(', ')}.`, 'ok');
      else komunikat(`Przywózka #${id} dalej niewysłana: ${d.blad || 'brak odpowiedzi'}`);
    } catch (err) {
      komunikat(err.message);
    }
    await wczytajPrzywozke();
  });

  function ustawLicznikPrzywozki(n) {
    $('licz-przyw').textContent = n;
    $('licz-przyw').classList.toggle('hidden', !n);
  }
  async function odswiezLicznikPrzywozki() {
    try { ustawLicznikPrzywozki((await api('/api/przerzuty/przywozka')).pozycje.length); } catch { /* licznik nie jest ważny */ }
  }

  // --- sprawdzenie zamówienia (prośba usera 05.12) ---
  // Sklep rozpakowuje towar z hali i skanuje go: każdy skan = 1 szt. Porównanie z tym, co poszło w MM
  // (pobrania zamówienia, które stały się ruchami MM). Wynik trzyma ta przeglądarka (localStorage, per zamówienie) —
  // to pomoc przy rozpakowaniu, nie dokument: niczego nie zapisuje w WMS ani w Subiekcie.
  const SP_KLUCZ = 'sklep_sprawdzenie_v1';
  const sp = { zamowienia: [], z: null, pozycje: [], stan: wczytajSprawdzone() };
  function wczytajSprawdzone() {
    try { return JSON.parse(localStorage.getItem(SP_KLUCZ) || '{}') || {}; } catch { return {}; }
  }
  function zapiszSprawdzone() {
    // trzymamy najwyżej 30 ostatnich zamówień, żeby pamięć przeglądarki nie rosła bez końca
    const klucze = Object.keys(sp.stan).sort((a, b) => b - a);
    for (const k of klucze.slice(30)) delete sp.stan[k];
    try { localStorage.setItem(SP_KLUCZ, JSON.stringify(sp.stan)); } catch { /* tylko w pamięci */ }
  }
  const spMoje = () => {
    const id = sp.z?.id;
    if (!id) return { poz: {}, spoza: {} };
    sp.stan[id] = sp.stan[id] || { poz: {}, spoza: {} };
    return sp.stan[id];
  };
  const spIle = (tw) => Number(spMoje().poz[tw]) || 0;

  async function wczytajSprawdzenie() {
    const sel = $('sp-zam');
    try {
      const d = await api('/api/przerzuty?status=wyslane&limit=30');
      sp.zamowienia = d.zamowienia;
      if (!sp.zamowienia.length) {
        sel.innerHTML = '<option value="">Brak wysłanych zamówień</option>';
        sp.z = null; sp.pozycje = []; rysujSprawdzenie();
        return;
      }
      let wybrane = Number(sel.value) || Number(localStorage.getItem('sklep_sprawdzenie_zam')) || 0;
      if (!sp.zamowienia.some((z) => z.id === wybrane)) wybrane = sp.zamowienia[0].id;
      sel.innerHTML = sp.zamowienia.map((z) => `<option value="${z.id}">${esc(dataGodz(z.wyslano || z.utworzono))} · ${esc(nrZam(z))} · `
        + `${z.szt_zebrane} szt.${z.zrodlo === 'hala' ? ' · z hali' : ''}${sp.stan[z.id] ? ' · sprawdzane' : ''}</option>`).join('');
      sel.value = String(wybrane);
      await wczytajZamDoSprawdzenia(wybrane);
    } catch (e) {
      komunikat(e.message);
    }
  }

  async function wczytajZamDoSprawdzenia(id) {
    try { localStorage.setItem('sklep_sprawdzenie_zam', String(id)); } catch { /* bez pamięci */ }
    $('sp-lista').innerHTML = '<p class="pusto">Ładuję…</p>';
    try {
      const z = await api(`/api/przerzuty/${id}`);
      sp.z = z;
      // w MM = pobrania, które przy wysyłce stały się ruchami MM (to, co magazyn faktycznie wydał)
      sp.pozycje = z.pozycje.map((p) => {
        const wMm = p.pobrania.filter((b) => b.ruch_id);
        return {
          tw_id: Number(p.artykul_gt_id), symbol: p.symbol, nazwa: p.nazwa, ean: p.ean,
          zamowiono: p.ilosc, mm: wMm.reduce((s, b) => s + b.ilosc, 0),
          dok: [...new Set(wMm.map((b) => b.dok_gt_numer).filter(Boolean))],
          bez_dok: wMm.some((b) => !b.dok_gt_numer),
        };
      });
      rysujSprawdzenie();
    } catch (e) {
      $('sp-lista').innerHTML = '';
      komunikat(e.message);
    }
    fokusSp();
  }

  function rysujSprawdzenie() {
    const box = $('sp-lista');
    const wynik = $('sp-wynik');
    if (!sp.z) { box.innerHTML = ''; wynik.classList.add('hidden'); $('sp-podsum').innerHTML = ''; return; }
    const moje = spMoje();
    const wMm = sp.pozycje.filter((p) => p.mm > 0);
    const nieWyslane = sp.pozycje.filter((p) => p.mm === 0);
    const spoza = Object.entries(moje.spoza).map(([tw, v]) => ({ tw_id: Number(tw), ...v }));
    const zgodna = (p) => spIle(p.tw_id) === p.mm;
    const doSprawdzenia = wMm.filter((p) => !zgodna(p));
    const zgodne = wMm.filter(zgodna);

    const karta = (p) => {
      const ile = spIle(p.tw_id);
      const roz = ile - p.mm;
      const st = roz === 0 ? 'pw-ok' : ile > 0 ? 'pw-czesc' : '';
      const opisRoz = roz === 0 ? '<span class="ok-txt">zgadza się z MM</span>'
        : roz < 0 ? (ile ? `<span class="brak-txt">brakuje ${-roz} szt.</span>` : '') : `<span class="brak-txt">o ${roz} szt. więcej niż w MM</span>`;
      const mmTxt = p.dok.length ? esc(p.dok.join(', ')) : (p.bez_dok ? 'MM jeszcze nie ma w Subiekcie' : '');
      return `<div class="pw-karta ${st}" data-tw="${p.tw_id}">
        ${zdjecieDuze(p.tw_id)}
        <div class="pw-opis">
          <div class="pw-nazwa">${esc(p.nazwa)}</div>
          <div class="t-meta">${esc(p.symbol)}${p.ean ? ` · EAN ${esc(p.ean)}` : ' · <b>bez EAN-u</b>'}</div>
          <div class="male">${p.zamowiono !== p.mm && p.zamowiono > 0 ? `zamówiono ${p.zamowiono} · ` : ''}${mmTxt}</div>
          <div class="male">${opisRoz}</div>
        </div>
        <div class="pw-ile">
          <div class="pw-licz"><b>${ile}</b> / ${p.mm}</div>
          <div class="pw-ster">
            <button type="button" data-sp="minus" title="o jedną mniej">−</button>
            <button type="button" data-sp="plus" title="o jedną więcej">+</button>
            <button type="button" data-sp="jest" class="pw-mam" title="Potwierdź ręcznie — są wszystkie sztuki z MM">Jest</button>
          </div>
        </div>
      </div>`;
    };
    const kartaSpoza = (p) => `<div class="pw-karta sp-spoza" data-spoza="${p.tw_id}">
        ${zdjecieDuze(p.tw_id)}
        <div class="pw-opis">
          <div class="pw-nazwa">${esc(p.nazwa)}</div>
          <div class="t-meta">${esc(p.symbol)}</div>
          <div class="male brak-txt">tego towaru nie ma w MM tego zamówienia</div>
        </div>
        <div class="pw-ile">
          <div class="pw-licz"><b>${p.ilosc}</b> szt.</div>
          <div class="pw-ster"><button type="button" data-sp="usun-spoza" title="o jedną mniej">−</button></div>
        </div>
      </div>`;
    const kartaNie = (p) => `<div class="pw-karta sp-nie">
        ${zdjecieDuze(p.tw_id)}
        <div class="pw-opis"><div class="pw-nazwa">${esc(p.nazwa)}</div><div class="t-meta">${esc(p.symbol)}</div>
          <div class="male">zamówiono ${p.zamowiono} — magazyn nie wysłał (brak na hali)</div></div>
        <div class="pw-ile"><div class="pw-licz">0</div></div>
      </div>`;

    box.innerHTML = (wMm.length ? '' : '<p class="pusto">W tym zamówieniu nic nie pojechało.</p>')
      + (spoza.length ? `<div class="pw-sep sp-sep-zle">✕ Spoza MM (${spoza.length})</div>` + spoza.map(kartaSpoza).join('') : '')
      + doSprawdzenia.map(karta).join('')
      + (zgodne.length ? `<div class="pw-sep">✓ Zgadza się (${zgodne.length})</div>` + zgodne.map(karta).join('') : '')
      + (nieWyslane.length ? `<div class="pw-sep sp-sep-nie">Nie pojechało (${nieWyslane.length})</div>` + nieWyslane.map(kartaNie).join('') : '');

    // werdykt: zielony dopiero, gdy każda pozycja MM się zgadza i nie ma nic obcego
    const sprawdzono = wMm.reduce((s, p) => s + spIle(p.tw_id), 0) + spoza.reduce((s, p) => s + p.ilosc, 0);
    const mmSzt = wMm.reduce((s, p) => s + p.mm, 0);
    const nadmiar = wMm.filter((p) => spIle(p.tw_id) > p.mm);
    const braki = wMm.filter((p) => spIle(p.tw_id) < p.mm);
    wynik.classList.remove('hidden');
    if (!sprawdzono) {
      wynik.className = 'sp-wynik czeka';
      wynik.textContent = `${nrZam(sp.z)}: w MM ${wMm.length} poz. · ${mmSzt} szt. Zeskanuj towar z paczki.`;
    } else if (!braki.length && !nadmiar.length && !spoza.length) {
      wynik.className = 'sp-wynik ok';
      wynik.textContent = `✓ ${nrZam(sp.z)}: wszystko zgadza się z MM (${mmSzt} szt.).`;
    } else {
      const czesci = [braki.length ? `brakuje: ${braki.length} poz. (${braki.reduce((s, p) => s + p.mm - spIle(p.tw_id), 0)} szt.)` : '',
        nadmiar.length ? `za dużo: ${nadmiar.length} poz.` : '', spoza.length ? `spoza MM: ${spoza.length} poz.` : ''].filter(Boolean);
      wynik.className = `sp-wynik ${nadmiar.length || spoza.length ? 'zle' : 'czeka'}`;
      wynik.textContent = `${nrZam(sp.z)}: sprawdzono ${sprawdzono} z ${mmSzt} szt. — ${czesci.join(' · ')}`;
    }
    $('sp-podsum').innerHTML = `Zgadza się: <b>${zgodne.length}</b> z ${wMm.length} poz.`;
  }

  function spUstaw(tw, ilosc) {
    const moje = spMoje();
    const ile = Math.max(0, Math.floor(ilosc));
    if (ile) moje.poz[tw] = ile; else delete moje.poz[tw];
    zapiszSprawdzone();
    rysujSprawdzenie();
  }

  $('sp-lista').addEventListener('click', (e) => {
    const img = e.target.closest('[data-podglad]');
    if (img) { pokazPodglad(img.dataset.podglad); return; }
    const b = e.target.closest('[data-sp]');
    if (!b) return;
    if (b.dataset.sp === 'usun-spoza') {
      const tw = b.closest('[data-spoza]').dataset.spoza;
      const moje = spMoje();
      if (moje.spoza[tw]) { moje.spoza[tw].ilosc -= 1; if (moje.spoza[tw].ilosc <= 0) delete moje.spoza[tw]; }
      zapiszSprawdzone(); rysujSprawdzenie(); fokusSp();
      return;
    }
    const tw = Number(b.closest('.pw-karta').dataset.tw);
    const p = sp.pozycje.find((x) => x.tw_id === tw);
    if (b.dataset.sp === 'plus') spUstaw(tw, spIle(tw) + 1);
    else if (b.dataset.sp === 'minus') spUstaw(tw, spIle(tw) - 1);
    else if (b.dataset.sp === 'jest' && p) spUstaw(tw, p.mm);
    fokusSp();
  });

  function fokusSp() { if (stan.widok === 'sprawdzenie' && !document.activeElement?.matches('input:not(#sp-skan), textarea, select')) $('sp-skan').focus(); }

  $('sp-skan').addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const kod = $('sp-skan').value.trim();
    $('sp-skan').value = '';
    if (!kod || !sp.z) return;
    try {
      // tożsamość z Subiekta (tw_Id), nie z napisu na liście — symbol mógł się zmienić
      const t = await api('/api/przerzuty/przywozka/skan', { method: 'POST', body: JSON.stringify({ kod }) });
      const p = sp.pozycje.find((x) => x.tw_id === t.tw_id && x.mm > 0);
      if (!p) {
        const moje = spMoje();
        const v = moje.spoza[t.tw_id] || { ilosc: 0, symbol: t.symbol, nazwa: t.nazwa };
        v.ilosc += 1;
        moje.spoza[t.tw_id] = v;
        zapiszSprawdzone(); rysujSprawdzenie();
        dzwiek(false);
        komunikat(`${t.symbol} — ${t.nazwa}: tego towaru nie ma w MM tego zamówienia.`);
        return;
      }
      komunikat('');
      spUstaw(p.tw_id, spIle(p.tw_id) + 1);
      const ponad = spIle(p.tw_id) > p.mm;
      dzwiek(!ponad);
      if (ponad) komunikat(`${p.symbol}: to już ${spIle(p.tw_id)} szt., a w MM jest ${p.mm}.`);
      const karta = document.querySelector(`#sp-lista .pw-karta[data-tw="${p.tw_id}"]`);
      if (karta && spIle(p.tw_id) !== p.mm) { karta.scrollIntoView({ block: 'center', behavior: 'smooth' }); karta.classList.add('pw-blysk'); setTimeout(() => karta.classList.remove('pw-blysk'), 900); }
    } catch (err) {
      dzwiek(false);
      komunikat(err.message);
    }
  });
  $('sp-zam').addEventListener('change', () => { komunikat(''); wczytajZamDoSprawdzenia(Number($('sp-zam').value)); });
  $('sp-odswiez').addEventListener('click', wczytajSprawdzenie);
  $('sp-wyczysc').addEventListener('click', () => {
    if (!sp.z) return;
    if (sp.stan[sp.z.id] && !confirm(`Wyczyścić sprawdzenie zamówienia ${nrZam(sp.z)} i zacząć od nowa?`)) return;
    delete sp.stan[sp.z.id]; zapiszSprawdzone(); komunikat(''); rysujSprawdzenie(); fokusSp();
  });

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
    let w = 'przywozka';   // pierwsza zakładka = domyślna przy pierwszym wejściu
    try { w = localStorage.getItem('sklep_widok') || w; } catch { /* bez pamięci */ }
    ustawWidok(['nowosci', 'sklep', 'hity', 'wszystko', 'zamowienia', 'przywozka', 'sprawdzenie'].includes(w) ? w : 'nowosci');
    odswiezLicznik();
    odswiezLicznikPrzywozki();
  }
  // WMS.gotowe rozwiązuje się raz; po zmianie profilu (bez przeładowania) przychodzi samo zdarzenie
  let wystartowano = false;
  const startRaz = () => { if (wystartowano) { ustawWidok(stan.widok); odswiezLicznik(); return; } wystartowano = true; start(); };
  window.WMS.gotowe.then(startRaz);
  window.addEventListener('wms-zalogowano', () => { if (wystartowano) startRaz(); });
})();
