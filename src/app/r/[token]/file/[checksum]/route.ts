import fs from "node:fs";
import { Readable } from "node:stream";
import { getDb } from "@/lib/domain/db";
import { stagedFile } from "@/lib/intake/intake";
import { resolveReviewLink } from "@/lib/review/review-links";
import { mimeForFile } from "@/lib/retrieve/import/documents";

export const dynamic = "force-dynamic";

const INLINE = new Set(["application/pdf", "text/plain", "text/csv", "text/markdown", "image/png", "image/jpeg"]);

/**
 * D-176. A file that came in with a routed intake item, for the person the link names. The link
 * must be open (or just answered) and point at an intake item; the file is found by its checksum
 * in that item's own record, never by a path from the request.
 */
export async function GET(request: Request, ctx: RouteContext<"/r/[token]/file/[checksum]">) {
  const { token, checksum } = await ctx.params;
  if (!/^[a-f0-9]{64}$/.test(checksum)) return new Response("No such file.", { status: 404 });
  const db = getDb();
  const link = resolveReviewLink(db, token);
  if (link.state === "unknown" || link.request.target_type !== "intake_event" || (link.state !== "open" && link.state !== "completed")) return new Response("This link does not open files any more.", { status: 404 });
  const file = stagedFile(db, link.request.target_id, checksum);
  if (!file) return new Response("This file is not on this copy of the site.", { status: 404 });
  const mime = mimeForFile(file.original_filename);
  const name = file.original_filename;
  const download = new URL(request.url).searchParams.has("download") || !INLINE.has(mime);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(Readable.toWeb(fs.createReadStream(file.abs)) as ReadableStream, {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(fs.statSync(file.abs).size),
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
