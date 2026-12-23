import { scrapeContinente } from "../continente";
import type { ScrapeResult } from "../types";
import { failedPageVerdict, fetchHtml } from "../http";
import type { SearchHit } from "../search/types";
import type { CategoryResult, CrawlProgress } from "./types";
import { productIdFromUrl } from "./product-id";
import { topSection } from "../../lib/store-sections";

/**
 * The COMPLIANT Continente crawler: one request per product page.
 *
 * Continente's robots.txt disallows the listing-grid parameters (`/*?cgid`,
 * `/*?start=`, `/*?sz`) and points crawlers at its sitemap instead. This route
 * follows that: product URLs come from the sitemap it advertises, and each
 * product is read from its own page, which nothing in robots.txt forbids.
 *
 * The cost, compared with reading listing grids (the route this replaced):
 *
 *   listing grids       562 requests, ~14 min, 35 products per request
 *   this one         ~17,000 requests, ~5 hours, 1 product per request
 *
 * In exchange it returns MORE per product - the barcode and package size, which
 * listing tiles never carry - so a pass here does the work of a crawl and an
 * enrichment at once. It is also resumable by construction: the caller decides
 * which products to fetch, so a daily budget can refresh the stalest slice and
 * still make deterministic progress through the catalogue.
 *
 * DB-free like the other crawlers: the caller chooses the targets, this fetches
 * them, the runner persists.
 */

/**
 * Sitemap files Continente advertises in its robots.txt.
 *
 * Overridable so the failure path can actually be exercised. "What happens when
 * the sitemap is unreachable?" is a question with a real answer - discovery is
 * skipped and the price refresh continues - and an answer nobody would ever
 * check if testing it meant waiting for a genuine outage.
 */
function sitemapIndexUrl(): string {
  // Read per call, not at import: a module-level constant is fixed before any
  // test can set the variable, which silently sends the "offline" test to the
  // live site instead - measured, it fetched all six real sitemaps.
  return process.env.CONTINENTE_SITEMAP_URL ?? "https://www.continente.pt/sitemap_index.xml";
}

export interface ProductTarget {
  storeProductId: string;
  url: string;
  /** The shelf we hold for it, used when its page names none. */
  categoryPath?: string | null;
  /**
   * The shelf its last "not food" verdict recorded, for a verdict asked again:
   * used only when tonight's reading names no shelf. Through the AI connection
   * that is any product out of stock, whose shelf its search cannot find - the
   * capon filed under "Natal/Ceia de Natal" (15 December 2026). Kept apart
   * from categoryPath, which would stop the connection looking for its
   * current shelf.
   */
  checkedShelf?: string | null;
  /**
   * The shelf to search first when looking for its current one, for a product
   * asked about again (continente-connection.ts, shelfViaConnection). Only
   * where to look: unlike checkedShelf it never decides unsearched.
   */
  knownShelf?: string | null;
  /** where similar products sit, for one with no recorded shelf (likely-shelf.ts): only where to look first */
  guessedShelf?: string | null;
  /** The name we hold, for the AI connection's search (continente-connection.ts). */
  name?: string | null;
  /** The price and promotion we hold, to settle a promotion's (continente-connection.ts). */
  held?: { price: number | null; regularPrice: number | null; onPromotion: boolean | null; packageSize?: number | null; unit?: string | null } | null;
  /** Whether tonight's published sitemap list names it (continente-connection.ts); undefined without one. */
  listed?: boolean;
}

/** A page that told us the product is gone. */
export interface DeadProduct {
  storeProductId: string;
  url: string;
  reason: string;
}

/** A page that answered, for a real product we do not track. */
export interface NonFoodProduct {
  storeProductId: string;
  url: string;
  name: string;
  categoryPath: string | null;
}

export interface ProductCrawlResult {
  /** grouped by the top segment of each product's own category path */
  results: CategoryResult[];
  fetched: number;
  /**
   * Pages that said the product is gone: delisted, and about half the sitemap.
   * Returned as data rather than a count because each one is evidence about a
   * specific product - it advances that product's delisting counter and, for a
   * never-seen id, settles what it is once and for all.
   */
  dead: DeadProduct[];
  /** products whose category is not one we treat as food */
  nonFood: NonFoodProduct[];
  /**
   * Failures we could NOT interpret - a 5xx, a socket error, anything that
   * means "we could not tell" rather than "it is gone". Kept apart from `dead`
   * because counting them as delistings would let one bad night mark thousands
   * of live products as discontinued.
   */
  unreachable: DeadProduct[];
}

/**
 * The address to store for a product after fetching it: where it now answers,
 * when Continente has moved it, so the next crawl goes straight there instead
 * of through a redirect. Only when the id in it is unchanged - Continente's
 * moves of 18 October 2026 changed only the words before the id; a redirect
 * to some other product's page is not this product's new address.
 */
export function addressToStore(target: ProductTarget, finalUrl: string | undefined): string {
  return finalUrl && productIdFromUrl(finalUrl) === target.storeProductId ? finalUrl : target.url;
}

/** The shelf a fetched product is judged by: its page's, else the one we hold, else its last verdict's. */
export function shelfOf(pageShelf: string | null, target: ProductTarget): string | null {
  return pageShelf ?? target.categoryPath ?? target.checkedShelf ?? null;
}

export { productIdFromUrl };

export interface SitemapResult {
  /** every published product URL, keyed by the id embedded in it */
  urls: Map<string, string>;
  /**
   * When the sitemap says each product last changed, as epoch milliseconds,
   * for the ids that publish one.
   *
   * The point of keeping it: ~88,000 published ids have never been opened, and
   * at a few thousand a night the order they are opened in decides what gets
   * found this month rather than next. Newest-first puts products the store
   * has just touched at the front, which is where a newly listed product is.
   * Opening them in sitemap order instead is effectively arbitrary.
   *
   * A number, not the published string - see the note at the parse site.
   */
  lastmod: Map<string, number>;
  /**
   * How many product sitemap FILES the index listed - six, at the time of
   * writing.
   *
   * Recorded separately from the address count because it catches what the
   * count cannot. The files need not be equally sized, so if the index stopped
   * listing a small one, the addresses might drop by less than the 5% that
   * makes a shrunken sitemap suspicious, and nothing would notice. "Six files
   * yesterday, five today" is unambiguous whatever their sizes - and unlike the
   * address count it means something on a first run too, since an index
   * listing zero product files is wrong on its face.
   */
  files: number;

  /**
   * Entries found in each file, in the order the index listed them.
   *
   * The aggregate count hides partial damage. A file truncated at 90% loses
   * about 1.5% of the addresses - comfortably under the 5% that makes a
   * shrunken sitemap suspicious, so nothing fires - while a file that suddenly
   * yields 200 entries instead of 20,000 is unambiguous on its own. Comparing
   * each file against itself catches what comparing the total cannot.
   */
  perFile: { url: string; entries: number }[];

  /**
   * `<loc>` entries we could not turn into a product id, and so silently
   * dropped.
   *
   * This is not hypothetical: the id pattern once matched digits only, which
   * discarded 170 of the 101,398 published URLs without a word, and it surfaced
   * only because someone audited the sitemap by hand months later. A count that
   * should be zero is the cheapest possible alarm for the next time the URL
   * shape changes.
   */
  unparseable: number;
  /** a few of them, so the report can show what the new shape looks like */
  unparseableSamples: string[];
}

/** Examples of dropped URLs carried for the report. */
const UNPARSEABLE_SAMPLES = 5;

/**
 * Every product URL Continente publishes, keyed by the id embedded in the URL
 * (`...-2597619.html`). Six requests.
 *
 * A superset, not a statement of what exists: measured, ~42,000 of the ~101,000
 * entries are delisted products whose pages return nothing. It is reliable for
 * re-finding products we already know about, and unreliable as a census.
 *
 * All the files or none: one that fails throws rather than returning a partial
 * set, because five files of six looks exactly like a smaller shop, and the
 * caller would read a sixth of the catalogue as no longer published.
 */
export async function discoverProductUrls(): Promise<SitemapResult> {
  const index = await fetchHtml(sitemapIndexUrl());
  const maps = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => m[1])
    .filter((u) => u.includes("product"));

  const urls = new Map<string, string>();
  const lastmod = new Map<string, number>();
  const perFile: { url: string; entries: number }[] = [];
  const unparseableSamples: string[] = [];
  let unparseable = 0;

  for (const map of maps) {
    const xml = await fetchHtml(map);
    let entries = 0;
    // Each <loc>, plus the <lastmod> published beside it when there is one.
    // Continente writes one per product:
    //
    //   <url><loc>...-4546577.html</loc><lastmod>2026-08-27T22:41:49+00:00</lastmod>
    //        <changefreq>daily</changefreq><priority>0.5</priority></url>
    //
    // The <lastmod> group is optional and the <url> wrapper is deliberately NOT
    // required. Anchoring on `<url>` matched the live files but broke on a
    // bare-<loc> sitemap, and it would break again on `<url >`, an attribute, or
    // a newline where none was expected. The date belongs to the address it
    // follows either way.
    //
    // Stored as a NUMBER rather than the matched text. A capture is a view into
    // the 5 MB file it came from, and 105,285 of them would pin every sitemap in
    // memory for the whole run; `Date.parse` ends that in one step. See
    // `detached` in scrapers/types.ts for the crash that taught us this.
    for (const entry of xml.matchAll(
      /<loc>(https:\/\/www\.continente\.pt\/produto\/[^<]+)<\/loc>(?:\s*<lastmod>([^<]*)<\/lastmod>)?/g
    )) {
      entries++;
      const id = productIdFromUrl(entry[1]);
      if (id) {
        urls.set(id, entry[1]);
        const when = entry[2] ? Date.parse(entry[2]) : NaN;
        if (Number.isFinite(when)) lastmod.set(id, when);
      } else {
        // Counted rather than skipped in silence: this is how 170 URLs went
        // missing for months.
        unparseable++;
        if (unparseableSamples.length < UNPARSEABLE_SAMPLES) unparseableSamples.push(entry[1]);
      }
    }
    perFile.push({ url: map, entries });
  }

  return { urls, lastmod, files: maps.length, perFile, unparseable, unparseableSamples };
}

/**
 * Fetch each target's product page and build catalogue rows from it.
 *
 * `isFood` decides what to keep. The caller supplies it because this crawler is
 * also how NEW products get classified: a product we have never seen has no
 * stored category, and its own page is the only place to learn one.
 */
export async function fetchProducts(
  targets: ProductTarget[],
  opts: {
    isFood: (categoryPath: string | null, name: string) => boolean;
    onProgress?: (p: CrawlProgress) => void;
    /**
     * Called with each batch of food products as it is collected, so a long run
     * can be saved as it goes. A full Continente pass takes about five hours,
     * and holding all of it until the end means a dropped connection at hour
     * four loses the night.
     */
    onBatch?: (products: SearchHit[]) => Promise<void>;
    /** products per `onBatch` call */
    batchSize?: number;
    /**
     * How one product is read: its website page by default, or Continente's AI
     * connection (continente-connection.ts) since the website refuses the
     * server (14 December 2026).
     */
    scrape?: (target: ProductTarget) => Promise<ScrapeResult>;
  }
): Promise<ProductCrawlResult> {
  const bySection = new Map<string, SearchHit[]>();
  const dead: DeadProduct[] = [];
  const nonFood: NonFoodProduct[] = [];
  const unreachable: DeadProduct[] = [];
  const batchSize = opts.batchSize ?? 500;
  let pending: SearchHit[] = [];
  let fetched = 0;
  /** food products kept so far - the number that went to zero on 18 October */
  let kept = 0;

  const flush = async () => {
    if (pending.length === 0 || !opts.onBatch) return;
    await opts.onBatch(pending);
    pending = [];
  };

  for (const [i, target] of targets.entries()) {
    // Reported every 100 pages whatever those pages gave. Until 19 October 2026
    // this was reported only after a page that yielded a FOOD product, so on the
    // night every product read as non-food the log simply went quiet for an
    // hour, which looked like a stall rather than what it was.
    if (i > 0 && i % 100 === 0) {
      opts.onProgress?.({
        category: { cgid: "produtos", label: "product pages" },
        page: i,
        collected: kept,
      });
    }
    let product;
    try {
      product = opts.scrape ? await opts.scrape(target) : await scrapeContinente(target.url);
    } catch (error) {
      const err = error as Error;
      // A 404, or a page that loaded with no product data on it, both mean the
      // store no longer sells this - roughly half of the sitemap's unseen
      // entries are in that state. Anything else - no answer at all included -
      // means we could not tell, and must not be mistaken for a delisting
      // (failedPageVerdict in http.ts).
      const gone = failedPageVerdict(error) === "gone";
      (gone ? dead : unreachable).push({
        storeProductId: target.storeProductId,
        url: target.url,
        reason: err.message.slice(0, 100),
      });
      continue;
    }

    fetched++;

    // A page with a price but no shelf at all says nothing about whether the
    // product is food. Seen on 19 October 2026: Continente left some products
    // (its own chicken wings, thighs, giblets...) off every shelf of its new
    // layout, and reading "no shelf" as "unknown section, so not food" stopped
    // tracking them. The shelf we already hold stands in when there is one; a
    // product we know nothing about is "could not tell", asked again next time.
    const shelf = shelfOf(product.categoryPath, target);
    if (shelf === null) {
      unreachable.push({
        storeProductId: target.storeProductId,
        url: target.url,
        reason: "the page names no shelf",
      });
      continue;
    }

    if (!opts.isFood(shelf, product.name)) {
      nonFood.push({
        storeProductId: target.storeProductId,
        url: target.url,
        name: product.name,
        categoryPath: shelf,
      });
      continue;
    }

    const section = topSection(shelf);
    const hit: SearchHit = {
      id: target.storeProductId,
      name: product.name,
      price: product.price,
      availability: product.availability,
      availabilitySign: product.availabilitySign,
      brand: product.brand || "Continente",
      category: shelf,
      url: addressToStore(target, product.finalUrl),
      // The point of paying a request per product: the page carries what no
      // listing tile does. Set even when null, because here null means "this
      // page has no barcode", not "this source could not know".
      ean: product.ean,
      packageSize: product.packageSize,
      unit: product.packageUnit,
      tinWeights: product.tinWeights,
      pageCount: product.pageCount,
      onPromotion: product.onPromotion,
      regularPrice: product.regularPrice,
      promoEndsAt: product.promoEndsAt,
      shownUnitPrice: product.shownUnitPrice?.value ?? null,
      shownUnitPriceUnit: product.shownUnitPrice?.unit ?? null,
    };
    const list = bySection.get(section) ?? [];
    list.push(hit);
    bySection.set(section, list);
    pending.push(hit);
    kept++;

    if (pending.length >= batchSize) await flush();

  }

  await flush();

  return {
    results: [...bySection.entries()].map(([section, products]) => ({
      category: { cgid: section, label: section },
      products,
    })),
    fetched,
    dead,
    nonFood,
    unreachable,
  };
}
