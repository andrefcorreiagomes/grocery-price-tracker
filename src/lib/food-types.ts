import { CUT_WORDS, FOOD_TYPES, type FoodType } from "../../data/food-types";
import {
  CHOCOLATES_SHELF,
  COATED,
  COOKED,
  GENERIC_MIX,
  MIX_WORDS,
  NAME_STOPWORDS,
  NOT_PREPARED_SHELF,
  NOT_SNACK_SHELF,
  OPEN_SHELF,
  OPEN_SHELF_UNLESS_CHOCOLATES,
  PREPARED_SHELF,
  SAUCE_WORD,
  SCAN_STOPS,
  SNACK_NAME,
  SNACK_SHELF,
} from "../../data/classifier-words";
import { CATEGORIES } from "../../data/food-tree";
import { isFoodSection } from "./store-sections";
import { HOUSE_LABELS } from "./candidates";
import { foldPlural, normalizeName, stripAccents } from "./text";
import { parseSize } from "./sizes";

/**
 * Deciding what KIND of food a product is, so "where are potatoes cheapest" has
 * an answer.
 *
 * Store categories cannot answer it - all three chains file potatoes on a shelf
 * that also holds sweet potatoes, onions and garlic - and the product name can,
 * because the head noun of a Portuguese grocery name is almost always the food:
 * "Batata Vermelha Continente", "BATATA BRANCA LAVADA KG".
 *
 * Pure and I/O-free, like matching.ts and candidates.ts, so the judgement calls
 * are testable without a database.
 */

// The word lists are data, beside the kinds (data/classifier-words.ts).
const STOPWORDS = new Set(NAME_STOPWORDS);
const CUT_SET = new Set(CUT_WORDS);
const SCAN_STOP_SET = new Set(SCAN_STOPS);
const MIX_SET = new Set(MIX_WORDS);
const GENERIC_MIX_SET = new Set(GENERIC_MIX);

/**
 * What a cut word may still lead to on a prepared-food shelf: the cold cuts and
 * ready meals themselves - the "Charcutaria" and "Refeições prontas" categories
 * of the food tree. "Cubos de Fiambre" is fiambre; "Feijoada de Cogumelos" on a
 * ready-meals shelf is not mushrooms.
 */
const PREPARED_KINDS = new Set(
  CATEGORIES.filter((c) => c.id === "charcutaria" || c.id === "refeicoes").flatMap((c) => c.kinds)
);

/** Head word to the type that claims it. Several types can share a head. */
const BY_HEAD = new Map<string, FoodType[]>();
for (const type of FOOD_TYPES) {
  for (const head of type.heads) {
    const bucket = BY_HEAD.get(head);
    if (bucket) bucket.push(type);
    else BY_HEAD.set(head, [type]);
  }
}

export const FOOD_TYPE_BY_ID = new Map(FOOD_TYPES.map((t) => [t.id, t]));

/**
 * Is this product in a food section of its store? Decided by
 * data/store-sections.ts; re-exported so existing imports keep working.
 */
export { isFoodSection };

/** The name's meaningful tokens, chain labels stripped, plurals folded. */
export function nameTokensForType(name: string, store: string): string[] {
  let normalized = normalizeName(name);
  for (const label of HOUSE_LABELS[store] ?? []) {
    normalized = normalized.split(label).join(" ");
  }
  return normalized
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t))
    .map(foldPlural);
}

/**
 * First type claiming `head` whose require/exclude rules accept `name`.
 *
 * The rules read the NAME only, even when a shelf is deciding. Letting the
 * shelf's words count as evidence was tried: "aromas, fermento e corantes"
 * then satisfied fermento's own require, and filed every vanilla essence and
 * food colouring on that shelf as baking powder.
 */
function resolve(head: string, name: string, fromShelf = false): FoodType | null {
  const candidates = BY_HEAD.get(head);
  if (!candidates) return null;
  for (const type of candidates) {
    // A shelf may not decide a kind that must say so in its own name.
    if (fromShelf && type.nameOnly) continue;
    if (type.require && !type.require.test(name)) continue;
    if (type.exclude && type.exclude.test(name)) continue;
    return type;
  }
  return null;
}

/**
 * Does this shelf name an open set ("and others")? The rules and the one
 * exception, a chocolates shelf, are in data/classifier-words.ts. Until
 * 22 October 2026 the first list was written twice here, once inside the other.
 */
function isOpenShelf(segment: string): boolean {
  const s = stripAccents(segment).toLowerCase();
  if (OPEN_SHELF.test(s)) return true;
  if (CHOCOLATES_SHELF.test(s)) return false;
  return OPEN_SHELF_UNLESS_CHOCOLATES.test(s);
}

/** Words of a category path, accent-free and split on punctuation and hyphens. */
function categoryTokens(segment: string): string[] {
  return stripAccents(segment)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t))
    .map(foldPlural);
}

/**
 * What kind of food is this? Returns a FoodType id, or null when nothing is
 * recognised - which is a large slice of the catalogue, and must stay honest
 * rather than be forced into a bucket.
 *
 * A chain of three attempts, most trustworthy first:
 *
 *   1. the HEAD NOUN is a food type       "Queijo Fresco de Vaca"  -> queijo
 *   2. a LATER WORD of the name is        "Peito de Frango"        -> frango
 *                                         "Miolo de Amêndoa"       -> amendoa
 *                                         "Quinta do Carmo ... Vinho Branco"
 *                                                                  -> vinho
 *   3. the CATEGORY PATH says so          "Cápsulas Dolce Gusto"   -> cafe
 *                                         (filed under .../Café em Cápsulas)
 *
 * Step 1 must come first, and that is the whole reason this is ordered rather
 * than a single scan. Measured over 10,076 meat and fish products, 144 head
 * words are followed by an animal - but the commonest are `queijo` (152, "Queijo
 * Fresco de Vaca"), `fiambre`, `salsicha`, `arroz` and `pizza`, all genuine food
 * types that merely NAME an animal. Scanning first would file cheese as beef.
 *
 * Step 2 subsumes the cut-word problem without needing a list of cuts: the head
 * of "Peito de Frango" is not a food type, so the scan continues to `frango`. It
 * also rescues the two cases a cut list would never have covered - nut kernels
 * ("Miolo de Noz") and wine estates ("Herdade dos Grous ... Vinho Rosé").
 *
 * Each candidate is still tested against its own require/exclude rules, which is
 * what stops "Puré de Batata" being scanned into `batata`.
 */
export function classifyFoodType(
  name: string,
  store: string,
  categoryPath: string | null
): string | null {
  return explainFoodType(name, store, categoryPath).id;
}

/**
 * Which of the three steps decided - the head noun, a word read past a cut, or
 * the shelf - or why nothing did. The same decision as classifyFoodType; the
 * step is what a certainty score starts from, since the three are not equally
 * trustworthy.
 */
export type FoodTypeStep = "head" | "cut" | "shelf";
export type FoodTypeExplanation =
  | { id: string; step: FoodTypeStep }
  | { id: null; step: null; why: "not a food section" | "shelf names several foods" | "open shelf" | "a mix of several foods" | "prepared or cooked" | "vegetables for soup" | "a donation voucher" | "a hamper" | "nothing recognised" };

/**
 * A voucher for the Banco Alimentar contra a Fome (food bank): the shopper pays
 * and the food goes to the food bank. Auchan sells them as "ATUM VALE BANCO
 * ALIMENTAR", brand "VALE SOLIDARIO" - 7 on 29 November 2026, among them the
 * cheapest tinned tuna and tinned sausages (its page opened that day; the
 * owner's yes, 30 November 2026; the private notes' assumption 8.74).
 */
const DONATION_VOUCHER = /\bbanco alimentar\b|\bvales? solidarios?\b/;

/** A hamper holds many foods: five of Auchan's were filed as chocolate (assumption 4.30, 24 December 2026). */
const HAMPER = /^cabaz\b/;

/**
 * A cooked dish named after its main food is a ready meal, not that food:
 * "Camarão com Legumes e Arroz Integral Cozinha Continente" was shown as
 * Continente's whole prawns, and Auchan's "FEIJÃO PRETO NOBRE À BRASILEIRA" as
 * its dry black beans (assumption 6.1, 24 December 2026). Read from the
 * chains' ready-meal shelves, and only for the plain foods below: a soup, a
 * pizza, a quiche or a salad on those shelves keeps its own kind. Not the
 * plain things those shelves also hold: rice "pronto a comer", instant
 * noodles, stuffed dry pasta, vegetables "ao natural", minced meat.
 */
const READY_DISH_SHELF =
  /cozinha continente(\/|$)|gastronomia\/refeicoes-prontas|refeicoes-pre-preparadas|refeicoes-rapidas\/refeicoes-prontas/;
const PLAIN_FOODS = new Set([
  "vaca", "vitela", "porco", "frango", "peru", "pato", "borrego", "cabrito", "coelho",
  "bacalhau", "pescada", "salmao", "atum", "polvo", "lula", "choco", "pota", "camarao", "marisco",
  "arroz", "massa", "feijao", "grao", "lentilha", "bulgur", "quinoa", "cuscuz",
  "batata", "alho-frances", "couve", "tortilha",
]);
const NOT_A_READY_DISH = /pronto a comer|noodles|\bmaggi\b|knorr recheada|ao natural|\bpicada\b/;

function readyDish(found: FoodTypeExplanation, name: string, categoryPath: string | null): FoodTypeExplanation {
  if (found.id === null || !PLAIN_FOODS.has(found.id)) return found;
  if (!READY_DISH_SHELF.test(stripAccents(categoryPath ?? "").toLowerCase())) return found;
  if (NOT_A_READY_DISH.test(stripAccents(name).toLowerCase())) return found;
  return { id: "refeicao", step: found.step };
}

/**
 * A fruit product naming two or more fruits is a mix, not the first one: Auchan's
 * "ABACAXI MAMÃO MANGA PEDAÇOS KG" was pineapple, "MELÃO MELANCIA E MELOA GALIA
 * PEDAÇOS KG" melon - 14 such on 30 November 2026, nearly all cut-fruit pots (the
 * owner's yes, 30 November 2026: no kind, for now). A flavour ("Manga Seca com
 * Sabor a Limão", "Uva ... Sabor a Manga") or a colour ("Polpa Laranja") is not a
 * second fruit.
 */
const FRUIT_WORD: Record<string, string> = {
  abacaxi: "ananas", ananas: "ananas", mamao: "papaia", papaia: "papaia", manga: "manga", kiwi: "kiwi",
  meloa: "melao", melao: "melao", melancia: "melancia", pitaia: "pitaia", laranja: "laranja", morango: "morango",
  framboesa: "framboesa", mirtilo: "mirtilo", uva: "uva", maca: "maca", pera: "pera", banana: "banana",
  pessego: "pessego", ameixa: "ameixa", cereja: "cereja", figo: "figo", maracuja: "maracuja", coco: "coco",
  tangerina: "tangerina", clementina: "tangerina", limao: "limao", roma: "roma", alperce: "alperce",
  nectarina: "nectarina", abacate: "abacate", groselha: "groselha", amora: "amora", arando: "arando",
};
const FRUIT_KINDS = new Set([
  "maca", "pera", "laranja", "clementina", "tangerina", "limao", "banana", "uva", "morango", "framboesa",
  "mirtilo", "cereja", "pessego", "nectarina", "alperce", "ameixa", "kiwi", "manga", "ananas", "abacate",
  "figo", "coco", "papaia", "maracuja", "melao", "melancia",
]);

export function isFruitMix(name: string): boolean {
  const plain = stripAccents(name).toLowerCase().replace(/\bsabor (a|de) [a-z]+/g, " ").replace(/\bpolpa (laranja|verde|branca|vermelha)\b/g, " ");
  const fruits = new Set<string>();
  for (const w of plain.match(/[a-z]+/g) ?? []) {
    const f = FRUIT_WORD[w] ?? FRUIT_WORD[w.replace(/s$/, "")];
    if (f) fruits.add(f);
  }
  return fruits.size >= 2;
}

export function explainFoodType(
  name: string,
  store: string,
  categoryPath: string | null
): FoodTypeExplanation {
  if (!isFoodSection(store, categoryPath)) return { id: null, step: null, why: "not a food section" };
  if (DONATION_VOUCHER.test(stripAccents(name).toLowerCase())) return { id: null, step: null, why: "a donation voucher" };
  if (HAMPER.test(stripAccents(name).toLowerCase())) return { id: null, step: null, why: "a hamper" };
  const found = readyDish(explainFromName(name, store, categoryPath), name, categoryPath);
  if (found.id !== null && FRUIT_KINDS.has(found.id) && isFruitMix(name)) return { id: null, step: null, why: "a mix of several foods" };
  return found.id === "sopa" ? soupOrNot(found, name, categoryPath) : found;
}

/**
 * The soup kind held three foods (the owner's decision, 26 November 2026;
 * assumption 8.51): ready soups, powder packets (Knorr, Maggi, own brands, 30-107
 * g) and Auchan's bags of cut raw vegetables for making soup. A packet of powder
 * cannot be compared per kilo with ready soup: Pingo Doce's own-brand row put a
 * 74 g packet at 12.03 €/kg beside a vegetable bag at 2.40 €/kg.
 *   - on a chain's powder-soup shelf, or under 120 g by the name: instant soup
 *     (the ready soups on those shelves, a 400 g tin and a 1 L carton, are kept
 *     as soup in data/kind-reviews.ts, batch 14);
 *   - on Auchan's vegetable shelf for soup: no kind, as Continente's and Pingo
 *     Doce's "Preparado para Sopa" bags already had none.
 */
const POWDER_SOUP_SHELF = /sopas-em-po|preparados de sopas|sopas instantaneas/;
const SOUP_VEGETABLES_SHELF = /legumes\/saladas-embaladas-e-preparados-para-sopas/;

function soupOrNot(found: FoodTypeExplanation, name: string, categoryPath: string | null): FoodTypeExplanation {
  const shelf = stripAccents(categoryPath ?? "").toLowerCase();
  if (SOUP_VEGETABLES_SHELF.test(shelf)) return { id: null, step: null, why: "vegetables for soup" };
  const size = parseSize(name);
  const small = size !== null && size.unit === "kg" && size.total < 0.12;
  if (POWDER_SOUP_SHELF.test(shelf) || small) return { id: "sopa-instantanea", step: "shelf" };
  return found;
}

/**
 * The kind a name alone suggests, with no shelf to check it against: only for
 * GUESSING before a page is read, never for storing. Continente's addresses
 * carry the product's name but not its section, and the catch-up opens the
 * addresses whose name suggests food first (continente-backlog.ts, 23 October
 * 2026). Every address is still opened; the guess only sets the order.
 */
export function kindFromName(name: string, store: string): string | null {
  return explainFromName(name, store, null).id;
}

function explainFromName(name: string, store: string, categoryPath: string | null): FoodTypeExplanation {

  const tokens = nameTokensForType(name, store);
  const plain = stripAccents(name).toLowerCase();

  // 1. the head noun is itself a food type
  if (tokens.length > 0) {
    const direct = resolve(tokens[0], plain);
    if (direct) return { id: direct.id, step: "head" };
  }

  // 2. the head is a CUT or a kernel: read past it to what it is a cut OF.
  // Gated on CUT_WORDS rather than scanning every name, because an ungated scan
  // matches flavours and ingredients instead of the product: measured, it filed
  // "Bebida Vegetal de Aveia sem Açúcar" as `acucar` (the name says WITHOUT
  // sugar), "Cookie Double Chocolate" as `chocolate`, and "Chausson de Maçã" as
  // `maca`. A cut word is a promise that what follows is the actual food.
  const shelf = stripAccents(categoryPath ?? "").toLowerCase();
  const leaf = shelf.split(/[/>]/).pop() ?? "";
  // Cold cuts, ready meals and cooked dishes are not the raw meat or fish their
  // name starts from. Read on the whole path: "Charcutaria e Queijos/Enchidos/
  // Paio" puts the cold-cuts word three levels up.
  const prepared =
    (PREPARED_SHELF.test(shelf) && !NOT_PREPARED_SHELF.test(shelf)) || COOKED.test(plain);
  const snackShelf =
    (SNACK_SHELF.test(leaf) && !NOT_SNACK_SHELF.test(leaf)) || SNACK_NAME.test(plain);
  // "Mix de Frutos Secos sem Sal" is not salt: a word after "sem" (without) is
  // never the food. "sem" itself is a stopword, so it is read off the name.
  const without = new Set([...plain.matchAll(/\bsem ([a-z]+)/g)].map((m) => foldPlural(m[1])));
  // A mix lists its foods with "e" or commas: "Mix Framboesa e Mirtilo". Without
  // a list it names one food, described: "Mistura de Pimentas em Grão" is
  // pepper (not chickpeas, "grão"), "Mix Salsichas Frescas de Porco" sausages.
  // A skewer naming two foods is a mix too: "Espetada Salmão e Atum",
  // "Espetadas de Porco Peru e Bacon"; and "Espetada Mista com Pimentos" says
  // so. One food with a garnish ("Espetadas Porco c/Bacon", "Espetadas de
  // Porco com Chouriço e Pimento") stays that food: for a skewer, only the
  // words before "com" are read for a list. 14 December 2026.
  const skewer = tokens[0] === "espetada";
  if (skewer && /\bmist[oa]s?\b/.test(plain)) return { id: null, step: null, why: "a mix of several foods" };
  const listPart = skewer ? plain.split(/\bcom\b|\bc\//)[0] : plain;
  const isMix = (MIX_SET.has(tokens[0]) || skewer) && /,|\be\b/.test(listPart);
  // A cooking word refuses raw kinds whichever step would give them: "Piano de
  // Bovino Slow Cooked" on a beef shelf is not raw beef. 20 October 2026.
  let refused = COOKED.test(plain);
  // "Mix Frutas ...", "Mix Pequeno Almoço ...": a mix named by a general word
  // is a mixture whatever follows, list or not.
  if (MIX_SET.has(tokens[0]) && GENERIC_MIX_SET.has(tokens[1] ?? "")) {
    return { id: null, step: null, why: "a mix of several foods" };
  }
  if (CUT_SET.has(tokens[0]) && !snackShelf && !COATED.test(plain)) {
    const found = new Set<string>();
    for (const token of tokens.slice(1)) {
      // What follows these is the packing, the filling or the sauce, not the
      // food (data/classifier-words.ts).
      if (SCAN_STOP_SET.has(token)) break;
      if (without.has(token)) continue;
      if (token === SAUCE_WORD) break;
      const later = resolve(token, plain);
      if (later) {
        // On a prepared shelf, or with a cooking word, only a cold cut or a
        // ready meal is this product. The shelf may still decide, but only a
        // cold cut or a ready meal (step 3): cured loin on the "Paio" shelf is
        // paio, cod fritters on a snacks shelf a ready meal, and slow-cooked
        // ribs on "Talho/Porco" are not raw pork.
        if (prepared && !PREPARED_KINDS.has(later.id)) {
          refused = true;
          break;
        }
        if (!isMix) return { id: later.id, step: "cut" };
        found.add(later.id);
      }
    }
    // A mix is one food only when everything it names is the same food: "Mix
    // Tomate Cherry" is tomato, "Mistura de Cajus, Avelãs e Amendoins" is not
    // cashews. The hand check of a fresh sample, 20 October 2026, found half
    // the cut-word mistakes were mixes taking their first ingredient.
    if (isMix && found.size === 1) return { id: [...found][0], step: "cut" };
    if (isMix && found.size > 1) return { id: null, step: null, why: "a mix of several foods" };
  }

  // 3. the store's own category says so. Read LEAF FIRST, because the leaf is
  // the most specific: "Café, Chá e Infusão/Café em Cápsulas" must answer café,
  // and reading the broader segment first could answer chá instead.
  //
  // The first segment that names ANY food decides, and it decides only if it
  // names exactly one. A shelf naming several says what is NEAR the product,
  // not what it is: this used to take the first food named, and measured over
  // the catalogue that filed 2,271 products from 125 such shelves - bananas as
  // maçã ("Banana, Maçã e Pera"), farfalle as arroz ("arroz-e-massa"), mashed
  // potato as arroz ("Arroz, Massa e Farinha/Puré"), oregano as sal. Nor does
  // an undecided shelf hand over to its parent, which is broader still: that
  // filed grated coconut as açúcar through "Açúcar e Sobremesas". Undecided is
  // the honest answer; the names the old rule got right are claimed by name in
  // data/food-types.ts instead.
  //
  // How many foods a shelf names is a property of the SHELF, so it is counted
  // from the shelf's words alone, before this product's own rules are applied.
  // Counting after them made "Café, Chá e Achocolatados" look like a tea-only
  // shelf to any product café's rules had turned away, and filed galão
  // capsules as chá. Words claimed by the same food types count once: "Café em
  // Cápsulas" names one food in two words.
  //
  // Only the product's OWN shelf and the one directly above it are read. A
  // shelf further up is broad enough to name a neighbour rather than the
  // product: Pingo Doce files fuet and cured loin under "Charcutaria e
  // Queijos/Charcutaria/Outros Enchidos", and the top segment named cheese;
  // dried apricots sit under "Batatas Fritas, Snacks e Frutos Secos/Frutos
  // Secos e Desidratados", and the segment above named potatoes. Measured
  // 17 October 2026.
  const segments = (categoryPath ?? "").split(/[/>]/).map((s) => s.trim()).filter(Boolean);
  for (const segment of segments.slice(-2).reverse()) {
    const foods = new Map<string, string>(); // claimants -> the word that names them
    for (const token of categoryTokens(segment)) {
      const claimants = BY_HEAD.get(token);
      if (!claimants) continue;
      // Words whose claimants overlap name one food: "pão" is claimed by both
      // pão and pão ralado, "broa" by pão alone, and "Pão do Dia e Broa" is one
      // bread shelf, not two foods. 20 October 2026.
      const ids = claimants.map((t) => t.id);
      const same = [...foods.keys()].find((k) => k.split(",").some((id) => ids.includes(id)));
      if (same) {
        const merged = [...new Set([...same.split(","), ...ids])].join(",");
        const word = foods.get(same)!;
        foods.delete(same);
        foods.set(merged, word);
      } else {
        foods.set(ids.join(","), token);
      }
    }
    if (foods.size > 1) return { id: null, step: null, why: "shelf names several foods" };
    // An "and others" shelf naming no food at all stops here too, rather than
    // handing over to the shelf above: foie gras and a charcuterie board on
    // "Charcutaria e Queijos/Tábuas e Aperitivos" were filed as cheese through
    // the parent. 20 October 2026.
    if (foods.size === 0 && isOpenShelf(segment)) {
      return { id: null, step: null, why: "open shelf" };
    }
    // A shelf that says "and others" names an open set, which is several foods
    // too: Pingo Doce's "Salmão Fumado e Especialidades" filed hummus, tzatziki
    // and a pork platter as salmão, and Auchan's "pato-e-mais-aves" filed quail
    // as duck.
    if (foods.size === 1 && isOpenShelf(segment)) {
      return { id: null, step: null, why: "open shelf" };
    }
    if (foods.size === 1) {
      const id = resolve([...foods.values()][0], plain, true)?.id ?? null;
      if (id && refused && !PREPARED_KINDS.has(id)) return { id: null, step: null, why: "prepared or cooked" };
      return id ? { id, step: "shelf" } : { id: null, step: null, why: "nothing recognised" };
    }
  }

  return { id: null, step: null, why: "nothing recognised" };
}
