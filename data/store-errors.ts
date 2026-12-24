/**
 * Products whose STORE publishes data that cannot be true.
 *
 * Not our parsing errors - those are fixed in the readers. These are products
 * where we read the store's page correctly and the page itself is wrong, so no
 * reading rule can help. Left alone, such a product competes for "cheapest" with
 * an impossible price per kilo.
 *
 * A listed product is not deleted and its price is still recorded. It simply
 * cannot take part in a price-per-kilo comparison: the page shows its store as
 * "sold, size unknown", the state it already uses when a size is missing.
 *
 * Each entry is a judgement about ONE product, kept here so every judgement is
 * visible, with its evidence and the date it was checked. A rule like "too cheap,
 * so hide it" was the alternative and was rejected: it would also hide genuine
 * bargains, such as beef kidney at EUR 1.97/kg.
 *
 * Stores correct their data. `npm run validate:comparisons` lists these entries
 * after every crawl and flags two things, so none outlives its error:
 *
 *   - CHANGED: the store's size is no longer the one judged wrong. Look now.
 *   - RE-CHECK DUE: unchanged, but not looked at for RECHECK_AFTER_DAYS.
 *
 * Looking means reading the product's page, which is a request to the store and
 * is done by hand, never automatically. Removing an entry is a person's
 * decision too.
 *
 * CONFIRMED SIZES (the owner's decision, 31 October 2026). Where the store's
 * own pages prove the true size - not where we only guess it - an entry may
 * carry `trueSize`. The product then takes part in comparisons at that size
 * instead of sitting out, but only while the store's listing still looks as it
 * did when the size was confirmed (`confirmedSize`); the moment it does not,
 * the product sits out again and the nightly check says so. The price is never
 * replaced: it is still the store's price of the night.
 */

export interface StoreError {
  store: "CONTINENTE" | "PINGO_DOCE" | "AUCHAN";
  /** the store's own product id, as in CatalogueProduct.storeProductId */
  storeProductId: string;
  name: string;
  /** what is wrong, in one sentence */
  problem: string;
  /** the store's own text that shows it */
  evidence: string;
  /** when the store's page was last looked at, YYYY-MM-DD */
  checkedOn: string;
  /**
   * The size the store showed when the entry was made - the value a person
   * judged wrong. The program cannot tell a right size from a wrong one; it can
   * tell when the store's size CHANGES, which every crawl re-reads. A change is
   * the cue to look again now rather than when the re-check falls due.
   */
  listedSize: { packageSize: number | null; unit: "kg" | "l" | "un" | null };
  /**
   * The store's price when it was last looked at, for an entry with no true
   * size: such a product sits out, and a store can correct its page by the
   * price alone ("3,69€/kg" becoming "3,69€") while the size read stays the
   * same. A change of price then flags it too, so it is not hidden for good
   * (the owner's yes, 30 November 2026). A promotion flags it as well: looking
   * at the page settles which it was.
   */
  listedPrice?: number;
  /** The true size, proven by the store's own pages; see CONFIRMED SIZES above. */
  trueSize?: TrueSize;
}

export interface TrueSize {
  packageSize: number;
  unit: "kg" | "l" | "un";
  /**
   * What must still be true each night for the size to be used:
   *
   *   "store-figure"       the store's own price per kilo (or litre) still gives
   *                        this size: price / figure, within 1%. A strong check,
   *                        made against the store's data every night.
   *   "listing-unchanged"  the name, the store's size and the store's per-unit
   *                        figure look as they did (`listedFigure`). Weaker: a
   *                        change the listing does not show - a crab sold at a
   *                        fixed price instead of by the kilo, with the same
   *                        tile - is only caught when the page is looked at again.
   */
  holdsWhile: "store-figure" | "listing-unchanged";
  /** for "listing-unchanged": the unit of the store's figure, and whether it equalled the price */
  listedFigure?: { unit: "kg" | "l" | "un"; equalsPrice: boolean };
  /**
   * Where the proof is another store selling the same barcode at this size (31
   * October 2026): that product. The nightly check (`sameBarcodeProblem`) says
   * CONFIRMED SIZE NO LONGER HOLDS when it stops bearing the size out, for a
   * person to look; the comparison itself rests on `holdsWhile`.
   */
  sameBarcodeAt?: { store: StoreError["store"]; storeProductId: string };
}

/** What the latest crawl stored for a product, as far as the same-barcode check needs it. */
export interface BarcodeListing {
  ean: string | null;
  price: number | null;
  packageSize: number | null;
  unit: string | null;
  delisted: boolean;
}

/** How far apart the two stores' prices may be before the barcode no longer vouches for the size. */
export const SAME_BARCODE_PRICE_RATIO = 1.5;

/**
 * Why the other store's product no longer vouches for the true size, or null
 * while it does: still on sale, still the same barcode, still that size (within
 * 1%), and a price within SAME_BARCODE_PRICE_RATIO of this one - a much dearer
 * or cheaper pack would suggest a different size after all.
 */
export function sameBarcodeProblem(entry: StoreError, here: BarcodeListing | null, there: BarcodeListing | null): string | null {
  const t = entry.trueSize;
  const at = t?.sameBarcodeAt;
  if (!t || !at) return null;
  const where = `${at.store} ${at.storeProductId}`;
  if (!here || here.ean === null) return `this product's barcode is no longer known`;
  if (!there || there.delisted) return `${where} is no longer on sale`;
  if (there.ean !== here.ean) return `${where} no longer has the same barcode`;
  if (there.unit !== t.unit || there.packageSize === null || Math.abs(there.packageSize - t.packageSize) > 0.01 * t.packageSize) {
    return `${where} now shows ${sizeText(there)}`;
  }
  if (here.price !== null && there.price !== null) {
    const ratio = Math.max(here.price, there.price) / Math.min(here.price, there.price);
    if (ratio > SAME_BARCODE_PRICE_RATIO) return `${where} costs ${there.price} €, against ${here.price} € here`;
  }
  return null;
}

/** What the latest crawl stored for a product, as far as a confirmed size needs it. */
export interface ListingNow {
  name: string;
  price: number | null;
  packageSize: number | null;
  unit: string | null;
  shownUnitPrice?: number | null;
  shownUnitPriceUnit?: string | null;
}

/** What the latest crawl stored for a listed product. */
export interface StoredState {
  packageSize: number | null;
  unit: string | null;
  delisted: boolean;
  /** the store's price of the night; compared only with an entry's `listedPrice` */
  price?: number | null;
}

export type StoreErrorStatus =
  | { kind: "unchanged" }
  | { kind: "changed"; was: string; now: string }
  | { kind: "gone" };

const sizeText = (s: { packageSize: number | null; unit: string | null }) =>
  s.packageSize === null ? "no size" : `${Number(s.packageSize.toPrecision(6))} ${s.unit ?? "?"}`;

/**
 * Has the store's data moved since the entry was made? `stored` is null when
 * the product is not in the catalogue at all. Sizes are compared as numbers,
 * not text: arithmetic stores 30 x 30 g as 0.8999999999999999 kg, which is
 * not a change. Nor is half a percent: a size worked out from a price and the
 * store's rounded per-kilo figure moves with every price change (the Bollycao
 * croissant went 0.75, 0.751, 0.75 kg, 22-30 October 2026); a store fixing
 * its data moves it tenfold.
 */
export function storeErrorStatus(entry: StoreError, stored: StoredState | null): StoreErrorStatus {
  if (stored === null || stored.delisted) return { kind: "gone" };
  const a = entry.listedSize.packageSize;
  const b = stored.packageSize;
  const sameSize = a === null || b === null ? a === b : Math.abs(a - b) <= 0.005 * Math.max(a, b);
  const sameUnit = a === null || entry.listedSize.unit === stored.unit;
  const p = entry.listedPrice;
  const q = stored.price;
  const samePrice = p === undefined || q === undefined || q === null || Math.abs(p - q) <= 0.005;
  if (sameSize && sameUnit && samePrice) return { kind: "unchanged" };
  if (sameSize && sameUnit) return { kind: "changed", was: `${sizeText(entry.listedSize)} at ${p} €`, now: `${sizeText(stored)} at ${q} €` };
  return { kind: "changed", was: sizeText(entry.listedSize), now: sizeText(stored) };
}

/**
 * What the nightly check says about an entry, and whether it needs a person.
 * A product no longer sold "rests": its entry stays (if the product comes back
 * under the same id with the same fault, it is still wanted) but is not counted
 * among those to look at again; when the product returns, its last look is
 * old and it comes up as due (the owner, 22 November 2026: the organic milk
 * delisted by Continente was flagged every night for nothing).
 */
export function storeErrorVerdict(status: StoreErrorStatus, checkedOn: string, recheckAfterDays: number, today = new Date(), provedTonight = false): { text: string; needsLook: boolean } {
  // Proved each night by the store's own price per kilo: nothing for a person
  // to add, so no monthly look (24 December 2026). A size change still shows.
  if (provedTonight && status.kind !== "gone") return { text: "the store's own price per kilo still gives the true size", needsLook: false };
  const age = Math.floor((today.getTime() - new Date(`${checkedOn}T00:00:00Z`).getTime()) / 86_400_000);
  if (status.kind === "changed") return { text: `STORE DATA CHANGED: ${status.was} then, ${status.now} now - look at the page again`, needsLook: true };
  if (status.kind === "gone") return { text: "resting - no longer sold; looked at again only if it comes back", needsLook: false };
  if (age > recheckAfterDays) return { text: `RE-CHECK DUE: unchanged, but last looked at ${age} days ago`, needsLook: true };
  return { text: `unchanged since ${checkedOn}`, needsLook: false };
}

/**
 * The entry's true size, if what the store shows now still bears it out; null
 * when the entry has none or it no longer holds. Null is the safe answer: the
 * product sits out of comparisons, as every store error did before.
 */
export function confirmedSize(
  entry: StoreError,
  now: ListingNow
): { packageSize: number; unit: "kg" | "l" | "un" } | null {
  const t = entry.trueSize;
  if (!t || now.price === null || !(now.price > 0)) return null;
  const figure = now.shownUnitPrice ?? null;
  const size = { packageSize: t.packageSize, unit: t.unit };

  if (t.holdsWhile === "store-figure") {
    if (figure === null || !(figure > 0) || now.shownUnitPriceUnit !== t.unit) return null;
    return Math.abs(now.price / figure - t.packageSize) <= 0.01 * t.packageSize ? size : null;
  }

  const was = t.listedFigure;
  if (!was || now.name !== entry.name) return null;
  if (storeErrorStatus(entry, { packageSize: now.packageSize, unit: now.unit, delisted: false }).kind !== "unchanged") return null;
  if (figure === null || now.shownUnitPriceUnit !== was.unit) return null;
  return (Math.abs(figure - now.price) <= 0.005) === was.equalsPrice ? size : null;
}

export const RECHECK_AFTER_DAYS = 30;

export const STORE_ERRORS: StoreError[] = [
  // Continente's page prices this tuna empanada "3,69€/kg" with "7,38€/un" and
  // "Quant. Mínima = 2 un": on its sold-by-weight pages the second figure is the
  // price of the minimum purchase (roast turkey: minimum 4 kg, 4 x 18,99 =
  // 75,96), so 3,69 € is ONE empanada and "/kg" is wrong. Its twin on the same
  // shelf, the chicken empanada (8227673), is 500 g at 3,69 €. Read as 1 kg it
  // was the cheapest tuna empanada at half its price per kilo. No weight on the
  // page, so no true size: it sits out until Continente corrects the page,
  // which changes the size read here and flags the entry (the owner's yes, 30
  // November 2026; assumption 8.76).
  {
    store: "CONTINENTE",
    storeProductId: "8226730",
    name: "Empanada de Atum Cozinha Continente",
    problem: "Priced \"3,69€/kg\" though 3,69 € is the price of one empanada (minimum 2 un = 7,38 €); read as 1 kg at 3.69 €/kg.",
    evidence: '"Quant. Mínima = 2 un 3,69€/kg 7,38€/un"; the chicken empanada beside it is "emb. 500 gr" at 3,69 €',
    checkedOn: "2026-11-29",
    listedSize: { packageSize: 1, unit: "kg" },
    listedPrice: 3.69, // the price on 30 November 2026
  },
  // Continente's pages label these five Delta Q boxes "emb. 93 un", the paid
  // capsules only: each box is 93 + 7 free, 100 in all - the same barcode is
  // Auchan's "93 UN + 7 UN OFERTA", Pingo Doce's pages say 100, and Continente's
  // own price per capsule fits 100 (27,99 EUR at 0,28 EUR/un). Free capsules count,
  // as Auchan's "93+7 UN" already did (src/lib/egg-count.ts, 29 October 2026).
  // Found the first night the page counts
  // were read, 30 November 2026 (the owner's yes). The two Lavazza boxes listed
  // here since 29 October left the same day: their pages now give 60 and 30.
  {
    store: "CONTINENTE",
    storeProductId: "8082167",
    name: "Cápsulas de Café Qalidus Int 10 Delta Q",
    problem: "Its page says emb. 93 un, the paid capsules; the box holds 93 + 7 free, 100 (Auchan, same barcode).",
    evidence: '"emb. 93 un" and "0,28€/un" beside 27,99 €; barcode 5601082057262 is "CÁPSULAS CAFÉ DELTA Q QALIDUS 93 UN+7 UN OFERTA" at Auchan',
    checkedOn: "2026-11-30",
    listedSize: { packageSize: 93, unit: "un" },
    trueSize: {
      packageSize: 100, unit: "un", holdsWhile: "listing-unchanged",
      listedFigure: { unit: "un", equalsPrice: false },
      sameBarcodeAt: { store: "AUCHAN", storeProductId: "3785224" },
    },
  },
  {
    store: "CONTINENTE",
    storeProductId: "8082259",
    name: "Cápsulas de Café EpiQ Int 14 Delta Q",
    problem: "Its page says emb. 93 un, the paid capsules; the box holds 93 + 7 free, 100 (Auchan, same barcode).",
    evidence: '"emb. 93 un" and "0,28€/un" beside 27,99 €; barcode 5601082057279 is "CÁPSULAS CAFÉ DELTA Q EPIQ 93 UN + 7 UN OFERTA" at Auchan',
    checkedOn: "2026-11-30",
    listedSize: { packageSize: 93, unit: "un" },
    trueSize: {
      packageSize: 100, unit: "un", holdsWhile: "listing-unchanged",
      listedFigure: { unit: "un", equalsPrice: false },
      sameBarcodeAt: { store: "AUCHAN", storeProductId: "3785225" },
    },
  },
  {
    store: "CONTINENTE",
    storeProductId: "8082235",
    name: "Cápsulas de Café Mythiq Int 15 Delta Q",
    problem: "Its page says emb. 93 un, the paid capsules; the box holds 93 + 7 free, 100 (Auchan, same barcode).",
    evidence: '"emb. 93 un" and "0,28€/un" beside 27,99 €; barcode 5601082057286 is "CÁPSULAS DELTA Q MYTHIQ 93+7 UN" at Auchan',
    checkedOn: "2026-11-30",
    listedSize: { packageSize: 93, unit: "un" },
    trueSize: {
      packageSize: 100, unit: "un", holdsWhile: "listing-unchanged",
      listedFigure: { unit: "un", equalsPrice: false },
      sameBarcodeAt: { store: "AUCHAN", storeProductId: "3942662" },
    },
  },
  {
    store: "CONTINENTE",
    storeProductId: "8505782",
    name: "Cápsulas de Café Qharacter Int 9  Delta Q",
    problem: "Its page says emb. 93 un, the paid capsules; the box holds 93 + 7 free, 100 (Auchan, same barcode).",
    evidence: '"emb. 93 un" and "0,28€/un" beside 27,99 €; barcode 5601082057347 is "CÁPSULAS DELTA Q QHARACTER 93+7 UN" at Auchan',
    checkedOn: "2026-11-30",
    listedSize: { packageSize: 93, unit: "un" },
    trueSize: {
      packageSize: 100, unit: "un", holdsWhile: "listing-unchanged",
      listedFigure: { unit: "un", equalsPrice: false },
      sameBarcodeAt: { store: "AUCHAN", storeProductId: "3942660" },
    },
  },
  {
    store: "CONTINENTE",
    storeProductId: "8789618",
    name: "Cápsulas de Café Uniq Int 16 Delta Q",
    problem: "Its page says emb. 93 un, the paid capsules; the box holds 93 + 7 free, 100 (Auchan, same barcode).",
    evidence: '"emb. 93 un" and "0,28€/un" beside 27,99 €; barcode 5601082061320 is "CÁPSULAS DELTA Q UNIQ PACK 93+7CAP" at Auchan',
    checkedOn: "2026-11-30",
    listedSize: { packageSize: 93, unit: "un" },
    trueSize: {
      packageSize: 100, unit: "un", holdsWhile: "listing-unchanged",
      listedFigure: { unit: "un", equalsPrice: false },
      sameBarcodeAt: { store: "AUCHAN", storeProductId: "4019498" },
    },
  },
  // Continente's "Leite Meio Gordo Bio Prado Verde" (8168224) was listed here on
  // 31 October 2026: out of stock, its page showed one carton's price for the
  // pack of six. Taken off the same day, the owner's decision: the page reader
  // now gives an out-of-stock product no price, so it sits out by itself and
  // is compared again once back in stock. Back in stock on 9 November 2026 with
  // the same fault, so listed again. No true size: either the price or the size
  // is wrong and the page does not say which, and our estimate is never shown
  // (the owner's decision, 9 November 2026, assumption 8.28).
  {
    store: "CONTINENTE",
    storeProductId: "8168224",
    name: "Leite Meio Gordo Bio Prado Verde",
    problem: "In stock at one carton's price for the pack of six: 1,29 € for 6 litres, 0,22 €/l. Our highest price for it is 7,74 €.",
    evidence: '"emb. 6 x 1 lt" beside a price of 1,29 € (page read 9 November 2026); Auchan sells the 1 l carton of the same milk at 1,00 €',
    checkedOn: "2026-11-09",
    listedSize: { packageSize: 6, unit: "l" },
    listedPrice: 1.29, // the price on 30 November 2026
  },
  // Koala's mango in syrup (7682051) was listed here from 10 November 2026: its
  // label gave the full weight as the drained one. Taken off on 24 December: the
  // label now says 425 g, and the drained 230 g comes from Auchan's page for the
  // same barcode, as for any tin (npm run tins:weights).
  // Pingo Doce's own two figures for the organic Genuine Coconut disagree, and
  // both disagree with the other two chains (the owner's decision, 26 November
  // 2026): it sits out until they agree. The AI review had found the row's gap
  // of 2.07 coming from the weights alone (17 November 2026).
  {
    store: "PINGO_DOCE",
    storeProductId: "883058",
    name: "Coco Fresco Biológico",
    problem: "Its page gives 0.4 kg, but its own price per kilo, 4.38 €/kg at 2.19 €, gives 0.5 kg; Continente (7137196) and Auchan (3511377) give the same Genuine Coconut 0.75 kg. Compared at 0.4 kg it was 5.48 €/kg against 2.65 €/kg.",
    evidence: 'Its page: "0.4 Kg | 4,38 €/Kg" beside 2,19 € and "1 Un" (page read 26 November 2026). Continente "Coco Fresco Biológico Genuine Coconut" 0.75 kg 1.99 €; Auchan "COCO FRESCO GENUINE COCONUT BIO 750 G" 1.99 €.',
    checkedOn: "2026-11-26",
    listedSize: { packageSize: 0.4, unit: "kg" },
    listedPrice: 2.19, // the price on 30 November 2026
  },
  // Two sizes the stores' own per-kilo figures prove wrong (the odd-price
  // check, 12 November 2026): compared at the size the figure gives, while it
  // still gives it.
  {
    store: "CONTINENTE",
    storeProductId: "7613828",
    name: "Douradinhos de Frango Capitão Iglo",
    problem: "Its label says 1,075 g (one gram) for a box of 38 chicken fingers, so 10,99 € read as 10.220 €/kg.",
    evidence: 'Its page: "emb. 1,075 gr (38 un)" beside 10,99 € and "10,22 €/kg" - 1.075 kg (page read 12 November 2026).',
    checkedOn: "2026-12-24", // asked of Continente again on 24 December 2026: unchanged
    listedSize: { packageSize: 0.001075, unit: "kg" },
    trueSize: { packageSize: 1.075, unit: "kg", holdsWhile: "store-figure" },
  },
  {
    store: "AUCHAN",
    storeProductId: "3552322",
    name: "SALPICÃO DE PORCO BÍSARO CRIADO NO CAMPO 0.70 G",
    problem: "Its name says 0.70 G, read as 0.7 g, so 3,49 € read as 4.986 €/kg.",
    evidence: 'Auchan\'s own figure "49.86 €/Kg" beside 3,49 € - 70 g (listing of 12 November 2026); looked at again on 14 December 2026: name still "0.70 G", "Quantidade Liquida 0.07 KG", 49.86 €/Kg',
    checkedOn: "2026-12-14",
    listedSize: { packageSize: 0.0007, unit: "kg" },
    trueSize: { packageSize: 0.07, unit: "kg", holdsWhile: "store-figure" },
  },
  // Two Indomie packets at Pingo Doce whose page gives ten times their weight
  // (11 November 2026, found when instant noodles got their own comparison):
  // one packet at 0,89 € listed as 0.7 and 0.75 kg, 1.27 and 1.19 €/kg - the
  // cheapest instant noodles by far. Continente sells the same packets as 70 g
  // and 75 g. They sit out until Pingo Doce corrects them (the owner's rule for
  // a store's wrong data; noted in the private TODO).
  {
    store: "PINGO_DOCE",
    storeProductId: "980991",
    name: "Noodles Sabor a Frango (Indomie)",
    problem: "One 70 g packet at 0,89 € listed as 0.7 kg, so 1,27 €/kg instead of about 12,7 €/kg.",
    evidence: 'Pingo Doce\'s page: "0.7 Kg | 1,27 €/Kg" beside 0,89 €; Continente\'s "Noodles Frango Indómie" single packet is 70 g.',
    checkedOn: "2026-12-24", // 0,89 € again on 24 December 2026, still "0.7 Kg"
    listedSize: { packageSize: 0.7, unit: "kg" },
    // 0.89 € on 30 November; 0.64 € on 14 December 2026, size still 0.7 kg.
    listedPrice: 0.89,
  },
  {
    store: "PINGO_DOCE",
    storeProductId: "980993",
    name: "Noodles Sabor a Vegetais (Indomie)",
    problem: "One 75 g packet at 0,89 € listed as 0.75 kg, so 1,19 €/kg instead of about 11,9 €/kg.",
    evidence: 'Pingo Doce\'s page: "0.75 Kg | 1,19 €/Kg" beside 0,89 €; Continente\'s "Noodles Vegetais Indómie" single packet is 75 g.',
    checkedOn: "2026-12-24", // 0,89 € again on 24 December 2026, still "0.75 Kg"
    listedSize: { packageSize: 0.75, unit: "kg" },
    // 0.89 € on 30 November; 0.64 € on 14 December 2026, size still 0.75 kg.
    listedPrice: 0.89,
  },
  // Two Auchan products sold by the kilo or by the piece where its listing tile
  // cannot tell which, sized from their own pages (the AI trial, 9 November 2026).
  {
    store: "AUCHAN",
    storeProductId: "3554673",
    name: "QUEIJO OVELHA HERDADE DA MAIA CURADO 1/4 UN",
    problem: "A quarter of a cheese, sold by the piece at 6,75 €, but its price is labelled \"€/Kg\", so it read as 1 kg at 6,75 €/kg; at its true 225 g it is 30 €/kg.",
    evidence: 'Its page: "6.75 €/Kg" beside "6,75 €", sold by the unit (data-purchased-by-unit="true"), "Peso líquido escorrido 225 g"; the same on 14 December 2026',
    checkedOn: "2026-12-14",
    listedSize: { packageSize: 1, unit: "kg" },
    trueSize: { packageSize: 0.225, unit: "kg", holdsWhile: "listing-unchanged", listedFigure: { unit: "kg", equalsPrice: true } },
  },
  {
    store: "AUCHAN",
    storeProductId: "234185",
    name: "COCO FRESCO KG",
    problem: "Sold by the kilo, but its tile shows the same 3,29 € per item and per price, so no size was read and it sat out of the comparison.",
    evidence: 'Its page: "Quant. Mínima = 1Kg (1 un) 3.29 €/un 3,29 €/Kg"; the same on 14 December 2026',
    checkedOn: "2026-12-14",
    listedSize: { packageSize: null, unit: null },
    trueSize: { packageSize: 1, unit: "kg", holdsWhile: "listing-unchanged", listedFigure: { unit: "un", equalsPrice: true } },
  },
  {
    store: "PINGO_DOCE",
    storeProductId: "988950",
    // The name exactly as Pingo Doce lists it: a confirmed size holds only
    // while it is unchanged. The brand is Gran Pavesi.
    name: "Bolachas Crackers Sabor a Tomate",
    problem: "The page gives the pack as 3.36 kg - exactly 12 x 280 g, a case of twelve; a pack of crackers is 280 g.",
    evidence:
      '"3.36 Kg | 1,19 €/Kg" in the size label, beside a price of 3,99 € (2,79 € and 0,83 €/Kg on 31 Oct); ' +
      "no barcode on the page. Continente (8139766) and Auchan (3868082) sell Gran Pavesi tomato crackers as 280 g at 3,99 €",
    checkedOn: "2026-12-24", // read again on 24 December 2026: 2,79 € on promotion, 0,83 €/Kg, still 3.36 Kg
    listedSize: { packageSize: 3.36, unit: "kg" },
    // Proven by the same name and price at the other two stores, Pingo Doce
    // showing no barcode: enough proof, the owner's decision of 31 October
    // 2026, for the AI review to re-check now and then.
    trueSize: { packageSize: 0.28, unit: "kg", holdsWhile: "listing-unchanged", listedFigure: { unit: "kg", equalsPrice: false } },
  },
  {
    store: "AUCHAN",
    storeProductId: "3739748",
    name: "SNACK NESTLÉ EXTRAFINO 30X30G",
    problem:
      "The store contradicts itself: the name says 30 x 30 g (900 g) and Auchan's own figure implies 300 g; " +
      "at EUR 1.10 either would be chocolate at a few euros a kilo, so the price is most likely for one 30 g bar.",
    evidence: 'price 1.10 €, name "30X30G", Auchan\'s per-kilo figure "3.67 €/Kg" on its product page; looked at again on 22 November 2026: "0.3 KG", 3.3 €/Kg, 0,99 € on promotion (PVP recomendado 1,10 €), sold by the unit - still one 30 g bar',
    checkedOn: "2026-12-24", // read again on 24 December 2026: 1,10 €, sold by the unit
    listedSize: { packageSize: 0.9, unit: "kg" },
    // Continente sells the same barcode (8445291111165) as one 30 g bar, at the same 1.10 €.
    trueSize: {
      packageSize: 0.03, unit: "kg", holdsWhile: "listing-unchanged",
      listedFigure: { unit: "kg", equalsPrice: false },
      sameBarcodeAt: { store: "CONTINENTE", storeProductId: "8005509" },
    },
  },
  {
    store: "AUCHAN",
    storeProductId: "4068801",
    name: "CROISSANTS BOLLYCAO RECHEIO CACAU E AVELÃ 1UN",
    problem:
      "Auchan's per-kilo figure implies 750 g for one croissant; a Bollycao weighs about 75 g, so the figure is " +
      "ten times too small - a price per 100 g labelled per kilo.",
    // Re-checked 22 October 2026: the price rose to 1.45 €, and the size worked
    // out from Auchan's own figure moved from 0.75 to 0.751 kg - rounding, the
    // same error.
    evidence: 'price 0.99 € (1.45 € on 22 Oct), name "1UN", Auchan\'s per-kilo figure 1.32 €/Kg on its listing tile; looked at again on 22 November 2026: "0.75 KG", 1.93 €/Kg, 1,45 € on promotion, sold by the unit - still ten times one croissant',
    checkedOn: "2026-12-24", // read again on 24 December 2026: 0,99 € on promotion, sold by the unit
    listedSize: { packageSize: 0.751, unit: "kg" },
    // Continente sells the same barcode (5601028125420) as 75 g, at the same 0.99 €.
    trueSize: {
      packageSize: 0.075, unit: "kg", holdsWhile: "listing-unchanged",
      listedFigure: { unit: "kg", equalsPrice: false },
      sameBarcodeAt: { store: "CONTINENTE", storeProductId: "8952813" },
    },
  },
  // Two Auchan squid tins (3949703, 3949811, "115 (72) G") were listed here
  // from 4 to 31 October 2026: Auchan's per-kilo figure made them 719 g. Since
  // the full-weight rule for tins (29 October) the size is read from the name,
  // and they are compared correctly; taken off on 31 October 2026, the
  // owner's decision. (115 g then; 72 g drained since tinned fish is compared
  // by its drained weight, the same day.)
  // Auchan's frozen Riberalves cod steaks (4083257), named "15KG" for a 1.5 kg
  // box, were listed here from 30 November to 14 December 2026, compared at
  // 1.5 kg by Auchan's own per-kilo figure. Auchan corrected the name to
  // "...EDIÇÃO ESPECIAL NATAL 1.5KG" (48.99 €, 32.66 €/kg, page opened 14
  // December); taken off that day, the owner's decision.
  {
    store: "AUCHAN",
    storeProductId: "2967517",
    name: "SAPATEIRA UNIDADE 450G",
    problem: "The name says 450 g, but the crab is sold by the kilo at 15.99 €/kg; read as 35.53 €/kg.",
    evidence: '"Quant. Mínima = 1Kg (1 un)", "15.99 €/un", "15,99 € /Kg" on the product page',
    checkedOn: "2026-12-24", // read again on 24 December 2026: out of stock, still sold by the kilo at 15,99 €
    listedSize: { packageSize: 0.45, unit: "kg" },
    // The price is per kilo, so the size is 1 kg. The listing tile shows only
    // a per-item figure equal to the price, which cannot confirm that: the
    // weaker check, until the page is looked at again.
    trueSize: {
      packageSize: 1, unit: "kg", holdsWhile: "listing-unchanged",
      listedFigure: { unit: "un", equalsPrice: true },
    },
  },
  // Six Continente labels that contradict the page's own price per kilo (assumption
  // 6.15, 24 December 2026). In each, Auchan sells the same barcode at the size the
  // price per kilo gives, and both pages were read that day.
  {
    store: "CONTINENTE",
    storeProductId: "7255490",
    name: "Segredos para Aves Mistura em Frasco Margão",
    problem: "Its label says emb. 140 gr; its own price per kilo gives 50 g, and Auchan sells the same barcode as 50 g.",
    evidence: '"emb. 140 gr" beside 2,99 € and "59,80€/kg" (asked of Continente on 24 December 2026); Auchan 3227473 "MISTURA MARGÃO AVES 50G", 2,99 €',
    checkedOn: "2026-12-24",
    listedSize: { packageSize: 0.14, unit: "kg" },
    trueSize: { packageSize: 0.05, unit: "kg", holdsWhile: "store-figure" },
  },
  {
    store: "CONTINENTE",
    storeProductId: "7255498",
    name: "Segredos para Peixe Mistura em Frasco Margão",
    problem: "Its label says emb. 127 gr; its own price per kilo gives 37 g, and Auchan sells the same barcode as 37 g.",
    evidence: '"emb. 127 gr" beside 2,99 € and "80,81€/kg" (asked of Continente on 24 December 2026); Auchan 3227475 "MISTURA MARGÃO PEIXE 37G", 2,99 €',
    checkedOn: "2026-12-24",
    listedSize: { packageSize: 0.127, unit: "kg" },
    trueSize: { packageSize: 0.037, unit: "kg", holdsWhile: "store-figure" },
  },
  {
    store: "CONTINENTE",
    storeProductId: "5125252",
    name: "Segredos para Massas Mistura em Frasco Margão",
    problem: "Its label says emb. 332 gr; its own price per kilo gives 32 g, and Auchan sells the same barcode as 32 g.",
    evidence: '"emb. 332 gr" beside 2,99 € and "93,44€/kg" (asked of Continente on 24 December 2026); Auchan 1162149 "ESPECIARIAS MARGÃO SEGREDOS MASSAS 32G", 2,99 €',
    checkedOn: "2026-12-24",
    listedSize: { packageSize: 0.332, unit: "kg" },
    trueSize: { packageSize: 0.032, unit: "kg", holdsWhile: "store-figure" },
  },
  {
    store: "CONTINENTE",
    storeProductId: "6617967",
    name: "Preparado para Bolo de Fubá Koala",
    problem: "Its label says emb. 55 gr; its own price per kilo gives 550 g, and Auchan sells the same barcode as 550 g.",
    evidence: '"emb. 55 gr" beside 3,67 € and "6,67€/kg" (asked of Continente on 24 December 2026); Auchan 2964374 "PREPARADO KOALA BOLO FUBÁ 550G", 3,67 €',
    checkedOn: "2026-12-24",
    listedSize: { packageSize: 0.055, unit: "kg" },
    trueSize: { packageSize: 0.55, unit: "kg", holdsWhile: "store-figure" },
  },
  {
    store: "CONTINENTE",
    storeProductId: "9040495",
    name: "Sticks de Maçã Sabor a Maracujá Fruut",
    problem: "Its label says emb. 200 g; its own price per kilo gives 20 g, and Auchan sells the same barcode as 20 g.",
    evidence: '"emb. 200 g" beside 1,20 € and "60,00€/kg" (asked of Continente on 24 December 2026); Auchan 4089631 "SNACK MAÇÃ FRUUT SABOR MARACUJA 20G", 1,20 €',
    checkedOn: "2026-12-24",
    listedSize: { packageSize: 0.2, unit: "kg" },
    trueSize: { packageSize: 0.02, unit: "kg", holdsWhile: "store-figure" },
  },
  {
    store: "CONTINENTE",
    storeProductId: "6118047",
    name: "Tortitas de Presunto Ibérico Bicentury",
    problem: "Its label says 1 kg for a bag of ham rice cakes; Auchan sells the same barcode as 123.5 g at the same price.",
    evidence: '"emb. 1 kg" beside 3,09 € and "23,77€/kg", which gives 130 g (asked of Continente on 24 December 2026); Auchan 3011145 "TORTITAS BICENTURY PRESUNTO IBÉRICO 123.5G", 3,09 €',
    checkedOn: "2026-12-24",
    listedSize: { packageSize: 1, unit: "kg" },
    trueSize: {
      packageSize: 0.1235, unit: "kg", holdsWhile: "listing-unchanged",
      listedFigure: { unit: "kg", equalsPrice: false },
      sameBarcodeAt: { store: "AUCHAN", storeProductId: "3011145" },
    },
  },
];

const BY_KEY = new Map(STORE_ERRORS.map((e) => [`${e.store}:${e.storeProductId}`, e]));

/** Is this product's data known to be wrong at the store? */
export function isStoreError(store: string, storeProductId: string): boolean {
  return BY_KEY.has(`${store}:${storeProductId}`);
}

/**
 * The row with its confirmed true size in place of the store's, marked
 * `sizeConfirmed` so the comparison lets it take part; any other row unchanged.
 * Applied where rows are read for comparing, so the database keeps exactly what
 * the store showed.
 */
export function withConfirmedSize<T extends ListingNow & { store: string; storeProductId: string }>(
  row: T
): T & { sizeConfirmed?: boolean } {
  const entry = BY_KEY.get(`${row.store}:${row.storeProductId}`);
  const size = entry ? confirmedSize(entry, row) : null;
  return size ? { ...row, ...size, sizeConfirmed: true } : row;
}

/**
 * Two products that share a barcode but are not the same product: one store
 * published the wrong barcode. The matching step (src/scripts/match-products.ts)
 * never confirms such a pair, so the site never shows them as one product.
 * Each pair is a person's judgement from the stores' own pages.
 */
export interface NeverSameProduct {
  a: { store: StoreError["store"]; storeProductId: string; name: string };
  b: { store: StoreError["store"]; storeProductId: string; name: string };
  evidence: string;
  checkedOn: string;
}

export const NEVER_SAME_PRODUCT: NeverSameProduct[] = [
  {
    a: { store: "AUCHAN", storeProductId: "2662598", name: "FIAMBRE PERNA EXTRA ELPOZO DUROC 120G" },
    b: { store: "CONTINENTE", storeProductId: "8083233", name: "Fiambre de Peito de Peru Fatiado ElPozo" },
    evidence: 'Both carry barcode 8410843131335. Auchan\'s page: "Perna de porco com pele (92%)", pork leg ham; Continente\'s: turkey breast. Found by the AI trial.',
    checkedOn: "2026-11-09",
  },
];

const NEVER_PAIRS = new Set(
  NEVER_SAME_PRODUCT.flatMap(({ a, b }) => [`${a.store}|${a.storeProductId}|${b.store}|${b.storeProductId}`, `${b.store}|${b.storeProductId}|${a.store}|${a.storeProductId}`])
);

/** Whether two products are listed above as different despite one barcode. */
export function isNeverSameProduct(a: { store: string; storeProductId: string }, b: { store: string; storeProductId: string }): boolean {
  return NEVER_PAIRS.has(`${a.store}|${a.storeProductId}|${b.store}|${b.storeProductId}`);
}
