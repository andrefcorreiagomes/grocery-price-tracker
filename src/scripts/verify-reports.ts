import { databaseFile, prisma } from "../lib/db";
import { mergeResultsByLabel, unknownAvailabilityReason, type DailyReport } from "../scrapers/crawl/daily-report";
import { renderReport } from "../scrapers/crawl/render-report";
import { buildRotationReport, type RotationExtras } from "../scrapers/crawl/rotation-report";
import { STORE_LIST, storeCountWord } from "../lib/stores";
import { lisbonDate, lisbonDayMonth } from "../lib/dates";
import { LOG_KEEP_DAYS, logsToPrune } from "./log-retention";
import { MAX_CHARS, failedChecks } from "./check-log";
import { closeSync, linkSync, mkdtempSync, existsSync, openSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { judgeRobots, looksLikeRobots } from "./robots-copies";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client";
import { backupPlan, weekOf } from "./backup-keeping";
import { writeBackup } from "./backup-writing";
import { copiesIn, historyLost } from "./check-history";
import { diskVerdict, freeDiskGb } from "./disk-space";
import { isPriceAlarm, largeChanges } from "./check-prices";
import { newProblems } from "./validate-comparisons";

/**
 * The crawl reports say what the run did, and nothing it did not (code review
 * finding M1, docs/code-review-2026-10.md). Mostly pure; one database check
 * writes two made-up products under the zzrep- prefix and removes them.
 */

const PREFIX = "zzrep-";
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? "   " + detail : ""}`);
}

const rotation = (complete: boolean): RotationExtras => ({
  complete,
  refreshedThisRun: 17122,
  staleness: { today: 17122, week: 56, month: 282, older: 2 },
  daysToFullCoverage: 2,
  oldestSeenAt: "2026-08-19T12:57:00.000Z",
  deadPagesThisRun: 2,
  deadSamples: [{ storeProductId: "2373500", name: "Pera Packham's Continente", detail: "no product on the page" }],
  enrichment: { total: 17136, withBarcode: 17119, withSize: 15747 },
  sections: [{ label: "Mercearia", ours: 5106, published: 5418 }],
});

const base = (extra: Partial<DailyReport>): DailyReport => ({
  store: "CONTINENTE",
  runAt: "2026-10-22T03:25:00.000Z",
  verdict: "OK",
  problems: [],
  baseline: { runs: 5, since: "2026-08-21T15:03:00.000Z" },
  scraper: { sections: [], requests: 0, megabytes: 0, transferredMegabytes: null, minutesFetching: 0, retries: 0, slowdown: null },
  quality: { total: 17136, missingPrice: 0, missingBrand: 0, missingCategory: 0, missingUrl: 0 },
  catalogue: { seen: 0, newProducts: 0, disappeared: 0, stillMissing: 0, returned: 0, moved: 0, renamed: 0, samples: { newProducts: [], disappeared: [], returned: [], moved: [], renamed: [] } },
  prices: { opened: 0, changed: 0, unchanged: 0, skipped: 0, movers: [], absurd: [] },
  categories: { published: 0, crawled: 0, unknown: [], missing: [], publishedCountChanges: [], sitemapSlugs: 0, sitemapUnknown: [] },
  live: { candidatePairsAffected: 0 },
  drift: [],
  ...extra,
});

function verifyRendering() {
  console.log("  how the report is written out");
  const full = renderReport(base({ rotation: rotation(true) }), { explain: true });
  check("a full run is not called a slice", !full.includes("refreshed a slice") && full.includes("Freshness: when each product was last confirmed"));
  const slice = renderReport(base({ rotation: rotation(false) }), { explain: true });
  check("a slice still is", slice.includes("refreshed a slice") && slice.includes("Rotation: is the whole catalogue being reached"));
  check("dead pages are named by their product", full.includes("Pera Packham's Continente") && full.includes("no product on the page"));
  check("the notes no longer cite sections Continente removed", !/Bio e Saud|Frescos/.test(full), (full.match(/.{30}(Bio e Saud|Frescos).{30}/) ?? [""])[0]);
  check("the data quality counts products on sale", full.includes("17136 products on sale"));

  // Products that turned out to be food leave ProductCheck. Until 30 December
  // 2026 that alone was reported as rows lost, on seven nights.
  const discovered = (moved: number, missing: number) =>
    renderReport(
      base({
        discovery: {
          sitemapEntries: 0, sitemapPrevious: null, sitemapBaselineAt: null, sitemapLastRun: null, sitemapTrusted: true,
          sitemapDistrust: null, sitemapAccepted: null, sitemapFiles: 0, sitemapFilesPrevious: null, sitemapPerFile: [],
          sitemapFileWarnings: [], sitemapUnparseable: 0, sitemapUnparseableSamples: [], examined: 0, rechecked: 110,
          verdictNotFood: 54653, verdictDead: 32639, verdictPrevTotal: 87304, verdictMovedToFood: moved, verdictMissing: missing,
          newFood: [], newFoodCount: moved, unexaminedRemaining: 0, nightsToComplete: 0, deadStillListed: null,
          droppedFromSitemap: [], droppedFromSitemapCount: 0, delistedNow: [], delistedNowCount: 0, recategorised: [],
          recategorisedCount: 0, unreachable: 0,
        },
      }),
      { explain: true }
    );
  const movedOnly = discovered(52, 0);
  check("products that became food are said to have moved, not to be lost",
    movedOnly.includes("52 other(s) turned out to be food tonight") && !movedOnly.includes("rows were lost"));
  const lost = discovered(52, 7);
  check("rows that really are lost are still reported", lost.includes("!! 7 more left without becoming food - rows were lost"));

  const grid = renderReport(
    base({
      store: "AUCHAN",
      rotation: rotation(true),
      gridHealth: {
        mode: "full", distinctWalked: 55000, coverage: [], addedByDepartments: 0, delisting: "active",
        tilesSeen: 1, tilesKept: 1, tilesUnpriced: 0, tilesMalformed: 0, withoutCategory: 0, segments: [],
        segmentsAppeared: [], segmentsVanished: [], segmentsAreBaseline: false, confirmedDead: 0, delistedNow: 0,
        delistedSamples: [], unavailable: 0, unavailableSkipped: 0, unreachable: 0, aliveButMissing: 0,
        aliveButMissingSamples: [], movedToNonFood: 0, movedToNonFoodSamples: [],
      },
    }),
    { explain: true }
  );
  check("Auchan's report has no section written for product pages", !grid.includes("What only a product page can tell us"));
  check("but still shows its barcode and size coverage", grid.includes("Barcodes and sizes") && grid.includes("products on sale with a barcode"));

  const merged = mergeResultsByLabel([
    { category: { cgid: "Mercearia", label: "Mercearia" }, products: [{ id: "1" } as never, { id: "2" } as never] },
    { category: { cgid: "Talho", label: "Talho" }, products: [{ id: "3" } as never] },
    { category: { cgid: "Mercearia", label: "Mercearia" }, products: [{ id: "4" } as never] },
  ]);
  check("a section collected in two passes is listed once", merged.length === 2 && merged[0].products.length === 3, merged.map((m) => `${m.category.label} ${m.products.length}`).join(", "));
}

async function verifyDelistedLeftOut() {
  console.log("\n  products no longer sold are left out of the freshness figures");
  await prisma.catalogueProduct.deleteMany({ where: { storeProductId: { startsWith: PREFIX } } });
  const seenAt = new Date();
  const input = {
    store: "PINGO_DOCE" as const, complete: true, seenAt, refreshed: 1, dead: 0, deadSamples: [], nonFood: 0,
    prices: { opened: 0, changed: 0, unchanged: 0, skipped: 0 }, http: [], publishedCounts: new Map(), newProducts: [], newCount: 0,
  };
  const before = (await buildRotationReport(input)).rotation!.staleness.older;
  const old = new Date(seenAt.getTime() - 60 * 86_400_000);
  await prisma.catalogueProduct.create({ data: { store: "PINGO_DOCE", storeProductId: `${PREFIX}live`, name: "x", url: "https://example.invalid/r", lastSeenAt: old } });
  await prisma.catalogueProduct.create({ data: { store: "PINGO_DOCE", storeProductId: `${PREFIX}gone`, name: "y", url: "https://example.invalid/r", lastSeenAt: old, delistedAt: old } });
  const after = (await buildRotationReport(input)).rotation!.staleness.older;
  check("an old product on sale counts, an old delisted one does not", after - before === 1, `${before} -> ${after}`);
  await prisma.catalogueProduct.deleteMany({ where: { storeProductId: { startsWith: PREFIX } } });
}

export async function verifyReports(): Promise<number> {
  failures = 0;
  verifyRendering();
  console.log("\n  products whose reader gave no sign of whether they are for sale (2 November 2026)");
  const night = (unknown: number) => ({ opened: 0, changed: 0, unchanged: 100, skipped: 0, unknown });
  check("a few is no warning", unknownAvailabilityReason(night(5)) === null);
  check("many warns: the store may have changed how it shows it", unknownAvailabilityReason(night(6)) !== null);
  check("a report from before availability was read never warns",
    unknownAvailabilityReason({ opened: 0, changed: 0, unchanged: 100, skipped: 0 }) === null);
  console.log("\n  the nightly summary names the checks that failed (28 November 2026)");
  const log28 = [
    "  ok    escalate moves OK to WARN then FAIL",
    "  FAIL  3614 verified products keep their kind   AUCHAN 755803 FOLAR TRANSMONTANO PRODUÇÃO PRÓPRIA KG: verified pao, now no kind",
    "",
    "1 CHECK(S) FAILED",
  ].join("\n");
  check("the failed check of 28 November is named, an ok line that says FAIL is not",
    failedChecks(log28) === ": 3614 verified products keep their kind AUCHAN 755803 FOLAR TRANSMONTANO PRODUÇÃO PRÓPRIA KG: verified pao, now no kind",
    failedChecks(log28));
  check("no failure, nothing added", failedChecks("  ok    a\n\nall checks passed") === "");
  const many = ["a | b", "two", "three", "four", "x".repeat(300)].map((l) => `  FAIL  ${l}`).join("\r\n");
  const named = failedChecks(many);
  check("three named and the rest counted, no \"|\" to break the table row",
    named === ": a / b; two; three (and 2 more)", named);
  check("a long line is cut", failedChecks(`  FAIL  ${"x".repeat(300)}`).length === 2 + MAX_CHARS);
  console.log("\n  the number of stores, in words, for the site (code review M11)");
  check("three stores read \"três\", four would read \"quatro\"", storeCountWord() === "três" && storeCountWord(4) === "quatro" && STORE_LIST.length === 3);
  console.log("\n  dates on the site are Lisbon days (code review M14)");
  // The Auchan crawl started at 00:05 on 22 October in Lisbon: 23:05 UTC on the 21st.
  const auchanStart = new Date("2026-10-21T23:05:00Z");
  check("a crawl at 00:05 Lisbon is dated that day, whatever the server's clock", lisbonDate(auchanStart) === "22/10/2026" && lisbonDayMonth(auchanStart) === "22/10",
    `${lisbonDate(auchanStart)} ${lisbonDayMonth(auchanStart)}`);
  console.log("\n  the database is the one DATABASE_URL names (code review M7)");
  const setting = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_URL = "file:./elsewhere/test.db";
    const named = databaseFile();
    delete process.env.DATABASE_URL;
    const unset = databaseFile();
    check("a file named in the setting is used, relative to the folder the program runs in",
      named.replace(/\\/g, "/").endsWith("/elsewhere/test.db") && named.startsWith(process.cwd()), named);
    check("with no setting, dev.db in that folder, as before", unset.replace(/\\/g, "/").endsWith("/dev.db"), unset);
  } finally {
    if (setting === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = setting;
  }

  console.log("\n  old logs are removed after 90 days, robots.txt copies never (code review L8)");
  const now = new Date("2026-10-22T12:00:00Z");
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
  const pruned = logsToPrune(
    [
      { name: "nightly-2026-06-01-00-05", modified: daysAgo(143) },
      { name: "crawl-2026-10-03-15-55-auchan.log", modified: daysAgo(19) },
      { name: "robots-2026-10-03-auchan.txt", modified: daysAgo(400) },
      { name: "nightly-2026-07-24-00-05", modified: daysAgo(LOG_KEEP_DAYS - 1) },
    ],
    now
  );
  check("a night's logs older than 90 days go; younger ones stay; robots copies stay however old",
    pruned.join() === "nightly-2026-06-01-00-05", pruned.join());

  verifyRobotsHeld();
  verifyBackupsKept();
  await verifyBackupsRead();
  await verifyHistoryKept();
  verifyPriceJumps();
  verifyOddKindsMemory();

  try {
    await verifyDelistedLeftOut();
  } finally {
    await prisma.catalogueProduct.deleteMany({ where: { storeProductId: { startsWith: PREFIX } } });
  }
  return failures;
}

/** A store whose rules changed stays stopped until a person accepts them (assumption 1.19, 24 December 2026). */
function verifyRobotsHeld() {
  console.log("\n  a changed robots.txt keeps its store stopped");
  const dir = mkdtempSync(path.join(os.tmpdir(), "robots-check-"));
  const dirs = { accepted: dir, waiting: dir };
  const known = "User-agent: *\nDisallow: /cart\n";
  const changed = "User-agent: *\nDisallow: /cart\nDisallow: /pt/\n";
  try {
    check("with no accepted copy the store is not crawled", !judgeRobots("loja", known, dirs).crawl);
    writeFileSync(path.join(dir, "robots-2026-10-03-loja.txt"), known);
    check("the accepted rules, whatever the line endings: crawled", judgeRobots("loja", known.replace(/\n/g, "\r\n"), dirs).crawl);
    const first = judgeRobots("loja", changed, dirs);
    check("changed rules: not crawled, and the summary says which line is new", !first.crawl && first.note.includes("Disallow: /pt/"), first.note);
    check("the next night too, with nobody having read them", !judgeRobots("loja", changed, dirs).crawl);
    check("the new file waits apart from the accepted ones", existsSync(path.join(dir, "robots-changed-loja.txt")));
    check("a web page in its place is not a robots.txt", !looksLikeRobots("<!DOCTYPE html><html>") && !judgeRobots("loja", "<html>blocked</html>", dirs).crawl);
    writeFileSync(path.join(dir, "robots-2026-12-24-loja.txt"), changed);
    check("accepted by a person: crawled again", judgeRobots("loja", changed, dirs).crawl);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The last 7 nights and one a week for 8 weeks (assumption 8.13). */
function verifyBackupsKept() {
  console.log("\n  backups: 7 nights, and one a week for 8 weeks");
  let files: string[] = [];
  const start = Date.parse("2026-09-01T00:00:00Z");
  for (let i = 0; i < 100; i++) {
    const tonight = `nightly-${new Date(start + i * 86_400_000).toISOString().slice(0, 10)}-00-05.db`;
    files.push(tonight);
    const plan = backupPlan(files, tonight);
    if (plan.weekly) files.push(plan.weekly);
    files = files.filter((f) => !plan.remove.includes(f));
  }
  const nightly = files.filter((f) => f.startsWith("nightly-"));
  const weekly = files.filter((f) => f.startsWith("weekly-"));
  check("after 100 nights: 7 nightly and 8 weekly copies", nightly.length === 7 && weekly.length === 8, `${nightly.length} and ${weekly.length}`);
  check("the weeks are the last 8, each once", new Set(weekly).size === 8 && weekly.sort().at(-1) === "weekly-2026-12-07.db", weekly.join());
  check("a week begins on Monday", weekOf("2026-12-24") === "2026-12-21" && weekOf("2026-12-21") === "2026-12-21" && weekOf("2026-12-27") === "2026-12-21");
  check("a file that is not one of ours is never removed", backupPlan(["before-repair.db", ...files], "nightly-2026-12-10-00-05.db").remove.every((f) => f !== "before-repair.db"));
}

/** A backup counts only once it was opened and read, and until then nothing older goes (28 December 2026). */
async function verifyBackupsRead() {
  console.log("\n  backups: opened and read before an older one is removed");
  const dir = mkdtempSync(path.join(os.tmpdir(), "zzrep-backups-"));
  const db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${path.join(dir, "live.db")}` }) });
  try {
    await db.$executeRawUnsafe("CREATE TABLE prices (id INTEGER PRIMARY KEY, note TEXT)");
    await db.$executeRawUnsafe("INSERT INTO prices (note) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) SELECT 'a price ' || i FROM n");
    const kept = path.join(dir, "backups");
    for (let d = 1; d <= 8; d++) await writeBackup(db, kept, `nightly-2026-12-0${d}-00-05.db`);
    const nights = () => readdirSync(kept).filter((f) => f.startsWith("nightly-")).sort();
    check("good copies: kept, and only the last 7", nights().length === 7 && nights()[0] === "nightly-2026-12-02-00-05.db" && !existsSync(path.join(kept, "being-written.db")));

    const before = readdirSync(kept).sort().join();
    const copy = (live: PrismaClient, file: string) => live.$executeRawUnsafe(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    const refused = async (spoil: (file: string) => Promise<void>) => {
      try {
        await writeBackup(db, kept, "nightly-2026-12-09-00-05.db", async (live, file) => {
          await copy(live as PrismaClient, file);
          await spoil(file);
        });
        return "accepted";
      } catch (e) {
        return (e as Error).message;
      }
    };
    const answers = {
      damaged: await refused(async (file) => {
        const f = openSync(file, "r+");
        const middle = Math.floor(statSync(file).size / 2);
        writeSync(f, Buffer.alloc(8192, 0x5a), 0, 8192, middle);
        closeSync(f);
      }),
      "not a database": await refused(async (file) => writeFileSync(file, "not a database, only words ".repeat(400))),
      "rows missing": await refused(async (file) => {
        const c = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${file}` }) });
        await c.$executeRawUnsafe("DELETE FROM prices WHERE id = 5000");
        await c.$disconnect();
      }),
      "never written": await refused(async (file) => rmSync(file)),
      "disk full": await refused(async () => {
        throw new Error("database or disk is full");
      }),
    };
    for (const [what, answer] of Object.entries(answers)) check(`refused: ${what}`, answer.startsWith("tonight's backup is NOT good") && !/[\n|]/.test(answer), answer);
    const after = readdirSync(kept).filter((f) => f !== "not-good.db").sort().join();
    check("no older backup was removed, and the bad one never gets a night's name", after === before, after);
    await writeBackup(db, kept, "nightly-2026-12-10-00-05.db");
    check("the next good one is kept as usual", nights().length === 7 && nights().at(-1) === "nightly-2026-12-10-00-05.db");
  } finally {
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  }

  check("little free disk is reported, enough is not, and an unknown amount never stops the night",
    !diskVerdict(9.9).ok && diskVerdict(10).ok && !diskVerdict(null).ok && freeDiskGb(path.join(os.tmpdir(), "zzrep-no-such-folder")) === null);
  check("the free disk of this machine can be read", (freeDiskGb(".") ?? 0) > 0);
}

/** No product, price, name or category a backup holds may be missing from the database (29 December 2026). */
async function verifyHistoryKept() {
  console.log("\n  history: what a backup holds is still in the database");
  const dir = mkdtempSync(path.join(os.tmpdir(), "zzrep-history-"));
  const db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${path.join(dir, "live.db")}` }) });
  const run = async (...sql: string[]) => {
    for (const s of sql) await db.$executeRawUnsafe(s);
  };
  try {
    await run(
      "CREATE TABLE CatalogueProduct (id TEXT PRIMARY KEY, store TEXT, storeProductId TEXT, name TEXT, categoryPath TEXT, supersededById TEXT)",
      "CREATE TABLE CataloguePrice (id TEXT PRIMARY KEY, productId TEXT, price REAL, firstSeenAt TEXT, lastSeenAt TEXT)",
      "CREATE TABLE PageChange (id TEXT PRIMARY KEY, store TEXT, storeProductId TEXT, field TEXT, before TEXT, after TEXT)",
      "CREATE TABLE PriceSnapshot (id TEXT PRIMARY KEY, price REAL)",
      "INSERT INTO CatalogueProduct VALUES ('p1','AUCHAN','1','Atum','Conservas',NULL), ('p2','AUCHAN','2','Arroz','Mercearia',NULL), ('p3','AUCHAN','3','Arroz','Mercearia',NULL)",
      "INSERT INTO CataloguePrice VALUES ('a','p1',1.99,'2026-10-01T00:00:00.000+00:00','2026-10-05T00:00:00.000+00:00'), ('b','p2',0.99,'2026-10-01T00:00:00.000+00:00','2026-10-05T00:00:00.000+00:00'), ('c','p3',NULL,'2026-10-06T00:00:00.000+00:00','2026-10-07T00:00:00.000+00:00')",
      "INSERT INTO PageChange VALUES ('x','AUCHAN','1','name','Atum velho','Atum')",
      "INSERT INTO PriceSnapshot VALUES ('s', 1.5)"
    );
    const copy = path.join(dir, "nightly-2026-10-05-00-05.db");
    await run(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    /** Makes the changes, asks what was lost, and puts everything back. */
    const after = async (...sql: string[]) => {
      await run("BEGIN");
      await run(...sql);
      await run("COMMIT");
      const lost = (await historyLost(db, copy)).map((l) => `${l.count} ${l.what}`).join("; ");
      await run(`ATTACH '${copy.replace(/'/g, "''")}' AS good`);
      for (const t of ["CatalogueProduct", "CataloguePrice", "PageChange", "PriceSnapshot"]) await run(`DELETE FROM main.${t}`, `INSERT INTO main.${t} SELECT * FROM good.${t}`);
      await run("DETACH good");
      return lost;
    };
    const kept = {
      "an ordinary night": await after("UPDATE CataloguePrice SET lastSeenAt = '2026-10-06T00:00:00.000+00:00' WHERE id = 'a'", "INSERT INTO CataloguePrice VALUES ('d','p2',1.09,'2026-10-06T00:00:00.000+00:00','2026-10-06T00:00:00.000+00:00')"),
      "a new name and category, the old ones recorded": await after("UPDATE CatalogueProduct SET name = 'Atum novo', categoryPath = 'Peixe' WHERE id = 'p1'", "INSERT INTO PageChange VALUES ('y','AUCHAN','1','name','Atum','Atum novo'), ('z','AUCHAN','1','shelf','Conservas','Peixe')"),
      "a product given a new number": await after("UPDATE CataloguePrice SET productId = 'p3' WHERE productId = 'p2'", "UPDATE CatalogueProduct SET supersededById = 'p3', storeProductId = '2~retired-2026-10-06' WHERE id = 'p2'"),
      "two records of one product joined": await after("UPDATE CatalogueProduct SET supersededById = 'p3' WHERE id = 'p2'", "DELETE FROM CataloguePrice WHERE id = 'b'", "INSERT INTO CataloguePrice VALUES ('e','p3',0.99,'2026-09-30T00:00:00.000+00:00','2026-10-08T00:00:00.000+00:00')"),
    };
    for (const [what, lost] of Object.entries(kept)) check(`nothing lost: ${what}`, lost === "", lost);
    const cases: [string, string, string[]][] = [
      ["a product", "1 product(s) gone", ["DELETE FROM CatalogueProduct WHERE id = 'p1'"]],
      ["a price line", "1 price line(s) gone or changed", ["DELETE FROM CataloguePrice WHERE id = 'a'"]],
      ["a line with no price", "1 price line(s) gone or changed", ["DELETE FROM CataloguePrice WHERE id = 'c'"]],
      ["a price written over", "1 price line(s) gone or changed", ["UPDATE CataloguePrice SET price = 2.49 WHERE id = 'a'"]],
      ["the first days of a price", "1 price line(s) gone or changed", ["UPDATE CataloguePrice SET firstSeenAt = '2026-10-03T00:00:00.000+00:00' WHERE id = 'a'"]],
      ["a joined product's other price", "1 price line(s) gone or changed", ["UPDATE CatalogueProduct SET supersededById = 'p3' WHERE id = 'p2'", "DELETE FROM CataloguePrice WHERE id = 'b'", "INSERT INTO CataloguePrice VALUES ('e','p3',0.89,'2026-09-30T00:00:00.000+00:00','2026-10-08T00:00:00.000+00:00')"]],
      ["a recorded change", "1 recorded change(s) gone", ["DELETE FROM PageChange"]],
      ["an older daily price", "1 older daily price(s) gone", ["DELETE FROM PriceSnapshot"]],
      ["a name written over", "1 old name(s) not kept", ["UPDATE CatalogueProduct SET name = 'Atum novo' WHERE id = 'p1'"]],
      ["a category emptied", "1 old categor(ies) not kept", ["UPDATE CatalogueProduct SET categoryPath = NULL WHERE id = 'p1'"]],
    ];
    for (const [what, expected, sql] of cases) {
      const lost = await after(...sql);
      check(`reported: ${what}`, lost === expected, lost);
    }
    writeFileSync(path.join(dir, "weekly-2026-09-28.db"), "not a database, only words ".repeat(400));
    const broken = await historyLost(db, path.join(dir, "weekly-2026-09-28.db")).then(() => "compared", (e: Error) => e.message);
    check("a copy that cannot be read is an error, and the next one is still compared", broken !== "compared" && (await after()) === "");
    linkSync(copy, path.join(dir, "weekly-2026-10-05.db"));
    check("every backup is compared, oldest first, one under two names once", copiesIn(dir).join() === "weekly-2026-09-28.db,nightly-2026-10-05-00-05.db", copiesIn(dir).join());
  } finally {
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Prices that double or halve (assumption 8.4). */
function verifyPriceJumps() {
  console.log("\n  prices that at least double or halve");
  const h = (...prices: (number | null)[]) => prices.map((price, i) => ({ price, firstSeenAt: i }));
  check("9.99 to 1.99 is listed, unexplained", largeChanges(h(9.99, 1.99), false).filter((c) => !c.explained).length === 1);
  check("a small change is not listed", largeChanges(h(2, 2.5, 2.2), false).length === 0);
  check("a price that goes back to one charged before is explained", largeChanges(h(4, 1.9, 4), false)[1]?.explained === true);
  check("a fall on a product now on promotion is explained; a rise is not",
    largeChanges(h(4, 1.9), true)[0]?.explained === true && largeChanges(h(1.9, 4), true)[0]?.explained === false);
  check("a night with no price in between hides nothing", largeChanges(h(9.99, null, 1.99), false).length === 1);
  const past = [5, 3, 8, 280, 6, 4, 300];
  check("alarm only far above the store's own highest night", isPriceAlarm(900, past) && !isPriceAlarm(310, past) && !isPriceAlarm(40, [1, 2, 0, 1, 3]) && !isPriceAlarm(900, [1, 2]));
}

/** Only new odd kinds are news (assumption 8.5). */
function verifyOddKindsMemory() {
  console.log("\n  odd kinds: only the new ones are news");
  const odd = (...ids: string[]) => ids.map((id) => ({ id, problems: [{ kind: "breadth" as const, text: "" }] }));
  const first = newProblems(odd("queijo"), null, "2026-12-24");
  check("the first night calls nothing new", first.fresh.length === 0);
  const second = newProblems(odd("queijo", "arroz"), first.seen, "2026-12-25");
  check("the second names only the new one", second.fresh.join() === "arroz breadth");
  const third = newProblems(odd("queijo"), second.seen, "2026-12-26");
  check("one that comes and goes is not new again", newProblems(odd("queijo", "arroz"), third.seen, "2026-12-27").fresh.length === 0);
  check("unless it was away for more than 30 days", newProblems(odd("arroz"), third.seen, "2027-02-01").fresh.join() === "arroz breadth");
}

// Run directly, not when imported by verify-nightly.
if (process.argv[1]?.replace(/\\/g, "/").endsWith("verify-reports.ts")) {
  verifyReports().then(async (n) => {
    console.log(`\n${n === 0 ? "all checks passed" : `${n} CHECK(S) FAILED`}`);
    if (n > 0) process.exitCode = 1;
    await prisma.$disconnect();
  });
}
