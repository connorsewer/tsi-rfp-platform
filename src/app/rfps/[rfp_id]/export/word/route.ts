import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { exportBuyerDocx } from "@/lib/export/docx";
import { docxResponse } from "@/lib/export/download";
import { exportKey, lastEvent, recordEvent } from "@/lib/export/paths";
import { wordRefused } from "@/lib/export/takes-word";
import { answersWorkingCopy } from "@/lib/export/word";
import { exportPlaces } from "@/lib/export/places";
import { writer } from "@/lib/shell/me";
import { documentOf } from "@/lib/write/document";
import { wordDeskOn, wordNotes } from "@/lib/write/word-out";

export const dynamic = "force-dynamic";

/**
 * Word downloads for one RFP. `?copy=approved` is the branded document for the buyer: each question's
 * latest answer, approved or not (D-565; the id is older than that rule and kept so saved links still work),
 * also kept under data/exports. Otherwise a working copy: every answer, or
 * the ones named by `?requirement=`, each in a tagged control so an edited copy can come back.
 * S-04: downloading the same answers again serves the same file and records no new event.
 * Writer view W3 (WORD_DESK=on): `?notes=1` puts the Document's margin notes in as Word comments,
 * and `?out=1` marks the answers as out with the person on the Document until a file comes back.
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
      const file = await exportBuyerDocx(db, rfp_id, actor, { reuse: true });
      return docxResponse(fs.readFileSync(file), path.basename(file));
    }
    // D-250: `?place=spreadsheet_via_word` is the working copy of the answers worked in Word, then filled into the buyer's spreadsheet.
    const viaWord = url.searchParams.get("place") === "spreadsheet_via_word";
    const requirement_ids = viaWord ? exportPlaces(db, rfp_id).viaWord : url.searchParams.getAll("requirement").filter(Boolean);
    if (viaWord && !requirement_ids.length) return new Response("No answers are worked in Word for the buyer's spreadsheet.", { status: 404 });
    const signed = gate.me;
    const desk = wordDeskOn();
    const out = desk && url.searchParams.get("out") === "1";
    const notes = desk && url.searchParams.get("notes") === "1" ? wordNotes(documentOf(db, rfp_id, [signed.personId, signed.actorId]).sections) : undefined;
    const copy = await answersWorkingCopy(db, rfp_id, { requirement_ids, notes });
    const key = exportKey([...[...latestResponses(db, rfp_id)].map(([id, r]) => `${id}:${r.version}`).sort(), "only", ...requirement_ids, ...(out ? ["out"] : [])]);
    // Taking answers out marks them every time, so a second download after a file came back marks them again.
    if (out || lastEvent(db, rfp_id, "export.word_downloaded")?.metadata.key !== key) {
      recordEvent(db, {
        rfp_id,
        event_type: "export.word_downloaded",
        actor_id: actor,
        actor_type: "user",
        correlation_id: `export-${rfp_id}`,
        related_object_type: requirement_ids.length === 1 ? "requirement" : "export_file",
        related_object_id: requirement_ids.length === 1 ? requirement_ids[0] : null,
        metadata: { copy: "working", file_name: copy.file_name, answers: copy.count, comments: copy.comments, key, ...(out ? { out: true, requirement_ids: copy.requirement_ids } : {}) },
      });
    }
    return docxResponse(copy.buffer, copy.file_name);
  } catch (err) {
    return new Response((err as Error).message, { status: 404 });
  }
}
