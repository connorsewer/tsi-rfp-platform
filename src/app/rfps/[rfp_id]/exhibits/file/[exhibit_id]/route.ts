import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { exhibit_versions } from "@/lib/domain/schema";
import { exhibitRow } from "@/lib/exhibits/read";
import { EXHIBIT_DIR, versionBytes } from "@/lib/exhibits/store";
import { hasDisplayCopy, makeDisplayCopy } from "@/lib/media/display";
import { hiddenRfp } from "@/lib/shell/missing";
import { reader } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/** The types a browser shows in the page's preview; anything else downloads. */
const INLINE = new Set(["application/pdf", "image/png", "image/jpeg"]);

/**
 * D-222: an exhibit's file, the version in use or one named by `?v=`, for the preview and Download.
 * Anyone who reads the RFP reads its exhibits; a practice RFP's are its owner's alone and read as
 * missing to anyone else. The file must sit under the exhibit's own folder. A PNG or JPEG shown on the
 * page is its display copy (D-234), made the first time it is asked for; Download is the original.
 */
export async function GET(request: Request, ctx: RouteContext<"/rfps/[rfp_id]/exhibits/file/[exhibit_id]">) {
  const gate = await reader();
  if (!gate.ok) return text(gate.message, 401);
  const { rfp_id, exhibit_id } = await ctx.params;
  const db = getDb();
  const e = hiddenRfp(db, rfp_id, gate.me.actorId) ? undefined : exhibitRow(db, rfp_id, exhibit_id);
  if (!e) return text("That file is not one of this RFP's exhibits.", 404);
  const url = new URL(request.url);
  const v = db.select().from(exhibit_versions).where(eq(exhibit_versions.version_id, url.searchParams.get("v") || e.version_id)).get();
  if (!v || v.exhibit_id !== e.exhibit_id) return text("That version is not this exhibit's.", 404);
  let inside = false;
  try {
    inside = fs.realpathSync(path.resolve(v.stored_path)).startsWith(fs.realpathSync(path.resolve(EXHIBIT_DIR, rfp_id, exhibit_id)) + path.sep);
  } catch {
    inside = false;
  }
  const bytes = inside ? versionBytes(v) : null;
  if (!bytes) return text("That exhibit's file is missing.", 404);
  const inline = INLINE.has(v.mime) && !url.searchParams.has("download");
  const shown = inline && hasDisplayCopy(v.mime) ? await makeDisplayCopy(bytes, v.sha256, v.mime) : null;
  if (shown) {
    return new Response(new Uint8Array(shown), {
      headers: { "Content-Type": "image/webp", "Content-Length": String(shown.length), "Content-Disposition": "inline", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" },
    });
  }
  const ascii = v.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": INLINE.has(v.mime) ? v.mime : "application/octet-stream",
      "Content-Length": String(bytes.length),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(v.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
