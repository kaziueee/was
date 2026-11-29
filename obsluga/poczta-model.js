'use strict';

// Poczta info@ / zakupy@ (Zenbox, IMAP) — czysta logika: co jest automatem, z jakiego kanału przyszedł mail, do którego
// wątku należy i co zostaje z treści. Bez sieci i SQLite (testy test/obsluga-poczta.test.js). Synchronizacja:
// obsluga/sync-poczta.js. Projekt: docs/obsluga-klienta-allegro.md („Poczta”).
//
// Skąd te reguły — przegląd 30 dni poczty (2026-11-28): ~10 tys. wątków na info@, > 95% automaty (Amazon „Sold, dispatch
// now”, „Nowe zamówienie” ze sklepu, Kaufland, faktury, kurierzy). Ludzkie: Amazon (kupujący przez anonimowe adresy
// @marketplace.amazon.*, ~130/mies.), Kaufland (zgłoszenia), Empik, formularz sklepu („Pytanie klienta:”, w większości
// automatyczne „Błąd synchronizacji allegro” z Fenomu), zwykłe maile (hurt, dostawcy, klienci).
// Allegro (allegromail.pl) obsługuje API Allegro (obsluga/sync-allegro.js) — tu je pomijamy, inaczej byłyby podwójnie.

const NASZA_DOMENA = 'poszukiwaczefrajdy.pl';

const RYNEK_AMAZON = {
  'amazon.de': 'DE', 'amazon.fr': 'FR', 'amazon.it': 'IT', 'amazon.es': 'ES', 'amazon.nl': 'NL', 'amazon.pl': 'PL',
  'amazon.se': 'SE', 'amazon.com.be': 'BE', 'amazon.co.uk': 'UK', 'amazon.com': 'US', 'amazon.ie': 'IE',
};
const JEZYK_RYNKU = { DE: 'niemiecki', FR: 'francuski', IT: 'włoski', ES: 'hiszpański', NL: 'niderlandzki', PL: 'polski', SE: 'szwedzki', BE: 'niderlandzki lub francuski', UK: 'angielski', US: 'angielski', IE: 'angielski' };

// „noreply” w DOWOLNYM miejscu części lokalnej (plnoreply@dhl.com, panel-noreply@…), reszta — od początku adresu.
const NADAWCA_AUTOMAT = /^[^@]*(no[-.]?reply|do-?not-?reply)[^@]*@|^(notifications?|powiadomienia|newsletter|mailer-daemon|postmaster|bounces?|marketing|news)\b/i;

// Kurierzy (próba na info@ 2026-11-29: DPD, InPost, DHL, Poczta Polska, FedEx dawały ~90 „ludzkich” wątków z samymi
// powiadomieniami). W ich domenach automatem jest konkretna lista skrzynek technicznych; konsultanci (kontakt-cc@dpd,
// imię.nazwisko@inpost) zostają ludźmi — z nimi się koresponduje o zgubionych paczkach.
const DOMENY_KURIEROW = /(^|\.)(dpd\.com\.pl|dpd\.pl|paczkomaty\.pl|inpost\.pl|dhl\.com|dhl\.pl|poczta-polska\.pl|fedex\.com|ups\.com|gls-poland\.com|gls-group\.eu|ppl\.cz|packeta\.com|zasilkovna\.cz|orlenpaczka\.pl)$/;
const KURIER_AUTOMAT = /^(kurierdpd\d*|info|informacja|einfo|efaktura[\w.-]*|pldomestic|przesylki[\w.-]*|obsluga\.platnosci|powiadomienia[\w.-]*|tracking[\w.-]*|notification[\w.-]*|plnoreply|pl\.no\.reply)$/;

const adres = (x) => String(x || '').trim().toLowerCase();

// Fenom wysyła temat z encjami HTML wprost („B&#x142;&#x105;d synchronizacji”) — bez dekodowania filtr ich nie łapał
// (próba 2026-11-29: 201 z 221 „pytań” ze sklepu to były te błędy).
function dekodujEncje(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&nbsp;/gi, ' ').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&');
}
const domena = (a) => adres(a).split('@')[1] || '';
const nasz = (a) => domena(a) === NASZA_DOMENA || domena(a).endsWith('.' + NASZA_DOMENA);

function rynekAmazon(dom) {
  const m = dom.match(/(?:^|\.)marketplace\.(amazon\.[a-z.]+)$/);
  return m ? (RYNEK_AMAZON[m[1]] || null) : null;
}

const NR_AMAZON = /\b(\d{3}-\d{7}-\d{7})\b/;

// Mail (same nagłówki: od, do[], temat, naglowki{}) → { kanal, automat, powod, rynek, zamowienie_nr, kierunek }.
//   kanal: amazon | kaufland | empik | emag | sklep | allegro | mail
//   automat: true = nie tworzy wątku (powiadomienie, newsletter, potwierdzenie)
//   kierunek: we (od klienta / świata) | wy (od nas)
function klasyfikuj({ od, do: doListy = [], temat = '', naglowki = {} }) {
  const a = adres(od);
  const d = domena(a);
  const t = dekodujEncje(temat);
  const h = Object.fromEntries(Object.entries(naglowki || {}).map(([k, v]) => [k.toLowerCase(), String(v ?? '')]));
  const wynik = (kanal, automat, powod, extra = {}) => ({ kanal, automat, powod, rynek: null, zamowienie_nr: null, kierunek: nasz(a) ? 'wy' : 'we', ...extra });

  // Od nas
  if (nasz(a)) {
    const doNas = (doListy || []).every((x) => nasz(x));
    if (doNas && /^Pytanie klienta:/i.test(t)) {
      if (/^Pytanie klienta:\s*Błąd (synchronizacji|mapowania)\b.*allegro/i.test(t)) return wynik('sklep', true, 'Fenom: błąd synchronizacji / mapowania Allegro', { kierunek: 'we' });
      return wynik('sklep', false, 'formularz sklepu', { kierunek: 'we' });
    }
    if (doNas && /^Nowe zamówienie\b/i.test(t)) return wynik('mail', true, 'powiadomienie o zamówieniu');
    if (doNas) return wynik('mail', true, 'wewnętrzny');
    const doAmazon = (doListy || []).map(domena).find((x) => rynekAmazon(x));
    if (doAmazon) return wynik('amazon', false, 'odpowiedź do kupującego Amazon', { rynek: rynekAmazon(doAmazon), zamowienie_nr: (t.match(NR_AMAZON) || [])[1] || null });
    if ((doListy || []).some((x) => /allegromail\.pl$/.test(domena(x)))) return wynik('allegro', true, 'Allegro — obsługuje API');
    return wynik('mail', false, 'wysłane przez nas');
  }

  // Allegro — przez API, nie przez pocztę
  if (/(^|\.)allegromail\.pl$|(^|\.)allegro\.(pl|com|cz|sk|hu)$/.test(d)) return wynik('allegro', true, 'Allegro — obsługuje API');

  // Amazon: kupujący piszą z anonimowych adresów @marketplace.amazon.<rynek>; reszta Amazona to powiadomienia
  const rA = rynekAmazon(d);
  if (rA) return wynik('amazon', false, 'kupujący Amazon', { rynek: rA, zamowienie_nr: (t.match(NR_AMAZON) || [])[1] || null });
  if (/(^|\.)amazon\.[a-z.]+$/.test(d) || /(^|\.)amazonses\.com$/.test(d)) return wynik('amazon', true, 'powiadomienie Amazon');

  // Kaufland: klient odpisuje z adresu-przekaźnika <losowy>@kaufland-marketplace.com; seller@/noreply@ to powiadomienia
  if (/(^|\.)kaufland-marketplace\.com$/.test(d)) {
    if (/^(seller|noreply|no-reply)@/.test(a) || /^info\./.test(d)) return wynik('kaufland', true, 'powiadomienie Kaufland (zgłoszenia — przez API)');
    return wynik('kaufland', false, 'klient Kaufland', { zamowienie_nr: (t.match(/\bOrder\s+([A-Z0-9]{5,})\b/i) || [])[1] || null });
  }
  // Empik: „Otrzymałeś wiadomość na temat zamówienia …” — treść klienta jest w mailu, odpowiada się w panelu Empik
  if (/(^|\.)empik\.com$/.test(d)) {
    if (/wiadomo/i.test(t)) return wynik('empik', false, 'wiadomość klienta Empik', { zamowienie_nr: (t.match(/\b(\d{10,})\b/) || [])[1] || null });
    return wynik('empik', true, 'powiadomienie Empik');
  }
  if (/(^|\.)emag\.(ro|bg|hu|pl)$/.test(d)) return wynik('emag', true, 'powiadomienie eMAG');
  // Media Expert (Mirakl, jak Empik): klient pisze przez reply+…@marketplace.mediaexpert.pl
  if (/(^|\.)mediaexpert\.pl$/.test(d)) {
    if (/^reply\+/.test(a) || /wiadomo/i.test(t)) return wynik('mediaexpert', false, 'wiadomość klienta Media Expert', { zamowienie_nr: (t.match(/zamówienia\s+([\w-]+)/i) || [])[1] || null });
    return wynik('mediaexpert', true, 'powiadomienie Media Expert');
  }

  // Ogólne automaty: nagłówki list/auto-odpowiedzi i typowe adresy techniczne
  if (h['auto-submitted'] && !/^no$/i.test(h['auto-submitted'])) return wynik('mail', true, 'Auto-Submitted');
  if (/^(bulk|list|junk)$/i.test(h.precedence || '')) return wynik('mail', true, 'Precedence: ' + h.precedence);
  if (h['list-unsubscribe'] || h['list-id']) return wynik('mail', true, 'lista mailingowa');
  if (NADAWCA_AUTOMAT.test(a)) return wynik('mail', true, 'adres techniczny');
  if (DOMENY_KURIEROW.test(d) && KURIER_AUTOMAT.test(a.split('@')[0])) return wynik('mail', true, 'powiadomienie kuriera');

  return wynik('mail', false, 'zwykły mail');
}

// Klucz wątku dla kanałów, w których nagłówki odpowiedzi bywają gubione. Zwykłe maile — po References (sync).
function kluczKanalu(k, { od, do: doListy = [], tekst = '' }) {
  if (k.kanal === 'amazon') {
    // Anonimowy adres kupującego jest stały dla pary kupujący–sprzedawca; dzielimy jeszcze po zamówieniu.
    const kupujacy = k.kierunek === 'wy' ? (doListy || []).find((x) => rynekAmazon(domena(x))) : od;
    return `amazon:${adres(kupujacy)}${k.zamowienie_nr ? ':' + k.zamowienie_nr : ''}`;
  }
  if (k.kanal === 'kaufland' && k.zamowienie_nr) return `kaufland:${k.zamowienie_nr}`;
  if ((k.kanal === 'empik' || k.kanal === 'mediaexpert') && k.zamowienie_nr) return `${k.kanal}:${k.zamowienie_nr}`;
  if (k.kanal === 'sklep') {
    const email = (String(tekst).match(/Email:\s*([^\s<>]+@[^\s<>]+)/i) || [])[1];
    return email ? `sklep:${adres(email)}` : null;
  }
  return null;
}

// Adres klienta w wątku (pokazywany pracownikowi, NIE wysyłany do AI).
function adresKlienta(k, { od, do: doListy = [], tekst = '' }) {
  if (k.kanal === 'sklep') return adres((String(tekst).match(/Email:\s*([^\s<>]+@[^\s<>]+)/i) || [])[1] || '') || null;
  if (k.kierunek === 'wy') return adres((doListy || []).find((x) => !nasz(x)) || '') || null;
  return adres(od) || null;
}

// Treść do pokazania i do AI: bez cytowanych poprzednich wiadomości (to już mamy osobno w wątku) i bez stopek.
function oczyscTresc(tekst) {
  const linie = String(tekst || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (const l of linie) {
    if (/^\s*(W dniu|Dnia|On|Am|Le|El|Il|Op|Dne|Dňa)\b.{0,200}(napisał|pisze|wrote|schrieb|a écrit|escribió|ha scritto|schreef|napsal|napísal|írta)/i.test(l)) break;
    if (/^-{2,}\s*(Original Message|Wiadomość oryginalna|Ursprüngliche Nachricht|Treść przekazanej wiadomości)/i.test(l)) break;
    if (/^\s*(From|Od|Von|De):\s.+/.test(l) && out.length > 2) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Mail w samym HTML (InPost, Poczta Polska, część klientów): mailparser nie zawsze daje `text` — zdejmujemy znaczniki.
function htmlNaTekst(html) {
  return String(html || '')
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>(?!\n)/gi, '\n').replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Formularz sklepu (Fenom): z szablonu „Witaj! … Treść zapytania: <pytanie> Pozostałe informacje: Email/Telefon …
// Niech frajda…” zostaje samo pytanie. E-mail i telefon klienta nie trafiają do treści (ani do AI) — adres jest
// w wątku jako rozmówca.
function trescFormularza(tekst) {
  const t = String(tekst || '').replace(/\r\n/g, '\n');
  const m = t.match(/Treść zapytania:\s*([\s\S]*?)(?:\n\s*Pozostałe informacje:|$)/i);
  const tresc = (m ? m[1] : t).split('\n').filter((l) => !/^\s*(Email|E-mail|Telefon kontaktowy|Telefon)\s*:/i.test(l)).join('\n');
  return tresc.replace(/\n{3,}/g, '\n\n').trim();
}

// Wiersz `watki` dla wątku pocztowego (te same kolumny co Allegro + kanal/rynek/temat).
function watekPoczty(id, { konto, kanal, rynek, temat, klient, zamowienie_nr, czas }) {
  return {
    id, konto, typ: 'EMAIL', podtyp: null, status: 'OPEN', przeczytany: null, utworzony: czas, ostatnia: czas,
    rozmowca_login: klient, rozmowca_rola: 'BUYER', zamowienie_id: zamowienie_nr || null, kanal, rynek: rynek || null, temat: temat || null,
  };
}

const KANAL_NAZWA = { amazon: 'Amazon', kaufland: 'Kaufland', empik: 'Empik', mediaexpert: 'Media Expert', emag: 'eMAG', sklep: 'sklep', mail: 'e-mail', allegro: 'Allegro' };

module.exports = { NASZA_DOMENA, JEZYK_RYNKU, KANAL_NAZWA, klasyfikuj, kluczKanalu, adresKlienta, oczyscTresc, trescFormularza, htmlNaTekst, dekodujEncje, watekPoczty, rynekAmazon, nasz };
