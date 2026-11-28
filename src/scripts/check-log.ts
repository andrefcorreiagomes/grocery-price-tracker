/**
 * The names of the checks that failed, read from a check script's log, for the
 * nightly summary (summary.md): the morning review reads only the summary and the
 * end of the logs, and on 28 November 2026 it could say that one check had failed
 * but not which. A failed check prints "  FAIL  <name>   <detail>" (see check() in
 * the verify-*.ts scripts).
 *
 * Returns "" when no line failed, otherwise ": <first>; <second>; <third> (and N
 * more)", each cut to MAX_CHARS, with "|" replaced so that a summary table row
 * stays one row.
 */
export const MAX_SHOWN = 3;
export const MAX_CHARS = 200;

export function failedChecks(log: string): string {
  const lines = [...log.matchAll(/^[ \t]*FAIL[ \t]{2}(.+)$/gm)].map((m) =>
    m[1].replace(/\|/g, "/").replace(/\s+/g, " ").trim(),
  );
  if (lines.length === 0) return "";
  const shown = lines.slice(0, MAX_SHOWN).map((l) => (l.length > MAX_CHARS ? `${l.slice(0, MAX_CHARS - 3)}...` : l));
  const more = lines.length > MAX_SHOWN ? ` (and ${lines.length - MAX_SHOWN} more)` : "";
  return `: ${shown.join("; ")}${more}`;
}
