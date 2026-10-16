import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * D-234. A picture's display copy: the screen, its thumbnails and the AI's read use a smaller copy,
 * at most 2,000 pixels on its longer side, WebP at quality 82, with the camera's metadata dropped.
 * The original stays as it came (files are never deleted, and the Word copy carries the original).
 * One copy per picture, at `data/display/<sha256>.webp`, so the same bytes in two answers or two
 * RFPs share it. Only PNG and JPEG get one; anything else is shown as it is, or by its name.
 */

export const DISPLAY_DIR = path.join("data", "display");
export const DISPLAY_MAX_PX = 2000;
export const DISPLAY_QUALITY = 82;
/** Pictures with more pixels than this aren't decoded (a decompression bomb), and keep no copy. */
const MAX_INPUT_PIXELS = 100_000_000;

const SHA = /^[a-f0-9]{64}$/;
const DISPLAYED = new Set(["image/png", "image/jpeg"]);

/** True when a picture of this type gets a display copy. */
export const hasDisplayCopy = (mime: string | null | undefined): boolean => !!mime && DISPLAYED.has(mime);

/** Where a picture's display copy is, or would be. */
export function displayPath(sha256: string, dir = DISPLAY_DIR): string {
  if (!SHA.test(sha256)) throw new Error("A display copy is named by the picture's sha256.");
  return path.join(dir, `${sha256}.webp`);
}

/** The display copy's bytes when it has been made, else null. */
export function displayBytes(sha256: string, dir = DISPLAY_DIR): Buffer | null {
  try {
    return fs.readFileSync(displayPath(sha256, dir));
  } catch {
    return null;
  }
}

/**
 * Makes a picture's display copy if it isn't there yet and returns its bytes; null when the picture
 * isn't a PNG or JPEG, or doesn't decode. The file appears whole or not at all (written aside, then renamed).
 */
export async function makeDisplayCopy(bytes: Buffer, sha256: string, mime: string, dir = DISPLAY_DIR): Promise<Buffer | null> {
  if (!hasDisplayCopy(mime) || !SHA.test(sha256)) return null;
  const have = displayBytes(sha256, dir);
  if (have) return have;
  let out: Buffer;
  try {
    const sharp = (await import("sharp")).default;
    out = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width: DISPLAY_MAX_PX, height: DISPLAY_MAX_PX, fit: "inside", withoutEnlargement: true })
      .webp({ quality: DISPLAY_QUALITY })
      .toBuffer();
  } catch {
    return null;
  }
  const dest = displayPath(sha256, dir);
  const aside = `${dest}.${randomUUID()}.part`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(aside, out);
  fs.renameSync(aside, dest);
  return out;
}
