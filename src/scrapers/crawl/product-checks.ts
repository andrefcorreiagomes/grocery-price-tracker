import { prisma } from "../../lib/db";
import type { Verdict } from "@/generated/prisma/client";
import type { Store } from "@/lib/stores";
import { nonFoodCatastropheReason } from "./reidentification";
import { matchableEan } from "../../lib/barcodes";
import { recordPrices } from "./price-history";

/**
 * The record of product ids we opened and decided not to keep.
 *
 * Continente publishes ~101,000 product ids and we track ~17,000 of them as
 * food. Finding out what the other ~84,000 are costs one request each, about 24
 * hours in total - and until now that answer was thrown away, so every discovery
 * run paid the full 24 hours again. Writing the verdict down turns discovery
 * into a set subtraction plus a handful of fetches for whatever is new.
 *
 * Food deliberately lives in `CatalogueProduct` and nowhere else, so a product
 * has exactly one home and the two tables cannot disagree about it.
 */

/**
 * Ids per query. The database refuses a list longer than about 996 ids
 * (measured 22 October 2026), so every write that takes a list of products
 * goes through `forEachBatch`. Before that date three of them did not, and the
 * safety brakes - which touch every product of a bad night at once, well over
 * a thousand - would have stopped the run at the moment they were protecting it.
 */
export const BATCH = 500;

/** Run `work` on `ids` in slices of BATCH, adding up what each slice returns. */
export async function forEachBatch(ids: string[], work: (slice: string[]) => Promise<number | void>): Promise<number> {
  let total = 0;
  for (let i = 0; i < ids.length; i += BATCH) total += (await work(ids.slice(i, i + BATCH))) ?? 0;
  return total;
}

/** How long a verdict is trusted before it goes back in the queue. */
export const RECHECK_AFTER_DAYS = 90;

export interface CheckResult {
  storeProductId: string;
  url: string;
  verdict: Verdict;
  name?: string | null;
  categoryPath?: string | null;
}

/** Every id we have already judged, for subtracting from the sitemap. */
export async function checkedIds(store: Store): Promise<Set<string>> {
  const rows = await prisma.productCheck.findMany({
    where: { store },
    select: { storeProductId: true },
  });
  return new Set(rows.map((r) => r.storeProductId));
}

/**
 * Write verdicts. Re-judging an id updates it in place and bumps `checkCount`
 * rather than adding a row, so the table stays one row per product and the
 * count doubles as "how many times have we come back to this".
 */
export async function recordChecks(
  store: Store,
  results: CheckResult[],
  checkedAt: Date
): Promise<{ written: number; notFood: number; dead: number }> {
  let notFood = 0;
  let dead = 0;

  for (const r of results) {
    if (r.verdict === "NOT_FOOD") notFood++;
    else dead++;

    await prisma.productCheck.upsert({
      where: { store_storeProductId: { store, storeProductId: r.storeProductId } },
      create: {
        store,
        storeProductId: r.storeProductId,
        url: r.url,
        verdict: r.verdict,
        name: r.name ?? null,
        categoryPath: r.categoryPath ?? null,
        checkedAt,
      },
      update: {
        url: r.url,
        verdict: r.verdict,
        name: r.name ?? null,
        categoryPath: r.categoryPath ?? null,
        checkedAt,
        checkCount: { increment: 1 },
      },
    });
  }

  return { written: results.length, notFood, dead };
}

export interface CheckTotals {
  notFood: number;
  dead: number;
  total: number;
}

/** How the rejected ids break down, for the report. */
export async function checkTotals(store: Store): Promise<CheckTotals> {
  const [notFood, dead] = await Promise.all([
    prisma.productCheck.count({ where: { store, verdict: "NOT_FOOD" } }),
    prisma.productCheck.count({ where: { store, verdict: "DEAD" } }),
  ]);
  return { notFood, dead, total: notFood + dead };
}

/** The ProductCheck totals recorded by the most recent run before `before`. */
export async function previousCheckTotals(
  store: Store,
  before: Date
): Promise<CheckTotals | null> {
  const run = await prisma.crawlRun.findFirst({
    where: { store, checkNotFood: { not: null }, startedAt: { lt: before } },
    orderBy: { startedAt: "desc" },
    select: { checkNotFood: true, checkDead: true },
  });
  if (run?.checkNotFood == null || run.checkDead == null) return null;
  return { notFood: run.checkNotFood, dead: run.checkDead, total: run.checkNotFood + run.checkDead };
}

export interface CheckTotalsChange extends CheckTotals {
  previousTotal: number | null;
  /** signed change against the previous run, null when nothing to compare */
  percent: number | null;
  /** rows that left tonight because their product turned out to be food (clearChecks) */
  movedToFood: number;
  /**
   * How far the table fell beyond the rows clearChecks moved out; 0 on a normal
   * night. Those are the only rows that may leave, so anything above 0 is rows
   * lost, which is worth flagging at once.
   */
  missing: number;
}

/**
 * Attach the previous run's totals. Kept pure and separate from the read so the
 * arithmetic - which is where the edge cases live - can be tested without a
 * database.
 */
export function compareCheckTotals(
  now: CheckTotals,
  previous: CheckTotals | null,
  movedToFood: number
): CheckTotalsChange {
  const previousTotal = previous?.total ?? null;
  const percent =
    previousTotal === null || previousTotal === 0
      ? null
      : (100 * (now.total - previousTotal)) / previousTotal;
  return {
    ...now,
    previousTotal,
    percent,
    movedToFood,
    missing: previousTotal === null ? 0 : Math.max(0, previousTotal - movedToFood - now.total),
  };
}

/**
 * Remove the verdicts of ids that turned out to be food after all, now that they
 * live in CatalogueProduct.
 *
 * An id belongs in exactly one of the two tables. Without this, a non-food id
 * re-checked after 90 days and found to be food went into the catalogue but
 * kept its old verdict - and its old date, so it counted as stale again and was
 * re-fetched every single night.
 */
export async function clearChecks(store: Store, storeProductIds: string[]): Promise<number> {
  return forEachBatch(storeProductIds, async (slice) =>
    (await prisma.productCheck.deleteMany({ where: { store, storeProductId: { in: slice } } })).count
  );
}

/**
 * Verdicts old enough to be worth asking again. A delisted product can come
 * back and a non-food item can be recategorised; without this the table would
 * slowly become a way of being permanently wrong.
 */
export async function staleChecks(
  store: Store,
  limit: number,
  now: Date
): Promise<{ storeProductId: string; url: string; checkedShelf: string | null; knownShelf: string | null }[]> {
  const cutoff = new Date(now.getTime() - RECHECK_AFTER_DAYS * 86_400_000);
  const rows = await prisma.productCheck.findMany({
    where: { store, checkedAt: { lt: cutoff } },
    select: { storeProductId: true, url: true, categoryPath: true },
    orderBy: { checkedAt: "asc" },
    take: limit,
  });
  return rows.map((r) => ({ storeProductId: r.storeProductId, url: r.url, checkedShelf: r.categoryPath, knownShelf: r.categoryPath }));
}

/**
 * How often a verdict the rules now call food is asked again while it cannot
 * be settled: weekly. 6, not 7: a verdict is stamped with the night's start
 * time, so "7 days before tonight's start" falls a few seconds AFTER last
 * week's stamp and the product would wait an eighth night - the poularde of
 * 16 December 2026 would have missed 23 December and come up on Christmas Eve.
 */
export const RULES_CHANGED_RECHECK_DAYS = 6;

/**
 * "Not food" verdicts that today's rules would call food, judged on the shelf
 * and name they recorded: the rules have changed since (a shelf marked food, a
 * new food word), so they are asked again at once instead of after
 * RECHECK_AFTER_DAYS. Without this a fixed rule waited up to 90 days: the
 * capon rejected on 5 November 2026 was due again on 3 February, after
 * Christmas. One that cannot be settled (out of stock, its shelf unknown) is
 * asked again every RULES_CHANGED_RECHECK_DAYS. Oldest verdict first.
 */
export async function verdictsNowFood(
  store: Store,
  isFood: (categoryPath: string | null, name: string) => boolean,
  limit: number,
  now: Date
): Promise<{ storeProductId: string; url: string; checkedShelf: string | null }[]> {
  const cutoff = new Date(now.getTime() - RULES_CHANGED_RECHECK_DAYS * 86_400_000);
  const rows = await prisma.productCheck.findMany({
    where: { store, verdict: "NOT_FOOD", checkedAt: { lt: cutoff } },
    select: { storeProductId: true, url: true, categoryPath: true, name: true },
    orderBy: { checkedAt: "asc" },
  });
  return rows
    .filter((r) => r.categoryPath !== null && isFood(r.categoryPath, r.name ?? ""))
    .slice(0, limit)
    .map((r) => ({ storeProductId: r.storeProductId, url: r.url, checkedShelf: r.categoryPath }));
}

/** How soon a "gone" number the store's list names is asked about again, while it stays unsettled: a name that suggests food, and any other. */
export const GONE_LISTED_RECHECK_DAYS = { food: RULES_CHANGED_RECHECK_DAYS, other: 30 };

/**
 * "Gone" verdicts whose number the store's own list names today, asked again
 * before the others (the owner's yes, 23 December 2026). That day 2,086
 * Continente numbers judged gone, most in October, were in its list; all 100
 * asked at random existed, 83 were for sale and 38 were food or drink (cod,
 * chickpeas, chocolates, wine). Waiting their turn among some 87,700 verdicts,
 * at 300 a night, would have taken most of a year.
 *
 * Those whose name suggests food first, then the oldest look. The address is
 * the list's, which is newer than ours.
 */
export async function goneButListed(
  store: Store,
  published: ReadonlyMap<string, string>,
  looksLikeFood: (url: string) => boolean,
  limit: number,
  now: Date
): Promise<{ storeProductId: string; url: string }[]> {
  const before = (days: number) => now.getTime() - days * 86_400_000;
  const rows = await prisma.productCheck.findMany({
    where: { store, verdict: "DEAD", checkedAt: { lt: new Date(before(GONE_LISTED_RECHECK_DAYS.food)) } },
    select: { storeProductId: true, checkedAt: true },
    orderBy: { checkedAt: "asc" },
  });
  const due = rows.flatMap((r) => {
    const url = published.get(r.storeProductId);
    if (url === undefined) return [];
    const food = looksLikeFood(url);
    return food || r.checkedAt.getTime() < before(GONE_LISTED_RECHECK_DAYS.other) ? [{ storeProductId: r.storeProductId, url, food }] : [];
  });
  return [...due.filter((d) => d.food), ...due.filter((d) => !d.food)].slice(0, limit).map(({ storeProductId, url }) => ({ storeProductId, url }));
}

/** The first `limit` of several lists put one after another, each product once. Pure. */
export function firstOfEach<T extends { storeProductId: string }>(limit: number, ...lists: T[][]): T[] {
  const seen = new Set<string>();
  return lists.flat().filter((t) => !seen.has(t.storeProductId) && seen.add(t.storeProductId)).slice(0, limit);
}

/**
 * Verdicts asked again that could not be settled: they keep their verdict and
 * go to the back of the re-check queue (staleChecks takes the oldest first).
 */
export async function touchCheckRows(store: Store, ids: string[], at: Date): Promise<void> {
  for (let i = 0; i < ids.length; i += 500) {
    await prisma.productCheck.updateMany({ where: { store, storeProductId: { in: ids.slice(i, i + 500) } }, data: { checkedAt: at } });
  }
}

/**
 * Delisted products due a second look (delistedRecheckDue: 7 and 30 days after
 * delisting, then every 90), oldest look first. They are excluded from the nightly queue - re-fetching a page we know is gone,
 * every night, forever, is the thing `lastCheckedAt` exists to prevent - but
 * they should not be abandoned entirely either.
 *
 * `published`: the store's own list, when tonight's is trusted. A product
 * delisted as gone that it names is looked at every week, not at 30 and 90
 * days, for the reason in goneButListed (43 of them on 23 December 2026).
 */
export async function staleDelisted(
  store: Store,
  limit: number,
  now: Date,
  published?: ReadonlyMap<string, string>
): Promise<{ storeProductId: string; url: string; knownShelf: string | null }[]> {
  const week = now.getTime() - GONE_LISTED_RECHECK_DAYS.food * 86_400_000;
  // Read in full and decided here: the rule compares two dates of one row,
  // which a database filter cannot. A few thousand rows at most.
  // Never a product set aside as "replaced": its address belongs to its product
  // number, and the number now belongs to the product that replaced it. Looking
  // again read the new product's page into the old row and brought it back to
  // life - 68 Continente products were in the catalogue twice on 25 October
  // 2026 (assumption 2.13).
  const rows = await prisma.catalogueProduct.findMany({
    // (an explicit null: "not replaced" alone would also drop rows with no reason)
    where: { store, delistedAt: { not: null }, OR: [{ delistReason: null }, { delistReason: { not: "replaced" } }] },
    select: { storeProductId: true, url: true, categoryPath: true, delistedAt: true, delistReason: true, lastCheckedAt: true },
  });
  return rows
    .filter(
      (r) =>
        delistedRecheckDue(r.delistedAt as Date, r.lastCheckedAt, now) ||
        (r.delistReason === "gone" && published?.has(r.storeProductId) === true && (r.lastCheckedAt?.getTime() ?? 0) < week)
    )
    .sort((a, b) => (a.lastCheckedAt?.getTime() ?? 0) - (b.lastCheckedAt?.getTime() ?? 0))
    .slice(0, limit)
    .map((r) => ({ storeProductId: r.storeProductId, url: r.url, knownShelf: r.categoryPath }));
}

/** Days after delisting on which a product is looked at again, before the RECHECK_AFTER_DAYS rhythm. */
export const EARLY_RECHECK_DAYS = [7, 30];

/**
 * Is a delisted product due a second look?
 *
 * Once 7 days after it was delisted, once at 30, then every RECHECK_AFTER_DAYS
 * (90). Decided with the user on 22 October 2026, after Continente's "Queijo
 * Grana Padano Continente" was delisted that night - three nights its page sent
 * the visitor to the home page - and was on sale again, in stock, the same day.
 * Continente answers "not for sale right now" the way it answers "gone", and
 * seasonal fruit (watermelon, peaches) leaves and returns; under the 90-day
 * rule alone, a product back in stock stayed off the site for three months.
 * Pingo Doce and Auchan need none of this: they read their whole store every
 * night, so a product that returns is seen again at once.
 */
export function delistedRecheckDue(delistedAt: Date, lastCheckedAt: Date | null, now: Date): boolean {
  const day = 86_400_000;
  if (lastCheckedAt === null) return true;
  for (const d of EARLY_RECHECK_DAYS) {
    const at = delistedAt.getTime() + d * day;
    if (now.getTime() >= at && lastCheckedAt.getTime() < at) return true;
  }
  return lastCheckedAt.getTime() < now.getTime() - RECHECK_AFTER_DAYS * day;
}

/**
 * At most this share of the products we hold may vanish from a store's own
 * product list in one night before we stop believing the list. A store does
 * not drop a twentieth of its range overnight; a truncated or broken list does.
 */
export const MAX_SHARE_MISSING = 0.05;

/**
 * Which of the products we hold the store's own product list no longer names,
 * and whether that many is believable. Pure, so the guard is tested without a
 * database.
 */
export function missingFromList(
  held: string[],
  listed: Set<string>
): { missing: string[]; believable: boolean } {
  const missing = held.filter((id) => !listed.has(id));
  return { missing, believable: held.length === 0 || missing.length <= MAX_SHARE_MISSING * held.length };
}

/**
 * Record that a product page did not answer.
 *
 * Only a page that actually said the product is gone should land here - a 5xx
 * or a socket error means we could not tell, and counting those would let one
 * bad night mark thousands of products delisted. Three consecutive nights sets
 * `delistedAt`, which drops the product out of the nightly queue and is what a
 * user-facing catalogue would filter on. Nothing is deleted: the row and its
 * whole price history stay.
 */
export const DEAD_NIGHTS_BEFORE_DELISTING = 3;

export async function recordDead(
  store: Store,
  storeProductIds: string[],
  checkedAt: Date
): Promise<{ delisted: string[] }> {
  const delisted: string[] = [];

  for (const storeProductId of storeProductIds) {
    const row = await prisma.catalogueProduct.update({
      where: { store_storeProductId: { store, storeProductId } },
      data: { deadCount: { increment: 1 }, lastCheckedAt: checkedAt },
      select: { deadCount: true, delistedAt: true, supersededById: true },
    });

    if (row.deadCount >= DEAD_NIGHTS_BEFORE_DELISTING && row.delistedAt === null) {
      await prisma.catalogueProduct.update({
        where: { store_storeProductId: { store, storeProductId } },
        // Gone, unless it already came back under a new id (reidentification.ts).
        data: { delistedAt: checkedAt, delistReason: row.supersededById ? "replaced" : "gone" },
      });
      delisted.push(storeProductId);
    }
  }

  return { delisted };
}

/**
 * A product we hold that is still live but has left the food sections. It stops
 * being tracked immediately rather than after three nights: the page answered,
 * so there is nothing uncertain about it.
 *
 * One already delisted, looked at again and still not food, keeps the date it
 * left: the 7, 30 and 90 days are counted from it (delistedRecheckDue). Until
 * 22 December 2026 each look wrote tonight's date over it, so such a product
 * was due again a week later, every week for ever, and the date was lost (121
 * supplements of 10 December had 17 December).
 */
export async function recordRecategorised(
  store: Store,
  storeProductIds: string[],
  checkedAt: Date
): Promise<void> {
  await forEachBatch(storeProductIds, async (slice) => {
    await prisma.catalogueProduct.updateMany({
      where: { store, delistedAt: null, storeProductId: { in: slice } },
      data: { delistedAt: checkedAt, delistReason: "not-food", lastCheckedAt: checkedAt },
    });
    await prisma.catalogueProduct.updateMany({
      where: { store, delistedAt: { lt: checkedAt }, storeProductId: { in: slice } },
      data: { delistReason: "not-food", lastCheckedAt: checkedAt },
    });
  });
}

/**
 * Stop tracking the products among `storeProductIds` that we hold as live, when
 * a crawl saw them on the store and data/store-sections.ts left them out - a
 * supplements shelf, or a mixed-aisle product not recognised as food. The same
 * marker as `recordRecategorised`, for the same reason: the store still sells
 * them, they are just not food we compare. Returns how many were marked.
 */
export async function stopTrackingLeftOut(
  store: Store,
  storeProductIds: string[],
  checkedAt: Date
): Promise<number> {
  return forEachBatch(storeProductIds, async (slice) =>
    (
      await prisma.catalogueProduct.updateMany({
        where: { store, delistedAt: null, storeProductId: { in: slice } },
        data: { delistedAt: checkedAt, delistReason: "not-food", lastCheckedAt: checkedAt },
      })
    ).count
  );
}

/**
 * Keep barcodes read from product pages that a crawl opened for another reason
 * (Auchan's check of products missing from its walk). Written only where no
 * barcode is known: a known one that differs is the business of the identity
 * checks in persist.ts, not of a side read. Returns how many were written.
 */
export async function fillBarcodes(
  store: Store,
  seen: { storeProductId: string; barcode: string }[],
  checkedAt: Date
): Promise<number> {
  let filled = 0;
  for (const s of seen) {
    const { count } = await prisma.catalogueProduct.updateMany({
      where: { store, storeProductId: s.storeProductId, eanNormalized: null },
      data: { ean: s.barcode, eanNormalized: matchableEan(s.barcode), enrichedAt: checkedAt },
    });
    filled += count;
  }
  return filled;
}

/** The products among `ids` that we hold and still track, with their names. */
export async function heldLive(store: Store, ids: string[]): Promise<{ storeProductId: string; name: string }[]> {
  const held: { storeProductId: string; name: string }[] = [];
  await forEachBatch(ids, async (slice) => {
    held.push(
      ...(await prisma.catalogueProduct.findMany({
        where: { store, delistedAt: null, storeProductId: { in: slice } },
        select: { storeProductId: true, name: true },
      }))
    );
  });
  return held;
}

/**
 * Stop tracking the products we hold that a crawl SAW in a section
 * data/store-sections.ts decides is not food - they moved there, as Auchan's
 * baby food did around 31 August 2026. Unless an implausible share of what we
 * hold moved at once (the store's non-food brake, brakes.ts): that is the
 * store renaming its shelves or our reading breaking, so nothing is marked and
 * the reason comes back for the report.
 *
 * Until 22 October 2026 only Continente and Pingo Doce did this. Auchan skipped
 * such a product without stopping it, so it looked missing every night, its
 * page answered, and the report called it a hole in the walk.
 */
export async function stopTrackingMovedOut(
  store: Store,
  seenInNonFood: string[],
  live: number,
  checkedAt: Date
): Promise<{ stopped: { storeProductId: string; name: string }[]; refused: string | null }> {
  const moved = await heldLive(store, seenInNonFood);
  const refused = nonFoodCatastropheReason({ nonFood: moved.length, attempted: live, store });
  if (refused) return { stopped: [], refused };
  await stopTrackingLeftOut(store, moved.map((m) => m.storeProductId), checkedAt);
  return { stopped: moved, refused: null };
}

/**
 * Record that a product page answered but the product is not for sale right
 * now: listed but unavailable (out of stock). Stamps `unavailableAt`, which the
 * next crawl re-checks (see UNAVAILABLE_RECHECK_DAYS), and touches the clock.
 *
 * Kept, never counted as gone, and the dead-night counter reset, because the
 * page answered. The last price stays: the marker alone keeps the product out
 * of the comparisons (the owner's rule, 1 November 2026: "if it has a price,
 * save its price, but mark it out of stock"). From 22 October to 1 November
 * 2026 the price was erased here instead. Since 2 November 2026 the spell out
 * of stock is recorded in the price history as well.
 */
export async function recordUnavailable(
  store: Store,
  storeProductIds: string[],
  checkedAt: Date
): Promise<void> {
  await forEachBatch(storeProductIds, async (slice) => {
    await prisma.catalogueProduct.updateMany({
      where: { store, storeProductId: { in: slice } },
      data: { unavailableAt: checkedAt, lastCheckedAt: checkedAt, deadCount: 0 },
    });
    // And in the price history, so the days out of stock show there too. With
    // the last price held: the page's own is not read here (assumption 2.33).
    const rows = await prisma.catalogueProduct.findMany({
      where: { store, storeProductId: { in: slice } },
      select: { id: true, price: true },
    });
    await recordPrices(
      rows.map((r) => ({
        productId: r.id,
        price: r.price,
        availability: "not_for_sale" as const,
        availabilitySign: "missing from the listing; its page says not for sale",
      })),
      checkedAt
    );
  });
}

/**
 * How long an "unavailable" verdict is trusted before the page is re-checked.
 * Zero: every crawl looks again, until the product is back in stock or its page
 * says it is gone (decided by the user, 18 October 2026; it was 14).
 */
export const UNAVAILABLE_RECHECK_DAYS = 0;

/** Mark an attempt without judging it - used when the failure was transient. */
export async function touchChecked(
  store: Store,
  storeProductIds: string[],
  checkedAt: Date
): Promise<void> {
  await forEachBatch(storeProductIds, async (slice) => {
    await prisma.catalogueProduct.updateMany({
      where: { store, storeProductId: { in: slice } },
      data: { lastCheckedAt: checkedAt },
    });
  });
}
