/**
 * The price chart's rows from a comparison's history. Pure.
 *
 * The history holds a point only where a store's cheapest price changed, and
 * null on the day it stopped having one (nothing for sale). The chart needs a
 * value on every row, or it cannot tell "unchanged" from "nothing for sale":
 * until 28 December 2026 it drew one line across both, as if a store out of
 * stock for three weeks had kept its price on the shelf.
 *
 * So each price is carried to the following rows until the store's next point,
 * and a spell without a price is left empty. A row is added for the day before
 * each spell, so the line runs up to it rather than stopping at the last change.
 * `marks` names the stores whose price really changed that day: only those get
 * a dot.
 */
export interface HistoryDay {
  date: string;
  stores: Partial<Record<string, { unitPrice: number } | null>>;
}

export interface HistoryRow {
  date: string;
  prices: Partial<Record<string, number>>;
  marks: string[];
}

/** The calendar day before "2026-10-21". */
export function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/** The calendar day after "2026-10-21". */
export function dayAfter(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

export function historyRows(days: HistoryDay[], stores: readonly string[]): HistoryRow[] {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const dates = new Set(byDate.keys());
  const first = days[0]?.date;
  for (const d of days) {
    if (stores.some((s) => d.stores[s] === null) && dayBefore(d.date) >= first) dates.add(dayBefore(d.date));
  }
  const held: Partial<Record<string, number>> = {};
  return [...dates].sort().map((date) => {
    const day = byDate.get(date);
    const marks: string[] = [];
    for (const s of stores) {
      const p = day?.stores[s];
      if (p === null) delete held[s];
      else if (p) {
        if (held[s] !== p.unitPrice) marks.push(s);
        held[s] = p.unitPrice;
      }
    }
    return { date, prices: { ...held }, marks };
  });
}
