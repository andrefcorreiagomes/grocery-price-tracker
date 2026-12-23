import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { postToStore } from "./http";
import { correctedSize, parseShownUnitPrice, pricedPerUnit, sizeFromUnitPrice } from "./page-size";
import { continentePageCount, continenteTinWeights, parsePackageSize } from "./continente";
import { PageReadError, sellablePrice, type ScrapeResult } from "./types";

/**
 * Continente read through its official AI connection (an "MCP server") instead
 * of its website (the owner's decision, 14 December 2026).
 *
 * Why: since about 03:50 on 13 December 2026 Continente's website answers our
 * server with a Cloudflare "Just a moment..." page (status 403), robots.txt
 * included. The same day other comparison projects reported the same block,
 * while Continente invites AI assistants to this connection. It needs a
 * Continente account: the owner signed in once on his own computer
 * (src/scripts/continente-login.ts) and the key it saved is used here. The
 * password is never seen by any program of ours.
 *
 * What it gives, measured on 300 random products on 14 December 2026 (the
 * private notes, assumptions 8.88 and 8.89):
 *   - get_product: price, price per kilo or litre, the pack text in the
 *     website's own words ("emb. 540 gr (peso escorrido 400 gr)"), brand,
 *     promotion as a percentage, sold by weight or not. Price agreed with the
 *     website on 230 of 232 products it called available.
 *   - its "available" is NOT the shop's stock: it called 68 of 300 unavailable
 *     against 34 on the website, whatever delivery place the account was set
 *     to; and for those it shows the price BEFORE the promotion.
 *   - search_product (by name) agreed with the website on stock and promotion
 *     price on 4 of 5 checked. So a product get_product calls unavailable is
 *     looked up again by name, and the search decides its stock and price.
 *   - no barcode and no shelf: both are left unknown (undefined), so the ones
 *     we hold are kept (persist.ts writes nothing for an unknown field).
 *
 * Every message goes through postToStore (http.ts): the same wait between two
 * requests, the same counting and the same brakes as a page of the website.
 */

export const CONNECTION_URL = "https://mcp.continente.pt/mcp";
const ISSUER = "https://mcp.continente.pt";
const PROTOCOL = "2025-06-18";

/** The key saved by continente-login.ts; never in git. */
export function authFile(): string {
  return process.env.CONTINENTE_AUTH_FILE ?? path.resolve(".continente-auth.json");
}

/**
 * The connection refused the login and renewing it did not help: the owner
 * must sign in again (continente-login.ts on his computer, then the file is
 * copied to the server). Stops the Continente part of the run: asking again
 * would only be refused again.
 */
export class LoginExpiredError extends Error {
  constructor(detail: string) {
    super(`Continente's AI connection refused the login (${detail}) - sign in again with continente-login.ts`);
    this.name = "LoginExpiredError";
  }
}

/**
 * Set once the login is refused: every later product of the run then fails at
 * once, with no request (a refused login asked again is only refused again).
 */
let loginRefused: string | null = null;

/** Why the connection stopped this run, for the report; null when it did not. */
export function connectionStopped(): string | null {
  return loginRefused;
}

interface Auth {
  client_id: string;
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
  scope?: string;
}

function readAuth(): Auth {
  return JSON.parse(readFileSync(authFile(), "utf8")) as Auth;
}

/** Written whole or not at all, readable by the owner of the file only. */
function writeAuth(auth: Auth): void {
  const file = authFile();
  const temp = `${file}.tmp`;
  writeFileSync(temp, JSON.stringify(auth, null, 2), { mode: 0o600 });
  renameSync(temp, file);
}

async function accessToken(renew = false): Promise<string> {
  if (loginRefused) throw new LoginExpiredError("refused earlier in this run");
  try {
    return await freshToken(renew);
  } catch (error) {
    if (error instanceof LoginExpiredError) loginRefused = error.message;
    throw error;
  }
}

async function freshToken(renew: boolean): Promise<string> {
  const auth = readAuth();
  if (!renew && auth.expires_at > Date.now() + 120_000) return auth.access_token;
  if (!auth.refresh_token) throw new LoginExpiredError("the key expired and there is no renewal code");
  const res = await postToStore(
    `${ISSUER}/oauth/token`,
    { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: auth.refresh_token,
      client_id: auth.client_id,
      resource: CONNECTION_URL,
    }).toString()
  );
  let body: { access_token?: string; refresh_token?: string; expires_in?: number } = {};
  try {
    body = JSON.parse(res.body);
  } catch {
    // an unreadable answer is a refusal like any other
  }
  if (!res.ok || !body.access_token) throw new LoginExpiredError(`renewal answered ${res.status}`);
  writeAuth({
    ...auth,
    access_token: body.access_token,
    refresh_token: body.refresh_token ?? auth.refresh_token,
    expires_at: Date.now() + (body.expires_in ?? 3600) * 1000,
  });
  return body.access_token;
}

let session: string | null = null;
let nextId = 1;

/** The reply to one message, read from plain JSON or from a one-event stream. */
export function replyOf(text: string, contentType: string, id: number): { result?: unknown; error?: { message?: string } } | null {
  if (contentType.includes("text/event-stream")) {
    let found = null;
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try {
        const msg = JSON.parse(line.slice(5));
        if (msg?.id === id) found = msg;
      } catch {
        // a partial line
      }
    }
    return found;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function send(message: Record<string, unknown>, retried = false): Promise<unknown> {
  const token = await accessToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL,
    ...(session ? { "Mcp-Session-Id": session } : {}),
  };
  const res = await postToStore(CONNECTION_URL, headers, JSON.stringify(message));
  if (res.status === 401) {
    if (retried) {
      const refused = new LoginExpiredError("401 after renewing");
      loginRefused = refused.message;
      throw refused;
    }
    await accessToken(true);
    return send(message, true);
  }
  // A session the server has forgotten: start a new one, once.
  if ((res.status === 404 || res.status === 400) && session && !retried && message.method !== "initialize") {
    session = null;
    await start();
    return send(message, true);
  }
  if (!res.ok) throw new Error(`Continente's AI connection answered ${res.status}`);
  const sid = res.headers["mcp-session-id"];
  if (typeof sid === "string") session = sid;
  if (!("id" in message)) return null;
  const contentType = String(res.headers["content-type"] ?? "");
  const reply = replyOf(res.body, contentType, message.id as number);
  if (!reply) throw new Error("Continente's AI connection sent no readable reply");
  if (reply.error) throw new Error(`Continente's AI connection: ${String(reply.error.message ?? "error").slice(0, 120)}`);
  return reply.result;
}

/**
 * Whether this run has greeted the connection. It gives no session id (it
 * keeps nothing between requests, 14 December 2026), so "no session" cannot
 * mean "not greeted": with that test the greeting's two requests went before
 * every product, three requests where one does.
 */
let started = false;

async function start(): Promise<void> {
  session = null;
  started = true;
  await send({
    jsonrpc: "2.0",
    id: nextId++,
    method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "Poupa Facil", version: "1.0" } },
  });
  await send({ jsonrpc: "2.0", method: "notifications/initialized" });
}

/** One tool of the connection, its answer as data. Read-only tools only are ever named here. */
export async function callTool(name: "get_product" | "search_product" | "list_categories", args: Record<string, unknown>): Promise<unknown> {
  if (!started) await start();
  const result = (await send({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } })) as {
    structuredContent?: unknown;
    content?: { text?: string }[];
    isError?: boolean;
  } | null;
  const text = result?.content?.[0]?.text ?? "";
  if (result?.isError) throw new Error(`Continente's AI connection, ${name}: ${text.slice(0, 120)}`);
  if (result?.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Continente's AI connection, ${name}: unreadable answer`);
  }
}

/** What get_product says about one product (the fields we use). */
export interface ConnectionProduct {
  sku: string;
  name: string;
  brand?: string | null;
  priceEur: number;
  unitPrice?: string | null;
  packageDetails?: string | null;
  available?: boolean;
  discountPercentage?: number | null;
  soldByWeight?: boolean;
  unitOfMeasure?: string | null;
}

/** One line of search_product's answer. */
export interface ConnectionHit {
  sku: string;
  name: string;
  priceEur: number;
  available?: boolean;
}

const cents = (v: number) => Math.round(v * 100) / 100;

/** What we held for a product before tonight: its price and promotion, and its size. */
export interface HeldPrice {
  price: number | null;
  regularPrice: number | null;
  onPromotion: boolean | null;
  packageSize?: number | null;
  unit?: string | null;
}

type Size = { total: number; unit: string };

/**
 * A package line as the website wrote it. The connection writes the container
 * too - "garrafa 75 cl", "lata 33 cl", "frasco 250 gr", "pack 6 x 33 cl" -
 * where the website wrote "emb. ...", the only form the line reader knows.
 * Unread, those sizes were worked out from the price per litre instead, wrong
 * when one of the two is a promotion's: a 75 cl wine became 1.88 l (16
 * December 2026, assumption 8.104). Pure.
 */
export function asPackLine(label: string): string {
  return /^emb\b/i.test(label) ? label : label.replace(/^[^\d]*?(?=\d)/, "emb. ");
}

/**
 * The size to record, from what the connection says and what we held. Pure.
 *
 *   line       the size its package line gives
 *   fromPrice  the size worked out from its price per kilo or litre
 *   held       the size we held
 *   shown      its price per kilo or litre; prices: its prices tonight
 *
 * A size AGREES when size x price per kilo is one of tonight's prices, within
 * 3%. Continente's two figures do not always agree with each other: its
 * package line is sometimes another product's (a 478 g pizza and a 350 g
 * cheese both "emb. 6 x 30 gr"), and its price per litre is sometimes stale (a
 * 2.29 EUR 75 cl wine at "2,25EUR/lt"). So, in order:
 *   - nothing held: the line, else the price per kilo;
 *   - the line says what we hold: no change;
 *   - the line agrees: the line;
 *   - what we hold agrees: kept;
 *   - the line, even disagreeing: a package line outranks a division;
 *   - no line, and what we hold is off by a factor of 2 or more in the same
 *     unit: the price per kilo corrects a gross error (vanilla pods held at
 *     903 g for 4.49 EUR at 496.67 EUR/kg are 9 g), but does not refine a
 *     near one (a Knorr seasoning held at 52 g stays, though a stale
 *     20 EUR/kg would make it 79.5 g);
 *   - otherwise what we hold - never erased because tonight says less (tea
 *     held as 20 bags is not turned into 34 g, and back, every night).
 */
export function chooseSize(
  line: Size | null,
  fromPrice: Size | null,
  held: Size | null,
  shown: { value: number; unit: string } | null,
  prices: (number | null | undefined)[]
): Size | null {
  if (!held) return line ?? fromPrice;
  const agrees = (s: Size) =>
    shown !== null &&
    s.unit === shown.unit &&
    prices.some((q) => typeof q === "number" && q > 0 && Math.abs(s.total * shown.value - q) / q <= 0.03);
  if (line && line.unit === held.unit && Math.abs(line.total - held.total) <= 0.03 * held.total) return held;
  if (line && agrees(line)) return line;
  if (agrees(held)) return held;
  if (line) return line;
  if (fromPrice && fromPrice.unit === held.unit && Math.max(fromPrice.total / held.total, held.total / fromPrice.total) >= 2) return fromPrice;
  return held;
}

/**
 * A promotion, and the price before it, for a product get_product calls
 * available. Its "discountPercentage" cannot give the old price: measured on
 * 14 December 2026 it disagreed with the website's discount on most products
 * (Sumol 2.89 € from 4.05 €, 29% off, shown as "25%"), it also marks multi-buy
 * offers that leave the shelf price unchanged (a wine at "60%") and card-only
 * discounts (a cheese at "15%" at its usual price). So only our own record
 * decides, as the website's crossed-out price would have:
 *   - a promotion we held, still cheaper than its regular price: it goes on;
 *   - no promotion held, and the price fell: one started, from the old price;
 *   - otherwise (the price did not fall): no shelf promotion.
 * Assumption 8.90 in the private notes. Pure.
 */
export function promotionFor(price: number, discount: number | null, held: HeldPrice | null | undefined): { onPromotion: boolean; regularPrice: number | null } {
  const none = { onPromotion: false, regularPrice: null };
  if (!discount || !held) return none;
  if (held.onPromotion && held.regularPrice !== null && held.regularPrice > price + 0.005) return { onPromotion: true, regularPrice: held.regularPrice };
  if (!held.onPromotion && held.price !== null && held.price > price + 0.005) return { onPromotion: true, regularPrice: held.price };
  return none;
}

/**
 * The connection could not tell tonight: get_product calls the product
 * unavailable, and its search did not list it, so neither its stock nor a
 * trustworthy price is known (get_product then shows the price before any
 * promotion). Read as "could not tell" (failedPageVerdict): the product keeps
 * everything stored and is asked again the next night.
 */
export class ConnectionUnsureError extends Error {
  constructor(sku: string) {
    super(`Continente's AI connection: product ${sku} unavailable and not found by its search - could not tell`);
    this.name = "ConnectionUnsureError";
  }
}

/**
 * The connection calls the product available but gives no price a shopper
 * could pay. On the night of 18 December 2026 this happened to 11 products,
 * and all 11 had a normal price when asked again that afternoon: the answer was
 * incomplete, not the product out of stock (assumption 8.108). Read as "could
 * not tell" (failedPageVerdict): everything stored is kept.
 */
export class ConnectionNoPriceError extends Error {
  constructor(sku: string) {
    super(`Continente's AI connection: product ${sku} available but without a price - could not tell`);
    this.name = "ConnectionNoPriceError";
  }
}

/**
 * A product record, the same shape the website reader gives, from the
 * connection's answers. Pure, for the checks.
 *
 *   p      get_product's answer
 *   hit    search_product's line for the same product, asked only when
 *          get_product calls it unavailable; null when the search did not list
 *          it (could not tell: ConnectionUnsureError)
 *   held   what we held before tonight (promotionFor)
 */
export function productFromConnection(p: ConnectionProduct, hit: ConnectionHit | null | undefined, held?: HeldPrice | null): ScrapeResult {
  const discount = p.discountPercentage && p.discountPercentage > 0 ? p.discountPercentage : null;
  let price: number | null;
  let availability: ScrapeResult["availability"];
  let availabilitySign: string;
  let promotion: { onPromotion: boolean; regularPrice: number | null };

  if (p.available === true) {
    price = sellablePrice(p.priceEur);
    if (price === null) throw new ConnectionNoPriceError(p.sku);
    availability = "for_sale";
    availabilitySign = "connection: available";
    promotion = promotionFor(price, discount, held);
  } else if (hit) {
    // get_product's "unavailable" is not the shop's stock; the search's is,
    // and so is its price (the promotion price, as on the website).
    price = sellablePrice(hit.priceEur);
    if (price === null && hit.available) throw new ConnectionNoPriceError(p.sku);
    availability = hit.available ? "for_sale" : "not_for_sale";
    availabilitySign = `connection: search says ${hit.available ? "available" : "unavailable"}`;
    // For these, get_product shows sometimes the price before the promotion
    // (Knorr puré 1.99 €, the search 1.29 €) and sometimes the promotion price
    // itself (Koka noodles 1.19 € at "25%", the website 1.19 € from 1.67 €;
    // both 14 December 2026). A higher price is the old one; an equal one
    // leaves the promotion to our record, as for an available product.
    if (price === null) {
      // Out of stock and no price shown tonight: the price we held stays.
      price = held?.price ?? null;
      const goesOn = held?.onPromotion === true && held.regularPrice !== null;
      promotion = { onPromotion: goesOn, regularPrice: goesOn ? held.regularPrice : null };
    } else if (p.priceEur > price + 0.005) promotion = { onPromotion: true, regularPrice: cents(p.priceEur) };
    else promotion = promotionFor(price, discount, held);
  } else {
    throw new ConnectionUnsureError(p.sku);
  }

  const label = (p.packageDetails ?? "").trim();
  // Priced per kilo (or litre) only when the connection's unit of measure says
  // so: its price is then what the website shows as "2,59€/kg", and its "unit
  // price" is per piece. "soldByWeight" alone is not enough - fresh pasta at
  // 2.49 € for 250 g carries it with the unit "un" (14 December 2026).
  const measure = (p.unitOfMeasure ?? "").toLowerCase();
  const unit = measure === "kg" ? "kg" : measure === "l" || measure === "lt" ? "l" : null;
  const headline = unit && price !== null ? `${price.toFixed(2).replace(".", ",")}€/${unit}` : "";
  const perUnit = pricedPerUnit(headline, price);
  const line = correctedSize(p.name, parsePackageSize(label) ?? parsePackageSize(asPackLine(label)), perUnit);
  // A price per litre equal to the price says "1 litre" by coincidence of
  // Continente's figures, not by measure, unless it is sold by weight: about
  // 30 whiskies and gins came out at "1 l" that way on 15 December 2026.
  const shownPer = parseShownUnitPrice(p.unitPrice ?? "");
  const sameAsPrice = shownPer !== null && price !== null && Math.abs(shownPer.value - price) < 0.005 && p.soldByWeight !== true;
  const fromPrice = sameAsPrice ? null : sizeFromUnitPrice(p.unitPrice ?? "", price);
  const heldSize = held?.packageSize && (held.unit === "kg" || held.unit === "l") ? { total: held.packageSize, unit: held.unit } : null;
  const shown = perUnit ? { value: price as number, unit: perUnit } : shownPer && shownPer.unit !== "un" ? shownPer : null;
  // A count we hold ("20 un" of tea bags) is left as it is: a null size is
  // never written over one (persist.ts), where a weight worked out from the
  // price per kilo would flip it every night.
  const heldCount = !!held?.packageSize && held.unit === "un";
  const size = heldCount ? null : (chooseSize(line, fromPrice, heldSize, shown, [price, p.priceEur, held?.price]) as { total: number; unit: "kg" | "l" } | null);

  return {
    name: p.name,
    brand: p.brand || "Continente",
    price,
    availability,
    availabilitySign,
    ean: undefined,
    categoryPath: null,
    packageSize: size?.total ?? null,
    packageUnit: size?.unit ?? null,
    tinWeights: continenteTinWeights(label),
    pageCount: continentePageCount(label),
    onPromotion: promotion.onPromotion,
    regularPrice: promotion.regularPrice,
    promoEndsAt: null,
    shownUnitPrice: perUnit ? parseShownUnitPrice(headline) : parseShownUnitPrice(p.unitPrice ?? ""),
  };
}

/** A document the connection publishes (resources/read), as text. */
async function readResource(uri: string): Promise<string> {
  if (!started) await start();
  const result = (await send({ jsonrpc: "2.0", id: nextId++, method: "resources/read", params: { uri } })) as {
    contents?: { text?: string }[];
  } | null;
  const text = (result?.contents ?? []).map((c) => c.text ?? "").join("\n");
  if (!text) throw new Error(`Continente's AI connection sent nothing for ${uri}`);
  return text;
}

/** One shelf of Continente's catalogue tree, as the connection publishes it. */
export interface Shelf {
  id: string;
  name: string;
  children: Shelf[];
}

/**
 * The shelf tree from the connection's "categories" document, one line per
 * shelf, two spaces of indent per level:
 *
 *   - Supermercado (id: supermercado)
 *     - Mercearia (id: mercearias)
 *       - Atum (id: mercearias-conservas-atum)
 *
 * Pure, for the checks. Lines that are not shelves are skipped.
 */
export function parseShelfTree(markdown: string): Shelf[] {
  const roots: Shelf[] = [];
  const stack: { depth: number; shelf: Shelf }[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const m = line.match(/^( *)- (.+?) \(id: ([^)]+)\)\s*$/);
    if (!m) continue;
    const depth = m[1].length / 2;
    const shelf: Shelf = { id: m[3], name: m[2].trim(), children: [] };
    while (stack.length > 0 && stack[stack.length - 1].depth >= depth) stack.pop();
    if (stack.length === 0) roots.push(shelf);
    else stack[stack.length - 1].shelf.children.push(shelf);
    stack.push({ depth, shelf });
  }
  return roots;
}

let tree: Shelf[] | null = null;

/** The shelf tree, read once per run (one request). */
async function shelfTree(): Promise<Shelf[]> {
  if (!tree) tree = parseShelfTree(await readResource("continente://catalog/categories"));
  return tree;
}

/** Whether a search for the product's name, within one shelf, lists it. One request. */
async function listedIn(sku: string, query: string, category: string): Promise<boolean> {
  const found = (await callTool("search_product", { query, category, limit: 20 })) as { results?: ConnectionHit[] };
  return (found?.results ?? []).some((r) => r.sku === sku);
}

/** Shelf levels kept, as the website's own paths had ("Mercearia/Conservas/Atum"). */
const SHELF_DEPTH = 3;

/**
 * Where a product sits, for a product we hold no shelf for - a new one. The
 * connection names no shelf, and the shelf is what decides whether a product
 * is food (store-sections.ts), so it is found by searching for the product's
 * own name one shelf at a time:
 *
 *   1. within "Supermercado": one search. Not listed there, each of the other
 *      top shelves (Animais, Beleza, Bebé, Casa e Jardim, Cultura e Lazer) is
 *      tried, and the first that lists it is the answer - not food;
 *   2. listed there: each shelf below it, then each below that, three levels
 *      deep, as the website's paths were. About 10 to 20 searches.
 *
 * Null when no search lists it: could not tell, asked again another night.
 *
 * `known`: the shelf an earlier look recorded, for a product asked about again
 * (a "not food" or "gone" one, after 7, 30 or 90 days). It is searched first,
 * and one search settles a product that is still there. Without it every
 * re-check paid the whole search again, about 15 requests each (17 December
 * 2026: about 3,370 extra requests for 219 products), and some 80,000 verdicts
 * come due in January 2027.
 */
async function shelfViaConnection(sku: string, name: string, known?: string | null, guess?: string | null): Promise<string | null> {
  const query = name.trim().slice(0, 80);
  if (query.length < 2) return null;
  return findShelf(await shelfTree(), (shelf) => listedIn(sku, query, shelf), known, guess);
}

/**
 * Where the lower levels of a recorded shelf sit now, when Continente has
 * renamed its top one: "Beleza e Higiene/Cabelo/Champôs", recorded on 3 October
 * 2026, is "Higiene e Cuidado Pessoal/Cabelo/Champôs" since the 18th. The
 * places keeping the most of its levels, at most three; each with its path of
 * shelves from the top. Pure.
 */
export function shelvesNamedLike(roots: Shelf[], names: string[]): Shelf[][] {
  let best = 0;
  let found: Shelf[][] = [];
  const visit = (trail: Shelf[]) => {
    const shelf = trail[trail.length - 1];
    const from = names.indexOf(shelf.name, 1);
    if (from > 0 && trail.length > 1) {
      const path = [...trail];
      let kept = 1;
      for (let next = path[path.length - 1].children.find((c) => c.name === names[from + kept]); next; next = next.children.find((c) => c.name === names[from + kept])) {
        path.push(next);
        kept++;
      }
      if (kept > best) [best, found] = [kept, []];
      if (kept === best) found.push(path);
    }
    for (const child of shelf.children) visit([...trail, child]);
  };
  for (const root of roots) visit([root]);
  return found.slice(0, 3);
}

/**
 * The search of shelfViaConnection; `ask` says whether one shelf lists the
 * product. `guess`: with no recorded shelf, where similar products sit
 * (crawl/likely-shelf.ts), tried first. Unlike a recorded shelf it is never
 * returned beyond what a search listed.
 */
export async function findShelf(
  roots: Shelf[],
  ask: (shelfId: string) => Promise<boolean>,
  known?: string | null,
  guess?: string | null
): Promise<string | null> {
  // Each shelf is asked about once.
  const answers = new Map<string, boolean>();
  const listed = async (id: string): Promise<boolean> => {
    const before = answers.get(id);
    if (before !== undefined) return before;
    const now = await ask(id);
    answers.set(id, now);
    return now;
  };
  const market = roots.find((r) => r.id === "supermercado");
  /** From `path`, down through `level`, as deep as a search lists it. */
  const descend = async (path: string[], level: Shelf[]): Promise<string> => {
    while (level.length > 0 && path.length < SHELF_DEPTH) {
      let found: Shelf | null = null;
      for (const shelf of level) {
        if (await listed(shelf.id)) {
          found = shelf;
          break;
        }
      }
      if (!found) break;
      path.push(found.name);
      level = found.children;
    }
    return path.join("/");
  };

  if (known) {
    const names = known.split("/");
    // Outside "Supermercado" the top shelf decides ("Cultura e Lazer/Livros"):
    // still there, the recorded shelf stands, finer than the search would give.
    const root = roots.find((r) => r !== market && r.name === names[0]);
    if (root) {
      if (await listed(root.id)) return known;
    } else if (market) {
      const path: string[] = [];
      let at: Shelf | undefined;
      for (const name of names) {
        const next: Shelf | undefined = (at ?? market).children.find((c) => c.name === name);
        if (!next) break;
        at = next;
        path.push(name);
      }
      // The tree may no longer hold the lowest levels: go on down from where it does.
      if (at && (await listed(at.id))) return descend(path, at.children);
      // Its top level is gone: a test of 12 re-checks on 23 December 2026 took
      // 2 requests for a shelf still there and 16 to 19 for four of these.
      if (!at) {
        for (const trail of shelvesNamedLike(roots, names)) {
          const last = trail[trail.length - 1];
          if (!(await listed(last.id))) continue;
          const kept = trail.map((s) => s.name);
          return trail[0] === market ? descend(kept.slice(1), last.children) : kept.join("/");
        }
      }
    }
  }

  if (!known && guess) {
    const names = guess.split("/");
    const root = roots.find((r) => r !== market && r.name === names[0]);
    if (root) {
      if (await listed(root.id)) return root.name;
    } else if (market) {
      const trail: Shelf[] = [];
      for (const name of names) {
        const next: Shelf | undefined = (trail[trail.length - 1] ?? market).children.find((c) => c.name === name);
        if (!next) break;
        trail.push(next);
      }
      // The guessed shelf, then the ones above it: similar products are often a shelf apart.
      for (; trail.length > 0; trail.pop()) {
        const at = trail[trail.length - 1];
        if (await listed(at.id)) return descend(trail.map((s) => s.name), at.children);
      }
    }
  }

  if (market && (await listed(market.id))) return (await descend([], market.children)) || null;
  for (const root of roots) {
    if (root !== market && (await listed(root.id))) return root.name;
  }
  return null;
}

/**
 * Out of stock, for a product the connection calls unavailable that its
 * search does not list. Measured on 15 December 2026: of 1,645 such products
 * that Continente's sitemap left out too, the website's last reading had 1,644
 * out of stock, its page still showing a price - so they are out of stock,
 * not gone, and keep the price and promotion we held (never discard what the
 * store showed). With nothing held, the connection's own price stands.
 *
 * From 16 December 2026 the same whether or not the sitemap lists it: where
 * the search did list a product get_product called unavailable, it agreed
 * "unavailable" for 550 of 552 (assumption 8.105). Before, the 566 still in
 * the sitemap were "could not tell", kept showing their last website price as
 * in stock, and 190 of them sat in comparisons on the site. Pure.
 */
export function outOfStockFromConnection(p: ConnectionProduct, held: HeldPrice | null | undefined, listed?: boolean): ScrapeResult {
  // The size from the connection's own price and price per kilo, which agree
  // with each other; the price we held may not (a bottle at 29.99 € beside
  // "42,65€/lt" read as 0.703 l instead of 75 cl).
  const base = productFromConnection(p, { sku: p.sku, name: p.name, priceEur: p.priceEur, available: false }, held);
  return {
    ...base,
    price: held?.price ?? base.price,
    availability: "not_for_sale",
    availabilitySign:
      listed === false
        ? "connection: unavailable, not in its search nor in Continente's sitemap"
        : "connection: unavailable, not in its search",
    onPromotion: held?.onPromotion === true && held.regularPrice !== null,
    regularPrice: held?.onPromotion === true ? held.regularPrice : null,
  };
}

/** What the nightly knows about a product before asking for it. */
export interface ConnectionTarget {
  storeProductId: string;
  name?: string | null;
  held?: HeldPrice | null;
  /** the shelf we hold; none means a new product, whose shelf is looked for */
  categoryPath?: string | null;
  /** the shelf an earlier look recorded, searched first (shelfViaConnection); never used as the answer unsearched */
  knownShelf?: string | null;
  /** with no recorded shelf, where similar products sit, tried first (crawl/likely-shelf.ts) */
  guessedShelf?: string | null;
  /**
   * Whether tonight's published sitemap list names it; undefined when there
   * is no list we trust tonight.
   */
  listed?: boolean;
}

/**
 * One product, read through the connection: get_product, and for a product it
 * calls unavailable, search_product by its name (one more request, about one
 * product in four).
 *
 * Gone - a dead night, three in a row delist it, as a website page sending us
 * to the home page did: the connection does not know the number.
 *
 * Unavailable and not listed by its search: out of stock, keeping the price
 * we held (outOfStockFromConnection), whether or not the sitemap lists it.
 *
 * Available but without a price: asked once more, and if the price is still
 * missing, "could not tell" (ConnectionNoPriceError).
 *
 * For a product we hold no shelf for, the shelf is then looked for
 * (shelfViaConnection).
 */
export async function scrapeViaConnection(target: ConnectionTarget): Promise<ScrapeResult> {
  const answer = (await callTool("get_product", { productId: target.storeProductId })) as { found?: boolean; product?: ConnectionProduct };
  if (!answer?.found || !answer.product) throw new PageReadError(`Continente's AI connection does not know product ${target.storeProductId}`);
  let p = answer.product;
  if (p.available === true && sellablePrice(p.priceEur) === null) {
    const again = (await callTool("get_product", { productId: target.storeProductId })) as { found?: boolean; product?: ConnectionProduct };
    if (again?.found && again.product) p = again.product;
  }
  let hit: ConnectionHit | null | undefined = undefined;
  if (p.available !== true) {
    const query = (p.name || target.name || "").trim().slice(0, 80);
    if (query.length >= 2) {
      const found = (await callTool("search_product", { query, limit: 20 })) as { results?: ConnectionHit[] };
      hit = (found?.results ?? []).find((r) => r.sku === target.storeProductId) ?? null;
    } else hit = null;
  }
  let product: ScrapeResult;
  try {
    product = productFromConnection(p, hit, target.held);
  } catch (error) {
    if (!(error instanceof ConnectionUnsureError)) throw error;
    product = outOfStockFromConnection(p, target.held, target.listed);
  }
  // Its shelf is looked for by searching its name, which can only work for a
  // product the search lists: an available one, or one it found above.
  if (!target.categoryPath && (p.available === true || hit)) {
    product = { ...product, categoryPath: await shelfViaConnection(target.storeProductId, p.name, target.knownShelf, target.guessedShelf) };
  }
  return product;
}
