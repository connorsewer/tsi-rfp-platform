import { awardLine } from "@/lib/outcomes/outcomes";
import { debriefPage } from "@/lib/outcomes/debrief-page";
import { actorName } from "@/lib/shell/people";
import { outside } from "../untrusted";
import { defineView } from "../view";

/** Submit › Debrief: the outcome and the CRM's word on it, what worked and what to change, the answers' reuse or rework marks. */
export const debriefView = defineView({
  route: "/rfps/[rfp_id]/submission/debrief",
  title: "Debrief",
  roleShaped: true,
  read: ({ db, principal, params }) => {
    const p = debriefPage(db, params.rfp_id, principal.role !== "viewer");
    if (!p) return null;
    const name = (id: string | null | undefined) => (id ? actorName(id, p.roster) : null);
    const { outcome: o } = p;
    return {
      outcome: o
        ? {
            outcome: o.final_outcome,
            confirmed_by: name(o.confirmed_by),
            confirmed_at: o.confirmed_at,
            why: o.outcome_reason,
            client_feedback: o.client_feedback,
            crm: { deal_status: o.deal_status, disposition: o.rfp_disposition, agrees: o.reconciliation_status === "aligned" ? true : o.reconciliation_status === "mismatch" ? false : null },
            mismatch_resolved_by: p.resolution ? name(p.resolution.actor_id) : null,
          }
        : null,
      // An outcome is recorded here once a receipt is on the Checklist, and recorded again over the one on the record ("Record outcome again").
      outcome_can_be_recorded: !!o || !!p.receipt,
      debriefs: p.all.map((d) => ({ id: d.debrief_id,
        what_worked: d.what_worked,
        what_to_change: d.what_to_change,
        awarded_to: d.awarded_to,
        // D-194 3c: the award as recorded, and the pasted read it was filled from when it was.
        award: awardLine(d) && { value: d.award_value, price_or_fee: d.award_price, bidders: d.award_bidders, from_read: p.awardReads.get(d.debrief_id)?.kind ?? null },
        by: name(d.recorded_by),
        at: d.recorded_at,
      })),
      answers: p.answers.map((a) => ({
        requirement_id: a.requirement_id,
        label: a.label,
        question: outside("buyer_file", a.question),
        version: a.version,
        excerpt: a.excerpt,
        library_sources: a.source_count,
        mark: a.mark ? { mark: a.mark.mark, note: a.mark.note, by: name(a.mark.marked_by) } : null,
      })),
      marked: p.marked,
      // D-118: pasted notes were read and proposed something nobody has recorded yet. The proposal fills the forms; it isn't on the record.
      notes_proposal_waiting: p.notes ? { outcome: p.notes.outcome, debrief: p.notes.debrief, marks: p.notes.marks.size } : null,
    };
  },
});
