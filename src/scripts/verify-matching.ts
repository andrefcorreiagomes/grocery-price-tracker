import { prisma } from "../lib/db";
import {
  buildGroups,
  reconcileGroups,
  sizeSpreadOk,
  OVERSIZE_FACTOR,
  type GroupLink,
  type GroupMemberInput,
} from "../lib/grouping";
import { matchableEan } from "../lib/barcodes";
import { parseSize } from "../lib/sizes";
import { codesReadAsOne, pairByWords, pairKey, prepare, differences, type NamedProduct, type TwoCodes } from "../lib/same-by-words";
import { SAME_PRODUCT_READ, TWO_BARCODES_READ } from "../../data/pair-reviews";

/**
 * The matching layer: clustering guards (pure), and the decision/retirement
 * behaviour that keeps groups honest as the catalogue changes.
 *
 * The guards get the most attention because they are where a wrong answer is
 * silent - a bad group does not throw, it just shows two different products side
 * by side as though they were one. All rows use the zzm- prefix and are cleaned
 * up.
 */
const PREFIX = "zzm-";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? "   " + detail : ""}`);
}

const m = (id: string, store: string, size: string | null = null): GroupMemberInput => ({
  productId: id,
  store,
  size: size ? parseSize(size) : null,
});
const link = (aId: string, bId: string, rung = "ean"): GroupLink => ({ aId, bId, rung });

async function cleanup() {
  await prisma.matchDecision.deleteMany({ where: { OR: [{ aId: { startsWith: PREFIX } }, { bId: { startsWith: PREFIX } }] } });
  await prisma.productGroupMember.deleteMany({ where: { productId: { startsWith: PREFIX } } });
  await prisma.catalogueProduct.deleteMany({ where: { storeProductId: { startsWith: PREFIX } } });
}

export async function verifyMatching(): Promise<number> {
  failures = 0;
  await cleanup();

  // --- clustering: the shape of a group ------------------------------------
  console.log("  clustering");

  // Two pairs sharing a product become ONE three-store group - the triplet the
  // app wants, assembled from pairs without ever being told what a triplet is.
  const triplet = buildGroups(
    [m("a", "CONTINENTE"), m("b", "AUCHAN"), m("c", "PINGO_DOCE")],
    [link("a", "b"), link("b", "c")]
  );
  check("two pairs sharing a product form one 3-store group", triplet.length === 1 && triplet[0].storeCount === 3);
  check("that group is emitted", triplet[0]?.emit === true);

  // Disjoint pairs stay separate.
  const disjoint = buildGroups(
    [m("a", "CONTINENTE"), m("b", "AUCHAN"), m("c", "CONTINENTE"), m("d", "AUCHAN")],
    [link("a", "b"), link("c", "d")]
  );
  check("disjoint pairs stay two groups", disjoint.length === 2);

  // Five stores: proves nothing is hardcoded to pairs or triplets.
  const five = buildGroups(
    [m("a", "S1"), m("b", "S2"), m("c", "S3"), m("d", "S4"), m("e", "S5")],
    [link("a", "b"), link("b", "c"), link("c", "d"), link("d", "e")]
  );
  check("a 5-store chain clusters into one group", five.length === 1 && five[0].storeCount === 5);
  check("the 5-store group is emitted", five[0]?.emit === true);

  // A product with no confirmed pair is not a group of one.
  const lonely = buildGroups([m("a", "CONTINENTE"), m("b", "AUCHAN")], []);
  check("an unmatched product is not a group", lonely.length === 0);

  // --- clustering guards ----------------------------------------------------
  console.log("\n  clustering guards");

  // Two products from the SAME store: legitimate (a chain can stock two SKUs)
  // but also the signature of a bad merge, so it is emitted AND flagged.
  const dupStore = buildGroups(
    [m("a", "CONTINENTE"), m("b", "CONTINENTE"), m("c", "AUCHAN")],
    [link("a", "c"), link("b", "c")]
  );
  check("a duplicate store is flagged", dupStore[0]?.flags.includes("duplicate-store") === true);
  check("but the group is still emitted", dupStore[0]?.emit === true);

  // A component far larger than one-per-store: a chain of weak links has fused
  // unrelated products, so it must not be shown at all.
  const many = ["a", "b", "c", "d", "e", "f", "g"];
  const oversized = buildGroups(
    many.map((id, i) => m(id, i < 4 ? "CONTINENTE" : "AUCHAN")),
    many.slice(1).map((id, i) => link(many[i], id))
  );
  check("an oversized component is flagged", oversized[0]?.flags.includes("oversized") === true);
  check("and is NOT emitted", oversized[0]?.emit === false);
  check(
    "the oversize bar is stores x factor",
    OVERSIZE_FACTOR === 2 && many.length > 2 * OVERSIZE_FACTOR
  );

  // Held together only by weak links: usable, but worth knowing.
  const weak = buildGroups(
    [m("a", "CONTINENTE"), m("b", "AUCHAN")],
    [link("a", "b", "fuzzy")]
  );
  check("a weak-link-only group is flagged", weak[0]?.flags.includes("weak-links-only") === true);
  check("and is not marked strong", weak[0]?.strong === false);
  const strong = buildGroups([m("a", "CONTINENTE"), m("b", "AUCHAN")], [link("a", "b", "ean")]);
  check("an ean-linked group is strong and unflagged", strong[0]?.strong === true && strong[0]?.flags.length === 0);

  // --- the Nutella chain ----------------------------------------------------
  // The reason clustering needs whole-component checks at all: every ADJACENT
  // link passes, and the two ends are 2.5x apart.
  console.log("\n  the size-spread guard (chained matches)");
  const nutella = buildGroups(
    [m("a", "CONTINENTE", "400 g"), m("b", "AUCHAN", "750 g"), m("c", "PINGO_DOCE", "1 kg")],
    [link("a", "b"), link("b", "c")]
  );
  check("400g-750g-1kg chained is flagged size-spread", nutella[0]?.flags.includes("size-spread") === true);
  check("and is NOT emitted, though every link passed", nutella[0]?.emit === false);

  // The same shape at one size is fine.
  const sameSize = buildGroups(
    [m("a", "CONTINENTE", "400 g"), m("b", "AUCHAN", "400 g"), m("c", "PINGO_DOCE", "400 g")],
    [link("a", "b"), link("b", "c")]
  );
  check("the same chain at one size is emitted", sameSize[0]?.emit === true && sameSize[0]?.flags.length === 0);

  // Unknown sizes must not read as agreement - most of the catalogue has no size.
  check("unknown sizes do not trip the guard", sizeSpreadOk([m("a", "X"), m("b", "Y")]));
  check("one known size is not a spread", sizeSpreadOk([m("a", "X", "400 g"), m("b", "Y")]));
  check("kg against L can never be one product", !sizeSpreadOk([m("a", "X", "1 kg"), m("b", "Y", "1 l")]));

  // --- a group keeps its id from run to run --------------------------------
  console.log("\n  a group keeps its id from run to run");
  const C = "CONTINENTE", A = "AUCHAN", P = "PINGO_DOCE";
  const cluster = (members: GroupMemberInput[], links: GroupLink[]) => buildGroups(members, links);

  const same = reconcileGroups([{ id: "g1", productIds: ["b", "a"] }], cluster([m("a", C), m("b", A)], [link("a", "b")]));
  check("an unchanged group keeps its id", same.kept.length === 1 && same.kept[0].id === "g1" && same.created.length === 0);
  check("and is not counted as changed", same.kept[0]?.changed === false);

  const grown = reconcileGroups(
    [{ id: "g1", productIds: ["a", "b"] }],
    cluster([m("a", C), m("b", A), m("c", P)], [link("a", "b"), link("b", "c")])
  );
  check("a pair that gains a third store keeps its id", grown.kept[0]?.id === "g1" && grown.kept[0].group.storeCount === 3);
  check("and is counted as changed", grown.kept[0]?.changed === true);

  const fresh = reconcileGroups([], cluster([m("a", C), m("b", A)], [link("a", "b")]));
  check("a cluster with no earlier group is new", fresh.created.length === 1 && fresh.kept.length === 0);

  // Two groups joined by a new pair: the one sharing more products keeps its id.
  const merged = reconcileGroups(
    [{ id: "g1", productIds: ["a", "b"] }, { id: "g2", productIds: ["c", "d"] }],
    cluster([m("a", C), m("b", A), m("c", P), m("d", A), m("e", C)], [link("a", "b"), link("b", "c"), link("c", "d"), link("d", "e")])
  );
  // Five products over three stores is within the two-per-store limit, so this cluster is emitted.
  check("when two groups merge, one keeps its id", merged.kept.length === 1);
  check(
    "and the other is retired as merged into it",
    merged.retired.length === 1 && merged.retired[0].reason === "merged" && merged.retired[0].mergedIntoId === merged.kept[0]?.id
  );

  // One group split in two: the bigger part keeps the id, the rest is new.
  const split = reconcileGroups(
    [{ id: "g1", productIds: ["a", "b", "c", "d", "e"] }],
    cluster([m("a", C), m("b", A), m("c", P), m("d", C), m("e", A)], [link("a", "b"), link("b", "c"), link("d", "e")])
  );
  check(
    "when a group splits, the bigger part keeps the id",
    split.kept.length === 1 && split.kept[0].id === "g1" && split.kept[0].group.productIds.join() === "a,b,c"
  );
  check("and the smaller part is a new group", split.created.length === 1 && split.created[0].productIds.join() === "d,e");

  const gone = reconcileGroups([{ id: "g1", productIds: ["a", "b"] }], []);
  check("a group whose pairs all went is retired as dissolved", gone.retired[0]?.reason === "dissolved");

  const refusedNow = reconcileGroups(
    [{ id: "g1", productIds: ["a", "b"] }],
    cluster([m("a", C, "400 g"), m("b", A, "750 g"), m("c", P, "1 kg")], [link("a", "b"), link("b", "c")])
  );
  check("a group whose cluster fails a guard is retired as refused", refusedNow.retired[0]?.reason === "refused" && refusedNow.kept.length === 0);

  // The answer must not depend on the order the clusters come in.
  const twoClusters = cluster([m("a", C), m("b", A), m("c", C), m("d", A)], [link("a", "b"), link("c", "d")]);
  const old = [{ id: "g1", productIds: ["a", "b"] }, { id: "g2", productIds: ["c", "d"] }];
  const forward = reconcileGroups(old, twoClusters).kept.map((k) => `${k.id}=${k.group.productIds}`).sort().join(" ");
  const backward = reconcileGroups(old, [...twoClusters].reverse()).kept.map((k) => `${k.id}=${k.group.productIds}`).sort().join(" ");
  check("the same clusters in a different order give the same ids", forward === backward && forward === "g1=a,b g2=c,d");

  // --- decisions and retirement (DB) ---------------------------------------
  console.log("\n  decisions and retirement");

  const mk = async (suffix: string, store: "CONTINENTE" | "AUCHAN" | "PINGO_DOCE") =>
    (
      await prisma.catalogueProduct.create({
        data: {
          store,
          storeProductId: `${PREFIX}${suffix}`,
          name: `Match test ${suffix}`,
          url: `https://example.invalid/${PREFIX}${suffix}`,
          price: 1.0,
        },
        select: { id: true },
      })
    ).id;

  const p1 = await mk("1", "CONTINENTE");
  const p2 = await mk("2", "AUCHAN");
  const [x1, y1] = p1 <= p2 ? [p1, p2] : [p2, p1];

  await prisma.matchDecision.create({
    data: {
      aId: x1, bId: y1, verdict: "CONFIRMED", source: "HUMAN",
      rung: "exact", nameSimilarity: 0.9, reason: "verified by hand",
    },
  });
  const humanRow = await prisma.matchDecision.findUnique({ where: { aId_bId: { aId: x1, bId: y1 } } });
  check("a human decision is stored", humanRow?.source === "HUMAN" && humanRow.verdict === "CONFIRMED");

  // Retiring a pair whose member is delisted: the row survives with a reason,
  // so the same bad pair is not silently re-proposed later.
  await prisma.catalogueProduct.update({ where: { id: p2 }, data: { delistedAt: new Date() } });
  await prisma.matchDecision.update({
    where: { aId_bId: { aId: x1, bId: y1 } },
    data: { retiredAt: new Date(), retiredReason: "member delisted" },
  });
  const retired = await prisma.matchDecision.findUnique({ where: { aId_bId: { aId: x1, bId: y1 } } });
  check("a retired decision is kept, not deleted", retired !== null && retired.retiredAt !== null);
  check("with the reason recorded", retired?.retiredReason === "member delisted");
  check("and its human verdict is still on the row", retired?.source === "HUMAN");

  // A retired pair must not reach grouping.
  const live = await prisma.matchDecision.findMany({
    where: { verdict: "CONFIRMED", retiredAt: null, aId: { startsWith: PREFIX } },
  });
  check("a retired pair is excluded from the grouping read", live.length === 0);

  // A triplet losing one member recomputes to a valid 2-store group rather than
  // vanishing or keeping a dead member.
  const shrunk = buildGroups(
    [m("a", "CONTINENTE"), m("b", "AUCHAN")], // c delisted, so not passed in
    [link("a", "b"), link("b", "c")] // the stale link to c is ignored
  );
  check("a triplet minus a delisted member becomes a 2-store group", shrunk.length === 1 && shrunk[0].storeCount === 2);
  check("and the dead member is not in it", !shrunk[0].productIds.includes("c"));

  await cleanup();
  sameByWords(check);
  return failures;
}

/**
 * The same product proven by its words (src/lib/same-by-words.ts). Every "is
 * not" below was joined by the rule used until 24 December 2026.
 */
function sameByWords(check: (name: string, ok: boolean, detail?: string) => void) {
  let n = 0;
  const p = (store: string, name: string, brand: string, total: number, price: number | null, more: Partial<NamedProduct> = {}): NamedProduct => ({
    id: `w${n++}`, store, name, brand, size: { total, unit: more.size?.unit ?? "kg" } as NamedProduct["size"], unitPrice: price, onSale: price !== null, labels: [], ...more,
  });
  const joined = (a: NamedProduct, b: NamedProduct) => pairByWords([a], [b]).proven.length === 1;
  const pd = (name: string, brand: string, total: number, price: number | null, more?: Partial<NamedProduct>) => p("PINGO_DOCE", name, brand, total, price, more);
  const c = (name: string, brand: string, total: number, price: number | null, more?: Partial<NamedProduct>) => p("CONTINENTE", name, brand, total, price, more);
  const au = (name: string, brand: string, total: number, price: number | null, more?: Partial<NamedProduct>) => p("AUCHAN", name, brand, total, price, more);

  const same: [string, NamedProduct, NamedProduct][] = [
    ["the same words in another order", pd("Iogurte Líquido Morango Pack 8", "Yoggi", 1.28, 3.12), au("IOGURTE YOGGI LÍQUIDO MORANGO 8X160G", "YOGGI", 1.28, 4.3)],
    ["a region only one store names", pd("Vinho Tinto Douro Altano Reserva", "Altano", 0.75, 16.65), au("VINHO TINTO ALTANO RESERVA 0.75L", "ALTANO", 0.75, 16.65)],
    ["the tin only one store names", pd("Milho Doce em Lata", "Bonduelle", 0.285, 10), au("MILHO DOCE BONDUELLE  300(285)G", "BONDUELLE", 0.285, 10)],
    ["Alentejo and Alentejano", pd("Vinho Tinto Alentejo Cartuxa", "Cartuxa", 0.75, 29.32), c("Cartuxa Alentejano Vinho Tinto", "Cartuxa", 0.75, 29.32)],
    ["\"Vinho\" said twice", pd("Vinho Verde Branco Gazela", "Gazela", 0.75, 5), au("VINHO BRANCO GAZELA VINHO VERDE 0.75L", "GAZELA", 0.75, 5)],
  ];
  for (const [what, a, b] of same) check(`by words, the same product: ${what}`, joined(a, b), JSON.stringify(differences(prepare(a), prepare(b))));

  const different: [string, NamedProduct, NamedProduct][] = [
    ["red and white wine", pd("Vinho Tinto Douro Meandro", "Meandro", 0.75, 15), c("Meandro Douro Vinho Branco", "Meandro", 0.75, 15)],
    ["reserva and the plain wine", pd("Vinho Tinto Alentejo Monsaraz", "Monsaraz", 0.75, 6.65), c("Monsaraz Reserva Alentejo Vinho Tinto", "Monsaraz", 0.75, 6.65)],
    ["grande reserva of the brand Herdade Grande", pd("Vinho Tinto Alentejo Herdade Grande Reserva", "Herdade Grande", 0.75, 20), c("Herdade Grande Grande Reserva Alentejo Vinho Tinto", "Herdade Grande", 0.75, 20)],
    ["Tejo and Douro", pd("Vinho Tinto Tejo Ribeira Velha", "Ribeira Velha", 0.75, 4), c("Ribeira Velha Douro Vinho Tinto", "Ribeira Velha", 0.75, 4)],
    ["port of 20 and of 50 years", pd("Vinho do Porto Tawny 20 Anos", "Ferreira", 0.75, 60), c("Ferreira Vinho do Porto Tawny 50 Anos", "Ferreira", 0.75, 60)],
    ["milk and white chocolate", pd("Snack de Chocolate de Leite", "Kit Kat", 0.042, 35), c("Snack de Chocolate Branco Kit Kat", "Kit Kat", 0.042, 35)],
    ["beer with and without alcohol", pd("Cerveja sem Álcool Preta", "Sagres", 0.33, 3), c("Cerveja com Álcool Preta Sagres", "Sagres", 0.33, 3)],
    ["still and sparkling water", pd("Água sem Gás", "Vimeiro", 1.5, 0.8), c("Água com Gás Vimeiro", "Vimeiro", 1.5, 0.8)],
    ["an organic one the name does not tell", pd("Curcuma", "Margão", 0.042, 85), c("Curcuma Margão", "Margão", 0.042, 85, { labels: ["bio"] })],
    ["another brand", pd("Azeite Virgem Extra", "Gallo", 0.75, 9), c("Azeite Virgem Extra Oliveira da Serra", "Oliveira da Serra", 0.75, 9)],
    ["another size", pd("Ketchup Top Down", "Heinz", 0.46, 6), c("Ketchup Top Down Heinz", "Heinz", 0.7, 6)],
    ["six bottles and four of one weight", pd("Cerveja Pack 6", "Sagres", 1.5, 2), au("CERVEJA SAGRES 4X0.375L", "SAGRES", 1.5, 2)],
    ["a bottle and six cans, told only by the price", c("Ice Tea Pêssego Lipton", "Lipton", 1.5, 1.5), au("ICE TEA LIPTON PÊSSEGO 6X0.25L", "LIPTON", 1.5, 3)],
    ["six cans of 33 cl and ten of 20", c("Refrigerante com Gás Cola Zero Coca-Cola", "Coca-Cola", 1.98, 2.7), au("REFRIGERANTE COCA-COLA COLA ZERO 10X0.20L", "COCA-COLA", 2.0, 2.7)],
    ["two chains' own brands", pd("Leite Meio Gordo", "Pingo Doce", 1, 0.9), c("Leite Meio Gordo Continente", "Continente", 1, 0.9)],
  ];
  for (const [what, a, b] of different) check(`by words, not the same product: ${what}`, !joined(a, b));

  // Two products the words cannot tell apart: neither is taken.
  const oil = pd("Azeite Virgem Extra Suave", "Gallo", 0.75, 13);
  const twins = [c("Azeite Virgem Extra Suave Gallo", "Gallo", 0.75, 13, { ean: "5601252231133" }), c("Azeite Virgem Extra Suave Gallo", "Gallo", 0.75, 13, { ean: "5601252106141" })];
  check("by words, two products of one name at a store: none is taken", pairByWords([oil], twins).proven.length === 0);
  const cakes = pd("Tortitas de Arroz sem Sal", "Salutem", 0.13, 11.46);
  const dearer = c("Tortitas de Arroz sem Sal Salutem", "Salutem", 0.13, 15.31);
  const sibling = c("Tortitas de Arroz Finissima sem Sal Salutem", "Salutem", 0.13, 11.46);
  check("by words, not when a sibling one word away has exactly the price", pairByWords([cakes], [dearer, sibling]).proven.length === 0);
  check("by words, yes when no sibling has it", pairByWords([cakes], [dearer]).proven.length === 1);
  // Two barcodes a person read as one product.
  const x = { ...c("Esteva Douro Vinho Tinto", "Esteva", 0.75, 7.99, { ean: "5601007001332" }), storeProductId: "1" };
  const y = { ...au("VINHO TINTO ESTEVA DOURO 0.75L", "ESTEVA", 0.75, 7.99, { ean: "5601012006759" }), storeProductId: "2" };
  const listed: TwoCodes[] = [["1", "05601007001332", "2", "05601012006759"]];
  const one = (list: Parameters<typeof codesReadAsOne>[0]) => codesReadAsOne(list, listed).readAs.size === 1;
  check("two barcodes: read as one when listed", one([x, y]) && codesReadAsOne([x, y], []).readAs.size === 0);
  check("two barcodes: not once a store changes its code", !one([x, { ...y, ean: "5601012001013" }]));
  check("two barcodes: not once a name says something else", !one([x, { ...y, name: "VINHO TINTO ESTEVA RESERVA DOURO 0.75L" }]));
  check("two barcodes: not when the other code is a product of its own", !one([x, y, { ...x, id: "z", storeProductId: "3", name: "Esteva Douro Vinho Branco", ean: "5601012006759" }]));
  const codes = TWO_BARCODES_READ.flatMap((t) => [t[1], t[3]]);
  check("two barcodes: every listed code is a valid one, listed once", new Set(codes).size === codes.length && codes.every((k) => matchableEan(k) === k));
  check("by words, unless they share one barcode", pairByWords([oil], twins.map((t) => ({ ...t, ean: twins[0].ean }))).proven.length === 2);
  const old = pd("Água sem Gás", "Evian", 1.5, null);
  const now = pd("Água sem Gás", "Evian", 1.5, 1.43);
  const evian = c("Água sem Gás Evian", "Evian", 1.5, 1.43);
  const taken = pairByWords([old, now], [evian]).proven;
  check("by words, an old page without stock gives way to the one on sale", taken.length === 1 && taken[0].a.id === now.id);

  // A pair whose price had to agree stays joined when a store later cuts it.
  const beer = pd("Cerveja com Álcool Pack 6", "Carlsberg", 1.5, 2.4);
  const other = c("Cerveja com Álcool Carlsberg", "Carlsberg", 1.5, 3.33);
  check("by words, a pack only one store counts needs the price to agree", pairByWords([beer], [other]).proven.length === 0);
  check("by words, and once proven a lower price does not undo it", pairByWords([beer], [other], 0, new Set([pairKey(beer.id, other.id)])).proven.length === 1);

  const once = new Set<string>();
  const twice = SAME_PRODUCT_READ.filter(([sku, store, theirs]) => {
    const again = once.has(`${sku}|${store}`) || once.has(`${store}|${theirs}`);
    once.add(`${sku}|${store}`).add(`${store}|${theirs}`);
    return again;
  });
  check("pairs read by hand: each product once per store", twice.length === 0, twice.map((t) => t.slice(0, 3).join(" ")).join("; "));
  check("pairs read by hand: each says which words differ", SAME_PRODUCT_READ.every((r) => r[3].trim().length > 0));
}
