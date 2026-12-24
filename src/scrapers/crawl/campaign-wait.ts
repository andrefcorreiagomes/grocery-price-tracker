import { prisma } from "../../lib/db";
import { scrapePingoDoce } from "../pingodoce";
import { StoreRefusingError, sleep } from "../http";

/**
 * Wait for Pingo Doce's new promotions on the morning they change (assumption
 * 8.118, 24 December 2026).
 *
 * About 2,000 of its promotions end on the same day, usually a Monday, and the
 * new ones are not on its pages yet when the night reads them just after
 * midnight. Measured on the 8 change days from 27 October to 15 December 2026:
 * between 1,729 and 2,236 promotions had stopped by the night of the change,
 * about half of those products (888 to 1,202) were on promotion again the next
 * night, and 1,509 to 2,280 promotions had started by then. So for a whole day
 * the site showed prices nobody was charged: on 15 December, 82 of 673
 * comparison rows were wrong, 21% too dear on average.
 *
 * So on such a day the reading waits for the new promotions. The day is found
 * from the end dates the pages gave, not from the weekday: on Tuesday 22
 * December 2026 nothing changed, because those promotions ran to Sunday 27.
 *
 * How it knows they have started: it opens a sample of the products whose
 * promotion ended yesterday. At midnight some already have a new one (17 to 22%
 * of all promotions carried on through past changes, long ones included);
 * once the change is made about half do. If it is not made yet, it looks each
 * hour at the ones that had none, and goes on when several have one, or at
 * noon whatever it finds.
 */

/** Fewer promotions than this ending yesterday is an ordinary day (a change day has about 2,000). */
export const CHANGE_DAY_MIN = 500;
export const SAMPLE_SIZE = 40;
/** At the first look: this many of the sample on promotion means the change is already made. */
export const STARTED_AT_FIRST_LOOK = 15;
/** Later: this many of those that had none, now on promotion. */
export const STARTED_LATER = 5;
export const LOOK_EVERY_MS = 60 * 60_000;
/** Local hour (Lisbon, on the server) at which the reading goes on whatever the sample says. */
export const LATEST_HOUR = 12;

/** Yesterday, as the pages' end dates are stored: midnight UTC of the calendar day in local time. */
export function endedYesterday(now: Date): Date {
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - 1));
}

export type Look = { id: string; onPromotion: boolean | null };

/** Whether a look shows the new promotions have started. Pure, for the checks. */
export function changeMade(look: Look[], first: boolean): boolean {
  return look.filter((l) => l.onPromotion === true).length >= (first ? STARTED_AT_FIRST_LOOK : STARTED_LATER);
}

export function tooLateToWait(now: Date): boolean {
  return now.getHours() >= LATEST_HOUR;
}

export interface CampaignWait {
  /** promotions that ended yesterday, by the pages' own end dates */
  ended: number;
  waitedMinutes: number;
  /** "ordinary day", "started" or "gave up" */
  outcome: "ordinary day" | "started" | "gave up";
}

/** Evenly spread over the list, so one brand or shelf does not fill the sample. */
export function spreadSample<T>(all: T[], size: number): T[] {
  if (all.length <= size) return all;
  return Array.from({ length: size }, (_, i) => all[Math.floor((i * all.length) / size)]);
}

async function look(products: { id: string; url: string }[]): Promise<Look[]> {
  const out: Look[] = [];
  for (const p of products) {
    try {
      out.push({ id: p.id, onPromotion: (await scrapePingoDoce(p.url)).onPromotion ?? false });
    } catch (e) {
      if (e instanceof StoreRefusingError) throw e;
      out.push({ id: p.id, onPromotion: null });
    }
  }
  return out;
}

export async function waitForNewPromotions(
  log: (line: string) => void = console.log,
  deps: { look: typeof look; sleep: (ms: number) => Promise<void>; now: () => Date } = { look, sleep, now: () => new Date() }
): Promise<CampaignWait> {
  const started = deps.now();
  const ended = await prisma.catalogueProduct.findMany({
    where: { store: "PINGO_DOCE", delistedAt: null, unavailableAt: null, onPromotion: true, promoEndsAt: endedYesterday(started) },
    select: { storeProductId: true, url: true },
    orderBy: { storeProductId: "asc" },
  });
  const minutes = () => Math.round((deps.now().getTime() - started.getTime()) / 60_000);
  if (ended.length < CHANGE_DAY_MIN) {
    log(`new promotions: ordinary day, ${ended.length} promotion(s) ended yesterday; no waiting`);
    return { ended: ended.length, waitedMinutes: 0, outcome: "ordinary day" };
  }
  log(`new promotions: ${ended.length.toLocaleString()} promotions ended yesterday; looking whether the new ones have started`);

  let waiting = spreadSample(ended.map((p) => ({ id: p.storeProductId, url: p.url })), SAMPLE_SIZE);
  for (let n = 0; ; n++) {
    const seen = await deps.look(waiting);
    const on = seen.filter((l) => l.onPromotion === true).length;
    const clock = deps.now().toTimeString().slice(0, 5);
    log(`  ${clock}: ${on} of ${waiting.length} ${n === 0 ? "sampled products" : "that had none"} are on promotion`);
    if (changeMade(seen, n === 0)) {
      log(`new promotions: started, seen at ${clock} after waiting ${minutes()} min`);
      return { ended: ended.length, waitedMinutes: minutes(), outcome: "started" };
    }
    // The first look only says which had a new promotion already; later ones
    // are judged on the rest, and keep the ones that change meanwhile.
    if (n === 0) {
      const already = new Set(seen.filter((l) => l.onPromotion === true).map((l) => l.id));
      waiting = waiting.filter((p) => !already.has(p.id));
    }
    if (tooLateToWait(deps.now())) {
      log(`WARN: new promotions: not seen by ${clock}; reading Pingo Doce anyway, its promotion prices may be a day late`);
      return { ended: ended.length, waitedMinutes: minutes(), outcome: "gave up" };
    }
    await deps.sleep(LOOK_EVERY_MS);
  }
}
