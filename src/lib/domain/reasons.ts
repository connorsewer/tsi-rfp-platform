/**
 * D-545 (NB-4, Connor 18 Nov): a written reason is never required to move a bid. Where a person gives none,
 * the record says so in these words, the same way the kick-off waiver does (`NO_WAIVER_REASON`).
 */
export const NO_REASON = "No reason given.";

/** The person's reason, trimmed, or `NO_REASON` when they wrote none. */
export function reasonOrNone(text: string | null | undefined): string {
  const t = text?.trim();
  return t ? t : NO_REASON;
}
