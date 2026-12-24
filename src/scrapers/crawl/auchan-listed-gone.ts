import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { prisma } from "../../lib/db";
import { stripAccents } from "../../lib/text";
import { classifyAuchanPage, type AuchanPageStatus } from "../auchan";

/**
 * Auchan products its listing shows for sale although their own page is "not
 * found", or says out of stock (24 December 2026).
 *
 * The nightly reads Auchan's listing, which prints a price for every product,
 * and took that as "for sale" (assumption 4.28). Opening the page of every
 * product sold by the kilo on 24 December 2026 (1,193) showed 93 that nobody
 * can buy: 82 "not found", 11 out of stock. Summer nectarines, plums and
 * watermelons, cuts of meat, each still listed at a price that had not moved
 * for weeks. For 10 of the 279 foods sold at Auchan by weight or volume, one of
 * them was the cheapest there: watermelon 1.09 EUR/kg, when the cheapest that
 * can be bought was 2.19. Of 250 packed products from the fresh shelves 8 could
 * not be bought; of 250 from all other shelves 3, two of them only out of stock.
 * So the fresh shelves and everything sold by the kilo are looked at, about
 * 3,200 products.
 *
 * In a browser that page adds: the product "may be available in your usual
 * shop; sign in or choose a shop". So it is not proof of a withdrawal, only
 * that nobody can buy it online without an account and a shop, which is what
 * every other price on the site means. It is recorded as out of stock, never
 * as gone, and its last price is kept.
 *
 * So each night, before the listing is read, some of those pages are opened:
 * every product already found this way (it may be back), and the ones looked at
 * longest ago. While its page says so, the product is recorded as out of stock,
 * whatever the listing shows.
 *
 * The answers are kept in auchan-listed-gone.json (on the server, not in git).
 */

const STATE_FILE = "auchan-listed-gone.json";
/** Pages opened a night, besides those already found gone: 10 minutes at one every 1.5 s, and all of them in 8 nights. */
export const LOOKS_PER_NIGHT = 400;
/** More than this share of the night's pages "gone" is a broken reader or a protection page, not shelves. */
const BELIEVABLE_SHARE = 0.5;
const ENOUGH_TO_JUDGE = 20;

export type Answer = "alive" | "unavailable" | "gone";
export type LookState = Record<string, { checked: string; answer: Answer }>;

/** Where the listing was found wrong: the fresh shelves, and products priced by the kilo anywhere. */
export function worthALook(name: string, shelf: string | null): boolean {
  return /\bkg\b/i.test(stripAccents(name)) || (shelf ?? "").startsWith("produtos-frescos");
}

export function readLookState(file = STATE_FILE): LookState {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as LookState) : {};
}

function writeLookState(state: LookState, file = STATE_FILE) {
  writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 1));
  renameSync(`${file}.tmp`, file);
}

export interface Held {
  storeProductId: string;
  name: string;
  url: string;
  categoryPath: string | null;
  /** out of stock in the database: by the listing's own mark, or by an earlier look */
  unavailable: boolean;
}

/** Tonight's pages: all those found not for sale, then the never or longest-ago looked at. Pure, for the checks. */
export function pagesToLook(held: Held[], state: LookState, limit = LOOKS_PER_NIGHT): Held[] {
  const found = held.filter((h) => state[h.storeProductId] && state[h.storeProductId].answer !== "alive");
  const known = new Set(found.map((h) => h.storeProductId));
  const rest = held
    .filter((h) => !known.has(h.storeProductId) && !h.unavailable && worthALook(h.name, h.categoryPath))
    .sort((a, b) => (state[a.storeProductId]?.checked ?? "").localeCompare(state[b.storeProductId]?.checked ?? "") || a.storeProductId.localeCompare(b.storeProductId));
  return [...found, ...rest.slice(0, limit)];
}

/** The state after tonight's looks; unchanged when too many read as gone to be believed. Pure, for the checks. */
export function afterLooks(
  state: LookState,
  looks: { id: string; status: AuchanPageStatus }[],
  at: string
): { state: LookState; believed: boolean } {
  const answered = looks.filter((l) => l.status !== "unreachable");
  const newlyGone = answered.filter((l) => l.status === "gone" && (state[l.id]?.answer ?? "alive") === "alive").length;
  const news = answered.filter((l) => (state[l.id]?.answer ?? "alive") === "alive").length;
  if (news >= ENOUGH_TO_JUDGE && newlyGone / news > BELIEVABLE_SHARE) return { state, believed: false };
  const next = { ...state };
  for (const l of answered) next[l.id] = { checked: at, answer: l.status as Answer };
  return { state: next, believed: true };
}

export function notForSale(state: LookState): Map<string, Exclude<Answer, "alive">> {
  return new Map(
    Object.entries(state).flatMap(([id, s]) => (s.answer === "alive" ? [] : [[id, s.answer] as const]))
  );
}

export function signFor(answer: Exclude<Answer, "alive">): string {
  return answer === "gone" ? "listed for sale, but its page is not found without choosing a shop" : "listed for sale, but its page says out of stock";
}

/** Open tonight's pages and say which products are not for sale whatever the listing shows. */
export async function lookAtListedPages(store: "AUCHAN"): Promise<Map<string, Exclude<Answer, "alive">>> {
  const rows = await prisma.catalogueProduct.findMany({
    where: { store, delistedAt: null, price: { not: null } },
    select: { storeProductId: true, name: true, url: true, categoryPath: true, unavailableAt: true },
  });
  const state = readLookState();
  const pages = pagesToLook(rows.map((r) => ({ ...r, unavailable: r.unavailableAt !== null })), state);
  const looks: { id: string; status: AuchanPageStatus }[] = [];
  for (const p of pages) looks.push({ id: p.storeProductId, status: (await classifyAuchanPage(p.url)).status });
  const { state: next, believed } = afterLooks(state, looks, new Date().toISOString());
  if (believed) writeLookState(next);
  const out = notForSale(next);
  const count = (s: AuchanPageStatus) => looks.filter((l) => l.status === s).length;
  console.log(
    `listed products' own pages: ${looks.length} opened, ${count("alive")} for sale, ${count("unavailable")} out of stock, ` +
      `${count("gone")} not found, ${count("unreachable")} not read` +
      (believed ? `; ${out.size} listed product(s) taken as out of stock` : " - WARN: too many missing to be believed, tonight's answers not used")
  );
  return out;
}
