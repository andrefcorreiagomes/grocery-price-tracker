import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSelection } from "../lib/cabaz";
import { FRESH_MS, keep, keptCount, MAX_KEPT, OLDEST_MS } from "../lib/kept";
import { comparisonHistory, foodList, foodPage } from "../lib/page-data";
import { getComparableFoodTypes } from "../lib/grupos";
import { STORE_ORDER } from "../lib/stores";

/**
 * How the site answers visitors (28 December 2026): the answers kept in memory,
 * unusual addresses, and text that can be read. Reads the catalogue, writes
 * nothing.
 */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? "   " + detail : ""}`);
}

export async function verifySite(): Promise<number> {
  failures = 0;
  let readings = 0;
  const read = async () => {
    await new Promise((r) => setTimeout(r, 5));
    return ++readings;
  };
  const at = (now: number) => keep("test", read, now);
  const together = await Promise.all(Array.from({ length: 20 }, () => at(0)));
  check("20 visitors together wait for one reading", readings === 1 && together.every((v) => v === 1));
  check("the next one is answered from memory", (await at(FRESH_MS - 1)) === 1 && readings === 1);
  const stale = await at(FRESH_MS);
  await new Promise((r) => setTimeout(r, 30));
  check("after ten minutes: answered at once, and renewed behind it", stale === 1 && (await at(FRESH_MS + 1)) === 2);
  check("after an hour: nobody is given the old answer", (await at(FRESH_MS + OLDEST_MS)) === 3);

  const fails = async (): Promise<number> => {
    throw new Error("the check's own error");
  };
  const quiet = console.error;
  console.error = () => {};
  const kept = await keep("test", fails, 2 * FRESH_MS + OLDEST_MS);
  await new Promise((r) => setTimeout(r, 5));
  console.error = quiet;
  check("a renewal that fails leaves the last answer standing", kept === 3);
  const failed = await keep("broken", fails).then(() => false, () => true);
  check("a first reading that fails is an error, and is tried again", failed && (await keep("broken", async () => 7)) === 7);
  const before = keptCount();
  await keep("nothing", async () => null);
  check("an address with no page is not kept", keptCount() === before);
  for (let i = 0; i <= MAX_KEPT; i++) await keep(`many ${i}`, async () => i);
  check("the memory has a limit", keptCount() === MAX_KEPT, `${MAX_KEPT} answers`);

  const all = await foodList(STORE_ORDER);
  const two = await foodList(STORE_ORDER.slice(1));
  check("an answer made with a store shown is never given with it hidden",
    all.some((e) => e.winners.includes(STORE_ORDER[0])) && !two.some((e) => e.winners.includes(STORE_ORDER[0])));
  check("the answer kept is the one the database gives", JSON.stringify(all) === JSON.stringify(await getComparableFoodTypes(STORE_ORDER)));

  check("an invented food or comparison is no page",
    (await foodPage("nao-existe", STORE_ORDER)) === null && (await comparisonHistory("arroz", "invented~~kg", STORE_ORDER)) === null);
  check("a basket given twice in the address is one basket",
    parseSelection(["arroz:2", "leite,arroz"]).map((i) => `${i.productId}:${i.quantity}`).join() === "arroz:2,leite:1");

  // Grey text: 65% of the text colour gives at least 4.5:1 on both backgrounds.
  const src = path.resolve("src");
  const pale = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".css"))
    .flatMap((f) =>
      [...readFileSync(path.join(src, f), "utf8").matchAll(/(?:^|\n)[ \t]*color: color-mix\(in srgb, var\(--foreground\) (\d+)%/g)]
        .filter((m) => Number(m[1]) < 65)
        .map((m) => `${f} ${m[1]}%`)
    );
  check("no text is too pale to read", pale.length === 0, pale.slice(0, 3).join("; "));
  return failures;
}

if (process.argv[1]?.endsWith("verify-site.ts")) {
  verifySite().then((n) => {
    console.log(n === 0 ? "\nall passed" : `\n${n} FAILED`);
    process.exit(n === 0 ? 0 : 1);
  });
}
