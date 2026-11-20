/** D-097. File types and size the library takes from an upload. Client-safe, so the picker says the same as the server. */
export const UPLOAD_TYPES = [".pdf", ".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".csv", ".txt", ".md", ".png", ".jpg", ".jpeg", ".msg"] as const;
export const UPLOAD_MAX_MB = 40;
export const UPLOAD_MAX_BYTES = UPLOAD_MAX_MB * 1024 * 1024;

/** D-533. The types Add a submitted proposal takes: Word, Excel and PDF. The reader for each is in `retrieve/import/proposal-formats.ts`. */
export const PROPOSAL_TYPES = [".docx", ".xlsx", ".pdf"] as const;
