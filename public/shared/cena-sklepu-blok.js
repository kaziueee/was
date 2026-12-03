'use strict';
// Blok „Sklep (cena Specjalna)” — wspólny dla karty SKU w Cenach, karty produktu w Sprzedaż → Trendy (desktop)
// i arkusza cen na telefonie (/sprzedaz/, widok Live). Cena sklepu poszukiwaczefrajdy.pl = Specjalna w Subiekcie
// (poziom 3); zapis idzie trasą POST /api/ceny/sklep/cena (most → Sfera), podgląd marży GET /api/ceny/sklep/podglad.
// Reguły (podłoga 30%, oczekiwana stara cena, potwierdzenie ostrzeżeń) pilnuje backend — tu tylko UX.
// Trasa jest tylko dla admina: 403 = blok się chowa (rola biuro widzi resztę karty bez niego).
//
//   CenaSklepuBlok.wstaw(host, twId, { komunikat(tekst, typ), potwierdz({ tytul, tresc, tekst, ostrzezenia }) → Promise<bool> })
(function () {
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const zl = (v) => (v == null ? '—' : `${Number(v).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`);
  const pct = (v) => (v == null ? '—' : `${Number(v).toLocaleString('pl-PL', { maximumFractionDigits: 1 })}%`);
  const w99g = (x) => Math.round((Math.ceil(x + 0.01 - 1e-9) - 0.01) * 100) / 100;   // feed Ceneo = Specjalna × 1,15 w górę do ,99
  const klasaMarzy = (m) => (m == null ? '' : m < 0 ? 'csb-zle' : m < 30 ? 'csb-uwaga' : '');

  async function zapytaj(url, opts) {
    const r = await fetch(url, opts);
    const d = await r.json().catch(() => ({}));
    return { status: r.status, d };
  }
  const post = (url, body) => zapytaj(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  function domyslnePotwierdz({ tekst, ostrzezenia }) {
    return Promise.resolve(window.confirm(tekst + (ostrzezenia.length ? `\n\n⚠ ${ostrzezenia.map((x) => x.tekst).join('\n⚠ ')}` : '')));
  }

  function styl() {
    if (document.getElementById('csb-styl')) return;
    const s = document.createElement('style');
    s.id = 'csb-styl';
    s.textContent = `.csb{border:1px solid #d7dce3;border-radius:10px;padding:10px 12px;background:#fbfcfe;margin:8px 0;font-size:14px;line-height:1.45}
.csb-nag{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}.csb-sz{color:#6b7280;font-size:12px}
.csb-teraz{margin-top:2px}.csb form{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:8px}
.csb input{width:6.5em;padding:5px 6px;font:inherit;border:1px solid #c9ced6;border-radius:6px;text-align:right}
.csb button{padding:5px 12px;font:inherit;border:0;border-radius:6px;background:#1d3557;color:#fff;cursor:pointer}
.csb button:disabled{opacity:.5}.csb a.csb-link{color:#1557b0;cursor:pointer;text-decoration:underline}
.csb-podglad{margin-top:4px;font-size:13px}.csb-zle{color:#c62828}.csb-uwaga{color:#a15c00}.csb-ok{color:#1a7f37}`;
    document.head.appendChild(s);
  }

  async function wstaw(host, twId, opcje = {}) {
    if (!host) return;
    styl();
    const komunikat = opcje.komunikat || ((t) => window.alert(t));
    const potwierdz = opcje.potwierdz || domyslnePotwierdz;
    host.hidden = false;
    host.innerHTML = '<div class="csb csb-sz">Cena sklepu: wczytuję…</div>';
    const { status, d } = await zapytaj(`/api/ceny/sklep/podglad?tw_id=${encodeURIComponent(twId)}`).catch(() => ({ status: 0, d: {} }));
    if (status === 403 || status === 404 && !d.blad) { host.hidden = true; host.innerHTML = ''; return; }
    if (status !== 200) { host.innerHTML = `<div class="csb csb-sz">Cena sklepu: ${esc(d.blad || 'brak połączenia')}</div>`; return; }
    const w = d.wiersz;
    host.innerHTML = `<div class="csb">
      <div class="csb-nag"><b>Sklep poszukiwaczefrajdy.pl</b><span class="csb-sz">cena Specjalna w Subiekcie${w.sklep ? '' : ' · <span class="csb-uwaga">bez flagi „sklep internetowy”</span>'}</span></div>
      <div class="csb-teraz">Teraz <b>${w.teraz > 0 ? zl(w.teraz) : '<span class="csb-zle">0 — brak ceny</span>'}</b>
        · marża <b class="${klasaMarzy(w.marza)}">${pct(w.marza)}</b> · zysk ${zl(w.zysk)}${w.teraz > 0 ? ` <span class="csb-sz">· Ceneo ≈ ${zl(w99g(w.teraz * 1.15))}</span>` : ''}</div>
      <div class="csb-sz">koszt ${zl(w.koszt)} (${esc(w.koszt_zrodlo || '—')}) · marża handlowa od netto${w.podpowiedz != null ? ` · podłoga 30%: <a class="csb-link" data-csb-podp>${zl(w.podpowiedz)}</a>` : ''}</div>
      <form><input name="cena" inputmode="decimal" placeholder="nowa cena" autocomplete="off"> zł
        <input name="marza" inputmode="decimal" placeholder="marża" autocomplete="off"> %
        <button type="submit">Zapisz w Subiekcie</button></form>
      <div class="csb-podglad csb-sz">Wpisz cenę albo marżę — drugie policzy się samo. Do sklepu cena dochodzi po ok. 10–12 min.</div>
    </div>`;
    const f = host.querySelector('form'), pc = f.elements.cena, pm = f.elements.marza, pg = host.querySelector('.csb-podglad'), btn = f.querySelector('button');
    const domyslny = pg.innerHTML;
    let timer = null, nr = 0, ostatni = null;
    const pokaz = (r) => {
      const o = r.ocena || {};
      const zm = w.teraz > 0 ? ` <span class="${r.cena >= w.teraz ? 'csb-ok' : 'csb-zle'}">${r.cena >= w.teraz ? '+' : '−'}${pct(Math.abs((r.cena / w.teraz - 1) * 100))}</span>` : '';
      pg.className = 'csb-podglad';
      pg.innerHTML = `Nowa <b>${zl(r.cena)}</b>${zm} · marża <b class="${klasaMarzy(o.marza)}">${pct(o.marza)}</b> · zysk ${zl(o.zysk)}`
        + ((o.ostrzezenia || []).length ? `<div class="csb-uwaga">⚠ ${esc(o.ostrzezenia.map((x) => x.tekst).join('; '))}</div>` : '');
    };
    const licz = (zrodlo) => {
      clearTimeout(timer); ostatni = zrodlo; nr++;
      const v = (zrodlo === 'cena' ? pc : pm).value.trim();
      (zrodlo === 'cena' ? pm : pc).value = '';
      if (!v) { pg.className = 'csb-podglad csb-sz'; pg.innerHTML = domyslny; return; }
      timer = setTimeout(async () => {
        const moj = ++nr;
        const { status: s, d: r } = await zapytaj(`/api/ceny/sklep/podglad?${new URLSearchParams({ tw_id: twId, [zrodlo]: v })}`).catch(() => ({ status: 0, d: {} }));
        if (moj !== nr) return;
        if (s !== 200) { pg.className = 'csb-podglad csb-zle'; pg.textContent = r.blad || 'błąd podglądu'; return; }
        if (zrodlo === 'cena') pm.value = r.ocena?.marza != null ? String(r.ocena.marza).replace('.', ',') : '';
        else pc.value = String(r.cena).replace('.', ',');
        pokaz(r);
      }, 350);
    };
    pc.addEventListener('input', () => licz('cena'));
    pm.addEventListener('input', () => licz('marza'));
    host.querySelector('[data-csb-podp]')?.addEventListener('click', () => { pc.value = String(w.podpowiedz).replace('.', ','); licz('cena'); });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearTimeout(timer); nr++;
      btn.disabled = true;
      try {
        let cena = pc.value.trim();
        if (ostatni === 'marza' && pm.value.trim()) {
          const { status: s, d: r } = await zapytaj(`/api/ceny/sklep/podglad?${new URLSearchParams({ tw_id: twId, marza: pm.value.trim() })}`);
          if (s !== 200) throw new Error(r.blad || 'błąd podglądu');
          cena = String(r.cena);
        }
        if (!cena) { komunikat('Wpisz nową cenę albo marżę.', 'blad'); return; }
        const zmiany = [{ tw_id: twId, cena, oczekiwana: w.teraz }];
        const pod = await post('/api/ceny/sklep/cena', { zmiany, podglad: true });
        const p = pod.d.pozycje?.[0];
        if (pod.status !== 200 || !p) throw new Error(pod.d.blad || `Błąd ${pod.status}`);
        if (p.blad) throw new Error(p.blad);
        const o = p.ocena, ostrz = o.ostrzezenia || [];
        const tekst = `Zmienić cenę sklepu ${p.symbol}: ${zl(p.teraz)} → ${zl(p.cena)}? Marża ${pct(o.marza)}, zysk ${zl(o.zysk)}. Cena idzie do Subiektu (Specjalna), w sklepie po ok. 10–12 min.`;
        const tresc = `<p><b>${esc(p.symbol)}</b> ${esc(p.nazwa || '')}</p><p>Teraz <b>${zl(p.teraz)}</b> → nowa <b>${zl(p.cena)}</b> · marża <b>${pct(o.marza)}</b> · zysk ${zl(o.zysk)}</p>`
          + '<p class="hint">Cena idzie do Subiektu (Specjalna) przez Sferę; w sklepie pojawi się po ok. 10–12 min, na Ceneo jako cena × 1,15.</p>';
        if (!(await potwierdz({ tytul: `Zmienić cenę sklepu ${p.symbol}?`, tresc, tekst, ostrzezenia: ostrz }))) return;
        const r = await post('/api/ceny/sklep/cena', { zmiany, potwierdz: true });
        const q = r.d.pozycje?.[0];
        if (!q?.zapisano) throw new Error(q?.blad || r.d.blad || `Błąd ${r.status}`);
        komunikat(`Sklep ${p.symbol}: zapisano ${zl(p.cena)} w Subiekcie — w sklepie po ok. 10–12 min.`, 'ok');
        if (opcje.poZapisie) opcje.poZapisie(p.cena);
        wstaw(host, twId, opcje);
      } catch (err) { komunikat(err.message, 'blad'); }
      finally { btn.disabled = false; }
    });
  }

  window.CenaSklepuBlok = { wstaw };
})();
