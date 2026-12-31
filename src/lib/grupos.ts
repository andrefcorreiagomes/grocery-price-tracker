import { prisma } from "./db";
import {
  cheapestStores,
  comparable,
  forSaleNow,
  namedGroup,
  noPriceReason,
  unitsFor,
  type Cell,
  type ComparableProduct,
  type MeasureUnit,
  type NoPriceReason,
} from "./comparison";
import { FOOD_TYPE_BY_ID } from "./food-types";
import { CATEGORIES } from "../../data/food-tree";
import { withConfirmedSize } from "../../data/store-errors";
import { tinRow } from "./tin-weights";
import { categoryOf } from "./food-tree";
import {
  anyFormLines,
  comparisonGroups,
  isCatchAllKind,
  type AnyForm,
  leftOutOfComparisons,
  lowestGroup,
  shownGroups,
  type ComparisonGroup,
  type TreeProduct,
} from "./comparison-groups";
import type { Store } from "./stores";
import { dayAfter } from "./history-rows";
import { unitPrice } from "./pricing";
import { promotionOf, type Promotion } from "./promotion";
import { withoutUnseenChanges } from "./change-days";
import { shownOnSite } from "./grouping";
import { sellablePrice } from "../scrapers/types";

/**
 * Reading the catalogue for the comparison pages.
 *
 * The judgement lives in `comparison.ts`, which is pure; this only fetches rows
 * and hands them over. Same split as the crawlers, and for the same reason: the
 * rules that decide what a store "says" about a food are testable without a
 * database.
 *
 * Every reader takes the stores to show: the pages pass `shownStores()`
 * (src/lib/hidden-stores.ts), so a store taken off the site is not even read
 * from the database for them. There is no default on purpose - a page that
 * forgets it does not compile.
 */

/**
 * How long after it was last seen a product still counts as on sale.
 *
 * A product the crawls have stopped seeing keeps the price it had when last
 * seen, and that price can be months old: on 18 October 2026, 180 Pingo Doce
 * products had not been seen since August, among them three melons priced from
 * before the per-kilo fix at EUR 0.34 a kilo - the "cheapest melon" on the
 * site. Counted back from today since 24 December 2026 (assumption 6.16). It was
 * counted from each chain's own latest crawl, so a chain we had stopped reading
 * would have kept its old prices in the comparisons for ever, as if they were
 * today's; now it leaves them after 14 days.
 */
export const STALE_AFTER_DAYS = 14;

/** The oldest sighting that still counts as current. */
export function currentSince(now: Date = new Date()): Date {
  return new Date(now.getTime() - STALE_AFTER_DAYS * 86_400_000);
}

/** A database filter keeping only products seen recently. */
async function currentOnly() {
  return { lastSeenAt: { gte: currentSince() } };
}

/** Rows of one food type, with their place in the tree. */
async function rowsFor(foodTypeId: string, stores: readonly Store[]): Promise<TreeProduct[]> {
  const rows = await prisma.catalogueProduct.findMany({
    where: { foodType: foodTypeId, store: { in: [...stores] }, delistedAt: null, ...(await currentOnly()) },
    select: {
      storeProductId: true, store: true, name: true, brand: true, url: true,
      price: true, packageSize: true, unit: true, onPromotion: true, regularPrice: true, promoEndsAt: true, subKind: true, labels: true, unavailableAt: true,
      shownUnitPrice: true, shownUnitPriceUnit: true, eanNormalized: true,
      fullWeight: true, fullWeightSource: true, drainedWeight: true, drainedWeightSource: true,
    },
  });
  return rows.map((r) => forSaleNow(withConfirmedSize(r)));
}

export interface FoodTypePage {
  id: string;
  label: string;
  category: { id: string; label: string } | null;
  /**
   * One per comparison group - same sub-kind, same labels, same unit - that at
   * least two chains can be priced in (src/lib/comparison-groups.ts).
   */
  groups: ComparisonGroup[];
  /** "the cheapest per kilo in any form", under comparisons that differ only by form */
  anyForm: AnyForm[];
  /**
   * products in no comparison shown: in one too thin (fewer than two chains
   * priced), without a size, or left out on purpose. With the products of the
   * groups it always adds up to `productCount`.
   */
  notCompared: number;
  /** the confirmed same-product groups, one block per unit the kind is measured in */
  named: { unit: MeasureUnit; groups: NamedGroups }[];
  /** distinct products of this food type we hold, across all chains */
  productCount: number;
}

export async function getFoodTypePage(foodTypeId: string, stores: readonly Store[]): Promise<FoodTypePage | null> {
  const type = FOOD_TYPE_BY_ID.get(foodTypeId);
  // Set aside for later (sweets, drinks), or a catch-all kind (comparison-groups.ts):
  // no page, exactly as for an unknown id.
  if (!type || type.hidden || isCatchAllKind(foodTypeId)) return null;

  const rows = await rowsFor(foodTypeId, stores);
  if (rows.length === 0) return null;

  const all = comparisonGroups(foodTypeId, rows);
  const groups = shownGroups(all);
  const notCompared = rows.length - groups.reduce((n, g) => n + g.products, 0);

  const named: FoodTypePage["named"] = [];
  for (const unit of unitsFor(foodTypeId, rows)) {
    named.push({ unit, groups: await getNamedGroups(foodTypeId, unit, stores) });
  }
  // A food sold both ways: the same pairs come back in each unit. One that can
  // be compared per litre must not be said to be impossible per kilo.
  const priced = named.filter((n) => n.groups.comparable > 0);

  const category = categoryOf(foodTypeId);
  return {
    id: type.id,
    label: type.label,
    category: category ? { id: category.id, label: category.label } : null,
    groups,
    anyForm: anyFormLines(foodTypeId, groups),
    notCompared,
    named: priced.length > 0 ? priced : named.slice(0, 1),
    productCount: rows.length,
  };
}

export interface IndexEntry {
  id: string;
  label: string;
  categoryId: string;
  categoryLabel: string;
  /** the comparison with the lowest price (lowestGroup in comparison-groups.ts), as titled on the kind's page */
  mainTitle: string;
  unit: MeasureUnit;
  storesCompared: number;
  winners: string[];
  cheapestPrice: number | null;
  /** how many comparisons the kind's page holds */
  comparisons: number;
}

/**
 * The food list: every kind of food with at least one comparison that two or
 * more chains can be priced in, grouped by category in the tree's order.
 *
 * Two chains, not three, by the user's rule of 18 October 2026: a store added
 * later should not change what counts as a comparison, and a store that does
 * has no price for a food says so on the page ("Indisponível").
 */
export async function getComparableFoodTypes(stores: readonly Store[]): Promise<IndexEntry[]> {
  const byType = await currentRowsByType(stores);
  const entries: IndexEntry[] = [];
  for (const category of CATEGORIES) {
    const kinds = category.kinds
      .map((id) => FOOD_TYPE_BY_ID.get(id))
      .filter((t): t is NonNullable<typeof t> => t !== undefined && !t.hidden)
      .sort((a, b) => a.label.localeCompare(b.label, "pt"));
    for (const type of kinds) {
      const typeRows = byType.get(type.id);
      if (!typeRows) continue;
      const groups = comparisonGroups(type.id, typeRows);
      const main = lowestGroup(groups);
      if (!main) continue;
      entries.push({
        id: type.id,
        label: type.label,
        categoryId: category.id,
        categoryLabel: category.label,
        mainTitle: main.title,
        unit: main.unit,
        storesCompared: main.storesCompared,
        winners: main.winners,
        cheapestPrice: main.cheapestPrice,
        comparisons: shownGroups(groups).length,
      });
    }
  }
  return entries;
}

/**
 * Every current catalogue row with a kind of food, by kind. One query for the
 * whole catalogue rather than one per kind: the per-kind work is grouping in
 * memory, which is far cheaper than two hundred round trips.
 */
async function currentRowsByType(stores: readonly Store[]): Promise<Map<string, TreeProduct[]>> {
  const rows = await prisma.catalogueProduct.findMany({
    where: { foodType: { not: null }, store: { in: [...stores] }, delistedAt: null, ...(await currentOnly()) },
    select: {
      storeProductId: true, store: true, name: true, brand: true, url: true,
      price: true, packageSize: true, unit: true, onPromotion: true, regularPrice: true, promoEndsAt: true, foodType: true, subKind: true, labels: true, unavailableAt: true,
      shownUnitPrice: true, shownUnitPriceUnit: true, eanNormalized: true,
      fullWeight: true, fullWeightSource: true, drainedWeight: true, drainedWeightSource: true,
    },
  });
  const byType = new Map<string, TreeProduct[]>();
  for (const row of rows.map((r) => forSaleNow(withConfirmedSize(r)))) {
    const list = byType.get(row.foodType as string) ?? [];
    list.push(row);
    byType.set(row.foodType as string, list);
  }
  return byType;
}

/** One store's answer for a basket line, small enough to send to the browser. */
export type BasketCell =
  | { kind: "price"; unitPrice: number; productName: string; promotion: Promotion | null }
  | { kind: "not-stocked" }
  | { kind: "no-size"; productName: string; reason: NoPriceReason };

/**
 * A line the basket can hold: one comparison of a food's page ("Leite ·
 * Meio-gordo", per litre), with each chain's cheapest product in it. So a
 * basket line means "the cheapest of this at each store", not one exact
 * product - the user's choice of 21 October 2026.
 */
/**
 * A comparison's full name, kind first: "Leite · Meio-gordo". A kind without
 * sub-kinds already heads its own titles ("Manteiga · Biológico"); the others
 * name the sub-kind only ("Meio-gordo"). Used by the basket and the history
 * page; written once since 22 October 2026 (code review L3).
 */
export function comparisonName(kindLabel: string, groupTitle: string): string {
  return groupTitle === kindLabel || groupTitle.startsWith(`${kindLabel} · `) ? groupTitle : `${kindLabel} · ${groupTitle}`;
}

export interface BasketLine {
  /** "leite~meio-gordo~~l": kind, sub-kind, labels joined by ".", unit - safe in an address */
  id: string;
  /** "Leite · Meio-gordo", "Manteiga · Biológico", or just "Manteiga" */
  name: string;
  unit: MeasureUnit;
  categoryId: string;
  categoryLabel: string;
  kindId: string;
  kindLabel: string;
  /** one per store asked for, in the order given */
  cells: BasketCell[];
}

/**
 * Every comparison the food pages show, as basket lines, in the tree's
 * category order and alphabetical by kind within a category.
 */
export async function getBasketLines(stores: readonly Store[]): Promise<BasketLine[]> {
  const byType = await currentRowsByType(stores);
  const lines: BasketLine[] = [];
  for (const category of CATEGORIES) {
    const kinds = category.kinds
      .map((id) => FOOD_TYPE_BY_ID.get(id))
      .filter((t): t is NonNullable<typeof t> => t !== undefined && !t.hidden)
      .sort((a, b) => a.label.localeCompare(b.label, "pt"));
    for (const type of kinds) {
      const typeRows = byType.get(type.id);
      if (!typeRows) continue;
      for (const g of shownGroups(comparisonGroups(type.id, typeRows))) {
        lines.push({
          id: `${type.id}~${comparisonSlug(g)}`,
          name: comparisonName(type.label, g.title),
          unit: g.unit,
          categoryId: category.id,
          categoryLabel: category.label,
          kindId: type.id,
          kindLabel: type.label,
          cells: stores.map((store): BasketCell => {
            const cell = g.cheapest.get(store) as Cell;
            if (cell.kind === "price") {
              return { kind: "price", unitPrice: cell.unitPrice, productName: cell.product.name, promotion: promotionOf(cell.product) };
            }
            if (cell.kind === "no-size") return { kind: "no-size", productName: cell.example.name, reason: noPriceReason(cell.example, g.unit) };
            return { kind: "not-stocked" };
          }),
        });
      }
    }
  }
  return lines;
}

/**
 * A comparison's name in an address: sub-kind, labels joined by ".", unit -
 * "meio-gordo~~l". Only letters, digits, "-", "." and "~", so it needs no
 * escaping. A basket line's id is the kind followed by this.
 */
export function comparisonSlug(g: Pick<ComparisonGroup, "subKind" | "labels" | "unit">): string {
  return [g.subKind ?? "", g.labels.join("."), g.unit].join("~");
}

/**
 * Where the price history of every comparison starts. Before 3 October 2026
 * the page readers mis-sized goods sold by the kilo, so stored prices from then
 * work out at impossible prices per kilo: picanha at EUR 0.02, shrimp at 0.01.
 * Measured on 21 October 2026 across all 578 comparisons: 59 jumps of more than
 * 2.5x between neighbouring points from August, 3 from this date - and those 3
 * are a genuinely cheaper product arriving.
 */
export const HISTORY_SINCE = "2026-10-03";

/** A calendar day in Portugal, as "2026-10-21": crawls start late in the evening, so UTC would misdate them. */
const LISBON_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Lisbon",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export const lisbonDay = (d: Date) => LISBON_DAY.format(d);

/** One store's cheapest price on a day, and the product it belongs to. */
export interface HistoryPoint {
  unitPrice: number;
  productName: string;
}

export interface ComparisonHistory {
  kindId: string;
  kindLabel: string;
  category: { id: string; label: string } | null;
  /** as on the basket: "Leite · Meio-gordo" */
  name: string;
  unit: MeasureUnit;
  /**
   * in date order; a store missing from a day had no change that day, and null
   * is the day from which it had nothing for sale
   */
  days: { date: string; stores: Partial<Record<string, HistoryPoint | null>> }[];
  /** what the food page says of each store today: its price, or that it has none */
  now: Partial<Record<string, HistoryPoint | "not-stocked" | "no-size">>;
}

/**
 * How the cheapest price of one comparison moved, store by store, since
 * HISTORY_SINCE.
 *
 * Read from the catalogue's price periods (CataloguePrice), which hold a price
 * from the day it was first seen. A product's price is taken to hold until its
 * NEXT price - not just until it was last seen at that price - because a crawl
 * does not always reach every product: on a day it missed one, that product's
 * last known price still stands. After its final price, a product counts only
 * up to its last sighting, so one the store stopped selling drops out.
 *
 * Every product that ever belonged to the comparison counts, delisted ones
 * included, so the cheapest of August is not forgotten because it is gone now.
 * A store gets a point only on days something changed for it in this
 * comparison; between points its price held. Its line starts at its first
 * such day from HISTORY_SINCE on, so stores can start on different days.
 */
export async function getComparisonHistory(
  kindId: string,
  slug: string,
  stores: readonly Store[]
): Promise<ComparisonHistory | null> {
  const type = FOOD_TYPE_BY_ID.get(kindId);
  if (!type || type.hidden) return null;
  const [sub, labelText, unit] = slug.split("~");
  if (unit !== "kg" && unit !== "l" && unit !== "un") return null;

  // The comparison must be one the food page shows today, which also gives it its title.
  const page = await getFoodTypePage(kindId, stores);
  const group = page?.groups.find((g) => comparisonSlug(g) === slug);
  if (!page || !group) return null;

  const sameLabels = (stored: string | null) =>
    (stored ?? "").split(",").filter(Boolean).sort().join(",") === labelText.split(".").filter(Boolean).sort().join(",");
  const listed = (
    await prisma.catalogueProduct.findMany({
      where: { foodType: kindId, store: { in: [...stores] }, subKind: sub === "" ? null : sub },
      select: {
        storeProductId: true, store: true, name: true, brand: true, packageSize: true, unit: true, labels: true,
        price: true, shownUnitPrice: true, shownUnitPriceUnit: true,
        fullWeight: true, fullWeightSource: true, drainedWeight: true, drainedWeightSource: true,
        prices: { select: { price: true, availability: true, firstSeenAt: true, lastSeenAt: true }, orderBy: { firstSeenAt: "asc" } },
      },
    })
  )
    .filter((r) => sameLabels(r.labels) && !leftOutOfComparisons(r.name))
    // A confirmed size is judged on what the store shows now, and then holds
    // for the product's past prices too: the same product, the same size.
    .map((r) => withConfirmedSize(r));
  // Tins by the weight the food page compares them by, drained or full. Until
  // 22 December 2026 the history used the one stored size, and about 20
  // comparisons of tins showed another price here than on their page
  // (Continente's organic tuna: 21.83 there, 33.59 here).
  const rows = group.tinBasis === null ? listed : tinRow(listed, group.tinBasis).rows;

  // Each product's prices as stretches of days: [from, to) while a later price
  // follows, [from, to] for the last one.
  const stretches = rows.flatMap((r) => {
    const prices = withoutUnseenChanges(r.store, r.prices, lisbonDay);
    return prices.flatMap((p, i) => {
      // A placeholder (0 or one cent, six from August 2026) is no price, and a
      // spell out of stock is no offer: its days are a stretch of their own
      // (since 2 November 2026), left out like a product the store dropped.
      const price = sellablePrice(p.price);
      if (price === null || p.availability === "not_for_sale" || !comparable({ ...r, price }, kindId, unit)) return [];
      const next = prices[i + 1];
      return [{
        store: r.store,
        productName: r.name,
        unitPrice: unitPrice(price, r.packageSize as number),
        from: lisbonDay(p.firstSeenAt),
        to: next ? lisbonDay(next.firstSeenAt) : lisbonDay(p.lastSeenAt),
        last: !next,
      }];
    });
  }).filter((s) => s.to >= HISTORY_SINCE);

  const byDay = new Map<string, Partial<Record<string, HistoryPoint | null>>>();
  const now: ComparisonHistory["now"] = {};
  for (const store of stores) {
    const own = stretches.filter((s) => s.store === store);
    // Only days with a reading from HISTORY_SINCE on - not HISTORY_SINCE itself
    // for everyone, which started Continente's milk at an August price carried
    // forward to 3 October because no crawl reached it until the 4th.
    // The day after a product was last seen counts too: from it on, it is gone.
    const days = new Set(own.flatMap((s) => [s.from, s.to, ...(s.last ? [dayAfter(s.to)] : [])]).filter((d) => d >= HISTORY_SINCE));
    const lastDay = own.reduce((max, s) => (s.to > max ? s.to : max), "");
    for (const d of [...days].sort()) {
      let best: HistoryPoint | null = null;
      for (const s of own) {
        const holds = s.from <= d && (s.last ? d <= s.to : d < s.to);
        if (holds && (best === null || s.unitPrice < best.unitPrice)) best = { unitPrice: s.unitPrice, productName: s.productName };
      }
      if (best) byDay.set(d, { ...byDay.get(d), [store]: best });
      // Nothing for sale from this day: said, unless the store had no price yet.
      // The day after the last sighting of all is tomorrow for a product seen
      // last night, so it is left to the page's own answer below.
      else if (d <= lastDay && [...byDay.values()].some((x) => x[store])) byDay.set(d, { ...byDay.get(d), [store]: null });
    }
    // Today is what the food page says, by the same rules: a product a night
    // missed still counts there for some days, and one out of stock does not.
    const cell = group.cheapest.get(store);
    if (lastDay === "" || !cell) continue;
    if (cell.kind === "price") {
      const point = { unitPrice: cell.unitPrice, productName: cell.product.name };
      now[store] = point;
      byDay.set(lastDay, { ...byDay.get(lastDay), [store]: point });
    } else {
      now[store] = cell.kind;
      const end = byDay.get(lastDay)?.[store] ? dayAfter(lastDay) : lastDay;
      byDay.set(end, { ...byDay.get(end), [store]: null });
    }
  }

  return {
    kindId,
    kindLabel: type.label,
    category: page.category,
    name: comparisonName(type.label, group.title),
    unit,
    days: [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([date, stores]) => ({ date, stores })),
    now,
  };
}

/**
 * How many named-product groups a food page shows before it stops.
 *
 * The 90th percentile of the real distribution: median 4, 75th 11, 90th 20,
 * max 168 (vinho). Twenty leaves 90% of food pages complete and shortens only
 * ten. An earlier draft said six, which would have truncated 38% of them.
 */
export const MAX_NAMED_GROUPS = 20;

export interface NamedGroup {
  id: string;
  /**
   * The shortest member name. Groups have no name of their own, only members,
   * and the shortest is reliably the least store-specific - "Nutella" over
   * "Creme para Barrar Nutella Pack Poupança Continente".
   */
  name: string;
  cells: Map<string, Cell>;
  /** the spread between the dearest and cheapest chain, in euros per unit */
  gap: number;
  /** the cheaper chain, or both on a tie - the answer the row exists to give */
  winners: string[];
  /**
   * The stores where we found no such product. Not the same as one that has it
   * out of stock: the store may well sell it, and the page must not say it does
   * not (Pingo Doce publishes no barcodes, so many are never found there).
   */
  notFound: string[];
}

/** The stores of `asked` with no member in a same-product group. Pure. */
export function storesNotFound(members: { store: string }[], asked: readonly string[]): string[] {
  return asked.filter((s) => !members.some((m) => m.store === s));
}

export interface NamedGroups {
  /** the comparable ones, largest gap first, cut at MAX_NAMED_GROUPS */
  shown: NamedGroup[];
  /** how many could be compared at all, before the cut */
  comparable: number;
  /**
   * How many confirmed same-product groups exist for this food, comparable or
   * not. Kept apart from `comparable` because the difference is worth saying
   * out loud: reporting groups that cannot be compared today as "no identical
   * products" would be false.
   */
  found: number;
  /**
   * Of those, the ones that cannot be compared, by the true reason: fewer than
   * two chains have it for sale today; one gives no size; or they are measured
   * in different ways. The page blamed a missing weight for all of them until 28
   * December 2026, and on that day it was wrong for all 12 foods that said so.
   */
  notForSale: number;
  noSize: number;
  otherMeasure: number;
}

const NO_NAMED_GROUPS: NamedGroups = { shown: [], comparable: 0, found: 0, notForSale: 0, noSize: 0, otherMeasure: 0 };

/**
 * "This exact thing I buy - where is it cheapest?"
 *
 * The confirmed same-product groups from the matching layer, which has already
 * decided the members are one product. Here they are only priced.
 *
 * A group spans two or three chains. Continente and Auchan are matched by
 * barcode; Pingo Doce publishes none, so it joins on brand, size and name. A
 * chain not in a group renders "not stocked" rather than disappearing.
 */
export async function getNamedGroups(
  foodTypeId: string,
  measuredIn: MeasureUnit,
  stores: readonly Store[]
): Promise<NamedGroups> {
  // Which catalogue rows of this food type belong to a group.
  const current = { store: { in: [...stores] }, ...(await currentOnly()) };
  const rows = await prisma.catalogueProduct.findMany({
    where: { foodType: foodTypeId, delistedAt: null, ...current },
    select: {
      id: true, storeProductId: true, store: true, name: true, brand: true, url: true, labels: true,
      price: true, packageSize: true, unit: true, onPromotion: true, regularPrice: true, promoEndsAt: true, unavailableAt: true,
      shownUnitPrice: true, shownUnitPriceUnit: true, eanNormalized: true,
      fullWeight: true, fullWeightSource: true, drainedWeight: true, drainedWeightSource: true,
    },
  });
  if (rows.length === 0) return NO_NAMED_GROUPS;

  const byId = new Map(rows.map((r) => [r.id, forSaleNow(withConfirmedSize(r))]));

  // Only groups that are current and passed every check the site needs
  // (shownOnSite: no store with two unproven products, every barcode agreeing
  // and known). Decided with the user on 22 October 2026.
  const shown = new Set(
    (await prisma.productGroup.findMany({ where: { retiredAt: null }, select: { id: true, flags: true } }))
      .filter((g) => shownOnSite(g.flags))
      .map((g) => g.id)
  );
  // Every membership, then matched in memory rather than `where productId in
  // [...]`: reading the whole table costs little, and it avoids handing SQLite
  // an IN clause of thousands of ids for a food type as large as `vinho`.
  const allMemberships = (
    await prisma.productGroupMember.findMany({ select: { groupId: true, productId: true } })
  ).filter((m) => shown.has(m.groupId));
  const groupIds = new Set(
    allMemberships.filter((m) => byId.has(m.productId)).map((m) => m.groupId)
  );
  if (groupIds.size === 0) return NO_NAMED_GROUPS;

  // A group is reachable from any of its members, so take every member of every
  // group we touched - the other side may be a different food type, or carry no
  // food type at all, and still belongs in the comparison.
  const allMembers = allMemberships.filter((m) => groupIds.has(m.groupId));
  const otherIds = allMembers.map((m) => m.productId).filter((id) => !byId.has(id));
  // In batches: the database driver accepts at most 999 values per query. Wine
  // alone reaches about 340 today, and groups only grow.
  for (let i = 0; i < otherIds.length; i += 500) {
    const others = await prisma.catalogueProduct.findMany({
      where: { id: { in: otherIds.slice(i, i + 500) }, delistedAt: null, ...current },
      select: {
        id: true, storeProductId: true, store: true, name: true, brand: true, url: true, labels: true,
        price: true, packageSize: true, unit: true, onPromotion: true, regularPrice: true, promoEndsAt: true, unavailableAt: true,
        shownUnitPrice: true, shownUnitPriceUnit: true, eanNormalized: true,
      fullWeight: true, fullWeightSource: true, drainedWeight: true, drainedWeightSource: true,
      },
    });
    for (const o of others) byId.set(o.id, forSaleNow(withConfirmedSize(o)));
  }

  const byGroup = new Map<string, ComparableProduct[]>();
  for (const m of allMembers) {
    const product = byId.get(m.productId);
    if (!product || leftOutOfComparisons(product.name)) continue;
    const list = byGroup.get(m.groupId) ?? [];
    list.push(product);
    byGroup.set(m.groupId, list);
  }

  const groups: NamedGroup[] = [];
  let [notForSale, noSize, otherMeasure] = [0, 0, 0];
  for (const [id, members] of byGroup) {
    // One product at several stores: its tins by one weight too (src/lib/tin-weights.ts).
    const cells = namedGroup(measuredIn === "kg" ? tinRow(members).rows : members, foodTypeId, measuredIn);

    const prices: number[] = [];
    for (const cell of cells.values()) if (cell.kind === "price") prices.push(cell.unitPrice);
    // Two prices or it is not a comparison. One priced side and one "no size"
    // is a true statement but answers nothing, and this row exists to answer
    // "where is this cheaper". The count of these is reported instead.
    if (prices.length < 2) {
      const unsized = [...cells.values()].flatMap((c) => (c.kind === "no-size" ? [noPriceReason(c.example, measuredIn)] : []));
      if (prices.length + unsized.length < 2) notForSale++;
      else if (unsized.includes("no-size")) noSize++;
      else otherMeasure++;
      continue;
    }

    groups.push({
      id,
      name: members.reduce((a, b) => (b.name.length < a.name.length ? b : a)).name,
      cells,
      gap: Math.max(...prices) - Math.min(...prices),
      winners: cheapestStores(cells),
      notFound: storesNotFound(members, stores),
    });
  }

  // Largest gap first: the products where the choice of shop matters most, so a
  // page cut at 20 still leads with its most useful rows.
  groups.sort((a, b) => b.gap - a.gap);
  return {
    shown: groups.slice(0, MAX_NAMED_GROUPS),
    comparable: groups.length,
    found: byGroup.size,
    notForSale,
    noSize,
    otherMeasure,
  };
}

/** When the catalogue was last confirmed, per chain - the page's honesty line. */
export async function getFreshness(stores: readonly Store[]): Promise<{ store: string; lastSeenAt: Date }[]> {
  const out: { store: string; lastSeenAt: Date }[] = [];
  for (const store of stores) {
    const newest = await prisma.catalogueProduct.findFirst({
      where: { store, delistedAt: null },
      orderBy: { lastSeenAt: "desc" },
      select: { lastSeenAt: true },
    });
    if (newest) out.push({ store, lastSeenAt: newest.lastSeenAt });
  }
  return out;
}
