import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { exportApprovedDocx } from "@/lib/export/docx";
import { docxResponse } from "@/lib/export/download";
import { exportKey, lastEvent, recordEvent } from "@/lib/export/paths";
import { wordRefused } from "@/lib/export/takes-word";
import { answersWorkingCopy } from "@/lib/export/word";
import { writer } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * Word downloads for one RFP. `?copy=approved` is the branded approved-answers document
 * (also kept under data/exports, as before). Otherwise a working copy: every answer, or
 * the ones named by `?requirement=`, each in a tagged control so an edited copy can come back.
 * S-04: downloading the same answers again serves the same file and records no new event.
 * Only a writer or a super admin takes one (`takes-word.ts`).
 */
export async function GET(request: Request, ctx: RouteContext<"/rfps/[rfp_id]/export/word">) {
  const gate = await writer();
  if (!gate.ok) return wordRefused(gate);
  const actor = gate.me.actorId;
  const { rfp_id } = await ctx.params;
  const url = new URL(request.url);
  const db = getDb();
  try {
    if (url.searchParams.get("copy") === "approved") {
      const file = await exportApprovedDocx(db, rfp_id, actor, { reuse: true });
      return docxResponse(fs.readFileSync(file), path.basename(file));
    }
    const requirement_ids = url.searchParams.getAll("requirement").filter(Boolean);
    const copy = await answersWorkingCopy(db, rfp_id, { requirement_ids });
    const key = exportKey([...[...latestResponses(db, rfp_id)].map(([id, r]) => `${id}:${r.version}`).sort(), "only", ...requirement_ids]);
    if (lastEvent(db, rfp_id, "export.word_downloaded")?.metadata.key !== key) {
      recordEvent(db, {
        rfp_id,
        event_type: "export.word_downloaded",
        actor_id: actor,
        actor_type: "user",
        correlation_id: `export-${rfp_id}`,
        related_object_type: requirement_ids.length === 1 ? "requirement" : "export_file",
        related_object_id: requirement_ids.length === 1 ? requirement_ids[0] : null,
        metadata: { copy: "working", file_name: copy.file_name, answers: copy.count, key },
      });
    }
    return docxResponse(copy.buffer, copy.file_name);
  } catch (err) {
    return new Response((err as Error).message, { status: 404 });
  }
}
