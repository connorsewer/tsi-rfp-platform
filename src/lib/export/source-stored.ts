import fs from "node:fs";

/**
 * D-431. The buyer's file a package item points at is still on this site's disk. Export's row and the
 * questionnaire route both ask this, so a row never offers a download the route cannot fill, and the
 * route never serves a filled copy kept from before the source went.
 */
export function sourceStored(reference: string | null | undefined): boolean {
  if (!reference) return false;
  try {
    return fs.statSync(reference).isFile();
  } catch {
    return false;
  }
}

/** D-431: what Export says, on the row and in its notice, when the buyer's workbook is gone. Changes once a person can put the file back. */
export const WORKBOOK_MISSING = "Signet no longer has this workbook, so it cannot fill it. Ask a super admin.";
/** D-431: what Export says when a fill fails for any other reason. */
export const WORKBOOK_NOT_FILLED = "Signet could not fill this workbook. Try again, and ask a super admin if it happens again.";

export const EXPORT_NOTICES = { workbook_missing: WORKBOOK_MISSING, workbook_not_filled: WORKBOOK_NOT_FILLED } as const;
export type ExportNotice = keyof typeof EXPORT_NOTICES;
export const exportNotice = (v: unknown): ExportNotice | null => (typeof v === "string" && v in EXPORT_NOTICES ? (v as ExportNotice) : null);
