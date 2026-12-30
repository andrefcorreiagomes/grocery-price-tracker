import { prisma } from "../lib/db";
import { STAYED_ON_PRODUCT_PAGE } from "../scrapers/continente";
import { discoverProductUrls, fetchProducts, type ProductTarget } from "../scrapers/crawl/continente-products";
import { discoverCategoryPaths, fetchPublishedCounts } from "../scrapers/crawl/continente-categories";
import {
  LeftOutTally,
  SectionTally,
  recordSections,
  sectionLines,
  sectionProblems,
  type SectionChanges,
} from "../scrapers/crawl/section-watch";
import { keepInCatalogue } from "../lib/catalogue-filter";
import {
  checkTotals,
  compareCheckTotals,
  previousCheckTotals,
  checkedIds,
  clearChecks,
  recordChecks,
  recordDead,
  recordRecategorised,
  firstOfEach,
  goneButListed,
  staleChecks,
  staleDelisted,
  touchChecked,
  touchCheckRows,
  verdictsNowFood,
  type CheckResult,
} from "../scrapers/crawl/product-checks";
import { openCatalogueWriter } from "../scrapers/crawl/persist";
import { countPromotionTurnover, pageFieldsBefore, recordPageChanges } from "../scrapers/crawl/sitemap-dates";
import { backlogOrder, isContinenteFood, looksLikeFood, nameFromProductUrl, saveGrouped } from "../scrapers/crawl/continente-backlog";
import { shelfGuesser } from "../scrapers/crawl/likely-shelf";
import { buildDailyReport, mergeResultsByLabel, snapshotBefore, type DailyReport, type ProductNote } from "../scrapers/crawl/daily-report";
import { buildRotationReport } from "../scrapers/crawl/rotation-report";
import { promotionLine, promotionWarning, tallyPromotions } from "../scrapers/crawl/promo-watch";
import { SAMPLE, nightsToComplete, type DiscoveryExtras } from "../scrapers/crawl/discovery-report";
import { RUNS_BEFORE_ACCEPTING, comparePerFile, judgeSitemap } from "../scrapers/crawl/sitemap-trust";
import { compareWithBaseline, compareWithPrevious, previousRunFor, recordRun, rollingBaseline } from "../scrapers/crawl/history";
import { catalogueSizes, compareSizes, previousSizes } from "../scrapers/crawl/catalogue-size";
import {
  archiveIdentitySwaps,
  churnCatastropheReason,
  nonFoodCatastropheReason,
  isBarcodeSwapStorm,
  parserRegressionReasons,
  priceAlarmBase,
  reconcileByBarcode,
  type ArchivedSwap,
} from "../scrapers/crawl/reidentification";
import { writeCrashReport } from "../scrapers/crawl/crash-report";
import { escalate, renderReport, writeReport } from "../scrapers/crawl/render-report";
import { formatHttpStats, httpStats, wireBytesOf, requireCrawlerContact } from "../scrapers/http";
import { connectionStopped, scrapeViaConnection } from "../scrapers/continente-connection";
import { LIST_MAX_AGE_DAYS, listAgeDays, readPublishedList, type PublishedList } from "../scrapers/crawl/continente-published-list";

/**
 * The nightly Continente run: the one command a scheduler calls.
 *
 *   npm run crawl:continente:nightly
 *   npm run crawl:continente:nightly -- --limit=20 --budget=20   # a small test slice
 *   npm run crawl:continente:nightly -- --budget=0               # prices only
 *   npm run crawl:continente:nightly -- --via-connection         # through the AI connection
 *
 * --via-connection (the owner's decision, 14 December 2026): Continente's
 * website refuses the server since 13 December, so each product is read
 * through Continente's official AI connection instead
 * (scrapers/continente-connection.ts). The sitemap (phase 1) is the list the
 * owner's own computers read and publish on GitHub
 * (scrapers/crawl/continente-published-list.ts, his decision of 14 December),
 * used when it is under three days old; never-seen numbers from it are read
 * through the connection too, their shelf found by its search. The published
 * section counts (4) are skipped, and the report says so.
 *
 * Five phases, in order, sharing one instant and one report:
 *
 *   1. sitemap diff          7 requests    which published ids have we never opened?
 *   2. refresh the catalogue ~17,300       today's price for everything we track
 *   3. examine the unknowns  budget        what ARE those ids? written down once
 *   4. published counts      6 requests    has a whole section stopped reaching us?
 *   5. report                none          what changed, and is anything wrong?
 *
 * Phase 2 is all of the wall-clock time: about five hours at one request per
 * second. Everything else is minutes.
 *
 * Only the compliant route is used - one product page at a time, plus the
 * sitemap and section landing pages that robots.txt invites. Nothing here
 * touches a listing grid.
 */

const STORE = "CONTINENTE" as const;

/** How many "gone" pages loaded at the product's own address instead of sending us elsewhere (continente.ts). */
function stayedPut(dead: { reason: string }[]): string {
  return dead.filter((d) => d.reason.startsWith(STAYED_ON_PRODUCT_PAGE)).length.toLocaleString();
}

/** Verdicts re-checked per night, on top of the backlog budget. */
const RECHECK_PER_NIGHT = 300;

/**
 * Of those, at most this many "gone" numbers that Continente's list names
 * (goneButListed; the owner's yes, 23 December 2026). About 4 requests each,
 * one for the product and the rest for its shelf (likely-shelf.ts): some 400 a
 * night, about 10 minutes.
 */
const GONE_LISTED_PER_NIGHT = 100;

// Shared with the catch-up command (continente-backlog.ts).
const isFood = isContinenteFood;

async function main() {
  requireCrawlerContact();
  const args = process.argv.slice(2);
  const numeric = (flag: string) => {
    const raw = args.find((a) => a.startsWith(`--${flag}=`))?.split("=")[1];
    if (raw === undefined) return undefined;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) {
      console.error(`--${flag} must be a non-negative integer, got "${raw}"`);
      process.exit(1);
    }
    return n;
  };

  const limit = numeric("limit");
  const viaConnection = args.includes("--via-connection");
  const scrape = viaConnection ? scrapeViaConnection : undefined;
  const budget = numeric("budget") ?? 3_000;
  const started = Date.now();

  // Read the previous state BEFORE anything writes over it. snapshotBefore is
  // the only moment the pre-crawl values of every row exist.
  const before = await snapshotBefore(STORE);
  // The same moment, for the sitemap-date test (sitemap-dates.ts).
  const fieldsBefore = await pageFieldsBefore(STORE);
  const previousRun = await previousRunFor(STORE);
  const baseline = await rollingBaseline(STORE);

  // Opening the writer fixes the one instant this whole run stamps on
  // everything, and reads the existing ids once.
  const writer = await openCatalogueWriter(STORE);
  const seenAt = writer.seenAt;

  // ---------------------------------------------------------------- phase 1
  console.log("phase 1: sitemap diff");

  // The sitemap is optional to this run, not required by it. Phase 2 works
  // entirely from URLs stored on our own rows, so a sitemap outage should cost
  // one night of DISCOVERY and nothing else - letting it throw here would
  // abandon the price refresh that is the point of the run.
  let published = new Map<string, string>();
  // Empty when the sitemap could not be read, which is safe: every id then
  // sorts equal and phase 3 falls back to the order it used before.
  let sitemapLastmod = new Map<string, number>();
  let sitemapFiles = 0;
  let perFile: { url: string; entries: number }[] = [];
  let unparseable = 0;
  let unparseableSamples: string[] = [];
  let sitemapError: string | null = null;
  // Through the connection: the list the owner's computers published.
  let publishedList: PublishedList | null = null;
  let listAge: number | null = null;
  try {
    if (viaConnection) {
      publishedList = readPublishedList();
      listAge = listAgeDays(publishedList, seenAt);
      const readOn = publishedList.readAt?.toISOString().slice(0, 16).replace("T", " ") ?? "an unknown time";
      if (listAge > LIST_MAX_AGE_DAYS) {
        throw new Error(`the newest published sitemap list was read ${readOn}, more than ${LIST_MAX_AGE_DAYS} days ago - run "Read Continente sitemap" on a home computer`);
      }
      console.log(`  the sitemap list published from a home computer, read ${readOn} UTC (${listAge.toFixed(1)} days ago)`);
      published = publishedList.urls;
      sitemapFiles = publishedList.files;
      perFile = publishedList.perFile;
      unparseable = publishedList.unparseable;
    } else {
    const sitemap = await discoverProductUrls();
    published = sitemap.urls;
    sitemapLastmod = sitemap.lastmod;
    sitemapFiles = sitemap.files;
    perFile = sitemap.perFile;
    unparseable = sitemap.unparseable;
    unparseableSamples = sitemap.unparseableSamples;
    }
  } catch (error) {
    sitemapError = (error as Error).message.slice(0, 120);
    console.log(`  could not read the sitemap: ${sitemapError}`);
    console.log("  skipping discovery for tonight; the price refresh continues");
  }
  // Continente's sitemap dates are no longer recorded (the user's decision,
  // 28 October 2026). The test answered: since Continente began rebuilding
  // its sitemap each night, the dates move for almost every address - 77,623
  // of 78,305 on 28 October with no change on the page - so they cannot tell
  // which pages changed, and recording them added about 78,000 rows (15 MB)
  // a night. The dates are still read, to put the newest addresses first.

  // The last sitemap we BELIEVED is the baseline; everything since then is
  // evidence about whether a change is a glitch or the new normal. Both are
  // needed - see sitemap-trust.ts for why recording only trusted runs stalls
  // discovery permanently after a legitimate reorganisation.
  const lastTrusted = await prisma.crawlRun.findFirst({
    where: { store: STORE, sitemapTrusted: true },
    orderBy: { startedAt: "desc" },
    select: { sitemapEntries: true, sitemapFiles: true, startedAt: true },
  });
  // The immediately previous run, believed or not. Night-over-night movement is
  // what a reader wants; the trusted baseline is what the guards are entitled
  // to measure against, and after a bad night the two are different days.
  const lastRun = await prisma.crawlRun.findFirst({
    where: { store: STORE, sitemapEntries: { not: null } },
    orderBy: { startedAt: "desc" },
    select: { sitemapEntries: true, sitemapFiles: true, sitemapTrusted: true, startedAt: true },
  });

  const recentRuns = await prisma.crawlRun.findMany({
    where: {
      store: STORE,
      sitemapEntries: { not: null },
      ...(lastTrusted ? { startedAt: { gt: lastTrusted.startedAt } } : {}),
    },
    orderBy: { startedAt: "desc" },
    take: RUNS_BEFORE_ACCEPTING,
    select: { sitemapEntries: true, sitemapFiles: true, sitemapTrusted: true },
  });

  const sitemapBaseline =
    lastTrusted?.sitemapEntries != null && lastTrusted.sitemapFiles != null
      ? { entries: lastTrusted.sitemapEntries, files: lastTrusted.sitemapFiles }
      : null;
  const sitemapPrevious = sitemapBaseline?.entries ?? null;
  const filesPrevious = sitemapBaseline?.files ?? null;

  // Per-file comparison against the last run that reported any, believed or
  // not: a truncated file is damage whether or not the totals looked fine.
  const lastPerFileRun = await prisma.crawlRun.findFirst({
    where: { store: STORE, sitemapPerFile: { not: null } },
    orderBy: { startedAt: "desc" },
    select: { sitemapPerFile: true },
  });
  let previousPerFile: { url: string; entries: number }[] = [];
  try {
    previousPerFile = lastPerFileRun?.sitemapPerFile
      ? (JSON.parse(lastPerFileRun.sitemapPerFile) as { url: string; entries: number }[])
      : [];
  } catch {
    // Unreadable history is not worth failing a run over; it just means no
    // comparison this time.
    previousPerFile = [];
  }
  // (A list published on 14 December names no files: nothing to compare.)
  const fileWarnings = sitemapError === null && perFile.length > 0 ? comparePerFile(perFile, previousPerFile) : [];

  const trust = judgeSitemap({
    entries: published.size,
    files: sitemapFiles,
    error: sitemapError,
    baseline: sitemapBaseline,
    recent: recentRuns.map((r) => ({
      entries: r.sitemapEntries ?? 0,
      files: r.sitemapFiles ?? 0,
      trusted: r.sitemapTrusted ?? false,
    })),
  });
  const { trusted: sitemapTrusted, distrust, accepted } = trust;

  const catalogue = await prisma.catalogueProduct.findMany({
    where: { store: STORE },
    select: { storeProductId: true, name: true, delistedAt: true },
  });
  const catalogueIds = new Set(catalogue.map((c) => c.storeProductId));
  const alreadyChecked = await checkedIds(STORE);

  const unexamined: ProductTarget[] = [];
  for (const [id, url] of published) {
    if (catalogueIds.has(id) || alreadyChecked.has(id)) continue;
    unexamined.push({ storeProductId: id, url });
  }

  // LIKELY FOOD FIRST, by the name in the address (backlogOrder, since
  // 23 October 2026, the user's wish), and within that NEWEST FIRST, by the
  // <lastmod> the sitemap publishes for each product.
  //
  // About 88,000 published ids have never been opened, and at a few thousand a
  // night the ORDER decides what is found this month rather than next. Sitemap
  // order is effectively arbitrary - it is neither alphabetical nor by date -
  // so the previous behaviour spent the budget on whatever happened to sit at
  // the front of file 1, which is where the oldest, deadest entries collect.
  //
  // `lastmod` is the store saying when it last touched the product, so newest
  // first puts a just-listed product at the head of the queue instead of 30
  // nights away. Measured on one file, the dates span 2026-07-17 to 2026-08-27,
  // so it does discriminate rather than being uniformly "now".
  //
  // Ids with no published date sort last: unknown is not the same as recent,
  // and treating it as recent would let a missing field jump the queue.
  unexamined.splice(0, unexamined.length, ...backlogOrder(unexamined, sitemapLastmod));

  // Products we hold that the sitemap has stopped listing. Report-only: a 404
  // from the product page is what actually counts towards delisting.
  const droppedFromSitemap = sitemapTrusted
    ? catalogue.filter((c) => c.delistedAt === null && !published.has(c.storeProductId))
    : [];

  if (sitemapError === null) {
    console.log(
      `  ${published.size.toLocaleString()} published across ${sitemapFiles} file(s)` +
        `, ${catalogueIds.size.toLocaleString()} tracked` +
        `, ${alreadyChecked.size.toLocaleString()} already judged` +
        `, ${unexamined.length.toLocaleString()} never opened`
    );
  }
  if (accepted !== null) console.log(`  note: ${accepted}`);
  if (!sitemapTrusted) {
    console.log(`  not trusting the sitemap: ${distrust}`);
    console.log(`  skipping discovery; ${catalogueIds.size.toLocaleString()} tracked products are unaffected`);
  }

  // ---------------------------------------------------------------- phase 2
  // Stalest first, and delisted products excluded. `lastCheckedAt` rather than
  // `lastSeenAt` because a 404 leaves lastSeenAt frozen, and a frozen old
  // timestamp would sort dead products to the FRONT of this queue every night.
  // SQLite sorts NULLs first ascending, so never-checked rows lead, which is
  // what we want.
  const queue = await prisma.catalogueProduct.findMany({
    where: { store: STORE, delistedAt: null },
    // categoryPath stands in when a page names no shelf (see fetchProducts).
    select: { storeProductId: true, url: true, categoryPath: true, name: true, price: true, regularPrice: true, onPromotion: true, packageSize: true, unit: true },
    // `lastSeenAt` breaks the tie, which matters on the first run after this
    // was added: every row has a null lastCheckedAt, and without it a limited
    // run would take an arbitrary slice rather than the stalest one.
    orderBy: [{ lastCheckedAt: "asc" }, { lastSeenAt: "asc" }],
    ...(limit === undefined ? {} : { take: limit }),
  });
  const complete = limit === undefined;

  console.log(`\nphase 2: refreshing ${queue.length.toLocaleString()} tracked products`);
  if (complete && queue.length > 2_000) {
    console.log(`  at one request per second this is about ${(queue.length / 3600).toFixed(1)} hours`);
  }

  const targets: ProductTarget[] = queue.map((q) => ({
    storeProductId: q.storeProductId,
    url: q.url,
    categoryPath: q.categoryPath,
    name: q.name,
    held: { price: q.price, regularPrice: q.regularPrice, onPromotion: q.onPromotion, packageSize: q.packageSize, unit: q.unit },
    listed: viaConnection && sitemapTrusted ? published.has(q.storeProductId) : undefined,
  }));
  const refresh = await fetchProducts(targets, {
    isFood,
    scrape,
    onBatch: (batch) => saveGrouped(writer, batch),
    onProgress: (p) =>
      console.log(`  ${p.page.toLocaleString()} pages, ${p.collected.toLocaleString()} food products`),
  });

  // Guard 1: if an implausible fraction of the catalogue failed at once, this
  // is a mass re-numbering or a site fault, not turnover. Freeze delisting -
  // advance nothing toward removal - so an unattended schedule cannot wipe the
  // catalogue over three such nights. The reason is added to the report below.
  const churnCatastrophe = churnCatastropheReason({
    dead: refresh.dead.length,
    attempted: queue.length,
    complete,
    store: STORE,
  });
  // Guard 1b: the same freeze when an implausible share of products we hold as
  // food suddenly reads as non-food - the store renamed its shelves (as on 18
  // October 2026) or the page reader broke. Without it, recordRecategorised
  // below would stop tracking every one of them in a single night.
  const nonFoodCatastrophe = nonFoodCatastropheReason({
    nonFood: refresh.nonFood.length,
    attempted: queue.length,
    store: STORE,
  });
  const catastrophe = churnCatastrophe ?? nonFoodCatastrophe;

  let delisted: string[] = [];
  if (churnCatastrophe && nonFoodCatastrophe) console.log(`  !! ${nonFoodCatastrophe}`);
  if (catastrophe) {
    console.log(`  !! ${catastrophe}`);
    // Clock only: no deadCount, no delistedAt.
    await touchChecked(
      STORE,
      [
        ...refresh.dead.map((d) => d.storeProductId),
        ...refresh.nonFood.map((n) => n.storeProductId),
        ...refresh.unreachable.map((u) => u.storeProductId),
      ],
      seenAt
    );
  } else {
    // A page that said the product is gone advances its counter; three nights
    // sets delistedAt. Transient failures only touch lastCheckedAt, so a bad
    // night cannot delist anything.
    ({ delisted } = await recordDead(
      STORE,
      refresh.dead.map((d) => d.storeProductId),
      seenAt
    ));
    await recordRecategorised(
      STORE,
      refresh.nonFood.map((n) => n.storeProductId),
      seenAt
    );
    await touchChecked(
      STORE,
      refresh.unreachable.map((u) => u.storeProductId),
      seenAt
    );
  }

  console.log(
    `  ${refresh.fetched.toLocaleString()} answered` +
      `, ${refresh.dead.length.toLocaleString()} gone` +
      ` (${stayedPut(refresh.dead)} of them stayed on the product's address)` +
      `, ${refresh.nonFood.length.toLocaleString()} no longer food` +
      `, ${refresh.unreachable.length.toLocaleString()} unreachable`
  );
  if (delisted.length > 0) {
    console.log(`  ${delisted.length.toLocaleString()} reached three dead nights and are now delisted`);
  }

  // ---------------------------------------------------------------- phase 3
  // When products we know to be food read as non-food, the food test is broken
  // tonight, and phase 3 is that same test applied to products we have never
  // seen: every verdict it wrote would be wrong, and would take weeks of
  // re-checks to undo. So it is skipped, saving its requests too.
  if (nonFoodCatastrophe) console.log("\nphase 3: skipped - the food test is not trustworthy tonight (see above)");
  const fromBacklog =
    !nonFoodCatastrophe && sitemapTrusted && budget > 0 ? unexamined.slice(0, budget) : [];

  // The re-check trickle: verdicts and delistings old enough to be worth asking
  // again. Counted separately from the backlog, because they are not progress
  // through it - subtracting them would make the catalogue look closer to
  // complete than it is.
  // A --limit test slice re-checks no more than its own size: uncapped, a
  // "20-product" test also re-checked up to 600 verdicts, ten minutes of requests.
  const recheckCount = limit === undefined ? RECHECK_PER_NIGHT : Math.min(RECHECK_PER_NIGHT, limit);
  const recheckDelisted = nonFoodCatastrophe ? [] : await staleDelisted(STORE, recheckCount, seenAt, sitemapTrusted ? published : undefined);
  // Verdicts today's rules would call food come first (verdictsNowFood), then
  // "gone" numbers Continente's list names (goneButListed), then the oldest;
  // one product is never asked twice in a night.
  const nowFood = nonFoodCatastrophe ? [] : await verdictsNowFood(STORE, isFood, recheckCount, seenAt);
  const goneListed =
    nonFoodCatastrophe || !sitemapTrusted
      ? []
      : await goneButListed(STORE, published, looksLikeFood, Math.min(GONE_LISTED_PER_NIGHT, recheckCount), seenAt);
  const recheckChecks: ProductTarget[] = nonFoodCatastrophe
    ? []
    : firstOfEach<ProductTarget>(recheckCount, nowFood, goneListed, await staleChecks(STORE, recheckCount, seenAt));
  if (nowFood.length > 0) console.log(`  ${nowFood.length.toLocaleString()} "not food" verdict(s) that today's rules call food, asked again first`);
  if (goneListed.length > 0) console.log(`  ${goneListed.length.toLocaleString()} number(s) judged gone that Continente's list names, asked again next`);
  const rechecked = recheckDelisted.length + recheckChecks.length;

  const examineTargets: ProductTarget[] = [...fromBacklog, ...recheckDelisted, ...recheckChecks].map((t) =>
    viaConnection && sitemapTrusted ? { ...t, listed: published.has(t.storeProductId) } : t
  );
  // One with no recorded shelf is looked for first where similar products sit.
  if (viaConnection && examineTargets.some((t) => !t.knownShelf && !t.checkedShelf)) {
    const names = { name: true, categoryPath: true } as const;
    const guess = shelfGuesser([
      ...(await prisma.catalogueProduct.findMany({ where: { store: STORE, delistedAt: null }, select: names })),
      ...(await prisma.productCheck.findMany({ where: { store: STORE, verdict: "NOT_FOOD" }, select: names })),
    ]);
    for (const t of examineTargets) {
      const name = t.knownShelf || t.checkedShelf ? null : nameFromProductUrl(t.url);
      if (name) t.guessedShelf = guess(name);
    }
  }

  const newFood: ProductNote[] = [];
  let examine: Awaited<ReturnType<typeof fetchProducts>> | null = null;
  let leftChecks = 0;

  if (examineTargets.length > 0) {
    console.log(`\nphase 3: examining ${examineTargets.length.toLocaleString()} unknown or stale ids`);
    examine = await fetchProducts(examineTargets, {
      isFood,
      scrape,
      onBatch: async (batch) => {
        for (const hit of batch) {
          if (!catalogueIds.has(hit.id)) newFood.push({ storeProductId: hit.id, name: hit.name });
        }
        await saveGrouped(writer, batch);
      },
      onProgress: (p) => console.log(`  ${p.page.toLocaleString()} examined`),
    });

    // Route each verdict to the product's single home: catalogue rows stay in
    // the catalogue (delisted, with their price history), everything else goes
    // to ProductCheck. Writing both would put one id in two tables, which is
    // exactly what the split is meant to prevent.
    const checks: CheckResult[] = [];
    const deadCatalogue: string[] = [];
    for (const d of examine.dead) {
      if (catalogueIds.has(d.storeProductId)) deadCatalogue.push(d.storeProductId);
      else
        checks.push({ storeProductId: d.storeProductId, url: d.url, verdict: "DEAD" });
    }
    const nonFoodCatalogue: string[] = [];
    for (const n of examine.nonFood) {
      if (catalogueIds.has(n.storeProductId)) nonFoodCatalogue.push(n.storeProductId);
      else
        checks.push({
          storeProductId: n.storeProductId,
          url: n.url,
          verdict: "NOT_FOOD",
          name: n.name,
          categoryPath: n.categoryPath,
        });
    }

    await recordChecks(STORE, checks, seenAt);
    // A re-checked verdict whose product is now food: it has just entered the
    // catalogue, so its old verdict goes.
    leftChecks = await clearChecks(STORE, newFood.map((f) => f.storeProductId));
    if (leftChecks > 0) console.log(`  ${leftChecks} earlier verdict(s) cleared: those products are food now`);
    await recordDead(STORE, deadCatalogue, seenAt);
    await recordRecategorised(STORE, nonFoodCatalogue, seenAt);
    await touchChecked(
      STORE,
      examine.unreachable.filter((u) => catalogueIds.has(u.storeProductId)).map((u) => u.storeProductId),
      seenAt
    );
    // A re-checked verdict that could not be settled keeps its verdict but
    // moves to the back of the re-check queue. Without this the same verdicts
    // would come up first every night: through the connection most old
    // "dead" numbers answer "unavailable" with nothing to settle it (285 of a
    // sample of 300, 14 December 2026).
    await touchCheckRows(
      STORE,
      examine.unreachable.filter((u) => !catalogueIds.has(u.storeProductId) && alreadyChecked.has(u.storeProductId)).map((u) => u.storeProductId),
      seenAt
    );

    console.log(
      `  ${newFood.length.toLocaleString()} are food and were added` +
        `, ${examine.nonFood.length.toLocaleString()} are not food` +
        `, ${examine.dead.length.toLocaleString()} are gone` +
        ` (${stayedPut(examine.dead)} of them stayed on the product's address)`
    );
  }

  const held = writer.finish();
  // A promotion reaching its end, or starting, is the store's doing, not a
  // misread number, and does not count towards the price alarm (as at Pingo
  // Doce, 27 October 2026; starts since 4 November 2026).
  const turnover = await countPromotionTurnover(STORE, fieldsBefore, seenAt);
  console.log(
    `price changes that were only a promotion ending: ${turnover.ended.toLocaleString()}, ` +
      `or starting: ${turnover.started.toLocaleString()}`
  );

  // Guard 3 and the parser-regression brakes. Every one of these asks the same
  // question: is this many at once plausible as the STORE changing, or is it our
  // reader breaking? A broken parser is invisible per product and unmistakable
  // in aggregate - the barcode reader returned null for every product for
  // months, and nothing noticed because nothing was counting.
  const regressions = parserRegressionReasons({
    swaps: held.swaps.length,
    lost: held.barcodesLost,
    compared: held.barcodesCompared,
    changed: held.prices.changed - turnover.ended - turnover.started,
    priced: priceAlarmBase(held.prices),
    complete,
  });
  const swapStorm = isBarcodeSwapStorm({
    swaps: held.swaps.length,
    compared: held.barcodesCompared,
    complete,
  });

  // Archive only when the swap brake is clear. A storm means the reader is
  // wrong, and archiving on a wrong reading would retire thousands of real
  // products as impostors - the one irreversible thing in this run.
  let archivedSwaps: ArchivedSwap[] = [];
  if (held.swaps.length > 0 && !swapStorm) {
    archivedSwaps = await archiveIdentitySwaps(STORE, held.swaps, seenAt);
    // The ids are free now, so the incoming products can take them. saveResolved
    // skips detection, which would otherwise hold them aside again.
    for (const swap of held.swaps) {
      await writer.saveResolved([swap.incoming], swap.label);
    }
    console.log(
      `\n${archivedSwaps.length.toLocaleString()} id(s) were reused by a different product; the old rows were archived`
    );
  } else if (held.swaps.length > 0) {
    console.log(
      `\n!! ${held.swaps.length.toLocaleString()} barcode changes look like a reader fault - nothing archived`
    );
  }

  const saved = writer.finish();
  const total = saved.summaries.reduce((sum, s) => sum + s.total, 0);

  // The sitemap-date test: what changed on the pages read tonight.
  const pageChanges = await recordPageChanges(STORE, fieldsBefore, seenAt);
  console.log(`\npage changes recorded: ${Object.entries(pageChanges).map(([f, n]) => `${f} ${n}`).join(", ") || "none"}`);

  // Guard 2: a product discovered this run that shares an exact barcode with one
  // that just disappeared is the same product under a new id. Carry its price
  // history across rather than restarting it. Only meaningful on a complete
  // pass, where "disappeared" is knowable.
  const reidentification = complete
    ? await reconcileByBarcode(
        STORE,
        newFood.map((p) => p.storeProductId),
        seenAt
      )
    : { changes: [], ambiguous: [] };
  if (reidentification.changes.length > 0) {
    console.log(
      `\n${reidentification.changes.length.toLocaleString()} product(s) changed id and were reconciled by barcode`
    );
  }

  // ---------------------------------------------------------------- phase 4
  console.log(`\nphase 4: published section counts${viaConnection ? " - skipped, the website refuses the server" : ""}`);
  let publishedCounts = new Map<string, number>();
  try {
    if (!viaConnection) publishedCounts = await fetchPublishedCounts();
  } catch (error) {
    console.error(`  could not read them: ${(error as Error).message}`);
  }

  // The category sitemap lists every section at every depth - the only place
  // Continente shows its whole tree, since a product page names one section.
  // One request. Unreadable is reported, not fatal: prices are already saved.
  let sectionChanges: SectionChanges | null = null;
  let sectionError: string | null = null;
  try {
    if (viaConnection) throw new Error("not asked: the website refuses the server");
    const tally = new SectionTally(STORE, false);
    for (const path of await discoverCategoryPaths()) tally.add(path);
    sectionChanges = await recordSections(STORE, tally, seenAt, true);
  } catch (error) {
    sectionError = (error as Error).message;
    console.error(`  could not read the category sitemap: ${sectionError}`);
  }
  // What the keep rule left out among the pages fetched tonight.
  const leftOut = new LeftOutTally();
  for (const n of [...refresh.nonFood, ...(examine?.nonFood ?? [])]) {
    leftOut.add(keepInCatalogue(STORE, n.categoryPath, n.name), n.name, n.categoryPath);
  }
  if (leftOut.total > 0) {
    console.log(`\nleft out by data/store-sections.ts, every one (reason | shelf | name):`);
    for (const line of leftOut.fullList()) console.log(line);
  }

  // ---------------------------------------------------------------- phase 5
  const remaining = Math.max(0, unexamined.length - fromBacklog.length);
  const sizesNow = await catalogueSizes();
  const sizesBefore = await previousSizes(seenAt);
  const catalogueByStore = compareSizes(sizesNow, sizesBefore);

  const totals = await checkTotals(STORE);
  const checkChange = compareCheckTotals(totals, await previousCheckTotals(STORE, seenAt), leftChecks);
  const delistedNotes: ProductNote[] = delisted.slice(0, SAMPLE).map((id) => ({
    storeProductId: id,
    name: catalogue.find((c) => c.storeProductId === id)?.name ?? id,
  }));

  const discovery: DiscoveryExtras = {
    sitemapEntries: published.size,
    sitemapPrevious,
    sitemapBaselineAt: lastTrusted?.startedAt.toISOString() ?? null,
    sitemapLastRun: lastRun
      ? {
          entries: lastRun.sitemapEntries ?? 0,
          files: lastRun.sitemapFiles ?? 0,
          at: lastRun.startedAt.toISOString(),
          trusted: lastRun.sitemapTrusted ?? false,
        }
      : null,
    sitemapTrusted,
    sitemapDistrust: distrust,
    sitemapAccepted: accepted,
    sitemapFiles,
    sitemapFilesPrevious: filesPrevious,
    sitemapPerFile: perFile,
    sitemapFileWarnings: fileWarnings,
    sitemapUnparseable: unparseable,
    sitemapUnparseableSamples: unparseableSamples,
    examined: fromBacklog.length,
    rechecked,
    verdictNotFood: totals.notFood,
    verdictDead: totals.dead,
    verdictPrevTotal: checkChange.previousTotal,
    verdictMovedToFood: checkChange.movedToFood,
    verdictMissing: checkChange.missing,
    newFood: newFood.slice(0, SAMPLE),
    newFoodCount: newFood.length,
    unexaminedRemaining: remaining,
    nightsToComplete: nightsToComplete(remaining, budget),
    droppedFromSitemap: droppedFromSitemap.slice(0, SAMPLE).map((c) => ({
      storeProductId: c.storeProductId,
      name: c.name,
    })),
    droppedFromSitemapCount: droppedFromSitemap.length,
    deadStillListed: sitemapTrusted ? refresh.dead.filter((d) => published.has(d.storeProductId)).length : null,
    delistedNow: delistedNotes,
    delistedNowCount: delisted.length,
    recategorised: refresh.nonFood.slice(0, SAMPLE).map((n) => ({
      storeProductId: n.storeProductId,
      name: n.name,
      detail: n.categoryPath ?? undefined,
    })),
    recategorisedCount: refresh.nonFood.length,
    unreachable: refresh.unreachable.length + (examine?.unreachable.length ?? 0),
  };

  // One list per section: refreshing and examining both group by section, and
  // joined end to end they printed Mercearia and Laticínios twice.
  const allResults = mergeResultsByLabel([...refresh.results, ...(examine?.results ?? [])]);
  const rotationOnly = await buildRotationReport({
    store: STORE,
    complete,
    seenAt,
    refreshed: total,
    dead: refresh.dead.length,
    // The product's name, with the reason beside it; until 22 October 2026 the
    // reason stood in for the name, and the same error line repeated 12 times.
    deadSamples: refresh.dead.slice(0, SAMPLE).map((d) => ({
      storeProductId: d.storeProductId,
      name: before.byStoreProductId.get(d.storeProductId)?.name ?? d.storeProductId,
      detail: d.reason.startsWith("Continente: could not find") ? "no product on the page" : d.reason.slice(0, 40),
    })),
    nonFood: refresh.nonFood.length,
    prices: saved.prices,
    http: httpStats(),
    publishedCounts,
    newProducts: newFood.slice(0, SAMPLE),
    newCount: newFood.length,
    moved: pageChanges.shelf ?? 0,
    renamed: pageChanges.name ?? 0,
  });

  let report: DailyReport = { ...rotationOnly, discovery, catalogueByStore, reidentification, identitySwaps: archivedSwaps };
  const sections = saved.summaries.map((s) => ({
    cgid: s.label,
    label: s.label,
    collected: s.total,
    expected: publishedCounts.get(s.label) ?? null,
  }));

  if (complete && baseline) {
    const drift = [
      ...(await compareWithPrevious(STORE, total, sections)),
      ...compareWithBaseline(baseline, total, sections),
    ];
    const full = await buildDailyReport({
      store: STORE,
      seenAt,
      before,
      results: allResults,
      audit: { unknown: [], missing: [] },
      publishedCounts,
      prices: saved.prices,
      http: httpStats(),
      drift,
      shortSections: [],
      sitemapSlugs: [],
      sitemapUnknown: [],
      baseline: { runs: baseline.runs, since: baseline.since },
      previousRun,
      // An out-of-stock product keeps its price and is marked (parseContinentePage,
      // 1 November 2026): 13 of 100 products opened at random on 31 October were
      // out of stock. Warn well above that share.
      unpricedIsStock: true,
      maxUnpricedShare: 0.3,
    });
    report = {
      ...full,
      rotation: rotationOnly.rotation,
      discovery,
      catalogueByStore,
      reidentification,
      identitySwaps: archivedSwaps,
    };

    const stats = httpStats().reduce(
      (a, h) => ({
        requests: a.requests + h.requests,
        bytes: a.bytes + h.bytes,
        wireBytes: a.wireBytes + (wireBytesOf(h) ?? 0),
        fetchMs: a.fetchMs + h.fetchMs,
        retries: a.retries + h.retries,
      }),
      { requests: 0, bytes: 0, wireBytes: 0, fetchMs: 0, retries: 0 }
    );
    await recordRun(STORE, total, sections, {
      http: { ...stats, wireBytes: stats.wireBytes || null },
      seenAt,
      durationMs: Date.now() - started,
      // Recorded whether or not we believed them: a disbelieved observation is
      // what lets the next run tell a persistent change from a one-night glitch.
      // A sitemap that was not read is no observation: recorded as zero it would
      // teach sitemap-trust.ts that an empty sitemap is normal (14 December 2026).
      sitemapEntries: sitemapError === null ? published.size : null,
      sitemapFiles: sitemapError === null ? sitemapFiles : null,
      sitemapTrusted,
      sitemapPerFile: sitemapError === null && perFile.length > 0 ? perFile : null,
      sitemapUnparseable: sitemapError === null ? unparseable : null,
      catalogueSizes: sizesNow,
      checkTotals: { notFood: totals.notFood, dead: totals.dead },
    });
  }

  console.log("\nrequests:");
  for (const line of formatHttpStats()) console.log(line);
  console.log(`\nDone in ${((Date.now() - started) / 60000).toFixed(1)} min.`);

  // A skipped discovery has to reach the verdict, not just the detail below it:
  // the run genuinely succeeded at refreshing prices, but the catalogue stopped
  // growing tonight and nobody should have to read the whole report to find out.
  // Each escalate prepends, so applying them in this order leaves the sitemap
  // caveats nearest the top and the parser regression - the most serious - just
  // behind them; the reversed loop keeps multiple regressions in their own order.
  for (const reason of [...regressions].reverse()) {
    // A parser regression makes every other number in the report suspect - the
    // prices, the barcodes, the counts - so it is a FAIL.
    report = escalate(report, "FAIL", reason);
  }

  for (const reason of [nonFoodCatastrophe, churnCatastrophe]) {
    // The strongest signal in the report: the run is not to be trusted, and it
    // is a FAIL rather than a WARN because acting on it (delisting) would be
    // destructive. The freeze already happened; this is the alarm.
    if (reason) report = escalate(report, "FAIL", reason);
  }

  if (checkChange.missing > 0) {
    report = escalate(
      report,
      "WARN",
      `ProductCheck lost ${checkChange.missing.toLocaleString()} row(s): from ${checkChange.previousTotal?.toLocaleString()} to ${checkChange.total.toLocaleString()}, though only ${checkChange.movedToFood.toLocaleString()} moved to the catalogue as food`
    );
  }

  if (unparseable > 0) {
    report = escalate(
      report,
      "WARN",
      `${unparseable.toLocaleString()} sitemap address(es) had no extractable product id and were dropped - the URL shape may have changed`
    );
  }

  if (fileWarnings.length > 0) {
    report = escalate(report, "WARN", `${fileWarnings.length} sitemap file(s) shrank sharply: ${fileWarnings[0]}`);
  }

  if (accepted !== null) {
    report = escalate(report, "WARN", `sitemap baseline moved: ${accepted}`);
  }

  // A misread promotion marker turns every promotion into a full price without
  // a single error; the count is the only sign (promo-watch.ts).
  const promotions = await tallyPromotions(STORE, seenAt);
  report = { ...report, promotions };
  const promotionProblem = promotionWarning(promotions);
  if (promotionProblem) report = escalate(report, "WARN", promotionProblem);
  console.log(promotionLine(promotions));

  if (sectionChanges) {
    report = { ...report, sections: sectionLines(sectionChanges, leftOut) };
    for (const problem of sectionProblems(sectionChanges)) report = escalate(report, "WARN", problem);
  } else {
    report = { ...report, sections: [`The category sitemap could not be read (${sectionError}); sections not checked.`] };
    report = escalate(report, "WARN", `the category sitemap could not be read - sections not checked`);
  }

  if (!sitemapTrusted) {
    report = escalate(
      report,
      "WARN",
      sitemapError === null
        ? `the sitemap shrank from ${sitemapPrevious?.toLocaleString()} to ${published.size.toLocaleString()} entries and was not trusted - discovery skipped, prices still refreshed`
        : `the sitemap could not be read (${sitemapError}) - discovery skipped, prices still refreshed`
    );
  }

  const stopped = connectionStopped();
  if (stopped) report = escalate(report, "WARN", stopped);
  if (viaConnection) {
    report = escalate(
      report,
      "WARN",
      "read through Continente's AI connection (the website refuses the server since 13 December 2026): no barcodes read, the ones held are kept; new products' shelves found by its search"
    );
    // The list is only as good as Continente's upkeep of its sitemap: a list
    // whose newest change is two days older than its reading means the
    // sitemap may have stopped moving (assumption 8.95).
    const newest = publishedList?.newestChange ? Date.parse(`${publishedList.newestChange}T00:00:00Z`) : NaN;
    const readAt = publishedList?.readAt?.getTime() ?? NaN;
    if (Number.isFinite(newest) && Number.isFinite(readAt) && readAt - newest > 2 * 86_400_000 + 86_400_000) {
      report = escalate(report, "WARN", `Continente's sitemap may have stopped updating: its newest change is ${publishedList?.newestChange}, read ${publishedList?.readAt?.toISOString().slice(0, 10)}`);
    }
  }

  const explain = !args.includes("--brief");
  const written = await writeReport(report, { explain });
  console.log(`\n${renderReport(report, { explain })}`);
  console.log(`\nreport written to ${written.text} and ${written.json}`);
  if (report.verdict === "FAIL") process.exitCode = 1;
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    await writeCrashReport(STORE, e);
    await prisma.$disconnect();
    process.exit(1);
  });
