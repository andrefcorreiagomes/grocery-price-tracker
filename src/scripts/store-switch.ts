import { hiddenStores, hiddenStoresFile, shownStores, storeId, writeHiddenStores } from "../lib/hidden-stores";
import { STORE_LABELS, STORE_ORDER } from "../lib/stores";

/**
 * Hide one store on the site, or show it again (src/lib/hidden-stores.ts).
 *
 *   npm run store:hide -- continente
 *   npm run store:show -- continente
 *   npm run store:status
 *
 * Works from the next page anyone opens. Makes no request and touches neither
 * the database nor the nightly collection.
 */
function main() {
  const [action, ...words] = process.argv.slice(2);
  if (action === "hide" || action === "show") {
    const id = storeId(words.join(" "));
    if (id === null) {
      console.error(`Which store? One of: ${STORE_ORDER.map((s) => s.toLowerCase().replace("_", "-")).join(", ")}. Nothing changed.`);
      process.exit(1);
    }
    const rest = hiddenStores().filter((s) => s !== id);
    writeHiddenStores(action === "hide" ? STORE_ORDER.filter((s) => s === id || rest.includes(s)) : rest);
  } else if (action !== "status") {
    console.error("Say hide, show or status. Nothing changed.");
    process.exit(1);
  }
  // Read back from the file, not from what was meant to be written.
  const names = (list: readonly (keyof typeof STORE_LABELS)[]) => list.map((s) => STORE_LABELS[s]).join(", ") || "none";
  console.log(`Shown on the site: ${names(shownStores())}`);
  console.log(`Hidden: ${names(hiddenStores())}`);
  console.log(`(${hiddenStoresFile()})`);
  if (shownStores().length < 2) console.log("With fewer than two stores there is nothing to compare: every comparison disappears.");
}

main();
