import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client";
import { keepBackups } from "./backup-keeping";

/**
 * The night's backup: written, then opened and read, and only then given its
 * name and the oldest ones removed (28 December 2026). Until then nothing ever
 * opened it, and an old good copy was removed for a new one nobody had read.
 *
 * A copy that is not good is set aside as not-good.db (one only, for whoever
 * looks into it), and NO older backup is removed.
 */
type Db = Pick<PrismaClient, "$queryRawUnsafe" | "$executeRawUnsafe" | "$disconnect">;

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** How many rows each table holds. */
async function rowCounts(db: Db): Promise<Map<string, number>> {
  const tables = await db.$queryRawUnsafe<{ name: string }[]>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  );
  const out = new Map<string, number>();
  for (const { name } of tables) {
    const [row] = await db.$queryRawUnsafe<{ n: number | bigint }[]>(`SELECT COUNT(*) AS n FROM ${quoted(name)}`);
    out.set(name, Number(row.n));
  }
  return out;
}

/** What is wrong with a backup, against the database it was made from; empty when it is good. */
export async function backupProblems(file: string, live: Db): Promise<string[]> {
  if (!existsSync(file)) return ["it was not written"];
  const copy = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${path.resolve(file)}` }) });
  try {
    const found = await copy.$queryRawUnsafe<{ integrity_check: string }[]>("PRAGMA integrity_check");
    if (found.length !== 1 || found[0].integrity_check !== "ok") return [`it is damaged (${found[0]?.integrity_check ?? "no answer"})`];
    const [mine, theirs] = [await rowCounts(live), await rowCounts(copy)];
    return [...mine].filter(([table, n]) => theirs.get(table) !== n).map(([table, n]) => `table ${table} has ${theirs.get(table) ?? "no"} rows instead of ${n}`);
  } catch (e) {
    return [`it cannot be read (${(e as Error).message.trim().split("\n").at(-1)})`];
  } finally {
    await copy.$disconnect();
  }
}

/**
 * Writes tonight's backup into `dir` as `name` ("nightly-....db") and says so;
 * throws when it is not good. `write` is for the checks, which spoil a copy.
 */
export async function writeBackup(live: Db, dir: string, name: string, write = writeCopy): Promise<string> {
  mkdirSync(dir, { recursive: true });
  // Under another name until it is read: the MSI fetches nightly-*.db.
  const unread = path.join(dir, "being-written.db");
  rmSync(unread, { force: true });
  let problems: string[];
  try {
    await write(live, unread);
    problems = await backupProblems(unread, live);
  } catch (e) {
    problems = [`it could not be written (${(e as Error).message.trim().split("\n").at(-1)})`];
  }
  // On one line and without "|": it goes into a table (the night's summary).
  if (problems.length > 0) {
    if (existsSync(unread)) renameSync(unread, path.join(dir, "not-good.db"));
    throw new Error(`tonight's backup is NOT good: ${problems.slice(0, 3).join("; ").replace(/[\s|]+/g, " ")}. No older backup was removed`);
  }
  const target = path.join(dir, name);
  renameSync(unread, target);
  return `${target}, opened and read (${keepBackups(dir, name)})`;
}

/** SQLite writes a consistent, compacted copy itself, even if something else were reading. */
async function writeCopy(live: Db, file: string): Promise<void> {
  await live.$executeRawUnsafe(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
}
