import { getDb } from "@/lib/domain/db";
import { docxResponse } from "@/lib/export/download";
import { exportKey, lastEvent, recordEvent } from "@/lib/export/paths";
import { exportPlaces } from "@/lib/export/places";
import { wordRefused } from "@/lib/export/takes-word";
import { portalAnswers } from "@/lib/export/word";
import { latestResponses } from "@/lib/domain/latest-version";
import { writer } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * D-250: the Portal answers document, each answer that goes in the buyer's portal as plain text to copy
 * into its field. Only a writer or a super admin takes one (`takes-word.ts`); the same answers again record nothing.
 */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/export/portal">) {
  const gate = await writer();
  if (!gate.ok) return wordRefused(gate);
  const { rfp_id } = await ctx.params;
  const db = getDb();
  try {
    const ids = exportPlaces(db, rfp_id).portal;
    const copy = await portalAnswers(db, rfp_id, ids);
    const latest = latestResponses(db, rfp_id);
    const key = exportKey(["portal", ...ids.map((id) => `${id}:${latest.get(id)?.version ?? 0}`)]);
    if (lastEvent(db, rfp_id, "export.word_downloaded")?.metadata.key !== key) {
      recordEvent(db, {
        rfp_id,
        event_type: "export.word_downloaded",
        actor_id: gate.me.actorId,
        actor_type: "user",
        correlation_id: `export-${rfp_id}`,
        related_object_type: "export_file",
        related_object_id: null,
        metadata: { copy: "portal", file_name: copy.file_name, answers: copy.count, approved: copy.approved, key },
      });
    }
    return docxResponse(copy.buffer, copy.file_name);
  } catch (err) {
    return new Response((err as Error).message, { status: 404 });
  }
}
