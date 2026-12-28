import { comparisonSlug, getComparableFoodTypes, getComparisonHistory, getFoodTypePage } from "../lib/grupos";
import { historyRows } from "../lib/history-rows";
import { STORE_ORDER } from "../lib/stores";

/**
 * What the pages say must agree with itself (28 December 2026): "desde" is the
 * lowest price, the numbers of products add up, a missing price gives its true
 * reason, and the price history says of today what the food page says. Reads the
 * catalogue, writes nothing.
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? "   " + detail : ""}`);
}
const cents = (n: number) => Math.round(n * 100);
const few = (l: string[]) => (l.length === 0 ? "" : `${l.length}: ${l.slice(0, 3).join("; ")}`);

export async function verifyPages(): Promise<number> {
  failures = 0;
  const p = (unitPrice: number) => ({ unitPrice });
  const rows = historyRows(
    [
      { date: "2026-10-03", stores: { A: p(5), B: p(6) } },
      { date: "2026-10-10", stores: { A: null } },
      { date: "2026-10-15", stores: { B: p(6) } },
      { date: "2026-10-20", stores: { B: p(7) } },
      { date: "2026-10-25", stores: { A: p(4) } },
    ],
    ["A", "B"]
  );
  check("the chart carries a price until it changes, and leaves a spell without one empty",
    rows.map((r) => `${r.date.slice(8)}:${r.prices.A ?? "-"},${r.prices.B ?? "-"}`).join(" ") === "03:5,6 09:5,6 10:-,6 15:-,6 20:-,7 25:4,7",
    rows.map((r) => `${r.date.slice(8)}:${r.prices.A ?? "-"},${r.prices.B ?? "-"}`).join(" "));
  check("and marks only the days a price really changed", rows.map((r) => r.marks.join("")).join("|") === "AB||||B|A");

  const [notLowest, sums, reasons, now, chart]: string[][] = [[], [], [], [], []];
  let histories = 0;
  for (const entry of await getComparableFoodTypes(STORE_ORDER)) {
    const page = await getFoodTypePage(entry.id, STORE_ORDER);
    if (!page) continue;
    const lowest = Math.min(...page.groups.filter((g) => g.unit === entry.unit).map((g) => cents(g.cheapestPrice ?? Infinity)));
    if (entry.cheapestPrice === null || cents(entry.cheapestPrice) !== lowest) notLowest.push(entry.label);
    if (page.groups.reduce((n, g) => n + g.products, 0) + page.notCompared !== page.productCount || page.notCompared < 0) sums.push(page.label);
    for (const { groups: n } of page.named) if (n.comparable + n.notForSale + n.noSize + n.otherMeasure !== n.found) reasons.push(page.label);
    // One history per food: all of them take half a minute.
    const group = page.groups[page.groups.length - 1];
    const history = group ? await getComparisonHistory(page.id, comparisonSlug(group), STORE_ORDER) : null;
    if (!group || !history) continue;
    histories++;
    const last = historyRows(history.days, STORE_ORDER).at(-1);
    for (const s of STORE_ORDER) {
      const cell = group.cheapest.get(s);
      const said = history.now[s];
      if (said === undefined) continue; // no price at any time: the store is not in the table
      const same = cell?.kind === "price" ? typeof said === "object" && cents(said.unitPrice) === cents(cell.unitPrice) : said === cell?.kind;
      if (!same) now.push(`${history.name} ${s}`);
      const drawn = last?.prices[s];
      if (cell?.kind === "price" ? drawn === undefined || cents(drawn) !== cents(cell.unitPrice) : drawn !== undefined) chart.push(`${history.name} ${s}`);
    }
  }
  check("\"desde\" is the lowest price of the food, in its unit", notLowest.length === 0, few(notLowest));
  check("the products of a page's comparisons and those left out add up to its total", sums.length === 0, few(sums));
  check("every identical product that cannot be compared has its true reason", reasons.length === 0, few(reasons));
  check("the price history says \"now\" only what the food page says", now.length === 0, few(now) || `${histories} histories`);
  check("and its chart ends where the store has nothing for sale", chart.length === 0, few(chart));
  return failures;
}

if (process.argv[1]?.endsWith("verify-pages.ts")) {
  verifyPages().then((n) => {
    console.log(n === 0 ? "\nall passed" : `\n${n} FAILED`);
    process.exit(n === 0 ? 0 : 1);
  });
}
