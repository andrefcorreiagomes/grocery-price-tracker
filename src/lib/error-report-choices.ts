/**
 * The fixed choices of the report forms, shared by the forms in the visitor's
 * browser and the checks on the server (error-reports.ts). Kept
 * apart because the form must not load the server's file code.
 */
export const REASONS = {
  produto: "Produto errado ou não comparável",
  preco: "Preço errado",
  tamanho: "Tamanho ou peso errado",
  outro: "Outro",
} as const;
export type Reason = keyof typeof REASONS;

/**
 * What a report is about: a comparison, one identical product at several stores,
 * or the site itself ("Reportar um problema", at the foot of every page).
 */
export type ReportAbout = "comparison" | "product" | "site";

export const COMMENT_MAX = 500;
