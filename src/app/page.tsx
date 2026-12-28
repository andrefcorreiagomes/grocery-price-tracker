import Link from "next/link";
import { foodList } from "@/lib/page-data";
import { shownStores } from "@/lib/hidden-stores";
import { inStores, storeCountWord } from "@/lib/stores";
import styles from "./page.module.css";

// Made at each visit, because the stores shown can change at any moment
// (hidden-stores.ts); the prices come from memory (page-data.ts).
export const dynamic = "force-dynamic";

export default async function Home() {
  const stores = shownStores();
  const entries = await foodList(stores);
  // Counted, not written in: the number changes whenever a kind of food is
  // added or set aside.
  const foodCount = new Set(entries.map((e) => e.id)).size;

  // The categories of the food tree, in its order, each with how many of its
  // kinds can be compared today. A category with none is left out rather than
  // shown as an empty page.
  const categories: { id: string; label: string; kinds: number }[] = [];
  for (const e of entries) {
    const last = categories[categories.length - 1];
    if (last && last.id === e.categoryId) last.kinds++;
    else categories.push({ id: e.categoryId, label: e.categoryLabel, kinds: 1 });
  }

  return (
    <main className={styles.main}>
      <h1>Poupa Fácil</h1>
      <p className={styles.subtitle}>
        Preços recolhidos diariamente {inStores(stores)}.
        Escolha uma categoria para comparar.
      </p>

      <Link href="/grupos" className={styles.cabazCard}>
        <span className={styles.cabazTitle}>Onde é mais barato?</span>
        <span className={styles.cabazSubtitle}>
          O preço de {foodCount} alimentos, das batatas ao azeite, nas {storeCountWord(stores.length)} cadeias
        </span>
      </Link>

      <Link href="/cabaz" className={styles.cabazCard}>
        <span className={styles.cabazTitle}>Montar o meu cabaz</span>
        <span className={styles.cabazSubtitle}>
          Escolha vários produtos e compare o total nas {storeCountWord(stores.length)} lojas
        </span>
      </Link>

      <div className={styles.grid}>
        {categories.map((category) => (
          <Link key={category.id} href={`/categoria/${category.id}`} className={styles.card}>
            {category.label}
            <span className={styles.cardCount}>
              {category.kinds} alimento{category.kinds === 1 ? "" : "s"}
            </span>
          </Link>
        ))}
      </div>
    </main>
  );
}
