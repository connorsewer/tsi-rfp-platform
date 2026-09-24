import fs from "node:fs";
import zlib from "node:zlib";

/**
 * D-054. A Word or Excel file is a zip, and a zip can unpack to far more than it weighs: a
 * 2.4 MB .docx that unpacks to 2.5 GB crashed the process, and one crash takes the whole
 * site down. Every importer checks the file here before unpacking it. Each entry is inflated
 * once with a hard ceiling, so a size the archive lies about is caught too.
 *
 * Neil's Responsive export is the largest real file seen: 86 MB of document.xml and 160 MB in
 * all, so the library import's limits sit well above it. A single RFP document or spreadsheet
 * is far smaller.
 */

export interface ZipLimits {
  /** Largest any one entry may unpack to. */
  entryBytes: number;
  /** Largest the whole archive may unpack to. */
  totalBytes: number;
  /** Most entries an archive may hold. */
  entries: number;
}

const MB = 1024 * 1024;
export const DOCX_LIMITS: ZipLimits = { entryBytes: 200 * MB, totalBytes: 400 * MB, entries: 5_000 };
export const XLSX_LIMITS: ZipLimits = { entryBytes: 50 * MB, totalBytes: 100 * MB, entries: 2_000 };
/** A Word working copy is read into a DOM, which takes many times its size: tighter on the text, room for images. */
export const ROUND_TRIP_LIMITS: ZipLimits = { entryBytes: 32 * MB, totalBytes: 200 * MB, entries: 5_000 };

export class ZipTooLargeError extends Error {}

const mb = (n: number) => `${Math.round(n / MB)} MB`;

/** Unpacked size of each entry, measured, never trusted. Throws ZipTooLargeError past a limit. */
export function checkZip(file: string | Buffer, limits: ZipLimits, label = "This file"): Map<string, number> {
  const buf = typeof file === "string" ? fs.readFileSync(file) : file;
  const EOCD_SIG = 0x06054b50;
  const CENTRAL_SIG = 0x02014b50;
  let eocd = -1;
  for (let i = buf.length - 22, stop = Math.max(0, buf.length - 22 - 65_536); i >= stop; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  // Not a zip: the parser behind this check says so in its own words.
  if (eocd < 0) return new Map();
  const count = buf.readUInt16LE(eocd + 10);
  if (count > limits.entries) throw new ZipTooLargeError(`${label} holds ${count} parts, more than the ${limits.entries} allowed.`);

  const sizes = new Map<string, number>();
  let total = 0;
  let offset = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count && offset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(offset) !== CENTRAL_SIG) break;
    const method = buf.readUInt16LE(offset + 10);
    const compressed = buf.readUInt32LE(offset + 20);
    const declared = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const local = buf.readUInt32LE(offset + 42);
    const name = buf.toString("utf8", offset + 46, offset + 46 + nameLen);
    offset += 46 + nameLen + extraLen + commentLen;

    const room = Math.min(limits.entryBytes, limits.totalBytes - total);
    if (declared > room) throw tooLarge(label, name, limits);
    let size = 0;
    if (compressed > 0 && local + 30 <= buf.length) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + compressed);
      if (method === 0) size = raw.length;
      else if (method === 8) {
        try {
          size = zlib.inflateRawSync(raw, { maxOutputLength: room + 1 }).length;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" || err instanceof RangeError) throw tooLarge(label, name, limits);
          // A damaged entry: leave the verdict to the parser that reads it.
          size = 0;
        }
      }
    }
    if (size > room) throw tooLarge(label, name, limits);
    total += size;
    sizes.set(name, size);
  }
  return sizes;
}

function tooLarge(label: string, name: string, limits: ZipLimits): ZipTooLargeError {
  return new ZipTooLargeError(
    `${label} unpacks to more than this app reads (${mb(limits.entryBytes)} for one part, ${mb(limits.totalBytes)} in all; "${name}" goes past it). Save it again from Word or Excel, or split it, and upload that.`,
  );
}
