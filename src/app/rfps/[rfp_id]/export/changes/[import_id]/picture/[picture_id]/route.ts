import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { word_pictures } from "@/lib/domain/schema";
import { pictureBytes } from "@/lib/exhibits/word-pictures";
import { hiddenRfp } from "@/lib/shell/missing";
import { reader } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * D-233: a picture an uploaded Word copy brought back, read from the kept file, for the Changes from
 * Word page to show beside the graphic it would replace. Only a PNG or JPEG is shown.
 */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/export/changes/[import_id]/picture/[picture_id]">) {
  const gate = await reader();
  if (!gate.ok) return text(gate.message, 401);
  const { rfp_id, import_id, picture_id } = await ctx.params;
  const db = getDb();
  const row = hiddenRfp(db, rfp_id, gate.me.actorId) ? undefined : db.select().from(word_pictures).where(eq(word_pictures.picture_id, picture_id)).get();
  if (!row || row.rfp_id !== rfp_id || row.document_import_id !== import_id) return text("That picture is not from this upload.", 404);
  const file = await pictureBytes(db, row);
  if (!file || (file.mime !== "image/png" && file.mime !== "image/jpeg")) return text("That picture cannot be read from the uploaded file.", 404);
  return new Response(new Uint8Array(file.bytes), {
    headers: { "Content-Type": file.mime, "Content-Length": String(file.bytes.length), "Content-Disposition": "inline", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" },
  });
}

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
