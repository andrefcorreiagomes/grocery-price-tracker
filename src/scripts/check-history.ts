import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { prisma } from "../lib/db";
import type { PrismaClient } from "../generated/prisma/client";

/**
 * `npm run check:history`: has any history disappeared? (29 December 2026.)
 *
 * The products, their names and categories, and their prices are kept for good:
 * the program only adds to them or marks them. Nothing checked that. This
 * compares the database with every backup still in backups/ (backup-keeping.ts),
 * not only the last one, so that a loss goes on being reported for as long as a
 * copy exists to put it back from.
 *
 * In the database now there must still be, for each backup:
 *   1. every product, on sale or not
 *   2. every price line, with the same price and at least the same dates. A line
 *      may be gone only when two records of one product were joined: then a line
 *      of that product, or of the one that replaced it, has the same price over
 *      the same dates
 *   3. every recorded change (PageChange) and every older daily price (PriceSnapshot)
 *   4. for every product whose name or category is not what it was, the recorded
 *      change that holds the old one
 *
 * Reads only: no request, no write. A copy from before a table existed is
 * compared without it.
 */
type Db = Pick<PrismaClient, "$queryRawUnsafe" | "$executeRawUnsafe">;

const LISTED = 20;

export interface HistoryLoss {
  what: string;
  examples: string[];
  count: number;
}

const COUNTED = [
  { table: "PageChange", what: "recorded change(s) gone" },
  { table: "PriceSnapshot", what: "older daily price(s) gone" },
];

/** What the backup `file` holds and `live` no longer does; empty when nothing was lost. */
export async function historyLost(live: Db, file: string): Promise<HistoryLoss[]> {
  const out: HistoryLoss[] = [];
  const add = (what: string, examples: string[], count = examples.length) => {
    if (count > 0) out.push({ what, examples: examples.slice(0, LISTED), count });
  };
  await live.$executeRawUnsafe(`ATTACH '${path.resolve(file).replace(/'/g, "''")}' AS was`);
  try {
    const had = new Set((await live.$queryRawUnsafe<{ name: string }[]>("SELECT name FROM was.sqlite_master WHERE type = 'table'")).map((t) => t.name));
    if (!had.has("CatalogueProduct") || !had.has("CataloguePrice")) throw new Error("it holds no products or no prices");
    type Named = { store: string; sid: string; name: string };
    const label = (r: Named) => `${r.store} ${r.sid} ${r.name}`;

    add("product(s) gone", (await live.$queryRawUnsafe<Named[]>(`
      SELECT o.store, o.storeProductId AS sid, o.name FROM was.CatalogueProduct o
      WHERE NOT EXISTS (SELECT 1 FROM main.CatalogueProduct n WHERE n.id = o.id)`)).map(label));

    // Prices are compared in cents; dates as moments, whatever way they are written.
    const samePrice = (a: string, b: string) => `CAST(ROUND(${a}.price * 100) AS INTEGER) IS CAST(ROUND(${b}.price * 100) AS INTEGER)`;
    const covers = (a: string, b: string) => `julianday(${a}.firstSeenAt) <= julianday(${b}.firstSeenAt) AND julianday(${a}.lastSeenAt) >= julianday(${b}.lastSeenAt)`;
    add("price line(s) gone or changed", (await live.$queryRawUnsafe<(Named & { price: number | null; since: string })[]>(`
      SELECT p.store, p.storeProductId AS sid, p.name, o.price, substr(o.firstSeenAt, 1, 10) AS since
      FROM was.CataloguePrice o JOIN was.CatalogueProduct p ON p.id = o.productId
      LEFT JOIN main.CataloguePrice n ON n.id = o.id
      WHERE NOT (n.id IS NOT NULL AND ${samePrice("n", "o")} AND ${covers("n", "o")})
        AND NOT EXISTS (
          SELECT 1 FROM main.CataloguePrice j
          WHERE j.productId IN (o.productId, (SELECT c.supersededById FROM main.CatalogueProduct c WHERE c.id = o.productId))
            AND ${samePrice("j", "o")} AND ${covers("j", "o")})`)).map((r) => `${label(r)}: ${r.price ?? "no price"} since ${r.since}`));

    for (const { table, what } of COUNTED.filter((c) => had.has(c.table))) {
      const [row] = await live.$queryRawUnsafe<{ n: number | bigint }[]>(
        `SELECT COUNT(*) AS n FROM was.${table} o WHERE NOT EXISTS (SELECT 1 FROM main.${table} n WHERE n.id = o.id)`);
      add(what, [], Number(row.n));
    }

    for (const { column, field, what } of [
      { column: "name", field: "name", what: "old name(s) not kept" },
      { column: "categoryPath", field: "shelf", what: "old categor(ies) not kept" },
    ]) {
      // By the number the product had in the copy: a record set aside for another
      // product (reidentification.ts) gets a new number, but keeps its name.
      add(what, (await live.$queryRawUnsafe<(Named & { old: string; now: string | null })[]>(`
        SELECT o.store, o.storeProductId AS sid, n.name, o.${column} AS old, n.${column} AS now
        FROM was.CatalogueProduct o JOIN main.CatalogueProduct n ON n.id = o.id
        WHERE o.${column} IS NOT NULL AND n.${column} IS NOT o.${column}
          AND NOT EXISTS (
            SELECT 1 FROM main.PageChange c
            WHERE c.store = o.store AND c.storeProductId = o.storeProductId AND c.field = '${field}' AND c.before = o.${column})`)
      ).map((r) => `${r.store} ${r.sid}: "${r.old}" is now "${r.now ?? "nothing"}"`));
    }
    return out;
  } finally {
    await live.$executeRawUnsafe("DETACH was");
  }
}

/** The backups to compare with, oldest first; a weekly one that is a nightly one under a second name only once. */
export function copiesIn(dir: string): string[] {
  const seen = new Set<string>();
  return readdirSync(dir)
    .filter((f) => /^(nightly|weekly)-\d{4}-\d{2}-\d{2}.*\.db$/.test(f))
    .sort((a, b) => a.replace(/^\D+/, "").localeCompare(b.replace(/^\D+/, "")) || a.localeCompare(b))
    .filter((f) => {
      const { ino, dev } = statSync(path.join(dir, f), { bigint: true });
      const same = `${dev}:${ino}`;
      return seen.has(same) ? false : (seen.add(same), true);
    });
}

async function main() {
  const dir = process.argv.find((a) => a.startsWith("--copies="))?.split("=")[1] ?? "backups";
  const copies = copiesIn(dir);
  const lost = new Map<string, number>();
  let unread = 0;
  for (const f of copies) {
    try {
      const losses = await historyLost(prisma, path.join(dir, f));
      console.log(`${f}: ${losses.length === 0 ? "everything in it is still here" : "SOMETHING IS GONE"}`);
      for (const l of losses) {
        lost.set(l.what, Math.max(lost.get(l.what) ?? 0, l.count));
        console.log(`  ${l.count} ${l.what}`);
        for (const e of l.examples) console.log(`    ${e}`);
      }
    } catch (e) {
      unread++;
      console.log(`${f}: could not be compared (${(e as Error).message.trim().split("\n").at(-1)})`);
    }
  }
  const words = [
    ...[...lost].map(([what, n]) => `${n} ${what}`),
    ...(unread > 0 ? [`${unread} of ${copies.length} backups could not be compared`] : []),
    ...(copies.length === 0 ? ["no backup to compare with"] : []),
  ];
  console.log(`\nhistory: ${words.length === 0 ? `nothing gone, against ${copies.length} backups` : `NEEDS A LOOK - ${words.join("; ")}`}`);
  if (words.length > 0) process.exitCode = 1;
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("check-history.ts")) main().finally(() => prisma.$disconnect());
