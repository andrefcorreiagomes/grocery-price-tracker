import { compareCheckTotals, type CheckTotals } from "../scrapers/crawl/product-checks";

/**
 * Run-over-run comparison of the ProductCheck table. Pure arithmetic; the point
 * is the anomaly direction - rows leave this table only when their product turns
 * out to be food, so any further fall is what the check exists to catch - plus the same edge cases the catalogue-size check has.
 */
export function verifyProductCheckTotals(): number {
  let failures = 0;
  const check = (label: string, ok: boolean, detail = "") => {
    if (!ok) failures++;
    console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? "   " + detail : ""}`);
  };

  const t = (notFood: number, dead: number): CheckTotals => ({
    notFood,
    dead,
    total: notFood + dead,
  });

  // 2,900 to 3,045 is exactly +5%.
  const grew = compareCheckTotals(t(1_245, 1_800), t(1_150, 1_750), 0);
  check("growth is positive", grew.percent === 5, `${grew.percent}%`);
  check("growth is not flagged as shrinking", grew.missing === 0);
  check("previous total carried through", grew.previousTotal === 2_900);

  const flat = compareCheckTotals(t(1_200, 1_800), t(1_200, 1_800), 0);
  check("a flat table reads as 0%, not shrinking", flat.percent === 0 && flat.missing === 0);

  const shrank = compareCheckTotals(t(1_000, 1_800), t(1_200, 1_800), 0);
  check("a shrink is negative", shrank.percent !== null && shrank.percent < 0, `${shrank.percent?.toFixed(2)}%`);
  check("a shrink nothing explains is flagged, with its size", shrank.missing === 200);

  // The night of 30 December 2026: 52 rows became food, 40 new ones came in.
  const moved = compareCheckTotals(t(54_653, 32_639), t(54_653, 32_651), 52);
  check("rows that became food are not reported as lost", moved.missing === 0 && moved.movedToFood === 52);
  const partly = compareCheckTotals(t(1_000, 1_800), t(1_200, 1_800), 150);
  check("only the rows that did not become food are reported", partly.missing === 50, `${partly.missing}`);
  const exact = compareCheckTotals(t(1_000, 1_800), t(1_200, 1_800), 200);
  check("a fall of exactly the moved rows is not flagged", exact.missing === 0);

  const first = compareCheckTotals(t(1_200, 1_800), null, 0);
  check("no previous run gives null percent, not 0 or infinity", first.percent === null);
  check("no previous run is not flagged as shrinking", first.missing === 0);

  const fromZero = compareCheckTotals(t(5, 5), t(0, 0), 0);
  check("growth from an empty table does not divide by zero", fromZero.percent === null);
  check("growth from empty is not a shrink", fromZero.missing === 0);

  return failures;
}
