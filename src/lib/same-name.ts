/**
 * The same product name, give or take capitals, accents, punctuation and
 * spacing (sizes are kept: a new pack size under a new barcode is a new
 * product). A barcode change under an unchanged name is the same product:
 * on 25 October 2026, 126 of the 131 Continente products ever set aside as
 * "replaced" had exactly the name of the product that took their number -
 * Continente, or the maker, switches between two barcodes ("Lotus Dots"
 * 8424465654011 to ...4080 and back), and setting them aside split their price
 * histories (assumption 2.17).
 */
export function sameName(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  const plain = (s: string) =>
    s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return plain(a) === plain(b);
}
