"use client";

import { useActionState, type ReactNode } from "react";
import { sendErrorReport, type ReportState } from "@/app/report-action";
import { COMMENT_MAX, REASONS, type Reason, type ReportAbout } from "@/lib/error-report-choices";
import { STORE_LABELS, type Store } from "@/lib/stores";
import styles from "./ReportError.module.css";

const START: ReportState = { status: "idle", message: "" };

/**
 * The server's answer, or a calm message when the request itself fails - a
 * dropped connection, a new version of the site, or a request over the 16 kB
 * limit (only possible by getting round the comment box's own limit). Without
 * this the error would replace the whole page (found in testing, 4 November
 * 2026).
 */
async function send(previous: ReportState, form: FormData): Promise<ReportState> {
  try {
    return await sendErrorReport(previous, form);
  } catch {
    return { status: "error", message: "Não foi possível enviar o aviso. Recarregue a página e tente de novo." };
  }
}

/**
 * A report form, closed until asked for. No name or email. What it is about
 * travels in hidden fields and is checked again on the server.
 */
export function ReportForm({
  title,
  about,
  hidden,
  comment,
  children,
}: {
  title: string;
  about: ReportAbout;
  /** the hidden fields that say which comparison, product or page */
  hidden: Record<string, string>;
  comment: { label: string; required: boolean };
  /** the questions before the comment */
  children?: ReactNode;
}) {
  const [state, submit, pending] = useActionState(send, START);
  return (
    <details className={styles.report}>
      <summary>{title}</summary>
      {state.status === "sent" ? (
        <p className={styles.sent} role="status">
          {state.message}
        </p>
      ) : (
        <form action={submit} className={styles.form}>
          <input type="hidden" name="about" value={about} />
          {Object.entries(hidden).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          {/* The trap: hidden from people, filled in by programs. */}
          <div className={styles.trap} aria-hidden="true">
            <label>
              Website
              <input type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
            </label>
          </div>

          {children}

          <label className={styles.field}>
            {comment.label}
            <textarea name="comment" maxLength={COMMENT_MAX} rows={3} required={comment.required} />
          </label>
          <p className={styles.hint}>Não precisa de deixar nome nem email.</p>

          {state.status === "error" && (
            <p className={styles.error} role="alert">
              {state.message}
            </p>
          )}
          <button type="submit" disabled={pending}>
            {pending ? "A enviar…" : "Enviar"}
          </button>
        </form>
      )}
    </details>
  );
}

/**
 * "Reportar um erro" under each comparison (the owner's option A, 4 November
 * 2026) and under each identical product (28 December 2026): there the mistake
 * that matters most is two products that are not the same.
 */
export default function ReportError({
  foodType,
  stores,
  ...subject
}: { foodType: string; stores: Store[] } & ({ comparison: string } | { products: string })) {
  const product = "products" in subject;
  const label = (reason: Reason) => (product && reason === "produto" ? "Não é o mesmo produto" : REASONS[reason]);
  return (
    <ReportForm
      title="Reportar um erro"
      about={product ? "product" : "comparison"}
      hidden={{ foodType, ...subject }}
      comment={{ label: "Comentário (opcional)", required: false }}
    >
      <label className={styles.field}>
        Loja
        <select name="store" defaultValue="">
          <option value="">{product ? "Todas as lojas" : "Toda a comparação"}</option>
          {stores.map((s) => (
            <option key={s} value={s}>
              {STORE_LABELS[s]}
            </option>
          ))}
        </select>
      </label>

      <fieldset className={styles.field}>
        <legend>O que está errado?</legend>
        {(Object.keys(REASONS) as Reason[]).map((value) => (
          <label key={value} className={styles.choice}>
            <input type="radio" name="reason" value={value} required /> {label(value)}
          </label>
        ))}
      </fieldset>
    </ReportForm>
  );
}
