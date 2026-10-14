import path from "node:path";
import { docxReader, textReader, xlsxReader } from "./office";
import { pdfReader, type PdfReaderOptions } from "./pdf";
import type { LayoutReader } from "./types";

const PDF = "application/pdf";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * The reader for a file's type: the one place that decides which reader takes the seat. The types
 * follow `extractText`'s, so every file that gets page text gets passages too.
 */
export function readerForMime(mime: string, pdf: PdfReaderOptions = {}): LayoutReader | null {
  if (mime === PDF) return pdfReader(pdf);
  if (mime === DOCX || mime === "application/msword") return docxReader();
  if (mime === XLSX || mime === "application/vnd.ms-excel") return xlsxReader();
  if (mime === "text/plain") return textReader();
  return null;
}

const BY_EXTENSION: Record<string, string> = { ".pdf": PDF, ".docx": DOCX, ".xlsx": XLSX, ".txt": "text/plain" };

/** For scripts and evals that start from a path. */
export function readerFor(filePath: string): LayoutReader {
  const mime = BY_EXTENSION[path.extname(filePath).toLowerCase()];
  const reader = mime ? readerForMime(mime) : null;
  if (!reader) throw new Error(`No passage reader for ${path.basename(filePath)}`);
  return reader;
}
