'use strict';

// Zamówienia Sellasist → numer listu przewozowego, przewoźnik, numer faktury FS dla wątków obsługi (Amazon, Kaufland,
// Empik, Media Expert, sklep). Czysta logika (testy test/obsluga-sellasist.test.js); pobieranie: obsluga/sellasist-zamowienia.js.
//
// Sonda 2026-11-29 (GET /api/v1/orders/{id}): `tracking_number` (np. DHL DE Connect „JJD…”, 27 znaków),
// `document_number` („FS 135891/K4/2026”), `shipment.name` (metoda wysyłki), `status.name`, `external_data.external_id`
// + `external_type` (numer i platforma zamówienia — amazon, kaufland, …). Lista /orders NIE ma external_data i API
// ignoruje filtry po numerze zewnętrznym — stąd własny indeks. Adresów, nazwisk, e-maili i telefonów NIE zapisujemy.
// PDF faktury: Dropbox na SRV, `Faktury\parsed\<id>_FS_<nr>_K4_<rok>.pdf` (numer z document_number).

function wierszSellasist(d) {
  if (!d?.id) return null;
  const ext = d.external_data || {};
  return {
    id: Number(d.id),
    zewn_id: ext.external_id ? String(ext.external_id) : null,
    zewn_typ: ext.external_type ? String(ext.external_type).toLowerCase() : (d.source ? String(d.source).toLowerCase() : null),
    status: d.status?.name || null,
    przewoznik: d.shipment?.name || null,
    numer_listu: d.tracking_number ? String(d.tracking_number).trim() || null : null,
    faktura: d.document_number ? String(d.document_number).trim() || null : null,
    data: d.date || null,
  };
}

// Numer zamówienia z wątku (Amazon „028-…”, Empik „40102437431933”, Media Expert „18362773729-A”, Kaufland „MZ64C4B”)
// ↔ external_id w Sellasist. Platformy Mirakl dokładają do numeru sufiks „-A”, więc porównujemy też bez niego.
const rdzen = (s) => String(s || '').trim().toUpperCase().replace(/-[A-Z]$/, '');
function pasujeNumer(nrWatku, zewnId) {
  if (!nrWatku || !zewnId) return false;
  const a = rdzen(nrWatku), b = rdzen(zewnId);
  return a === b || b.startsWith(a + '-') || a.startsWith(b + '-');
}

// Link do śledzenia u przewoźnika (tylko tam, gdzie znamy pewny adres; inaczej null — sam numer).
function linkSledzenia(przewoznik, numer) {
  if (!numer) return null;
  const p = String(przewoznik || '').toLowerCase();
  const n = encodeURIComponent(numer);
  if (/dhl/.test(p) || /^JJD/i.test(numer)) return `https://www.dhl.com/global-en/home/tracking/tracking-parcel.html?submit=1&tracking-id=${n}`;
  if (/dpd/.test(p)) return `https://tracktrace.dpd.com.pl/parcelDetails?typ=1&p1=${n}`;
  if (/inpost|paczkomat/.test(p)) return `https://inpost.pl/sledzenie-przesylek?number=${n}`;
  return null;
}

// „FS 135891/K4/2026” → końcówka nazwy pliku „_FS_135891_K4_2026.pdf” (albo null, gdy numer ma inny kształt —
// nigdy nie budujemy ścieżki z niezweryfikowanego tekstu).
function koncowkaPlikuFaktury(numer) {
  const m = String(numer || '').trim().match(/^(FS|FK|KFS|PA)\s+(\d{1,9})\/([A-Z0-9]{1,6})\/(\d{4})$/i);
  if (!m) return null;
  return `_${m[1].toUpperCase()}_${m[2]}_${m[3].toUpperCase()}_${m[4]}.pdf`;
}

// Czy zamówienie trzeba odświeżyć: brak numeru listu albo faktury, nie starsze niż `dniMax`, ostatnio sprawdzone
// dawniej niż `coMs`.
function trzebaOdswiezyc(w, teraz = Date.now(), { coMs = 30 * 60_000, dniMax = 21 } = {}) {
  if (w.numer_listu && w.faktura) return false;
  const d = Date.parse(String(w.data || '').replace(' ', 'T'));
  if (Number.isFinite(d) && teraz - d > dniMax * 86400e3) return false;
  const p = Date.parse(String(w.pobrano || '').replace(' ', 'T') + (String(w.pobrano || '').includes('T') ? '' : 'Z'));
  return !Number.isFinite(p) || teraz - p >= coMs;
}

module.exports = { wierszSellasist, pasujeNumer, linkSledzenia, koncowkaPlikuFaktury, trzebaOdswiezyc };
