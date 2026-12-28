import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isStore, STORE_ORDER, type Store } from "./stores";

/**
 * Which stores the site shows (28 December 2026).
 *
 * It is a small text file, hidden-stores.txt, with one store per line, read
 * again at every page: no new version of the site and no restart. The file is
 * written by `npm run store:hide -- continente` and `npm run store:show --
 * continente` (src/scripts/store-switch.ts) and never uploaded.
 *
 * Only what visitors see changes. The nightly collection goes on and the
 * database keeps every price, so showing the store again loses nothing.
 *
 * The answers kept in memory for the pages (page-data.ts) are kept apart for each
 * list of stores, so a page made before the change is never shown after it.
 * Whoever keeps whole pages somewhere else must empty them here.
 */
export function hiddenStoresFile(): string {
  return path.resolve(/* turbopackIgnore: true */ process.env.HIDDEN_STORES_FILE ?? "hidden-stores.txt");
}

/**
 * The stores named in the file's text. Pure. A line it does not know is an
 * error, not a line to skip: "continent" for "continente" would otherwise leave
 * the store on the site while everyone believes it is hidden.
 */
export function parseHiddenStores(text: string): Store[] {
  const hidden = new Set<Store>();
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const word = line.replace(/#.*/, "").trim();
    if (word === "") continue;
    const id = storeId(word);
    if (id === null) throw new Error(`hidden-stores.txt names an unknown store: "${word}"`);
    hidden.add(id);
  }
  return STORE_ORDER.filter((s) => hidden.has(s));
}

/** "Pingo Doce", "pingo-doce" or "PINGO_DOCE" as the store's identifier, or null. Pure. */
export function storeId(word: string): Store | null {
  const id = word.trim().toUpperCase().replace(/[\s-]+/g, "_");
  return isStore(id) ? id : null;
}

/**
 * The stores hidden now. No file means none. Any other trouble reading it stops
 * the page with an error: a hidden store must not come back because a file could
 * not be read.
 */
export function hiddenStores(): Store[] {
  let text: string;
  try {
    text = readFileSync(hiddenStoresFile(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return parseHiddenStores(text);
}

/** The stores the site shows now, in its order. */
export function shownStores(): Store[] {
  const hidden = hiddenStores();
  return STORE_ORDER.filter((s) => !hidden.includes(s));
}

/** Write the list, whole or not at all: a page never reads half a file. */
export function writeHiddenStores(stores: readonly Store[]): void {
  const file = hiddenStoresFile();
  const text = "# Stores the site does not show (npm run store:hide / store:show).\n" + stores.map((s) => `${s}\n`).join("");
  writeFileSync(`${file}.tmp`, text, "utf8");
  renameSync(`${file}.tmp`, file);
}
