/**
 * The days Pingo Doce changed its promotions while we still read it just after
 * midnight, between the end of the old ones and the start of the new.
 *
 * On those eight Tuesdays about 1,000 products (904 to 1,344) were stored for
 * one day at a full price nobody was charged, and most were back at the same
 * promotion price the next night (measured 25 December 2026). Since that day
 * the reading waits for the new promotions (src/scrapers/crawl/campaign-wait.ts),
 * so the list is closed: it only says which past days the price charts must not
 * believe. The stored prices stay as they were read.
 */
export const PINGO_DOCE_UNSEEN_CHANGES: ReadonlySet<string> = new Set([
  "2026-10-27", "2026-11-03", "2026-11-10", "2026-11-17",
  "2026-11-24", "2026-12-01", "2026-12-08", "2026-12-15",
]);

interface Period {
  price: number | null;
  firstSeenAt: Date;
}

/** More than this between two readings is not "the next night" (one night can start late). */
const NEXT_NIGHT_MS = 36 * 60 * 60_000;

/**
 * One product's price periods, in date order, without the false highs of those
 * days: a price that rose on such a day and fell the next night never was
 * charged, and the price of the next night had started that day. A price that
 * stayed up is a promotion that really ended, and is kept.
 */
export function withoutUnseenChanges<P extends Period>(store: string, periods: P[], dayOf: (d: Date) => string): P[] {
  if (store !== "PINGO_DOCE") return periods;
  const out: P[] = [];
  for (let i = 0; i < periods.length; i++) {
    const [before, p, after] = [periods[i - 1], periods[i], periods[i + 1]];
    const falseHigh =
      before !== undefined && after !== undefined &&
      before.price !== null && p.price !== null && after.price !== null &&
      p.price > before.price && p.price > after.price &&
      PINGO_DOCE_UNSEEN_CHANGES.has(dayOf(p.firstSeenAt)) &&
      after.firstSeenAt.getTime() - p.firstSeenAt.getTime() <= NEXT_NIGHT_MS;
    if (falseHigh) {
      out.push({ ...after, firstSeenAt: p.firstSeenAt });
      i++;
    } else out.push(p);
  }
  return out;
}
