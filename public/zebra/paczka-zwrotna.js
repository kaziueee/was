// Paczka zwrotna Allegro (Zebra) — PODGLĄD, etap 1 z docs/zwroty-allegro.md.
//
// Magazynier skanuje list przewozowy paczki (albo przepisuje numer zwrotu z kartki w środku) i widzi:
// co klient odesłał i dlaczego, FS do korekty, kartę płatności, ile oddać i czy ktoś już to zrobił.
// Nic stąd nie zapisuje — zwrot wpłaty i KFS robi dalej biuro (Sales Center, Subiekt). Wszystko
// (dopasowanie do FS, kwoty, ostrzeżenia) liczy backend /api/zwroty-allegro; ekran tylko pokazuje.
//
// Historia: wejście = {v:'paczka'} (lista), karta = {v:'paczka', kod} albo {v:'paczka', zwrot:{konto,id}},
// więc Back z karty wraca do listy, a nie do menu.
// Korzysta z globalnych el/pokazWidok/onScan/zdjecieHtml (wzorzec jak zwroty.js).
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const zl = (n) => (n == null ? '—' : Number(n).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const KONTA = { EKAJTEK: 'ekajtek', NATROPIE: 'NaTropie' };
  let zadanie = 0;       // licznik zapytań: spóźniona odpowiedź nie nadpisuje nowszego ekranu
  let lista = null;      // ostatnia lista (pokazujemy od razu przy powrocie, potem odświeżamy)

  function komunikat(t, typ) {
    const box = el('paczka-komunikat');
    if (!t) { box.classList.add('hidden'); return; }
    box.textContent = t;
    box.className = `komunikat ${typ || ''}`;
  }

  function beep(ok) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.value = ok ? 880 : 220; gain.gain.value = 0.1;
      osc.start(); setTimeout(() => { osc.stop(); ctx.close(); }, ok ? 90 : 260);
    } catch { /* brak audio - nie blokuje */ }
  }

  function pokazListe() {
    el('paczka-lista-sekcja').classList.remove('hidden');
    el('paczka-karty').classList.add('hidden');
    el('paczka-karty').innerHTML = '';
    el('paczka-tytul').textContent = 'Paczka zwrotna';
  }

  function pokazKarty() {
    el('paczka-lista-sekcja').classList.add('hidden');
    el('paczka-karty').classList.remove('hidden');
  }

  // --- lista: dostarczone do nas / w drodze ------------------------------------------------------

  async function wczytajListe() {
    const moje = ++zadanie;
    if (lista) renderListe(lista); else el('paczka-lista-info').textContent = 'Ładuję zwroty z Allegro…';
    try {
      const res = await fetch('/api/zwroty-allegro/lista');
      const dane = await res.json();
      if (!res.ok) throw new Error(dane?.blad || `Błąd ${res.status}`);
      if (moje !== zadanie) return;
      lista = dane;
      renderListe(dane);
    } catch (e) {
      if (moje !== zadanie) return;
      el('paczka-lista-info').textContent = '';
      komunikat(`Nie udało się pobrać listy: ${e.message}`, 'blad');
    }
  }

  function wierszListy(z) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `lista-poz ${z.status === 'DELIVERED' ? 'st-warn' : 'st-neutral'}`;
    const szt = z.pozycje.reduce((s, p) => s + p.ilosc, 0);
    const nazwa = z.pozycje.length === 1 ? z.pozycje[0].nazwa : `${z.pozycje.length} pozycje`;
    b.innerHTML = `<span class="poz-glowna">`
      + `<span class="poz-kod">${z.rodzaj === 'nieodebrana' ? 'Nieodebrana' : esc(z.numer || '—')}</span>`
      + `<span class="poz-nazwa">${esc(nazwa)}</span>`
      + `<span class="poz-podpis">${esc(KONTA[z.konto] || z.konto)} · ${esc(z.rynek || '')} · ${esc(z.przewoznik || 'bez listu')} · ${esc(z.status_opis)}</span>`
      + `</span><span class="poz-prawa"><span class="poz-ilosc">${szt} szt.</span></span>`;
    b.addEventListener('click', () => {
      history.pushState({ v: 'paczka', zwrot: { konto: z.konto, id: z.id } }, '');
      otworzZwrot(z.konto, z.id);
    });
    return b;
  }

  function renderListe(dane) {
    const box = el('paczka-lista');
    box.innerHTML = '';
    const zw = dane.zwroty || [];
    const dostarczone = zw.filter((z) => z.status === 'DELIVERED');
    const wDrodze = zw.filter((z) => z.status !== 'DELIVERED');
    el('paczka-lista-info').textContent = zw.length
      ? `Dostarczone do nas: ${dostarczone.length} · w drodze: ${wDrodze.length}${dane.niepelna ? ' · lista niepełna (jedno konto nie odpowiedziało)' : ''}`
      : 'Brak zwrotów w drodze ani dostarczonych (60 dni).';
    for (const [tytul, grupa] of [['Dostarczone — czekają na przyjęcie', dostarczone], ['W drodze', wDrodze]]) {
      if (!grupa.length) continue;
      const h = document.createElement('p');
      h.className = 'paczka-grupa';
      h.textContent = tytul;
      box.appendChild(h);
      for (const z of grupa) box.appendChild(wierszListy(z));
    }
  }

  // --- karta zwrotu ---------------------------------------------------------------------------------

  // bezHistorii: wejście z Back/Forward — wpis już jest na stosie, drugi raz go nie dokładamy.
  async function szukaj(kod, bezHistorii = false) {
    komunikat('');
    const moje = ++zadanie;
    el('paczka-tytul').textContent = 'Szukam…';
    try {
      const res = await fetch(`/api/zwroty-allegro/szukaj?kod=${encodeURIComponent(kod)}`);
      const dane = await res.json();
      if (!res.ok) throw new Error(dane?.blad || `Błąd ${res.status}`);
      if (moje !== zadanie) return;
      if (dane.karty.length) {
        beep(true);
        if (!bezHistorii) history.pushState({ v: 'paczka', kod }, '');
        renderKarty(dane.karty);
      } else if ((dane.lista || []).length) {
        beep(true);
        pokazListe();
        komunikat(`Kod ${kod} pasuje do ${dane.lista.length} zwrotów — wybierz.`, 'info');
        renderListe({ zwroty: dane.lista });
      } else {
        beep(false);
        pokazListe();
        if (lista) renderListe(lista);
        komunikat(`Nie znalazłem zwrotu Allegro dla „${kod}”. Spróbuj numeru zwrotu z kartki w paczce albo wybierz z listy.`, 'blad');
      }
    } catch (e) {
      if (moje !== zadanie) return;
      beep(false);
      pokazListe();
      komunikat(e.message, 'blad');
    }
  }

  async function otworzZwrot(konto, id) {
    komunikat('');
    const moje = ++zadanie;
    el('paczka-tytul').textContent = 'Ładuję…';
    try {
      const res = await fetch(`/api/zwroty-allegro/${encodeURIComponent(konto)}/${encodeURIComponent(id)}`);
      const dane = await res.json();
      if (!res.ok) throw new Error(dane?.blad || `Błąd ${res.status}`);
      if (moje !== zadanie) return;
      renderKarty(dane.karty);
    } catch (e) {
      if (moje !== zadanie) return;
      pokazListe();
      komunikat(e.message, 'blad');
    }
  }

  function htmlPozycji(p, waluta) {
    const tw = p.fs?.tw_id;
    const symbol = p.fs?.symbol || p.sku || '';
    const dopasowanie = !p.fs ? '<span class="paczka-uwaga">nie ma tego towaru na FS</span>'
      : (p.dopasowanie !== 'symbol' ? `<span class="paczka-uwaga">FS dopasowana po: ${esc(p.dopasowanie)}</span>` : '');
    const powod = `${esc(p.powod_opis)}${p.komentarz ? ` — „${esc(p.komentarz)}”` : ''}`;
    return `<div class="paczka-poz${p.do_obejrzenia ? ' paczka-poz--wada' : ''}">`
      + (tw ? zdjecieHtml(tw) : '')
      + `<span class="zwroty-sku">${esc(symbol)}</span>`
      + `<span class="paczka-poz-nazwa">${esc(p.fs?.nazwa || p.nazwa)}</span>`
      + `<span class="paczka-poz-ilosc">${p.ilosc} szt. × ${zl(p.cena)} ${esc(p.waluta || waluta || '')}</span>`
      + `<span class="paczka-poz-powod">Powód: ${powod}</span>`
      + dopasowanie
      + `</div>`;
  }

  // „Zwrot:” — czy klient dostał pieniądze (pole zwrot_wplaty liczy backend, to samo co desktop).
  function zwrotWplatyHtml(k) {
    const z = k.zwrot_wplaty;
    if (!z) return '';
    const w = z.stan === 'zrobiony' ? '<b class="paczka-zw paczka-zw--ok">wykonany</b>'
      : z.stan === 'brak' ? '<b class="paczka-zw paczka-zw--brak">niewykonany</b>'
      : z.stan === 'poza_allegro' ? 'przelewem, poza Allegro'
      : z.stan === 'nie_dotyczy' ? `nie dotyczy (pobranie nieodebrane) · prowizja: ${k.prowizja?.znana ? `${k.prowizja.zlozone}/${k.prowizja.pozycji}` : '?'}` : 'nie wiem';
    return `<span>Zwrot: ${w}</span>`;
  }

  function htmlKarty(k) {
    const w = k.kwoty?.waluta || '';
    const klasa = { gotowy: 'paczka-karta--ok', obsluzony: 'paczka-karta--zrobione' }[k.stan] || 'paczka-karta--uwaga';
    const paczki = k.paczki.map((p) => `${esc(p.przewoznik || '?')} ${esc(p.list_przewoznika || p.list || '')}`).join(', ');
    const ostrz = k.ostrzezenia.map((o) => `<li>${esc(o.tekst)}</li>`).join('');
    const dostawa = k.kwoty.dostawa > 0
      ? `<span>Dostawa: ${zl(k.kwoty.dostawa)} ${esc(w)} — ${k.kwoty.caly ? 'cały zwrot, do decyzji, czy oddać' : 'zwrot częściowy'}</span>` : '';
    const kfs = k.kfs == null ? '<span>KFS: nie wiem (GT nie odpowiada)</span>'
      : (k.kfs.length ? `<span>KFS: ${k.kfs.map((x) => esc(x.numer)).join(', ')}</span>` : '<span>KFS: jeszcze nie ma</span>');
    return `<div class="karta-info paczka-karta ${klasa}">`
      + `<span class="paczka-naglowek">${esc(KONTA[k.konto] || k.konto)} · Allegro ${esc(k.rynek || '')} · ${esc(k.status_opis)}</span>`
      + `<strong>${k.rodzaj === 'nieodebrana' ? (k.sledzenie === 'doreczona' ? 'Paczka odesłana przez klienta' : 'Paczka nieodebrana') : `Zwrot ${esc(k.numer || '')}`}</strong>`
      + zwrotWplatyHtml(k)
      + (paczki ? `<span>${paczki}</span>` : '')
      + (ostrz ? `<ul class="paczka-ostrzezenia">${ostrz}</ul>` : '')
      + `<div class="paczka-pozycje">${k.pozycje.map((p) => htmlPozycji(p, w)).join('')}</div>`
      + `<div class="paczka-kwoty">`
      + `<span class="paczka-do-zwrotu">Do zwrotu za towar: ${zl(k.kwoty.towary)} ${esc(w)}</span>`
      + dostawa
      + (k.wplaty?.suma > 0 ? `<span>Już zwrócono: ${zl(k.wplaty.suma)} ${esc(w)}</span>` : '')
      + `<span>FS: ${esc(k.fs?.numer || (k.gt_ok ? 'nie znaleziona' : '—'))}${k.fs?.karta_nazwa ? ` · ${esc(k.fs.karta_nazwa)}` : ''}</span>`
      + kfs
      + `</div>`
      + (k.paczka_zamowienia === 'zwrotna' ? `<span>Paczka zwrotna u nas — Allegro jeszcze jej nie pokazuje jako doręczonej.</span>`
        : k.paczka_zamowienia ? `<span>Klient nie nadał zwrotu — wróciła paczka z zamówieniem.</span>` : '')
      + (k.u_nas_mozna
        ? `<button type="button" class="btn-glowny paczka-u-nas" data-konto="${esc(k.konto)}" data-id="${esc(k.id)}">📦 Paczka jest u nas</button>` : '')
      + (k.u_nas?.potwierdzona ? `<span>U nas — potwierdził${k.u_nas.kto ? ` ${esc(k.u_nas.kto)}` : ''}</span>` : '')
      + `<span class="paczka-stopka">Zwrot wpłaty i KFS robi biuro na komputerze.</span>`
      + `</div>`;
  }

  function renderKarty(karty) {
    pokazKarty();
    el('paczka-tytul').textContent = karty.length === 1 ? `Zwrot ${karty[0].numer || ''}` : `${karty.length} zwroty`;
    el('paczka-karty').innerHTML = karty.map(htmlKarty).join('');
    el('paczka-skan').focus();
  }

  // --- wejście / wiring --------------------------------------------------------------------------------

  // stan z historii: {v:'paczka'} = lista, {kod} = ponowne szukanie, {zwrot} = konkretna karta.
  window.paczkaOtworz = (stan) => {
    komunikat('');
    if (stan?.zwrot) { otworzZwrot(stan.zwrot.konto, stan.zwrot.id); return; }
    if (stan?.kod) { szukaj(stan.kod, true); return; }
    pokazListe();
    wczytajListe();
    setTimeout(() => el('paczka-skan').focus(), 50);
  };

  el('btn-go-paczka').addEventListener('click', () => {
    pokazWidok('paczka');
    history.pushState({ v: 'paczka' }, '');
  });
  el('paczka-wstecz').addEventListener('click', () => history.back());
  // „Paczka jest u nas” — nieodebrana, której powrotu śledzenie przewoźnika nie pokazuje. Wyraźny wynik zawsze.
  el('paczka-karty').addEventListener('click', async (e) => {
    const b = e.target.closest('button.paczka-u-nas');
    if (!b) return;
    b.disabled = true; b.textContent = 'Zapisuję…';
    try {
      const res = await fetch(`/api/zwroty-allegro/${encodeURIComponent(b.dataset.konto)}/${encodeURIComponent(b.dataset.id)}/u-nas`, { method: 'POST' });
      const dane = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(dane?.blad || `Błąd ${res.status}`);
      beep(true);
      renderKarty(dane.karty);
      komunikat(dane.juz_bylo ? 'Paczka była już oznaczona.' : 'Zapisane: paczka jest u nas. Biuro może zwrócić pieniądze.', 'ok');
    } catch (err) {
      beep(false);
      b.disabled = false; b.textContent = '📦 Paczka jest u nas';
      komunikat(`Nie zapisano: ${err.message}`, 'blad');
    }
  });
  onScan(el('paczka-skan'), (kod) => szukaj(kod));
  polaSkanuBezKlawiatury(el('paczka-skan'));
})();
