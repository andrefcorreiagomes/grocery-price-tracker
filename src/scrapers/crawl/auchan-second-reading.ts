import { matchableEan } from "../../lib/barcodes";
import { sameName } from "../../lib/same-name";
import { parseAuchanPage } from "../auchan";
import { struckPricePromotion } from "../struck-price";

/**
 * What a second reading of an Auchan price, later the same day, may change
 * (the owner's yes, 25 December 2026).
 *
 * Auchan takes some offers off its site at midnight and puts them back during
 * the day. The nightly reads Auchan just after midnight, so it stored the full
 * price for a day: of 40 products whose price rose in the night of 25 December,
 * 5 were back at the lower price that evening, and none of 19 whose price had
 * not moved was different. So the pages of the products whose price rose that
 * night are opened again at the end of the nightly.
 *
 * Only a lower price is taken, and only with a reason to believe it: it is the
 * price the product had before the rise; or the page shows our stored price
 * crossed out beside it; or the page's own price per kilo or litre, times the
 * pack's size, gives it (two 5 L wines that night: 8.99 before, 25.19 stored,
 * 6.99 and "1.4 EUR/Lt" on the page). Any other is reported and not written.
 *
 * Pure, so it can be checked on saved pages.
 */

/** The sign on a price period opened by this reading (CataloguePrice.availabilitySign). */
export const SECOND_READING_SIGN = "read again on its page the same day";

export interface Risen {
  id: string;
  storeProductId: string;
  url: string;
  name: string;
  /** the price stored last night, and the one before it */
  price: number;
  before: number;
  eanNormalized: string | null;
  packageSize: number | null;
  unit: string | null;
  shownUnitPrice: number | null;
  shownUnitPriceUnit: string | null;
}

export type SecondAnswer =
  | { kind: "same" | "higher" | "not for sale" | "other product" }
  | { kind: "unexplained"; price: number; struck: number | null }
  | { kind: "lower"; price: number; onPromotion: boolean; regularPrice: number | null; shownUnitPrice: number | null; shownUnitPriceUnit: string | null };

const cents = (n: number) => Math.round(n * 100);

/** The crossed-out price beside the product's own price; null when there is none, or the box is not this product's. */
export function auchanPageStruckPrice(html: string, price: number): number | null {
  const sales = html.match(/<span class="sales">[\s\S]{0,300}?class="value" content="([\d.]+)"/);
  if (!sales || cents(Number(sales[1])) !== cents(price)) return null;
  const struck = html.slice(0, sales.index).match(/class="strike-through value" content="([\d.]+)"/)?.[1];
  return struck ? Number(struck) : null;
}

const UNIT_WORDS: Record<string, string> = { kg: "kg", lt: "l", l: "l" };

/** The store's own price per kilo or litre on the page ("4.98 €/Kg", "1.4 €/Lt"); null when it names neither. */
function pageUnitPrice(html: string): { value: number; unit: string } | null {
  const m = html.match(/class="auc-measures--price-per-unit">\s*([\d.,]+)\s*(?:&euro;|€)\s*\/\s*([A-Za-z]+)/);
  const unit = m ? UNIT_WORDS[m[2].toLowerCase()] : undefined;
  return m && unit ? { value: Number(m[1].replace(",", ".")), unit } : null;
}

export function secondAnswer(p: Risen, html: string): SecondAnswer {
  const page = parseAuchanPage(html, p.url);
  const ean = matchableEan(page.ean);
  // A new barcode under the same name is the same product (src/lib/same-name.ts).
  if (ean && p.eanNormalized && ean !== p.eanNormalized && !sameName(p.name, page.name)) return { kind: "other product" };
  if (page.price === null || page.availability === "not_for_sale") return { kind: "not for sale" };
  if (cents(page.price) === cents(p.price)) return { kind: "same" };
  if (page.price > p.price) return { kind: "higher" };
  const struck = auchanPageStruckPrice(html, page.price);
  const backAsBefore = cents(page.price) === cents(p.before);
  const cutFromOurs = struck !== null && cents(struck) === cents(p.price);
  const shown = pageUnitPrice(html);
  // The page rounds its figure to the cent, so the pack may be off by half a cent per kilo, and one more.
  const perUnitAgrees =
    shown !== null && p.packageSize !== null && shown.unit === p.unit &&
    Math.abs(shown.value * p.packageSize - page.price) <= 0.005 * p.packageSize + 0.01;
  if (!backAsBefore && !cutFromOurs && !perUnitAgrees) return { kind: "unexplained", price: page.price, struck };
  // Sold by the kilo, the price is the price per kilo; else what the page says, when its unit is ours.
  const byTheKilo = p.shownUnitPrice !== null && cents(p.shownUnitPrice) === cents(p.price);
  const shownUnitPrice = byTheKilo ? page.price : shown && shown.unit === p.shownUnitPriceUnit ? shown.value : null;
  return {
    kind: "lower",
    price: page.price,
    ...struckPricePromotion(struck === null ? null : String(struck), page.price),
    shownUnitPrice,
    shownUnitPriceUnit: shownUnitPrice === null ? null : p.shownUnitPriceUnit,
  };
}
