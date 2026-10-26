import { buyerMatrix } from "@/lib/export/matrix";
import { latestNotesJob } from "@/lib/export/matrix-draft";
import { isJobLive } from "@/lib/extract/jobs";
import { actorName } from "@/lib/shell/people";
import { defineView } from "../view";
import { linesOf } from "./lines";

/** D-298. Draft › Compliance matrix: whether the response carries one, and each row's print, Comply, links and notes. */
export const matrixView = defineView({
  route: "/rfps/[rfp_id]/drafting/matrix",
  title: "Compliance matrix",
  read: ({ db, params }) => {
    const m = buyerMatrix(db, params.rfp_id);
    const lines = linesOf(db, [...m.rows.map((r) => r.id), ...m.rows.flatMap((r) => (r.section ? [r.section.requirement_id] : []))]);
    const job = latestNotesJob(db, params.rfp_id);
    return {
      in_response: m.settings.on,
      prints_after: m.settings.after ? lines.line(m.settings.after.requirement_id, m.settings.after.label) : null,
      answered_nowhere: m.nowhere,
      notes_waiting: m.notes_open,
      notes_drafting: isJobLive(job) ? job?.progress_message ?? null : null,
      rows: m.rows.map((r) => ({
        id: r.id,
        ref: r.ref,
        section: r.section ? lines.line(r.section.requirement_id, r.section.label) : null,
        requirement: lines.line(r.id, r.requirement),
        kind: r.kind,
        prints: r.print,
        prints_by_default: r.print_default,
        comply: r.comply,
        comply_held: r.comply_hold,
        comply_stale: r.comply_stale,
        where_answered: r.place,
        links: r.links.map((l) => ({ link_id: l.link_id, answered_by: l.answered_by, ref: lines.line(l.answered_by, l.ref), by: actorName(l.confirmed_by) })),
        notes: r.note ? { version: r.note.version, status: r.note.status, text: r.note.text, approved_by: r.note.approved_by ? actorName(r.note.approved_by) : null } : null,
      })),
    };
  },
});
