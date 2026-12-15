import { execFileSync } from "node:child_process";
import { productIdFromUrl } from "./product-id";

/**
 * Continente's sitemap as the owner's own computers published it.
 *
 * Since 13 December 2026 Continente's website refuses the server, sitemap
 * included. The owner decided on 14 December that his own computers may read
 * the sitemap (deploy/read-continente-sitemap.ps1, double-clicked) and publish
 * the list on the `continente-sitemap` branch of this repository, which the
 * server already downloads before each nightly (deploy/update-before-nightly.sh
 * fetches every branch). This reads that list back.
 *
 * The file: a first line saying when it was read and what it held, an
 * optional "#!" line of the same facts for programs, then one line per
 * product - number, address - sorted by number. Lists published on 14
 * December carry a third column between them, the date Continente last
 * changed the product; both shapes are read.
 */

export const LIST_BRANCH = "continente-sitemap";
export const LIST_FILE = "continente-sitemap.tsv";

/** A list older than this is not used: nobody has run the sitemap file since. */
export const LIST_MAX_AGE_DAYS = 3;

export interface PublishedList {
  /** when the sitemap was read; null when the first line does not say */
  readAt: Date | null;
  /** every product address, keyed by its number */
  urls: Map<string, string>;
  /** files the sitemap came in, and each file's addresses when the list says */
  files: number;
  perFile: { url: string; entries: number }[];
  /** addresses with no product number in them */
  unparseable: number;
  /** the newest "last changed" date in the sitemap (yyyy-mm-dd), when known */
  newestChange: string | null;
  /** products Continente changed on that newest day, when known */
  changedNewestDay: number | null;
}

/** Read the list's text. Pure, for the checks. */
export function parsePublishedList(text: string): PublishedList {
  const urls = new Map<string, string>();
  let readAt: Date | null = null;
  let files = 0;
  let perFile: { url: string; entries: number }[] = [];
  let unparseable = 0;
  let newestChange: string | null = null;
  let changedNewestDay: number | null = null;
  const days = new Map<string, number>();

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line === "") continue;
    if (line.startsWith("#!")) {
      // key=value pairs, e.g. "#! read=2026-12-15T09:00:00+00:00 files=a.xml:20000,b.xml:7080 noid=0"
      for (const pair of line.slice(2).trim().split(/\s+/)) {
        const at = pair.indexOf("=");
        if (at < 0) continue;
        const key = pair.slice(0, at);
        const value = pair.slice(at + 1);
        if (key === "read" && !Number.isNaN(Date.parse(value))) readAt = new Date(value);
        else if (key === "files") {
          perFile = value
            .split(",")
            .filter(Boolean)
            .map((f) => {
              const colon = f.lastIndexOf(":");
              // File names only; the runs before 13 December recorded full addresses.
              const name = f.slice(0, colon);
              return { url: /^https?:/.test(name) ? name : `https://www.continente.pt/${name}`, entries: Number(f.slice(colon + 1)) };
            })
            .filter((f) => f.url && Number.isFinite(f.entries));
          files = perFile.length;
        } else if (key === "noid" && Number.isFinite(Number(value))) unparseable = Number(value);
        else if (key === "newest-change" && /^\d{4}-\d\d-\d\d$/.test(value)) newestChange = value;
        else if (key === "changed-newest-day" && Number.isFinite(Number(value))) changedNewestDay = Number(value);
      }
      continue;
    }
    if (line.startsWith("#")) {
      const read = line.match(/read (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d))/);
      if (read && readAt === null) readAt = new Date(read[1]);
      const inFiles = line.match(/in (\d+) files/);
      if (inFiles && files === 0) files = Number(inFiles[1]);
      continue;
    }
    const cols = line.split("\t");
    const url = cols[cols.length - 1];
    const id = cols[0] || (url ? productIdFromUrl(url) : null);
    if (!id || !url?.startsWith("https://")) {
      unparseable++;
      continue;
    }
    urls.set(id, url);
    if (cols.length >= 3 && cols[1]) {
      const day = cols[1].slice(0, 10);
      days.set(day, (days.get(day) ?? 0) + 1);
    }
  }
  if (newestChange === null && days.size > 0) {
    newestChange = [...days.keys()].sort().at(-1) ?? null;
    changedNewestDay = newestChange ? (days.get(newestChange) ?? null) : null;
  }
  return { readAt, urls, files, perFile, unparseable, newestChange, changedNewestDay };
}

/**
 * The newest published list, from the branch GitHub holds. One fetch from
 * GitHub first (not a store; the update before the nightly has usually just
 * done it), then the file is read from what was fetched. Throws when there is
 * no list.
 */
export function readPublishedList(projectDir = process.cwd()): PublishedList {
  try {
    execFileSync("git", ["fetch", "-q", "origin", `${LIST_BRANCH}:refs/remotes/origin/${LIST_BRANCH}`], {
      cwd: projectDir,
      stdio: "ignore",
      timeout: 60_000,
    });
  } catch {
    // GitHub out of reach: the copy fetched before the nightly is used, and its age decides.
  }
  const text = execFileSync("git", ["show", `origin/${LIST_BRANCH}:${LIST_FILE}`], {
    cwd: projectDir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return parsePublishedList(text);
}

/** Whole days between the list's reading and `now`; Infinity when it does not say. */
export function listAgeDays(list: PublishedList, now: Date): number {
  return list.readAt ? (now.getTime() - list.readAt.getTime()) / 86_400_000 : Infinity;
}
