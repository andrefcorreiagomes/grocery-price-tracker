import { prisma } from "./db";
import { isFoodSection } from "./food-types";
import { decideKind } from "./kind-decisions";
import { sameName } from "./same-name";
import { sectionOf } from "./store-sections";

/**
 * Which shelf decides a product's kind, when its store has moved it.
 *
 * Where a name does not say what the product is, its shelf does (step 3 of
 * src/lib/food-types.ts), so a store that moves a product can change its kind:
 * on 22 December 2026 Auchan put 13 of its tartlets, sticks and cookies on the
 * cream-cracker shelf, and they left the comparisons. It had happened on at
 * least five nights since October, each time corrected product by product, and
 * a verified product among them makes the nightly checks fail, which makes the
 * server undo any new code.
 *
 * The rule (the owner's yes, 22 December 2026): a move, with the same name,
 * never takes a kind away and never replaces it by another; it may give one to
 * a product that had none. Replayed on every move recorded since October
 * (2,078; about 300 changed a kind), the kinds GAINED were mostly right - wines
 * and vodkas reaching their own shelf - and the kinds LOST mostly wrong.
 *
 * The moves are the "shelf" rows of PageChange, which every nightly writes.
 * Nothing else is stored: the shelf is worked out again each time with today's
 * rules, so a better rule still reaches a moved product.
 */

/** Only moves from here on count: the kinds given after earlier moves were already reviewed. */
export const KIND_SHELF_SINCE = new Date("2026-12-22T12:00:00Z");

export interface ShelfMove {
  before: string | null;
  after: string | null;
  seenAt: Date;
}

interface Product {
  store: string;
  storeProductId: string;
  name: string;
  categoryPath: string | null;
}

/** A shelf that says what is on it: a food section, not a promotions or seasonal one. */
const saysWhatItHolds = (store: string, shelf: string | null) =>
  isFoodSection(store, shelf) && sectionOf(store, shelf).kind === "food";

/** The shelf that decides after one move from `kept` to `now`. */
function afterMove(p: Product, kept: string | null, now: string | null): string | null {
  const was = decideKind({ ...p, categoryPath: kept }).id;
  if (was === null) return now;
  const is = decideKind({ ...p, categoryPath: now }).id;
  if (is === was) return now;
  if (is !== null && !saysWhatItHolds(p.store, kept)) return now;
  return kept;
}

/** The shelf that decides this product's kind, given its moves, oldest first. Pure. */
export function kindShelf(p: Product, moves: ShelfMove[]): string | null {
  if (moves.length === 0 || !isFoodSection(p.store, p.categoryPath)) return p.categoryPath;
  let shelf = moves[0].before;
  for (const m of moves) shelf = afterMove(p, shelf, m.after);
  // Where it is today, should a move have gone unrecorded.
  return afterMove(p, shelf, p.categoryPath);
}

/**
 * Each product's moves since KIND_SHELF_SINCE, by "STORE\tid". A new name is a
 * new description of the product, so the moves up to it no longer count - but
 * not the same name with other accents, capitals or spacing ("Pera" to "Pêra"):
 * 43 of the 767 renames recorded by 22 December 2026 were only that.
 */
export async function shelfMoves(): Promise<Map<string, ShelfMove[]>> {
  const rows = await prisma.pageChange.findMany({
    where: { seenAt: { gte: KIND_SHELF_SINCE }, field: { in: ["shelf", "name"] } },
    orderBy: { seenAt: "asc" },
  });
  const renamed = new Map<string, number>();
  for (const r of rows) if (r.field === "name" && !sameName(r.before ?? undefined, r.after ?? "")) renamed.set(`${r.store}\t${r.storeProductId}`, r.seenAt.getTime());
  const moves = new Map<string, ShelfMove[]>();
  for (const r of rows) {
    const key = `${r.store}\t${r.storeProductId}`;
    if (r.field !== "shelf" || r.seenAt.getTime() <= (renamed.get(key) ?? -Infinity)) continue;
    const list = moves.get(key) ?? [];
    list.push({ before: r.before, after: r.after, seenAt: r.seenAt });
    moves.set(key, list);
  }
  return moves;
}

/** The rows with `categoryPath` replaced by the shelf that decides their kind. Pure. */
export function onKindShelf<T extends Product>(rows: T[], moves: Map<string, ShelfMove[]>): T[] {
  return rows.map((r) => {
    const mine = moves.get(`${r.store}\t${r.storeProductId}`);
    if (!mine) return r;
    const shelf = kindShelf(r, mine);
    return shelf === r.categoryPath ? r : { ...r, categoryPath: shelf };
  });
}

/**
 * For the nightly log, so a person can look: the products whose kind would be
 * another by the shelf they are on today, and those a move gave a kind. Pure.
 */
export function shelfMoveReport(rows: Product[], moves: Map<string, ShelfMove[]>): { kept: string[]; gained: string[] } {
  const kept: string[] = [];
  const gained: string[] = [];
  for (const r of rows) {
    const mine = moves.get(`${r.store}\t${r.storeProductId}`);
    if (!mine || !isFoodSection(r.store, r.categoryPath)) continue;
    const kind = decideKind({ ...r, categoryPath: kindShelf(r, mine) }).id;
    const today = decideKind(r).id;
    const first = decideKind({ ...r, categoryPath: mine[0].before }).id;
    const line = `${r.store} ${r.storeProductId} ${r.name} | ${mine[0].before} -> ${r.categoryPath} | `;
    if (kind !== today) kept.push(`${line}kept ${kind}, the new shelf says ${today ?? "no kind"}`);
    else if (first === null && kind !== null) gained.push(`${line}had no kind, now ${kind}`);
  }
  return { kept, gained };
}
