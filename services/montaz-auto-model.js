'use strict';

// Czysta logika automatycznego montażu zestawów pominiętych przez automat kompletacji (services/montaz-auto.js).
// Bez SQLite, GT i mostu — testy w test/montaz-auto-model.test.js.

const { pominieteDoMontazu } = require('./zestawy-model');

// Po nieudanym montażu zestaw czeka coraz dłużej; po ostatnim progu job go zostawia (do restartu albo do
// ręcznego „Zmontuj z K4”). Odrzucenie przez Subiekt rzadko mija samo, a każda próba to para RW/PW w Sferze,
// która blokuje MM z Zebr na czas wywołania.
const ODLOZENIA_MIN = [10, 60];

// plan — wynik planMontazu (kolejność: najstarsze ZK najpierw); odlozone — Map(id → { proby, do });
// → [{ id, symbol, ilosc }] do zmontowania w tym przebiegu, najwyżej `limit` zestawów.
function wybierzDoMontazu(plan, { odlozone = new Map(), teraz = Date.now(), limit = 5 } = {}) {
  const wynik = [];
  for (const p of plan || []) {
    if (wynik.length >= limit) break;
    const ilosc = pominieteDoMontazu(p);
    if (ilosc <= 0) continue;
    const o = odlozone.get(p.id);
    if (o && (o.do == null || teraz < o.do)) continue;
    wynik.push({ id: p.id, symbol: p.symbol, ilosc });
  }
  return wynik;
}

// Zapis nieudanej próby → nowy wpis odłożenia ({ proby, do }); do = null = już nie próbujemy.
function odlozPoBledzie(poprzedni, teraz = Date.now()) {
  const proby = ((poprzedni && poprzedni.proby) || 0) + 1;
  const min = ODLOZENIA_MIN[proby - 1];
  return { proby, do: min == null ? null : teraz + min * 60 * 1000 };
}

module.exports = { wybierzDoMontazu, odlozPoBledzie, ODLOZENIA_MIN };
