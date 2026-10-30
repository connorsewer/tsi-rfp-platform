import fs from "node:fs";
import { Readable } from "node:stream";
import { getDb } from "@/lib/domain/db";
import { stagedFile } from "@/lib/intake/intake";
import { mimeForFile } from "@/lib/retrieve/import/documents";

export const dynamic = "force-dynamic";

/** Types a browser can show in a tab; everything else downloads. */
const INLINE = new Set(["application/pdf", "text/plain", "text/csv", "text/markdown", "image/png", "image/jpeg"]);

/**
 * A file that came in with an Intake item, so a person can read it before deciding to convert.
 * Read-only, behind the same sign-in as the Intake page. The file is found by its checksum in the
 * item's own record, never by a path from the request.
 */
export async function GET(request: Request, ctx: RouteContext<"/intake/[intake_event_id]/file/[checksum]">) {
  const { intake_event_id, checksum } = await ctx.params;
  if (!/^[a-f0-9]{64}$/.test(checksum)) return new Response("No such file.", { status: 404 });
  const file = stagedFile(getDb(), intake_event_id, checksum);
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
      "Cache-Control": "private, max-age=300",
    },
  });
}
