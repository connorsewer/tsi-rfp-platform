/**
 * Client-safe (no db, no node:fs): the limits on a file an expert or a writer adds to a reply. The
 * server (`expert-files.ts`, the upload routes, `shell/request-guard.ts`) and the pages that check a
 * pick before sending it all read these, so the browser, the server and the refusal name one size.
 */
export const EXPERT_FILE_MAX_MB = 15;
export const EXPERT_FILE_MAX_BYTES = EXPERT_FILE_MAX_MB * 1024 * 1024;
/** D-337b1: files one reply may carry, read or kept. */
export const EXPERT_FILES_PER_REPLY = 5;
