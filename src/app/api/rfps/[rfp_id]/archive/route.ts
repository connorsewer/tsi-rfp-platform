import { getDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { rfpArchive } from "@/lib/export/rfp-archive";
import { superAdmin } from "@/lib/shell/me";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * G-11c. One RFP's archive (lib/export/rfp-archive.ts), for a super admin to keep before deleting
 * it. The same gate as Delete; anyone else, or an RFP that isn't there, gets "not found". Each
 * download is an `rfp.exported` event on the RFP's history.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/rfps/[rfp_id]/archive">) {
  const gate = await superAdmin();
  const { rfp_id } = await ctx.params;
  const db = getDb();
  const archive = gate.ok ? rfpArchive(db, rfp_id) : null;
  if (!gate.ok || !archive) return new Response("No archive here.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  recordEvent(db, {
    correlation_id: `archive-${rfp_id}`,
    rfp_id,
    event_type: "rfp.exported",
    actor_type: "user",
    actor_id: gate.me.actorId,
    // Recorded as the download starts: a download a person stops still reads as asked for.
    reason: "Downloaded its archive.",
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
    metadata: archive.counts,
  });
  const ascii = archive.file_name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(archive.stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${ascii}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
