import * as cheerio from "cheerio";
import { extractLdJsonBlocks, fetchPage } from "./http";
import { correctedSize, parseShownUnitPrice, pricedPerUnit, sizeFromUnitPrice } from "./page-size";
import { detached, finiteOrNull, PageReadError, schemaAvailability, sellablePrice, type ScrapeResult } from "./types";
import { sectionKey } from "../lib/store-sections";
import { productIdFromUrl } from "./crawl/product-id";

interface SchemaProduct {
  "@type"?: string;
  name?: string;
  brand?: { name?: string };
  offers?: { price?: string | number; availability?: string };
}

/**
 * Marked on a "gone" page that loaded at the product's own address instead of
 * sending us elsewhere. Continente sends a product it no longer sells to its
 * home page (assumption 2.6); a page that stays put but cannot be read may be a
 * protection page or a changed layout instead (1.13). Counted apart in the
 * nightly, to learn which kind "gone" really is before deciding (25 October
 * 2026); still read as gone for now.
 */
export const STAYED_ON_PRODUCT_PAGE = "[stayed on the product's address]";

export async function scrapeContinente(url: string): Promise<ScrapeResult> {
  const page = await fetchPage(url);
  try {
    return { ...parseContinentePage(page.html, url), finalUrl: page.url };
  } catch (error) {
    if (error instanceof PageReadError && productIdFromUrl(page.url) !== null && productIdFromUrl(page.url) === productIdFromUrl(url)) {
      // First, so it survives the 100-character cut the crawler keeps of a reason.
      throw new PageReadError(`${STAYED_ON_PRODUCT_PAGE} ${error.message}`);
    }
    throw error;
  }
}

/** Reading a page, apart from fetching it, so it can be checked on a saved one. */
export function parseContinentePage(html: string, url: string): ScrapeResult {
  const product = extractLdJsonBlocks(html).find(
    (block): block is SchemaProduct =>
      typeof block === "object" &&
      block !== null &&
      (block as SchemaProduct)["@type"] === "Product"
  );

  if (!product || product.offers?.price === undefined) {
    throw new PageReadError(`Continente: could not find product/price data at ${url}`);
  }

  const $ = cheerio.load(html);
  // The barcode rides on a nutritional-info URL in the page, and that URL is
  // HTML-escaped: "...?pid=4696048&amp;ean=8435250297955". So the character
  // before "ean=" is a semicolon, not an "&", and a plain /[?&]ean=/ misses
  // every one of them - measured, 0 of 124 products until this was allowed for.
  const eanMatch = html.match(/[?&](?:amp;)?ean=(\d+)/i);
  // 0 or unreadable: listed, not for sale now (sellablePrice, the rule at every store).
  const price = sellablePrice(Number(product.offers.price));
  // Out of stock: the page keeps a price and says "Indisponível" on its
  // add-to-cart button - 13 of 100 products opened at random on 31 October
  // 2026, the data and the button agreeing on all of them. The price is kept
  // and the product marked (the owner's rule, 1 November 2026); for one night,
  // 1 November, it was thrown away instead.
  const stock = schemaAvailability(price, product.offers.availability);

  // Scoped to the product's own price box: the page has exactly one, while
  // carousels of other products elsewhere carry their own per-kilo prices.
  const priceBox = $(".ct-pdp--prices").first();
  const headline = priceBox.find(".pwc-tile--price-primary").first().text();
  const secondary = priceBox.find(".pwc-tile--price-secondary").first().text();
  // No size label: work it out from the per-litre or per-kilo price shown
  // under the price, which wine and spirit pages carry instead.
  const size =
    correctedSize(
      product.name ?? "",
      parsePackageSize($(".ct-pdp--unit").first().text().trim()),
      pricedPerUnit(headline, price)
    ) ?? sizeFromUnitPrice(secondary, price);

  return {
    name: product.name ?? "",
    // an empty brand at Continente means no third-party brand is attached -
    // it's sold under their own fresh-food program, not literally unbranded
    brand: product.brand?.name || "Continente",
    price,
    ...stock,
    // detached: a capture from `html` would otherwise keep the whole 2 MB page
    // alive for as long as this row exists. See `detached` in types.ts.
    ean: eanMatch ? detached(eanMatch[1]) : null,
    categoryPath: parseCategoryPath(html),
    packageSize: size?.total ?? null,
    packageUnit: size?.unit ?? null,
    tinWeights: continenteTinWeights($(".ct-pdp--unit").first().text().trim()),
    pageCount: continentePageCount($(".ct-pdp--unit").first().text().trim()),
    ...parsePromotion(html, price),
    // Usually the line under the price; for goods sold by weight, the price
    // itself is per kilo ("2,49€/kg") and the line under it is per item.
    shownUnitPrice: pricedPerUnit(headline, price) ? parseShownUnitPrice(headline) : parseShownUnitPrice(secondary),
  };
}

/**
 * Continente is the only store that publishes the pre-promotion price. It sits
 * in the analytics dataLayer as `"discount":2.1,"pre_discount_price":5.99`, and
 * both keys are absent entirely when nothing is discounted.
 *
 * Two things to know: the JSON is HTML-escaped in the page source (`&quot;`, not
 * `"`), and the page also renders generic `promotion` / `promo-text` strings
 * whether or not there is a promotion - so only `pre_discount_price`
 * discriminates. Continente publishes no end date, hence `promoEndsAt: null`.
 */
function parsePromotion(html: string, price: number | null): Pick<
  ScrapeResult,
  "onPromotion" | "regularPrice" | "promoEndsAt"
> {
  const match = html
    .replace(/&quot;/g, '"')
    .match(/"pre_discount_price"\s*:\s*([\d.]+)/);
  const regularPrice = finiteOrNull(match ? Number(match[1]) : null);

  // a "regular" price at or below the sale price means the wrong number was
  // picked up, so treat it as no promotion rather than recording nonsense
  // ...and a product not for sale now is on no promotion
  if (price === null || regularPrice === null || regularPrice <= price) {
    return { onPromotion: false, regularPrice: null, promoEndsAt: null };
  }
  return { onPromotion: true, regularPrice, promoEndsAt: null };
}

/**
 * The category a product page claims for itself, from the analytics dataLayer:
 * `"item_category":"Frescos","item_category2":"Frutas","item_category3":"..."`.
 *
 * Joined with "/" to match exactly what the listing tiles produce, so rows built
 * from a product page and rows built from a grid are indistinguishable
 * downstream. The JSON is HTML-escaped in the page source, hence the unescape -
 * the same trap as the pre-discount price below.
 *
 * On 18 October 2026 Continente put one new top level, "Supermercado", in front
 * of every food shelf, and pages now name up to four levels:
 * "Supermercado/Laticínios e Ovos/Iogurtes e Outros Lácteos/Gregos". Reading
 * only three lost the most specific shelf, and the unknown top name made every
 * product look like a non-food one - the night's crawl kept almost nothing.
 * So all four levels are read and the leading "Supermercado" is dropped: the
 * path is then the one we already held for every section that only moved down
 * a level (Mercearia, Laticínios e Ovos, Congelados, Bebidas e Garrafeira).
 * The old "Frescos" level is gone; its shelves (Talho, Peixaria, ...) are top
 * sections now, listed in data/store-sections.ts.
 */
export function parseCategoryPath(html: string): string | null {
  const source = html.replace(/&quot;/g, '"');
  const parts: string[] = [];
  for (const key of ["item_category", "item_category2", "item_category3", "item_category4"]) {
    // `\\s`, not `\s`: inside a template string `\s` is just the letter "s",
    // which only ever worked because Continente writes no space after the colon.
    const match = source.match(new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`));
    if (match?.[1]) parts.push(decodeEntities(match[1]));
  }
  if (parts.length > 1 && sectionKey(parts[0]) === "supermercado") parts.shift();
  // detached for the same reason as `ean`, and it matters more here: this one
  // is cut from `source`, a SECOND full-size copy of the page.
  return parts.length > 0 ? detached(parts.join("/")) : null;
}

/** The dataLayer double-escapes accents (`Ma&ccedil;&atilde;`). */
function decodeEntities(text: string): string {
  return cheerio.load(`<i>${text}</i>`)("i").text();
}

/**
 * Parses Continente's "emb. X unit" label into a base-unit quantity.
 * "emb. 1 kg" → 1, "emb. 500 g" → 0.5, "emb. 1,5 L" → 1.5, "emb. 33 cl" → 0.33
 *
 * Multipacks are written "emb. 3 x 210 gr" and return the TOTAL across the
 * pack (0.63), because that is what the price buys. The original pattern had
 * no branch for the count and silently returned null on every multipack -
 * found on tomato pulp, which is sold as 3 x 210 g almost everywhere.
 *
 * The label can carry a second figure - "emb. 120 gr (peso escorrido 86 gr)"
 * - the drained weight. Tinned fish is compared by it (the owner's decision,
 * 31 October 2026), and Continente's own price per kilo is on it:
 * 1,49 EUR at 17,33 EUR/kg is 86 g, on all 7 tuna pages with both weights
 * opened that day. The same evening the owner made the drained weight the
 * rule for every tin where it is known, so it now wins whenever the label
 * gives it: all 7 other tins opened then did ("emb. 820 gr (peso escorrido
 * 520 gr)"), a multipack too ("emb. 3 x 150 gr (peso escorrido 3 x 140 gr)").
 * Continente's own per-kilo figure is on the drained weight for 6 of them;
 * not for peaches in syrup, which it prices on the full 840 g.
 */
/**
 * A tin's two weights from the same label, in kg: "emb. 820 gr (peso escorrido
 * 520 gr)" is 0.82 full and 0.52 drained; "emb. 3 x 150 gr (peso escorrido 3 x
 * 140 gr)" 0.45 and 0.42. Both null unless the label gives the drained one: a
 * lone "emb. 400 gr" does not say which it is (of 42 such Continente and Auchan
 * tins settled by a barcode on 10 November 2026, 9 were the drained weight).
 * Measured on the 405 tin pages read on 9 November: 251 give both, 28 the same
 * number twice ("125 gr (peso escorrido 125 gr)", sardines in tomato), 123 one.
 */
export function continenteTinWeights(text: string): { full: number | null; drained: number | null } {
  const none = { full: null, drained: null };
  const pack = text.match(/emb\.\s*(?:(\d+)\s*[x×]\s*)?([\d,]+)\s*(kg|gr|g)\b/i);
  const net = text.match(/peso escorri[dg]o\s*:?\s*(?:(\d+)\s*[x×]\s*)?([\d,]+)\s*(kg|gr|g)\b/i);
  if (!pack || !net) return none;
  const kg = (qty: string, unit: string) => Number(qty.replace(",", ".")) / (unit.toLowerCase() === "kg" ? 1 : 1000);
  const count = pack[1] ? Number(pack[1]) : 1;
  const full = count * kg(pack[2], pack[3]);
  const drained = (net[1] ? Number(net[1]) : count) * kg(net[2], net[3]);
  if (!(full > 0) || !(drained > 0) || drained > full * 1.001) return none;
  return { full: Number(full.toFixed(4)), drained: Number(drained.toFixed(4)) };
}

/**
 * The count a size label gives when it is a count, not a weight: "emb. 20 un"
 * (a box of 20 tea sachets), "emb. 2 x 10 un". Null for a weight, even one with
 * a count after it - "emb. 1,5 kg (1 un)" is one 1.5 kg dish (the owner's yes,
 * 29 November 2026; 9 of 9 count labels on pages opened that day read so).
 */
export function continentePageCount(text: string): number | null {
  const m = text.trim().match(/^emb\.\s*(?:(\d{1,3})\s*[x×]\s*)?(\d{1,3})\s*un\b/i);
  if (!m) return null;
  const count = (m[1] ? Number(m[1]) : 1) * Number(m[2]);
  return count >= 1 && count <= 500 ? count : null;
}

export function parsePackageSize(text: string): { total: number; unit: "kg" | "l" } | null {
  const match = text.match(/emb\.\s*(?:(\d+)\s*[x×]\s*)?([\d,]+)\s*(kg|g|l|ml|cl)/i);
  if (!match) return null;
  // With or without a colon: "(peso escorrido: 425 gr)" was read as no drained
  // weight at all (a mango tin, the AI trial of 9 November 2026).
  // "escorrigo" too: one Continente page spells it so ("Polvo e Pota com Molho
  // Tomate Continente", "emb. 120 gr (peso escorrigo 72 gr)", 9 November 2026).
  const drained = text.match(/peso escorri[dg]o\s*:?\s*(?:\d+\s*[x×]\s*)?([\d,]+)\s*(kg|g)/i);
  const [qtyText, unitText] = drained ? [drained[1], drained[2]] : [match[2], match[3]];

  const count = match[1] ? Number(match[1]) : 1;
  const qty = Number(qtyText.replace(",", "."));
  if (!Number.isFinite(qty) || !Number.isFinite(count)) return null;

  const total = count * qty;
  switch (unitText.toLowerCase()) {
    case "g":  return { total: total / 1000, unit: "kg" };
    case "ml": return { total: total / 1000, unit: "l" };
    case "cl": return { total: total / 100, unit: "l" };
    case "l":  return { total, unit: "l" };
    default:   return { total, unit: "kg" };
  }
}
