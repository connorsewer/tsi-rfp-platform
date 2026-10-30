import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { displayBytes, hasDisplayCopy, makeDisplayCopy } from "@/lib/media/display";

export const dynamic = "force-dynamic";

/**
 * D-045. Image N of an imported answer (`[image N]` in its text), copied out of the Responsive
 * export by retrieve/import/answer-images.ts. Same rules as the file route: only files under
 * data/library, by the stored name the importer wrote, never a path from the request. A PNG or JPEG
 * is sent as its display copy (D-234), made the first time it is asked for.
 */
export async function GET(_request: Request, ctx: RouteContext<"/content/[id]/image/[n]">) {
  const { id, n } = await ctx.params;
  const item = getDb().select({ metadata: content_items.metadata }).from(content_items).where(eq(content_items.content_item_id, id)).get();
  const images = (item?.metadata as { images?: unknown } | undefined)?.images;
  const image = Array.isArray(images) && /^\d{1,4}$/.test(n) ? (images[Number(n) - 1] as { stored?: unknown; mime?: unknown } | null | undefined) : null;
  if (!image || typeof image.stored !== "string" || !/^[a-f0-9]{64}\.(png|jpe?g|gif|bmp)$/.test(image.stored)) {
    return new Response("This answer has no such image.", { status: 404 });
  }
  const abs = path.join(path.resolve("data", "library"), image.stored);
  if (!fs.existsSync(abs)) return new Response("The image is not on this copy of the site yet. Re-run the library import.", { status: 404 });
  const mime = typeof image.mime === "string" ? image.mime : "";
  const sha256 = image.stored.slice(0, 64);
  const shown = hasDisplayCopy(mime) ? (displayBytes(sha256) ?? (await makeDisplayCopy(fs.readFileSync(abs), sha256, mime))) : null;
  if (shown) {
    return new Response(new Uint8Array(shown), {
      headers: { "Content-Type": "image/webp", "Content-Length": String(shown.length), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=3600" },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(abs)) as ReadableStream, {
    headers: {
      "Content-Type": typeof image.mime === "string" ? image.mime : "application/octet-stream",
      "Content-Length": String(fs.statSync(abs).size),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
