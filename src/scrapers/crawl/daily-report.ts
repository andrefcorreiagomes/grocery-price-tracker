import { prisma } from "../../lib/db";
import type { Store } from "@/lib/stores";
import { megabytes, totalStats, type HostStats } from "../http";
import type { GoneControl } from "./auchan-health";
import type { CategoryAudit } from "./continente-categories";
import type { PriceHistorySummary } from "./price-history";
import { SAMPLE, type CategoryResult } from "./types";

/** The share of products read whose availability may be "unknown" before the night warns. */
export const MAX_UNKNOWN_AVAILABILITY = 0.05;

/**
 * A warning when too many products read gave no sign of whether they are for
 * sale (Availability "unknown"); null otherwise. None of 315 pages saved from
 * the three stores in October 2026 read so; many means the store changed how
 * it says it, and the products are compared as for sale without anyone having
 * looked.
 */
export function unknownAvailabilityReason(prices: PriceHistorySummary): string | null {
  const read = prices.opened + prices.changed + prices.unchanged + (prices.availabilityChanged ?? 0);
  const unknown = prices.unknown ?? 0;
  if (read === 0 || unknown / read <= MAX_UNKNOWN_AVAILABILITY) return null;
  return (
    `${unknown} of ${read} products read (${Math.round((100 * unknown) / read)}%) gave no sign of whether they are for sale, ` +
    `more than the ${100 * MAX_UNKNOWN_AVAILABILITY}% allowed - the store may have changed how it shows it`
  );
}

/**
 * The report a crawl writes about itself.
 *
 * The point is to make an unattended crawl trustworthy. A run that exits 0 is
 * not evidence it worked: the first Pingo Doce crawl exited 0 having collected
 * less than half the catalogue, and Continente's barcode extraction returned
 * null for months without anything noticing. So the report states what it
 * checked, not merely that it finished, and ends on a verdict something else
 * can act on.
 *
 * Everything here is derived from data the crawl already has or the database
 * already holds. The one thing the catalogue cannot answer for itself is "what
 * did we NOT see", which is why the run's timestamp is threaded through: a
 * product whose `lastSeenAt` did not advance is a product this crawl missed.
 */

/** How much a price must move to be worth showing as an outlier. */
const PRICE_MOVE = 0.5;
/** A price moving by more than this is almost certainly a parse bug, not a sale. */
const PRICE_ABSURD = 5;
/** Request time this much worse than last run suggests throttling. */
const SLOWDOWN = 2;

/**
 * Take examples from across the sections rather than the first N encountered.
 *
 * Crawl order is not a property of the data: taking the first twelve gave a
 * "new products" list that was entirely fruit and vegetables and a
 * "disappeared" list that was entirely wine, purely because Frescos is crawled
 * first and wines happen to sort last. A reader would take that for a pattern.
 */
function spread<T>(groups: Map<string, T[]>, limit: number): T[] {
  const queues = [...groups.values()].filter((g) => g.length > 0);
  const picked: T[] = [];
  for (let round = 0; picked.length < limit; round++) {
    let addedThisRound = false;
    for (const queue of queues) {
      if (round >= queue.length) continue;
      picked.push(queue[round]);
      addedThisRound = true;
      if (picked.length === limit) return picked;
    }
    if (!addedThisRound) break;
  }
  return picked;
}

export type Verdict = "OK" | "WARN" | "FAIL";

export interface ProductNote {
  storeProductId: string;
  name: string;
  detail?: string;
}

export interface DailyReport {
  store: Store;
  runAt: string;
  verdict: Verdict;
  /** what pushed the verdict off OK, most serious first */
  problems: string[];

  /**
   * What this report was able to compare against. Without it, an empty drift
   * section and a `returned` of 0 read as reassurance when they may only mean
   * there was no baseline - the same dishonesty as an alarm that never fires.
   */
  baseline: { runs: number; since: string | null };

  scraper: {
    sections: {
      label: string;
      collected: number;
      expected: number | null;
      /// products this section skipped because an earlier section already had them
      duplicates: number;
      short: number;
    }[];
    requests: number;
    /**
     * HTML processed, i.e. page size AFTER decompression. NOT bandwidth: every
     * store serves gzip and Node's fetch asks for it without being told to, so
     * a Continente product page is ~1 MB here and ~159 KB on the wire.
     */
    megabytes: number;
    /** compressed megabytes actually transferred; null when unreported */
    transferredMegabytes: number | null;
    minutesFetching: number;
    retries: number;
    /** ratio against the previous run; null when there is nothing to compare */
    slowdown: number | null;
  };

  quality: {
    total: number;
    missingPrice: number;
    /**
     * Products on sale the store marks out of stock - kept with the price they
     * show, when they show one (the owner's rule, 1 November 2026). Absent from
     * reports written before then.
     */
    outOfStock?: number;
    missingBrand: number;
    missingCategory: number;
    missingUrl: number;
  };

  catalogue: {
    seen: number;
    newProducts: number;
    disappeared: number;
    stillMissing: number | null;
    returned: number | null;
    samples: {
      newProducts: ProductNote[];
      disappeared: ProductNote[];
      returned: ProductNote[];
      moved: ProductNote[];
      renamed: ProductNote[];
    };
    moved: number | null;
    renamed: number | null;
  };

  prices: PriceHistorySummary & {
    movers: ProductNote[];
    absurd: ProductNote[];
  };

  categories: {
    published: number;
    crawled: number;
    unknown: { cgid: string; label: string; hitCount: number }[];
    missing: string[];
    /** the store's OWN published counts, versus what it published last run */
    publishedCountChanges: { label: string; was: number; now: number }[];
    /**
     * How many of the store's published counts could be compared with last run.
     * Zero while changes are empty means nothing was compared, not "unchanged"
     * (Pingo Doce's comparison silently never ran until 25 October 2026).
     */
    publishedCountsCompared?: number;
    /**
     * Cross-check against the category sitemap, a second and independent source.
     * If the homepage markup ever changes, the primary audit goes quiet - this
     * is what notices.
     */
    sitemapSlugs: number;
    sitemapUnknown: string[];
  };

  live: {
    candidatePairsAffected: number;
  };

  drift: string[];

  /**
   * True when the crawl did not finish, so every count above describes nothing
   * rather than describing a healthy catalogue.
   */
  incomplete?: boolean;

  /**
   * Present when the run refreshed a SLICE of the catalogue rather than walking
   * it. The per-section coverage above is meaningless in that case - a run that
   * deliberately fetched 25 products has not "come up short" by 3,295 - so the
   * renderer shows this instead. See rotation-report.ts.
   */
  rotation?: import("./rotation-report").RotationExtras;

  /**
   * Present when the run also looked for products it had never seen - the
   * nightly run's phases 1 and 3. Answers whether the catalogue is COMPLETE,
   * which the sections above cannot: they only describe what we already held.
   */
  discovery?: import("./discovery-report").DiscoveryExtras;

  /**
   * How many products each store holds, and how that moved since the previous
   * run. Present on runs that bothered to count.
   */
  catalogueByStore?: import("./catalogue-size").StoreSizeChange[];

  /**
   * The store's sections against data/store-sections.ts and the previous crawl:
   * undecided, new and vanished sections, and what the keep rule left out.
   * Lines from section-watch.ts; absent on runs that did not look.
   */
  sections?: string[];

  /**
   * Products whose id changed and were reconciled by barcode this run, plus the
   * ambiguous barcode matches a human should look at. Present on a complete pass.
   */
  reidentification?: import("./reidentification").ReidentificationResult;

  /**
   * Ids that were taken over by a DIFFERENT product this run, proven by the
   * barcode changing, with the old product archived under a retired id.
   */
  identitySwaps?: import("./reidentification").ArchivedSwap[];

  /**
   * Present when the store was crawled by listing GRID rather than by sitemap
   * (Auchan). The grid crawl's counterpart of `discovery`: it answers whether
   * the walk saw everything, and whether the tile parser is still healthy -
   * questions a grid crawl has to ask itself because, unlike a sitemap crawl, it
   * has no independent list of every published id to check against.
   */
  gridHealth?: GridHealthExtras;

  /** How many products this run saw marked on promotion (promo-watch.ts). */
  promotions?: import("./promo-watch").PromotionTally;

  /**
   * Present on Pingo Doce's runs: its sitemap, its product pages and the
   * products leaving - that route's counterpart of `discovery` and `gridHealth`.
   */
  pingoDoce?: import("./pingodoce-report").PingoDoceExtras;
}

export interface GridHealthExtras {
  mode: "root" | "departments" | "full";
  /** distinct products walked across every category, deduped: the union's size */
  distinctWalked: number;
  /**
   * Coverage per category walked - tiles the grid delivered against the count it
   * published for itself. One row per category (root, and each department in
   * "full" mode). Shown instead of a single walked-vs-published line, which is
   * meaningless once root and the departments overlap and the published counts
   * would double-count that overlap.
   */
  coverage: { label: string; delivered: number; published: number | null }[];
  /**
   * Products the department walks added beyond what root returned - the size of
   * the gap that walking the union closes. 0 in root-only mode.
   */
  addedByDepartments: number;
  /**
   * What happened to delisting this run. Three states, not two: "a guard fired"
   * and "this was a partial walk we never asked to be complete" both stop
   * anything being marked gone, but only one of them is a fault, and reporting
   * a deliberate `--max-pages` run as a fired guard is a false alarm.
   */
  delisting: "active" | "frozen" | "partial";

  tilesSeen: number;
  tilesKept: number;
  /** well-formed tiles carrying no price: out of stock, skipped, not a fault */
  tilesUnpriced: number;
  /** tiles showing a price but marked out of stock, kept with their price; optional for older reports */
  tilesMarkedUnavailable?: number;
  /** tiles broken in a way a healthy grid never is - what the yield alarm watches */
  tilesMalformed: number;
  withoutCategory: number;
  /** the first of them by name, each once; they are left out of the catalogue */
  withoutCategoryNames?: string[];

  /** every top segment seen this run, with its count and whether it was kept */
  segments: { segment: string; count: number; kept: boolean }[];
  /** dropped segments new since last run - a new food department may hide here */
  segmentsAppeared: { segment: string; count: number; samples: string[] }[];
  /** kept segments present last run and gone now - a food department vanished */
  segmentsVanished: { segment: string; count: number }[];
  /**
   * True when there was no earlier tally, so the segments above are the baseline
   * and nothing could be reported as new. Said out loud rather than left to be
   * inferred from two empty lists, which would read as "compared, and all clear".
   */
  segmentsAreBaseline: boolean;

  // phase 2: turning absence into a confirmed fact, one product page at a time
  /** missing products whose page returned 404/410 and advanced their dead count */
  confirmedDead: number;
  /** when nearly all of them read as gone: products just seen for sale, opened to check the page reader (auchan-health.ts) */
  goneControl?: GoneControl | null;
  /** of those, how many reached the third dead night and were delisted */
  delistedNow: number;
  delistedSamples: ProductNote[];
  /** listed but unavailable (page loads, no price): out of stock, stamped for a slow recheck */
  unavailable: number;
  /** already-known out-of-stock products NOT re-fetched this run - the nightly cost this saves */
  unavailableSkipped: number;
  /** missing products whose page could not be read - no claim made */
  unreachable: number;
  /** missing from the grid yet the page still answered: the walk has a hole */
  aliveButMissing: number;
  aliveButMissingSamples: ProductNote[];
  /** held products the walk saw in a non-food section: no longer tracked */
  movedToNonFood: number;
  movedToNonFoodSamples: ProductNote[];
  /**
   * Auchan's own product list (auchan-sitemap.ts, since 22 October 2026); null
   * on a run that did not get as far as reading it (a partial or frozen walk).
   */
  sitemap?: {
    /** product addresses listed, and in how many files */
    entries: number;
    files: number;
    /** believed tonight; when not, no product counted a night for being absent from it */
    trusted: boolean;
    distrust: string | null;
    accepted: string | null;
    /** missing from the walk and the list, page not "out of stock": counted a night */
    unlisted: number;
    unlistedSamples: ProductNote[];
  } | null;
}

/**
 * A read of the store's rows taken BEFORE the crawl saves, so the report can
 * diff against it. Everything the crawl writes - name, category, price,
 * lastSeenAt - is overwritten in place, so this is the only moment the previous
 * values exist.
 */
export interface BeforeSnapshot {
  byStoreProductId: Map<
    string,
    { name: string; categoryPath: string | null; price: number | null; lastSeenAt: Date }
  >;
}

/**
 * One result per section label, products joined in order and counts added.
 * For a crawl that collects in passes (Continente refreshes, then examines),
 * each pass grouping by section on its own.
 */
export function mergeResultsByLabel(results: CategoryResult[]): CategoryResult[] {
  const byLabel = new Map<string, CategoryResult>();
  for (const r of results) {
    const was = byLabel.get(r.category.label);
    if (!was) {
      byLabel.set(r.category.label, { ...r, products: [...r.products] });
      continue;
    }
    was.products.push(...r.products);
    if (r.expected !== undefined) was.expected = (was.expected ?? 0) + r.expected;
    if (r.duplicates !== undefined) was.duplicates = (was.duplicates ?? 0) + r.duplicates;
  }
  return [...byLabel.values()];
}

export async function snapshotBefore(store: Store): Promise<BeforeSnapshot> {
  const rows = await prisma.catalogueProduct.findMany({
    where: { store },
    select: { storeProductId: true, name: true, categoryPath: true, price: true, lastSeenAt: true },
  });
  return {
    byStoreProductId: new Map(
      rows.map((r) => [
        r.storeProductId,
        { name: r.name, categoryPath: r.categoryPath, price: r.price, lastSeenAt: r.lastSeenAt },
      ])
    ),
  };
}

export interface ReportInput {
  store: Store;
  seenAt: Date;
  before: BeforeSnapshot;
  results: CategoryResult[];
  audit: CategoryAudit;
  publishedCounts: Map<string, number>;
  prices: PriceHistorySummary;
  http: HostStats[];
  drift: string[];
  shortSections: string[];
  sitemapSlugs: string[];
  sitemapUnknown: string[];
  baseline: { runs: number; since: Date | null };
  previousRun: {
    startedAt: Date;
    requests: number | null;
    fetchMs: number | null;
    sections: { label: string; expected: number | null }[];
  } | null;
  /**
   * True when the crawler keeps a row for a product listed without a price -
   * Pingo Doce's product pages do, for the products the store marks
   * unavailable ("Indisponível"), about 2,400 of them. A missing price is then
   * the store's own statement, not a parse fault, and the
   * crawler watches its share itself (pingodoce-report.ts) instead of warning
   * on every one.
   */
  unpricedIsStock?: boolean;
  /**
   * With `unpricedIsStock`, the share of products on sale that may have no
   * price before the report warns that the price reader may have broken. For a
   * store whose crawler does not watch that share itself (Continente).
   */
  maxUnpricedShare?: number;
}

export async function buildDailyReport(input: ReportInput): Promise<DailyReport> {
  const { store, seenAt, before, results, audit } = input;
  const seenIds = new Set(results.flatMap((r) => r.products.map((p) => p.id)));

  // --- what changed about individual products -------------------------------
  // Grouped by section so the examples can be spread across them rather than
  // taken in crawl order, which is not a property of the data.
  const newBySection = new Map<string, ProductNote[]>();
  const movedBySection = new Map<string, ProductNote[]>();
  const renamedBySection = new Map<string, ProductNote[]>();
  const returnedBySection = new Map<string, ProductNote[]>();
  const moversBySection = new Map<string, ProductNote[]>();
  const absurdBySection = new Map<string, ProductNote[]>();
  const push = (map: Map<string, ProductNote[]>, section: string, note: ProductNote) => {
    const bucket = map.get(section) ?? [];
    bucket.push(note);
    map.set(section, bucket);
  };
  let newCount = 0;
  let movedCount = 0;
  let renamedCount = 0;
  let returnedCount = 0;

  // A product is "returned" if the crawl saw it but its previous sighting
  // predates the last run - it was absent and is back. Distinguishing this from
  // a genuine new listing matters, because pagination instability makes
  // products flicker in and out, and a report that calls every flicker a
  // disappearance is one nobody reads.
  const previousCutoff = input.previousRun?.startedAt;

  for (const result of results) {
    const sectionLabel = result.category.label;
    for (const product of result.products) {
      const was = before.byStoreProductId.get(product.id);
      if (!was) {
        newCount++;
        push(newBySection, sectionLabel, { storeProductId: product.id, name: product.name });
        continue;
      }

      if (previousCutoff && was.lastSeenAt < previousCutoff) {
        returnedCount++;
        push(returnedBySection, sectionLabel, {
          storeProductId: product.id,
          name: product.name,
          detail: `last seen ${was.lastSeenAt.toISOString().slice(0, 16).replace("T", " ")}`,
        });
      }

      const nowCategory = product.category || null;
      if (was.categoryPath && nowCategory && was.categoryPath !== nowCategory) {
        movedCount++;
        push(movedBySection, sectionLabel, {
          storeProductId: product.id,
          name: product.name,
          detail: `${was.categoryPath} became ${nowCategory}`,
        });
      }

      if (was.name !== product.name) {
        renamedCount++;
        push(renamedBySection, sectionLabel, {
          storeProductId: product.id,
          name: product.name,
          detail: `was "${was.name}"`,
        });
      }

      if (was.price !== null && product.price !== null && was.price > 0) {
        const ratio = product.price / was.price;
        const move = Math.abs(ratio - 1);
        if (ratio >= PRICE_ABSURD || ratio <= 1 / PRICE_ABSURD) {
          push(absurdBySection, sectionLabel, {
            storeProductId: product.id,
            name: product.name,
            detail: `${was.price} to ${product.price}`,
          });
        } else if (move >= PRICE_MOVE) {
          push(moversBySection, sectionLabel, {
            storeProductId: product.id,
            name: product.name,
            detail: `${was.price} to ${product.price}`,
          });
        }
      }
    }
  }

  const newProducts = spread(newBySection, SAMPLE);
  const moved = spread(movedBySection, SAMPLE);
  const renamed = spread(renamedBySection, SAMPLE);
  const returned = spread(returnedBySection, SAMPLE);
  const movers = spread(moversBySection, SAMPLE);
  // Every implausible price is carried, not a sample: this is the check that
  // stands between a broken parser and a database of wrong prices, so the count
  // being exact matters more than the list being short.
  const absurd = [...absurdBySection.values()].flat();
  const absurdCount = absurd.length;

  // --- what the crawl did not see -------------------------------------------
  // Products still tracked, or delisted by this very run. Until 22 October 2026
  // every unseen row counted, so "already missing before this run" was mostly
  // products delisted weeks earlier (864 at Continente that day).
  const missingRows = await prisma.catalogueProduct.findMany({
    where: { store, lastSeenAt: { lt: seenAt }, OR: [{ delistedAt: null }, { delistedAt: { gte: seenAt } }] },
    select: { storeProductId: true, name: true, lastSeenAt: true, categoryPath: true },
    orderBy: { lastSeenAt: "desc" },
  });
  const disappearedNow = missingRows.filter((r) => previousCutoff === undefined || r.lastSeenAt >= previousCutoff);
  const stillMissing = missingRows.length - disappearedNow.length;

  // --- data quality: products still on sale ----------------------------------
  const live = { store, delistedAt: null };
  const [total, missingPrice, outOfStock, missingBrand, missingCategory, missingUrl] = await Promise.all([
    prisma.catalogueProduct.count({ where: live }),
    prisma.catalogueProduct.count({ where: { ...live, price: null } }),
    prisma.catalogueProduct.count({ where: { ...live, unavailableAt: { not: null } } }),
    prisma.catalogueProduct.count({ where: { ...live, OR: [{ brand: null }, { brand: "" }] } }),
    prisma.catalogueProduct.count({ where: { ...live, categoryPath: null } }),
    prisma.catalogueProduct.count({ where: { ...live, url: "" } }),
  ]);

  // --- what this does to the live site --------------------------------------
  // Asked through the pair's own links rather than with a list of ids. The list
  // version passed every unseen product twice in one query, and on 4 October
  // 2026 that was 591 products - 1,182 values, past the 999 the database driver
  // accepts - so the run crashed at its very last step. The list only grows as
  // the store delists products; a join has no such ceiling.
  const unseen = { store, lastSeenAt: { lt: seenAt } };
  const candidatePairsAffected = await prisma.matchCandidate.count({
    where: { OR: [{ a: unseen }, { b: unseen }] },
  });

  // --- the store's own published counts, run over run -----------------------
  const publishedCountChanges: { label: string; was: number; now: number }[] = [];
  let publishedCountsCompared = 0;
  for (const previous of input.previousRun?.sections ?? []) {
    const now = input.publishedCounts.get(previous.label);
    if (previous.expected === null || now === undefined) continue;
    publishedCountsCompared++;
    if (now !== previous.expected) publishedCountChanges.push({ label: previous.label, was: previous.expected, now });
  }

  // --- requests -------------------------------------------------------------
  const http = totalStats(input.http);
  const previousPerRequest =
    input.previousRun?.fetchMs && input.previousRun.requests
      ? input.previousRun.fetchMs / input.previousRun.requests
      : null;
  const nowPerRequest = http.requests > 0 ? http.fetchMs / http.requests : null;
  const slowdown =
    previousPerRequest && nowPerRequest ? nowPerRequest / previousPerRequest : null;

  // --- verdict --------------------------------------------------------------
  // FAIL is reserved for "the data is wrong or the site is about to show
  // something wrong". Everything else that merely deserves a look is WARN.
  const problems: string[] = [];
  if (input.shortSections.length > 0) {
    problems.push(`section(s) came up short: ${input.shortSections.join(", ")}`);
  }
  if (audit.missing.length > 0) {
    problems.push(`configured categories no longer published: ${audit.missing.join(", ")}`);
  }
  if (absurdCount > 0) {
    problems.push(`${absurdCount} price(s) moved by more than ${PRICE_ABSURD}x - likely a parse bug`);
  }
  const fail = problems.length > 0;

  const warnings: string[] = [];
  if (audit.unknown.length > 0) {
    warnings.push(
      `${audit.unknown.length} category(ies) published but neither crawled nor known non-food: ${audit.unknown
        .map((c) => c.cgid)
        .join(", ")}`
    );
  }
  for (const d of input.drift) warnings.push(d);
  if (missingPrice > 0 && !input.unpricedIsStock) warnings.push(`${missingPrice} product(s) have no price`);
  // Out of stock, whether or not the store still shows a price (since 1
  // November 2026 Continente's keep theirs): far above the usual share means
  // the reader of the mark has broken, not that a third of the store sold out.
  if (input.unpricedIsStock && input.maxUnpricedShare !== undefined && total > 0 && outOfStock / total > input.maxUnpricedShare) {
    warnings.push(
      `${outOfStock} of ${total} products on sale (${Math.round((100 * outOfStock) / total)}%) are marked out of stock, ` +
        `more than the ${Math.round(100 * input.maxUnpricedShare)}% expected - the stock reader may have broken`
    );
  }
  const unknownReason = unknownAvailabilityReason(input.prices);
  if (unknownReason) warnings.push(unknownReason);
  if (missingUrl > 0) warnings.push(`${missingUrl} product(s) have no url`);
  if (slowdown !== null && slowdown > SLOWDOWN) {
    warnings.push(`requests are ${slowdown.toFixed(1)}x slower than last run - possible throttling`);
  }
  if (http.retries > 0) warnings.push(`${http.retries} request(s) had to be retried`);
  problems.push(...warnings);

  return {
    store,
    runAt: seenAt.toISOString(),
    verdict: fail ? "FAIL" : warnings.length > 0 ? "WARN" : "OK",
    problems,
    baseline: {
      runs: input.baseline.runs,
      since: input.baseline.since ? input.baseline.since.toISOString() : null,
    },
    scraper: {
      sections: results.map((r) => ({
        label: r.category.label,
        collected: r.products.length,
        expected: r.expected ?? null,
        duplicates: r.duplicates ?? 0,
        short: r.expected ? Math.max(0, r.expected - (r.products.length + (r.duplicates ?? 0))) : 0,
      })),
      requests: http.requests,
      megabytes: megabytes(http.bytes) ?? 0,
      transferredMegabytes: megabytes(http.wireBytes),
      minutesFetching: Number((http.fetchMs / 60000).toFixed(1)),
      retries: http.retries,
      slowdown: slowdown === null ? null : Number(slowdown.toFixed(2)),
    },
    quality: { total, missingPrice, outOfStock, missingBrand, missingCategory, missingUrl },
    catalogue: {
      seen: seenIds.size,
      newProducts: newCount,
      disappeared: disappearedNow.length,
      stillMissing,
      returned: returnedCount,
      moved: movedCount,
      renamed: renamedCount,
      samples: {
        newProducts,
        disappeared: spread(
          disappearedNow.reduce((map, r) => {
            const section = (r.categoryPath ?? "(none)").split("/")[0];
            const bucket = map.get(section) ?? [];
            bucket.push({ storeProductId: r.storeProductId, name: r.name });
            map.set(section, bucket);
            return map;
          }, new Map<string, ProductNote[]>()),
          SAMPLE
        ),
        returned,
        moved,
        renamed,
      },
    },
    prices: { ...input.prices, movers, absurd },
    categories: {
      published: audit.unknown.length + audit.missing.length + input.publishedCounts.size,
      crawled: results.length,
      unknown: audit.unknown.map((c) => ({ cgid: c.cgid, label: c.label, hitCount: c.hitCount })),
      missing: audit.missing,
      publishedCountChanges,
      publishedCountsCompared,
      sitemapSlugs: input.sitemapSlugs.length,
      sitemapUnknown: input.sitemapUnknown,
    },
    live: { candidatePairsAffected },
    drift: input.drift,
  };
}

/**
 * A report for a crawl that did not finish.
 *
 * The run you most need a written record of is the one that broke, and until
 * now that was the one run that produced nothing: the report was built after a
 * successful crawl, so a category answering HTTP 500 - which is exactly how a
 * renamed category shows up - left an exit code and no explanation.
 *
 * Carries whatever was established before the failure, which is often the
 * useful part: the category audit runs first, so a report can say "the crawl
 * died AND the store stopped publishing `mercearias`" rather than leaving the
 * two facts to be connected by hand.
 */
export function buildFailureReport(input: {
  store: Store;
  seenAt: Date;
  error: unknown;
  audit: CategoryAudit | null;
  http: HostStats[];
  baseline: { runs: number; since: Date | null };
}): DailyReport {
  const message = input.error instanceof Error ? input.error.message : String(input.error);
  const problems = [`the crawl did not finish: ${message}`];

  if (input.audit?.missing.length) {
    problems.push(
      `configured categories no longer published: ${input.audit.missing.join(", ")} ` +
        `- a likely cause of the failure above`
    );
  }
  if (input.audit?.unknown.length) {
    problems.push(
      `categories published but neither crawled nor known non-food: ${input.audit.unknown
        .map((c) => c.cgid)
        .join(", ")}`
    );
  }

  const http = totalStats(input.http);

  return {
    store: input.store,
    runAt: input.seenAt.toISOString(),
    verdict: "FAIL",
    problems,
    baseline: {
      runs: input.baseline.runs,
      since: input.baseline.since ? input.baseline.since.toISOString() : null,
    },
    scraper: {
      sections: [],
      requests: http.requests,
      megabytes: megabytes(http.bytes) ?? 0,
      transferredMegabytes: megabytes(http.wireBytes),
      minutesFetching: Number((http.fetchMs / 60000).toFixed(1)),
      retries: http.retries,
      slowdown: null,
    },
    // Nothing was saved, so nothing is asserted about the catalogue. Zeroes here
    // would read as "checked and fine".
    quality: { total: 0, missingPrice: 0, missingBrand: 0, missingCategory: 0, missingUrl: 0 },
    catalogue: {
      seen: 0,
      newProducts: 0,
      disappeared: 0,
      stillMissing: 0,
      returned: 0,
      moved: 0,
      renamed: 0,
      samples: { newProducts: [], disappeared: [], returned: [], moved: [], renamed: [] },
    },
    prices: { unchanged: 0, changed: 0, opened: 0, skipped: 0, movers: [], absurd: [] },
    categories: {
      published: input.audit ? input.audit.unknown.length + input.audit.missing.length : 0,
      crawled: 0,
      unknown: input.audit?.unknown.map((c) => ({ cgid: c.cgid, label: c.label, hitCount: c.hitCount })) ?? [],
      missing: input.audit?.missing ?? [],
      publishedCountChanges: [],
      sitemapSlugs: 0,
      sitemapUnknown: [],
    },
    live: { candidatePairsAffected: 0 },
    drift: [],
    incomplete: true,
  };
}
