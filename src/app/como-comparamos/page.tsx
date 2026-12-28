import type { Metadata } from "next";
import Link from "next/link";
import { shownStores } from "@/lib/hidden-stores";
import { STORE_LABELS, type Store } from "@/lib/stores";
import styles from "./page.module.css";

/**
 * "How we compare" (the owner's yes, 4 November 2026; the text is his to
 * approve). Plain facts only: each sentence must stay true of what the code
 * does - change it when the collection or the comparisons change. No personal
 * name or email (his rule: his personal address never appears in public).
 */
export const metadata: Metadata = {
  title: "Como comparamos",
  description: "De onde vêm os preços, de que zona são e como são comparados.",
};

// The stores shown can change (src/lib/hidden-stores.ts), so this page is made
// at each visit.
export const dynamic = "force-dynamic";

/**
 * Where each store's prices and stock are for. Measured: Pingo Doce's on 24
 * December 2026 (33 products, no postal code against Lisbon and Porto: every
 * price given was the same, and 7 of 21 for sale were out of stock in Porto);
 * Continente's delivery setting on 15 December 2026; Auchan's in its own terms,
 * read on 24 December 2026.
 */
const ZONES: Record<Store, { source: string; prices: string; stock: string }> = {
  CONTINENTE: {
    source: "a ligação oficial que a loja oferece a assistentes de inteligência artificial, com uma conta de cliente",
    prices: "Os das entregas em casa em Lisboa.",
    stock: "A das entregas em casa em Lisboa.",
  },
  PINGO_DOCE: {
    source: "o site, sem escolher morada",
    prices:
      "Os que o site mostra a todos. Nos produtos que verificámos em dezembro de 2026, eram iguais em Lisboa e no Porto.",
    stock: "A de Lisboa. No Porto, por exemplo, alguns produtos estavam esgotados.",
  },
  AUCHAN: {
    source: "o site, sem sessão iniciada",
    prices: "Os da Amadora. A loja indica que são apenas de referência.",
    stock: "A que o site mostra sem sessão iniciada.",
  },
};

/** "o Continente, o Pingo Doce e o Auchan" */
function named(stores: Store[], article: string): string {
  const each = stores.map((s) => `${article} ${STORE_LABELS[s]}`);
  return each.length < 2 ? each.join("") : `${each.slice(0, -1).join(", ")} e ${each[each.length - 1]}`;
}

export default function ComoComparamos() {
  const stores = shownStores();
  return (
    <main className={styles.main}>
      <Link href="/" className={styles.back}>
        ← Início
      </Link>
      <h1>Como comparamos</h1>

      <section>
        <h2>De onde vêm os preços</h2>
        <p>
          Todas as noites recolhemos os preços que {named(stores, "o")} publicam online. A data em que foram recolhidos
          aparece no fundo das páginas com preços.
        </p>
        <p>
          Os preços nas lojas físicas podem ser diferentes dos preços online. Descontos de cartão de cliente,
          cupões ou talões só estão incluídos quando o site os mostra no próprio preço.
        </p>
      </section>

      <section id="zona">
        <h2>De que zona são os preços</h2>
        <p>
          Da zona de Lisboa. Os preços e os produtos disponíveis podem ser diferentes na sua zona: confirme no site
          da loja antes de comprar.
        </p>
        <div className={styles.scroller}>
          <table className={styles.zones}>
            <thead>
              <tr>
                <th scope="col">Loja</th>
                <th scope="col">Onde lemos</th>
                <th scope="col">Preços</th>
                <th scope="col">Disponibilidade</th>
              </tr>
            </thead>
            <tbody>
              {stores.map((s) => (
                <tr key={s}>
                  <th scope="row">{STORE_LABELS[s]}</th>
                  <td>{ZONES[s].source.charAt(0).toUpperCase() + ZONES[s].source.slice(1)}.</td>
                  <td>{ZONES[s].prices}</td>
                  <td>{ZONES[s].stock}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>Comparamos o que é comparável</h2>
        <p>
          Cada comparação junta apenas produtos do mesmo tipo e da mesma forma: fresco com fresco, congelado com
          congelado, inteiro com inteiro, fatiado com fatiado. Comparamos o preço por quilo, por litro ou por
          unidade (nos ovos, por exemplo), para que embalagens de tamanhos diferentes possam ser comparadas.
        </p>
        <p>
          Nas conservas, usamos o peso escorrido quando a loja o indica. Debaixo de cada produto mostramos também
          o preço da embalagem e o seu tamanho, e uma ligação para a página do produto no site da loja, para que
          qualquer pessoa possa confirmar.
        </p>
        <p>
          As promoções aparecem tal como a loja as mostra, com o preço anterior riscado. Um produto que a loja
          indica como esgotado não conta como o mais barato.
        </p>
      </section>

      <section>
        <h2>O que significam as indicações</h2>
        <dl className={styles.terms}>
          <dt>Indisponível</dt>
          <dd>
            O site da loja não mostra hoje nenhum produto à venda nesta comparação. Não quer dizer que a loja
            nunca o venda: pode estar esgotado ou existir apenas nas lojas físicas.
          </dd>
          <dt>Sem peso indicado</dt>
          <dd>
            A loja vende o produto, mas não indica o peso ou o volume, por isso não é possível calcular o preço
            por quilo ou por litro.
          </dd>
          <dt>Marca própria</dt>
          <dd>O produto mais barato da marca da própria cadeia, que pode ser diferente do mais barato de todos.</dd>
        </dl>
      </section>

      <section>
        <h2>Independência</h2>
        <p>
          Este site é independente. Não tem qualquer ligação às cadeias de supermercados que compara, nem é pago por
          elas.
        </p>
      </section>

      <section>
        <h2>Encontrou um erro?</h2>
        <p>
          Em cada comparação, e em cada produto igual em várias cadeias, há uma ligação «Reportar um erro». Para
          qualquer outro problema, use «Reportar um problema», no fundo de todas as páginas. Não pedimos nome nem
          email. Cada aviso é lido e,
          se houver um erro, é corrigido.
        </p>
      </section>
    </main>
  );
}
