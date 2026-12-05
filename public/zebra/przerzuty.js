// Przerzuty do sklepu na Zebrze: zamówienia złożone przez sklep na stronie /sklep/.
// Trzy poziomy w jednym widoku (historia przeglądarki niesie poziom, więc sprzętowy Back cofa o krok):
//   lista    - otwarte zamówienia (nowe / w zbiórce),
//   zbiorka  - pozycje zamówienia w kolejności chodzenia po K4 (po kodzie),
//   pozycja  - skąd wziąć (półka WMS / strefa z dokumentem / stan bez miejsca) i ile.
// Pobranie niczego nie zmienia w stanach - dopiero „Wyślij MM” zamienia pobrania w ruchy MM na MAG.
// Wszystkie limity (ile jest na półce, stan GT − rezerwacja) liczy backend (/api/przerzuty).
(() => {
  let biezace = null;      // szczegóły zamówienia na poziomie „zbiorka”
  let poz = null;          // { id, pid, dane, wybrany, potwierdzone } na poziomie „pozycja”
  let laczenie = null;     // Set id zaznaczonych zamówień, gdy lista jest w trybie „Połącz zamówienia”
  let listaZam = [];
  let audioCtx = null;

  function komunikat(t, typ) {
    const box = el('prz-komunikat');
    if (!t) { box.classList.add('hidden'); return; }
    box.textContent = t;
    box.className = `komunikat ${typ || ''}`;
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const czas = (s) => {
    if (!s) return '';
    const d = new Date(String(s).replace(' ', 'T') + 'Z');
    return isNaN(d) ? '' : d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };

  function beep(ok) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = ok ? 1200 : 300;
      g.gain.value = 0.2;
      o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + (ok ? 0.12 : 0.4));
    } catch { /* dźwięk opcjonalny */ }
  }

  async function api(url, opcje = {}) {
    const res = await fetch(url, { ...opcje, headers: { 'Content-Type': 'application/json', ...(opcje.headers || {}) } });
    let dane = null;
    try { dane = await res.json(); } catch { /* brak body */ }
    if (!res.ok) { const e = new Error(dane?.blad || `Błąd ${res.status}`); e.dane = dane; e.status = res.status; throw e; }
    return dane;
  }

  function pokazSekcje(poziom) {
    el('prz-sek-lista').classList.toggle('hidden', poziom !== 'lista');
    el('prz-sek-zbiorka').classList.toggle('hidden', poziom !== 'zbiorka');
    el('prz-sek-pozycja').classList.toggle('hidden', poziom !== 'pozycja');
    el('prz-wyslij').classList.toggle('hidden', poziom !== 'zbiorka');
    // „Brak” w stopce obok Wstecz (uwagi z hali 04.12) — tylko na pozycji; rysujPozycje chowa go, gdy nie ma czego zamykać
    if (poziom !== 'pozycja') el('prz-brak').classList.add('hidden');
  }

  // --- poziom 1: lista zamówień ---
  async function otworzListe() {
    laczenie = null;
    pokazSekcje('lista');
    el('prz-tytul').textContent = 'Do sklepu';
    el('prz-podpis').textContent = 'zamówienia sklepu (MAG)';
    const box = el('prz-lista');
    box.innerHTML = '<p class="hint">Ładuję…</p>';
    el('prz-pusto').classList.add('hidden');
    try {
      const d = await api('/api/przerzuty?status=otwarte');
      listaZam = d.zamowienia;
      rysujListe();
    } catch (e) {
      box.innerHTML = '';
      komunikat(e.message, 'blad');
    }
  }

  // da się dołączyć: zamówienie sklepu (nie przerzut z hali), niezbierane przez kogoś innego
  const doLaczenia = (z) => z.zrodlo !== 'hala' && !(z.status === 'w_zbiorce' && z.zbiera && z.zbiera !== window.WMS?.user?.()?.imie);

  function rysujListe() {
    const box = el('prz-lista');
    box.innerHTML = '';
    el('prz-pusto').classList.toggle('hidden', listaZam.length > 0);
    const ileLacz = listaZam.filter(doLaczenia).length;
    el('prz-lacz').classList.toggle('hidden', !laczenie && ileLacz < 2);
    el('prz-lacz').textContent = laczenie ? '✕ Anuluj' : '🔗 Połącz zamówienia';
    el('prz-lacz-ok').classList.toggle('hidden', !laczenie);
    el('prz-lacz-ok').disabled = !laczenie || laczenie.size < 2;
    el('prz-lacz-ok').textContent = laczenie?.size >= 2 ? `Połącz (${laczenie.size}) ▶` : 'Połącz i zbieraj';
    el('prz-lacz-hint').classList.toggle('hidden', !laczenie);
    el('prz-nowy').classList.toggle('hidden', !!laczenie);
    {
      // najstarsze na górze - sklep czeka najdłużej
      for (const z of listaZam.slice().reverse()) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `lista-poz ${z.status === 'w_zbiorce' ? 'st-warn' : 'st-info'}`
          + (laczenie ? ` prz-zaznacz ${laczenie.has(z.id) ? 'zaznaczone' : ''} ${doLaczenia(z) ? '' : 'nie-do-laczenia'}` : '');
        b.innerHTML = `<span class="poz-glowna">`
          + `<span class="poz-kod">#${z.id} → ${esc(z.mag_cel)}</span>`
          + `<span class="poz-podpis">${z.zrodlo === 'hala' ? 'z hali · ' : ''}${esc(z.utworzyl || 'sklep')} · ${czas(z.utworzono)}</span>`
          + (z.zbiera ? `<span class="poz-podpis">zbiera: <b>${esc(z.zbiera)}</b> · zebrano ${z.szt_zebrane} szt.</span>` : '')
          + (z.uwagi ? `<span class="poz-nazwa">„${esc(z.uwagi)}”</span>` : '')
          + `</span><span class="poz-prawa"><span class="poz-ilosc">${z.pozycji}</span><span class="poz-podpis">poz. · ${z.szt_zamowione} szt.</span></span>`;
        b.addEventListener('click', () => {
          if (!laczenie) { wejdzWZbiorke(z.id); return; }
          if (!doLaczenia(z)) { komunikat(z.zrodlo === 'hala' ? 'Przerzutu z hali nie łączy się z zamówieniami sklepu' : `To zamówienie zbiera ${z.zbiera}`, 'info'); return; }
          komunikat('');
          if (laczenie.has(z.id)) laczenie.delete(z.id); else laczenie.add(z.id);
          rysujListe();
        });
        box.appendChild(b);
      }
    }
  }

  async function polaczZaznaczone() {
    if (!laczenie || laczenie.size < 2) return;
    const ids = [...laczenie];
    el('prz-lacz-ok').disabled = true;
    try {
      const d = await api('/api/przerzuty/polacz', { method: 'POST', body: JSON.stringify({ ids }) });
      laczenie = null;
      beep(true);
      await wejdzWZbiorke(d.id);
      komunikat(`Połączono ${ids.length} zamówienia w #${d.id}.`, 'ok');
    } catch (e) {
      beep(false);
      komunikat(e.message, 'blad');
      el('prz-lacz-ok').disabled = false;
    }
  }

  // „Nowy przerzut” (prośba usera 04.12): magazynier sam chodzi po hali i skanuje, co jedzie do sklepu —
  // zamówienie powstaje od razu w jego zbiórce, pozycje dokładają się ze skanów (POST /:id/hala-skan)
  async function nowyZHali() {
    komunikat('');
    try {
      const d = await api('/api/przerzuty/hala', { method: 'POST', body: '{}' });
      wejdzWZbiorke(d.id);
    } catch (e) { komunikat(e.message, 'blad'); }
  }

  async function wejdzWZbiorke(id, przejmij = false) {
    komunikat('');
    try {
      biezace = await api(`/api/przerzuty/${id}/zbiorka`, { method: 'POST', body: JSON.stringify({ przejmij }) });
      history.pushState({ v: 'przerzuty', poziom: 'zbiorka', id }, '');
      rysujZbiorke();
    } catch (e) {
      if (e.dane?.mozna_przejac && confirm(`${e.message}. Przejąć zbiórkę?`)) return wejdzWZbiorke(id, true);
      komunikat(e.message, 'blad');
    }
  }

  // --- poziom 2: zbiórka ---
  async function otworzZbiorke(id) {
    pokazSekcje('zbiorka');
    try {
      biezace = await api(`/api/przerzuty/${id}?gt=1`);
      rysujZbiorke();
    } catch (e) { komunikat(e.message, 'blad'); }
  }

  function rysujZbiorke() {
    const z = biezace;
    pokazSekcje('zbiorka');
    const zHali = z.zrodlo === 'hala';
    el('prz-tytul').textContent = `#${z.id} → ${z.mag_cel}`;
    el('prz-podpis').textContent = zHali ? `z hali · ${z.pozycji} poz. · ${z.szt_zebrane} szt.`
      : `${z.zamkniete}/${z.pozycji} poz. · ${z.szt_zebrane}/${z.szt_zamowione} szt.`;
    el('prz-uwagi').textContent = zHali ? 'Skanuj towar z półki — każdy zeskanowany produkt dochodzi do przerzutu.'
      : (z.uwagi ? `Uwagi sklepu: ${z.uwagi}` : '');
    el('prz-uwagi').classList.toggle('hidden', !zHali && !z.uwagi);
    el('prz-skan').placeholder = zHali ? 'Skanuj towar / lokalizację albo wpisz nazwę' : 'Skanuj towar z zamówienia';
    if (!zHali) zamknijWybor();
    if (z.status !== 'w_zbiorce') {
      komunikat(`Zamówienie jest: ${z.status_opis}.`, 'info');
    }
    const box = el('prz-pozycje');
    box.innerHTML = '';
    // zebrane i zamknięte „brakiem” na koniec (uwagi z hali 04.12) — na górze zostaje to, po co jeszcze trzeba iść;
    // sort stabilny, więc w obu grupach dalej kolejność po lokalizacji z backendu
    const zamknieta = (p) => (p.status === 'zebrane' || p.brak ? 1 : 0);
    for (const p of [...z.pozycje].sort((a, b) => zamknieta(a) - zamknieta(b))) {
      const b = document.createElement('button');
      b.type = 'button';
      const st = p.status === 'zebrane' ? 'st-ok' : (p.brak ? 'st-err' : (p.zebrano ? 'st-warn' : 'st-neutral'));
      // Prowadzimy po LOKALIZACJI (prośba usera 2026-12-04): duży kod półki to pierwsze, co widać — bez „K4”,
      // bo zbiera się tylko z K4. Adres z pól GT (WMS nie zna miejsca) dostaje dopisek „wg GT”.
      const kod = p.miejsce?.kod || p.pola_gt?.k4 || null;
      const wgGt = !!kod && !(p.miejsce && !p.miejsce.wg_gt);
      const inne = p.miejsca_wms.filter((m) => !(p.miejsce && m.kod === p.miejsce.kod)).map((m) => `${m.kod} (${m.ilosc})`);
      b.className = `lista-poz ${st}`;
      b.innerHTML = zdjecieHtml(p.artykul_gt_id)
        + `<span class="poz-glowna"><span class="prz-lok-duza ${kod ? '' : 'prz-lok-brak'}">${esc(kod || 'brak miejsca')}${wgGt ? '<span class="prz-lok-gt">wg GT</span>' : ''}</span>`
        + `<span class="prz-poz-opis"><b>${esc(p.symbol)}</b> · ${esc(p.nazwa)}</span>`
        + (inne.length ? `<span class="poz-podpis">też ${esc(inne.join(', '))}</span>` : '') + '</span>'
        + `<span class="poz-prawa"><span class="poz-ilosc">${p.zebrano}/${p.ilosc}</span>`
        + `<span class="poz-rez">${p.status === 'zebrane' ? '✓' : (p.brak ? 'brak' : '')}</span></span>`;
      b.addEventListener('click', () => wejdzWPozycje(z.id, p.id, false));
      box.appendChild(b);
    }
    const ile = z.pozycje.reduce((s, p) => s + p.pobrania.filter((x) => !x.ruch_id).length, 0);
    el('prz-wyslij').disabled = z.status !== 'w_zbiorce' || ile === 0;
    el('prz-wyslij').textContent = z.gotowe ? 'Wyślij MM ▶' : `Wyślij MM (${z.zamkniete}/${z.pozycji}) ▶`;
    if (z.status === 'w_zbiorce') fokusBezKlawiatury(el('prz-skan'));
  }

  async function skanZbiorki(kod) {
    if (!biezace) return;
    komunikat('');
    zamknijWybor();
    try {
      // przerzut z hali: skan dokłada towar (albo trafia w istniejącą pozycję); ilość potwierdza człowiek — bez auto
      const zHali = biezace.zrodlo === 'hala';
      const d = await api(`/api/przerzuty/${biezace.id}/${zHali ? 'hala-skan' : 'skan'}`, { method: 'POST', body: JSON.stringify({ kod }) });
      beep(true);
      wejdzWPozycje(biezace.id, d.pozycja_id, true, !zHali);
    } catch (e) {
      // przerzut z hali (prośba usera 05.12): kod, który nie jest EAN-em ani symbolem, to kod lokalizacji
      // albo wpisana nazwa / część symbolu — lista do wyboru, jak na ekranie Ruch (/api/lokalizacje/skan)
      if (e.dane?.nieznany_kod && biezace?.zrodlo === 'hala') return szukajDoWyboru(kod);
      beep(false); komunikat(e.message, 'blad');
    }
  }

  // --- przerzut z hali: wybór towaru z listy (lokalizacja / nazwa) ---
  function zamknijWybor() {
    el('prz-wybor').classList.add('hidden');
    el('prz-wybor-lista').innerHTML = '';
  }

  async function szukajDoWyboru(kod) {
    let d;
    try {
      d = await api(`/api/lokalizacje/skan/${encodeURIComponent(kod)}`);
    } catch (e) { beep(false); komunikat(e.status === 404 ? `Nie znam „${kod}” — ani towaru, ani lokalizacji, ani nazwy` : e.message, 'blad'); return; }
    if (d.typ === 'artykul') return wybierzTowar(d.artykul_gt_id);   // GT milczy, WMS zna kod po kopii
    const lok = d.typ === 'lokalizacja';
    const lista = (lok ? d.zawartosc : d.artykuly || []).map((a) => ({
      tw_id: a.artykul_gt_id, symbol: a.artykul_symbol, nazwa: a.artykul_nazwa,
      k4: d.gt_ok ? (a.stany_gt?.K4?.ilosc ?? 0) : null,
      naLok: lok ? a.ilosc : null,
    }));
    // zbieramy tylko z K4: towar bez stanu na K4 zostaje na liście (wyszarzony, na końcu), żeby było widać, że jest
    const zK4 = (a) => (a.k4 === null || a.k4 > 0 ? 0 : 1);
    lista.sort((a, b) => zK4(a) - zK4(b));
    if (!lista.length) { beep(false); komunikat(lok ? `Na ${d.lokalizacja.kod} nic nie leży` : `Nic nie pasuje do „${kod}”`, 'blad'); return; }
    beep(true);
    el('prz-wybor-tytul').textContent = lok ? `Na ${d.lokalizacja.kod} — wybierz towar` : `„${kod}” — wybierz towar${d.obciete ? ' (pierwsze wyniki)' : ''}`;
    const box = el('prz-wybor-lista');
    box.innerHTML = '';
    for (const a of lista) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `lista-poz st-neutral ${a.k4 === 0 ? 'prz-bez-k4' : ''}`;
      b.innerHTML = zdjecieHtml(a.tw_id)
        + `<span class="poz-glowna"><span class="poz-kod">${esc(a.symbol)}</span><span class="poz-nazwa">${esc(a.nazwa)}</span>`
        + (a.naLok != null ? `<span class="poz-podpis">tu: ${a.naLok} szt.</span>` : '') + '</span>'
        + `<span class="poz-prawa"><span class="poz-ilosc">${a.k4 === null ? '—' : a.k4}</span><span class="poz-podpis">na K4</span></span>`;
      b.addEventListener('click', () => wybierzTowar(a.tw_id));
      box.appendChild(b);
    }
    el('prz-wybor').classList.remove('hidden');
    el('prz-wybor').scrollIntoView({ block: 'start' });
  }

  async function wybierzTowar(twId) {
    if (!biezace) return;
    komunikat('');
    try {
      const d = await api(`/api/przerzuty/${biezace.id}/hala-skan`, { method: 'POST', body: JSON.stringify({ tw_id: twId }) });
      zamknijWybor();
      // wybrany z listy, nie zeskanowany — pobranie pójdzie jako „bez skanu”, chyba że magazynier zeskanuje towar na pozycji
      wejdzWPozycje(biezace.id, d.pozycja_id, false);
    } catch (e) { beep(false); komunikat(e.message, 'blad'); }
  }

  async function wyslij() {
    const z = biezace;
    if (!z) return;
    if (!z.gotowe && !confirm(`Nie zamknięto ${z.otwarte} poz. — to, czego nie zebrano, pójdzie do sklepu jako brak. Wysłać?`)) return;
    el('prz-wyslij').disabled = true;
    komunikat('Wysyłam…', 'info');
    try {
      const d = await api(`/api/przerzuty/${z.id}/wyslij`, { method: 'POST', body: '{}' });
      beep(true);
      history.replaceState({ v: 'przerzuty', poziom: 'lista' }, '');
      await otworzListe();
      komunikat(`Wysłano #${z.id}: ${d.szt} szt. K4 → ${z.mag_cel}. Dokumenty MM w Subiekcie powstają w tle (Historia ruchów).`, 'ok');
    } catch (e) {
      beep(false);
      komunikat(e.message, 'blad');
      el('prz-wyslij').disabled = false;
      otworzZbiorke(z.id);
    }
  }

  // --- poziom 3: pozycja ---
  // zeSkanu = weszliśmy skanem towaru (to już jedna zeskanowana sztuka) — wtedy pozycja na 1 szt. zatwierdza się sama.
  // Celowo NIE w stanie historii: powrót Wstecz/Dalej na pozycję niczego sam nie pobiera.
  function wejdzWPozycje(id, pid, potwierdzone, zeSkanu = false) {
    const stan = { v: 'przerzuty', poziom: 'pozycja', id, pid, potw: !!potwierdzone };
    if (history.state?.poziom === 'pozycja') history.replaceState(stan, '');
    else history.pushState(stan, '');
    otworzPozycje(stan, zeSkanu);
  }

  // Auto-zatwierdzenie (uwagi z hali 04.12): gdy zeskanowanych sztuk jest tyle, ile zostało do zebrania (1 skan przy
  // 1 szt., 2 skany przy 2 szt.), pobranie idzie samo — bez dotykania „Pobrane”. Tylko po skanie (potwierdzone)
  // i tylko gdy wybrane źródło ma tyle sztuk; inaczej magazynier wybiera źródło / ilość sam.
  // ile wolno jeszcze wziąć na tę pozycję: zamówienie sklepu — „zostało”; przerzut z hali — bez limitu zamówienia
  // (limit daje źródło: półka / stan GT − rezerwacje)
  function zostaloPoz() {
    return poz?.dane?.hala ? Infinity : (poz?.dane?.pozycja?.zostalo ?? 0);
  }

  function autoZatwierdz() {
    if (poz?.dane?.hala) return;   // z hali: ilość zawsze potwierdza człowiek
    const p = poz?.dane?.pozycja;
    const wyb = poz?.dane?.zrodla.find((s) => s.klucz === poz.wybrany);
    const ile = poz?.ilosc || 1;
    if (!p || !wyb || !poz.potwierdzone || biezace?.status === 'wyslane') return;
    if (p.zostalo > 0 && ile >= p.zostalo && ile <= wyb.zostalo) pobierz();
  }

  async function otworzPozycje(stan, zeSkanu = false) {
    pokazSekcje('pozycja');
    komunikat('');
    poz = { id: stan.id, pid: stan.pid, potwierdzone: !!stan.potw, wybrany: null, dane: null };
    el('prz-zrodla').innerHTML = '<p class="hint">Ładuję…</p>';
    el('prz-karta').innerHTML = '';
    el('prz-pobrania').innerHTML = '';
    try {
      poz.dane = await api(`/api/przerzuty/${stan.id}/pozycje/${stan.pid}/zrodla`);
      rysujPozycje();
      if (zeSkanu) autoZatwierdz();
    } catch (e) { el('prz-zrodla').innerHTML = ''; komunikat(e.message, 'blad'); }
  }

  function rysujPozycje() {
    const d = poz.dane, p = d.pozycja;
    el('prz-tytul').textContent = p.symbol;
    el('prz-podpis').textContent = d.hala ? `przerzut z hali #${poz.id}` : `zamówienie #${poz.id}`;
    el('prz-karta').innerHTML = zdjecieHtml(p.artykul_gt_id)
      + `<span class="prz-k-txt"><span class="prz-k-naz">${esc(p.nazwa)}</span>`
      + (d.hala ? `<span class="prz-k-ile">w przerzucie <b>${p.zebrano}</b> szt.</span>`
        : `<span class="prz-k-ile">zamówiono <b>${p.ilosc}</b> · zebrano <b>${p.zebrano}</b> · zostało <b>${p.zostalo}</b></span>`)
      + (p.brak ? '<span class="prz-k-ile" style="color:var(--color-danger)">oznaczone: brak</span>' : '')
      + `</span>`;
    // źródła: domyślnie pierwsze, z którego jeszcze da się coś wziąć
    const zr = d.zrodla;
    // Przerzut z hali: jedno miejsce = od razu zaznaczone (zostaje tylko ilość); kilka = magazynier wybiera sam
    // (prośba usera 04.12). Zamówienie sklepu: domyślnie pierwsze z towarem, jak dotąd.
    const zDostepne = zr.filter((s) => s.zostalo > 0);
    if (!poz.wybrany || !zr.some((s) => s.klucz === poz.wybrany && s.zostalo > 0)) {
      poz.wybrany = d.hala && zDostepne.length > 1 ? null : (zDostepne[0]?.klucz || null);
    }
    const box = el('prz-zrodla');
    box.innerHTML = d.hala && zDostepne.length > 1 && !poz.wybrany ? '<p class="hint prz-wybierz">Wybierz miejsce, z którego bierzesz:</p>' : '';
    // Zbieramy wyłącznie z K4. Czego tu brakuje, a leży na paletach K4G, wisi na liście
    // Uzupełnień K4 (kanał „Sklep”) - po zjeździe na dół wraca tu jako zwykłe źródło K4.
    const naK4 = zr.reduce((a, s) => a + s.zostalo, 0);
    if (!zr.length) {
      box.innerHTML = `<p class="hint">Na K4 nie ma tego towaru do wydania (Subiekt: K4 ${d.stan.K4}${d.pola_gt?.k4 ? `; pole GT: ${esc(d.pola_gt.k4)}` : ''}).</p>`;
    }
    if (d.k4g > 0 && naK4 < (d.hala ? 1 : p.zostalo)) {
      box.insertAdjacentHTML('beforeend', `<p class="hint prz-uzup">Na paletach K4G: <b>${d.k4g} szt.</b> — towar jest w <b>Uzupełnieniach K4</b> (kanał Sklep). `
        + 'Po zjeździe na K4 wróć tu i weź go z K4 albo oznacz brak.</p>');
    }
    for (const s of zr) {
      const b = document.createElement('button');
      b.type = 'button';
      // kompaktowa linia (uwagi z hali 04.12): trasę i tak wyznacza lista po lokalizacji, tu tylko potwierdzenie miejsca
      b.className = `lista-poz prz-zr mag-${s.magazyn.toLowerCase()} ${s.klucz === poz.wybrany ? 'wybrana' : ''} ${s.zostalo <= 0 ? 'zrodlo-puste' : ''}`;
      // stan bez miejsca w WMS: na pierwszym planie adres z pól GT (tam człowiek go szuka), WMS tylko w podpisie
      const gtTekst = d.pola_gt?.k4;
      const glowny = s.typ === 'lok' ? s.kod
        : (s.rodzaj === 'nieprzypisane' ? (gtTekst || 'bez miejsca') : s.etykieta.replace(/^K4 /, ''));
      const podpis = s.typ === 'lok' ? 'półka'
        : (s.rodzaj === 'nieprzypisane' ? (gtTekst ? 'wg GT' : 'nikt nie wie gdzie') : 'poza półką');
      // duży kod tylko dla MIEJSCA (półka albo adres z pól GT); źródło-dokument („przywózka · MM 77/2026”) zwykłą czcionką
      const toMiejsce = s.typ === 'lok' || (s.rodzaj === 'nieprzypisane' && !!gtTekst);
      b.innerHTML = `<span class="poz-glowna"><span class="poz-kod ${toMiejsce ? 'prz-zr-kod' : ''}">${esc(glowny)}</span>`
        + `<span class="poz-podpis">${podpis}${s.pobrano ? ` · wziąłeś ${s.pobrano}` : ''}</span></span>`
        + `<span class="poz-prawa"><span class="poz-ilosc">${s.zostalo}</span><span class="poz-podpis">szt.</span></span>`;
      b.addEventListener('click', () => { if (s.zostalo > 0) { poz.wybrany = s.klucz; rysujPozycje(); } });
      box.appendChild(b);
    }
    const wyb = zr.find((s) => s.klucz === poz.wybrany);
    // Ilość zawsze od 1 (prośba usera): więcej = kolejny skan, „+” albo wpisanie. Nigdy ponad to, co zostało i co jest w źródle.
    const max = wyb ? Math.max(Math.min(zostaloPoz(), wyb.zostalo), 0) : 0;
    poz.ilosc = Math.min(Math.max(poz.ilosc || 1, 1), max || 1);
    const inp = el('prz-ilosc');
    inp.value = max ? poz.ilosc : '';
    inp.max = max;
    const zbiera = biezace?.status !== 'wyslane';
    const mozna = !!wyb && zostaloPoz() > 0 && zbiera;
    // bez skanu też wolno (zdarta naklejka) — backend zapisuje to przy pobraniu (bez_skanu)
    el('prz-pobierz').disabled = !mozna;
    el('prz-pobierz').textContent = poz.potwierdzone ? 'Pobrane ✓' : 'Pobrane bez skanu';
    el('prz-pobierz').classList.toggle('prz-bez-skanu', !poz.potwierdzone);
    el('prz-poz-skan').placeholder = poz.potwierdzone ? 'Potwierdzone ✓ (skanuj następny)' : 'Zeskanuj towar, żeby potwierdzić';
    el('prz-brak').textContent = p.brak ? 'Cofnij brak' : (p.zebrano ? 'Brak reszty' : 'Brak');
    el('prz-brak').classList.toggle('hidden', !!d.hala || (p.zostalo === 0 && !p.brak));
    // zrobione pobrania (do cofnięcia, dopóki nie pojechały)
    el('prz-pobrania').innerHTML = d.pobrania.map((b) => `<div class="prz-pobr"><span>✓ ${b.ilosc} szt. · ${esc(b.opis || b.lok_kod || b.magazyn)}</span>`
      + (b.ruch_id ? '<span>wysłane</span>' : `<button type="button" data-cofnij="${b.id}">Cofnij</button>`) + '</div>').join('');
    fokusBezKlawiatury(el('prz-poz-skan'));
  }

  async function skanPozycji(kod) {
    if (!poz) return;
    komunikat('');
    try {
      const zHali = !!poz.dane?.hala;
      const d = await api(`/api/przerzuty/${poz.id}/${zHali ? 'hala-skan' : 'skan'}`, { method: 'POST', body: JSON.stringify({ kod }) });
      beep(true);
      if (Number(d.pozycja_id) === Number(poz.pid)) {
        if (poz.potwierdzone) {
          // kolejny skan tego samego = „jeszcze jedna sztuka” - podbij ilość
          const inp = el('prz-ilosc');
          const max = Number(inp.max) || 0;
          poz.ilosc = Math.min((Number(inp.value) || 0) + 1, max || 1);
          inp.value = poz.ilosc;
        }
        poz.potwierdzone = true;
        el('prz-pobierz').disabled = !(poz.dane.zrodla.some((s) => s.klucz === poz.wybrany) && zostaloPoz() > 0);
        el('prz-pobierz').textContent = 'Pobrane ✓';
        el('prz-pobierz').classList.remove('prz-bez-skanu');
        autoZatwierdz();
        el('prz-poz-skan').placeholder = 'Potwierdzone ✓ (skanuj następny)';
      } else {
        wejdzWPozycje(poz.id, d.pozycja_id, true, !zHali);
      }
    } catch (e) { beep(false); komunikat(e.message, 'blad'); }
  }

  async function pobierz() {
    const ilo = Math.floor(Number(el('prz-ilosc').value));
    if (!(ilo > 0) || !poz?.wybrany) return;
    el('prz-pobierz').disabled = true;
    try {
      poz.dane = await api(`/api/przerzuty/${poz.id}/pozycje/${poz.pid}/pobranie`, {
        method: 'POST', body: JSON.stringify({ klucz: poz.wybrany, ilosc: ilo, bez_skanu: !poz.potwierdzone }),
      });
      beep(true);
      poz.ilosc = 1;
      if (poz.dane.pozycja.zostalo === 0) {
        // pozycja domknięta - wracamy do listy (tam doczyta się na nowo)
        history.back();
        return;
      }
      komunikat(`Pobrano ${ilo} szt. Zostało ${poz.dane.pozycja.zostalo}.`, 'ok');
      rysujPozycje();
    } catch (e) {
      beep(false);
      komunikat(e.message, 'blad');
      rysujPozycje();
    }
  }

  async function cofnij(bid) {
    try {
      await api(`/api/przerzuty/${poz.id}/pobrania/${bid}`, { method: 'DELETE' });
      await otworzPozycje({ id: poz.id, pid: poz.pid, potw: poz.potwierdzone });
      komunikat('Pobranie cofnięte — odłóż towar na miejsce.', 'info');
    } catch (e) { komunikat(e.message, 'blad'); }
  }

  async function brak() {
    const p = poz?.dane?.pozycja;
    if (!p) return;
    const nowy = !p.brak;
    if (nowy && !confirm(p.zebrano ? `Zamknąć pozycję z ${p.zebrano} z ${p.ilosc} szt.?` : 'Oznaczyć pozycję jako brak towaru?')) return;
    try {
      await api(`/api/przerzuty/${poz.id}/pozycje/${poz.pid}/brak`, { method: 'POST', body: JSON.stringify({ brak: nowy }) });
      if (nowy) history.back();
      else otworzPozycje({ id: poz.id, pid: poz.pid, potw: poz.potwierdzone });
    } catch (e) { komunikat(e.message, 'blad'); }
  }

  // --- wejście z routera (pokazWidok('przerzuty', stanHistorii)) ---
  function otworz(stan) {
    komunikat('');
    const poziom = stan?.poziom || 'lista';
    if (poziom === 'zbiorka' && stan.id) otworzZbiorke(stan.id);
    else if (poziom === 'pozycja' && stan.id && stan.pid) otworzPozycje(stan);
    else otworzListe();
  }
  window.przerzutyOtworz = otworz;

  // --- licznik na kaflu menu: otwarte zamówienia sklepu ---
  async function odswiezLicznik() {
    if (el('widok-menu').classList.contains('hidden') || !window.WMS?.token()) return;
    try {
      const res = await fetch('/api/przerzuty?status=otwarte&limit=50');
      if (!res.ok) { el('przerzuty-licznik').classList.add('hidden'); return; }
      const n = ((await res.json()).zamowienia || []).length;
      // liczba w nawiasie po prawej kafla — zamiast czerwonego paska; zero też widać, wyszarzone
      el('przerzuty-licznik').textContent = `(${n})`;
      el('przerzuty-licznik').classList.toggle('zero', !n);
      el('przerzuty-licznik').classList.remove('hidden');
    } catch { /* licznik nieważny */ }
  }
  setInterval(odswiezLicznik, 60 * 1000);
  window.WMS?.gotowe.then(odswiezLicznik);
  window.addEventListener('wms-zalogowano', odswiezLicznik);

  polaSkanuBezKlawiatury(el('prz-skan'), el('prz-poz-skan'));
  onScan(el('prz-skan'), skanZbiorki);
  onScan(el('prz-poz-skan'), skanPozycji);
  el('prz-pobierz').addEventListener('click', pobierz);
  el('prz-nowy').addEventListener('click', nowyZHali);
  el('prz-lacz').addEventListener('click', () => { laczenie = laczenie ? null : new Set(); komunikat(''); rysujListe(); });
  el('prz-lacz-ok').addEventListener('click', polaczZaznaczone);
  el('prz-wybor-zamknij').addEventListener('click', () => { zamknijWybor(); fokusBezKlawiatury(el('prz-skan')); });
  const krok = (d) => {
    const inp = el('prz-ilosc');
    const max = Number(inp.max) || 0;
    if (!max) return;
    poz.ilosc = Math.min(Math.max((Number(inp.value) || 0) + d, 1), max);
    inp.value = poz.ilosc;
  };
  el('prz-minus').addEventListener('click', () => krok(-1));
  el('prz-plus').addEventListener('click', () => krok(1));
  el('prz-ilosc').addEventListener('input', () => { if (poz) poz.ilosc = Math.floor(Number(el('prz-ilosc').value)) || 1; });
  el('prz-ilosc').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pobierz(); } });
  el('prz-ilosc').addEventListener('focus', () => el('prz-ilosc').select());
  el('prz-brak').addEventListener('click', brak);
  el('prz-wyslij').addEventListener('click', wyslij);
  el('prz-pobrania').addEventListener('click', (e) => { const b = e.target.closest('[data-cofnij]'); if (b) cofnij(b.dataset.cofnij); });
  el('btn-go-przerzuty').addEventListener('click', () => {
    history.pushState({ v: 'przerzuty', poziom: 'lista' }, '');
    pokazWidok('przerzuty', { v: 'przerzuty', poziom: 'lista' });
  });
  el('prz-wstecz').addEventListener('click', () => history.back());
})();
