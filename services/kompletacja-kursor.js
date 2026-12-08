'use strict';

// Kursor „Automatycznej Kompletacji” (Kompletacja.exe dbsoft, zadanie „Montowanie ZK” co 5 min na SRV).
//
// Automat bierze ZK o dok_Id > ZKId z zk.cfg, ORDER BY dok_Id, i po przebiegu przesuwa kursor — ZK pominięte
// z braku składników nie wraca do niego nigdy. Plik zapisuje pod KONIEC przebiegu (SRV 08.12: start zadania
// 14:19:19, zapis zk.cfg 14:19:37), więc ZK ≤ kursor automat ma już za sobą: zmontował albo pominął.
// To pewniejszy sygnał niż „ostatnie RW/PW automatu” — gdy automat od dawna nic nie zmontował, tamta
// heurystyka uznawała każde nowsze ZK za „jeszcze niewidziane”, choć dawno je pominął.
//
// Plik istnieje tylko na SRV; gdzie indziej (Mac, testowy) → null i wołający schodzi na heurystykę.

const fs = require('fs');

const SCIEZKA = process.env.WMS_KOMPLETACJA_ZK_CFG
  || 'C:\\ProgramData\\dbsoft\\Kompletacja dla Subiekt GT\\zk.cfg';

// Treść pliku → dok_Id kursora albo null. Dziś ASCII „ZKId=7163231\r\n”; UTF-16 obsłużone na wszelki wypadek
// (drugi plik programu, kompletacja.cfg, jest w UTF-16).
function parsujKursor(bufor) {
  if (bufor == null) return null;
  const b = Buffer.isBuffer(bufor) ? bufor : Buffer.from(String(bufor));
  const tekst = b.includes(0) ? b.toString('utf16le') : b.toString('utf8');
  const m = /ZKId\s*=\s*(\d+)/i.exec(tekst);
  const kursor = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(kursor) && kursor > 0 ? kursor : null;
}

// → { kursor, zapisany: Date } albo null (brak pliku / nieczytelny).
async function czytajKursor(sciezka = SCIEZKA) {
  try {
    const [bufor, st] = await Promise.all([fs.promises.readFile(sciezka), fs.promises.stat(sciezka)]);
    const kursor = parsujKursor(bufor);
    return kursor ? { kursor, zapisany: st.mtime } : null;
  } catch {
    return null;
  }
}

// Czy na kursorze można oprzeć automatyczny montaż pominiętych ZK: tylko kursor z zk.cfg (heurystyka
// „ostatni dokument automatu” bywa nieaktualna) i zapisany co najmniej `ciszaMs` temu — gdyby automat
// jednak pisał kursor na początku przebiegu, nie wchodzimy mu w trwający przebieg (trwa ~20 s).
function kursorPewny(automat, teraz = Date.now(), ciszaMs = 60 * 1000) {
  if (!automat || automat.zrodlo !== 'zk.cfg' || !(automat.kursor > 0) || !automat.zapisany) return false;
  const zapisany = new Date(automat.zapisany).getTime();
  return Number.isFinite(zapisany) && teraz - zapisany >= ciszaMs;
}

module.exports = { parsujKursor, czytajKursor, kursorPewny, SCIEZKA };
