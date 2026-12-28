import type { Metadata } from "next";
import Link from "next/link";
import styles from "./message.module.css";

export const metadata: Metadata = { title: "Página não encontrada" };

/** Any address with no page, a food that is no longer compared included. */
export default function NotFound() {
  return (
    <main className={styles.main}>
      <h1>Página não encontrada</h1>
      <p>
        Este endereço não existe, ou o alimento já não pode ser comparado: é preciso que pelo menos duas lojas o
        tenham à venda.
      </p>
      <p className={styles.actions}>
        <Link href="/grupos">Ver todos os alimentos</Link>
        <Link href="/">Início</Link>
      </p>
    </main>
  );
}
