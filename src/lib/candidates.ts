import { foldPlural, jaccard, nameTokens, normalizeBrand, normalizeName } from "./text";
import { matchableEan } from "./barcodes";
/**
 * Candidate generation: given the whole catalogue, produce the pairs of
 * products, at different stores, that are worth comparing.
 *
 * This is a cheap-guess stage, not a decision stage. It works mostly from name,
 * brand and listing price; where a barcode is already known, two products
 * sharing it are always paired too (since 25 October 2026). Nothing here is a
 * verdict: `classifyCandidate` in `matching.ts` makes those, later, with the
 * evidence.
 *
 * The problem it solves is quadratic. Scoring every cross-store pair would be
 * ~554 million comparisons; blocking - indexing straight to the small set worth
 * scoring - brings that to ~4.5 million, and runs in seconds in memory. This is
 * standard record linkage, applied rather than invented.
 *
 * I/O-free by design, like `matching.ts`, so it can be tested without a
 * database and reasoned about without a network.
 */

/** Minimum token overlap for a pair to be worth storing (FUZZY_NAME in matching.ts). */
export const MIN_SCORE = 0.45;
/**
 * A token in more than this many products at one store is useless as a block
 * key - "bio", "sem", "com" - and would degenerate into a full scan.
 */
export const TOO_COMMON = 400;
/** How many of a product's rarest tokens to look up when blocking by name. */
export const RAREST_TOKENS = 2;
/** Cap per product per target store, so one product cannot flood the table. */
export const MAX_PER_TARGET = 5;

export interface CatalogueEntry {
  id: string;
  /** the `Store` enum value, as a string - keeps this file free of Prisma */
  store: string;
  name: string;
  brand: string | null;
  price: number | null;
  /** the product's barcode, when known: a shared one always makes a pair */
  ean?: string | null;
}

export interface CandidatePair {
  aId: string;
  bId: string;
  storeA: string;
  storeB: string;
  nameSimilarity: number;
  /** which pass found it: brand, rare name words, or a shared barcode */
  block: "brand" | "token" | "barcode";
  /** larger listing price over smaller; NOT euro per kilo, which needs a size */
  priceRatio: number | null;
}

export interface CandidateStats {
  entries: number;
  pairs: number;
  lookupsByBrand: number;
  lookupsByToken: number;
  /** products for which no target store produced any candidate above the floor */
  withoutCandidate: number;
  blockSize: { median: number; p90: number; p99: number; max: number };
  comparisons: number;
}

/**
 * Each chain's own labels, by store, accent-free and lowercase. Data rather
 * than a hardcoded condition, so a fourth or fifth store is a new entry here and
 * nothing else.
 *
 * Used for two things: skipping the brand block for own-brand products, and
 * removing the chain's name from the PRODUCT name before scoring. The second
 * matters more than it sounds. Stores put their own name in the title, so
 * "Maçã Golden Continente" and "Maçã Golden das Serras" scored 0.40 for no
 * reason but the labels - measured, removing them lifted recall against the
 * known groups from 64% to 81%.
 *
 * Pingo Doce carries several sub-labels because that is how it brands its
 * departments and ranges.
 */
export const HOUSE_LABELS: Record<string, readonly string[]> = {
  // The chains' own ranges, longer names first so that the whole name goes and
  // not only the chain's word in it. Those of 24 December 2026 (assumption
  // 3.12) counted as outside brands: Cozinha Continente (181 products), Da
  // Nossa Pastelaria (117), Comida Fresca (215), Go Active (76), Especial Pingo
  // Doce (67) and Polegar (98), Auchan's lowest-price range.
  CONTINENTE: ["cozinha continente", "da nossa pastelaria", "continente"],
  PINGO_DOCE: ["especial pingo doce", "pingo doce", "comida fresca", "go active", "as nossas planicies", "das serras", "nossa", "nosso"],
  AUCHAN: ["polegar", "auchan"],
};

/**
 * Is this the store's own label? House brands are skipped for brand blocking:
 * "Continente" and "Auchan" are different companies, not a shared brand, so
 * their own-brand products can only be matched on their names. This is a fifth
 * of the catalogue, and the hard part of the problem.
 */
export function isHouseBrand(brand: string | null | undefined, store: string): boolean {
  const normalized = normalizeBrand(brand);
  if (!normalized) return false;
  return (HOUSE_LABELS[store] ?? []).some((label) => normalized.startsWith(normalizeBrand(label)));
}

/**
 * The tokens a product is compared on: its name, minus its own chain's labels,
 * with plurals folded. Both adjustments were measured against the 95 hand-made
 * groups rather than assumed - together they take name-only recall from 64% to
 * 83%. Plurals matter because the stores disagree about number for the same
 * product: "Bifes de Peru" against "BIFE DE PERU" scored 0.40 on that alone.
 * Folding is applied to both sides, so it can only bring genuinely similar
 * names closer.
 */
export function productTokens(name: string, store: string): Set<string> {
  let normalized = normalizeName(name);
  for (const label of HOUSE_LABELS[store] ?? []) {
    normalized = normalized.split(label).join(" ");
  }
  return new Set([...nameTokens(normalized)].map(foldPlural));
}

/**
 * No third-party brand: either the chain's own label, or no brand at all.
 *
 * The two cases behave identically wherever it matters. Auchan leaves the brand
 * empty on 1,267 products, mostly loose fresh produce, and Continente's empty
 * brand means "our own fresh-food range" rather than "unbranded". Neither has a
 * manufacturer behind it, so neither can share a barcode with another chain's
 * equivalent - the codes are assigned by the retailer.
 */
export function isOwnBrand(brand: string | null | undefined, store: string): boolean {
  return normalizeBrand(brand) === "" || isHouseBrand(brand, store);
}

/** A brand usable as a block key: present, and not the store's own label. */
export function blockableBrand(entry: CatalogueEntry): string | null {
  if (isOwnBrand(entry.brand, entry.store)) return null;
  return normalizeBrand(entry.brand);
}

/**
 * Order a pair so the same two products always produce the same row, whichever
 * side found the other. Without this every pair is stored twice.
 */
function canonical(x: Prepared, y: Prepared): [Prepared, Prepared] {
  const xKey = `${x.entry.store}:${x.entry.id}`;
  const yKey = `${y.entry.store}:${y.entry.id}`;
  return xKey <= yKey ? [x, y] : [y, x];
}

interface Prepared {
  entry: CatalogueEntry;
  tokens: Set<string>;
  brandKey: string | null;
}

interface StoreIndex {
  items: Prepared[];
  byBrand: Map<string, number[]>;
  byToken: Map<string, number[]>;
}

function buildIndex(items: Prepared[]): StoreIndex {
  const byBrand = new Map<string, number[]>();
  const byToken = new Map<string, number[]>();

  items.forEach((item, i) => {
    if (item.brandKey) {
      const bucket = byBrand.get(item.brandKey);
      if (bucket) bucket.push(i);
      else byBrand.set(item.brandKey, [i]);
    }
    for (const token of item.tokens) {
      const bucket = byToken.get(token);
      if (bucket) bucket.push(i);
      else byToken.set(token, [i]);
    }
  });

  return { items, byBrand, byToken };
}

/**
 * Candidates for `item` at one other store: the brand block when the brand is
 * real and known there, otherwise the union of the buckets for the product's
 * rarest tokens. Blocking is an accelerator, never a filter - a product whose
 * brand block comes up empty still falls through to the broad pass rather than
 * being abandoned.
 */
function lookup(
  item: Prepared,
  target: StoreIndex
): { indices: number[]; block: "brand" | "token" } {
  if (item.brandKey) {
    const bucket = target.byBrand.get(item.brandKey);
    if (bucket && bucket.length > 0) return { indices: bucket, block: "brand" };
  }

  const ranked = [...item.tokens]
    .map((token) => ({ token, df: target.byToken.get(token)?.length ?? 0 }))
    .filter((t) => t.df > 0)
    .sort((a, b) => a.df - b.df);

  // Prefer rare tokens; fall back to the rarest available if everything this
  // product says about itself is common.
  const usable = ranked.filter((t) => t.df <= TOO_COMMON).slice(0, RAREST_TOKENS);
  const keys = usable.length > 0 ? usable : ranked.slice(0, 1);

  const indices = new Set<number>();
  for (const { token } of keys) {
    for (const i of target.byToken.get(token) ?? []) indices.add(i);
  }
  return { indices: [...indices], block: "token" };
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
}

export function generateCandidates(
  entries: CatalogueEntry[],
  opts: { minScore?: number; maxPerTarget?: number } = {}
): { pairs: CandidatePair[]; stats: CandidateStats } {
  const minScore = opts.minScore ?? MIN_SCORE;
  const maxPerTarget = opts.maxPerTarget ?? MAX_PER_TARGET;

  const byStore = new Map<string, Prepared[]>();
  for (const entry of entries) {
    const prepared: Prepared = {
      entry,
      tokens: productTokens(entry.name, entry.store),
      brandKey: blockableBrand(entry),
    };
    const bucket = byStore.get(entry.store);
    if (bucket) bucket.push(prepared);
    else byStore.set(entry.store, [prepared]);
  }

  const indexes = new Map<string, StoreIndex>();
  for (const [store, items] of byStore) indexes.set(store, buildIndex(items));

  // One entry per unordered pair. Both directions find the same pair, and the
  // score is symmetric, so the only thing to reconcile is provenance: a pair
  // seen through a brand block is the stronger claim and wins.
  const pairs = new Map<string, CandidatePair>();
  const blockSizes: number[] = [];
  let lookupsByBrand = 0;
  let lookupsByToken = 0;
  let withoutCandidate = 0;
  let comparisons = 0;

  for (const [store, items] of byStore) {
    for (const item of items) {
      let found = false;

      for (const [otherStore, target] of indexes) {
        if (otherStore === store) continue;

        const { indices, block } = lookup(item, target);
        if (indices.length === 0) continue;
        blockSizes.push(indices.length);
        if (block === "brand") lookupsByBrand++;
        else lookupsByToken++;

        const scored: { other: Prepared; score: number }[] = [];
        for (const i of indices) {
          const other = target.items[i];
          comparisons++;
          const score = jaccard(item.tokens, other.tokens);
          if (score >= minScore) scored.push({ other, score });
        }

        scored.sort((x, y) => y.score - x.score);
        for (const { other, score } of scored.slice(0, maxPerTarget)) {
          found = true;
          const [a, b] = canonical(item, other);
          const key = `${a.entry.id}|${b.entry.id}`;
          const existing = pairs.get(key);
          if (existing && !(existing.block === "token" && block === "brand")) continue;

          const prices = [a.entry.price, b.entry.price];
          const priceRatio =
            prices[0] !== null && prices[1] !== null && Math.min(prices[0], prices[1]) > 0
              ? Math.max(prices[0], prices[1]) / Math.min(prices[0], prices[1])
              : null;

          pairs.set(key, {
            aId: a.entry.id,
            bId: b.entry.id,
            storeA: a.entry.store,
            storeB: b.entry.store,
            nameSimilarity: score,
            block,
            priceRatio,
          });
        }
      }

      if (!found) withoutCandidate++;
    }
  }

  // Products sharing a usable barcode are always paired, whatever their names:
  // name blocking alone never proposed 844 of 5,841 Continente-Auchan pairs
  // with the same barcode on 25 October 2026 ("Queijo Flamengo sem Lactose
  // Fatiado Limiano" against "QUEIJO LIMIANO FATIAS 2X200G"), so identical
  // products were never compared (assumption 6.7).
  const byEan = new Map<string, Prepared[]>();
  for (const items of byStore.values()) {
    for (const item of items) {
      const ean = matchableEan(item.entry.ean);
      if (!ean) continue;
      const bucket = byEan.get(ean);
      if (bucket) bucket.push(item);
      else byEan.set(ean, [item]);
    }
  }
  for (const group of byEan.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        if (group[i].entry.store === group[j].entry.store) continue;
        const [a, b] = canonical(group[i], group[j]);
        const key = `${a.entry.id}|${b.entry.id}`;
        if (pairs.has(key)) continue;
        const prices = [a.entry.price, b.entry.price];
        pairs.set(key, {
          aId: a.entry.id,
          bId: b.entry.id,
          storeA: a.entry.store,
          storeB: b.entry.store,
          nameSimilarity: jaccard(a.tokens, b.tokens),
          block: "barcode",
          priceRatio:
            prices[0] !== null && prices[1] !== null && Math.min(prices[0], prices[1]) > 0
              ? Math.max(prices[0], prices[1]) / Math.min(prices[0], prices[1])
              : null,
        });
      }
    }
  }

  blockSizes.sort((a, b) => a - b);

  return {
    pairs: [...pairs.values()],
    stats: {
      entries: entries.length,
      pairs: pairs.size,
      lookupsByBrand,
      lookupsByToken,
      withoutCandidate,
      blockSize: {
        median: percentile(blockSizes, 0.5),
        p90: percentile(blockSizes, 0.9),
        p99: percentile(blockSizes, 0.99),
        max: blockSizes[blockSizes.length - 1] ?? 0,
      },
      comparisons,
    },
  };
}
