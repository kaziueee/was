'use strict';

// Ponowienie montażu po uzupełnieniu, gdy Sfera chwilowo odmówiła zapisu (2026-12-06).
//
// Montaż po zjeździe składnika z K4G na K4 (Zebra → Uzupełnienia) to jedna próba. Gdy Sfera odpowie
// „Nie można zapisać dokumentu” (0x80040F20 / 0x80040F1E), ZK zostaje bez zestawu, a automat kompletacji
// już do niego nie wraca — zestaw wisi w Zestawieniach, dopóki ktoś nie kliknie „Zmontuj z K4”
// (HASF9703-G1699Z1, 06.12: błąd po 3,2 s, w GT nic nie powstało). Te same odmowy przy ZK Amazon Pending
// (02.12, 03.12, 05.12) przeszły za każdym razem przy próbie ~2 min później — natychmiastowe powtórzenie
// trafiałoby w tę samą blokadę, stąd pauzy.
//
// Bezpieczeństwo: ponawiamy tylko odmowę z tej wąskiej listy i tylko wtedy, gdy w GT nic nie zostało
// (RW nie powstało albo zostało wycofane — decyduje montaz.js). Przed każdą próbą pytamy GT o dokumenty
// z kluczem poprzedniej: coś jest albo GT nie odpowiada → stop, sprawa dla człowieka. Sama próba to
// zwykłe zmontuj(), więc plan liczy się od nowa z GT — gdy ktoś w międzyczasie zmontował zestaw
// przyciskiem, próba kończy się „nie czeka już na montaż” i nic nie robi.
//
// Ponowienia żyją w pamięci procesu: restart WMS je gubi, a zostaje tabela „Zestawy do zmontowania”.

const BLEDY_PRZEJSCIOWE = ['0x80040F20', '0x80040F1E'];
const PAUZY_MIN = [2, 5, 15];               // przed 1., 2. i 3. ponowieniem

function czyPrzejsciowyBladSfery(tekst) {
  const t = String(tekst || '').toUpperCase();
  return BLEDY_PRZEJSCIOWE.some((kod) => t.includes(kod.toUpperCase()));
}

// Pauza przed ponowieniem nr `proba` (od 1) w ms; null = koniec prób.
function pauzaPrzedProba(proba) {
  const min = PAUZY_MIN[proba - 1];
  return min == null ? null : min * 60 * 1000;
}

// zalezn: { zmontuj, dokumentyPoKluczu, zglosAwarie, log, ustawCzasomierz }
function utworzPonawiacz(zalezn) {
  const { zmontuj, dokumentyPoKluczu, zglosAwarie = () => {}, log = () => {} } = zalezn;
  const ustawCzasomierz = zalezn.ustawCzasomierz || ((fn, ms) => {
    const t = setTimeout(fn, ms);
    if (t.unref) t.unref();
    return t;
  });
  const zaplanowane = new Map();             // zestaw → { proba, klucz, operator, symbol }

  async function wykonaj(zestaw) {
    const z = zaplanowane.get(zestaw);
    if (!z) return;
    const powstale = await dokumentyPoKluczu(z.klucz);
    if (powstale == null || powstale.length) {
      zaplanowane.delete(zestaw);
      zglosAwarie(powstale == null
        ? `Montaż ${z.symbol}: nie ponawiam — GT nie odpowiada, nie da się sprawdzić ${z.klucz}. Zmontuj z Zestawień.`
        : `Montaż ${z.symbol}: nie ponawiam — w GT są już ${powstale.join(', ')} (${z.klucz}). Sprawdź w Subiekcie.`,
      { zestaw, klucz: z.klucz, w_gt: powstale });
      return;
    }
    try {
      const wynik = await zmontuj({ twId: zestaw, operator: z.operator, ponowienie: z.proba });
      zaplanowane.delete(zestaw);
      log(`montaz ${z.symbol}: ponowienie ${z.proba} OK (${(wynik.pary || []).map((p) => p.pw_numer).filter(Boolean).join(', ')})`);
    } catch (e) {
      const s = e.szczegoly || {};
      if (s.przejsciowy && pauzaPrzedProba(z.proba + 1) != null) {
        z.proba += 1;
        z.klucz = s.klucz || z.klucz;
        ustawCzasomierz(() => wykonaj(zestaw), pauzaPrzedProba(z.proba));
        log(`montaz ${z.symbol}: ponowienie ${z.proba - 1} odrzucone, kolejne za ${PAUZY_MIN[z.proba - 1]} min`);
        return;
      }
      zaplanowane.delete(zestaw);
      if (s.przejsciowy) {
        zglosAwarie(`Montaż ${z.symbol}: Subiekt odmówił ${z.proba + 1}× (${e.message}). Zmontuj z Zestawień.`, { zestaw, klucz: s.klucz });
      } else {
        // „nie czeka już”, „właśnie montowany”, brak składników — ktoś inny się tym zajął albo stan się zmienił.
        log(`montaz ${z.symbol}: ponowienie ${z.proba} pominięte — ${e.message}`);
      }
    }
  }

  // Zwraca liczbę minut do ponowienia albo null, gdy już zaplanowane (nic nowego).
  function zaplanuj({ zestaw, klucz, operator, symbol }) {
    if (zaplanowane.has(zestaw)) return null;
    zaplanowane.set(zestaw, { proba: 1, klucz, operator, symbol: symbol || String(zestaw) });
    ustawCzasomierz(() => wykonaj(zestaw), pauzaPrzedProba(1));
    return PAUZY_MIN[0];
  }

  return { zaplanuj, wykonaj, zaplanowane };
}

module.exports = { czyPrzejsciowyBladSfery, pauzaPrzedProba, utworzPonawiacz, BLEDY_PRZEJSCIOWE, PAUZY_MIN };
