import { prisma } from "../lib/db";
import { matchableEan } from "../lib/barcodes";
import { pairByWords, type NamedProduct } from "../lib/same-by-words";
import { parseSize, storedSize } from "../lib/sizes";

/**
 * How often is "same brand, same size, every word the same" wrong?
 *
 *   npm run match:test                 the count
 *   npm run match:test -- --list       every pair whose barcodes differ, to read
 *   npm run match:test -- --proven     Pingo Doce's proven pairs, to read
 *   npm run match:test -- --near       and its doubtful ones
 *
 * Continente and Auchan publish barcodes; Pingo Doce does not. So the rule that
 * recognises Pingo Doce's products by their names (src/lib/same-by-words.ts) is
 * tried on Continente against Auchan as if they had no barcodes, and then the
 * barcodes are looked at. A pair with two different barcodes is not always a
 * mistake - makers give one product several - so those are listed for a person.
 * Reads the database only; no request to any store.
 */
async function namedProducts(): Promise<NamedProduct[]> {
  const rows = await prisma.catalogueProduct.findMany({
    where: { delistedAt: null },
    select: { id: true, store: true, name: true, brand: true, packageSize: true, unit: true, price: true, onPromotion: true, regularPrice: true, ean: true, foodType: true, labels: true, unavailableAt: true },
  });
  return rows.map((r) => {
    const size = r.packageSize !== null && r.unit ? storedSize(r.packageSize, r.unit) : parseSize(r.name);
    const price = r.onPromotion && r.regularPrice !== null && r.price !== null && r.regularPrice > r.price ? r.regularPrice : r.price;
    return {
      id: r.id, store: r.store, name: r.name, brand: r.brand, size, ean: r.ean, foodType: r.foodType,
      labels: r.labels ? r.labels.split(",") : [],
      onSale: r.unavailableAt === null && r.price !== null,
      unitPrice: size && size.total > 0 && price !== null ? price / size.total : null,
    };
  });
}

const line = (a: NamedProduct, b: NamedProduct, differs: string[] = []) =>
  `${a.brand} | ${a.name} ${a.size?.total.toFixed(3)} ${a.unitPrice?.toFixed(2) ?? "-"} || ${b.store[0]} ${b.brand} | ${b.name} ${b.unitPrice?.toFixed(2) ?? "-"} ## ${differs.join(" ")}`;

async function main() {
  const all = await namedProducts();
  const at = (s: string) => all.filter((p) => p.store === s);
  const coded = (s: string) => at(s).filter((p) => matchableEan(p.ean) !== null);
  const { proven } = pairByWords(coded("CONTINENTE"), coded("AUCHAN"));
  const wrong = proven.filter((w) => matchableEan(w.a.ean) !== matchableEan(w.b.ean));
  console.log(`Continente against Auchan, barcodes hidden: ${proven.length} pairs, ${proven.length - wrong.length} share a barcode, ${wrong.length} have two (read them: --list)`);
  if (process.argv.includes("--list")) for (const w of wrong) console.log(line(w.a, w.b));
  for (const s of ["CONTINENTE", "AUCHAN"]) {
    const r = pairByWords(at("PINGO_DOCE"), at(s), 2);
    console.log(`Pingo Doce against ${s}: ${r.proven.length} proven, ${r.doubtful.length} doubtful`);
    if (process.argv.includes("--proven")) for (const w of r.proven) console.log(line(w.a, w.b));
    if (process.argv.includes("--near")) for (const w of r.doubtful) console.log(line(w.a, w.b, w.differs));
  }
}

main().finally(() => prisma.$disconnect());
