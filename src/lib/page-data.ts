import {
  comparisonSlug,
  getBasketLines,
  getComparableFoodTypes,
  getComparisonHistory,
  getFoodTypePage,
  getFreshness,
} from "./grupos";
import { keep } from "./kept";
import type { Store } from "./stores";

/**
 * What the pages read: the answers of grupos.ts, kept in memory (kept.ts). For
 * pages only; a script that has just written to the database must read
 * grupos.ts itself. The answers are shared between visitors: never change one.
 *
 * The stores shown are part of every key, so a store hidden or shown again
 * (hidden-stores.ts) never meets an answer made for the other list.
 */
const keyed = <T>(name: string, stores: readonly Store[], read: () => Promise<T>): Promise<T> =>
  // While developing, a changed file must show at the next reload.
  process.env.NODE_ENV === "development" ? read() : keep(`${name}|${stores.join("+")}`, read);

export const foodList = (stores: readonly Store[]) => keyed("list", stores, () => getComparableFoodTypes(stores));
export const basketLines = (stores: readonly Store[]) => keyed("basket", stores, () => getBasketLines(stores));
export const freshness = (stores: readonly Store[]) => keyed("freshness", stores, () => getFreshness(stores));
export const foodPage = (id: string, stores: readonly Store[]) =>
  keyed(`food ${id}`, stores, () => getFoodTypePage(id, stores));

export async function comparisonHistory(id: string, slug: string, stores: readonly Store[]) {
  // An invented address costs no reading of its own.
  const page = await foodPage(id, stores);
  if (!page?.groups.some((g) => comparisonSlug(g) === slug)) return null;
  return keyed(`history ${id} ${slug}`, stores, () => getComparisonHistory(id, slug, stores));
}
