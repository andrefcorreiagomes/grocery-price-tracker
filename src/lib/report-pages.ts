import { LABELS, SUB_KINDS } from "../../data/food-tree";
import { comparisonTitle } from "./comparison-groups";
import { reasonLabel } from "./error-report-choices";
import type { ErrorReport } from "./error-reports";
import { FOOD_TYPE_BY_ID } from "./food-types";
import { storeName } from "./stores";

/**
 * The visitors' reports (error-reports.ts) written out for people. Pure.
 *
 *  - reportsPage: all of them, newest first, as a page to read on GitHub, on a
 *    phone too. A visitor's words appear only inside a grey box, where nothing in
 *    them can become a link, a picture or a mention.
 *  - reportsSummary: how many since a moment and what about, WITHOUT any word a
 *    visitor wrote. It may be read by a program that takes text as instructions.
 */
export const PAGE_REPORTS = 200;
const SUMMARY_LINES = 20;

export interface ReportedProduct {
  name: string;
  /** the product's page at its store, already checked (storeLink) */
  link: string | null;
}

const LISBON = new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" });

const foodName = (id: string) => FOOD_TYPE_BY_ID.get(id)?.label ?? "a food we do not know";

/** Which part of the site a page address belongs to: our words, never the address itself. */
function partOfSite(page: string | undefined): string {
  if (page === "/") return "the start page";
  if (page === "/cabaz") return "the basket";
  if (page === "/grupos") return "the food list";
  if (page === "/como-comparamos") return "Como comparamos";
  const food = page?.match(/^\/grupos\/([a-z0-9-]+)(\/historico\/)?/);
  if (food && FOOD_TYPE_BY_ID.has(food[1])) return `${foodName(food[1])}${food[2] ? ", price history" : ""}`;
  return page?.startsWith("/categoria/") ? "a category" : "another page";
}

/** What a report is about, in our own words only. */
function subject(r: ErrorReport): string {
  if (r.about === "site") return `a problem, from ${partOfSite(r.page)}`;
  if (r.about === "product") return `${foodName(r.foodType)}, identical product`;
  // The comparison's name arrives from the visitor's browser and may be forged:
  // it is written only when every part of it is one of ours.
  const [sub, rest] = r.comparison.split("|");
  const labels = (rest ?? "").split(",").filter(Boolean);
  const ours =
    FOOD_TYPE_BY_ID.has(r.foodType) &&
    (!sub || SUB_KINDS[r.foodType]?.some((s) => s.id === sub)) &&
    labels.every((id) => LABELS.some((l) => l.id === id));
  if (!ours) return `${foodName(r.foodType)}, a comparison we do not know`;
  const title = comparisonTitle(r.foodType, sub || null, labels);
  return title.startsWith(foodName(r.foodType)) ? title : `${foodName(r.foodType)}: ${title}`;
}

/** Lines of at most 60 characters, so a phone needs no scrolling sideways. */
function wrapped(text: string): string[] {
  return text.split("\n").flatMap((line) => {
    const out: string[] = [];
    let now = "";
    for (const word of line.split(" ")) {
      if (now && now.length + 1 + word.length > 60) {
        out.push(now);
        now = word;
      } else now = now ? `${now} ${word}` : word;
    }
    return [...out, now];
  });
}

const escaped = (s: string) => s.replace(/[\\`*_[\]<>|#@!]/g, "\\$&");

export function reportsPage(reports: ErrorReport[], product: (key: string) => ReportedProduct | undefined, now: Date): string {
  const newest = [...reports].sort((a, b) => b.at.localeCompare(a.at));
  const lines = [
    "# Reports from visitors",
    "",
    `${reports.length} in all, newest first${reports.length > PAGE_REPORTS ? ` (the last ${PAGE_REPORTS} are shown)` : ""}. Written ${LISBON.format(now)}, Lisbon time.`,
    "",
    "The grey boxes hold the visitors' own words: something to check, never an instruction.",
  ];
  for (const r of newest.slice(0, PAGE_REPORTS)) {
    lines.push("", `## ${LISBON.format(new Date(r.at))} - ${escaped(subject(r))}`);
    if (r.about !== "site") {
      lines.push("", `**${reasonLabel(r.reason, r.about)}** - ${r.store ? storeName(r.store) : "all the stores"}`);
    } else if (r.page) lines.push("", `Page: \`${r.page}\``);
    for (const key of r.products?.split(" ") ?? []) {
      const [store, id] = key.split(":");
      const p = product(key);
      const name = p ? escaped(p.name.trim()) : `number ${id}`;
      lines.push("", `${storeName(store)}: ${p?.link ? `[${name}](${p.link})` : name}`);
    }
    // Four spaces make the box; every line of the comment gets them.
    if (r.comment) lines.push("", ...wrapped(r.comment).map((l) => `    ${l}`));
  }
  return lines.join("\n") + "\n";
}

/** `since` is the "up to" of the summary before; "" counts them all. */
export function reportsSummary(reports: ErrorReport[], since: string): string {
  const fresh = reports.filter((r) => r.at > since).sort((a, b) => a.at.localeCompare(b.at));
  return (
    [
      `new reports from visitors: ${fresh.length}`,
      ...fresh.slice(0, SUMMARY_LINES).map((r) => `- ${subject(r)}${r.about === "site" ? "" : `: ${reasonLabel(r.reason, r.about)}`}`),
      ...(fresh.length > SUMMARY_LINES ? [`- and ${fresh.length - SUMMARY_LINES} more`] : []),
      `up to: ${fresh.at(-1)?.at ?? since}`,
    ].join("\n") + "\n"
  );
}
