import { prisma } from "../../lib/db";
import type { Store } from "@/lib/stores";

/**
 * Rows written per command. Each row carries up to six values, and the
 * database refuses a command with more than about 999 (see BATCH in
 * product-checks.ts), so 100 rows at a time.
 */
const ROWS_PER_WRITE = 100;

async function inSlices<T>(rows: T[], write: (slice: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < rows.length; i += ROWS_PER_WRITE) await write(rows.slice(i, i + ROWS_PER_WRITE));
}

/**
 * The sitemap-date test (agreed with the user on 22 October 2026).
 *
 * Continente's sitemap gives each product a "last modified" date. If that
 * date moves whenever the page changes - the price above all - the nightly
 * could skip the pages whose date has not moved, and read a fraction of the
 * 17,000 it reads now. Nobody knows yet what moves it. So every night two
 * things are kept, and compared after about a week:
 *
 *   SitemapDate  each product's date, whenever it changes
 *   PageChange   what changed on each page the run read: price, name,
 *                brand, size, shelf, promotion, regular price, barcode
 */

/** The fields of a product page that are compared night to night. */
export interface PageFields {
  price: number | null;
  name: string;
  brand: string | null;
  size: string | null;
  shelf: string | null;
  promotion: boolean | null;
  regularPrice: number | null;
  barcode: string | null;
}

const SELECT = {
  storeProductId: true,
  price: true,
  name: true,
  brand: true,
  packageSize: true,
  unit: true,
  categoryPath: true,
  onPromotion: true,
  regularPrice: true,
  ean: true,
} as const;

type Row = {
  storeProductId: string;
  price: number | null;
  name: string;
  brand: string | null;
  packageSize: number | null;
  unit: string | null;
  categoryPath: string | null;
  onPromotion: boolean | null;
  regularPrice: number | null;
  ean: string | null;
};

function fieldsOf(r: Row): PageFields {
  return {
    price: r.price,
    name: r.name,
    brand: r.brand,
    size: r.packageSize === null ? null : `${r.packageSize} ${r.unit ?? ""}`.trim(),
    shelf: r.categoryPath,
    promotion: r.onPromotion,
    regularPrice: r.regularPrice,
    barcode: r.ean,
  };
}

/**
 * A price change that is only a promotion reaching its end: on promotion
 * before, not now, and the new price is exactly the old crossed-out price.
 * On 27 October 2026, 1,864 of Pingo Doce's 2,222 price changes were this, when
 * a campaign ending on 26 October expired - and the price alarm, which takes a
 * third of prices moving at once for a misread number, fired falsely. Pure.
 */
export function isPromotionEnding(before: PageFields, now: PageFields): boolean {
  const cents = (v: number | null) => (v === null ? null : Math.round(v * 100));
  return (
    before.promotion === true &&
    now.promotion !== true &&
    before.regularPrice !== null &&
    now.price !== null &&
    cents(now.price) === cents(before.regularPrice) &&
    cents(before.price) !== cents(now.price)
  );
}

/**
 * A price change that is only a promotion starting: not on promotion before,
 * on promotion now, and the crossed-out price now shown is exactly the old
 * price. On 3 November 2026, 1,037 of Continente's 1,204 price cuts were this,
 * on the same night 1,764 promotions ended. Pure.
 */
export function isPromotionStarting(before: PageFields, now: PageFields): boolean {
  const cents = (v: number | null) => (v === null ? null : Math.round(v * 100));
  return (
    before.promotion !== true &&
    now.promotion === true &&
    before.price !== null &&
    now.regularPrice !== null &&
    cents(now.regularPrice) === cents(before.price) &&
    cents(before.price) !== cents(now.price)
  );
}

/**
 * How many of tonight's price changes were only promotions ending
 * (isPromotionEnding) or starting (isPromotionStarting): the store's doing,
 * not a misread number.
 */
export async function countPromotionTurnover(
  store: Store,
  before: Map<string, PageFields>,
  seenAt: Date
): Promise<{ ended: number; started: number }> {
  const rows = await prisma.catalogueProduct.findMany({ where: { store, lastSeenAt: seenAt }, select: SELECT });
  let ended = 0;
  let started = 0;
  for (const r of rows) {
    const b = before.get(r.storeProductId);
    if (!b) continue;
    const now = fieldsOf(r);
    if (isPromotionEnding(b, now)) ended++;
    else if (isPromotionStarting(b, now)) started++;
  }
  return { ended, started };
}

/** Every product's fields before the run writes over them. */
export async function pageFieldsBefore(store: Store): Promise<Map<string, PageFields>> {
  const rows = await prisma.catalogueProduct.findMany({ where: { store }, select: SELECT });
  return new Map(rows.map((r) => [r.storeProductId, fieldsOf(r)]));
}

const asText = (v: number | string | boolean | null): string | null => (v === null ? null : String(v));

/** The fields that differ, as text. Prices compared in cents. Pure, for the checks. */
export function changedFields(before: PageFields, after: PageFields): { field: string; before: string | null; after: string | null }[] {
  const out: { field: string; before: string | null; after: string | null }[] = [];
  const cents = (v: number | null) => (v === null ? null : Math.round(v * 100));
  for (const field of Object.keys(before) as (keyof PageFields)[]) {
    const a = before[field];
    const b = after[field];
    const same = field === "price" || field === "regularPrice" ? cents(a as number | null) === cents(b as number | null) : a === b;
    if (!same) out.push({ field, before: asText(a), after: asText(b) });
  }
  return out;
}

/**
 * What Auchan's collection keeps of each change. Name and shelf decide a moved
 * product's kind (src/lib/kind-shelf.ts); promotion and regular price since 29
 * December 2026: without them the history has every price paid, but not whether
 * it was an offer. The price itself is in CataloguePrice; its sitemap is not tested.
 */
export const AUCHAN_FIELDS = ["name", "shelf", "promotion", "regularPrice"] as const;

/**
 * Record what changed on every page this run read (lastSeenAt = seenAt),
 * against the fields before the run. A product new tonight has nothing to
 * compare with and is skipped. Returns the count per field.
 *
 * `fields`: only these (AUCHAN_FIELDS). `recordedAt`: the moment to write on the
 * change, when it is not the run's (Auchan's second reading, reread-auchan.ts).
 */
export async function recordPageChanges(
  store: Store,
  before: Map<string, PageFields>,
  seenAt: Date,
  fields?: readonly (keyof PageFields)[],
  recordedAt: Date = seenAt
): Promise<Record<string, number>> {
  const read = await prisma.catalogueProduct.findMany({ where: { store, lastSeenAt: seenAt }, select: SELECT });
  const rows: { store: string; storeProductId: string; field: string; before: string | null; after: string | null; seenAt: Date }[] = [];
  for (const r of read) {
    const was = before.get(r.storeProductId);
    if (!was) continue;
    for (const c of changedFields(was, fieldsOf(r))) if (!fields || (fields as readonly string[]).includes(c.field)) rows.push({ store, storeProductId: r.storeProductId, ...c, seenAt: recordedAt });
  }
  await inSlices(rows, (slice) => prisma.pageChange.createMany({ data: slice }));
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.field] = (counts[r.field] ?? 0) + 1;
  return counts;
}

/**
 * Record each product's sitemap date when it is new or differs from the last
 * one recorded. Returns how many products got a new date tonight and how many
 * were seen for the first time.
 */
export async function recordSitemapDates(
  store: Store,
  lastmod: Map<string, number>,
  seenAt: Date
): Promise<{ changed: number; first: number }> {
  if (lastmod.size === 0) return { changed: 0, first: 0 };
  const latest = new Map<string, number>();
  for (const r of await prisma.sitemapDate.findMany({ where: { store }, select: { storeProductId: true, lastmod: true } })) {
    const t = r.lastmod.getTime();
    if ((latest.get(r.storeProductId) ?? -Infinity) < t) latest.set(r.storeProductId, t);
  }
  const rows: { store: string; storeProductId: string; lastmod: Date; firstSeenAt: Date }[] = [];
  let changed = 0;
  let first = 0;
  for (const [storeProductId, when] of lastmod) {
    const was = latest.get(storeProductId);
    if (was === when) continue;
    if (was === undefined) first++;
    else changed++;
    rows.push({ store, storeProductId, lastmod: new Date(when), firstSeenAt: seenAt });
  }
  await inSlices(rows, (slice) => prisma.sitemapDate.createMany({ data: slice }));
  return { changed, first };
}
