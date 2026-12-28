"use client";

import { usePathname } from "next/navigation";
import { ReportForm } from "./ReportError";

/**
 * "Reportar um problema", at the foot of every page (layout.tsx, 28 December
 * 2026): for what is not about one comparison - the basket, a page that fails, a
 * food that is missing. Only the page's address goes with it, without what
 * follows the "?" (a basket's contents).
 */
export default function ReportProblem() {
  const page = usePathname();
  // Keyed by page: the foot stays when the visitor moves on, and a form already
  // sent, or half written about another page, must not stay with it.
  return (
    <ReportForm
      key={page}
      title="Reportar um problema"
      about="site"
      hidden={{ page }}
      comment={{ label: "O que aconteceu, ou o que falta?", required: true }}
    />
  );
}
