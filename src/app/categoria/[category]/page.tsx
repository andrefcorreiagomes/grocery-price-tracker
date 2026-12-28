import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import FoodTypeRows from "@/components/FoodTypeRows";
import { foodList, freshness as collected } from "@/lib/page-data";
import { categoryById } from "@/lib/food-tree";
import { shownStores } from "@/lib/hidden-stores";
import { inStores } from "@/lib/stores";
import styles from "./page.module.css";
import PricesCollected from "@/components/PricesCollected";

// Made at each visit, because the stores shown can change at any moment
// (hidden-stores.ts); the prices come from memory (page-data.ts).
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ category: string }> };

async function categoryOf(params: Props["params"]) {
  return categoryById(decodeURIComponent((await params).category));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const category = await categoryOf(params);
  if (!category) return {};
  return {
    title: `${category.label}: comparar preços`,
    description: `${category.label}: o preço mais baixo de cada alimento ${inStores(shownStores())}.`,
  };
}

/**
 * One category of the food tree (data/food-tree.ts): its kinds of food, each
 * with the cheapest price and chain of its main comparison - the same rows as
 * the full list on /grupos, one category at a time.
 */
export default async function CategoryPage({ params }: Props) {
  const category = await categoryOf(params);
  if (!category) notFound();

  const stores = shownStores();
  const [entries, freshness] = await Promise.all([foodList(stores), collected(stores)]);
  const rows = entries.filter((e) => e.categoryId === category.id);

  return (
    <main className={styles.main}>
      <Link href="/" className={styles.back}>
        ← Voltar às categorias
      </Link>
      <header className={styles.header}>
        <h1>{category.label}</h1>
        <p className={styles.lede}>
          {rows.length === 0
            ? "Nenhum alimento desta categoria pode ser comparado para já."
            : `${rows.length} alimento${rows.length === 1 ? "" : "s"} comparado${rows.length === 1 ? "" : "s"} ao quilo, ao litro ou à unidade. Escolha um para ver o mais barato de cada loja.`}
        </p>
      </header>

      {rows.length > 0 && <FoodTypeRows rows={rows} storeCount={stores.length} />}

      <footer className={styles.footer}>
        <PricesCollected freshness={freshness} />
      </footer>
    </main>
  );
}
