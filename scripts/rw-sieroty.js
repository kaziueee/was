'use strict';

// RW-sieroty automatu kompletacji: przywrócenie sztuk na półki WMS po usunięciu RW w Subiekcie.
//
//   node scripts/rw-sieroty.js plan --dok 7163386,7162304 [--plik db/rw-sieroty-plan.json]
//       → czyta z GT pozycje podanych RW (póki jeszcze istnieją) i zapisuje plan. Nic nie zmienia.
//   node scripts/rw-sieroty.js usun --most http://127.0.0.1:5003 [--plik …] [--zapisz]
//       → usuwa RW z planu przez Sferę (most /api/rw-sierota); pozycje z "pomin" zostają na RW (kasowane są
//         tylko pozostałe linie). Przed każdym RW SQL: nadal RW z K4 od automatu, bez PW, pozycje jak w planie.
//   node scripts/rw-sieroty.js przywroc [--plik …]            → podgląd
//   node scripts/rw-sieroty.js przywroc [--plik …] --zapisz   → dopisuje sztuki na półki K4 w WMS
//
// PO CO: „Automatyczna Kompletacja” (Kompletacja.exe dbsoft) czasem wystawia RW składników i nie dochodzi do PW
// zestawu (zawieszenie, 08.12.2026: RW 20013). RW zdejmuje składniki ze stanu GT, choć fizycznie leżą dalej na
// półce, a zestaw montuje się potem drugi raz (nowa para RW+PW) — składniki schodzą podwójnie. Job rozjazdów
// ścina półkę K4 w WMS do stanu GT (korekta_auto), więc z WMS sztuki znikają razem z GT. W 2026 takich RW było 18.
//
// Naprawa: człowiek usuwa RW w Subiekcie (stan GT wraca), ten skrypt oddaje te same sztuki na półkę w WMS.
// Plan trzeba zapisać PRZED usunięciem — po usunięciu GT nie pamięta, co było na RW.
//
// ZASADY:
//   - oddajemy tyle, ile z pozycji RW zniknęło z GT: całe usunięte RW albo wykasowane / zmniejszone linie
//     (po dok_Id); pozycja z `"pomin": true` w planie nie wraca nigdy (decyzja człowieka),
//   - oddajemy na JEDYNĄ lokalizację K4 towaru (1 SKU = 1 lokalizacja K4); 0 albo > 1 → tylko raport,
//   - najwyżej stan GT K4 − suma WMS K4 (inwariant #3); RW to rozchód z K4 (dok_MagId 4), więc tylko K4,
//   - idempotentnie: co już oddano dla danego RW i towaru, siedzi w audycie (akcja rw_sierota_przywrocenie)
//     i nie idzie drugi raz,
//   - zapis jak auto-dopis rozmontowań (services/rozmontowania.js): ruch LOK bez dokumentu GT + podbicie stanu
//     lokalizacji + audyt. GT swoje zrobił (usunięcie RW), więc żaden dokument nie powstaje.

const fs = require('fs');
const path = require('path');
const db = require('../db/database');
const { query } = require('../services/gt-sql');
const { pobierzStanyGt } = require('../services/gt-produkty');
const { wykonajRuchGT } = require('../services/ruchy-gt');
const audyt = require('../services/audyt');

const MAG = 'K4';
const MAG_ID_K4 = 4;
const OPERATOR = 'skrypt:rw-sieroty';
const AKCJA = 'rw_sierota_przywrocenie';

const args = process.argv.slice(2);
const tryb = args[0];
const opcja = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const ZAPISZ = args.includes('--zapisz');
const PLIK = path.resolve(opcja('--plik') || path.join(__dirname, '..', 'db', 'rw-sieroty-plan.json'));

async function plan() {
  const ids = String(opcja('--dok') || '').split(',').map((s) => Number(s.trim())).filter((n) => n > 0);
  if (!ids.length) throw new Error('Podaj --dok <dok_Id RW,…>');
  const rw = [];
  for (const id of ids) {
    const { recordset: [d] } = await query(
      `SELECT dok_Id, dok_NrPelny, dok_Typ, dok_MagId, dok_Wystawil, ISNULL(dok_DoDokNrPelny, '') doDok,
              CONVERT(varchar(10), dok_DataWyst, 120) data
       FROM dok__Dokument WHERE dok_Id = @id`, { id });
    if (!d) { console.log(`dok_Id ${id}: nie ma w GT (już usunięte?) — do planu trzeba go dodać przed usunięciem`); continue; }
    if (d.dok_Typ !== 13) { console.log(`${d.dok_NrPelny}: to nie RW — pomijam`); continue; }
    if (d.dok_MagId !== MAG_ID_K4) { console.log(`${d.dok_NrPelny}: RW nie z K4 — pomijam`); continue; }
    if (d.doDok) { console.log(`${d.dok_NrPelny}: ma powiązane ${d.doDok} — to nie sierota, pomijam`); continue; }
    const { recordset: pw } = await query(
      `SELECT TOP 1 dok_NrPelny FROM dok__Dokument WHERE dok_Typ = 12 AND dok_DoDokNrPelny = @nr
         AND dok_DataWyst BETWEEN DATEADD(day, -2, @data) AND DATEADD(day, 2, @data)`, { nr: d.dok_NrPelny, data: d.data });
    if (pw.length) { console.log(`${d.dok_NrPelny}: wskazuje na nie ${pw[0].dok_NrPelny} — to nie sierota, pomijam`); continue; }
    const { recordset: poz } = await query(
      `SELECT o.ob_TowId tw_id, t.tw_Symbol symbol, t.tw_Nazwa nazwa, CAST(o.ob_Ilosc AS int) ilosc
       FROM dok_Pozycja o JOIN tw__Towar t ON t.tw_Id = o.ob_TowId WHERE o.ob_DokMagId = @id`, { id });
    rw.push({ dok_id: d.dok_Id, nr: d.dok_NrPelny, data: d.data, wystawil: d.dok_Wystawil, pozycje: poz });
    console.log(`${d.dok_NrPelny} ${d.data}: ${poz.map((p) => `${p.symbol} ×${p.ilosc}`).join(', ')}`);
  }
  fs.writeFileSync(PLIK, JSON.stringify({ zapisano: new Date().toISOString(), rw }, null, 1));
  console.log(`\nPlan: ${rw.length} RW → ${PLIK}`);
}

async function usun() {
  const most = opcja('--most');
  if (!most) throw new Error('Podaj --most <url kopii mostu z /api/rw-sierota>');
  if (!fs.existsSync(PLIK)) throw new Error(`Brak planu ${PLIK}`);
  const { rw } = JSON.parse(fs.readFileSync(PLIK, 'utf8'));
  let ok = 0;
  for (const r of rw) {
    const { recordset: [d] } = await query(
      `SELECT dok_NrPelny nr, dok_Typ typ, dok_MagId mag, dok_Wystawil kto, ISNULL(dok_DoDokNrPelny, '') doDok, ISNULL(dok_Uwagi, '') uw
       FROM dok__Dokument WHERE dok_Id = @id`, { id: r.dok_id });
    if (!d) { console.log(`${r.nr}: już usunięte`); continue; }
    const powod = d.nr.trim() !== r.nr ? `numer ${d.nr}` : d.typ !== 13 ? `typ ${d.typ}` : d.mag !== MAG_ID_K4 ? `magazyn ${d.mag}`
      : d.kto !== r.wystawil ? `wystawił ${d.kto}` : d.doDok ? `powiązane z ${d.doDok}` : d.uw.trim() ? 'ma uwagi' : null;
    if (powod) { console.log(`${r.nr}: POMIJAM — ${powod}`); continue; }
    const { recordset: pw } = await query(
      `SELECT TOP 1 dok_NrPelny FROM dok__Dokument WHERE dok_Typ = 12 AND dok_DoDokNrPelny = @nr
         AND dok_DataWyst BETWEEN DATEADD(day, -2, @data) AND DATEADD(day, 2, @data)`, { nr: r.nr, data: r.data });
    if (pw.length) { console.log(`${r.nr}: POMIJAM — wskazuje na nie ${pw[0].dok_NrPelny}`); continue; }
    const { recordset: teraz } = await query('SELECT ob_TowId tw, CAST(SUM(ob_Ilosc) AS int) i FROM dok_Pozycja WHERE ob_DokMagId = @id GROUP BY ob_TowId', { id: r.dok_id });
    const zgodne = teraz.length === r.pozycje.length && r.pozycje.every((p) => teraz.some((t) => Number(t.tw) === Number(p.tw_id) && Number(t.i) === p.ilosc));
    if (!zgodne) { console.log(`${r.nr}: POMIJAM — pozycje inne niż w planie (ktoś je zmienił)`); continue; }

    const zostaw = r.pozycje.filter((p) => p.pomin);
    const cialo = { dok_id: r.dok_id, numer: r.nr };
    if (zostaw.length) cialo.usun_towary = r.pozycje.filter((p) => !p.pomin).map((p) => Number(p.tw_id));
    const opis = zostaw.length ? `linie ${r.pozycje.filter((p) => !p.pomin).map((p) => p.symbol).join(', ')} (zostaje ${zostaw.map((p) => p.symbol).join(', ')})` : 'cały dokument';
    if (!ZAPISZ) { console.log(`${r.nr}: usunąłbym ${opis}`); continue; }
    const odp = await fetch(`${most.replace(/\/$/, '')}/api/rw-sierota`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cialo) });
    const tekst = await odp.text();
    console.log(`${r.nr}: ${odp.ok ? 'USUNIĘTE' : `BŁĄD ${odp.status}`} ${opis}${odp.ok ? '' : ` — ${tekst}`}`);
    if (odp.ok) {
      ok++;
      audyt.zapisz({ uzytkownik: OPERATOR, akcja: 'rw_sierota_usuniecie', wynik: 'ok', magazyn: MAG, dok_gt_numer: r.nr,
        szczegoly: { dok_id: r.dok_id, usun_towary: cialo.usun_towary || 'cały', pozycje: r.pozycje } });
    } else if (odp.status !== 409) { console.log('Przerywam — błąd techniczny.'); break; }
  }
  console.log(`\n${ZAPISZ ? `Usunięto: ${ok}` : 'Podgląd — dodaj --zapisz'}`);
}

function lokalizacjeK4(artykulGtId) {
  return db.prepare(`SELECT l.id, l.kod, s.ilosc FROM stany_lokalizacji s JOIN lokalizacje l ON l.id = s.lokalizacja_id
                     WHERE s.artykul_gt_id = ? AND l.magazyn = ?`).all(String(artykulGtId), MAG);
}

function juzOddane(artykulGtId, nrRw) {
  const r = db.prepare(`SELECT COALESCE(SUM(ilosc), 0) AS n FROM audyt WHERE akcja = ? AND artykul_gt_id = ? AND lokalizacja LIKE ?`)
    .get(AKCJA, String(artykulGtId), `${nrRw} →%`);
  return Number(r && r.n) || 0;
}

function zapiszDopis({ twId, symbol, nazwa, nrRw, lok, ilo }) {
  let ruchId;
  db.exec('BEGIN');
  try {
    ruchId = db.prepare(`
      INSERT INTO ruchy (typ, artykul_gt_id, artykul_symbol, lok_zrodlo_id, lok_cel_id, mag_zrodlo_pula, ilosc, status, operator)
      VALUES ('LOK', ?, ?, NULL, ?, ?, ?, 'pending', ?)
    `).run(String(twId), symbol, lok.id, MAG, ilo, OPERATOR).lastInsertRowid;
    const r = db.prepare('UPDATE stany_lokalizacji SET ilosc = ilosc + ?, ostatnia_zmiana = CURRENT_TIMESTAMP, operator = ? WHERE lokalizacja_id = ? AND artykul_gt_id = ?')
      .run(ilo, OPERATOR, lok.id, String(twId));
    if (!r.changes) throw new Error(`brak wiersza ${symbol} na ${lok.kod}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  audyt.zapisz({
    uzytkownik: OPERATOR, akcja: AKCJA, artykul_gt_id: String(twId), artykul_symbol: symbol,
    magazyn: MAG, lokalizacja: `${nrRw} → ${lok.kod}`, ilosc: ilo, wynik: 'ok', ruch_id: ruchId,
    szczegoly: { nazwa, powod: 'RW automatu kompletacji bez PW, usunięte w Subiekcie' },
  });
  return ruchId;
}

async function przywroc() {
  if (!fs.existsSync(PLIK)) throw new Error(`Brak planu ${PLIK} — najpierw „plan --dok …”`);
  const { rw } = JSON.parse(fs.readFileSync(PLIK, 'utf8'));

  // Ile z każdej pozycji RW zniknęło z GT: usunięte RW = cała pozycja, RW z wykasowaną linią (albo zmniejszoną
  // ilością) = różnica. Tak da się oddać część RW, a resztę zostawić w GT (np. towar, którego fizycznie nie ma).
  const doOddania = new Map();
  for (const r of rw) {
    const { recordset: jest } = await query('SELECT dok_Id FROM dok__Dokument WHERE dok_Id = @id', { id: r.dok_id });
    const teraz = new Map();
    if (jest.length) {
      const { recordset } = await query('SELECT ob_TowId tw, CAST(SUM(ob_Ilosc) AS int) i FROM dok_Pozycja WHERE ob_DokMagId = @id GROUP BY ob_TowId', { id: r.dok_id });
      for (const x of recordset) teraz.set(Number(x.tw), Number(x.i) || 0);
    }
    for (const p of r.pozycje) {
      if (p.pomin) continue;
      const zniklo = p.ilosc - (teraz.get(Number(p.tw_id)) || 0);
      const reszta = zniklo - juzOddane(p.tw_id, r.nr);
      if (reszta <= 0) continue;
      if (!doOddania.has(p.tw_id)) doOddania.set(p.tw_id, { symbol: p.symbol, nazwa: p.nazwa, rw: [] });
      doOddania.get(p.tw_id).rw.push({ nr: r.nr, ilosc: reszta });
    }
    if (jest.length && ![...r.pozycje].some((p) => !p.pomin && p.ilosc > (teraz.get(Number(p.tw_id)) || 0))) {
      console.log(`${r.nr}: jeszcze jest w GT bez zmian — pomijam (usuń je albo jego linie w Subiekcie)`);
    }
  }
  if (!doOddania.size) { console.log('Nic do oddania (RW nieusunięte albo już oddane).'); return; }

  const stany = await pobierzStanyGt([...doOddania.keys()].map(String));
  const pominiete = [];
  let oddano = 0;
  for (const [twId, t] of doOddania) {
    const loks = lokalizacjeK4(twId);
    const stanGt = Number(stany.get(String(twId))?.[MAG]?.ilosc) || 0;
    const sumaWms = loks.reduce((s, l) => s + (Number(l.ilosc) || 0), 0);
    let wolne = stanGt - sumaWms;
    const chce = t.rw.reduce((s, x) => s + x.ilosc, 0);
    if (loks.length !== 1) { pominiete.push(`${t.symbol}: ${loks.length} lokalizacji K4 w WMS — przypisz ręcznie ${chce} szt.`); continue; }
    const lok = loks[0];
    if (wolne <= 0) { pominiete.push(`${t.symbol}: GT K4 ${stanGt} = WMS ${sumaWms}, nic do oddania (stan GT jeszcze nie wrócił?)`); continue; }
    for (const x of t.rw) {
      const ilo = Math.min(x.ilosc, wolne);
      if (ilo <= 0) break;
      console.log(`${ZAPISZ ? 'ODDAJĘ' : 'oddałbym'} ${t.symbol} ×${ilo} na ${lok.kod} (${lok.ilosc} → ${Number(lok.ilosc) + ilo}) z ${x.nr}  [GT K4 ${stanGt}, WMS ${sumaWms}]`);
      if (ZAPISZ) {
        const ruchId = zapiszDopis({ twId, symbol: t.symbol, nazwa: t.nazwa, nrRw: x.nr, lok, ilo });
        await wykonajRuchGT(ruchId).catch((e) => console.log(`  ruch ${ruchId}: domknięcie nieudane (${e.message}) — job ponawiania dokończy`));
        lok.ilosc = Number(lok.ilosc) + ilo;
      }
      wolne -= ilo;
      oddano += ilo;
      if (ilo < x.ilosc) pominiete.push(`${t.symbol} z ${x.nr}: oddane ${ilo} z ${x.ilosc} — więcej nie pozwala stan GT`);
    }
  }
  if (pominiete.length) console.log(`\nDo decyzji człowieka:\n  ${pominiete.join('\n  ')}`);
  console.log(`\n${ZAPISZ ? 'Oddano' : 'Do oddania'}: ${oddano} szt.${ZAPISZ ? '' : '  (podgląd — dodaj --zapisz)'}`);
}

(async () => {
  if (tryb === 'plan') await plan();
  else if (tryb === 'usun') await usun();
  else if (tryb === 'przywroc') await przywroc();
  else { console.log('Użycie: node scripts/rw-sieroty.js plan --dok <id,…> | usun --most <url> [--zapisz] | przywroc [--zapisz]'); process.exitCode = 1; }
})().then(() => process.exit(process.exitCode || 0)).catch((e) => { console.error(e.message); process.exit(1); });
