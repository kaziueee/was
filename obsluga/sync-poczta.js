'use strict';
if (require.main === module) require('../config/env');

// Synchronizacja poczty info@ / zakupy@ (Zenbox, IMAP) → db/obsluga.db (te same `watki` / `wiadomosci` co Allegro,
// z kolumną `kanal`). TYLKO ODCZYT: skrzynki otwierane w trybie read-only (EXAMINE) — nic nie zostaje oznaczone jako
// przeczytane, przeniesione ani skasowane; przekierowanie do Gmaila i Thunderbird pracownicy działają jak dotąd.
// Projekt: docs/obsluga-klienta-allegro.md („Poczta”). Czysta logika: obsluga/poczta-model.js.
//
// Konfiguracja (.env → `node scripts/sekrety.js zaszyfruj` przenosi *_PASS do .env.dpapi):
//   OBSLUGA_IMAP_HOST, OBSLUGA_IMAP_PORT (993)
//   OBSLUGA_MAIL_INFO_USER / _PASS, OBSLUGA_MAIL_ZAKUPY_USER / _PASS
//   OBSLUGA_POCZTA_DNI_START (30) — pierwszy raz tyle dni wstecz
//
// Przebieg na skrzynkę: INBOX i „Wysłane” (special-use \Sent) → nowe UID-y od ostatniego razu → najpierw SAME nagłówki
// (koperta + kilka nagłówków list/auto-odpowiedzi), klasyfikacja; pełną treść ściągamy tylko dla maili od ludzi
// (na info@ ~97% to automaty — Amazon, kurierzy, faktury; bez tego pierwszy przebieg ciągnąłby gigabajty HTML-a).

const crypto = require('crypto');
const { db, stan, zapisz } = require('./db');
const p = require('./poczta-model');
const { stanRozmowy } = require('./model');

const SKRZYNKI = ['INFO', 'ZAKUPY'];
// Pierwsze pobranie: 30 dni. Na info@ to ~50 tys. maili (próba 2026-11-29: ~24 tys. w 14 dni, 80% powiadomienia
// Allegro), więc nadrabianie idzie po KOPERT_NA_FOLDER na przebieg — osobno dla każdego folderu, żeby info@ INBOX
// nie zjadał budżetu zakupy@ i „Wysłanych”.
const DNI_START = Number(process.env.OBSLUGA_POCZTA_DNI_START) || 30;
const KOPERT_NA_FOLDER = 10000;          // ~3000 kopert czyta się w ~2 s (próba na SRV)
const MAX_ZRODLA = 2_000_000;             // bajtów pełnej wiadomości (duże załączniki ucinamy — treść jest na początku)
const NAGLOWKI = ['list-unsubscribe', 'list-id', 'auto-submitted', 'precedence', 'references'];

const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 24);
const idWiadomosci = (messageId, zapas) => 'mail:' + hash(messageId || zapas);

function konfiguracja() {
  const host = process.env.OBSLUGA_IMAP_HOST;
  if (!host) return null;
  const port = Number(process.env.OBSLUGA_IMAP_PORT) || 993;
  const skrzynki = SKRZYNKI.map((k) => ({ klucz: k, user: process.env[`OBSLUGA_MAIL_${k}_USER`], pass: process.env[`OBSLUGA_MAIL_${k}_PASS`] }))
    .filter((s) => s.user && s.pass);
  return skrzynki.length ? { host, port, skrzynki } : null;
}

// Surowe nagłówki (Buffer) → { nazwa: wartość } dla kilku, o które prosiliśmy.
function naglowkiZBufora(buf) {
  const wynik = {};
  const tekst = String(buf || '').replace(/\r?\n[ \t]+/g, ' ');
  for (const l of tekst.split(/\r?\n/)) {
    const m = l.match(/^([A-Za-z-]+):\s*(.*)$/);
    if (m) wynik[m[1].toLowerCase()] = m[2];
  }
  return wynik;
}

const adresy = (lista) => (lista || []).map((a) => a?.address).filter(Boolean);

// Junk też: filtr spamu Zenboxa wrzuca tam prawdziwe wiadomości kupujących (pomiar 2026-11-29: 7 z Amazona w 45 dni,
// m.in. „Frage von Amazon-Kunde …”, „Enquiry from Amazon customer …”). Z Junk bierzemy wyłącznie kanały platform
// i formularz sklepu — zwykły spam (kanał „mail”) zostaje tam, gdzie jest, i nie kosztuje triażu AI.
const KANALY_Z_JUNK = new Set(['amazon', 'kaufland', 'empik', 'mediaexpert', 'sklep']);

async function folderySkrzynki(client) {
  const lista = await client.list();
  const wyslane = lista.find((f) => f.specialUse === '\\Sent');
  const junk = lista.find((f) => f.specialUse === '\\Junk');
  return [{ path: 'INBOX' }, ...(wyslane ? [{ path: wyslane.path }] : []), ...(junk ? [{ path: junk.path, tylkoPlatformy: true }] : [])];
}

async function synchronizujFolder(client, skrzynka, folder, { log, budzet = { kopert: KOPERT_NA_FOLDER }, tylkoPlatformy = false }) {
  const lock = await client.getMailboxLock(folder, { readOnly: true, description: 'obsluga-sync' });
  const w = { folder, kopert: 0, automatow: 0, pominietych_allegro: 0, wiadomosci: 0, bledy: 0 };
  try {
    const mb = client.mailbox;
    const klucz = `poczta_${skrzynka.klucz}_${folder}`;
    const zapisany = JSON.parse(stan.get(klucz) || 'null');
    const uidValidity = String(mb.uidValidity);
    let uidy;
    if (zapisany && zapisany.uidValidity === uidValidity) {
      if (mb.uidNext && mb.uidNext - 1 <= zapisany.ostatniUid) return w;          // nic nowego
      uidy = (await client.search({ uid: `${zapisany.ostatniUid + 1}:*` }, { uid: true })) || [];
      uidy = uidy.filter((u) => u > zapisany.ostatniUid);
    } else {
      uidy = (await client.search({ since: new Date(Date.now() - DNI_START * 86400e3) }, { uid: true })) || [];
    }
    uidy.sort((a, b) => a - b);
    uidy = uidy.slice(0, budzet.kopert);
    if (!uidy.length) return w;

    const ludzkie = [];
    let ostatniUid = zapisany && zapisany.uidValidity === uidValidity ? zapisany.ostatniUid : 0;
    // Paczkami po 1000 UID-ów: długa lista numerów w jednym FETCH serwer Zenboxa odrzuca („Command failed”, próba
    // 2026-11-29 przy 10 tys.).
    const paczki = [];
    for (let i = 0; i < uidy.length; i += 1000) paczki.push(uidy.slice(i, i + 1000));
    for (const paczka of paczki) for await (const msg of client.fetch(paczka.join(','), { uid: true, envelope: true, size: true, headers: NAGLOWKI }, { uid: true })) {
      if (!Number.isInteger(msg?.uid)) continue;          // odpowiedź serwera bez UID (np. niezamówiona zmiana flag) — nie nasza wiadomość
      w.kopert++; budzet.kopert--;
      ostatniUid = Math.max(ostatniUid, msg.uid);
      const e = msg.envelope || {};
      const naglowki = naglowkiZBufora(msg.headers);
      const od = adresy(e.from)[0] || '';
      const doL = [...adresy(e.to), ...adresy(e.cc)];
      const k = p.klasyfikuj({ od, do: doL, temat: e.subject || '', naglowki });
      if (k.kanal === 'allegro') { w.pominietych_allegro++; continue; }
      if (k.automat) { w.automatow++; continue; }
      if (tylkoPlatformy && !KANALY_Z_JUNK.has(k.kanal)) { w.automatow++; continue; }
      ludzkie.push({ uid: msg.uid, size: msg.size, e, od, doL, k, references: naglowki.references || '' });
    }

    const { simpleParser } = require('mailparser');
    for (const m of ludzkie) {
      try {
        const id = idWiadomosci(m.e.messageId, `${skrzynka.klucz}:${folder}:${m.uid}`);
        if (db.prepare('SELECT 1 FROM wiadomosci WHERE id = ?').get(id)) continue;      // ten sam mail w drugiej skrzynce / folderze
        const pelna = await client.fetchOne(String(m.uid), { source: { maxLength: MAX_ZRODLA } }, { uid: true });
        const parsed = pelna?.source ? await simpleParser(pelna.source, { skipImageLinks: true, skipTextToHtml: true }) : null;
        const surowy = (parsed?.text && parsed.text.trim()) ? parsed.text : p.htmlNaTekst(parsed?.html || '');
        const czysty = m.k.kanal === 'sklep' ? p.trescFormularza(surowy) : p.oczyscTresc(surowy);
        const tekst = czysty.slice(0, 8000) || (m.size > MAX_ZRODLA ? '(duża wiadomość — otwórz w poczcie)' : '');
        const zal = (parsed?.attachments || []).filter((a) => a.contentDisposition === 'attachment' || a.filename)
          .map((a) => ({ id: null, nazwa: a.filename || 'załącznik', typ: a.contentType || null, rozmiar: a.size ?? null }));
        const czas = new Date(m.e.date || Date.now()).toISOString();
        const daneMaila = { od: m.od, do: m.doL, tekst: surowy };
        const watekId = ustalWatek(m, daneMaila);
        const klient = p.adresKlienta(m.k, daneMaila);
        if (!db.prepare('SELECT 1 FROM watki WHERE id = ?').get(watekId)) {
          zapisz('watki', p.watekPoczty(watekId, { konto: skrzynka.klucz, kanal: m.k.kanal, rynek: m.k.rynek, temat: p.dekodujEncje(m.e.subject).slice(0, 300),
            klient, zamowienie_nr: m.k.zamowienie_nr, czas }));
        }
        zapisz('wiadomosci', {
          id, watek_id: watekId, konto: skrzynka.klucz, czas, typ: 'EMAIL', status: null,
          autor_login: m.od, autor_rola: m.k.kierunek === 'wy' ? 'SELLER' : 'BUYER',
          tekst, temat: p.dekodujEncje(m.e.subject).slice(0, 300), oferta_id: null, zamowienie_id: m.k.zamowienie_nr || null,
          zalaczniki: JSON.stringify(zal), ma_dodatkowe: 0,
        });
        // indeks Message-ID → wątek (odpowiedzi szukają wątku po In-Reply-To / References)
        if (m.e.messageId) stan.set(`msgid_${hash(m.e.messageId)}`, watekId);
        przeliczWatek(watekId);
        w.wiadomosci++;
      } catch (e) {
        w.bledy++;
        log(`[obsluga] poczta ${skrzynka.klucz}/${folder} uid ${m.uid}: ${e.message}`);
      }
    }
    stan.set(klucz, JSON.stringify({ uidValidity, ostatniUid }));
  } finally {
    lock.release();
  }
  return w;
}

// Wątek: (1) stały klucz kanału (Amazon — adres kupującego + zamówienie, Kaufland/Empik — zamówienie, sklep — e-mail
// klienta), (2) odpowiedź na znany mail (In-Reply-To / References), (3) nowy wątek od tego maila.
function ustalWatek(m, daneMaila) {
  const kk = p.kluczKanalu(m.k, daneMaila);
  if (kk) return 'mail:' + hash(kk);
  const odwolania = [m.e.inReplyTo, ...String(m.references || '').split(/\s+/)].filter(Boolean);
  for (const ref of odwolania.reverse()) {
    const w = stan.get(`msgid_${hash(ref)}`);
    if (w) return w;
  }
  return 'mail:' + hash(m.e.messageId || `${m.od}|${m.e.subject}|${m.e.date}`);
}

function przeliczWatek(id) {
  const wiad = db.prepare('SELECT czas, autor_rola FROM wiadomosci WHERE watek_id = ?').all(id);
  const s = stanRozmowy(wiad, {});
  const ostatnia = wiad.map((x) => x.czas).sort().pop() || null;
  db.prepare(`UPDATE watki SET czeka = ?, ostatni_autor = ?, ostatnia_od_klienta = ?, ostatnia = COALESCE(?, ostatnia),
    wiadomosci_pobrano = ? WHERE id = ?`).run(s.czeka, s.ostatni_autor, s.ostatnia_od_klienta, ostatnia, new Date().toISOString(), id);
}

async function synchronizujPoczte({ log = console.error } = {}) {
  const k = konfiguracja();
  if (!k) return [];
  // Wątki Media Expert sprzed wydzielenia kanału (2026-11-29) były zapisane jako „mail” — przepinamy (idempotentne).
  db.prepare("UPDATE watki SET kanal = 'mediaexpert' WHERE kanal = 'mail' AND rozmowca_login LIKE '%@marketplace.mediaexpert.pl'").run();
  const { ImapFlow } = require('imapflow');
  const wynik = [];
  for (const s of k.skrzynki) {
    const client = new ImapFlow({ host: k.host, port: k.port, secure: k.port === 993, auth: { user: s.user, pass: s.pass }, logger: false });
    const w = { skrzynka: s.klucz, foldery: [] };
    try {
      await client.connect();
      for (const f of await folderySkrzynki(client)) {
        w.foldery.push(await synchronizujFolder(client, s, f.path, { log, budzet: { kopert: KOPERT_NA_FOLDER }, tylkoPlatformy: !!f.tylkoPlatformy }));
      }
    } catch (e) {
      w.blad = e.message;
      log(`[obsluga] poczta ${s.klucz}: ${e.message}`);
    } finally {
      try { await client.logout(); } catch { /* połączenie już zamknięte */ }
    }
    wynik.push(w);
  }
  // Zamówienia Amazon do wątków (SP-API, tylko odczyt, bez adresu kupującego).
  try {
    const a = await require('./amazon-zamowienia').odswiezZamowieniaAmazon({ log });
    wynik.push({ skrzynka: 'AMAZON-zamowienia', ...a });
  } catch (e) { log(`[obsluga] Amazon zamówienia: ${e.message}`); }
  // Triaż AI nowych wątków (spam / oferty / powiadomienia → „Odfiltrowane”). Tylko etykieta w bazie.
  try {
    const t = await require('./triaz').triazPoczty({ log });
    wynik.push({ skrzynka: 'TRIAZ', ...t });
  } catch (e) { log(`[obsluga] triaż: ${e.message}`); }
  stan.set('poczta_ostatni', JSON.stringify({ czas: new Date().toISOString(), wynik }));
  return wynik;
}

module.exports = { synchronizujPoczte, konfiguracja, naglowkiZBufora, _synchronizujFolder: synchronizujFolder, _folderySkrzynki: folderySkrzynki, KANALY_Z_JUNK };

if (require.main === module) {
  synchronizujPoczte().then((w) => console.log(JSON.stringify(w, null, 1))).catch((e) => { console.error(e); process.exitCode = 1; });
}
