import * as cheerio from "cheerio";
import { normalizePingoDoceBrand } from "./brand-normalize";
import { extractLdJsonBlocks, fetchPage } from "./http";
import { correctedSize, parseShownUnitPrice, pricedPerUnit } from "./page-size";
import { struckPricePromotion } from "./struck-price";
import { detached, PageReadError, sellablePrice, UnreadablePageError, type ScrapeResult } from "./types";
import { productIdFromUrl } from "./crawl/product-id";

interface SchemaProduct {
  "@type"?: string;
  name?: string;
  brand?: { name?: string };
}

export async function scrapePingoDoce(url: string): Promise<ScrapeResult> {
  const page = await fetchPage(url);
  try {
    return parsePingoDocePage(page.html, url);
  } catch (error) {
    // Pingo Doce answers a product it no longer sells with "not found" (404):
    // all 161 "gone" pages on 25 October 2026 were. A page that loads at the
    // product's own address but cannot be read is something else - a
    // protection or maintenance page, a changed layout - and says nothing about
    // the product, so it must not count towards delisting (assumption 1.13).
    const asked = productIdFromUrl(url);
    if (error instanceof PageReadError && asked !== null && productIdFromUrl(page.url) === asked) {
      throw new UnreadablePageError(`${error.message} (the page loaded at the product's own address)`);
    }
    throw error;
  }
}

/** Reading a page, apart from fetching it, so it can be checked on a saved one. */
export function parsePingoDocePage(html: string, url: string): ScrapeResult {
  const product = extractLdJsonBlocks(html).find(
    (block): block is SchemaProduct =>
      typeof block === "object" &&
      block !== null &&
      (block as SchemaProduct)["@type"] === "Product"
  );

  if (!product) {
    throw new PageReadError(`Pingo Doce: could not find product data at ${url}`);
  }

  const $ = cheerio.load(html);
  const priceText = $(".prices .price").first().text().trim();
  const parsed = parsePortuguesePrice(priceText);
  // An unavailable product can also show the word "null" where the price goes
  // ("null", "null/Kg"), with the same "product unavailable" box beside it: it
  // is "0,00 €" in another form. Until 29 October 2026 such a page counted as
  // unreadable, so the product was neither saved nor checked and went on
  // showing an older night's state (992086 and 1014381, 0,00 € on the 28th,
  // "null" on the 29th). Only with the box: a "null" alone stays unreadable.
  const unavailableNull = parsed === null && /^null\b/.test(priceText) && $(".product-unavailable").length > 0;

  if (parsed === null && !unavailableNull) {
    throw new PageReadError(
      `Pingo Doce: could not find/parse price ("${priceText}") at ${url}`
    );
  }

  // "0,00 €" is how Pingo Doce says a product is not sellable, not a price. The
  // page is otherwise complete - name, brand, pack size all present - and it
  // renders an "Indisponível" badge alongside. Measured across the sitemap, the
  // whole of the promotions, own-brand and seasonal aisles read this way, as do
  // individual out-of-stock products in ordinary departments.
  //
  // A zero must never survive as a price: it is the minimum of every set it
  // joins, so one of these in the catalogue makes the cheapest product of its
  // food type free, in every store comparison, forever.
  //
  // One cent is the same thing wearing a different hat. Measured across the
  // catalogue, six products carry it - a picanha, two fresh prawns, a bread,
  // a yogurt, a tin of frankfurters - and nothing in a supermarket costs a
  // cent. The next cheapest real price is EUR 0.05, so the two groups do not
  // overlap and the cut is unambiguous.
  const price = unavailableNull ? null : sellablePrice(parsed);

  // "12,49 €/Kg" in the price itself means the price is already per kilo, and
  // the size label is what one item weighs. Read from `priceText`, the very
  // text the price came from, so the two cannot belong to different products.
  const label = $("h1.product-unit-measure").first().text();
  const size = correctedSize(product.name ?? "", parsePackageSize(label), pricedPerUnit(priceText, price));
  // The barcode rides on a nutritional-info URL in the page, and that URL is
  // HTML-escaped: "...?pid=4696048&amp;ean=8435250297955". So the character
  // before "ean=" is a semicolon, not an "&", and a plain /[?&]ean=/ misses
  // every one of them - measured, 0 of 124 products until this was allowed for.
  const eanMatch = html.match(/[?&](?:amp;)?ean=(\d+)/i);

  return {
    name: product.name ?? "",
    brand: normalizePingoDoceBrand(product.brand?.name),
    price,
    // "0,00 EUR" with the "Indisponível" badge: no price to keep (see above).
    // A real price is taken as for sale: whether Pingo Doce ever shows one
    // beside the unavailable box is not yet known (assumption 3.22).
    ...(price === null
      ? { availability: "not_for_sale" as const, availabilitySign: unavailableNull ? 'price shown as "null", unavailable box' : "price shown as 0,00" }
      : { availability: "for_sale" as const, availabilitySign: "price shown" }),
    // detached: see `detached` in types.ts - a capture from `html` keeps the
    // whole page alive, which is what killed the first full Continente pass.
    ean: eanMatch ? detached(eanMatch[1]) : null,
    // Deliberately null, and NOT read from the page. Pingo Doce's breadcrumb
    // renders the leaf alone - ["Produtos /", "Vinho Tinto", "Vinho Tinto"] -
    // with no department above it. The URL carries the full hierarchy, so the
    // catalogue crawler builds the path from there instead; see
    // `categoryPathFromUrl` in crawl/pingodoce-sitemap.ts.
    categoryPath: null,
    packageSize: size?.total ?? null,
    packageUnit: size?.unit ?? null,
    tinWeights: pingoDoceTinWeights(label, $("#drained-net-weight").first().clone().children("b").remove().end().text()),
    pageCount: pingoDocePageCount(label),
    ...parsePingoDocePromotion($, price),
    // The price itself when it is per kilo ("12,49 €/Kg"), otherwise the figure
    // after the size in the label ("0.1 Kg | 13,9 €/Kg").
    shownUnitPrice: pricedPerUnit(priceText, price) ? parseShownUnitPrice(priceText) : parseShownUnitPrice(label),
  };
}

/**
 * Pingo Doce publishes the pack size in an `h1.product-unit-measure`, which
 * reads either "0.4 Kg" or "0.1 Kg | 13,9 €/Kg" - the size, optionally followed
 * by the unit price.
 *
 * This is the only place Pingo Doce gives a size at all: unlike Auchan it keeps
 * the size out of the product name (well under 1% of its names carry one),
 * and unlike Continente and Auchan it publishes no barcode.
 * So this label is the ONLY evidence available for comparing a Pingo Doce
 * product against another store's, which is why it is worth parsing carefully.
 *
 * Volumes are returned in litres and weights in kilograms, matching
 * `ScrapeResult.packageSize` and the app's comparison base.
 */
/**
 * A tin's two weights, in kg. Pingo Doce gives the drained one in its own block
 * lower on the page ("Peso Líquido Escorrido" then "210 g", "250.0 Grama", or a
 * bare "720", grams), and the size line at the top is sometimes the full weight
 * and sometimes that same drained one. Measured on the 275 tin pages read on 9
 * November 2026: 133 have the block; on 116 the size line is the drained weight
 * (equal, or within a few grams: "0.084 Kg" and "85 g"), on 14 it is larger -
 * the full weight. So: the block is the drained weight; the size line is the
 * full one only when clearly larger (3% or more); nothing without the block.
 */
export function pingoDoceTinWeights(sizeLine: string, drainedBlock: string): { full: number | null; drained: number | null } {
  const none = { full: null, drained: null };
  // Units as written on the 133 blocks of 9 November: "g" 50, "Grama" 60, a
  // bare number 19 (grams), "Quilograma" 3 - "0.36 Quilograma" is 360 g.
  const d = drainedBlock.trim().match(/^([\d.,]+)\s*(kg|quilogramas?|gramas?|gr|g)?\b/i);
  if (!d) return none;
  const unit = (d[2] ?? "g").toLowerCase();
  const drainedEach = Number(d[1].replace(",", ".")) / (unit === "kg" || unit.startsWith("quilo") ? 1 : 1000);
  // Under 5 g is no tin's drained weight: a unit misread, not a weight.
  if (!(drainedEach >= 0.005)) return none;
  const line = sizeLine.trim().match(/^(?:(\d+)\s*[x×]\s*)?([\d.,]+)\s*(kg|g|gr)\b/i);
  const count = line?.[1] ? Number(line[1]) : 1;
  const sizeTotal = line ? (count * Number(line[2].replace(",", "."))) / (line[3].toLowerCase() === "kg" ? 1 : 1000) : null;
  // A multipack's block is one tin's weight when the line's is per tin too.
  const drained = count > 1 && sizeTotal !== null && drainedEach * count <= sizeTotal * 1.03 ? drainedEach * count : drainedEach;
  const full = sizeTotal !== null && sizeTotal >= drained * 1.03 ? sizeTotal : null;
  return { full: full === null ? null : Number(full.toFixed(4)), drained: Number(drained.toFixed(4)) };
}

/**
 * The count the size line gives when it is a count, not a weight: "20 Un |
 * 0,1 €/Un" (a box of 20 tea sachets), "2 x 10 Un". Null for a weight (the
 * owner's yes, 29 November 2026; 5 of 5 tea pages opened that day read so).
 */
export function pingoDocePageCount(text: string): number | null {
  const m = text.trim().match(/^(?:(\d{1,3})\s*[x×]\s*)?(\d{1,3})\s*un\b/i);
  if (!m) return null;
  const count = (m[1] ? Number(m[1]) : 1) * Number(m[2]);
  return count >= 1 && count <= 500 ? count : null;
}

function parsePackageSize(text: string): { total: number; unit: "kg" | "l" } | null {
  // A multipack: "4 x0.17 Kg" is four bottles of 170 g, the total 0.68 kg (a
  // lactose-free yoghurt pack, found by the AI trial of 9 November 2026; the
  // label had read as no size at all).
  const match = text
    .trim()
    .match(/^(?:(\d+)\s*[x×]\s*)?([\d.,]+)\s*(kg|g|gr|l|lt|ml|cl)\b/i);
  if (!match) return null;

  const count = match[1] ? Number(match[1]) : 1;
  const qty = count * Number(match[2].replace(",", "."));
  if (!Number.isFinite(qty) || qty <= 0) return null;

  switch (match[3].toLowerCase()) {
    case "kg":
      return { total: qty, unit: "kg" };
    case "l":
    case "lt":
      return { total: qty, unit: "l" };
    case "g":
    case "gr":
      return { total: qty / 1000, unit: "kg" };
    case "ml":
      return { total: qty / 1000, unit: "l" };
    case "cl":
      return { total: qty / 100, unit: "l" };
    default:
      return null;
  }
}

/**
 * A Pingo Doce promotion is a crossed-out earlier price in the price box -
 *
 *   <span class="strike-through list"><span class="value" content="4.59">
 *     Price reduced from 4,59 €/Kg to</span></span>
 *
 * - above today's price, with the end date in `.product-promo-end` ("Promoção
 * até 26/10"). The same rule as Auchan's tiles (src/scrapers/struck-price.ts).
 *
 * Until 22 October 2026 a promotion was any page with a `.product-promotion-info`
 * or `.product-promo-end` element. But Pingo Doce puts that box, EMPTY, on pages
 * with no promotion at all - a "Preço Garantido" (guaranteed price) badge, or a
 * price below the manufacturer's recommended one ("PVPR") - so up to 361 of its
 * 2,688 "promotions" were not. Five pages read on 22 October 2026 showed it, and
 * also that the earlier price IS printed, which an older note here denied.
 *
 * Do not be tempted by the `discount` key in its dataLayer - it reads 0 even on
 * a page that is actively discounted, so it is useless.
 */
function parsePingoDocePromotion(
  $: cheerio.CheerioAPI,
  price: number | null
): Pick<ScrapeResult, "onPromotion" | "regularPrice" | "promoEndsAt"> {
  const struck = $(".prices .strike-through .value").first();
  const promotion = struckPricePromotion(struck.attr("content") ?? struck.text(), price);
  if (!promotion.onPromotion) return { onPromotion: false, regularPrice: null, promoEndsAt: null };
  return { ...promotion, promoEndsAt: parsePromoEnd($(".product-promo-end").first().text()) };
}

/**
 * "Promoção até 17/08" carries no year, so it has to be inferred. A promotion
 * still displayed on the page has not ended yet, so a date that lands in the
 * past means the promotion runs across the new year.
 */
function parsePromoEnd(text: string): Date | null {
  const match = text.match(/(\d{1,2})\/(\d{1,2})/);
  if (!match) return null;

  const day = Number(match[1]);
  const month = Number(match[2]);
  // guard the ranges explicitly: Date.UTC silently rolls 32/13 over into the
  // next month or year rather than producing an Invalid Date
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;

  const now = new Date();
  let candidate = new Date(Date.UTC(now.getUTCFullYear(), month - 1, day));
  if (candidate.getTime() < Date.now() - 86_400_000) {
    candidate = new Date(Date.UTC(now.getUTCFullYear() + 1, month - 1, day));
  }
  // a rolled-over date (e.g. 31/02) no longer matches what was parsed
  if (candidate.getUTCDate() !== day || candidate.getUTCMonth() !== month - 1) {
    return null;
  }
  return candidate;
}

/** Parses "0,86 €" / "1.234,56 €" / "16,6 €" style Portuguese price text into a number. */
function parsePortuguesePrice(text: string): number | null {
  const match = text.match(/([\d.]*\d,\d{1,2})/);
  if (!match) return null;
  const normalized = match[1].replace(/\./g, "").replace(",", ".");
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}
