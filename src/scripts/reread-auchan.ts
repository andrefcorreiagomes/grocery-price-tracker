import { prisma } from "../lib/db";
import { failedPageVerdict, fetchPage, requireCrawlerContact, StoreRefusingError } from "../scrapers/http";
import { secondAnswer, SECOND_READING_SIGN, type Risen, type SecondAnswer } from "../scrapers/crawl/auchan-second-reading";
import { recordPrices } from "../scrapers/crawl/price-history";
import { AUCHAN_FIELDS, pageFieldsBefore, recordPageChanges } from "../scrapers/crawl/sitemap-dates";

/**
 * `npm run reread:auchan`: open again the pages of the Auchan products whose
 * price rose last night, and take the lower price where the offer is back
 * (src/scrapers/crawl/auchan-second-reading.ts says why, and what is believed).
 *
 *   npm run reread:auchan                      # in the nightly, after the crawls and their checks
 *   npm run reread:auchan -- --dry-run         # opens the pages, writes nothing
 *   npm run reread:auchan -- --limit=20
 *
 * About 150 pages on an ordinary day, 4 minutes; up to about 1,100 on the
 * largest. The price read in the night stays in the history, as it was read.
 */

const MOST_PAGES = 1200;
/** More than this share of the pages unreadable means the reader broke, or a protection page. */
const UNREAD_LIMIT = 0.2;

/** The products on sale whose price in the newest Auchan run is higher than the one before it; the largest rises first. */
async function risenLastNight(): Promise<{ run: Date; risen: Risen[] } | null> {
  const run = await prisma.crawlRun.findFirst({ where: { store: "AUCHAN" }, orderBy: { startedAt: "desc" }, select: { startedAt: true } });
  if (!run) return null;
  const rows = await prisma.catalogueProduct.findMany({
    where: { store: "AUCHAN", delistedAt: null, unavailableAt: null, price: { not: null }, prices: { some: { isOpen: true, firstSeenAt: run.startedAt } } },
    select: {
      id: true, storeProductId: true, url: true, name: true, price: true, eanNormalized: true, packageSize: true, unit: true, shownUnitPrice: true, shownUnitPriceUnit: true,
      prices: { orderBy: { firstSeenAt: "desc" }, take: 2, select: { price: true } },
    },
  });
  const risen = rows.flatMap(({ prices, price, ...r }) => {
    const before = prices[1]?.price ?? null;
    return price !== null && before !== null && before < price ? [{ ...r, price, before }] : [];
  });
  return { run: run.startedAt, risen: risen.sort((a, b) => b.price / b.before - a.price / a.before) };
}

async function main() {
  requireCrawlerContact();
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const limit = Number(args.find((a) => a.startsWith("--limit="))?.split("=")[1] ?? MOST_PAGES);
  if (!Number.isInteger(limit) || limit < 0) throw new Error("--limit must be a whole number");

  const night = await risenLastNight();
  if (!night) return console.log("second reading: no Auchan run recorded");
  const pages = night.risen.slice(0, limit);
  const answers: { p: Risen; a: SecondAnswer }[] = [];
  let unread = 0;
  let refused = false;
  for (const p of pages) {
    try {
      const { html } = await fetchPage(p.url);
      answers.push({ p, a: secondAnswer(p, html) });
    } catch (e) {
      if (e instanceof StoreRefusingError) {
        refused = true;
        break;
      }
      if (failedPageVerdict(e) === "gone") answers.push({ p, a: { kind: "not for sale" } });
      else unread++;
    }
  }

  const readAt = new Date();
  const lower = answers.flatMap(({ p, a }) => (a.kind === "lower" ? [{ p, a }] : []));
  for (const { p, a } of answers) {
    if (a.kind === "lower" || a.kind === "unexplained") {
      const note = a.kind === "lower" ? (dryRun ? "would be corrected" : "corrected") : `NOT taken: nothing on the page confirms it (crossed out: ${a.struck ?? "nothing"})`;
      console.log(`  ${p.storeProductId} ${p.name}: before ${p.before}, last night ${p.price}, page now ${a.price} - ${note}`);
    }
  }
  if (!dryRun && lower.length > 0) {
    const fieldsBefore = await pageFieldsBefore("AUCHAN");
    // lastSeenAt stays the night's: it says which products the night's run saw.
    await prisma.$transaction(
      lower.map(({ p, a }) =>
        prisma.catalogueProduct.update({
          where: { id: p.id },
          data: {
            price: a.price, onPromotion: a.onPromotion, regularPrice: a.regularPrice, promoEndsAt: null,
            shownUnitPrice: a.shownUnitPrice, shownUnitPriceUnit: a.shownUnitPriceUnit, lastCheckedAt: readAt,
          },
        })
      )
    );
    await recordPrices(
      lower.map(({ p, a }) => ({ productId: p.id, price: a.price, availability: "for_sale" as const, availabilitySign: SECOND_READING_SIGN })),
      readAt
    );
    await recordPageChanges("AUCHAN", fieldsBefore, night.run, AUCHAN_FIELDS, readAt);
  }

  const count = (k: SecondAnswer["kind"]) => answers.filter((x) => x.a.kind === k).length;
  console.log(
    `second reading: ${night.risen.length} Auchan price(s) rose in the night, ${answers.length + unread} page(s) opened: ` +
      `${lower.length} lower again and ${dryRun ? "not written (trial)" : "corrected"}, ${count("same")} the same, ${count("higher")} higher, ` +
      `${count("unexplained")} lower without a reason (not taken), ${count("not for sale")} not for sale, ${count("other product")} another product, ${unread} not read` +
      (refused ? " - STOPPED: Auchan refused" : "")
  );
  if (refused || (pages.length >= 20 && unread / pages.length > UNREAD_LIMIT)) process.exitCode = 1;
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
