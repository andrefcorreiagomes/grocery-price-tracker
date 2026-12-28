/**
 * Answers kept in memory for the pages (28 December 2026).
 *
 * Until then every visit worked its page out again from the whole catalogue:
 * 0.4 s for the start page, and 7 s for each of 20 visitors arriving together,
 * because they waited for one another to do the same work.
 *
 * Now an answer is worked out once and given to everyone:
 *  - for FRESH_MS it is given as it is;
 *  - after that it is still given at once, while a new one is made behind it;
 *  - past OLDEST_MS (a page nobody opened for a while) the visitor waits for the
 *    new one, so no page is ever more than an hour behind the database;
 *  - visitors arriving together wait for one reading, not one each.
 *
 * It lives in the running site's memory: a restart empties it. The key must hold
 * everything the answer depends on, the stores shown included
 * (src/lib/page-data.ts), so hiding a store takes effect at once.
 */
export const FRESH_MS = 10 * 60_000;
export const OLDEST_MS = 60 * 60_000;
/** Beyond this many, the one unused for longest is dropped: every page of the site is about 950. */
export const MAX_KEPT = 1500;

interface Kept {
  /** when the reading behind `value` began; null while the first is under way */
  at: number | null;
  value: unknown;
  running: Promise<unknown> | null;
}

// Shared by every page: Next.js may load this file once per page.
const shared = globalThis as unknown as { keptAnswers?: Map<string, Kept> };
const kept = (shared.keptAnswers ??= new Map<string, Kept>());

export function keptCount(): number {
  return kept.size;
}

/** The answer for `key`, from memory or from `read`. A null answer (no such page) is not kept. */
export async function keep<T>(key: string, read: () => Promise<T>, now: number = Date.now()): Promise<T> {
  let entry = kept.get(key);
  if (entry) {
    // Last used goes last: a Map keeps the order things were put in.
    kept.delete(key);
    kept.set(key, entry);
    if (entry.at !== null && now - entry.at < FRESH_MS) return entry.value as T;
  } else {
    entry = { at: null, value: null, running: null };
    kept.set(key, entry);
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
  }

  const mine = entry;
  mine.running ??= read()
    .then((value) => {
      mine.at = now;
      mine.value = value;
      if (value === null && kept.get(key) === mine) kept.delete(key);
      return value;
    })
    .catch((e) => {
      if (mine.at === null && kept.get(key) === mine) kept.delete(key);
      throw e;
    })
    .finally(() => {
      mine.running = null;
    });

  if (mine.at !== null && now - mine.at < OLDEST_MS) {
    // The visitor has an answer; a failed reading is logged and tried again at the next visit.
    mine.running.catch((e) => console.error(`could not renew "${key}"`, e));
    return mine.value as T;
  }
  return mine.running as Promise<T>;
}
