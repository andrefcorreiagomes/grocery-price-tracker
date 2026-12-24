import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * The saved copies of the stores' robots.txt, and what happens when one changes.
 *
 * The copies a person has read live in data/, which git keeps, so another
 * computer starts with them. Until 22 October 2026 they were in logs/, which
 * git does not keep, and on a new computer the first night would have found no
 * copy and crawled no store (code review L7).
 *
 * A CHANGED file waits apart, in logs/, until a person accepts it. Until 24
 * December 2026 the nightly saved it straight into data/, where the next night
 * found it "unchanged" and crawled again: the store stopped for one night only,
 * whether or not anyone had read the new rules (assumption 1.19).
 *
 * To accept: save the new file as data/robots-<date>-<store>.txt and commit it.
 * The server takes it with its update before the next night, and crawls again.
 * (Not on the server itself: an uncommitted copy there would block that update.)
 */
export const ACCEPTED_DIR = "data";
export const WAITING_DIR = "logs";

const waitingFile = (store: string, dir = WAITING_DIR) => path.join(dir, `robots-changed-${store}.txt`);

export const sameRules = (a: string, b: string) => norm(a) === norm(b);
const norm = (s: string) => s.replace(/\r/g, "").split("\n").map((l) => l.trimEnd()).join("\n").trim();

/** The newest copy a person has accepted, or null. */
export function acceptedRobots(store: string, dir = ACCEPTED_DIR): string | null {
  const saved = readdirSync(dir).filter((f) => /^robots-\d{4}-\d{2}-\d{2}-/.test(f) && f.endsWith(`-${store}.txt`)).sort();
  return saved.length ? readFileSync(path.join(dir, saved[saved.length - 1]), "utf8") : null;
}

/** A robots.txt is plain text: a web page in its place is an error or protection page, not rules. */
export function looksLikeRobots(text: string): boolean {
  return !/^\s*</.test(text) && /^\s*(user-agent|sitemap|disallow|allow)\s*:/im.test(text);
}

export type RobotsVerdict = { crawl: boolean; note: string };

/** Judge tonight's robots.txt against the accepted copy; a changed one is put aside to be read. */
export function judgeRobots(store: string, now: string, dirs = { accepted: ACCEPTED_DIR, waiting: WAITING_DIR }): RobotsVerdict {
  if (!looksLikeRobots(now)) return { crawl: false, note: "the answer is not a robots.txt (a web page instead) - not crawled tonight" };
  const before = acceptedRobots(store, dirs.accepted);
  const waiting = waitingFile(store, dirs.waiting);
  if (before !== null && sameRules(before, now)) {
    if (existsSync(waiting)) rmSync(waiting); // the store went back to the rules we know
    return { crawl: true, note: "unchanged" };
  }
  mkdirSync(dirs.waiting, { recursive: true });
  writeFileSync(waiting, now);
  const lines = before === null ? null : changedLines(before, now);
  const whatChanged = lines === null ? "" : `. New: ${lines.added.slice(0, 5).join(" / ") || "nothing"}; gone: ${lines.removed.slice(0, 5).join(" / ") || "nothing"}`;
  return {
    crawl: false,
    note: `${before === null ? "no accepted copy to compare" : "CHANGED"} - not crawled, tonight or any night, until a person reads ${waiting.replace(/\\/g, "/")} and commits it as data/robots-<date>-${store}.txt${whatChanged}`,
  };
}

/** Lines only in one of the two, in order. */
export function changedLines(before: string, now: string): { removed: string[]; added: string[] } {
  const a = norm(before).split("\n"), b = norm(now).split("\n");
  const inA = new Set(a), inB = new Set(b);
  return { removed: a.filter((l) => l && !inB.has(l)), added: b.filter((l) => l && !inA.has(l)) };
}
