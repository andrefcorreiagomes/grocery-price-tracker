import { matchableEan } from "./barcodes";
import { HOUSE_LABELS, isOwnBrand } from "./candidates";
import { sizesMatch, type ParsedSize } from "./sizes";
import { foldPlural, stripAccents } from "./text";

/**
 * The same product at two stores, proven without a barcode: the same maker's
 * brand, the same size, and EVERY word of the two names the same.
 *
 * Pingo Doce publishes no barcode, so its products can only be recognised by
 * their names. Until 24 December 2026 brand, size and 70% of the words were
 * enough, and nobody had measured how often that was wrong. Tried on
 * Continente and Auchan with their barcodes hidden, it paired red wine with
 * the white of the same estate, a 20-year port with the 50-year one, reserva
 * with the plain bottle. The owner: "it would be really bad if we gave two
 * products that are different the same barcode".
 *
 * So the rule asks for proof instead of likeness. A word that only one name
 * has makes the pair doubtful, and a doubtful pair is never joined by the
 * program (a person may: data/pair-reviews.ts). The only words that may
 * differ are the few in NEUTRAL, which say how a thing is packed or where a
 * wine comes from, and only while the two names do not contradict each other.
 *
 * `npm run match:test` hides the barcodes again and counts the mistakes.
 *
 * A pair joined here never lends its barcode to the other product: makers use
 * several barcodes for one product, so even a right pair may have two.
 *
 * Pure.
 */

export interface NamedProduct {
  id: string;
  store: string;
  name: string;
  brand: string | null;
  size: ParsedSize | null;
  /** price per kilo or litre before any promotion; null when not known */
  unitPrice: number | null;
  ean?: string | null;
  foodType?: string | null;
  labels?: string[];
  /** on sale now, as against listed without stock */
  onSale?: boolean;
}

/** Words that carry no meaning in a product name. */
const FILLERS = new Set(
  "de da do das dos e a o as os em para p com na no ao aos un uni unidade emb embalagem embalado embalada pack sdr poupanca sabor kg kgs g gr grs ml cl l lt".split(" ")
);

/**
 * Words one name may have and the other not, by what they speak of. Two names
 * that both speak of it must say the same: a Douro and a Tejo are two wines,
 * a can and a bottle are two packs.
 */
const NEUTRAL: Record<string, string> = Object.fromEntries(
  Object.entries({
    container: "frasco lata garrafa pet vidro saqueta caixa pacote barril",
    frozen: "congelado congelada ultracongelado ultracongelada",
    region: "douro alentejo tejo setubal lisboa dao",
    // Said by one store and left out by another, with nothing to contradict.
    alone1: "tablete", alone2: "uht", alone3: "airfryer", alone4: "doc", alone5: "scotch", alone6: "refrigerante",
    alone7: "peninsula", alone8: "dose", alone9: "barrar", alone10: "snack",
  }).flatMap(([group, words]) => words.split(" ").map((w) => [w, group]))
);
/** Two spellings of one thing. */
const SPELLINGS: Record<string, string> = {
  alentejano: "alentejo", alentejana: "alentejo", ultracongelado: "congelado", ultracongelada: "congelado", congelada: "congelado",
  qta: "quinta", qt: "quinta", biologico: "bio", biologica: "bio", organico: "bio", organica: "bio", rosado: "rose", d: "dona", dom: "dona",
};

/** Said twice by one store and once by another, it is still said: "Refrigerante com Gás Cola Coca-Cola", "Vinho Branco ... Vinho Verde". */
const SAID_ONCE = new Set(["cola", "tea", "vinho", "rose", "pala", "batata"]);

/** Labels that make two products different when only one of them has it. */
const TELLING_LABELS = ["bio", "sem-lactose", "sem-gluten", "light", "vegetal", "descongelado"];

/** Farther apart than this in price per kilo or litre, two products are not taken for the same (PRICE_GUARD in matching.ts). */
const PRICE_GAP = 0.4;
/**
 * The same, when only one name says how many are in the pack: Continente's "Ice
 * Tea Pêssego Lipton" of 1.5 litres is a bottle, Auchan's is six cans, and only
 * the price tells. (One of the two mistakes the test of 24 December 2026 found.)
 */
const PRICE_GAP_UNSAID = 0.1;
/** Prices this close count as the same price. */
const PRICE_SAME = 0.02;
/** What only one name says about these must be borne out by the price: a can or a bottle, a Lisboa or a Douro. */
const NEEDS_PRICE = new Set(["container", "region"]);
/** A pack size read from two pages differs by rounding, no more. */
const SIZE_TOLERANCE = 0.02;

function foldWord(word: string): string {
  const w = word.length >= 6 && /[ao]res$/.test(word) ? word.slice(0, -2) : foldPlural(word);
  return SPELLINGS[w] ?? w;
}

/** The words that name a product, in order, with sizes and packaging counts taken out. */
export function nameWords(text: string, store: string): string[] {
  let s = ` ${stripAccents(text).toLowerCase()} `
    .replace(/\bc\/ ?/g, " com ")
    .replace(/\bs\/ ?/g, " sem ")
    .replace(/\b([a-z])\.(?=[a-z]\b)/g, "$1") // V.S.O.P. is VSOP
    .replace(/\(sdr\)/g, " ")
    .replace(/\d+(?:[.,]\d+)?\s*x\s*\d+(?:[.,]\d+)?\s*(?:\(\d+\)\s*)?(?:kg|grs?|g|ml|cl|lt?|un)?\b/g, " ")
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:\(\d+\)\s*)?(?:kg|grs?|g|ml|cl|lt?|un|uni|unidades?|saquetas|saq|capsulas|caps|doses)\b/g, " ")
    .replace(/\bpack (?:de )?\d+\b/g, " ")
    // "sem lactose" is one thing, and never the same as "lactose".
    .replace(/\bsem (?:adicao de |adicionad[oa]s? de )?([a-z]+)(?: adicionad[oa]s?)?/g, " sem_$1 ")
    .replace(/\bcom gas\b/g, " com_gas ")
    .replace(/\bcom alcool\b/g, " ") // what a beer is unless it says otherwise
    .replace(/(\d)[.,](\d)/g, "$1_$2")
    .replace(/(\d)\s?%/g, "$1pc ")
    .replace(/['`´’]/g, "");
  for (const label of HOUSE_LABELS[store] ?? []) s = s.replaceAll(` ${label} `, " ");
  return (s.match(/[a-z0-9_]+/g) ?? []).filter((w) => !FILLERS.has(w) && !(w.length === 1 && /[a-z]/.test(w) && w !== "d")).map(foldWord);
}

/** How many packs the name says, when it does: "4X125G", "Pack 6". */
function packs(name: string): number | null {
  const n = stripAccents(name).toLowerCase();
  const m = /\b(\d+)\s*x\s*\d/.exec(n) ?? /\bpack (?:de )?(\d+)\b/.exec(n);
  return m ? Number(m[1]) : null;
}

interface Prepared {
  p: NamedProduct;
  words: string[];
  brand: Set<string>;
  /** every word of its name and brand */
  said: Set<string>;
  packs: number | null;
}

export function prepare(p: NamedProduct): Prepared {
  const words = nameWords(p.name, p.store).filter((w, i, all) => !SAID_ONCE.has(w) || all.indexOf(w) === i);
  const brand = new Set(nameWords(p.brand ?? "", p.store));
  return { p, words, brand, said: new Set([...words, ...brand]), packs: packs(p.name) };
}

/** The words left when each brand word is taken out once: a "Herdade Grande Grande Reserva" keeps one "grande". */
function beyondBrand(words: string[], brand: Set<string>): string[] {
  const once = new Set(brand);
  return words.filter((w) => !(SAID_ONCE.has(w) ? once.has(w) : once.delete(w)));
}

/** The words of `a` that `b` has not, each as many times as it is missing. */
function missing(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const w of b) left.set(w, (left.get(w) ?? 0) + 1);
  return a.filter((w) => {
    const n = left.get(w) ?? 0;
    if (n > 0) left.set(w, n - 1);
    return n === 0;
  });
}

/**
 * What stands between two products and being the same: an empty list when
 * nothing does, null when they cannot be (another brand or another size).
 *
 * `held` is a pair already proven on an earlier night. What a price had to bear
 * out was borne out then, so a later offer at one store does not undo it - or
 * the comparison would vanish exactly when one store is much cheaper.
 */
export function differences(a: Prepared, b: Prepared, held = false): string[] | null {
  if (isOwnBrand(a.p.brand, a.p.store) || isOwnBrand(b.p.brand, b.p.store)) return null;
  if (!a.p.size || !b.p.size || !sizesMatch(a.p.size, b.p.size, SIZE_TOLERANCE)) return null;
  if (a.packs !== null && b.packs !== null && a.packs !== b.packs) return null;
  const packUnsaid = (a.packs === null) !== (b.packs === null);
  let unsaid = packUnsaid;
  const has = (x: Prepared, w: string) => x.said.has(w);
  const within = (x: Prepared, y: Prepared) => x.brand.size > 0 && [...x.brand].every((w) => has(y, w));
  if (!within(a, b) && !within(b, a)) return null;

  const brand = new Set([...a.brand, ...b.brand]);
  const out = [...brand].filter((w) => !has(a, w) || !has(b, w)); // a range only one of them names
  const wa = beyondBrand(a.words, brand);
  const wb = beyondBrand(b.words, brand);
  // A soft drink is fizzy unless it says otherwise, and "sem gás" is a word of its own.
  const soft = has(a, "refrigerante") || has(b, "refrigerante");
  const told = (w: string) => !(soft && w === "com_gas");
  const onlyA = missing(wa, wb).filter(told);
  const onlyB = missing(wb, wa).filter(told);
  const about = (words: string[]) => new Set(words.map((w) => NEUTRAL[w]).filter(Boolean));
  const saidByA = about(wa);
  const saidByB = about(wb);
  for (const w of onlyA) if (!NEUTRAL[w] || saidByB.has(NEUTRAL[w])) out.push(w);
  for (const w of onlyB) if (!NEUTRAL[w] || saidByA.has(NEUTRAL[w])) out.push(w);
  if ([...onlyA, ...onlyB].some((w) => NEEDS_PRICE.has(NEUTRAL[w]))) unsaid = true;

  for (const l of TELLING_LABELS) if (a.p.labels && b.p.labels && a.p.labels.includes(l) !== b.p.labels.includes(l)) out.push(`label:${l}`);
  // One store's page says frozen and the other's does not say; or our own
  // sorting put the two under different kinds of food: the price must agree.
  if (a.p.labels && b.p.labels && a.p.labels.includes("congelado") !== b.p.labels.includes("congelado")) unsaid = true;
  if (a.p.foodType && b.p.foodType && a.p.foodType !== b.p.foodType) unsaid = true;
  if (a.p.unitPrice !== null && b.p.unitPrice !== null) {
    const hi = Math.max(a.p.unitPrice, b.p.unitPrice);
    if (hi > 0 && (hi - Math.min(a.p.unitPrice, b.p.unitPrice)) / hi > (unsaid && !held ? PRICE_GAP_UNSAID : PRICE_GAP)) out.push("price");
  } else if (unsaid && !held) out.push("price unknown");
  // Six cans of 33 cl against ten of 20 cl: 1.98 and 2 litres.
  if (packUnsaid && !sizesMatch(a.p.size, b.p.size, 0.005)) out.push("pack");
  return out;
}

/** One key for a pair, whichever product comes first. */
export function pairKey(x: string, y: string): string {
  return x <= y ? `${x}|${y}` : `${y}|${x}`;
}

/** A Continente and an Auchan product, each with the barcode it had when the two were read. */
export type TwoCodes = [continente: string, itsCode: string, auchan: string, itsCode: string];

/**
 * Two barcodes read as one product (TWO_BARCODES_READ in data/pair-reviews.ts):
 * which code to take for which. For the matching only; what a store published
 * is never changed in the database.
 *
 * An entry holds only while nothing about it has moved: both products still
 * carry exactly those codes, their names still agree in every word, and neither
 * store sells the other's code as a product of its own (then the two codes are
 * two products: Contraste's red and rose wine, on 24 December 2026).
 */
export function codesReadAsOne(products: (NamedProduct & { storeProductId: string })[], entries: TwoCodes[]): { readAs: Map<string, string>; lapsed: number } {
  const bySku = new Map(products.map((p) => [`${p.store}|${p.storeProductId}`, p]));
  const sold = new Set(products.map((p) => `${p.store}|${matchableEan(p.ean)}`));
  const readAs = new Map<string, string>();
  let lapsed = 0;
  for (const [continente, codeC, auchan, codeA] of entries) {
    const c = bySku.get(`CONTINENTE|${continente}`);
    const a = bySku.get(`AUCHAN|${auchan}`);
    if (!c || !a) continue; // one of them is no longer sold
    const holds =
      matchableEan(c.ean) === codeC && matchableEan(a.ean) === codeA && codeC !== codeA &&
      !sold.has(`CONTINENTE|${codeA}`) && !sold.has(`AUCHAN|${codeC}`) && !readAs.has(codeA) && !readAs.has(codeC) &&
      differences(prepare(c), prepare(a), true)?.length === 0;
    if (holds) readAs.set(codeA, codeC);
    else lapsed++;
  }
  return { readAs, lapsed };
}

export interface WordPair {
  a: NamedProduct;
  b: NamedProduct;
  /** what differs; empty for a proven pair */
  differs: string[];
}

/**
 * Every pair between two stores, proven or nearly (at most `near` differences).
 *
 * A pair is proven only when it is also the ONLY one: when a store sells two
 * products this rule cannot tell apart (Continente lists Gallo's regular and
 * organic oil under one name), none of them is taken, unless they share one
 * barcode and so are one product listed twice.
 */
export function pairByWords(from: NamedProduct[], to: NamedProduct[], near = 0, held: ReadonlySet<string> = new Set()): { proven: WordPair[]; doubtful: WordPair[] } {
  const slot = (s: ParsedSize, shift = 0) => `${s.unit}|${Math.round(Math.log(s.total) / Math.log(1.02)) + shift}`;
  // By size and by every word said: two products with a common brand share at
  // least one of its words.
  const index = new Map<string, Prepared[]>();
  for (const p of to) {
    if (!p.size || p.size.total <= 0 || isOwnBrand(p.brand, p.store)) continue;
    const b = prepare(p);
    for (const w of b.said) {
      const k = `${slot(p.size)}|${w}`;
      const bucket = index.get(k);
      if (bucket) bucket.push(b);
      else index.set(k, [b]);
    }
  }
  const proven: WordPair[] = [];
  const doubtful: WordPair[] = [];
  // Products one word apart, for the price check of siblings below.
  const oneApart: WordPair[] = [];
  for (const p of from) {
    if (!p.size || p.size.total <= 0 || isOwnBrand(p.brand, p.store)) continue;
    const a = prepare(p);
    for (const shift of [-2, -1, 0, 1, 2]) {
      const met = new Set<Prepared>();
      for (const w of a.said) {
        for (const b of index.get(`${slot(p.size, shift)}|${w}`) ?? []) if (b.brand.has(w) || a.brand.has(w)) met.add(b);
      }
      for (const b of met) {
        const differs = differences(a, b, held.has(pairKey(p.id, b.p.id)));
        if (differs === null) continue;
        if (differs.length === 1 && !/^(label|price|pack)/.test(differs[0])) oneApart.push({ a: p, b: b.p, differs });
        if (differs.length > near) continue;
        (differs.length === 0 ? proven : doubtful).push({ a: p, b: b.p, differs });
      }
    }
  }
  const key = (w: WordPair, side: "a" | "b") => (side === "a" ? w.a.id : w.b.id);
  const rivals = (pairs: WordPair[], side: "a" | "b") => {
    const other = side === "a" ? "b" : "a";
    const m = new Map<string, Set<string>>();
    for (const w of pairs) m.set(key(w, side), (m.get(key(w, side)) ?? new Set()).add(matchableEan(w[other].ean) ?? w[other].id));
    return m;
  };
  const alone = (pairs: WordPair[]) => {
    const ofA = rivals(pairs, "a");
    const ofB = rivals(pairs, "b");
    return (w: WordPair) => (ofA.get(w.a.id)?.size ?? 0) <= 1 && (ofB.get(w.b.id)?.size ?? 0) <= 1;
  };
  const first = alone(proven);
  // A store often keeps the old page of a product, without stock, beside the
  // new one (Pingo Doce listed its drinks anew when the bottle deposit began).
  // Of several, the only one on sale is taken, and only at nearly the same price.
  const second = alone(proven.filter((w) => w.a.onSale && w.b.onSale));
  const close = (w: WordPair) =>
    w.a.unitPrice !== null && w.b.unitPrice !== null && Math.abs(w.a.unitPrice - w.b.unitPrice) <= PRICE_GAP_UNSAID * Math.max(w.a.unitPrice, w.b.unitPrice);
  // Same words, prices apart, and a sibling one word away at exactly our price:
  // the store has left that word out, and the sibling is the likelier one
  // (24 Dec 2026: plain rice cakes at 1.49 beside the organic at 1.99, whose
  // name at Continente does not say organic, and the gluten-free at 1.49).
  const equal = (x: NamedProduct, y: NamedProduct) =>
    x.unitPrice !== null && y.unitPrice !== null && Math.abs(x.unitPrice - y.unitPrice) <= PRICE_SAME * Math.max(x.unitPrice, y.unitPrice);
  const nearerA = new Set<string>();
  const nearerB = new Set<string>();
  for (const w of oneApart) if (equal(w.a, w.b)) { nearerA.add(w.a.id); nearerB.add(w.b.id); }
  const outbid = (w: WordPair) =>
    !held.has(pairKey(w.a.id, w.b.id)) && w.a.unitPrice !== null && w.b.unitPrice !== null && !close(w) && (nearerA.has(w.a.id) || nearerB.has(w.b.id));
  const only = (w: WordPair) => !outbid(w) && (first(w) || (w.a.onSale === true && w.b.onSale === true && second(w) && (close(w) || held.has(pairKey(w.a.id, w.b.id)))));
  return {
    proven: proven.filter(only),
    doubtful: [...doubtful, ...proven.filter((w) => !only(w)).map((w) => ({ ...w, differs: ["not the only one"] }))],
  };
}
