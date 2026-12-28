"use client";

import styles from "./message.module.css";

/** Shown when a page fails. The cause is in the site's own log, never on the page. */
export default function PageError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className={styles.main}>
      <title>Erro — Poupa Fácil</title>
      <h1>Não foi possível mostrar esta página</h1>
      <p>O problema é nosso e costuma ser passageiro. Tente de novo dentro de momentos.</p>
      <p className={styles.actions}>
        <button type="button" onClick={() => retry()}>
          Tentar de novo
        </button>
        {/* A full load, not a Link: it starts afresh whatever failed. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/">Início</a>
      </p>
    </main>
  );
}
