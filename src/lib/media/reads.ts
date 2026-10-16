import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { picture_reads } from "@/lib/domain/schema";

/** D-234. The AI's reads of pictures, by sha256, as the pages and Ask's views read them. The read itself is `./picture-read`. */

export type PictureRead = typeof picture_reads.$inferSelect;

/** `PICTURE_READ=on` turns on the read of each new picture an exhibit gets. Off, pictures still get their display copy. */
export const pictureReadOn = (): boolean => process.env.PICTURE_READ === "on";

export function readOf(db: Db, sha256: string): PictureRead | null {
  return db.select().from(picture_reads).where(eq(picture_reads.sha256, sha256)).get() ?? null;
}

/** The reads that succeeded, by sha256. */
export function readsOf(db: Db, shas: readonly string[]): Map<string, PictureRead> {
  const want = [...new Set(shas)].filter(Boolean);
  if (!want.length) return new Map();
  return new Map(db.select().from(picture_reads).where(inArray(picture_reads.sha256, want)).all().filter((r) => r.status === "read").map((r) => [r.sha256, r]));
}

/** A read's description as one plain line for a "[Graphic: …]" marker: no brackets, no line breaks. */
export function describedAs(read: Pick<PictureRead, "description"> | null | undefined, max = 200): string | null {
  const d = read?.description?.replace(/[[\]]/g, "").replace(/\s+/g, " ").trim();
  if (!d) return null;
  return d.length > max ? `${d.slice(0, max - 1).trimEnd()}…` : d;
}

/** The words a read adds to search: its description and the words printed in the picture. */
export function readText(read: Pick<PictureRead, "description" | "words"> | null | undefined): string {
  return [read?.description, read?.words].filter((s): s is string => !!s && !!s.trim()).join("\n");
}


/** The sha256 of each picture a library answer carries (`metadata.images`, D-045), in order; a missing picture is left out. */
export function answerImageShas(metadata: unknown): string[] {
  let m = metadata;
  if (typeof m === "string") {
    try {
      m = JSON.parse(m);
    } catch {
      return [];
    }
  }
  const images = (m as { images?: unknown } | null)?.images;
  if (!Array.isArray(images)) return [];
  return images.map((i) => (i as { stored?: unknown } | null)?.stored).flatMap((s) => (typeof s === "string" && /^[a-f0-9]{64}\./.test(s) ? [s.slice(0, 64)] : []));
}

/**
 * A library answer as Ask reads it: each `[image N]` the AI has read becomes "[Graphic: what it
 * shows]" (D-234). A picture not read yet keeps its marker.
 */
export function imagesAsWords(db: Db, text: string, metadata: unknown): string {
  if (!/\[image \d{1,4}\]/.test(text)) return text;
  let m = metadata;
  if (typeof m === "string") {
    try {
      m = JSON.parse(m);
    } catch {
      return text;
    }
  }
  const images = (m as { images?: unknown } | null)?.images;
  if (!Array.isArray(images)) return text;
  const shaAt = (n: number) => {
    const s = (images[n - 1] as { stored?: unknown } | null | undefined)?.stored;
    return typeof s === "string" && /^[a-f0-9]{64}\./.test(s) ? s.slice(0, 64) : null;
  };
  const read = readsOf(db, answerImageShas(m));
  return text.replace(/\[image (\d{1,4})\]/g, (marker, n: string) => {
    const sha = shaAt(Number(n));
    const shows = sha ? describedAs(read.get(sha)) : null;
    return shows ? `[Graphic: ${shows}]` : marker;
  });
}
