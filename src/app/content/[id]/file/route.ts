import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";

export const dynamic = "force-dynamic";

/** Types a browser can show in a tab; everything else downloads. */
const INLINE = new Set(["application/pdf", "text/plain", "text/csv", "text/markdown", "image/png", "image/jpeg"]);

/**
 * The file behind a SharePoint document on the library's shelves (retrieve/import/documents.ts).
 * Read-only, behind the same site password as the rest of the library. Only files under
 * data/library are served, by the stored name the importer wrote, never a path from the request.
 */
export async function GET(request: Request, ctx: RouteContext<"/content/[id]/file">) {
  const { id } = await ctx.params;
  const item = getDb().select({ metadata: content_items.metadata }).from(content_items).where(eq(content_items.content_item_id, id)).get();
  const file = (item?.metadata as { file?: { stored?: unknown; name?: unknown; mime?: unknown } } | undefined)?.file;
  if (!file || typeof file.stored !== "string" || !/^[a-f0-9]{64}(\.[a-z0-9]{1,8})?$/.test(file.stored)) {
    return new Response("This library item has no file.", { status: 404 });
  }
  const dir = path.resolve("data", "library");
  const abs = path.join(dir, file.stored);
  if (!fs.existsSync(abs)) return new Response("The file is not on this copy of the site yet. Re-run the library import.", { status: 404 });

  const mime = typeof file.mime === "string" ? file.mime : "application/octet-stream";
  const name = typeof file.name === "string" ? file.name : file.stored;
  const download = new URL(request.url).searchParams.has("download") || !INLINE.has(mime);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(Readable.toWeb(fs.createReadStream(abs)) as ReadableStream, {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(fs.statSync(abs).size),
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
    },
  });
}
