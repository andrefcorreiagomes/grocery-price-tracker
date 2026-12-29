import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "../lib/db";
import {
  afterRefusal,
  BLOCKS,
  failedPageVerdict,
  fetchHtml,
  fetchPage,
  HttpError,
  httpStats,
  isBlockAnswer,
  NetworkError,
  REFUSALS,
  setHttpTimingForChecks,
  StoreRefusingError,
  stoppedStores,
} from "../scrapers/http";
import { ASSUMED_FOR_SALE, PageReadError, type Availability } from "../scrapers/types";
import { recordPrices } from "../scrapers/crawl/price-history";
import { STAYED_ON_PRODUCT_PAGE } from "../scrapers/continente";
import { fetchProducts } from "../scrapers/crawl/continente-products";
import { asPackLine, chooseSize, ConnectionNoPriceError, ConnectionUnsureError, findShelf, outOfStockFromConnection, parseShelfTree, productFromConnection, promotionFor, replyOf } from "../scrapers/continente-connection";
import { listAgeDays, parsePublishedList } from "../scrapers/crawl/continente-published-list";
import { enrichment } from "../scrapers/crawl/persist";
import { fetchPingoDoceProducts } from "../scrapers/crawl/pingodoce-products";
import {
  BATCH,
  clearChecks,
  DEAD_NIGHTS_BEFORE_DELISTING,
  delistedRecheckDue,
  recordDead,
  fillBarcodes,
  firstOfEach,
  forEachBatch,
  goneButListed,
  staleDelisted,
  recordRecategorised,
  recordUnavailable,
  stopTrackingMovedOut,
  touchChecked,
  verdictsNowFood,
} from "../scrapers/crawl/product-checks";
import { isContinenteFood, looksLikeFood } from "../scrapers/crawl/continente-backlog";
import { shelfOf } from "../scrapers/crawl/continente-products";
import { shelfGuesser } from "../scrapers/crawl/likely-shelf";
import { parseBarcodeFile } from "./continente-barcodes";
import { KIND_SHELF_SINCE, shelfMoves } from "../lib/kind-shelf";
import { kindAssignments, kindChanges, rowsToClassify, writeKindChanges } from "./classify-food-types";
import { buildGroups, shownOnSite } from "../lib/grouping";
import { auchanBarcodeFromHtml } from "../scrapers/auchan";
import { openCatalogueWriter } from "../scrapers/crawl/persist";
import { AUCHAN_FIELDS, changedFields, isPromotionEnding, isPromotionStarting, pageFieldsBefore, recordPageChanges, recordSitemapDates, type PageFields } from "../scrapers/crawl/sitemap-dates";
import { cheapestPerStore } from "../lib/comparison";
import { CHANGE_DAY_MIN, SAMPLE_SIZE, changeMade, endedYesterday, waitForNewPromotions, type Look } from "../scrapers/crawl/campaign-wait";

/**
 * The first three fixes of the code review of 22 October 2026
 * (docs/code-review-2026-10.md):
 *
 *   H1  a page that could not be fetched is "could not tell", never "gone"
 *   H2  lists of products reach the database in slices it accepts
 *   H3  a product no longer sold keeps its kind, for the price history
 *
 * H1 runs both page crawlers against a small server on this computer, so no
 * store is asked anything. H2 and H3 write a few made-up products under the
 * zzsafe- prefix and remove them.
 */

const PREFIX = "zzsafe-";
const STORE = "CONTINENTE" as const;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? "   " + detail : ""}`);
}

async function cleanup() {
  await prisma.sitemapDate.deleteMany({ where: { storeProductId: { startsWith: PREFIX } } });
  await prisma.pageChange.deleteMany({ where: { storeProductId: { startsWith: PREFIX } } });
  await prisma.productCheck.deleteMany({ where: { storeProductId: { startsWith: PREFIX } } });
  await prisma.catalogueProduct.deleteMany({ where: { storeProductId: { startsWith: PREFIX } } });
}

/** A Continente product page, cut down to what the reader reads. */
const CONTINENTE_PAGE =
  `<script type="application/ld+json">{"@type":"Product","name":"Atum Posta em Azeite","brand":{"name":"Bom Petisco"},"offers":{"price":"2.49"}}</script>` +
  `<script>var dl={&quot;item_category&quot;:&quot;Mercearia&quot;,&quot;item_category2&quot;:&quot;Conservas&quot;}</script>`;

/** A Pingo Doce product page, cut down the same way. */
const PINGO_DOCE_PAGE =
  `<script type="application/ld+json">{"@type":"Product","name":"Atum Posta em Azeite","brand":{"name":"Bom Petisco"}}</script>` +
  `<div class="prices"><span class="price">2,49 €</span></div><h1 class="product-unit-measure">0.12 Kg</h1>`;

/** The answers a store can give, by path. */
function startServer(): Promise<{ base: string; close: () => void }> {
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    if (path.startsWith("/gone")) {
      res.writeHead(404).end("not found");
    } else if (path.startsWith("/drop")) {
      // No answer at all: the connection is cut, as on a bad network night.
      req.socket.destroy();
    } else if (path.startsWith("/busy")) {
      res.writeHead(503, { "Retry-After": "0" }).end("busy");
    } else if (path.startsWith("/empty") || path === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end("<html><body>Página sem produto</body></html>");
    } else if (path.startsWith("/moved")) {
      // A product no longer sold, sent on to the home page.
      res.writeHead(302, { Location: "/" }).end();
    } else if (path.startsWith("/continente")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(CONTINENTE_PAGE);
    } else {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(PINGO_DOCE_PAGE);
    }
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ base: `http://127.0.0.1:${port}`, close: () => server.close() });
    })
  );
}

const ids = (list: { storeProductId: string }[]) => list.map((d) => d.storeProductId).sort().join(",");

async function verifyFailedPages() {
  console.log("  H1: a page that could not be fetched is never \"gone\"");
  check("a 404 is gone", failedPageVerdict(new HttpError(404, "u")) === "gone");
  check("a 410 is gone", failedPageVerdict(new HttpError(410, "u")) === "gone");
  check("a 503 after retries is could-not-tell", failedPageVerdict(new HttpError(503, "u")) === "unreachable");
  check("a 429 is could-not-tell", failedPageVerdict(new HttpError(429, "u")) === "unreachable");
  check("no answer at all is could-not-tell", failedPageVerdict(new NetworkError("u", "timed out")) === "unreachable");
  check("a page that loaded with no product on it is gone", failedPageVerdict(new PageReadError("no product")) === "gone");
  check("an error in our own code is could-not-tell", failedPageVerdict(new TypeError("x is undefined")) === "unreachable");
  check("so is any other error", failedPageVerdict(new Error("something")) === "unreachable");

  const server = await startServer();
  try {
    // Addresses end in "-<number>.html", as the stores' do, so the product
    // number can be read back from where the page landed.
    const paths = ["gone", "drop", "busy", "empty", "moved"];
    const continente = await fetchProducts(
      [...paths, "continente"].map((p, i) => ({ storeProductId: `${i}`, url: `${server.base}/${p}/produto-${i}.html` })),
      { isFood: () => true }
    );
    check("Continente: the 404, the page without a product and the one sent home are gone", ids(continente.dead) === "0,3,4", ids(continente.dead));
    check("Continente: the page without a product that stayed on its own address is marked apart",
      continente.dead.filter((d) => d.reason.startsWith(STAYED_ON_PRODUCT_PAGE)).map((d) => d.storeProductId).join() === "3");
    check("Continente: the cut connection and the 503 are could-not-tell", ids(continente.unreachable) === "1,2", ids(continente.unreachable));
    check("Continente: the real page is read", continente.fetched === 1 && continente.results[0]?.products[0]?.price === 2.49);

    const pingo = await fetchPingoDoceProducts(
      [...paths, "pingodoce"].map((p, i) => ({
        storeProductId: `${i}`,
        url: `${server.base}/${p}/produto-${i}.html`,
        section: "mercearia",
        categoryPath: "Mercearia/Conservas",
      }))
    );
    check("Pingo Doce: the 404 and the page sent home are gone", ids(pingo.dead) === "0,4", ids(pingo.dead));
    check("Pingo Doce: an unreadable page at the product's own address is could-not-tell, like the cut connection and the 503 (1.13)",
      ids(pingo.unreachable) === "1,2,3", ids(pingo.unreachable));
    check("Pingo Doce: the real page is read", pingo.fetched === 1 && pingo.withSize === 1);
  } finally {
    server.close();
  }
}

async function verifyBatching() {
  console.log("\n  H2: long lists of products reach the database in slices");
  const slices: number[] = [];
  const total = await forEachBatch(
    Array.from({ length: 1234 }, (_, i) => String(i)),
    async (slice) => {
      slices.push(slice.length);
      return slice.length;
    }
  );
  check(`1,234 ids go in slices of ${BATCH}`, slices.join(",") === "500,500,234" && total === 1234, slices.join(","));
  check("an empty list makes no query", (await forEachBatch([], async () => { throw new Error("called"); })) === 0);

  // 1,500 ids, three of them real: more than the database accepts in one list.
  await cleanup();
  for (const n of [1, 2, 3]) {
    await prisma.catalogueProduct.create({
      data: { store: STORE, storeProductId: `${PREFIX}${n}`, name: `Safety product ${n}`, url: "https://example.invalid/s" },
    });
  }
  const real = [1, 2, 3].map((n) => `${PREFIX}${n}`);
  const list = [...Array.from({ length: 1497 }, (_, i) => `${PREFIX}none-${i}`), ...real];
  const at = new Date();

  const survives = async (name: string, work: () => Promise<unknown>) => {
    try {
      await work();
      return true;
    } catch (e) {
      check(name, false, (e as Error).message.slice(-120));
      return false;
    }
  };
  const rows = () =>
    prisma.catalogueProduct.findMany({
      where: { storeProductId: { in: real } },
      select: { lastCheckedAt: true, unavailableAt: true, delistedAt: true },
    });

  if (await survives("touchChecked takes 1,500 ids", () => touchChecked(STORE, list, at))) {
    check("touchChecked takes 1,500 ids and marks the real ones", (await rows()).every((r) => r.lastCheckedAt?.getTime() === at.getTime()));
  }
  if (await survives("recordUnavailable takes 1,500 ids", () => recordUnavailable(STORE, list, at))) {
    check("recordUnavailable takes 1,500 ids and marks the real ones", (await rows()).every((r) => r.unavailableAt?.getTime() === at.getTime()));
  }
  if (await survives("recordRecategorised takes 1,500 ids", () => recordRecategorised(STORE, list, at))) {
    check("recordRecategorised takes 1,500 ids and marks the real ones", (await rows()).every((r) => r.delistedAt?.getTime() === at.getTime()));
  }
  if (await survives("clearChecks takes 1,500 ids", () => clearChecks(STORE, list))) {
    check("clearChecks takes 1,500 ids", true);
  }
  await cleanup();
}

async function verifyKindsKept() {
  console.log("\n  H3: a product no longer sold keeps its kind");
  const shelf = "Frutas e Legumes/Legumes/Batatas";
  const row = (id: string, delistedAt: Date | null, categoryPath = shelf) => ({
    id, store: STORE, storeProductId: id, name: "Batata Vermelha Continente", categoryPath, delistedAt,
  });
  const decided = kindAssignments([row("live", null), row("gone", new Date()), row("not-food", null, "Limpeza/Detergentes")]);
  const kindOf = (id: string) => decided.find((d) => d.id === id)?.foodType ?? null;
  check("a product on sale gets its kind", kindOf("live") === "batata", String(kindOf("live")));
  check("a product no longer sold gets the same kind", kindOf("gone") === "batata", String(kindOf("gone")));
  check("a product outside the food sections gets none", kindOf("not-food") === null);

  await cleanup();
  await prisma.catalogueProduct.create({
    data: { store: STORE, storeProductId: `${PREFIX}delisted`, name: "Batata Vermelha", url: "https://example.invalid/b", categoryPath: shelf, delistedAt: new Date() },
  });
  const targets = await rowsToClassify();
  check("classification reads products no longer sold", targets.some((t) => t.storeProductId === `${PREFIX}delisted`));
  await cleanup();

  // After tonight's classification step (which runs before the checks), the
  // database must hold exactly what today's rules give the products no longer sold.
  const delisted = targets.filter((t) => t.delistedAt !== null && !t.storeProductId.startsWith(PREFIX));
  const expected = new Map(kindAssignments(delisted).map((a) => [a.id, a.foodType]));
  const stored = await prisma.catalogueProduct.findMany({
    where: { delistedAt: { not: null }, foodType: { not: null } },
    select: { id: true, foodType: true },
  });
  const storedIds = new Set(stored.map((s) => s.id));
  const wrong =
    stored.filter((s) => expected.get(s.id) !== s.foodType).length +
    [...expected.keys()].filter((id) => !storedIds.has(id)).length;
  check(
    `the ${expected.size.toLocaleString()} products no longer sold that have a kind hold it in the database`,
    expected.size > 0 && wrong === 0,
    `${stored.length.toLocaleString()} stored, ${wrong} different`
  );
}

async function verifyMovedOut() {
  console.log("\n  H4: a product seen in a non-food section stops being tracked");
  await cleanup();
  const ids = [1, 2, 3, 4, 5, 6, 7].map((n) => `${PREFIX}moved-${n}`);
  for (const id of ids) {
    await prisma.catalogueProduct.create({
      data: { store: "AUCHAN", storeProductId: id, name: `Saqueta de fruta ${id}`, url: "https://example.invalid/m" },
    });
  }
  await prisma.catalogueProduct.create({
    data: { store: "AUCHAN", storeProductId: `${PREFIX}already`, name: "Already gone", url: "https://example.invalid/a", delistedAt: new Date(0) },
  });
  const at = new Date();
  const seen = [...ids, `${PREFIX}already`, `${PREFIX}never-held`];
  const delisted = async () =>
    prisma.catalogueProduct.count({ where: { storeProductId: { in: ids }, delistedAt: at } });

  // 7 of 100 held is 7%: above the 5% brake, so nothing is marked.
  const braked = await stopTrackingMovedOut("AUCHAN", seen, 100, at);
  check("an implausible share at once marks nothing and says why", braked.stopped.length === 0 && braked.refused !== null && (await delisted()) === 0,
    braked.refused?.slice(0, 60) ?? "no reason");

  // 7 of 1,000 is 0.7%: a real move.
  const moved = await stopTrackingMovedOut("AUCHAN", seen, 1000, at);
  check("a held product seen in a non-food section stops being tracked", moved.refused === null && (await delisted()) === 7);
  check("only products we hold and still track are counted", moved.stopped.length === 7 && moved.stopped.every((s) => ids.includes(s.storeProductId)),
    `${moved.stopped.length} stopped`);
  check("with their names, for the report", moved.stopped[0]?.name.startsWith("Saqueta de fruta"));
  await cleanup();
}

async function verifyKindWrites() {
  console.log("\n  H5: classification writes only what changed, all at once");
  const v = (id: string, foodType: string | null, subKind: string | null = null, labels: string | null = null) => ({ id, foodType, subKind, labels });
  const stored = [v("same", "batata"), v("relabelled", "atum", null, null), v("unknown-now", "maca"), v("new", null), v("still-none", null)];
  const decided = [v("same", "batata"), v("relabelled", "atum", null, "lata"), v("new", "pera")];
  const changes = kindChanges(stored, decided);
  const ids = changes.map((c) => c.id).sort().join(",");
  check("unchanged products are not written", ids === "new,relabelled,unknown-now", ids);
  check("a product no longer recognised goes back to no kind",
    changes.find((c) => c.id === "unknown-now")?.foodType === null);
  check("a change of label alone is written", changes.find((c) => c.id === "relabelled")?.labels === "lata");

  await cleanup();
  const shelf = "Frutas e Legumes/Legumes/Batatas";
  const make = (n: string, name: string, foodType: string | null) =>
    prisma.catalogueProduct.create({
      data: { store: STORE, storeProductId: `${PREFIX}k-${n}`, name, url: "https://example.invalid/k", categoryPath: shelf, foodType },
    });
  await make("wrong", "Batata Vermelha", "maca");
  await make("right", "Batata Branca", "batata");
  await make("stale", "Saco de Rede", "batata");
  // "right" must hold exactly what today's rules give it, sub-kind and labels too.
  const rightRow = (await rowsToClassify()).find((r) => r.storeProductId === `${PREFIX}k-right`);
  const rightValues = rightRow ? kindAssignments([rightRow])[0] : undefined;
  if (rightValues) {
    await prisma.catalogueProduct.update({
      where: { id: rightValues.id },
      data: { foodType: rightValues.foodType, subKind: rightValues.subKind, labels: rightValues.labels },
    });
  }
  const rows = (await rowsToClassify()).filter((r) => r.storeProductId.startsWith(PREFIX));
  const first = kindChanges(rows, kindAssignments(rows));
  await writeKindChanges(first);
  const after = new Map(
    (await prisma.catalogueProduct.findMany({ where: { storeProductId: { startsWith: `${PREFIX}k-` } }, select: { storeProductId: true, foodType: true } }))
      .map((r) => [r.storeProductId.replace(`${PREFIX}k-`, ""), r.foodType])
  );
  check("a wrong kind is corrected", after.get("wrong") === "batata", String(after.get("wrong")));
  check("a right kind is left alone, and was not rewritten", after.get("right") === "batata" && !first.some((c) => c.id === rows.find((r) => r.storeProductId.endsWith("k-right"))?.id));
  check("a kind the rules no longer give is cleared", after.get("stale") === null, String(after.get("stale")));
  const again = (await rowsToClassify()).filter((r) => r.storeProductId.startsWith(PREFIX));
  check("a second run finds nothing to write", kindChanges(again, kindAssignments(again)).length === 0);
  await cleanup();
}

function verifyGroupRules() {
  console.log("\n  H6: which groups of identical products may be built and shown");
  const m = (productId: string, store: string, barcode: string | null = null) => ({
    productId, store, size: null, barcode, barcodeExpected: store !== "PINGO_DOCE",
  });
  const link = (aId: string, bId: string) => ({ aId, bId, rung: "exact" });
  const only = (groups: ReturnType<typeof buildGroups>) => groups[0];

  // Wine #30 of the sample: Continente and Auchan refused (different barcodes),
  // each matched to Pingo Doce on name.
  const wine = [m("co", "CONTINENTE", "5608309023253"), m("pd", "PINGO_DOCE"), m("au", "AUCHAN", "5010867770744")];
  const chained = only(buildGroups(wine, [link("pd", "co"), link("pd", "au")], [{ aId: "co", bId: "au" }]));
  check("a group holding a refused pair is not built", chained.emit === false && chained.flags.includes("refused-pair"), chained.flags.join(","));
  const unrefused = only(buildGroups(wine, [link("pd", "co"), link("pd", "au")]));
  check("without the refusal it would be built", unrefused.emit === true);

  const agree = only(buildGroups([m("co", "CONTINENTE", "1"), m("pd", "PINGO_DOCE"), m("au", "AUCHAN", "1")], [link("co", "pd"), link("pd", "au")]));
  check("Continente and Auchan sharing a barcode, Pingo Doce by name: shown", agree.emit && shownOnSite(JSON.stringify(agree.flags)), agree.flags.join(","));
  const unread = only(buildGroups([m("co", "CONTINENTE", "1"), m("au", "AUCHAN", null)], [link("co", "au")]));
  check("an Auchan barcode not yet read keeps the group off the site", unread.flags.includes("barcode-unconfirmed") && !shownOnSite(JSON.stringify(unread.flags)));
  const differ = only(buildGroups([m("co", "CONTINENTE", "1"), m("au", "AUCHAN", "2")], [link("co", "au")]));
  check("two different barcodes keep it off the site", differ.flags.includes("barcode-unconfirmed"));
  const coPd = only(buildGroups([m("co", "CONTINENTE", "1"), m("pd", "PINGO_DOCE")], [link("co", "pd")]));
  check("a Continente-Pingo Doce pair rests on brand, size and name: shown", shownOnSite(JSON.stringify(coPd.flags)), coPd.flags.join(","));

  const twice = only(buildGroups([m("pd1", "PINGO_DOCE"), m("pd2", "PINGO_DOCE"), m("co", "CONTINENTE", "7")], [link("pd1", "co"), link("pd2", "co")]));
  check("two Pingo Doce products in one group, unproven: kept off the site", twice.flags.includes("duplicate-store") && !shownOnSite(JSON.stringify(twice.flags)));
  const listedTwice = only(buildGroups([m("co1", "CONTINENTE", "7"), m("co2", "CONTINENTE", "7"), m("pd", "PINGO_DOCE")], [link("co1", "pd"), link("co2", "pd")]));
  check("one product a store lists twice (same barcode) is not a duplicate", !listedTwice.flags.includes("duplicate-store"), listedTwice.flags.join(","));
  const organic = only(buildGroups([m("co1", "CONTINENTE", "5601252106677"), m("co2", "CONTINENTE", "5601252117734"), m("au", "AUCHAN", "5601252106677")], [link("co1", "au"), link("co2", "au")]));
  check("Gallo's regular and organic oil at one store: kept off the site", organic.flags.includes("duplicate-store") && !shownOnSite(JSON.stringify(organic.flags)));

  // Gallo #27: Continente lists the regular and the organic oil under one name;
  // Auchan's regular bottle shares the regular one's barcode and was refused
  // against the organic one.
  const gallo = buildGroups(
    [m("co-reg", "CONTINENTE", "5601252106677"), m("co-bio", "CONTINENTE", "5601252117734"), m("au", "AUCHAN", "5601252106677"), m("pd", "PINGO_DOCE")],
    [link("co-reg", "au"), link("co-reg", "pd"), link("co-bio", "pd"), link("pd", "au")],
    [{ aId: "co-bio", bId: "au" }]
  );
  check("a refused group keeps the part a shared barcode proves", gallo.length === 1 && gallo[0].emit && gallo[0].productIds.join(",") === "au,co-reg,pd",
    gallo.map((g) => `${g.productIds.join(",")} ${g.emit} ${g.flags.join(",")}`).join(" | "));
  check("that part is shown, at all three chains, marked as trimmed", shownOnSite(JSON.stringify(gallo[0].flags)) && gallo[0].storeCount === 3 && gallo[0].flags.includes("trimmed"));
  check("with no shared barcode nothing proves a part: still refused", chained.emit === false && !chained.flags.includes("trimmed"));

  check("a group with no flags is shown", shownOnSite(null));
  check("a group a person confirmed is still shown", shownOnSite(JSON.stringify(["weak-links-only"])));
  check("unreadable flags are not shown", !shownOnSite("{not json"));
}

function verifyRecheckSchedule() {
  console.log("\n  H7: a product no longer sold is looked at again after 7 and 30 days");
  const day = 86_400_000;
  const delisted = new Date("2026-10-22T03:00:00Z");
  const at = (days: number) => new Date(delisted.getTime() + days * day);
  check("not the next day", !delistedRecheckDue(delisted, delisted, at(1)));
  check("on day 7", delistedRecheckDue(delisted, delisted, at(7)));
  check("once only: not again on day 8 after the day-7 look", !delistedRecheckDue(delisted, at(7), at(8)));
  check("again on day 30", delistedRecheckDue(delisted, at(7), at(30)));
  check("then not until 90 days after the last look", !delistedRecheckDue(delisted, at(30), at(100)) && delistedRecheckDue(delisted, at(30), at(121)));
  check("a night missed is caught up: day 7's look still happens on day 9", delistedRecheckDue(delisted, delisted, at(9)));
  check("never looked at: due", delistedRecheckDue(delisted, null, at(1)));
}

async function verifyBarcodesKept() {
  console.log("\n  Auchan: a product page opened to check a missing product keeps its barcode");
  const page = (block: object) => `<script type="application/ld+json">${JSON.stringify(block)}</script>`;
  check("the barcode is read from the page", auchanBarcodeFromHtml(page({ "@type": "Product", name: "X", gtin: "5601252106677" })) === "5601252106677");
  check("a page without one gives none", auchanBarcodeFromHtml(page({ "@type": "Product", name: "X" })) === null);
  check("Auchan's \"not found\" page gives none", auchanBarcodeFromHtml("<p>Não temos o que procura</p>") === null);

  await cleanup();
  const make = (n: string, ean: string | null) =>
    prisma.catalogueProduct.create({
      data: { store: "AUCHAN", storeProductId: `${PREFIX}b-${n}`, name: n, url: "https://example.invalid/b", ean, eanNormalized: ean ? ean.padStart(14, "0") : null },
    });
  await make("blank", null);
  await make("known", "5601252106677");
  const filled = await fillBarcodes("AUCHAN", [
    { storeProductId: `${PREFIX}b-blank`, barcode: "5601252117734" },
    { storeProductId: `${PREFIX}b-known`, barcode: "5601252117734" },
  ], new Date());
  const rows = new Map(
    (await prisma.catalogueProduct.findMany({ where: { storeProductId: { startsWith: `${PREFIX}b-` } }, select: { storeProductId: true, eanNormalized: true } }))
      .map((r) => [r.storeProductId.replace(`${PREFIX}b-`, ""), r.eanNormalized])
  );
  check("a missing barcode is filled in", rows.get("blank") === "05601252117734", String(rows.get("blank")));
  check("a known barcode is never overwritten by a side read", rows.get("known") === "05601252106677" && filled === 1, `filled ${filled}`);
  await cleanup();
}

/**
 * The days out of stock, read from the price history (the owner's design, 1
 * November 2026): a period is one price AND one availability.
 */
async function verifyAvailabilityHistory() {
  console.log("\n  the price history: a new period when the price OR the availability changes");
  await cleanup();
  const product = await prisma.catalogueProduct.create({
    data: { store: STORE, storeProductId: `${PREFIX}hist`, name: "Leite", url: "https://example.invalid/h" },
  });
  const night = (d: number) => new Date(Date.UTC(2026, 10, d, 23));
  const see = (d: number, price: number | null, availability: Availability, availabilitySign: string) =>
    recordPrices([{ productId: product.id, price, availability, availabilitySign }], night(d));
  const periods = () =>
    prisma.cataloguePrice.findMany({ where: { productId: product.id }, orderBy: { firstSeenAt: "asc" } });

  const opened = await see(2, 1.49, "for_sale", "page data: InStock");
  await see(3, 1.49, "for_sale", "page data: InStock");
  check("the same price, for sale: one period, extended", (await periods()).length === 1 && opened.opened === 1);
  const out = await see(4, 1.49, "not_for_sale", "page data: OutOfStock");
  await see(5, 1.49, "not_for_sale", "page data: OutOfStock");
  check("out of stock at the same price: a period of its own, not a price change",
    out.availabilityChanged === 1 && out.changed === 0 && (await periods()).length === 2);
  const back = await see(6, 1.49, "for_sale", "page data: InStock");
  check("back in stock: another", back.availabilityChanged === 1 && (await periods()).length === 3);
  const zero = await see(7, null, "not_for_sale", "price shown as 0,00");
  await see(8, null, "not_for_sale", "price shown as 0,00");
  check("no price shown: recorded with an empty price, not a gap", zero.skipped === 1 && (await periods()).length === 4);
  await see(9, 1.29, "for_sale", "price shown");

  const all = await periods();
  const day = (d: Date) => d.getUTCDate();
  const outDays = all.filter((p) => p.availability === "not_for_sale").map((p) => `${day(p.firstSeenAt)}-${day(p.lastSeenAt)}`);
  check("the days out of stock read straight from the history: 4-5 and 7-8", outDays.join(" ") === "4-5 7-8", outDays.join(" "));
  check("each period keeps the price shown and the sign that opened it",
    all[1].price === 1.49 && all[1].availabilitySign === "page data: OutOfStock" && all[3].price === null && all[3].availabilitySign === "price shown as 0,00");
  check("exactly one period open, the last", all.filter((p) => p.isOpen).length === 1 && all[all.length - 1].isOpen && all[all.length - 1].price === 1.29);

  // A period from before availability was read meets its first measured night.
  await prisma.cataloguePrice.deleteMany({ where: { productId: product.id } });
  await prisma.cataloguePrice.create({
    data: { productId: product.id, price: 2, availability: ASSUMED_FOR_SALE, firstSeenAt: night(1), lastSeenAt: night(1) },
  });
  const first = await see(2, 2, "for_sale", "page data: InStock");
  const after = await periods();
  check("an assumed period is closed, not relabelled, on its first measured night",
    first.availabilityChanged === 1 && after.length === 2 && after[0].availability === ASSUMED_FOR_SALE && !after[0].isOpen && after[1].availability === "for_sale");
  const unknown = await see(3, 2, "unknown", "page data states no availability");
  check("an answer the reader could not give is counted", unknown.unknown === 1);
  await cleanup();
}

async function verifyNotForSale() {
  console.log("\n  H7: listed but not for sale - kept, no current price, never gone");
  await cleanup();
  const hit = (price: number | null) => ({
    id: `${PREFIX}nfs`, name: "Bolo de Arroz", price, brand: "Pingo Doce", category: "Padaria e Pastelaria/Bolos", url: "https://example.invalid/n",
  });
  const first = await openCatalogueWriter("PINGO_DOCE");
  await first.save([hit(null)], "Padaria e Pastelaria");
  const row = () => prisma.catalogueProduct.findUnique({
    where: { store_storeProductId: { store: "PINGO_DOCE", storeProductId: `${PREFIX}nfs` } },
    select: { unavailableAt: true, price: true, deadCount: true, delistedAt: true },
  });
  const saved = await row();
  check("saved without a price: marked unavailable, not gone", saved?.unavailableAt !== null && saved?.price === null && saved?.delistedAt === null);
  const back = await openCatalogueWriter("PINGO_DOCE");
  await back.save([hit(1.49)], "Padaria e Pastelaria");
  check("saved again with a price: available again", (await row())?.unavailableAt === null && (await row())?.price === 1.49);
  // Continente's and Auchan's out-of-stock: a price shown, and the mark.
  const marked = await openCatalogueWriter("PINGO_DOCE");
  await marked.save([{ ...hit(1.59), availability: "not_for_sale", availabilitySign: "page data: OutOfStock" }], "Padaria e Pastelaria");
  check("saved out of stock with a price: the price kept, marked unavailable",
    (await row())?.price === 1.59 && (await row())?.unavailableAt !== null);
  const restocked = await openCatalogueWriter("PINGO_DOCE");
  await restocked.save([hit(1.49)], "Padaria e Pastelaria");
  check("in stock again: the mark cleared", (await row())?.unavailableAt === null && (await row())?.price === 1.49);

  await prisma.catalogueProduct.update({
    where: { store_storeProductId: { store: "PINGO_DOCE", storeProductId: `${PREFIX}nfs` } },
    data: { deadCount: 2 },
  });
  await recordUnavailable("PINGO_DOCE", [`${PREFIX}nfs`], new Date());
  const out = await row();
  // The owner's rule, 1 November 2026: the marker, not an erased price.
  check("a page that says out of stock marks it and keeps its last price", out?.price === 1.49 && out?.unavailableAt !== null,
    `${out?.price} ${out?.unavailableAt}`);
  check("and resets the gone-night count, because the page answered", out?.deadCount === 0, `count ${out?.deadCount}`);
  const openPeriod = await prisma.cataloguePrice.findFirst({
    where: { product: { storeProductId: `${PREFIX}nfs` }, isOpen: true },
    select: { price: true, availability: true, availabilitySign: true },
  });
  check("and the price history records it out of stock, at its last price",
    openPeriod?.price === 1.49 && openPeriod?.availability === "not_for_sale" && openPeriod?.availabilitySign === "missing from the listing; its page says not for sale",
    JSON.stringify(openPeriod));
  await cleanup();

  const p = (store: string, price: number | null, packageSize: number | null) => ({
    storeProductId: `${store}-${price}`, store, name: "Batata", brand: null, price, packageSize, unit: packageSize ? "kg" : null,
  });
  const cells = cheapestPerStore([p("CONTINENTE", 1.2, 1), p("PINGO_DOCE", null, 1), p("AUCHAN", 2.4, null)], "batata", "kg");
  check("a store whose only product is unavailable reads as not selling it", cells.get("PINGO_DOCE")?.kind === "not-stocked");
  check("a priced product without a size still reads as no size", cells.get("AUCHAN")?.kind === "no-size");
  check("a priced, sized product is compared", cells.get("CONTINENTE")?.kind === "price");
}

/**
 * L6: a store that refuses everything is paused, then left alone. Run against
 * a server on this computer (its own port, so the other checks are untouched),
 * with the waits shortened to milliseconds.
 */
async function verifyRefusals() {
  console.log("\n  L6: a store that keeps refusing is paused, then left alone");
  check("one refused page: carry on", afterRefusal(1) === "carry on");
  check(`${REFUSALS.pagesBeforePause} in a row: pause`, afterRefusal(REFUSALS.pagesBeforePause) === "pause");
  const all = REFUSALS.pagesBeforePause * (REFUSALS.pausesMs.length + 1);
  check(`${all} in a row, through every pause: stop`, afterRefusal(all) === "stop" && afterRefusal(all - REFUSALS.pagesBeforePause) === "pause");

  let hits = 0;
  let answering = false;
  const server = createServer((_req, res) => {
    hits++;
    if (answering) res.writeHead(200, { "Content-Type": "text/html" }).end("<html>ok</html>");
    else res.writeHead(503, { "Retry-After": "0" }).end("busy");
  });
  const base = await new Promise<string>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  );
  setHttpTimingForChecks({ minDelayMs: 1, pausesMs: [5, 5, 5] });
  const verdicts: string[] = [];
  try {
    // 19 refused, then one answer: the count starts again.
    for (let i = 0; i < REFUSALS.pagesBeforePause - 1; i++) await fetchHtml(`${base}/p${i}`).catch(() => {});
    answering = true;
    await fetchHtml(`${base}/ok`);
    answering = false;
    for (let i = 0; i < all; i++) {
      await fetchHtml(`${base}/q${i}`).catch((e: Error) => verdicts.push(e.name));
    }
    check("a page that answers resets the count, so the store was still asked",
      verdicts.length === all && !verdicts.slice(0, all - 1).includes("StoreRefusingError"), verdicts.slice(-2).join());
    const before = hits;
    let refusedError: unknown = null;
    await fetchHtml(`${base}/after`).catch((e) => (refusedError = e));
    check("after every pause, the store is asked nothing more this run",
      refusedError instanceof StoreRefusingError && hits === before && stoppedStores().some((h) => base.endsWith(h)));
    check("and a refused page is never \"gone\"", failedPageVerdict(refusedError) === "unreachable");
    const counted = httpStats().find((h) => base.endsWith(h.host))?.requests;
    check("L5: every request sent is counted, refused and retried ones too", counted === hits, `${counted} counted, ${hits} received`);

    // L9: Pingo Doce's progress line counts pages attempted, read or not.
    const seen: number[] = [];
    const targets = Array.from({ length: 100 }, (_, i) => ({
      storeProductId: `${PREFIX}l9-${i}`, url: `${base}/l9/${i}`, section: "mercearia", categoryPath: "Mercearia",
    }));
    const run = await fetchPingoDoceProducts(targets, { onProgress: (p) => seen.push(p.page) });
    check("L9: 100 pages that all failed still print the progress line", seen.join() === "100" && run.fetched === 0, seen.join());
  } finally {
    setHttpTimingForChecks({ minDelayMs: 1_000, pausesMs: REFUSALS.pausesMs });
    server.close();
  }
}

/**
 * A store that says it is blocking us (474, as Continente did to the rented
 * server on 23 October 2026) is left alone after BLOCKS.blocksBeforeStop such
 * pages in a row - and nothing an ordinary removed product does can look like
 * that: a redirect to the home page, a "not found", a page without a product.
 */
async function verifyBlocks() {
  const n = BLOCKS.blocksBeforeStop;
  console.log(`\n  a store that blocks us is left alone after ${n} blocked pages in a row`);
  check("474 \"Request Blocked\" is a block", isBlockAnswer(474, "Request Blocked"));
  check("403 with a page saying blocked is a block", isBlockAnswer(403, "<h1>Request Blocked</h1>") && isBlockAnswer(403, "Acesso bloqueado"));
  // Continente, 13 December 2026: a bare 403, Cloudflare's "Just a moment..." page, never the word blocked.
  check("any other 403 is a block too (Continente's Cloudflare page, 13 Dec)",
    isBlockAnswer(403, "<title>Just a moment...</title>") && isBlockAnswer(403, "<h1>Forbidden</h1>") && isBlockAnswer(403, ""));
  check("404, 410, 503 and 200 are not",
    !isBlockAnswer(404, "") && !isBlockAnswer(410, "") && !isBlockAnswer(503, "busy") && !isBlockAnswer(200, "blocked"));

  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    if (req.url?.startsWith("/moved")) res.writeHead(302, { Location: "/" }).end();
    else if (req.url === "/") res.writeHead(200, { "Content-Type": "text/html" }).end("<html>home page, no product</html>");
    else if (req.url?.startsWith("/gone")) res.writeHead(404).end("not found");
    else res.writeHead(474).end("Request Blocked");
  });
  const base = await new Promise<string>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  );
  setHttpTimingForChecks({ minDelayMs: 1, pausesMs: [5, 5, 5] });
  try {
    // 9 blocked, then a product that moved to the home page; 9 blocked, then a "not found".
    const errors: string[] = [];
    for (let i = 0; i < n - 1; i++) await fetchHtml(`${base}/a${i}`).catch((e: Error) => errors.push(e.name));
    const home = await fetchPage(`${base}/moved-1`);
    check("a removed product sent on to the home page is an answer, not a block", home.url === `${base}/`);
    for (let i = 0; i < n - 1; i++) await fetchHtml(`${base}/b${i}`).catch((e: Error) => errors.push(e.name));
    await fetchHtml(`${base}/gone-1`).catch((e) => errors.push(failedPageVerdict(e)));
    check(`each of those starts the count again, so ${2 * (n - 1)} blocked pages did not stop the store`,
      !errors.includes("StoreRefusingError") && errors.at(-1) === "gone", errors.slice(-2).join());
    check("a blocked page is asked once, not three times", hits === 2 * (n - 1) + 2 + 1, `${hits} requests`);

    let last: unknown = null;
    for (let i = 0; i < n; i++) await fetchHtml(`${base}/c${i}`).catch((e) => (last = e));
    check("a blocked page is never \"gone\"", failedPageVerdict(last) === "unreachable");
    const before = hits;
    let after: unknown = null;
    await fetchHtml(`${base}/d`).catch((e) => (after = e));
    check(`after ${n} blocked pages in a row the store is asked nothing more this run`,
      after instanceof StoreRefusingError && hits === before && stoppedStores().some((h) => base.endsWith(h)), String(after));
  } finally {
    setHttpTimingForChecks({ minDelayMs: 1_000, pausesMs: REFUSALS.pausesMs });
    server.close();
  }
}

/** The sitemap-date test: dates kept when they change, page changes kept field by field. */
async function verifySitemapDates() {
  console.log("\n  the sitemap-date test: what is kept each night");
  const base: PageFields = { price: 1.99, name: "Atum", brand: "Bom Petisco", size: "0.12 kg", shelf: "Mercearia", promotion: false, regularPrice: null, barcode: "5601234567897" };
  check("nothing changed, nothing kept", changedFields(base, { ...base, price: 1.9900000001 }).length === 0);
  // A promotion reaching its end is not a misread price (27 October 2026).
  const onOffer: PageFields = { ...base, price: 1.49, promotion: true, regularPrice: 1.99 };
  check("a promotion ending, back to the crossed-out price, is recognised",
    isPromotionEnding(onOffer, { ...base, price: 1.99, promotion: false, regularPrice: null }));
  check("but not a new price, a promotion that continues, or one that ends at another price",
    !isPromotionEnding(base, { ...base, price: 2.49 }) &&
      !isPromotionEnding(onOffer, { ...onOffer, price: 1.39 }) &&
      !isPromotionEnding(onOffer, { ...base, price: 2.29, promotion: false, regularPrice: null }));
  // A promotion starting is not a misread price either (3 November 2026).
  check("a promotion starting, the old price now crossed out, is recognised",
    isPromotionStarting(base, { ...base, price: 1.49, promotion: true, regularPrice: 1.99 }));
  check("but not a cut with no promotion, one already on promotion, or one crossing out another price",
    !isPromotionStarting(base, { ...base, price: 1.49 }) &&
      !isPromotionStarting(onOffer, { ...onOffer, price: 1.39 }) &&
      !isPromotionStarting(base, { ...base, price: 1.49, promotion: true, regularPrice: 2.29 }));
  check("an ending is not taken for a start, nor a start for an ending",
    !isPromotionStarting(onOffer, { ...base, price: 1.99, promotion: false, regularPrice: null }) &&
      !isPromotionEnding(base, { ...base, price: 1.49, promotion: true, regularPrice: 1.99 }));
  const diff = changedFields(base, { ...base, price: 2.19, name: "Atum em Azeite" });
  check("a new price and a new name are each kept, with before and after",
    diff.map((d) => `${d.field}:${d.before}>${d.after}`).join() === "price:1.99>2.19,name:Atum>Atum em Azeite", diff.map((d) => d.field).join());

  await cleanup();
  const a = `${PREFIX}date-a`;
  const b = `${PREFIX}date-b`;
  const night = (d: number) => new Date(Date.UTC(2026, 9, 23 + d));
  const first = await recordSitemapDates(STORE, new Map([[a, night(-5).getTime()], [b, night(-5).getTime()]]), night(0));
  const same = await recordSitemapDates(STORE, new Map([[a, night(-5).getTime()], [b, night(-5).getTime()]]), night(1));
  const moved = await recordSitemapDates(STORE, new Map([[a, night(1).getTime()], [b, night(-5).getTime()]]), night(2));
  const rows = await prisma.sitemapDate.count({ where: { storeProductId: { startsWith: PREFIX } } });
  check("a date is kept the first time, not again while it stays, and again when it moves",
    first.first === 2 && same.changed + same.first === 0 && moved.changed === 1 && rows === 3, `${JSON.stringify([first, same, moved])} rows ${rows}`);

  await prisma.catalogueProduct.create({
    data: { store: STORE, storeProductId: a, name: "Atum", brand: "Bom Petisco", url: "https://example.invalid/d", price: 1.99, categoryPath: "Mercearia/Conservas" },
  });
  const before = await pageFieldsBefore(STORE);
  const writer = await openCatalogueWriter(STORE);
  await writer.save([{ id: a, name: "Atum", price: 2.19, brand: "Bom Petisco", category: "Mercearia/Conservas", url: "https://example.invalid/d" }], "Mercearia");
  const counts = await recordPageChanges(STORE, before, writer.seenAt);
  const kept = await prisma.pageChange.findMany({ where: { storeProductId: a } });
  check("a page read tonight with a new price leaves one change, the price", Object.keys(counts).join() === "price" && counts.price === 1 && kept.some((k) => k.field === "price" && k.before === "1.99" && k.after === "2.19"),
    JSON.stringify(counts));

  // Auchan's nightly keeps some fields only (AUCHAN_FIELDS), and a new name ends the
  // moves before it (src/lib/kind-shelf.ts, 22 December 2026).
  const beforeMove = await pageFieldsBefore(STORE);
  await prisma.catalogueProduct.updateMany({ where: { storeProductId: a }, data: { categoryPath: "Mercearia/Outros", price: 9.99 } });
  const moveCounts = await recordPageChanges(STORE, beforeMove, writer.seenAt, ["name", "shelf"]);
  check("only the fields asked for are recorded", JSON.stringify(moveCounts) === JSON.stringify({ shelf: 1 }), JSON.stringify(moveCounts));
  // An offer beginning at Auchan (29 December 2026); the second reading writes its own hour.
  const beforeOffer = await pageFieldsBefore(STORE);
  const later = new Date(writer.seenAt.getTime() + 8 * 3_600_000);
  await prisma.catalogueProduct.updateMany({ where: { storeProductId: a }, data: { price: 7.99, onPromotion: true, regularPrice: 9.99 } });
  const offerCounts = await recordPageChanges(STORE, beforeOffer, writer.seenAt, AUCHAN_FIELDS, later);
  const offerRows = await prisma.pageChange.findMany({ where: { storeProductId: a, seenAt: later }, orderBy: { field: "asc" } });
  check("an offer beginning is kept, with the price before it and the hour it was read",
    JSON.stringify(offerCounts) === JSON.stringify({ promotion: 1, regularPrice: 1 }) && offerRows.map((r) => `${r.field}>${r.after}`).join() === "promotion>true,regularPrice>9.99", JSON.stringify(offerCounts));
  const night2 = new Date(KIND_SHELF_SINCE.getTime() + 86_400_000);
  const night3 = new Date(night2.getTime() + 86_400_000);
  const shelfRow = (id: string, field: string, from: string, to: string, seenAt: Date) => ({ store: STORE, storeProductId: `${PREFIX}${id}`, field, before: from, after: to, seenAt });
  await prisma.pageChange.createMany({ data: [
    shelfRow("mv-old", "shelf", "A", "B", new Date(KIND_SHELF_SINCE.getTime() - 86_400_000)),
    shelfRow("mv-new", "shelf", "A", "B", night2), shelfRow("mv-new", "shelf", "B", "C", night3),
    shelfRow("mv-named", "shelf", "A", "B", night2), shelfRow("mv-named", "name", "x", "y", night3),
    shelfRow("mv-accent", "shelf", "A", "B", night2), shelfRow("mv-accent", "name", "Pera Rocha", "PÊRA  Rocha", night3),
  ] });
  const read = await shelfMoves();
  const movesOf = (id: string) => (read.get(`${STORE}\t${PREFIX}${id}`) ?? []).map((m) => `${m.before}>${m.after}`).join();
  check("a new spelling of the same name (accents, capitals, spaces) does not end the moves before it", movesOf("mv-accent") === "A>B", movesOf("mv-accent"));
  check("shelf moves are read in order, not those before the rule nor before a new name",
    movesOf("mv-old") === "" && movesOf("mv-new") === "A>B,B>C" && movesOf("mv-named") === "", `${movesOf("mv-old")}|${movesOf("mv-new")}|${movesOf("mv-named")}`);

  // A count of eggs or capsules, filled in after the crawl, survives a page
  // that shows no size - and so leaves no false "size change" (2.22, 3.8).
  const eggs = `${PREFIX}date-eggs`;
  await prisma.catalogueProduct.create({
    data: { store: STORE, storeProductId: eggs, name: "Ovos M", url: "https://example.invalid/o", price: 2.49, categoryPath: "Laticínios e Ovos/Ovos", packageSize: 12, unit: "un" },
  });
  const beforeEggs = await pageFieldsBefore(STORE);
  const eggWriter = await openCatalogueWriter(STORE);
  await eggWriter.save([{ id: eggs, name: "Ovos M", price: 2.49, brand: "Continente", category: "Laticínios e Ovos/Ovos", url: "https://example.invalid/o", packageSize: null, unit: null }], "Laticínios");
  const eggCounts = await recordPageChanges(STORE, beforeEggs, eggWriter.seenAt);
  const eggRow = await prisma.catalogueProduct.findUnique({ where: { store_storeProductId: { store: STORE, storeProductId: eggs } }, select: { packageSize: true, unit: true } });
  check("a count of eggs survives a page with no size, and no size change is recorded",
    eggRow?.packageSize === 12 && eggRow?.unit === "un" && !("size" in eggCounts), `${JSON.stringify(eggRow)} ${JSON.stringify(eggCounts)}`);
  await cleanup();
}

/** M5: why a product left is recorded beside when, and cleared when it returns. */
async function verifyDelistReason() {
  console.log("\n  M5: why a product left is recorded");
  await cleanup();
  const ids = ["gone", "moved", "back"].map((s) => `${PREFIX}why-${s}`);
  for (const id of ids) {
    await prisma.catalogueProduct.create({
      data: { store: STORE, storeProductId: id, name: "Atum", url: "https://example.invalid/w", price: 1.5, categoryPath: "Mercearia/Conservas" },
    });
  }
  const why = async (id: string) =>
    prisma.catalogueProduct.findUnique({
      where: { store_storeProductId: { store: STORE, storeProductId: id } },
      select: { delistedAt: true, delistReason: true },
    });
  for (let night = 0; night < DEAD_NIGHTS_BEFORE_DELISTING; night++) await recordDead(STORE, [ids[0], ids[2]], new Date());
  const gone = await why(ids[0]);
  check("three dead nights: delisted as gone", gone?.delistedAt !== null && gone?.delistReason === "gone", String(gone?.delistReason));
  await recordRecategorised(STORE, [ids[1]], new Date());
  check("moved to a non-food shelf: delisted as not food", (await why(ids[1]))?.delistReason === "not-food");
  const left = (await why(ids[1]))?.delistedAt?.getTime();
  await recordRecategorised(STORE, [ids[1]], new Date(Date.now() + 7 * 86_400_000));
  const again = await prisma.catalogueProduct.findUnique({ where: { store_storeProductId: { store: STORE, storeProductId: ids[1] } }, select: { delistedAt: true, lastCheckedAt: true } });
  check("looked at again and still not food: the date it left stays, the date of the look moves",
    again?.delistedAt?.getTime() === left && (again?.lastCheckedAt?.getTime() ?? 0) > (left ?? 0));
  const writer = await openCatalogueWriter(STORE);
  await writer.save([{ id: ids[2], name: "Atum", price: 1.5, brand: "Bom Petisco", category: "Mercearia/Conservas", url: "https://example.invalid/w" }], "Mercearia");
  const back = await why(ids[2]);
  check("a product seen again is no longer delisted, and has no reason", back?.delistedAt === null && back?.delistReason === null);
  await cleanup();
}

/**
 * A "not food" verdict that today's rules call food is asked again at once,
 * not after 90 days (product-checks.ts verdictsNowFood, 15 December 2026).
 */
async function verifyVerdictsNowFood() {
  console.log("\n  a \"not food\" verdict the rules now call food is asked again first");
  await cleanup();
  const day = 86_400_000;
  const now = new Date();
  const rows = [
    // the capon: rejected before "Natal/Ceia de Natal" was marked food
    { id: "capon", path: "Natal/Ceia de Natal/Cabrito e Peru", name: "Capão do Campo Inteiro com Miúdos Campoaves", age: 40 },
    { id: "tree", path: "Natal/Decoração de Natal/Árvores de Natal", name: "Cobertura Árvore Natal Veludo Branco Kasa", age: 40 },
    // asked again 2 days ago and still unsettled: not again until a week has passed
    { id: "recent", path: "Natal/Ceia de Natal/Cabrito e Peru", name: "Polarda do Campo Campoaves", age: 2 },
  ];
  for (const r of rows) {
    await prisma.productCheck.create({
      data: { store: STORE, storeProductId: `${PREFIX}now-${r.id}`, url: "https://example.invalid/n", verdict: "NOT_FOOD", categoryPath: r.path, name: r.name, checkedAt: new Date(now.getTime() - r.age * day) },
    });
  }
  const due = (await verdictsNowFood(STORE, isContinenteFood, 100_000, now)).filter((c) => c.storeProductId.startsWith(PREFIX));
  check("the capon's verdict is asked again", due.some((c) => c.storeProductId === `${PREFIX}now-capon`));
  check("with the shelf it recorded", due.find((c) => c.storeProductId === `${PREFIX}now-capon`)?.checkedShelf === rows[0].path);
  check("a Christmas-tree cover's verdict is not", !due.some((c) => c.storeProductId === `${PREFIX}now-tree`));
  check("one asked 2 days ago waits for its week", !due.some((c) => c.storeProductId === `${PREFIX}now-recent`));
  // "Gone" numbers the store's list names (goneButListed, 23 December 2026).
  const address = (slug: string, id: string) => `https://www.continente.pt/produto/${slug}-${id}.html`;
  const dead = [
    { id: "book", slug: "vicioso-de-v.-e.-schwab", age: 60 },
    { id: "cod", slug: "lombos-de-bacalhau-riberalves", age: 40 },
    { id: "wine", slug: "campolargo-bairrada-vinho-branco", age: 10 },
    { id: "lamp", slug: "candeeiro-touch-preto-boost", age: 10 },
    { id: "rice", slug: "arroz-agulha-cigala", age: 2 },
    { id: "unlisted", slug: "arroz-carolino-cigala", age: 60 },
  ];
  for (const d of dead) {
    await prisma.productCheck.create({ data: { store: STORE, storeProductId: `${PREFIX}g-${d.id}`, url: "https://example.invalid/old", verdict: "DEAD", checkedAt: new Date(now.getTime() - d.age * day) } });
  }
  const list = new Map(dead.filter((d) => d.id !== "unlisted").map((d) => [`${PREFIX}g-${d.id}`, address(d.slug, `${PREFIX}g_${d.id}`)]));
  const next = await goneButListed(STORE, list, looksLikeFood, 100, now);
  check("a gone number the list names is asked again, likely food first; not one asked 2 days ago, nor one not listed, nor a lamp after 10 days",
    next.map((n) => n.storeProductId.replace(`${PREFIX}g-`, "")).join() === "cod,wine,book", next.map((n) => n.storeProductId.replace(`${PREFIX}g-`, "")).join());
  check("by the list's address", next[0]?.url === list.get(`${PREFIX}g-cod`));
  check("at most as many as asked for", (await goneButListed(STORE, list, looksLikeFood, 1, now)).length === 1);
  for (const [id, reason] of [["left", "gone"], ["moved", "not-food"]]) {
    await prisma.catalogueProduct.create({ data: { store: STORE, storeProductId: `${PREFIX}g-${id}`, name: "Atum", url: "https://example.invalid/g", delistedAt: new Date(now.getTime() - 50 * day), delistReason: reason, lastCheckedAt: new Date(now.getTime() - 10 * day) } });
  }
  const held = async (listed?: Map<string, string>) =>
    (await staleDelisted(STORE, 100_000, now, listed)).map((r) => r.storeProductId).filter((i) => i.startsWith(`${PREFIX}g-`)).map((i) => i.replace(`${PREFIX}g-`, "")).join();
  const both = new Map([[`${PREFIX}g-left`, "u"], [`${PREFIX}g-moved`, "u"]]);
  check("a product delisted as gone that the list names is looked at weekly, one that is not food is not; without a list neither",
    (await held(both)) === "left" && (await held()) === "" && (await held(new Map())) === "", await held(both));
  const t = (id: string) => ({ storeProductId: id });
  check("the night's re-checks: the lists in order, each product once, up to the limit",
    firstOfEach(3, [t("a"), t("b")], [t("b"), t("c")], [t("d")]).map((x) => x.storeProductId).join() === "a,b,c");
  const target = { storeProductId: "x", url: "u", checkedShelf: "Natal/Ceia de Natal/Cabrito e Peru" };
  check("a reading with no shelf is judged by the recorded one", shelfOf(null, target) === target.checkedShelf);
  check("a reading with a shelf is judged by its own", shelfOf("Talho/Aves", target) === "Talho/Aves");
  await cleanup();
}

/**
 * Continente read through its AI connection (continente-connection.ts, 14
 * December 2026). Answers as the connection gave them that day.
 */
async function verifyConnectionReader() {
  console.log("\n  Continente through its AI connection: the same product record as the website");
  const fingers = productFromConnection({ sku: "7613828", name: "Douradinhos de Frango Capitão Iglo", brand: "Capitão Iglo", priceEur: 21.99,
    unitPrice: "20,46€/kg", packageDetails: "emb. 1,075 gr (38 un)", available: true, soldByWeight: false, unitOfMeasure: "un" }, undefined, null);
  check("an available product: its price, its pack as the website reads it, its price per kilo",
    fingers.price === 21.99 && fingers.availability === "for_sale" && fingers.packageSize === 0.001075 && fingers.packageUnit === "kg" &&
      fingers.shownUnitPrice?.value === 20.46 && fingers.shownUnitPrice.unit === "kg", `${fingers.packageSize} ${fingers.packageUnit}`);
  check("no barcode and no shelf from the connection: left unknown, so the stored ones stay",
    fingers.ean === undefined && fingers.categoryPath === null && !("ean" in enrichment({ ean: fingers.ean })));
  const apple = productFromConnection({ sku: "7099264", name: "Maçã Envy Continente", priceEur: 2.59, unitPrice: "0,65€/un",
    packageDetails: "Quant. Mínima = 750 g (3 un)", available: true, soldByWeight: true, unitOfMeasure: "kg" }, undefined, null);
  check("sold by the kilo (unit kg): priced per kilo, the per-piece figure ignored",
    apple.packageSize === 1 && apple.packageUnit === "kg" && apple.shownUnitPrice?.value === 2.59 && apple.shownUnitPrice.unit === "kg");
  const pasta = productFromConnection({ sku: "7279387", name: "Girasoli Fresco com Pesto Continente Seleção", priceEur: 2.49, unitPrice: "9,96€/kg",
    packageDetails: "emb. 250 gr", available: true, soldByWeight: true, unitOfMeasure: "un" }, undefined, null);
  check("marked sold by weight but priced per pack (unit un): 250 g, not 1 kg", pasta.packageSize === 0.25 && pasta.shownUnitPrice?.value === 9.96);
  const knorr = { sku: "7363515", name: "Puré de Batata Cebola e Bacon Pot Knorr", priceEur: 1.99, unitPrice: "25,29€/kg",
    packageDetails: "emb. 51 gr", available: false, discountPercentage: 35, unitOfMeasure: "un" };
  const knorrNow = productFromConnection(knorr, { sku: "7363515", name: knorr.name, priceEur: 1.29, available: true }, null);
  check("called unavailable: the search decides stock and price, and the price shown is the one before the promotion",
    knorrNow.price === 1.29 && knorrNow.availability === "for_sale" && knorrNow.onPromotion && knorrNow.regularPrice === 1.99 && knorrNow.packageSize === 0.051);
  const koka = productFromConnection({ sku: "5615228", name: "Noodles de Galinha Koka", priceEur: 1.19, unitPrice: "17,00€/kg", packageDetails: "emb. 70 gr",
    available: false, discountPercentage: 25, unitOfMeasure: "un" }, { sku: "5615228", name: "Noodles de Galinha Koka", priceEur: 1.19, available: false },
    { price: 1.19, regularPrice: 1.67, onPromotion: true });
  check("called unavailable, showing the promotion price itself: the promotion held goes on", koka.onPromotion && koka.regularPrice === 1.67 && koka.price === 1.19);
  const port = productFromConnection({ sku: "7768992", name: "Barão de Vilar 40 anos Vinho do Porto", priceEur: 89.29, unitPrice: "119,05€/lt",
    packageDetails: "garrafa 75 cl", available: false, unitOfMeasure: "un" }, { sku: "7768992", name: "Barão de Vilar 40 anos Vinho do Porto", priceEur: 89.29, available: false }, null);
  check("unavailable by the search too: out of stock, its price kept", port.availability === "not_for_sale" && port.price === 89.29 && port.packageSize === 0.75 && port.packageUnit === "l");
  let unsure: unknown = null;
  try { productFromConnection(knorr, null, null); } catch (e) { unsure = e; }
  check("unavailable and not found by the search: could not tell, never a guessed price", unsure instanceof ConnectionUnsureError && failedPageVerdict(unsure) === "unreachable");
  const pasta11 = { sku: "5060932", name: "Tortellini Fresco de Ricotta e Espinafres Rana", unitPrice: "", packageDetails: "emb. 250 gr", unitOfMeasure: "un" };
  const pastaHeld = { price: 2.99, regularPrice: 3.99, onPromotion: true, packageSize: 0.25, unit: "kg" };
  let noPrice: unknown = null;
  try { productFromConnection({ ...pasta11, priceEur: 0, available: true }, undefined, pastaHeld); } catch (e) { noPrice = e; }
  check("available but without a price (11 products, 18 December 2026): could not tell, nothing stored is changed",
    noPrice instanceof ConnectionNoPriceError && failedPageVerdict(noPrice) === "unreachable");
  let noPriceHit: unknown = null;
  try { productFromConnection({ ...pasta11, priceEur: 2.99, available: false }, { sku: "5060932", name: pasta11.name, priceEur: 0, available: true }, pastaHeld); } catch (e) { noPriceHit = e; }
  check("the same when it is the search that says available without a price", noPriceHit instanceof ConnectionNoPriceError);
  const outNoPrice = productFromConnection({ ...pasta11, priceEur: 0, available: false }, { sku: "5060932", name: pasta11.name, priceEur: 0, available: false }, pastaHeld);
  check("out of stock without a price tonight: the price and promotion held stay",
    outNoPrice.availability === "not_for_sale" && outNoPrice.price === 2.99 && outNoPrice.onPromotion && outNoPrice.regularPrice === 3.99);
  const madeira = outOfStockFromConnection({ sku: "7695056", name: "Blandy's Malmsey Colheita Vinho da Madeira Doce 2016", priceEur: 31.99, unitPrice: "42,65€/lt",
    packageDetails: "garrafa 75 cl", available: false, unitOfMeasure: "un" }, { price: 29.99, regularPrice: null, onPromotion: false });
  check("unavailable, not in the search nor in the sitemap: out of stock, keeping the price we held",
    madeira.availability === "not_for_sale" && madeira.price === 29.99 && !madeira.onPromotion && madeira.packageSize === 0.75);
  const listedStill = outOfStockFromConnection({ sku: "7695056", name: "Blandy's Malmsey Colheita Vinho da Madeira Doce 2016", priceEur: 31.99, unitPrice: "42,65€/lt",
    packageDetails: "garrafa 75 cl", available: false, unitOfMeasure: "un" }, { price: 29.99, regularPrice: null, onPromotion: false }, true);
  check("unavailable and not in the search, still in the sitemap: out of stock too, saying so",
    listedStill.availability === "not_for_sale" && listedStill.price === 29.99 && listedStill.availabilitySign === "connection: unavailable, not in its search");

  // Barcodes read by a home computer (continente-barcodes.ts, 16 December 2026).
  const codes = parseBarcodeFile("# notes\n9046308\t5601312189428\t2026-12-16\n9999999\t\t2026-12-16\n123\tnot-a-code\t2026-12-16\n");
  check("published barcodes are read; a page without one is kept as none; a garbled one counts as none",
    codes.length === 3 && codes[0].ean === "5601312189428" && codes[1].ean === null && codes[2].ean === null);

  // Sizes through the connection (16 December 2026, assumption 8.104).
  check("a bottle, can or jar line is read like a pack line",
    asPackLine("garrafa 75 cl") === "emb. 75 cl" && asPackLine("pack 6 x 33 cl") === "emb. 6 x 33 cl" && asPackLine("emb. 500 gr") === "emb. 500 gr");
  const l = (total: number, unit = "l") => ({ total, unit });
  check("a 75 cl wine whose price per litre is the promotion's is 75 cl, not 1.88 l",
    chooseSize(l(0.75), l(1.88), l(1.88), { value: 6.39, unit: "l" }, [4.79, 11.99])?.total === 0.75);
  check("a package line that is another product's does not replace a held size that agrees with the price per kilo",
    chooseSize(l(0.18, "kg"), null, l(0.478, "kg"), { value: 8.97, unit: "kg" }, [4.29])?.total === 0.478);
  check("a held size that disagrees gives way to the price per kilo when there is no line",
    chooseSize(null, l(0.00904, "kg"), l(0.903, "kg"), { value: 496.67, unit: "kg" }, [4.49])?.total === 0.00904);
  check("but does not refine a near one with a stale price per kilo",
    chooseSize(null, l(0.0795, "kg"), l(0.052, "kg"), { value: 20, unit: "kg" }, [1.59, 1.19])?.total === 0.052);
  check("a real change (500 g to 450 g) that agrees with the price per kilo goes through",
    chooseSize(l(0.45, "kg"), null, l(0.5, "kg"), { value: 6, unit: "kg" }, [2.7])?.total === 0.45);
  check("nothing tonight never erases what we hold", chooseSize(null, null, l(0.75), null, [3])?.total === 0.75);
  const whisky = productFromConnection({ sku: "1", name: "Grant's Whisky Scotch", priceEur: 17.49, unitPrice: "17,49€/lt", packageDetails: "", available: true, unitOfMeasure: "un" }, undefined, null);
  check("a price per litre equal to the price gives no size (not \"1 l\")", whisky.packageSize === null);
  const tea = productFromConnection({ sku: "2", name: "Chá Preto Saquetas Lipton", priceEur: 2.29, unitPrice: "67,35€/kg", packageDetails: "emb. 20 un", available: true, unitOfMeasure: "un" }, undefined,
    { price: 2.29, regularPrice: null, onPromotion: false, packageSize: 20, unit: "un" });
  check("a count held (20 tea bags) is not turned into a weight", tea.packageSize === null);
  check("a promotion held goes on at its regular price, whatever the percentage says",
    JSON.stringify(promotionFor(2.89, 25, { price: 2.89, regularPrice: 4.05, onPromotion: true })) === JSON.stringify({ onPromotion: true, regularPrice: 4.05 }));
  check("a price that fell, with a percentage: a promotion from the old price",
    promotionFor(2.09, 10, { price: 2.39, regularPrice: null, onPromotion: false }).regularPrice === 2.39);
  check("a percentage at the usual price (a card or multi-buy offer): no shelf promotion",
    !promotionFor(28.89, 15, { price: 28.89, regularPrice: null, onPromotion: false }).onPromotion && !promotionFor(1.5, null, { price: 2, regularPrice: null, onPromotion: false }).onPromotion);
  const stream = 'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":1}}\n\n';
  check("a reply read from a one-event stream and from plain JSON",
    (replyOf(stream, "text/event-stream", 7)?.result as { ok?: number })?.ok === 1 && (replyOf('{"id":3,"result":{"ok":2}}', "application/json", 3)?.result as { ok?: number })?.ok === 2);
  const verdicts = await fetchProducts(
    [{ storeProductId: "1", url: "https://example.invalid/1", categoryPath: "Mercearia/Conservas" }, { storeProductId: "2", url: "https://example.invalid/2", categoryPath: "Mercearia/Conservas" }],
    { isFood: () => true, scrape: async (t) => { if (t.storeProductId === "1") throw new PageReadError("does not know product 1"); throw new ConnectionUnsureError("2"); } }
  );
  const listNow = parsePublishedList(
    "# Continente sitemap read 2026-12-15T09:00:00+00:00: 3 products in 2 files, 0 without a number; newest change 2026-12-15 (2 products that day). Columns: number, address.\n" +
      "#! read=2026-12-15T09:00:00+00:00 files=sitemap-custom_sitemap_1-product.xml:2,sitemap-custom_sitemap_12-product.xml:1 noid=0 newest-change=2026-12-15 changed-newest-day=2\n" +
      "2000002\thttps://www.continente.pt/produto/arroz-2000002.html\n9067633\thttps://www.continente.pt/produto/requeijao-9067633.html\n2000100\thttps://www.continente.pt/produto/leite-2000100.html\n"
  );
  check("the published sitemap list: numbers, addresses, files and when it was read",
    listNow.urls.size === 3 && listNow.urls.get("9067633") === "https://www.continente.pt/produto/requeijao-9067633.html" && listNow.files === 2 &&
      listNow.perFile[0]?.url === "https://www.continente.pt/sitemap-custom_sitemap_1-product.xml" && listNow.newestChange === "2026-12-15" &&
      listNow.readAt?.toISOString() === "2026-12-15T09:00:00.000Z");
  const listOld = parsePublishedList(
    "# Continente sitemap read 2026-12-14T21:55:01+00:00: 2 products in 4 files, 0 without a number. Columns: number, last changed, address.\n" +
      "2000022\t2026-12-14T01:15:16+00:00\thttps://www.continente.pt/produto/farinha-2000022.html\n2001067\t2026-12-13T01:14:58+00:00\thttps://www.continente.pt/produto/tablete-2001067.html\n"
  );
  check("the first list's shape (with a date per product) is read too",
    listOld.urls.size === 2 && listOld.files === 4 && listOld.perFile.length === 0 && listOld.newestChange === "2026-12-14" && listOld.changedNewestDay === 1);
  check("a list's age, in days, from when it was read", Math.abs(listAgeDays(listNow, new Date("2026-12-18T09:00:00Z")) - 3) < 1e-9);
  const shelves = parseShelfTree("# Continente categories\n\n- Supermercado (id: supermercado)\n  - Mercearia (id: mercearias)\n    - Conservas (id: mercearias-conservas)\n      - Atum (id: mercearias-conservas-atum)\n  - Talho (id: peixaria-e-talho-talho)\n- Animais (id: animais)\n");
  check("the connection's shelf tree, level by level",
    shelves.length === 2 && shelves[0].children.map((c) => c.name).join() === "Mercearia,Talho" && shelves[0].children[0].children[0].children[0].id === "mercearias-conservas-atum" && shelves[1].name === "Animais");
  // A product asked about again: its recorded shelf first (22 December 2026).
  const search = async (known: string | null, ...on: string[]) => {
    const asked: string[] = [];
    const shelf = await findShelf(shelves, async (id) => (asked.push(id), on.includes(id)), known);
    return `${shelf} in ${asked.length}`;
  };
  const tuna = ["supermercado", "mercearias", "mercearias-conservas", "mercearias-conservas-atum"];
  check("a new product's shelf is searched from the top", (await search(null, ...tuna)) === "Mercearia/Conservas/Atum in 4", await search(null, ...tuna));
  check("a known product still on its shelf takes one search", (await search("Mercearia/Conservas/Atum", ...tuna)) === "Mercearia/Conservas/Atum in 1");
  check("a shelf whose lowest level is gone is followed from where it still exists", (await search("Mercearia/Conservas/Cavala", ...tuna)) === "Mercearia/Conservas/Atum in 2");
  check("still on its non-food shelf: one search, the recorded shelf kept", (await search("Animais/Gatos/Areia", "animais")) === "Animais/Gatos/Areia in 1");
  check("moved from a non-food shelf to a food one: found", (await search("Animais/Gatos/Areia", "supermercado", "peixaria-e-talho-talho")) === "Talho in 4", await search("Animais/Gatos/Areia", "supermercado", "peixaria-e-talho-talho"));
  check("a recorded shelf the tree does not know: searched from the top", (await search("Oportunidades/Vinhos", ...tuna)) === "Mercearia/Conservas/Atum in 4");
  check("a recorded shelf whose top level was renamed: found by the levels below it", (await search("Conservas e Mercearia/Conservas/Atum", ...tuna)) === "Mercearia/Conservas/Atum in 1");
  check("the same when only its lowest level is new", (await search("Conservas e Mercearia/Conservas/Sardinha", ...tuna)) === "Mercearia/Conservas/Atum in 2");
  check("not there any more: searched from the top", (await search("Loja Antiga/Talho", ...tuna)) === "Mercearia/Conservas/Atum in 5");
  // With no recorded shelf, where similar products sit is tried first (23 December 2026).
  const guessed = async (guess: string, ...on: string[]) => {
    const asked: string[] = [];
    const shelf = await findShelf(shelves, async (id) => (asked.push(id), on.includes(id)), null, guess);
    return `${shelf} in ${asked.length}`;
  };
  check("a right guess takes one search", (await guessed("Mercearia/Conservas/Atum", ...tuna)) === "Mercearia/Conservas/Atum in 1");
  check("a guess one shelf off is put right from the shelf above", (await guessed("Mercearia/Conservas/Atum", "supermercado", "mercearias", "mercearias-conservas")) === "Mercearia/Conservas in 2");
  check("a wrong guess is never the answer: searched from the top", (await guessed("Animais/Gatos", ...tuna)) === "Mercearia/Conservas/Atum in 5" && (await guessed("Loja Antiga/Atum", ...tuna)) === "Mercearia/Conservas/Atum in 4");
  check("a guess outside Supermercado answers only the shelf that was searched", (await guessed("Animais/Gatos/Areia", "animais")) === "Animais in 1");
  const guess = shelfGuesser([
    { name: "Bombons de Chocolate Lindor Lindt", categoryPath: "Mercearia/Chocolates" }, { name: "Bombons Mon Chéri", categoryPath: "Mercearia/Chocolates" },
    { name: "Peluche Chocolate Note!", categoryPath: "Cultura e Lazer/Brinquedos" }, { name: "Vinho Tinto Douro", categoryPath: "Bebidas e Garrafeira/Vinho Tinto" }, { name: null, categoryPath: "X" },
  ]);
  check("similar names give the shelf; a name like no other gives none", guess("bombons de chocolate caja roja") === "Mercearia/Chocolates" && guess("cottas douro vinho tinto") === "Bebidas e Garrafeira/Vinho Tinto" && guess("frigideira 26cm") === null);
  check("listed nowhere: could not tell", (await search("Mercearia/Conservas/Atum")).startsWith("null"));
  check("unknown to the connection counts toward delisting; could-not-tell does not",
    verdicts.dead.map((d) => d.storeProductId).join() === "1" && verdicts.unreachable.map((u) => u.storeProductId).join() === "2");
}

export async function verifyCrawlSafety(): Promise<number> {
  failures = 0;
  try {
    await verifyFailedPages();
    await verifyRefusals();
    await verifyBlocks();
    await verifyConnectionReader();
    await verifyBatching();
    await verifyKindsKept();
    await verifyMovedOut();
    await verifyKindWrites();
    verifyGroupRules();
    verifyRecheckSchedule();
    await verifyBarcodesKept();
    await verifyNotForSale();
    await verifyAvailabilityHistory();
    await verifyDelistReason();
    await verifyVerdictsNowFood();
    await verifySitemapDates();
    await verifyCampaignWait();
  } finally {
    await cleanup();
  }
  return failures;
}

/** Pingo Doce waits for its new promotions (assumption 8.118, 24 December 2026). A pretend clock and pretend pages. */
async function verifyCampaignWait() {
  console.log("\n  Pingo Doce: waiting for the new promotions");
  check("yesterday's end date is written as the pages' dates are", endedYesterday(new Date(2026, 11, 28, 0, 5)).toISOString() === "2026-12-27T00:00:00.000Z");
  check("also across a month and a year", endedYesterday(new Date(2027, 0, 1, 0, 5)).toISOString() === "2026-12-31T00:00:00.000Z");
  const looked = (on: number, of: number): Look[] => Array.from({ length: of }, (_, i) => ({ id: `${i}`, onPromotion: i < on }));
  check("the few that already have a new promotion at midnight are not the change", !changeMade(looked(9, 40), true) && changeMade(looked(20, 40), true));
  check("later, five more are", changeMade(looked(5, 31), false) && !changeMade(looked(4, 31), false));
  check("a page that could not be read counts for neither", !changeMade(Array.from({ length: 40 }, (_, i) => ({ id: `${i}`, onPromotion: null })), true));

  const ids = Array.from({ length: CHANGE_DAY_MIN }, (_, i) => `${PREFIX}promo-${i}`);
  const ended = endedYesterday(new Date(2031, 2, 4, 0, 5)); // a day no real promotion ends on
  const quiet = () => {};
  const run = async (startsAt: number) => {
    let clock = new Date(2031, 2, 4, 0, 5).getTime();
    const asked: number[] = [];
    const result = await waitForNewPromotions(quiet, {
      now: () => new Date(clock),
      sleep: async (ms) => void (clock += ms),
      look: async (ps) => {
        asked.push(ps.length);
        const started = new Date(clock).getHours() >= startsAt;
        return ps.map((p, i) => ({ id: p.id, onPromotion: started ? i % 2 === 0 : asked.length === 1 && i % 5 === 0 }));
      },
    });
    return { ...result, asked, hour: new Date(clock).getHours() };
  };
  check("an ordinary day opens no page and waits for nothing", await run(0).then((r) => r.outcome === "ordinary day" && r.asked.length === 0 && r.waitedMinutes === 0));
  await prisma.catalogueProduct.createMany({
    data: ids.map((id) => ({ store: "PINGO_DOCE", storeProductId: id, name: id, url: `https://example.invalid/${id}`, onPromotion: true, promoEndsAt: ended })),
  });
  try {
    const early = await run(0);
    check("a change already made: one look, no waiting", early.outcome === "started" && early.waitedMinutes === 0 && early.asked.join() === `${SAMPLE_SIZE}`, JSON.stringify(early));
    const seven = await run(7);
    check("a change made at 7: found on the hourly look after it, asking only those that had none",
      seven.outcome === "started" && seven.hour === 7 && seven.asked.slice(1).every((n) => n === 32), JSON.stringify(seven));
    const never = await run(99);
    check("never made: it goes on at noon and says so", never.outcome === "gave up" && never.hour === 12, JSON.stringify(never));
  } finally {
    await prisma.catalogueProduct.deleteMany({ where: { storeProductId: { startsWith: `${PREFIX}promo-` } } });
  }
}

// Run directly, not when imported by verify-nightly.
if (process.argv[1]?.replace(/\\/g, "/").endsWith("verify-crawl-safety.ts")) {
  verifyCrawlSafety().then(async (n) => {
    console.log(`\n${n === 0 ? "all checks passed" : `${n} CHECK(S) FAILED`}`);
    if (n > 0) process.exitCode = 1;
    await prisma.$disconnect();
  });
}
