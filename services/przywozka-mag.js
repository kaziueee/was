'use strict';

// Lista "Do przywiezienia z MAG" - JEDNA definicja dla Zestawien (desktop) i strony sklepu (/sklep/,
// zakladka "Przywozka na K4"), zeby oba ekrany mowily to samo.
//   - towary: rezerwacja na K4 wieksza niz stan K4 + K4G, a na MAG jest zapas (gt-produkty, zestawienie 'przywozka'),
//   - SKLADNIKI zestawow, ktorych automat nie zmontowal (2026-12-02): ZK rezerwuje zestaw, nie skladnik, wiec
//     warunek na rezerwacji skladnika ich nie widzi. Ile przywiezc - z planu montazu (K4 -> K4G -> MAG). Pad samego
//     planu nie gasi listy - wraca bez skladnikow i z flaga `zestawy_blad`.
// Rzuca, gdy GT niedostepne (wywolujacy oddaje 503).

const gtProdukty = require('./gt-produkty');
const gtZestawy = require('./gt-zestawy');

async function doPrzywiezieniaZMag() {
  let zestawyBlad = false;
  const [lista, skladniki] = await Promise.all([
    gtProdukty.listujProdukty({ zestawienie: 'przywozka', limit: 500, sort: 'razem', dir: 'desc' }),
    gtZestawy.pobierzSkladnikiDoPrzywiezienia('MAG').catch((err) => {
      console.error('[przywozka] skladniki zestawow do przywiezienia:', err.message);
      zestawyBlad = true;
      return [];
    }),
  ]);
  const produkty = lista.produkty;
  let razem = lista.total;
  const naZestawy = new Map(skladniki.map((s) => [Number(s.id), s]));
  const juzSa = new Set(produkty.map((p) => Number(p.artykul_gt_id)));
  const brakujace = [...naZestawy.keys()].filter((id) => !juzSa.has(id));
  if (brakujace.length) {
    try {
      const dodatkowe = await gtProdukty.listujProdukty({ tylkoIdy: brakujace, limit: 500, sort: 'sku', dir: 'asc' });
      produkty.push(...dodatkowe.produkty);
      razem += dodatkowe.produkty.length;
    } catch (err) {
      console.error('[przywozka] karty skladnikow zestawow:', err.message);
      zestawyBlad = true;
    }
  }
  for (const p of produkty) {
    const s = naZestawy.get(Number(p.artykul_gt_id));
    if (s) p.na_zestawy = { szt: s.szt, zestawy: s.zestawy };
  }
  return { produkty, razem, zestawy_blad: zestawyBlad };
}

module.exports = { doPrzywiezieniaZMag };
