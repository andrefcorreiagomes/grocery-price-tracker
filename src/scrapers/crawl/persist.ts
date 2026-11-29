import { prisma } from "../../lib/db";
import { matchableEan } from "../../lib/barcodes";
import type { Store } from "@/lib/stores";
import { syncStores } from "../../lib/stores-db";
import { recordPrices, type PriceHistorySummary, type PriceObservation } from "./price-history";
import type { SearchHit } from "../search/types";
import type { CategoryResult } from "./types";

/**
 * Saved as not for sale: the reader said so, or there is no price to sell at.
 * Unknown is compared as for sale, as before availability was read (see
 * Availability in ../types).
 */
function notForSale(p: SearchHit): boolean {
  return p.price === null || p.availability === "not_for_sale";
}

/**
 * The same product name, give or take capitals, accents, punctuation and
 * spacing (sizes are kept: a new pack size under a new barcode is a new
 * product). A barcode change under an unchanged name is the same product:
 * on 25 October 2026, 126 of the 131 Continente products ever set aside as
 * "replaced" had exactly the name of the product that took their number -
 * Continente, or the maker, switches between two barcodes ("Lotus Dots"
 * 8424465654011 to ...4080 and back), and setting them aside split their price
 * histories (assumption 2.17).
 */
export function sameName(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  const plain = (s: string) =>
    s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return plain(a) === plain(b);
}

export interface PersistSummary {
  label: string;
  total: number;
  created: number;
  updated: number;
}

/**
 * How many upserts to send per transaction. SQLite commits every statement it is
 * given on its own unless they are wrapped, and that commit - not the write - is
 * what costs. Batching keeps the win without holding the single write lock for
 * the length of a whole department.
 */
const CHUNK = 500;

export interface PersistResult {
  summaries: PersistSummary[];
  prices: PriceHistorySummary;
  /**
   * Products whose id arrived carrying a different barcode than the row holds -
   * held aside, unwritten, for the caller to archive once the brakes have
   * cleared. Empty on every normal run.
   */
  swaps: IdentitySwap[];
  /** rows whose stored barcode stopped being readable this run */
  barcodesLost: number;
  /** rows where a stored barcode could be compared at all - the denominator */
  barcodesCompared: number;
  /**
   * The single instant this run stamped on everything it saw. The daily report
   * needs it to ask the only question the catalogue cannot answer for itself:
   * which products did this crawl NOT see?
   */
  seenAt: Date;
}

/**
 * Barcode and size, but only from a source that could actually know them.
 *
 * A listing crawl leaves these `undefined`, and undefined fields are omitted
 * from the write - so a fast crawl cannot erase a barcode that a product-page
 * crawl established. A product-page crawl sets them, including to null, because
 * there it means "this page has no barcode" rather than "I did not look".
 *
 * Barcode and size are written independently. They used to travel together,
 * which was harmless while only a product page could know a size - but an
 * Auchan listing tile now carries a size (from the store's per-unit figure) and
 * never a barcode. Written together, that would have erased every Auchan
 * barcode and stamped `enrichedAt`, which means "a product page was read".
 */
export function enrichment(p: {
  ean?: string | null;
  packageSize?: number | null;
  unit?: string | null;
  sizeSource?: "page" | "listing";
  tinWeights?: { full: number | null; drained: number | null };
  pageCount?: number | null;
  onPromotion?: boolean;
  regularPrice?: number | null;
  promoEndsAt?: Date | null;
  shownUnitPrice?: number | null;
  shownUnitPriceUnit?: string | null;
}) {
  return {
    ...(p.ean === undefined
      ? {}
      : { ean: p.ean ?? null, eanNormalized: matchableEan(p.ean), enrichedAt: new Date() }),
    ...(p.packageSize === undefined
      ? {}
      : { packageSize: p.packageSize ?? null, unit: p.unit ?? null, sizeSource: p.sizeSource ?? "page" }),
    // A tin's two weights as the page labels them, written whenever the page was
    // read - nulls included, so a label the store took away goes too. What the
    // nightly works out from other stores (npm run tins:weights) is worked out
    // again after every crawl, so writing over it here loses nothing.
    ...(p.tinWeights === undefined
      ? {}
      : {
          fullWeight: p.tinWeights.full,
          fullWeightSource: p.tinWeights.full === null ? null : "page",
          drainedWeight: p.tinWeights.drained,
          drainedWeightSource: p.tinWeights.drained === null ? null : "page",
        }),
    // The count a page's label gives ("emb. 20 un"), written whenever the page
    // was read, a null included (the owner's yes, 29 November 2026).
    ...(p.pageCount === undefined ? {} : { pageCount: p.pageCount }),
    // Same rule for the promotion and the store's displayed unit price: written
    // only by a source that could see them, so a source that cannot (a listing
    // tile has no promotion) never erases what a page recorded.
    ...(p.onPromotion === undefined
      ? {}
      : { onPromotion: p.onPromotion, regularPrice: p.regularPrice ?? null, promoEndsAt: p.promoEndsAt ?? null }),
    ...(p.shownUnitPrice === undefined
      ? {}
      : { shownUnitPrice: p.shownUnitPrice ?? null, shownUnitPriceUnit: p.shownUnitPriceUnit ?? null }),
  };
}

/**
 * A product arriving under an id that already belongs to a DIFFERENT product,
 * proven by the barcode changing from one real value to another.
 *
 * Held aside rather than written. The decision to archive needs whole-run
 * totals - a thousand of these at once means the barcode reader broke, not that
 * a thousand products swapped - but batches are written as they arrive. Upsert
 * it now and the old row's name, price and category are gone before the brake
 * can decide, so the eventual tombstone would carry the impostor's data.
 */
export interface IdentitySwap {
  storeProductId: string;
  /** the barcode the row held before this run */
  previousEan: string;
  /** what arrived under the same id */
  incomingEan: string;
  /** the incoming product, unwritten - the caller inserts it after archiving */
  incoming: SearchHit;
  /** which section it arrived in, so the summary can still account for it */
  label: string;
}

export interface CatalogueWriter {
  /** the instant this whole run stamps on everything it saves */
  seenAt: Date;
  /** upsert one batch; safe to call repeatedly as the crawl proceeds */
  save(products: SearchHit[], label: string): Promise<void>;
  /**
   * Write products whose identity swap has already been resolved - the old row
   * archived under a retired id, leaving this one free. Skips swap detection,
   * which would otherwise hold the same product aside forever: the pre-run
   * barcode map still remembers the id's previous owner.
   */
  saveResolved(products: SearchHit[], label: string): Promise<void>;
  /** merged counts across every batch saved */
  finish(): PersistResult;
}

/**
 * A save path held open for the length of a crawl, so results can be written as
 * they arrive instead of all at the end.
 *
 * The compliant Continente crawler runs for about five hours. Accumulating five
 * hours of results in memory and writing once, at the end, means a dropped
 * connection at hour four loses the whole night. Saving every batch caps that
 * loss at a few minutes, and costs nothing: the same number of transactions, in
 * the same size, just spread across the run.
 *
 * Two things must still happen exactly once per run, which is why this is opened
 * rather than called:
 *
 *   - ONE `seenAt`. The report answers "which products did this run not see?" by
 *     comparing `lastSeenAt` against the run's instant. Per-batch timestamps
 *     would leave that question with no single answer.
 *   - ONE read of the existing ids. "Is this product new?" has to be judged
 *     against the table as it was BEFORE the run; re-reading per batch would
 *     make products created by batch 3 look pre-existing to batch 4.
 */
export async function openCatalogueWriter(store: Store): Promise<CatalogueWriter> {
  // Every saved row points at its store's row in the Store table, so make sure
  // the table holds every store in the code's list before the first save.
  await syncStores();

  // One instant for the whole run, so a crawl lands at a single point in time
  // rather than smeared across however long it took.
  const seenAt = new Date();

  // The pre-run barcode of every row, read in the same pass as the ids. This is
  // the only moment it exists: the upsert overwrites it, so a swap is
  // undetectable a millisecond later.
  const previousEan = new Map<string, string | null>();
  const previousName = new Map<string, string>();
  const previousUnit = new Map<string, string | null>();
  const known = new Set(
    (
      await prisma.catalogueProduct.findMany({
        where: { store },
        select: { storeProductId: true, eanNormalized: true, name: true, unit: true },
      })
    ).map((row) => {
      previousEan.set(row.storeProductId, row.eanNormalized);
      previousName.set(row.storeProductId, row.name);
      previousUnit.set(row.storeProductId, row.unit);
      return row.storeProductId;
    })
  );

  const byLabel = new Map<string, PersistSummary>();
  const priceTotals: PriceHistorySummary = {
    opened: 0,
    changed: 0,
    unchanged: 0,
    skipped: 0,
    availabilityChanged: 0,
    unknown: 0,
  };
  const swaps: IdentitySwap[] = [];
  let barcodesLost = 0;
  let barcodesCompared = 0;

  /**
   * Remove products whose id already belongs to a different product, holding
   * them aside unwritten. Comparing BEFORE the upsert is the whole point: the
   * write overwrites the stored barcode, so a swap is undetectable afterwards.
   */
  function withoutSwaps(incoming: SearchHit[], label: string): SearchHit[] {
    const kept: SearchHit[] = [];
    for (const p of incoming) {
      const stored = previousEan.get(p.id);
      const arriving = matchableEan(p.ean);

      // `undefined` means the row did not exist before this run; a listing crawl
      // leaves `ean` undefined, meaning "this source could not know". Neither is
      // evidence of anything.
      if (stored !== undefined && stored !== null && p.ean !== undefined) {
        barcodesCompared++;
        if (arriving === null) {
          // A barcode we held has stopped being readable. Far likelier to be our
          // parser than a real product change, so it never archives anything -
          // it is only counted, and a mass occurrence fails the run.
          barcodesLost++;
        } else if (arriving !== stored && !sameName(previousName.get(p.id), p.name)) {
          swaps.push({
            storeProductId: p.id,
            previousEan: stored,
            incomingEan: arriving,
            incoming: p,
            label,
          });
          continue; // held aside: not written this run
        }
      }
      kept.push(p);
    }
    return kept;
  }

  /** The upsert itself, shared by both entry points. */
  async function write(incoming: SearchHit[], label: string): Promise<void> {
      // A count of eggs or capsules ("un") comes from the size-filling step
      // (backfill-sizes.ts), never from the page, whose label carries no
      // weight for them. Erasing it every night and filling it again after the
      // crawl left about 245 Continente and 170 Pingo Doce products without a
      // size for hours, and recorded each as a false "size change" - noise in
      // the sitemap-date test (25 October 2026, assumptions 2.22 and 3.8).
      const products = incoming.map((p) =>
        p.packageSize === null && previousUnit.get(p.id) === "un" ? { ...p, packageSize: undefined, unit: undefined } : p
      );
      const summary = byLabel.get(label) ?? { label, total: 0, created: 0, updated: 0 };
      for (const p of products) {
        summary.total++;
        if (known.has(p.id)) {
          summary.updated++;
        } else {
          summary.created++;
          known.add(p.id); // so a repeat later in the same run counts as an update
        }
      }
      byLabel.set(label, summary);

      const observations: PriceObservation[] = [];
      for (let i = 0; i < products.length; i += CHUNK) {
        // The transaction returns the upserted rows, so ids for products created
        // just now are available without a second read.
        const saved = await prisma.$transaction(
          products.slice(i, i + CHUNK).map((p) =>
            prisma.catalogueProduct.upsert({
              where: { store_storeProductId: { store, storeProductId: p.id } },
              create: {
                store,
                storeProductId: p.id,
                name: p.name,
                brand: p.brand,
                categoryPath: p.category || null,
                price: p.price,
                url: p.url,
                firstSeenAt: seenAt,
                lastSeenAt: seenAt,
                lastCheckedAt: seenAt,
                unavailableAt: notForSale(p) ? seenAt : null,
                ...enrichment(p),
              },
              update: {
                name: p.name,
                brand: p.brand,
                categoryPath: p.category || null,
                price: p.price,
                url: p.url,
                lastSeenAt: seenAt,
                lastCheckedAt: seenAt,
                // Answering at all clears a delisting: a product that returns is
                // not delisted, however many nights it was missing. And whether
                // it is for sale is what this answer says: listed without a price
                // is "unavailable" (Pingo Doce's "Indisponível"), with one it is
                // back. One rule at every store since 22 October 2026 (code
                // review H7); before, Pingo Doce's unpriced rows were saved with
                // the marker cleared.
                deadCount: 0,
                delistedAt: null,
                delistReason: null,
                unavailableAt: notForSale(p) ? seenAt : null,
                ...enrichment(p),
              },
              select: { id: true, price: true },
            })
          )
        );

        // The transaction returns its rows in the order given.
        saved.forEach((row, j) => {
          const p = products[i + j];
          observations.push({
            productId: row.id,
            price: row.price,
            availability: notForSale(p) ? "not_for_sale" : (p.availability ?? "unknown"),
            availabilitySign: p.availabilitySign ?? (p.price === null ? "no price given" : "the source gives no availability"),
          });
        });
      }

      const prices = await recordPrices(observations, seenAt);
      priceTotals.opened += prices.opened;
      priceTotals.changed += prices.changed;
      priceTotals.unchanged += prices.unchanged;
      priceTotals.skipped += prices.skipped;
      // Optional in the type only because reports from before 2 November 2026 lack them.
      priceTotals.availabilityChanged = (priceTotals.availabilityChanged ?? 0) + (prices.availabilityChanged ?? 0);
      priceTotals.unknown = (priceTotals.unknown ?? 0) + (prices.unknown ?? 0);
  }

  return {
    seenAt,
    save: (products, label) => write(withoutSwaps(products, label), label),
    saveResolved: (products, label) => write(products, label),
    finish() {
      return {
        summaries: [...byLabel.values()],
        prices: priceTotals,
        seenAt,
        swaps,
        barcodesLost,
        barcodesCompared,
      };
    },
  };
}

/**
 * Upsert crawled products into CatalogueProduct by (store, storeProductId), so
 * all three runners share one save path. Writes name, brand, categoryPath,
 * price and url, and - only when the source can see them (`enrichment`) - the
 * barcode, size, promotion and displayed unit price, so a listing that cannot
 * see a size never erases one a product page gave. On an existing row it also
 * refreshes `lastSeenAt`, and leaves firstSeenAt untouched.
 *
 * Whether a row is new is decided from one up-front read of the store's existing
 * rows rather than a lookup before each upsert, and the upserts go out in
 * batches. A full three-store crawl saves ~75,000 products, which cost ~150,000
 * individually-committed queries before.
 *
 * It also records the price into `CataloguePrice`, which is why this reads the
 * existing price as well as the id: the crawl already knows every product's
 * price, and overwriting the column without keeping it threw away a daily
 * reading we had already paid the requests for.
 *
 * The one-shot form, for crawls that finish fast enough to save at the end. The
 * nightly Continente run opens the writer directly instead.
 */
export async function persistCatalogue(
  store: Store,
  results: CategoryResult[]
): Promise<PersistResult> {
  const writer = await openCatalogueWriter(store);
  for (const { category, products } of results) {
    await writer.save(products, category.label);
  }
  return writer.finish();
}
