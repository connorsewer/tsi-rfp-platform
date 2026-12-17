import { extensionOf } from "@/lib/retrieve/import/document-classify";

/** D-097. File types and size the library takes from an upload. Client-safe, so the picker says the same as the server. */
export const UPLOAD_TYPES = [".pdf", ".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".csv", ".txt", ".md", ".png", ".jpg", ".jpeg", ".msg"] as const;
export const UPLOAD_MAX_MB = 40;
export const UPLOAD_MAX_BYTES = UPLOAD_MAX_MB * 1024 * 1024;

/** Why the library won't take a file of this name and size, in the page's words, or null when it will. The picker and the server say the same. */
export function uploadProblem(file_name: string, size_bytes: number): string | null {
  const ext = extensionOf(file_name);
  if (!(UPLOAD_TYPES as readonly string[]).includes(ext)) return `${ext || "Files without an extension"} cannot go in the library. Add a PDF, Word, Excel, PowerPoint, image or text file.`;
  if (!size_bytes) return "That file is empty.";
  if (size_bytes > UPLOAD_MAX_BYTES) return `That file is ${Math.round(size_bytes / 1024 / 1024)} MB. The library takes files up to ${UPLOAD_MAX_MB} MB.`;
  return null;
}

/** D-533. The types Add a submitted proposal takes: Word, Excel and PDF. The reader for each is in `retrieve/import/proposal-formats.ts`. */
export const PROPOSAL_TYPES = [".docx", ".xlsx", ".pdf"] as const;
