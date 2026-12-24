import { existsSync, linkSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

/**
 * Which backups stay (assumption 8.13, 24 December 2026): the last 7 nights, and
 * one a week for 8 weeks. With only 7 nights, a fault noticed after a week -
 * several were - had no copy from before it. The weekly one is the first
 * nightly backup of the week under a second name (a hard link), so it takes no
 * extra space while the nightly is kept, about 355 MB each after that.
 * Named weekly-<date>.db: the MSI's copying script takes nightly-*.db only.
 */
export const KEEP_NIGHTLY = 7;
export const KEEP_WEEKLY = 8;

/** The Monday of a day's week: "2026-12-24" gives "2026-12-21". */
export function weekOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** What to do with the files there are, after tonight's was written. Pure, for the checks. */
export function backupPlan(files: string[], tonight: string): { weekly: string | null; remove: string[] } {
  const day = tonight.match(/^nightly-(\d{4}-\d{2}-\d{2})/)?.[1];
  const nightly = files.filter((f) => /^nightly-.*\.db$/.test(f)).sort();
  let weekly = files.filter((f) => /^weekly-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  let made: string | null = null;
  if (day && !weekly.some((f) => f === `weekly-${weekOf(day)}.db`)) {
    made = `weekly-${weekOf(day)}.db`;
    weekly = [...weekly, made].sort();
  }
  return {
    weekly: made,
    remove: [
      ...nightly.slice(0, Math.max(0, nightly.length - KEEP_NIGHTLY)),
      ...weekly.slice(0, Math.max(0, weekly.length - KEEP_WEEKLY)),
    ],
  };
}

export function keepBackups(dir: string, tonight: string): string {
  const { weekly, remove } = backupPlan(readdirSync(dir), tonight);
  if (weekly && !existsSync(path.join(dir, weekly))) linkSync(path.join(dir, tonight), path.join(dir, weekly));
  for (const f of remove) rmSync(path.join(dir, f), { force: true });
  return `keeping the last ${KEEP_NIGHTLY} nights and one a week for ${KEEP_WEEKLY} weeks${weekly ? `; this week's: ${weekly}` : ""}`;
}
