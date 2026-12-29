import "dotenv/config";
import { execSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { prisma } from "../lib/db";
import { fetchPage, paceFromEnv, requireCrawlerContact, secondsPerPage } from "../scrapers/http";
import { authFile } from "../scrapers/continente-connection";
import { LOG_KEEP_DAYS, pruneLogs } from "./log-retention";
import { takeLock } from "./run-lock";
import { failedChecks } from "./check-log";
import { judgeRobots } from "./robots-copies";
import { writeBackup } from "./backup-writing";
import { diskVerdict, freeDiskGb } from "./disk-space";

/**
 * The whole night in one command: the three crawls, then everything that
 * follows them, then a summary of the night in plain words.
 *
 *   npm run nightly                 the real thing: requests to all three stores
 *   npm run nightly -- --plan       print what would run, change nothing
 *   npm run nightly -- --no-crawl   everything except the robots check and the
 *                                   crawls: no request to any store
 *   npm run nightly -- --together   the three crawls at the same time
 *   npm run nightly -- --seconds-per-page=1.5
 *                                   wait 1.5 seconds between two requests to
 *                                   the same store, instead of 1 (http.ts)
 *
 * Written 20 October 2026, to move the nightly work from MSI to a machine that
 * runs it unattended (first the old laptop, then a rented server).
 *
 * In order:
 *   1. checks: this machine is the one named in NIGHTLY_HOST (the database has
 *      ONE real copy, and only that machine writes it); CRAWLER_CONTACT is set
 *   2. robots.txt of each store, compared with the last accepted copy in data/.
 *      A store whose robots.txt changed is NOT crawled, tonight or any night,
 *      until a person has read the new file and accepted it (robots-copies.ts).
 *   3. the crawls, one after another (the user's choice, 20 October 2026).
 *      --together runs them at the same time: on 18-19 October two crawls
 *      ran together on the real database with no problem, after a stress test
 *      of three writers and a reader on a copy (1,682 saves, 0 errors).
 *   4. pack sizes, classification, the review count, the automatic checks
 *      (verify:nightly, which includes the verified-kinds list) and the
 *      comparison check
 *      and check:saves: every product a crawl saw was saved, and every product
 *      on sale was seen or looked at; then Auchan's risen prices read again; last,
 *      check:history: no product, price, name or category the backups hold is gone
 *   5. a consistent backup of the database into backups/, opened and read before
 *      any older one is removed (backup-writing.ts), keeping the last 7 nights and
 *      one a week for 8 weeks (backup-keeping.ts)
 *   6. logs/nightly-<date>/summary.md, plus each step's full output beside it
 *
 * Exits non-zero when any step failed, so a scheduler can tell.
 */

const args = new Set(process.argv.slice(2));
const plan = args.has("--plan");
const noCrawl = args.has("--no-crawl");
const together = args.has("--together");
// Handed to every crawl through the environment, which each child inherits;
// http.ts reads it and refuses a value outside 0.5 to 10.
const pace = [...args].find((a) => a.startsWith("--seconds-per-page="))?.split("=")[1];
if (pace !== undefined) {
  process.env.SECONDS_PER_PAGE = pace;
  paceFromEnv(); // this process too: its robots.txt requests, and the summary
}

const STORES = [
  { id: "AUCHAN", name: "Auchan", file: "auchan", robots: "https://www.auchan.pt/robots.txt", script: "crawl:auchan:nightly" },
  { id: "PINGO_DOCE", name: "Pingo Doce", file: "pingodoce", robots: "https://www.pingodoce.pt/robots.txt", script: "crawl:pingodoce:nightly" },
  // Through Continente's AI connection since the website refuses the server
  // (13 December 2026; the owner's decision, 14 December): its robots.txt is
  // not read - it is the website's - and the crawl gets --via-connection.
  { id: "CONTINENTE", name: "Continente", file: "continente", robots: "https://www.continente.pt/robots.txt", script: "crawl:continente:nightly", viaConnection: true },
];

/**
 * The steps after the crawls, in this order. All offline but three:
 * `barcodes:auchan`, `auchan:kilo-pages` and `reread:auchan` read a few Auchan product pages, so
 * they run only on a night Auchan itself was crawled (its robots.txt checked and
 * unchanged).
 *
 * Matching runs every night since 22 October 2026 (the user's decision, code
 * review finding H6): candidates, then the matcher, then the barcodes of Auchan
 * products in groups not yet confirmed, then the matcher again so those
 * barcodes count tonight rather than tomorrow.
 */
const AFTER: { script: string; what: string; log?: string; needs?: string }[] = [
  // Barcodes a home computer read from Continente's pages, applied before the
  // matcher; and the list of those still wanted (the owner, 16 December 2026).
  // No store request.
  { script: "barcodes:continente", what: "Continente barcodes from the home computer" },
  { script: "backfill:sizes", what: "pack sizes filled in" },
  // Auchan "KG" products with no size, sized 1 kg where their page says sold by
  // the kilo (the owner's yes, 26 November 2026): about 104 pages the first
  // night, then a few; the rest from the file of earlier answers.
  { script: "auchan:kilo-pages", what: "Auchan products sold by the kilo sized", needs: "AUCHAN" },
  { script: "classify:food", what: "kinds of food written" },
  { script: "candidates", what: "match candidates rebuilt" },
  { script: "match", what: "identical products grouped", log: "match-1" },
  { script: "barcodes:auchan", what: "Auchan barcodes read", needs: "AUCHAN" },
  { script: "match", what: "identical products grouped again, with the new barcodes", log: "match-2" },
  // After the matcher, whose groups it reads: a tin's two weights placed from
  // another store's label (the owner's choice, 10 November 2026).
  { script: "tins:weights", what: "tins' full and drained weights placed" },
  { script: "review:kinds", what: "uncertain kinds counted" },
  { script: "verify:nightly", what: "automatic checks, including the verified kinds" },
  { script: "validate:comparisons", what: "comparison check" },
  // Assumption 8.4, 24 December 2026: prices that doubled or halved tonight.
  { script: "check:prices", what: "sudden price changes" },
  // The user, 24 October 2026: run every night, after the crawls.
  { script: "check:saves", what: "every product seen was saved" },
  // Offers Auchan takes off at midnight and puts back during the day: the pages
  // of the products whose price rose tonight, as late as the night allows, and
  // after check:saves, which judges what the crawl itself wrote (the owner's
  // yes, 25 December 2026).
  { script: "reread:auchan", what: "Auchan's risen prices read again", needs: "AUCHAN" },
  // After everything that writes, and before tonight's backup (29 December 2026).
  { script: "check:history", what: "no history gone" },
];

interface StepResult {
  name: string;
  ok: boolean;
  minutes: number;
  note: string;
  log?: string;
}

// Local time (Portugal), not UTC: the folder name is the hour the run started on the clock.
const day = (() => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}-${p(d.getMinutes())}`;
})();
const dir = path.join("logs", `nightly-${day}`);

/** Run an npm script, its output into its own log; resolves with the exit code. */
function run(script: string, logName: string, extra: string[] = []): Promise<{ code: number; log: string; minutes: number }> {
  const log = path.join(dir, `${logName}.log`);
  const out = createWriteStream(log);
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(["npm run", script, ...(extra.length ? ["--", ...extra] : [])].join(" "), { shell: true });
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    child.on("close", (code) => {
      out.end();
      resolve({ code: code ?? 1, log, minutes: (Date.now() - started) / 60000 });
    });
  });
}

/**
 * What a crawl's output says about itself: its report's verdict (**OK**,
 * **WARN**, **FAIL**) if it writes one, how long it took, its promotion count
 * (promo-watch.ts) and any promotion warning, which each crawl also prints as
 * a plain "WARN:" line in its output.
 */
function verdictOf(log: string): string {
  const text = readFileSync(log, "utf8");
  const v = text.match(/^\*\*(OK|WARN|FAIL)\*\*/m)?.[1];
  const done = text.match(/Done in [\d.]+ min/)?.[0];
  const promotions = text.match(/^promotions: .*$/m)?.[0];
  // Pingo Doce, on a day its promotions change: how long it waited for the new ones.
  const waited = text.match(/^new promotions: started.*$/m)?.[0];
  const warn = text.match(/^WARN: .*$/m)?.[0];
  return [v ? `report ${v}` : null, done, waited, promotions, warn].filter(Boolean).join("; ");
}

/** The commit the night ran on, so a summary says which code made it (the server updates itself before each night). */
function codeVersion(): string {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function main() {
  const steps: StepResult[] = [];
  const host = os.hostname();
  const allowed = process.env.NIGHTLY_HOST?.trim();

  if (plan) {
    console.log(
      allowed && allowed.toLowerCase() === host.toLowerCase()
        ? `would run on ${host} (NIGHTLY_HOST=${allowed})`
        : `would REFUSE to run on ${host}: NIGHTLY_HOST is ${allowed ?? "not set"}, the only machine that writes the database`
    );
    if (!noCrawl) console.log(`robots.txt check: ${STORES.map((s) => s.robots).join(", ")}`);
    if (!noCrawl) console.log(`crawls ${together ? "at the same time" : "one after another"}: ${STORES.map((s) => s.script).join(", ")}`);
    if (!noCrawl) console.log(`pace: one request every ${secondsPerPage()} s per store`);
    console.log(`then: ${AFTER.map((a) => a.script).join(", ")}, a backup, and ${dir}/summary.md`);
    return;
  }

  // 1. checks --------------------------------------------------------------
  if (!allowed) throw new Error("NIGHTLY_HOST is not set in .env: name the one machine that writes the database");
  if (allowed.toLowerCase() !== host.toLowerCase()) {
    throw new Error(`this is ${host}, but NIGHTLY_HOST is ${allowed}: the nightly run only writes the database on that machine`);
  }
  requireCrawlerContact();
  // One collection at a time (run-lock.ts): refuses if another run is going.
  takeLock(`npm run nightly (${day})`);
  mkdirSync(dir, { recursive: true });
  const started = Date.now();
  steps.push({ name: "disk space", minutes: 0, ...diskVerdict(freeDiskGb(".")) });

  // 2. robots.txt ----------------------------------------------------------
  const toCrawl: typeof STORES = [];
  if (!noCrawl) {
    for (const s of STORES) {
      if ("viaConnection" in s && s.viaConnection) {
        if (existsSync(authFile())) {
          toCrawl.push(s);
          steps.push({ name: `${s.name} robots.txt`, ok: true, minutes: 0, note: "not read: collected through Continente's AI connection (the website refuses the server)" });
        } else {
          steps.push({ name: `${s.name} robots.txt`, ok: false, minutes: 0, note: `no key for Continente's AI connection (${authFile()}) - not crawled tonight` });
        }
        continue;
      }
      try {
        const verdict = judgeRobots(s.file, (await fetchPage(s.robots)).html);
        if (verdict.crawl) toCrawl.push(s);
        steps.push({ name: `${s.name} robots.txt`, ok: verdict.crawl, minutes: 0, note: verdict.note.replace(/\|/g, "/") });
      } catch (e) {
        steps.push({ name: `${s.name} robots.txt`, ok: false, minutes: 0, note: `could not be read (${(e as Error).message}) - not crawled tonight` });
      }
    }
  }

  // 3. crawls --------------------------------------------------------------
  const crawl = async (s: (typeof STORES)[number]) => {
    const r = await run(s.script, s.file, "viaConnection" in s && s.viaConnection ? ["--via-connection"] : []);
    steps.push({ name: `${s.name} crawl`, ok: r.code === 0, minutes: r.minutes, note: verdictOf(r.log) || `exit ${r.code}`, log: r.log });
  };
  if (together) await Promise.all(toCrawl.map(crawl));
  else for (const s of toCrawl) await crawl(s);

  // 4. after the crawls ----------------------------------------------------
  for (const a of AFTER) {
    if (a.needs && !toCrawl.some((s) => s.id === a.needs)) {
      steps.push({ name: a.script, ok: true, minutes: 0, note: `skipped: ${a.needs} was not crawled tonight` });
      continue;
    }
    // check:saves judges tonight's runs only: those started after this nightly did.
    const extra = a.script === "check:saves" ? [`--since=${new Date(started).toISOString()}`] : [];
    const r = await run(a.script, a.log ?? a.script.replace(":", "-"), extra);
    let note = a.what;
    if (a.script === "match") {
      const built = readFileSync(r.log, "utf8").match(/3\. group: ([\d,]+) group/)?.[1];
      if (built) note = `${built} groups of identical products (${a.log === "match-2" ? "after the barcodes" : "first pass"})`;
    }
    if (a.script === "barcodes:continente") {
      note = readFileSync(r.log, "utf8").match(/^barcodes: .*$/m)?.[0] ?? a.what;
    }
    if (a.script === "barcodes:auchan") {
      note = readFileSync(r.log, "utf8").match(/^barcodes: .*$/m)?.[0] ?? a.what;
    }
    if (a.script === "reread:auchan") {
      note = readFileSync(r.log, "utf8").match(/^second reading: .*$/m)?.[0] ?? `stopped before its verdict: see ${r.log}`;
    }
    if (a.script === "review:kinds") {
      const text = readFileSync(r.log, "utf8");
      const review = text.match(/^review\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/m);
      const visible = text.match(/in kinds shown on the site: \d+ \((\d+) products\)/);
      if (review) note = `${review[4]} products uncertain in all kinds; ${visible?.[1] ?? "?"} in kinds shown on the site`;
    }
    if (a.script === "verify:nightly") {
      const text = readFileSync(r.log, "utf8");
      const failed = text.match(/(\d+) CHECK\(S\) FAILED/)?.[1];
      note = failed ? `${failed} checks FAILED${failedChecks(text)}` : r.code === 0 ? "all checks passed" : `stopped before its verdict: see ${r.log}`;
    }
    if (a.script === "validate:comparisons") {
      // Not failures: kinds whose prices look odd, for Claude to check (the AI review stage).
      const text = readFileSync(r.log, "utf8");
      const kinds = text.match(/(\d+) kinds of food with at least one comparable product/)?.[1];
      const odd = text.match(/with at least one problem:\s+(\d+)/)?.[1];
      // A product no longer sold rests and is not counted (data/store-errors.ts, storeErrorVerdict).
      const stale = (text.match(/STORE DATA CHANGED|RE-CHECK DUE|CONFIRMED SIZE NO LONGER HOLDS/g) ?? []).length;
      // Only what is new since the last night is news (assumption 8.5, 24 December 2026).
      const fresh = text.match(/^new since the last night: (.*)$/m)?.[1];
      if (kinds) note = `${fresh ? `new: ${fresh}; ` : ""}${odd} of ${kinds} kinds have a price that looks odd; ${stale} known store errors to look at again`;
    }
    if (a.script === "check:prices") {
      note = readFileSync(r.log, "utf8").match(/^prices: .*$/m)?.[0] ?? `stopped before its verdict: see ${r.log}`;
    }
    if (a.script === "check:history") {
      note = readFileSync(r.log, "utf8").match(/^history: .*$/m)?.[0].replace(/\|/g, "/") ?? `stopped before its verdict: see ${r.log}`;
    }
    if (a.script === "check:saves") {
      const problems = readFileSync(r.log, "utf8").match(/(\d+) PROBLEM\(S\)/)?.[1];
      note = problems
        ? `${problems} problem(s): see ${r.log}`
        : r.code === 0
          ? "every product seen was saved; every product on sale accounted for"
          : `stopped before its verdict: see ${r.log}`;
    }
    steps.push({ name: a.script, ok: r.code === 0, minutes: r.minutes, note, log: r.log });
  }

  // 5. backup --------------------------------------------------------------
  try {
    steps.push({ name: "backup", ok: true, minutes: 0, note: await writeBackup(prisma, "backups", `nightly-${day}.db`) });
  } catch (e) {
    steps.push({ name: "backup", ok: false, minutes: 0, note: (e as Error).message });
  }

  // Logs older than LOG_KEEP_DAYS (code review L8); reports are kept for good.
  try {
    const removed = pruneLogs();
    steps.push({
      name: "old logs",
      ok: true,
      minutes: 0,
      note: removed.length === 0 ? `none older than ${LOG_KEEP_DAYS} days` : `${removed.length} removed, older than ${LOG_KEEP_DAYS} days`,
    });
  } catch (e) {
    steps.push({ name: "old logs", ok: false, minutes: 0, note: (e as Error).message });
  }

  // 6. summary -------------------------------------------------------------
  const failed = steps.filter((s) => !s.ok);
  const total = (Date.now() - started) / 60000;
  const lines = [
    `# Nightly run, ${day.slice(0, 10)} ${day.slice(11).replace("-", ":")}`,
    "",
    failed.length === 0 ? "**Everything worked.**" : `**${failed.length} step(s) need a look:** ${failed.map((f) => f.name).join(", ")}.`,
    "",
    `On ${host}, ${total.toFixed(1)} minutes in all${noCrawl ? ", without crawls (--no-crawl)" : `, one request every ${secondsPerPage()} s per store`}, code version ${codeVersion()}.`,
    "",
    "| Step | Result | Minutes | Notes |",
    "|---|---|---|---|",
    ...steps.map((s) => `| ${s.name} | ${s.ok ? "ok" : "**needs a look**"} | ${s.minutes ? s.minutes.toFixed(1) : ""} | ${s.note} |`),
    "",
    `Each step's full output is in ${dir}/.`,
  ];
  writeFileSync(path.join(dir, "summary.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
  if (failed.length) process.exitCode = 1;
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
