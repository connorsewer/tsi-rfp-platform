import { eq } from "drizzle-orm";
import { formPointers } from "@/lib/export/places";
import { outside } from "../untrusted";
import { rfp_opportunities } from "@/lib/domain/schema";
import { buildProposal, letterHeld, letterQuestion, letterWriter, placeholderField, proposalClosed, proposalOpen, proposalSettings } from "@/lib/export/proposal/build";
import { LOCKUP_LABEL, TEMPLATES } from "@/lib/export/proposal/templates";
import { defineView } from "../view";

/**
 * D-177. Draft › Proposal: the branded package's settings and fields, and what a fill of the
 * template would still show as a [bracket], read from a real fill as the page reads it. The fill
 * finds what is left only in the document it writes (`fill.ts` keeps no plan of it to read), so a
 * turn fills the template once and keeps what the fill reported, never the file itself.
 */
export const proposalView = defineView({
  route: "/rfps/[rfp_id]/drafting/proposal",
  title: "Proposal",
  read: ({ db, params, memo }) => {
    const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, params.rfp_id)).get();
    if (!rfp) return null;
    if (!proposalOpen(rfp.state)) return { open: false, closed: proposalClosed(rfp.state) };
    // The settings and the fill they made are kept together, so a turn reads one proposal throughout.
    return memo(`proposal:${params.rfp_id}`, async () => {
      const { settings } = proposalSettings(db, params.rfp_id);
      const built = await buildProposal(db, params.rfp_id);
      // D-414: the letter is one body; the two clauses it replaced print only inside it.
      const { outcome: _outcome, goal: _goal, ...fields } = settings.fields;
      const lw = letterWriter(db, params.rfp_id);
      return {
        open: true,
        template: TEMPLATES[settings.template].label,
        cover: settings.cover,
        lockup: LOCKUP_LABEL[settings.lockup],
        answers_from: settings.answers,
        fields,
        letter: {
          written_by: letterQuestion(db, params.rfp_id) ? "the RFP's own cover letter question" : lw?.by === "signet" ? "Signet's draft, not confirmed yet" : lw?.by === "person" && letterHeld(db, params.rfp_id) ? "a person" : "the template's words",
        },
        still_to_fill: [...new Set(built.unfilled.map((p) => placeholderField(p).label))],
        questions: built.questions,
        answered: built.answered,
        appendices: built.appendices,
        file_name: built.file_name,
        // D-426: the sections that print "See the buyer's form." in place of an answer, as Final check lists them. Signet never marks a form done.
        ...(() => {
          const forms = formPointers(db, params.rfp_id);
          return forms.length ? { points_to_buyers_form: forms.map((f) => ({ section: outside("buyer_file", f.section), exhibit_tied: f.tied })), check: "Check each form goes with the bid." } : {};
        })(),
      };
    });
  },
});
