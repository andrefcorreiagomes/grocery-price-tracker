import { prisma } from "../lib/db";
import { STORE_ORDER } from "../lib/stores";
import { isFoodSection } from "../lib/food-types";
import { decideKind, reviewedTreePlace } from "../lib/kind-decisions";
import { onKindShelf, shelfMoveReport, shelfMoves } from "../lib/kind-shelf";
import { FOOD_TYPES } from "../../data/food-types";
import { LABELS, SUB_KINDS } from "../../data/food-tree";
import { labelsOf, subKindOf } from "../lib/food-tree";
import { teaFormKind } from "../lib/egg-count";
import { shareByBarcode, type BarcodePlace } from "../lib/same-barcode";
import { BATCH } from "../scrapers/crawl/product-checks";

/**
 * Label every catalogue product with the KIND of food it is. No network.
 *
 *   npm run classify:food
 *   npm run classify:food -- --dry
 *   npm run classify:food -- --type=batata    # inspect one type closely
 *
 * The report is the point as much as the write: it says per food type, per
 * store, how many products were labelled and how many of those can actually be
 * compared on price per unit. A type present in one store only, or one where
 * nothing is unit-priced, is not yet usable for "cheapest per store" and the
 * report has to say so rather than let it look finished.
 *
 * Rewrites `foodType` from scratch every run, so editing data/food-types.ts and
 * re-running is the normal way to iterate.
 *
 * Every product gets its kind, whether the store still sells it or not. The
 * report counts only the products on sale, but the price history reads the
 * products no longer sold too: until 22 October 2026 only those on sale were
 * given a kind back after the reset, so a product dropped out of every price
 * history the night it was delisted, and past points on the charts moved.
 */

const STORES = STORE_ORDER;
/** the labels in the order the tree lists them, each once */
const LABEL_ORDER = [...new Set(LABELS.map((l) => l.id))];

/** A catalogue row, as classification reads it. */
export interface ClassifyRow {
  id: string;
  store: string;
  storeProductId: string;
  name: string;
  brand?: string | null;
  categoryPath: string | null;
  delistedAt: Date | null;
  /** the store's own unit price's unit: "un" for teas sold per sachet */
  shownUnitPriceUnit?: string | null;
  /** the barcode in its standard form: one barcode, one variety and one set of labels */
  eanNormalized?: string | null;
}

/**
 * Every product to classify - those no longer sold included - with what it
 * holds now, each on the shelf that decides its kind (src/lib/kind-shelf.ts).
 */
export async function rowsToClassify() {
  return onKindShelf(await storedRows(), await shelfMoves());
}

function storedRows() {
  return prisma.catalogueProduct.findMany({
    select: {
      id: true, store: true, storeProductId: true, name: true, brand: true, categoryPath: true,
      packageSize: true, unit: true, price: true, delistedAt: true, shownUnitPriceUnit: true, eanNormalized: true,
      foodType: true, subKind: true, labels: true,
    },
  });
}

/** A product's kind, sub-kind and labels, all null when it has no kind. */
export interface KindValues {
  id: string;
  foodType: string | null;
  subKind: string | null;
  labels: string | null;
}

/**
 * The products whose stored kind, sub-kind or labels differ from what today's
 * rules give them - a product the rules no longer recognise goes back to
 * null. Pure.
 *
 * Only these are written. Until 22 October 2026 every run first erased every
 * product's kind and then wrote them all back, outside any transaction: while
 * it ran the site had no comparisons at all, and a run stopped halfway left the
 * catalogue half classified until the next night.
 */
export function kindChanges(stored: KindValues[], decided: KindValues[]): KindValues[] {
  const want = new Map(decided.map((d) => [d.id, d]));
  const changes: KindValues[] = [];
  for (const s of stored) {
    const d = want.get(s.id) ?? { id: s.id, foodType: null, subKind: null, labels: null };
    if (d.foodType !== s.foodType || d.subKind !== s.subKind || d.labels !== s.labels) changes.push(d);
  }
  return changes;
}

/**
 * Write the changes in ONE transaction: all of them, or - if anything fails -
 * none. Grouped by the values written, so a night that changes nothing makes
 * no query, and one that changes everything makes a few hundred.
 */
export async function writeKindChanges(changes: KindValues[]): Promise<void> {
  const groups = new Map<string, { values: Omit<KindValues, "id">; ids: string[] }>();
  for (const c of changes) {
    const key = `${c.foodType ?? ""}|${c.subKind ?? ""}|${c.labels ?? ""}`;
    const group = groups.get(key) ?? { values: { foodType: c.foodType, subKind: c.subKind, labels: c.labels }, ids: [] };
    group.ids.push(c.id);
    groups.set(key, group);
  }
  const writes = [...groups.values()].flatMap((g) => {
    const slices: string[][] = [];
    for (let i = 0; i < g.ids.length; i += BATCH) slices.push(g.ids.slice(i, i + BATCH));
    return slices.map((ids) => prisma.catalogueProduct.updateMany({ where: { id: { in: ids } }, data: g.values }));
  });
  if (writes.length > 0) await prisma.$transaction(writes);
}

/**
 * The kind, sub-kind and labels to write for each row in a food section that has
 * a kind: each from its own name, then shared between the products with the same
 * barcode (src/lib/same-barcode.ts). Pure.
 */
export function kindAssignments(
  rows: ClassifyRow[]
): { id: string; foodType: string; subKind: string | null; labels: string | null }[] {
  const places: BarcodePlace[] = [];
  for (const r of rows) {
    if (!isFoodSection(r.store, r.categoryPath)) continue;
    // A tea or an infusion in sachets is its per-sachet kind (the owner's yes,
    // 29 November 2026); decided here, after the name, because only the store's
    // unit price shows it at Continente and Pingo Doce.
    const type = teaFormKind(decideKind(r).id, r.name, r.shownUnitPriceUnit ?? null);
    if (!type) continue;
    const place = reviewedTreePlace(r, { subKind: subKindOf(type, r.name, r), labels: labelsOf(type, r.name, r.categoryPath) });
    places.push({ id: r.id, store: r.store, storeProductId: r.storeProductId, ean: r.eanNormalized ?? null, foodType: type, ...place });
  }
  const shared = shareByBarcode(places, LABEL_ORDER);
  return places.map((p) => {
    const { subKind, labels } = shared.get(p.id) ?? p;
    return { id: p.id, foodType: p.foodType, subKind, labels: labels.length ? labels.join(",") : null };
  });
}

async function main() {
  const dry = process.argv.includes("--dry");
  const only = process.argv.find((a) => a.startsWith("--type="))?.split("=")[1];

  const stored = await storedRows();
  const moves = await shelfMoves();
  const all = onKindShelf(stored, moves);
  // What is written covers every product; what is reported, only those on sale.
  const toWrite = kindAssignments(all);
  const rows = all.filter((r) => r.delistedAt === null);
  const food = rows.filter((r) => isFoodSection(r.store, r.categoryPath));
  console.log(
    `${rows.length.toLocaleString()} live products, ${food.length.toLocaleString()} in food sections ` +
      `(${((100 * food.length) / rows.length).toFixed(1)}%)`
  );
  console.log(`curated food types: ${FOOD_TYPES.length}\n`);

  interface Row { labelled: number; sized: number; byStore: Map<string, number>; samples: string[] }
  const perType = new Map<string, Row>();
  const assignments: { id: string; foodType: string; subKind: string | null; labels: string | null }[] = [];
  /** kind -> sub-kind -> stores that sell it, for the sub-kind coverage report */
  const subStores = new Map<string, Map<string, Map<string, number>>>();
  const labelCount = new Map<string, number>();
  let unmatched = 0;
  const unmatchedHeads = new Map<string, number>();

  // The same decisions that are written, so the report cannot describe others.
  const decided = new Map(toWrite.map((a) => [a.id, a]));
  for (const r of food) {
    const a = decided.get(r.id);
    if (!a) {
      unmatched++;
      const head = r.name.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      unmatchedHeads.set(head, (unmatchedHeads.get(head) ?? 0) + 1);
      continue;
    }
    const type = a.foodType;
    const subKind = a.subKind;
    const labels = a.labels ? a.labels.split(",") : [];
    assignments.push(a);
    for (const l of labels) labelCount.set(l, (labelCount.get(l) ?? 0) + 1);
    if (SUB_KINDS[type]) {
      const byKind = subStores.get(type) ?? new Map<string, Map<string, number>>();
      const key = subKind ?? "(none)";
      const byStore = byKind.get(key) ?? new Map<string, number>();
      byStore.set(r.store, (byStore.get(r.store) ?? 0) + 1);
      byKind.set(key, byStore);
      subStores.set(type, byKind);
    }

    const row: Row =
      perType.get(type) ?? { labelled: 0, sized: 0, byStore: new Map<string, number>(), samples: [] };
    row.labelled++;
    if (r.packageSize !== null && r.unit) row.sized++;
    row.byStore.set(r.store, (row.byStore.get(r.store) ?? 0) + 1);
    if (row.samples.length < 3) row.samples.push(`${r.store.slice(0, 4)} ${r.name.slice(0, 40)}`);
    perType.set(type, row);
  }

  console.log(
    `labelled ${assignments.length.toLocaleString()} of ${food.length.toLocaleString()} ` +
      `(${((100 * assignments.length) / food.length).toFixed(1)}%); ` +
      `${unmatched.toLocaleString()} unrecognised and left null`
  );

  // --- one type, in detail --------------------------------------------------
  if (only) {
    const row = perType.get(only);
    console.log(`\n=== ${only} ===`);
    if (!row) {
      console.log("  nothing classified under this type");
    } else {
      console.log(`  labelled ${row.labelled}, unit-price comparable ${row.sized}`);
      for (const s of STORES) console.log(`    ${s.padEnd(12)} ${row.byStore.get(s) ?? 0}`);
      const members = food.filter((r) => decideKind(r).id === only);
      console.log("  cheapest per store (by unit price where known):");
      for (const s of STORES) {
        const mine = members.filter((m) => m.store === s && m.price !== null);
        if (mine.length === 0) { console.log(`    ${s.padEnd(12)} not stocked`); continue; }
        const priced = mine.filter((m) => m.packageSize);
        if (priced.length === 0) {
          const min = mine.reduce((a, b) => ((a.price ?? 0) <= (b.price ?? 0) ? a : b));
          console.log(`    ${s.padEnd(12)} EUR ${min.price}  (pack price - no size, NOT comparable)  ${min.name.slice(0, 34)}`);
          continue;
        }
        const min = priced.reduce((a, b) =>
          (a.price as number) / (a.packageSize as number) <= (b.price as number) / (b.packageSize as number) ? a : b
        );
        const per = ((min.price as number) / (min.packageSize as number)).toFixed(2);
        console.log(`    ${s.padEnd(12)} EUR ${per}/${min.unit}  ${min.name.slice(0, 40)}`);
      }
    }
  }

  // --- the coverage table ---------------------------------------------------
  if (!only) {
    const ranked = [...perType.entries()]
      .map(([id, r]) => ({ id, ...r, stores: r.byStore.size }))
      .sort((a, b) => b.labelled - a.labelled);

    console.log("\n  labelled  sized  st   CONT  PING  AUCH   food type");
    for (const t of ranked) {
      const per = STORES.map((s) => String(t.byStore.get(s) ?? 0).padStart(5)).join(" ");
      console.log(
        `  ${String(t.labelled).padStart(8)}  ${String(t.sized).padStart(5)}  ${t.stores}  ${per}   ${t.id}`
      );
    }

    const missing = FOOD_TYPES.filter((t) => !perType.has(t.id));
    if (missing.length > 0) {
      console.log(`\n${missing.length} curated type(s) matched NOTHING: ${missing.map((t) => t.id).join(", ")}`);
    }
    const oneStore = ranked.filter((t) => t.stores === 1);
    if (oneStore.length > 0) {
      console.log(
        `\n${oneStore.length} type(s) found in only ONE store - not comparable yet: ` +
          oneStore.map((t) => t.id).join(", ")
      );
    }

    console.log("\ncommonest unrecognised first words (candidates for the table):");
    for (const [head, n] of [...unmatchedHeads].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
      console.log(`  ${String(n).padStart(5)}  ${head}`);
    }
  }

  // --- sub-kinds and labels (data/food-tree.ts) ------------------------------
  if (!only) {
    console.log("\nsub-kinds: products per chain (C/P/A); a sub-kind needs at least two chains");
    const thin: string[] = [];
    for (const [kind, rules] of Object.entries(SUB_KINDS)) {
      const byKind = subStores.get(kind);
      if (!byKind) continue;
      const parts = [...rules.map((r) => r.id), "(none)"].map((id) => {
        const st = byKind.get(id) ?? new Map<string, number>();
        if (id !== "(none)" && st.size < 2) thin.push(`${kind}/${id}`);
        return `${id} ${STORES.map((x) => st.get(x) ?? 0).join("/")}`;
      });
      console.log(`  ${kind.padEnd(10)} ${parts.join(" | ")}`);
    }
    if (thin.length > 0) console.log(`  below two chains today: ${thin.join(", ")}`);
    console.log(`labels: ${[...labelCount].map(([l, n]) => `${l} ${n}`).join(", ")}`);
  }

  // --- products their store moved to another shelf (src/lib/kind-shelf.ts) ----
  if (!only) {
    const { kept, gained } = shelfMoveReport(stored.filter((r) => r.delistedAt === null), moves);
    console.log(`\nmoved to another shelf since 22 December 2026: ${kept.length} kept the kind they had, ${gained.length} got a first kind`);
    for (const line of kept) console.log(`  shelf move, kind kept | ${line}`);
    for (const line of gained) console.log(`  shelf move, first kind | ${line}`);
  }

  // --- write ----------------------------------------------------------------
  if (dry || only) {
    console.log("\nnothing written (dry run or single-type inspection).");
  } else {
    const changes = kindChanges(all, toWrite);
    await writeKindChanges(changes);
    const types = new Set(toWrite.map((a) => a.foodType)).size;
    console.log(
      `\n${toWrite.length.toLocaleString()} products have a kind across ${types} types` +
        ` (${assignments.length.toLocaleString()} on sale, ${(toWrite.length - assignments.length).toLocaleString()} no longer sold,` +
        ` kept for the price history); ${changes.length.toLocaleString()} changed and were written.`
    );
  }

  await prisma.$disconnect();
}

// Run directly, not when imported by the checks.
if (process.argv[1]?.replace(/\\/g, "/").endsWith("classify-food-types.ts")) {
  main().catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
}
