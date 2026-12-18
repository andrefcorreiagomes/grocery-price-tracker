import { FOOD_NAME, NOT_FOOD_NAME } from "../../data/classifier-words";
import { classifyFoodType } from "./food-types";
import { sectionOf } from "./store-sections";
import { stripAccents } from "./text";

/** Does the name alone say food, though not which kind (FOOD_NAME)? */
export function namesFood(name: string): boolean {
  const plain = stripAccents(name).toLowerCase().trim();
  return FOOD_NAME.test(plain) && !NOT_FOOD_NAME.test(plain);
}

/**
 * Should a product go into the catalogue? The one rule every crawl applies,
 * read from data/store-sections.ts:
 *
 *   food section      yes, unless it is under a skip path
 *   mixed section     only when its name is recognised as a kind of food, or
 *                     begins with a word that only food begins with
 *   non-food section  no
 *   unknown section   no - and the crawl reports the section
 *
 * Every "no" carries its reason, so a crawl can list what it left out.
 */
export type KeepDecision =
  | { keep: true }
  | {
      keep: false;
      reason: "non-food section" | "unknown section" | "skipped sub-section" | "mixed aisle, not recognised as food";
      /** for a skipped sub-section, the path and why it is skipped */
      detail?: string;
    };

export function keepInCatalogue(store: string, categoryPath: string | null, name: string): KeepDecision {
  const v = sectionOf(store, categoryPath);
  if (v.kind === "unknown") return { keep: false, reason: "unknown section" };
  if (v.kind === "non-food") return { keep: false, reason: "non-food section" };
  if (v.skip) return { keep: false, reason: "skipped sub-section", detail: `${v.skip.path} (${v.skip.why})` };
  if (v.kind === "mixed" && classifyFoodType(name, store, categoryPath) === null && !namesFood(name)) {
    return { keep: false, reason: "mixed aisle, not recognised as food" };
  }
  return { keep: true };
}
