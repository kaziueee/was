'use strict';

// Automatyczny montaż zestawów, które pominął automat kompletacji (prośba usera 2026-12-08).
//
// „Automatyczna Kompletacja” (Kompletacja.exe dbsoft, co 5 min) pomija ZK, gdy brakuje składników, i przesuwa
// kursor — do tego ZK już nie wraca. Gdy składniki później dojadą na K4, zestaw wisi w Zestawieniach
// („Zestawy do zmontowania”, status „Zmontuj z K4”), aż ktoś kliknie. Ten job klika za człowieka:
// co WMS_MONTAZ_AUTO_INTERWAL_MIN (10) liczy plan od nowa z GT i montuje przez zmontuj() — te same limity
// co przycisk (stan − rezerwacja na K4, starsze ZK pierwsze) — ale TYLKO sztuki z ZK, które automat ma już
// za sobą (dok_Id ≤ kursor z zk.cfg). ZK, których automat jeszcze nie widział, zostają jemu: inaczej
// zestaw zmontowałby się dwa razy. Bez czytelnego zk.cfg (poza SRV) job nic nie montuje.
//
// WMS_MONTAZ_AUTO: `1` = montuje, `podglad` = tylko log decyzji (most nietknięty), brak = wyłączony.
// WMS_MONTAZ_AUTO_NA_PRZEBIEG (5) — zestawów na przebieg: most obsługuje Sferę jednym wątkiem, a każda para
// RW/PW wstrzymuje na ten czas MM z Zebr.

const fs = require('fs');
const path = require('path');
const gtZestawy = require('./gt-zestawy');
const montaz = require('./montaz');
const { planMontazu } = require('./zestawy-model');
const { wybierzDoMontazu, odlozPoBledzie } = require('./montaz-auto-model');
const { kursorPewny } = require('./kompletacja-kursor');
const awarie = require('./awarie');
const { interwalMsZMinut } = require('./interwal');

const OPERATOR = 'system:montaz';

// stdout WMS-Node na SRV nie trafia do żadnego pliku — decyzje (także w trybie podgląd) idą do
// logs/montaz-auto-YYYY-MM-DD.log. Piszemy tylko, gdy jest co powiedzieć, więc plik zostaje mały.
const LOG_DIR = path.join(__dirname, '..', 'logs');
const dwie = (n) => String(n).padStart(2, '0');
const dzien = (d = new Date()) => `${d.getFullYear()}-${dwie(d.getMonth() + 1)}-${dwie(d.getDate())}`;
function log(opis) {
  console.log(`[montaz-auto] ${opis}`);
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFile(path.join(LOG_DIR, `montaz-auto-${dzien()}.log`), `${new Date().toISOString()} ${opis}\n`, () => {});
  } catch { /* log nie może wywrócić joba */ }
}

function tryb() {
  const t = String(process.env.WMS_MONTAZ_AUTO || '').trim().toLowerCase();
  return t === '1' ? 'zapis' : t === 'podglad' ? 'podglad' : null;
}
const NA_PRZEBIEG = Math.max(1, Number(process.env.WMS_MONTAZ_AUTO_NA_PRZEBIEG) || 5);
const INTERWAL_MS = interwalMsZMinut(process.env.WMS_MONTAZ_AUTO_INTERWAL_MIN, 10, 'montaz-auto');

const odlozone = new Map();   // id zestawu → { proby, do } — po nieudanym montażu (w pamięci, restart czyści)
let trwa = false;
let ostatniBrakKursora = 0;
let timer = null;

// Jeden przebieg. Nie rzuca przy pojedynczym zestawie; przerywa przy błędzie technicznym (most / GT).
async function przetworz({ trybPracy = tryb() } = {}) {
  if (!trybPracy || trwa) return { pominiety: true };
  trwa = true;
  try {
    const dane = await gtZestawy.pobierzDaneMontazu();
    if (!kursorPewny(dane.automat)) {
      // Raz na godzinę — bez kursora job stoi, ale nie zasypuje logu.
      if (Date.now() - ostatniBrakKursora > 60 * 60 * 1000) {
        ostatniBrakKursora = Date.now();
        log(`brak świeżego kursora automatu (${dane.automat ? dane.automat.zrodlo : '—'}) — nic nie montuję`);
      }
      return { kursor: null, zmontowane: [], bledy: [] };
    }
    const doMontazu = wybierzDoMontazu(planMontazu(dane), { odlozone, limit: NA_PRZEBIEG });
    if (trybPracy === 'podglad') {
      for (const z of doMontazu) log(`PODGLĄD: zmontowałbym ${z.symbol} ×${z.ilosc} (kursor ${dane.automat.kursor})`);
      return { kursor: dane.automat.kursor, podglad: doMontazu, zmontowane: [], bledy: [] };
    }

    const zmontowane = [], bledy = [];
    for (const z of doMontazu) {
      try {
        // ilosc nie idzie z planu joba — zmontuj() liczy plan od nowa i bierze to, co z pominiętych da się TERAZ.
        const w = await montaz.zmontuj({ twId: z.id, operator: OPERATOR, tylkoPominiete: true });
        odlozone.delete(z.id);
        zmontowane.push(w);
        log(`${w.symbol} ×${w.ilosc}: ${w.pary.map((p) => `${p.rw_numer} + ${p.pw_numer}`).join(', ')}`);
      } catch (e) {
        const status = e.status || 500;
        bledy.push({ zestaw: z.id, symbol: z.symbol, blad: e.message, status });
        // Most / GT nie odpowiada — reszta przebiegu skończyłaby się tak samo; spróbujemy przy następnym.
        if (status === 503) { log(`przerwane: ${e.message}`); break; }
        // „Już nie czeka” / „zmieniło się” (409 przed zapisem) to zwykły wyścig z człowiekiem albo automatem —
        // bez odkładania. Odrzucenie przez Subiekt (502) i inne — odkładamy, żeby nie walić co 10 min.
        if (status === 409 && !/Subiekt odrzucił/.test(e.message)) continue;
        const o = odlozPoBledzie(odlozone.get(z.id));
        odlozone.set(z.id, o);
        awarie.blad('montaz-auto', `${z.symbol}: ${e.message}${o.do == null ? ' — automat już nie ponowi, zmontuj ręcznie z Zestawień' : ''}`, { zestaw: z.id, proby: o.proby });
      }
    }
    return { kursor: dane.automat.kursor, zmontowane, bledy };
  } finally {
    trwa = false;
  }
}

function start() {
  const t = tryb();
  if (!t) return;
  log(`montaż pominiętych zestawów: ${t === 'zapis' ? 'WŁĄCZONY' : 'podgląd'}, co ${Math.round(INTERWAL_MS / 60000)} min, do ${NA_PRZEBIEG} zestawów na przebieg`);
  const uruchom = () => przetworz().catch((err) => {
    // GT padnięte przy czytaniu planu — bez alarmu za każdym razem; kropka GT i tak to pokazuje.
    log(`przebieg nieudany: ${err.message}`);
  });
  uruchom();
  timer = setInterval(uruchom, INTERWAL_MS);
  if (timer.unref) timer.unref();
}
function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = { przetworz, start, stop, OPERATOR };
