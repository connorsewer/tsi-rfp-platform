/** D-089. File types and size the library takes from an upload. Client-safe, so the picker says the same as the server. */
export const UPLOAD_TYPES = [".pdf", ".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".csv", ".txt", ".md", ".png", ".jpg", ".jpeg", ".msg"] as const;
export const UPLOAD_MAX_MB = 40;
export const UPLOAD_MAX_BYTES = UPLOAD_MAX_MB * 1024 * 1024;
