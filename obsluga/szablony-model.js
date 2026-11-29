'use strict';

// Szablony powiadomień platform (Amazon, Kaufland, Empik, Media Expert) → sama treść od klienta + lista produktów.
// Czyste funkcje (testy test/obsluga-szablony.test.js). Stosowane PRZY ODCZYCIE (routes/obsluga.js, triaż) — w bazie
// zostaje pełny mail, więc zmiana reguły działa wstecz i nic nie ginie.
//
// Kształty z produkcji 2026-11-29:
// - Amazon (każdy rynek, język rynku): „You have received a message.” / „# <nr zamówienia>:” / „1 / <tytuł> [ASIN: …]”,
//   potem treść między „------------- Message: -------------” a „------------- End message -------------”
//   (FR „Fin du message”, ES „Finalizar mensaje”, NL „Einde van bericht”, PL „Koniec wiadomości”…), dalej ankieta,
//   „Resolve Case”, „Report questionable activity” z linkami Seller Central, stopka prawna z <br />, „SPC-EUAmazon-…”.
// - Kaufland: nagłówek „Message from the buyer…”, opcjonalnie tłumaczenie Kauflanda + „Original E-mail”, potem
//   „*Privacy Notice…” i stopka spółki. Bierzemy oryginał (tłumaczymy sami), encje HTML dekodujemy.
// - Empik / Media Expert (Mirakl): „Dzień dobry Poszukiwacze Frajdy, … Szczegóły zamówienia … Nazwa produktu: …”,
//   „Temat: …”, treść, potem „Pamiętaj, że … odpowiedzi …” i stopka. Media Expert wkleja w treść obrazki „[https://…]”.

const dekoduj = (s) => String(s || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&nbsp;/gi, ' ').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&');

const sprzataj = (s) => String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// „------------- Message:  -------------” (z dwukropkiem = początek) / „------------- End message -------------” (koniec).
const ZNACZNIK = /^\s*-{5,}\s*([^-\n]{2,40}?)\s*-{5,}\s*$/;
// Wszystko od tych linii w dół to szablon Amazona (gdy znaczników brak, np. wiadomość od obsługi Amazona).
const AMAZON_STOP = /(sellercentral\.amazon\.|^\s*-{20,}\s*$|^\s*(Copyright|Droits d'auteur|Derechos de autor|Auteursrecht|Prawa autorskie|Urheberrecht)\s+\d{4}\s+Amazon|^\s*SPC-EUAmazon-)/i;
const AMAZON_GORA = /^\s*(You have received a message|Sie haben eine Nachricht erhalten|Vous avez re[çc]u un message|Ha recibido un mensaje|Hai ricevuto un messaggio|Je hebt een bericht ontvangen|Otrzymano wiadomo[śs][ćc]|Du har f[åa]tt ett meddelande|U hebt een bericht ontvangen)\.?\s*$/i;

function amazon(tekst) {
  const linie = String(tekst || '').replace(/\r\n/g, '\n').split('\n');
  const produkty = [];
  for (const l of linie) {
    const m = l.match(/^\s*\d+\s*\/\s*(.+?)\s*(\[ASIN:\s*([A-Z0-9]{10})\])?\s*$/);
    if (m && m[2]) produkty.push(m[1].trim());
  }
  const pocz = linie.findIndex((l) => { const m = l.match(ZNACZNIK); return m && /:$/.test(m[1]); });
  if (pocz >= 0) {
    const kon = linie.findIndex((l, i) => i > pocz && ZNACZNIK.test(l));
    const srodek = linie.slice(pocz + 1, kon > pocz ? kon : undefined);
    const stop = srodek.findIndex((l) => AMAZON_STOP.test(l));
    return { tekst: sprzataj((stop >= 0 ? srodek.slice(0, stop) : srodek).join('\n')), produkty };
  }
  // Bez znaczników: zdejmujemy nagłówek („You have received…”, „# nr:”, pozycje) i wszystko od pierwszego linku Seller Central.
  const out = [];
  for (const l of linie) {
    if (AMAZON_STOP.test(l) || /^\s*(Was this email helpful|Cet e-mail a-t-il|War diese E-Mail|¿Te pareció útil|Questa e-mail è stata utile|Was deze e-mail nuttig|Czy ten e-mail był pomocny)/i.test(l)) break;
    if (AMAZON_GORA.test(l) || /^\s*#\s*[\d-]{10,}:?\s*$/.test(l) || /\[ASIN:\s*[A-Z0-9]{10}\]\s*$/.test(l)) continue;
    out.push(l);
  }
  return { tekst: sprzataj(out.join('\n')), produkty };
}

function kaufland(tekst) {
  const t = dekoduj(String(tekst || '').replace(/\r\n/g, '\n'));
  const koniec = (s) => s.split(/\n\s*\*?\s*(Privacy Notice|Datenschutzhinweis)|\n-{10,}\s*\n/i)[0];
  const oryg = t.match(/\n-{3}\s*\n\s*(Original E-mail|Original-E-Mail|Ursprüngliche E-Mail)\s*\n-{3}\s*\n([\s\S]*)/i);
  if (oryg) return { tekst: sprzataj(koniec(oryg[2])), produkty: [] };
  const po = t.match(/(Message from the buyer[^\n]*|Nachricht (des|vom) Käufer[^\n]*)\n([\s\S]*)/i);
  if (!po) return { tekst: sprzataj(t), produkty: [] };
  return { tekst: sprzataj(koniec(po[3]).replace(/^\s*-{3}\s*\n/, '')), produkty: [] };
}

function mirakl(tekst) {
  const t = String(tekst || '').replace(/\r\n/g, '\n');
  const produkty = [];
  const linie = t.split('\n');
  for (let i = 0; i < linie.length; i++) {
    const m = linie[i].match(/^\s*Nazwa (produktu|przedmiotu):\s*(.+)$/i);
    if (!m) continue;
    let nazwa = m[2].trim();
    // Media Expert łamie długą nazwę na kilka linii — dokładamy kolejne, aż do następnego „Klucz: wartość”.
    while (i + 1 < linie.length && linie[i + 1].trim() && !/^\s*[A-ZŁŚŻ][\wąćęłńóśźż ]{2,30}:\s/.test(linie[i + 1])) nazwa += ' ' + linie[++i].trim();
    produkty.push(nazwa);
  }
  const temat = t.match(/^\s*Temat:\s*(.+)$/im);
  let tresc = temat ? t.slice(temat.index + temat[0].length) : t;
  tresc = tresc.split(/\n\s*-{3,}\s*\n\s*\n?\s*Pamiętaj, że|\n\s*Pamiętaj, że (Twoje )?odpowiedzi|\n\s*Jeżeli chcesz dowiedzieć się, jak przetwarzamy|\n\s*TERG Spółka Akcyjna|\n\s*Empik S\.A\. ul\./i)[0];
  tresc = tresc.split('\n')
    .filter((l) => !/^\s*\[https?:\/\/[^\]]+\]\s*\.?\s*$/.test(l) && !/^\s*[.\s]+$/.test(l))
    .join('\n');
  const naglowek = temat ? `Temat: ${temat[1].trim()}\n\n` : '';
  return { tekst: sprzataj(naglowek + tresc), produkty };
}

const CZYSCICIELE = { amazon, kaufland, empik: mirakl, mediaexpert: mirakl };

// Czysta treść wiadomości do pokazania i do AI. Nieznany kanał albo pusty wynik = tekst bez zmian (lepiej śmietnik
// niż zgubiona wiadomość).
function trescPlatformy(kanal, tekst) {
  const f = CZYSCICIELE[kanal];
  if (!f || !tekst) return { tekst: tekst || '', produkty: [] };
  try {
    const w = f(tekst);
    return w.tekst ? w : { tekst, produkty: w.produkty || [] };
  } catch {
    return { tekst, produkty: [] };
  }
}

module.exports = { trescPlatformy };
