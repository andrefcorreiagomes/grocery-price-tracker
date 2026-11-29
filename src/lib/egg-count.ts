import { stripAccents } from "./text";

/**
 * How many items are in a pack, for the kinds compared per ITEM rather than per
 * kilo: eggs (a box is sold by count - "12UN", "MEIA DÚZIA" - and its weight is
 * printed nowhere) and coffee capsules ("30 UN").
 *
 * Two sources, in order:
 *
 *   1. the name, which is how Auchan writes it: "OVOS ... CLASSE M 12UN",
 *      "... MEIA DÚZIA", "CÁPSULAS DELTA Q ... 40UN"
 *   2. the store's own price per item, which Continente and Pingo Doce show on
 *      the page ("0,25 €/un") while their names give no count at all ("Ovos de
 *      Solo Classe M"). The count is the whole number that turns the shelf
 *      price into that figure.
 *
 * Pure, so it is tested without a database.
 */

interface CountRule {
  /** packs are never bigger than this; anything larger is a misread */
  max: number;
  /** the usual pack sizes, which decide when several counts fit a price */
  common: number[];
  /** the words that follow a count in a name */
  units: string;
}

const EGGS: CountRule = { max: 60, common: [4, 6, 10, 12, 15, 18, 20, 24, 30], units: "un|uni|unid|unidades|ovos" };
const CAPSULES: CountRule = {
  max: 120,
  common: [8, 10, 12, 14, 16, 18, 20, 22, 24, 30, 32, 36, 40, 44, 48, 50, 60, 80, 100],
  units: "un|uni|unid|unidades|capsulas?|caps|pastilhas?|doses?|pods?",
};

function countFromName(name: string, rule: CountRule): number | null {
  const n = stripAccents(name).toLowerCase();
  const m = n.match(new RegExp(`\\b(\\d{1,3})\\s*x?\\s*(${rule.units})\\b`)) ?? n.match(/\bx\s*(\d{1,3})\b/);
  if (!m) return null;
  const count = Number(m[1]);
  return count >= 1 && count <= rule.max ? count : null;
}

/**
 * The count implied by the shelf price and the store's per-item figure, or
 * null.
 *
 * The figure is rounded to the cent, so price / figure is not a whole number:
 * EUR 2.99 at "0,25 €/un" gives 11.96. A count n fits when price / n rounds to
 * the shown figure. More than one can fit for a cheap figure; then the usual
 * pack sizes decide, and if they cannot, nothing is guessed.
 */
function countFromUnitPrice(
  price: number | null,
  shownUnitPrice: number | null,
  shownUnitPriceUnit: string | null,
  rule: CountRule
): number | null {
  if (price === null || price <= 0 || shownUnitPrice === null || shownUnitPrice <= 0) return null;
  if (shownUnitPriceUnit !== "un") return null;
  const fits: number[] = [];
  for (let count = 1; count <= rule.max; count++) {
    if (Math.abs(price / count - shownUnitPrice) <= 0.005 + 1e-9) fits.push(count);
  }
  if (fits.length === 1) return fits[0];
  const common = fits.filter((c) => rule.common.includes(c));
  return common.length === 1 ? common[0] : null;
}

/** The egg count a name states, or null. Dozens are understood. */
export function eggCountFromName(name: string): number | null {
  const n = stripAccents(name).toLowerCase();
  if (/\b2\s*duzias\b/.test(n)) return 24;
  if (/\b(meia|1\/2)\s*duzia\b/.test(n)) return 6;
  if (/\bduzia\b/.test(n)) return 12;
  return countFromName(name, EGGS);
}

export function eggCountFromUnitPrice(
  price: number | null,
  shownUnitPrice: number | null,
  shownUnitPriceUnit: string | null
): number | null {
  return countFromUnitPrice(price, shownUnitPrice, shownUnitPriceUnit, EGGS);
}

/**
 * Nescafé Dolce Gusto and Starbucks milk drinks take two capsules a cup, and
 * Auchan counts their boxes in CUPS: "CAPPUCINO 8UN" is the box of 16 capsules
 * Continente and Pingo Doce sell as 16. Measured on 29 October 2026 on the six
 * pairs sharing a barcode: every one 2 to 1. Neo pods are one a cup.
 */
const TWO_CAPSULE_DRINK = /cappuc|macchiat|machiat|white mocha|toffee|pumpkin|chococino/;

/** The capsule count a name states, or null: "30 UN", "10 Cápsulas", "x16", "93+7 UN". */
export function capsuleCountFromName(name: string): number | null {
  const n = stripAccents(name).toLowerCase();
  // Free capsules count: "93+7 UN" and "93 UN + 7 UN OFERTA" are boxes of 100.
  // The second number alone was read on 29 October 2026, a box of 7.
  const plus = n.match(/\b(\d{1,3})\s*(?:un|uni|unid|unidades)?\s*\+\s*(\d{1,3})\s*(?:un|uni|unid|unidades|capsulas?|caps)\b/);
  if (plus) {
    const total = Number(plus[1]) + Number(plus[2]);
    return total <= CAPSULES.max ? total : null;
  }
  const count = countFromName(name, CAPSULES);
  const cups = /\b(6|8)\s*un\b/.test(n) && /dolce gusto|\bndg\b/.test(n) && !/\bneo\b/.test(n) && TWO_CAPSULE_DRINK.test(n);
  return count !== null && cups ? count * 2 : count;
}

export function capsuleCountFromUnitPrice(
  price: number | null,
  shownUnitPrice: number | null,
  shownUnitPriceUnit: string | null
): number | null {
  return countFromUnitPrice(price, shownUnitPrice, shownUnitPriceUnit, CAPSULES);
}

/**
 * Teas and infusions in sachets are sold and priced per sachet by all three
 * chains, never by weight (the owner's yes, 29 November 2026; the private
 * notes' assumption 8.68: on 15 pages opened that day every one gave a sachet
 * count - Auchan "20 SAQUETAS", Continente "emb. 20 un", Pingo Doce "20 Un" - and
 * a price per sachet, none a net weight). Loose teas, matcha powder and erva-mate
 * stay in `cha` and `infusao`, per kilo.
 */
const TEA_SACHETS: CountRule = {
  max: 200,
  // Only the four box sizes that most names state break a tie between counts
  // that all fit a price per sachet rounded to the cent (29 November 2026, the
  // counts in 211 names: 20 x86, 10 x77, 25 x23, 15 x10, 17 x8, 24 x3, 18 x3).
  // Pingo Doce's camomile, 0.79 EUR at "0,03 EUR/Un", fits 23 to 31; its page says 25.
  common: [10, 15, 20, 25],
  units: "un|uni|unid|unidades|saquetas?|saq|piramides?|bolsas?|filtros?|infusoes",
};

/**
 * A sachet word, or a count of items, in a tea's name. Not "em saco": Auchan's
 * "CHÁ SALUTEM EM SACO EUCALIPTO 45G" is loose dried leaves in a bag, priced
 * per kilo.
 */
const SACHET_NAME = /\bsaquetas?\b|\bsaq\b|\d(saquetas?|saq)\b|\bpiramides?\b|\bpyramids?\b|\bbolsas?\b|\b\d{1,3}\s*(un|uni|unid|unidades)\b|\b\d{1,3}\s*x\s*\d+([.,]\d+)?\s*g\b/;

/** The per-sachet kind for a tea or an infusion. */
const SACHET_KIND: Record<string, string> = { cha: "cha-saquetas", infusao: "infusao-saquetas" };

/**
 * A tea's or an infusion's kind by how it is sold: in sachets when the store
 * prices it per unit or its name says sachets, and then the per-sachet kind;
 * by weight otherwise. Every other kind is returned as it is. The store's unit
 * decides at Continente and Pingo Doce, whose names rarely say "saquetas" (9 of
 * 75 at Pingo Doce on 29 November 2026).
 */
export function teaFormKind(kind: string | null, name: string, shownUnitPriceUnit: string | null): string | null {
  if (kind === null || !(kind in SACHET_KIND)) return kind;
  const sachets = shownUnitPriceUnit === "un" || SACHET_NAME.test(stripAccents(name).toLowerCase());
  return sachets ? SACHET_KIND[kind] : kind;
}

/** The sachet count a tea's name states, or null: "20 SAQUETAS", "25 SAQ", "25UN". */
export function sachetCountFromName(name: string): number | null {
  // A blend's number is not a count: "Infusão Chá Verde Nº25 Saquetas" is a box of 10.
  const n = name.replace(/\bn\s*[º°]\s*\d+/gi, " ");
  // Sachets by weight each: "SAQUETAS 10X2G" is 10 sachets.
  const each = stripAccents(n).toLowerCase().match(/\b(\d{1,3})\s*x\s*\d+(?:[.,]\d+)?\s*g\b/);
  if (each) return Number(each[1]) >= 1 && Number(each[1]) <= TEA_SACHETS.max ? Number(each[1]) : null;
  return countFromName(n, TEA_SACHETS);
}

/**
 * The count for a kind compared per item, the PAGE's count first: Continente's
 * "emb. 20 un" and Pingo Doce's "20 Un" are the store saying it, where the count
 * worked out from its price per item is a deduction that its own figure can
 * spoil (two Continente Tetley boxes priced per sachet as boxes of 10 were 20
 * on their pages, 29 November 2026). A page count of 1 is the box, not its
 * contents, and is not used.
 */
export function packCount(
  kind: string,
  name: string,
  price: number | null,
  shownUnitPrice: number | null,
  shownUnitPriceUnit: string | null,
  pageCount: number | null
): number | null {
  const counted = ["ovo", "cafe-capsula", "cha-saquetas", "infusao-saquetas"].includes(kind);
  if (counted && pageCount !== null && pageCount >= 2) return pageCount;
  return itemCount(kind, name, price, shownUnitPrice, shownUnitPriceUnit);
}

/** The count for a kind compared per item, or null when the kind is not one of them. */
export function itemCount(
  kind: string,
  name: string,
  price: number | null,
  shownUnitPrice: number | null,
  shownUnitPriceUnit: string | null
): number | null {
  if (kind === "ovo") return eggCountFromName(name) ?? eggCountFromUnitPrice(price, shownUnitPrice, shownUnitPriceUnit);
  if (kind === "cafe-capsula") {
    return capsuleCountFromName(name) ?? capsuleCountFromUnitPrice(price, shownUnitPrice, shownUnitPriceUnit);
  }
  if (kind === "cha-saquetas" || kind === "infusao-saquetas") {
    return sachetCountFromName(name) ?? countFromUnitPrice(price, shownUnitPrice, shownUnitPriceUnit, TEA_SACHETS);
  }
  return null;
}
