import { prisma } from "../lib/db";
import { STORE_LIST } from "../lib/stores";

/**
 * `npm run check:prices`: prices that at least doubled or halved in the last
 * night of each store (assumption 8.4, 24 December 2026).
 *
 * A misread page - a price per 100 g taken for one per kilo, a pack for a unit -
 * shows as a sudden large change. The crawls only warned when MANY prices moved
 * at once, so one night's handful passed unseen. Measured from 1 November to 24
 * December 2026: on an ordinary night a store has about 5 such changes, and
 * Pingo Doce about 285 on the nights its promotions change.
 *
 * Reads the database only; no request, no write. Two answers:
 *   - the changes nothing we hold explains, listed for a person to look at;
 *   - an alarm (the step "needs a look") when a store has far more large
 *     changes than on any of its own last 30 nights.
 */

export const LARGE_CHANGE = 2;
export const NIGHTS_COMPARED = 30;
/** An alarm needs at least this many, whatever the past nights had. */
export const ALARM_AT_LEAST = 50;
const LISTED = 40;

export interface Period {
  price: number | null;
  firstSeenAt: number;
}
export interface LargeChange {
  at: number;
  before: number;
  now: number;
  /** this price was charged before, or the product is on promotion now: an offer starting or ending */
  explained: boolean;
}

/** The large changes in one product's price history (oldest first). Pure, for the checks. */
export function largeChanges(history: Period[], onPromotionNow: boolean): LargeChange[] {
  const out: LargeChange[] = [];
  const priced = history.filter((p): p is Period & { price: number } => p.price !== null && p.price > 0);
  for (let i = 1; i < priced.length; i++) {
    const before = priced[i - 1].price;
    const now = priced[i].price;
    if (now < before * LARGE_CHANGE && now > before / LARGE_CHANGE) continue;
    const chargedBefore = priced.slice(0, i - 1).some((p) => Math.abs(p.price - now) < 0.005);
    const offerNow = i === priced.length - 1 && now < before && onPromotionNow;
    out.push({ at: priced[i].firstSeenAt, before, now, explained: chargedBefore || offerNow });
  }
  return out;
}

/** Far more large changes than on any of the store's own past nights. */
export function isPriceAlarm(tonight: number, past: number[]): boolean {
  if (past.length < 5) return false;
  return tonight >= ALARM_AT_LEAST && tonight > 2 * Math.max(...past);
}

async function main() {
  const words: string[] = [];
  let alarm = false;
  for (const store of STORE_LIST) {
    const runs = await prisma.crawlRun.findMany({
      where: { store: store.id },
      orderBy: { startedAt: "desc" },
      take: NIGHTS_COMPARED + 1,
      select: { startedAt: true },
    });
    if (runs.length === 0) continue;
    const nights = runs.map((r) => r.startedAt.getTime());
    // One joined query: Prisma asks for related rows by listing every id, more than SQLite accepts here.
    const rows = await prisma.$queryRaw<{ id: string; name: string; onPromotion: unknown; price: number | null; firstSeenAt: string | Date }[]>`
      SELECT c.storeProductId AS id, c.name, c.onPromotion, p.price, p.firstSeenAt
      FROM CatalogueProduct c JOIN CataloguePrice p ON p.productId = c.id
      WHERE c.store = ${store.id}
      ORDER BY c.id, p.firstSeenAt`;
    const products = new Map<string, { name: string; onPromotion: boolean; history: Period[] }>();
    for (const r of rows) {
      const p = products.get(r.id) ?? { name: r.name, onPromotion: Boolean(Number(r.onPromotion ?? 0)), history: [] };
      p.history.push({ price: r.price, firstSeenAt: new Date(r.firstSeenAt).getTime() });
      products.set(r.id, p);
    }
    const count = new Map<number, number>(nights.map((n) => [n, 0]));
    const tonight: (LargeChange & { id: string; name: string })[] = [];
    for (const [id, p] of products) {
      for (const c of largeChanges(p.history, p.onPromotion)) {
        if (count.has(c.at)) count.set(c.at, (count.get(c.at) as number) + 1);
        if (c.at === nights[0]) tonight.push({ ...c, id, name: p.name });
      }
    }
    const past = nights.slice(1).map((n) => count.get(n) as number);
    const odd = tonight.filter((c) => !c.explained).sort((a, b) => Math.max(b.now / b.before, b.before / b.now) - Math.max(a.now / a.before, a.before / a.now));
    const loud = isPriceAlarm(tonight.length, past);
    if (loud) alarm = true;
    const usual = [...past].sort((a, b) => a - b)[Math.floor(past.length / 2)] ?? 0;
    words.push(`${store.name} ${tonight.length}${loud ? " (ALARM: far above usual)" : ""}, ${odd.length} unexplained`);

    console.log(`\n${store.name}, night of ${runs[0].startedAt.toISOString().slice(0, 16)} UTC: ${tonight.length} price(s) at least doubled or halved` +
      ` (its last ${past.length} nights: usually ${usual}, at most ${Math.max(0, ...past)})`);
    if (loud) console.log("  ALARM: more than twice its highest night - a page misread, most likely; look before trusting these prices");
    if (odd.length > 0) console.log(`  not explained by an offer starting or ending: ${odd.length}`);
    for (const c of odd.slice(0, LISTED)) console.log(`    ${c.id.padEnd(9)} ${c.before.toFixed(2)} -> ${c.now.toFixed(2)} EUR  ${c.name.slice(0, 70)}`);
    if (odd.length > LISTED) console.log(`    ... and ${odd.length - LISTED} more`);
  }
  console.log(`\nprices: at least doubled or halved tonight: ${words.join("; ")}`);
  if (alarm) process.exitCode = 1;
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("check-prices.ts")) main().then(() => prisma.$disconnect());
