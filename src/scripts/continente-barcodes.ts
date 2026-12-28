import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import { matchableEan } from "../lib/barcodes";
import { LIST_BRANCH } from "../scrapers/crawl/continente-published-list";

/**
 * Continente barcodes read by a home computer (the owner's decision, 16
 * December 2026). Makes no request to any store.
 *
 *   npm run barcodes:continente
 *
 * Since 13 December 2026 Continente's website refuses the server, which reads
 * the shop through its AI connection instead - and the connection gives no
 * barcode. A group of identical products is shown on the site only when every
 * Continente-Auchan pair in it shares a barcode (src/lib/grouping.ts), so a new
 * Continente product without one could never be shown beside Auchan's.
 *
 * Two halves, one each way:
 *
 *   1. WANTED - written here, every night: the Continente products on sale
 *      with no barcode, newest first, at most WANTED_LIMIT, into
 *      logs/continente-barcodes-wanted.tsv. deploy/publish-nightly.sh copies it
 *      to the owner's private notes repository.
 *
 *   2. READ - by deploy/read-continente-sitemap.ps1 on a home computer, when
 *      the owner double-clicks it: it reads that list, opens each product's
 *      page on continente.pt as a browser would, takes the barcode the page
 *      carries, and publishes "number, barcode, day" as BARCODE_FILE beside
 *      the sitemap list. A page with no barcode is published with an empty
 *      one, so it is not asked again for RETRY_DAYS.
 *
 * And this applies them: each published barcode goes to a product of ours on
 * sale with none. Never over a barcode we hold.
 */

export const BARCODE_FILE = "continente-barcodes.tsv";
export const WANTED_FILE = "logs/continente-barcodes-wanted.tsv";
/**
 * As many as the home computer reads in a run ($MaxPages in
 * deploy/read-continente-sitemap.ps1). 50 until 28 December 2026: the server was
 * finding about 100 foods a night with no barcode, and the wait grew from 115 to
 * 401 in four days.
 */
export const WANTED_LIMIT = 200;
export const RETRY_DAYS = 30;

export interface ReadBarcode {
  storeProductId: string;
  /** null: the page carried none */
  ean: string | null;
  day: string;
}

/** The published file: "number<TAB>barcode<TAB>day" lines, "#" lines are notes. Pure. */
export function parseBarcodeFile(text: string): ReadBarcode[] {
  const out: ReadBarcode[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [id, ean, day] = line.split("\t");
    if (!id) continue;
    out.push({ storeProductId: id.trim(), ean: ean && /^\d{8,14}$/.test(ean.trim()) ? ean.trim() : null, day: (day ?? "").trim() });
  }
  return out;
}

function publishedFile(): string {
  // For tests only: a local file instead of the published one.
  if (process.env.CONTINENTE_BARCODES_FILE) return readFileSync(process.env.CONTINENTE_BARCODES_FILE, "utf8");
  try {
    execFileSync("git", ["fetch", "-q", "origin", `${LIST_BRANCH}:refs/remotes/origin/${LIST_BRANCH}`], { stdio: "ignore" });
  } catch {
    // offline tonight: the copy fetched last time stands
  }
  try {
    return execFileSync("git", ["show", `origin/${LIST_BRANCH}:${BARCODE_FILE}`], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  } catch {
    return ""; // nothing published yet
  }
}

async function main() {
  const read = parseBarcodeFile(publishedFile());
  // The latest reading of each number wins.
  const latest = new Map<string, ReadBarcode>();
  for (const r of read) latest.set(r.storeProductId, r);

  const missing = await prisma.catalogueProduct.findMany({
    where: { store: "CONTINENTE", delistedAt: null, ean: null },
    select: { id: true, storeProductId: true, url: true, name: true, firstSeenAt: true },
    orderBy: { firstSeenAt: "desc" },
  });

  let added = 0;
  for (const m of missing) {
    const r = latest.get(m.storeProductId);
    if (!r?.ean) continue;
    await prisma.catalogueProduct.update({ where: { id: m.id }, data: { ean: r.ean, eanNormalized: matchableEan(r.ean) } });
    added++;
  }

  // Still wanted: no barcode, and not a page that showed none in the last RETRY_DAYS.
  const cutoff = new Date(Date.now() - RETRY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const wanted = missing.filter((m) => {
    const r = latest.get(m.storeProductId);
    if (r?.ean) return false;
    return !(r && r.ean === null && r.day >= cutoff);
  });
  const list = wanted.slice(0, WANTED_LIMIT);
  mkdirSync(path.dirname(WANTED_FILE), { recursive: true });
  writeFileSync(
    WANTED_FILE,
    `# Continente products on sale with no barcode, newest first (${list.length} of ${wanted.length}), written ${new Date().toISOString()}. Columns: number, address.\n` +
      list.map((m) => `${m.storeProductId}\t${m.url}`).join("\n") +
      "\n"
  );

  const noneOnPage = [...latest.values()].filter((r) => r.ean === null).length;
  console.log(
    `barcodes: ${added} added from the home computer's readings (${latest.size} published, ${noneOnPage} pages without one); ` +
      `${wanted.length} Continente products on sale still without, ${list.length} asked for next`
  );
  await prisma.$disconnect();
}

if (process.argv[1] && /continente-barcodes\.ts$/.test(process.argv[1])) {
  main().catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
}
