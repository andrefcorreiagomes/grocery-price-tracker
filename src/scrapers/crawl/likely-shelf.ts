import { stripAccents } from "../../lib/text";

/**
 * Where a product probably sits, from its name alone: the shelf of the
 * products we know whose names share the most telling words with it ("bombons
 * de chocolate lindor" - the shelf of the other boxes of chocolates).
 *
 * Only where to LOOK first, never an answer: Continente's AI connection names
 * no shelf, and finding a new product's by searching shelf after shelf takes
 * about 15 requests (continente-connection.ts, findShelf). A right guess takes
 * one or two, and the store's own search still has to list the product there.
 */
const words = (name: string) => [...new Set(stripAccents(name).toLowerCase().match(/[a-z]{3,}/g) ?? [])];

/** How many of the most similar products vote. */
const VOTERS = 7;

export function shelfGuesser(known: { name: string | null; categoryPath: string | null }[]): (name: string) => string | null {
  const shelves: string[] = [];
  const holding = new Map<string, number[]>();
  for (const k of known) {
    if (!k.name || !k.categoryPath) continue;
    const at = shelves.push(k.categoryPath) - 1;
    for (const w of words(k.name)) {
      const list = holding.get(w);
      if (list) list.push(at);
      else holding.set(w, [at]);
    }
  }
  return (name) => {
    const score = new Map<number, number>();
    for (const w of words(name)) {
      const list = holding.get(w) ?? [];
      // A word many products have ("continente") tells little about the shelf.
      const weight = Math.log((shelves.length + 1) / (list.length + 1));
      for (const at of list) score.set(at, (score.get(at) ?? 0) + weight);
    }
    const votes = new Map<string, number>();
    for (const [at, s] of [...score].sort((a, b) => b[1] - a[1]).slice(0, VOTERS)) votes.set(shelves[at], (votes.get(shelves[at]) ?? 0) + s);
    return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
}
