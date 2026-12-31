import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  comparisonSlug,
  MAX_NAMED_GROUPS,
  type FoodTypePage as FoodPage,
  type NamedGroups,
} from "@/lib/grupos";
import { showsOwnBrandRow, type ComparisonGroup } from "@/lib/comparison-groups";
import { foodPage, freshness as collected } from "@/lib/page-data";
import { inStores, STORE_LABELS, storeCountWord, type Store } from "@/lib/stores";
import { shownStores } from "@/lib/hidden-stores";
import { noPriceReason, type Cell, type ComparableProduct, type NoPriceReason } from "@/lib/comparison";
import { euros } from "@/lib/money";
import { packLine, storeLink } from "@/lib/pack";
import { promotionOf, shortDay, type Promotion } from "@/lib/promotion";
import styles from "./page.module.css";
import PricesCollected from "@/components/PricesCollected";
import ReportError from "@/components/ReportError";

// Made at each visit, because the stores shown can change at any moment
// (hidden-stores.ts); the prices come from memory (page-data.ts).
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ foodType: string }> };

async function pageOf(params: Props["params"], stores: Store[]) {
  return foodPage(decodeURIComponent((await params).foodType), stores);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const stores = shownStores();
  const page = await pageOf(params, stores);
  if (!page) return {};
  return {
    title: `${page.label}: comparar preços`,
    description: `${page.label}: o produto mais barato ${inStores(stores)}, comparado ao quilo, ao litro ou à unidade.`,
  };
}

const UNIT_LABEL: Record<string, string> = { kg: "kg", l: "L", un: "un" };

const NO_PRICE: Record<Exclude<NoPriceReason, "other-unit">, string> = {
  "tin-drained": "Não comparável: a loja só indica o peso escorrido",
  "tin-full": "Não comparável: a loja só indica o peso total",
  "in-doubt": "Não comparável: o peso indicado pela loja está por confirmar",
  "no-size": "Sem peso indicado",
};
const SOLD_BY: Record<string, string> = { kg: "Vendido ao peso (kg)", l: "Vendido ao volume (L)", un: "Vendido à unidade" };

/** "Encontrámos 5 produtos iguais..., mas hoje nenhum pode ser comparado: ..." with the reasons that apply. */
function whyNoneCompared(named: NamedGroups): string {
  const reasons: [number, string, string][] = [
    [named.notForSale, "não está à venda em duas cadeias ao mesmo tempo", "não estão à venda em duas cadeias ao mesmo tempo"],
    [named.noSize, "não tem o peso indicado numa das lojas", "não têm o peso indicado numa das lojas"],
    [named.otherMeasure, "é medido de forma diferente em cada loja", "são medidos de forma diferente em cada loja"],
  ];
  const real = reasons.filter(([n]) => n > 0);
  if (real.length === 1) return real[0][0] === 1 ? real[0][1] : real[0][2];
  return real.map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join("; ");
}

/**
 * One store's answer.
 *
 * The three kinds must LOOK different, which is the whole reason `Cell` is a
 * union rather than a nullable price. "Indisponível" and "sem peso indicado" are
 * different facts - the first says the chain's site has no price for this food, the
 * second says it does but we cannot work out a price per kilo - and rendering
 * both as an empty cell would be the page's most frequent lie. They are common,
 * not rare: about a tenth of Continente's products give no size (91% do,
 * 22 October 2026).
 */
function StoreCell({ cell, unit, best, notFound = false }: { cell: Cell; unit: string; best: boolean; notFound?: boolean }) {
  // In "the same product" only: we found no such product at this store. That is
  // about our search, not the store's stock, so it is not "Indisponível".
  if (notFound) {
    return (
      <div className={styles.cell}>
        <span className={styles.absent}>Não encontrámos este produto</span>
      </div>
    );
  }
  if (cell.kind === "not-stocked") {
    return (
      <div className={styles.cell}>
        {/* "Indisponível", not "Não vende" (the user's choice, 22 October
            2026): we know only that the store's site has no price for it
            today. It may still sell it in its shops. */}
        <span className={styles.absent}>Indisponível</span>
      </div>
    );
  }
  if (cell.kind === "no-size") {
    // Sized, but the other way: a food compared both per kilo and per litre
    // ("Kefir", "Maionese") showed "Sem peso indicado" for a jar sold by weight
    // in the ranking per litre, which blamed the store (29 October 2026).
    // A tin left out of a row of tins (src/lib/tin-weights.ts): the store sells
    // it, but gives only the other weight (the owner's choice, 10 November 2026).
    const reason = noPriceReason(cell.example, unit);
    return (
      <div className={styles.cell}>
        <span className={styles.unknown}>
          {reason === "other-unit" ? SOLD_BY[cell.example.unit ?? ""] ?? NO_PRICE["no-size"] : NO_PRICE[reason]}
        </span>
        <span className={styles.product}>{cell.example.name}</span>
        <ProductFoot product={cell.example} unit={unit} />
      </div>
    );
  }
  const promo = promotionOf(cell.product);
  return (
    <div className={`${styles.cell} ${best ? styles.best : ""}`}>
      <span className={styles.figure}>
        {euros(cell.unitPrice)} €<span className={styles.per}>/{UNIT_LABEL[unit]}</span>
      </span>
      {/* In words too: a darker frame alone says nothing to who cannot see it. */}
      {best && <span className={styles.bestWord}>preço mais baixo</span>}
      {/* The product is NAMED on purpose: a number alone cannot tell you that
          the cheapest "queijo" is a children's dessert. */}
      <span className={styles.product}>{cell.product.name}</span>
      <ProductFoot product={cell.product} unit={unit} />
      {/* A weight the store does not show, placed from another store's label
          or by a checked judgement: always said (assumption 8.28, 10 November 2026). */}
      {cell.product.weightNote && <span className={styles.weightNote}>{cell.product.weightNote}</span>}
      {promo && <PromoMark promo={promo} unit={unit} />}
    </div>
  );
}

/**
 * Under the name: what the pack costs and holds, and a link to the product at
 * the store so anyone can check (src/lib/pack.ts). A separate small link, not
 * the name itself: on a phone the name is too easy to tap by mistake.
 */
function ProductFoot({ product, unit }: { product: ComparableProduct; unit: string }) {
  const line = packLine(product, unit);
  const href = storeLink(product.url);
  if (!line && !href) return null;
  return (
    <span className={styles.foot}>
      {line && <span>{line}</span>}
      {href && (
        <a className={styles.storeLink} href={href} target="_blank" rel="noopener noreferrer nofollow">
          ver no site ↗
        </a>
      )}
    </span>
  );
}

/**
 * The store marks this price as a promotion. Amber rather than another green:
 * a price can be both the cheapest AND discounted, two different claims that
 * must stay separately readable - and the word says it, not the colour alone.
 */
function PromoMark({ promo, unit }: { promo: Promotion; unit: string }) {
  return (
    <span className={styles.promo}>
      promoção
      {/* All three give the price before; only Pingo Doce the end. Said as the
          store's claim (assumption 1.9): of the crossed-out prices on show on 24
          December 2026, 25% of Continente's and 16% of Auchan's were never the
          price on any night we had read. */}
      {promo.regularUnitPrice !== null && (
        <span className={styles.promoDetail}>
          antes, segundo a loja: <s>{euros(promo.regularUnitPrice)} €/{UNIT_LABEL[unit]}</s>
        </span>
      )}
      {promo.endsOn && <span className={styles.promoDetail}>até {shortDay(promo.endsOn)}</span>}
    </span>
  );
}

function Comparison({
  title,
  note,
  cells,
  unit,
  winners,
  stores,
}: {
  title: string;
  note: string;
  cells: Map<string, Cell>;
  unit: string;
  winners: string[];
  stores: Store[];
}) {
  return (
    <section className={styles.group}>
      <h3>{title}</h3>
      <p className={styles.note}>{note}</p>
      <div className={styles.stores}>
        {stores.map((store) => (
          <div key={store} className={styles.store}>
            <span className={styles.storeName}>{STORE_LABELS[store]}</span>
            <StoreCell cell={cells.get(store) as Cell} unit={unit} best={winners.includes(store)} />
          </div>
        ))}
      </div>
    </section>
  );
}

const UNIT_WORDS: Record<string, string> = { kg: "ao peso", l: "ao volume", un: "à unidade" };

/**
 * One comparison: products of the same sub-kind and labels, in one unit. The
 * heading names exactly what is being compared ("Peito · Congelado"), because
 * the point of the groups is that the page never sets fresh chicken breast
 * against a frozen whole chicken.
 */
function GroupBlock({
  group,
  showUnit,
  kindId,
  stores,
}: {
  group: ComparisonGroup;
  showUnit: boolean;
  kindId: string;
  stores: Store[];
}) {
  return (
    <section className={styles.unitBlock} id={anchor(group.key)}>
      <h2 className={styles.groupHeading}>
        {group.title}
        {showUnit && <span className={styles.unitWord}> ({UNIT_WORDS[group.unit]})</span>}
        <span className={styles.groupCount}>
          {group.products} produto{group.products === 1 ? "" : "s"}
        </span>
      </h2>
      {group.tinBasis && (
        <p className={styles.tinBasis}>
          {/* Every tin of a row by the same weight (the owner's choice, 10
              November 2026; src/lib/tin-weights.ts). */}
          {group.tinBasis === "drained"
            ? "Latas e frascos comparados pelo peso escorrido (sem o líquido)."
            : "Latas e frascos comparados pelo peso total (com o líquido)."}
        </p>
      )}
      <Link
        href={`/grupos/${encodeURIComponent(kindId)}/historico/${comparisonSlug(group)}`}
        className={styles.historyLink}
      >
        Evolução do preço →
      </Link>
      <Comparison
        title="O mais barato de cada loja"
        note="O produto mais barato desta comparação em cada cadeia, seja de que marca for."
        cells={group.cheapest}
        unit={group.unit}
        winners={group.winners}
        stores={stores}
      />
      {/* Only when two chains or more can be priced in it, as every comparison:
          a row of "Não vende" or "Vendido ao peso" alone compares nothing. */}
      {showsOwnBrandRow(group) && (
        <Comparison
          title="Marca própria"
          note="A marca da própria cadeia. Pode dar um vencedor diferente do de cima."
          cells={group.ownBrand}
          unit={group.unit}
          winners={group.ownBrandWinners}
          stores={stores}
        />
      )}
      <ReportError foodType={kindId} comparison={group.key} stores={stores} />
    </section>
  );
}

/** The products behind an identical product's prices, "CONTINENTE:123 AUCHAN:456", for its error report. */
function productsOf(cells: Map<string, Cell>): string {
  return [...cells.values()]
    .flatMap((c) => (c.kind === "price" ? [c.product] : c.kind === "no-size" ? [c.example] : []))
    .map((p) => `${p.store}:${p.storeProductId}`)
    .join(" ");
}

/** "This exact thing I buy - where is it cheaper?" - the confirmed identical products. */
function NamedBlock({
  named,
  unit,
  showUnit,
  kindId,
  stores,
}: {
  named: NamedGroups;
  unit: string;
  showUnit: boolean;
  kindId: string;
  stores: Store[];
}) {
  if (named.found === 0) return null;
  return (
    <section className={styles.group}>
      <h3>
        O mesmo produto em várias cadeias
        {showUnit && <span className={styles.unitWord}> ({UNIT_WORDS[unit]})</span>}
      </h3>
      <p className={styles.note}>
        Produtos que confirmámos ser exactamente o mesmo artigo em duas
        {stores.length > 2 && ` ou ${storeCountWord(stores.length)}`} cadeias, pelo código de barras
        {stores.includes("PINGO_DOCE") &&
          "; no Pingo Doce, que não publica códigos de barras, pela marca, pelo tamanho e pelo nome"}
        .
        {named.comparable > 0 && " Ordenados pela maior diferença de preço."}
      </p>
      {named.shown.map((g) => (
        <div key={g.id} className={styles.named}>
          <h4 className={styles.namedTitle}>{g.name}</h4>
          <div className={styles.stores}>
            {stores.map((store) => (
              <div key={store} className={styles.store}>
                <span className={styles.storeName}>{STORE_LABELS[store]}</span>
                <StoreCell cell={g.cells.get(store) as Cell} unit={unit} best={g.winners.includes(store)} notFound={g.notFound.includes(store)} />
              </div>
            ))}
          </div>
          <ReportError foodType={kindId} products={productsOf(g.cells)} stores={stores} />
        </div>
      ))}
      {named.comparable === 0 && (
        <p className={styles.note}>
          {/* igual -> iguais, not "igualis": Portuguese -al pluralises to
              -ais. Written out rather than assembled from a stem. */}
          {named.found === 1
            ? "Encontrámos 1 produto igual em mais de uma cadeia, mas hoje não pode ser comparado:"
            : `Encontrámos ${named.found} produtos iguais em mais de uma cadeia, mas hoje nenhum pode ser comparado:`}{" "}
          {whyNoneCompared(named)}.
        </p>
      )}
      {named.comparable > MAX_NAMED_GROUPS && (
        <p className={styles.note}>
          Mostramos {MAX_NAMED_GROUPS} de {named.comparable} produtos iguais — os de maior diferença de preço.
        </p>
      )}
    </section>
  );
}

/** A comparison's key as a link target: letters, digits and hyphens only. */
function anchor(key: string): string {
  return "c-" + key.replace(/[^a-z0-9]+/gi, "-").replace(/-+$/, "");
}

/** The unit is worth naming when the same comparison exists in two units. */
function unitShown(groups: ComparisonGroup[], g: ComparisonGroup): boolean {
  return groups.some((o) => o !== g && o.title === g.title);
}

/**
 * A comparison, and after the last of a food's forms (sliced or not, fillets or
 * whole fish) the cheapest per kilo in any of them - the forms are compared
 * apart, and this still answers the question across them (29 October 2026).
 */
function GroupBlockWithAnyForm({ g, page, stores }: { g: ComparisonGroup; page: FoodPage; stores: Store[] }) {
  const line = page.anyForm.find((a) => a.afterKey === g.key);
  return (
    <>
      <GroupBlock group={g} showUnit={unitShown(page.groups, g)} kindId={page.id} stores={stores} />
      {line && (
        <p className={styles.note}>
          Em qualquer forma ({line.titles.join(", ")}), o mais barato ao{" "}
          {line.unit === "kg" ? "quilo" : line.unit === "l" ? "litro" : "unidade"} é{" "}
          <strong>{line.productName}</strong> no {STORE_LABELS[line.store as keyof typeof STORE_LABELS]}, a{" "}
          {euros(line.unitPrice)} €/{UNIT_LABEL[line.unit]}.
        </p>
      )}
    </>
  );
}

export default async function FoodTypePage({ params }: Props) {
  const stores = shownStores();
  const [page, freshness] = await Promise.all([pageOf(params, stores), collected(stores)]);
  if (!page) notFound();

  return (
    <main className={styles.main}>
      <Link href="/grupos" className={styles.back}>
        ← Todos os alimentos
      </Link>
      {page.category && (
        <p className={styles.category}>
          <Link href={`/categoria/${page.category.id}`}>{page.category.label}</Link>
        </p>
      )}
      <h1>{page.label}</h1>
      <p className={styles.count}>
        {page.productCount} produto{page.productCount === 1 ? "" : "s"} nas cadeias
        {page.groups.length > 1 && ` · ${page.groups.length} comparações`}
      </p>

      {page.groups.length > 1 && (
        <nav className={styles.contents} aria-label="Comparações nesta página">
          {page.groups.map((g) => (
            <a key={g.key} href={`#${anchor(g.key)}`}>
              {g.title}
              {unitShown(page.groups, g) && ` (${UNIT_WORDS[g.unit]})`}
            </a>
          ))}
        </nav>
      )}

      {page.groups.map((g) => (
        <GroupBlockWithAnyForm key={g.key} g={g} page={page} stores={stores} />
      ))}

      {page.groups.length === 0 && (
        <p className={styles.note}>
          Nenhuma comparação é possível para já: é preciso que duas cadeias
          vendam o mesmo tipo de produto e indiquem o peso ou o volume.
        </p>
      )}

      {page.notCompared > 0 && page.groups.length > 0 && (
        <p className={styles.note}>
          {page.notCompared} produto{page.notCompared === 1 ? " fica" : "s ficam"} de fora:
          de tipos que só uma cadeia vende, sem peso indicado, de linhas contra o
          desperdício, ou que não cabe{page.notCompared === 1 ? "" : "m"} em nenhum dos tipos acima.
        </p>
      )}

      {page.named.map((n) => (
        <NamedBlock key={n.unit} named={n.groups} unit={n.unit} showUnit={page.named.length > 1} kindId={page.id} stores={stores} />
      ))}

      {/* Per chain, not one date: they genuinely differ, and comparing a price
          from today against one from last week deserves to say so. */}
      <footer className={styles.footer}>
        <PricesCollected freshness={freshness} />
      </footer>
    </main>
  );
}
