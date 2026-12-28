import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildCabaz, type CabazCell, type CabazProduct } from "../lib/cabaz";
import { getBasketLines, getComparableFoodTypes, getComparisonHistory, getFoodTypePage, getFreshness } from "../lib/grupos";
import { hiddenStores, parseHiddenStores, shownStores, storeId, writeHiddenStores } from "../lib/hidden-stores";
import { inStores, STORE_ORDER, type Store } from "../lib/stores";

/**
 * Which stores the site shows (src/lib/hidden-stores.ts). Its
 * file is one of this check's own, in a temporary folder; the database is only
 * read.
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? "   " + detail : ""}`);
}
function throws(f: () => unknown): boolean {
  try {
    f();
    return false;
  } catch {
    return true;
  }
}

export async function verifyHiddenStores(): Promise<number> {
  failures = 0;
  const before = process.env.HIDDEN_STORES_FILE;
  const folder = mkdtempSync(path.join(os.tmpdir(), "hidden-stores-"));
  process.env.HIDDEN_STORES_FILE = path.join(folder, "hidden-stores.txt");
  try {
    check("no file: every store is shown", shownStores().join() === STORE_ORDER.join());
    writeHiddenStores(["CONTINENTE"]);
    check("one store written: it is hidden, the others stay", hiddenStores().join() === "CONTINENTE" && shownStores().join() === "PINGO_DOCE,AUCHAN");
    writeHiddenStores([]);
    check("the list emptied: every store is back", shownStores().join() === STORE_ORDER.join());
    writeFileSync(process.env.HIDDEN_STORES_FILE, "continent\n");
    check("a misspelt store is an error, never a store left showing", throws(shownStores));
    process.env.HIDDEN_STORES_FILE = folder;
    check("a file that cannot be read is an error too", throws(shownStores));
  } finally {
    if (before === undefined) delete process.env.HIDDEN_STORES_FILE;
    else process.env.HIDDEN_STORES_FILE = before;
    rmSync(folder, { recursive: true });
  }
  check("names are read in any form, with notes and blank lines",
    parseHiddenStores("\uFEFF# note\r\n\r\npingo-doce # a note\r\n").join() === "PINGO_DOCE" && storeId("Pingo Doce") === "PINGO_DOCE" && storeId("lidl") === null);
  check("the sentence names only the stores shown",
    inStores(["PINGO_DOCE", "AUCHAN"]) === "no Pingo Doce e no Auchan" && inStores(STORE_ORDER) === "no Continente, no Pingo Doce e no Auchan");

  const price = (unitPrice: number): CabazCell => ({ kind: "price", unitPrice, productName: "p", promotion: null });
  const basket: CabazProduct[] = [{ id: "leite", name: "leite", unit: "l", cells: [price(0.85), price(0.95)] }];
  const two = buildCabaz(basket, [{ productId: "leite", quantity: 2 }], ["PINGO_DOCE", "AUCHAN"]);
  check("the basket still has a comparable total with a store hidden",
    two.includedCount === 1 && two.totals.map((t) => t?.toFixed(2)).join() === "1.70,1.90" && two.cheapestStores.join() === "PINGO_DOCE", two.totals.join());

  // On the catalogue itself: each store hidden in turn.
  for (const hidden of STORE_ORDER) {
    const stores: Store[] = STORE_ORDER.filter((s) => s !== hidden);
    const [types, lines, fresh] = await Promise.all([getComparableFoodTypes(stores), getBasketLines(stores), getFreshness(stores)]);
    const page = await getFoodTypePage("arroz", stores);
    const cells = page ? [...page.groups.flatMap((g) => [g.cheapest, g.ownBrand]), ...page.named.flatMap((n) => n.groups.shown.map((g) => g.cells))] : [];
    const slug = lines.find((l) => l.kindId === "arroz")?.id.split("~").slice(1).join("~");
    const history = slug ? await getComparisonHistory("arroz", slug, stores) : null;
    check(`${hidden} hidden: no price, winner, date or history of it anywhere`,
      types.every((t) => !t.winners.includes(hidden)) &&
        fresh.every((f) => f.store !== hidden) &&
        cells.every((c) => c.get(hidden)?.kind !== "price" && c.get(hidden)?.kind !== "no-size") &&
        (history?.days ?? []).every((d) => !d.stores[hidden]));
    check(`${hidden} hidden: every basket line is priced at both other stores`,
      lines.length > 0 && lines.every((l) => l.cells.length === 2 && l.cells.every((c) => c.kind === "price")), `${types.length} foods, ${lines.length} comparisons left`);
  }
  return failures;
}

if (process.argv[1]?.endsWith("verify-hidden-stores.ts")) {
  verifyHiddenStores().then((n) => {
    console.log(n === 0 ? "\nall passed" : `\n${n} FAILED`);
    process.exit(n === 0 ? 0 : 1);
  });
}
