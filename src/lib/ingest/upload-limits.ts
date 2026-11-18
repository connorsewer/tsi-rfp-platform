/**
 * Client-safe (no db, no node:fs): upload forms import this to check a pick before sending it.
 *
 * Intake and Package › Files take any file type. The ceiling is the server-action body limit
 * in next.config.ts (`serverActions.bodySizeLimit`, `proxyClientMaxBodySize`), shared by every
 * file in one submission. next.config.ts and `shell/request-guard.ts` read the number from here, so
 * this file must stay free of imports.
 */
export const UPLOAD_LIMIT_MB = 50;
export const UPLOAD_LIMIT_BYTES = UPLOAD_LIMIT_MB * 1024 * 1024;

/** Longest note kept with a batch of added files ("Addendum 2", "Q&A answers from the portal"). */
export const ADD_FILES_NOTE_MAX = 200;

export function formatBytes(bytes: number): string {
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
