import { SUB_KINDS } from "../../data/food-tree";
import { NEVER_SAME_PRODUCT } from "../../data/store-errors";
import { REVIEWED_TREE } from "../../data/kind-reviews";
import { matchableEan } from "./barcodes";

/**
 * The same barcode is the same product, so its variety (sub-kind) and labels
 * are the same at every store that sells it.
 *
 * The stores do not write the same words in their names: Auchan's "QUEIJO
 * LIMIANO FATIAS" never says it is a Flamengo without lactose, Continente's
 * "Azeite Virgem Extra Oliveira da Serra" never says it is organic. Read name by
 * name, one product sat in two different rows of the site and was never compared
 * with itself. On 24 December 2026, of 4,037 barcodes on sale at two chains, 160
 * had a different variety and 191 different labels.
 *
 * Only within one kind of food: two products with one barcode and two kinds are
 * left alone, because one of them is misfiled and this cannot tell which.
 *
 * Pure.
 */

/** One product with the place its own name gave it. */
export interface BarcodePlace {
  id: string;
  store: string;
  storeProductId: string;
  ean: string | null;
  foodType: string;
  subKind: string | null;
  labels: string[];
}

const key = (p: { store: string; storeProductId: string }) => `${p.store}\t${p.storeProductId}`;

/** Products whose barcode is known to be another product's (data/store-errors.ts). */
const clashing = new Set(NEVER_SAME_PRODUCT.flatMap((p) => [key(p.a), key(p.b)]));
const reviewed = new Map(REVIEWED_TREE.map((r) => [`${r.store}\t${r.id}`, r]));

/**
 * The variety of a product several names describe: what a person decided for one
 * of them, else the first of the kind's rules any of the names met. The rules
 * are written in that order for a single name ("liquid strawberry yogurt" is
 * liquid before it is strawberry), and their catch-all is last, so a name that
 * says something beats one that says nothing.
 */
function sharedSubKind(group: BarcodePlace[]): string | null {
  for (const p of group) {
    const r = reviewed.get(key(p));
    if (r?.subKind !== undefined) return r.subKind;
  }
  const order = (SUB_KINDS[group[0].foodType] ?? []).map((s) => s.id);
  const ranked = group.flatMap((p) => (p.subKind === null ? [] : [p.subKind])).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return ranked[0] ?? null;
}

/** Every label any of the names gives, except those a person took off one of them. */
function sharedLabels(group: BarcodePlace[]): Set<string> {
  const all = new Set(group.flatMap((p) => p.labels));
  for (const p of group) for (const l of reviewed.get(key(p))?.removeLabels ?? []) all.delete(l);
  return all;
}

/**
 * Give the products that share a barcode and a kind the same variety and
 * labels. Returns the new places of those that change. A group sold frozen at
 * one store and thawed at another keeps both as they are: there the store's
 * handling, not the product, is what differs.
 */
export function shareByBarcode(places: BarcodePlace[], labelOrder: string[]): Map<string, { subKind: string | null; labels: string[] }> {
  const groups = new Map<string, BarcodePlace[]>();
  for (const p of places) {
    const ean = clashing.has(key(p)) ? null : matchableEan(p.ean);
    if (!ean) continue;
    const k = `${ean}\t${p.foodType}`;
    const group = groups.get(k);
    if (group) group.push(p);
    else groups.set(k, [p]);
  }
  const out = new Map<string, { subKind: string | null; labels: string[] }>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const subKind = sharedSubKind(group);
    const labels = sharedLabels(group);
    if (labels.has("congelado") && labels.has("descongelado")) continue;
    const ordered = [...labels].sort((a, b) => labelOrder.indexOf(a) - labelOrder.indexOf(b));
    for (const p of group) {
      if (p.subKind !== subKind || p.labels.join(",") !== ordered.join(",")) out.set(p.id, { subKind, labels: ordered });
    }
  }
  return out;
}
