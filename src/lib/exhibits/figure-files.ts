import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { exhibit_versions, rfp_exhibits } from "@/lib/domain/schema";
import { kindOf } from "./read";
import { versionBytes } from "./store";

/**
 * D-233. The pictures an RFP's answers carry into a Word copy: each graphic's version in use, its
 * bytes and its size in pixels. The picture's title in Word names the exhibit (`figureAlt`; its alt text is the name), so an
 * edited copy that comes back can be matched to its graphic again.
 */

export interface FigureFile {
  exhibit_id: string;
  name: string;
  type: "png" | "jpg";
  bytes: Buffer;
  sha256: string;
  n: number;
  w: number;
  h: number;
}

const ALT = "signet-figure:";
export const figureAlt = (exhibit_id: string) => `${ALT}${exhibit_id}`;
/** The exhibit a picture's alt text names, when it is one of the app's graphics. */
export const figureOfAlt = (alt: string | null | undefined) => {
  const m = alt ? /signet-figure:([0-9A-Za-z-]{1,64})/.exec(alt) : null;
  return m?.[1] ?? null;
};

/** Width and height in pixels from a PNG's header or a JPEG's frame marker, or null when neither reads. */
export function imageSize(b: Buffer): { w: number; h: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = b[i + 1];
      // Start of frame, any kind but the DHT, JPG and DAC markers that share the range.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

/** Shown at most this wide in a Word copy (6 inches at 96 pixels an inch), and never larger than it is. */
export const FIGURE_MAX_PX = 576;

/** The size a picture takes in a Word copy, in pixels: its own, scaled down to fit the page. */
export function shownSize(f: { w: number; h: number }): { width: number; height: number } {
  const width = Math.min(f.w, FIGURE_MAX_PX);
  return { width, height: Math.round(width * (f.h / f.w)) };
}

/** The pictures on the RFP the answers can show, by exhibit id. A file gone from the volume is left out, and its answer shows none. */
export function figureFiles(db: Db, rfp_id: string, ids?: readonly string[]): Map<string, FigureFile> {
  const where = ids ? and(eq(rfp_exhibits.rfp_id, rfp_id), isNull(rfp_exhibits.taken_off_at), inArray(rfp_exhibits.exhibit_id, [...ids])) : and(eq(rfp_exhibits.rfp_id, rfp_id), isNull(rfp_exhibits.taken_off_at));
  if (ids && !ids.length) return new Map();
  const rows = db
    .select({ exhibit_id: rfp_exhibits.exhibit_id, v: exhibit_versions })
    .from(rfp_exhibits)
    .innerJoin(exhibit_versions, eq(exhibit_versions.version_id, rfp_exhibits.version_id))
    .where(where)
    .all();
  const out = new Map<string, FigureFile>();
  for (const { exhibit_id, v } of rows) {
    if (kindOf(v.mime) !== "image") continue;
    const bytes = versionBytes(v);
    const size = bytes && imageSize(bytes);
    if (!bytes || !size || !size.w || !size.h) continue;
    out.set(exhibit_id, { exhibit_id, name: v.name, type: v.mime === "image/png" ? "png" : "jpg", bytes, sha256: v.sha256, n: v.n, ...size });
  }
  return out;
}
