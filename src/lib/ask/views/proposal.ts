import { eq } from "drizzle-orm";
import { rfp_opportunities } from "@/lib/domain/schema";
import { buildProposal, placeholderField, proposalOpen, proposalSettings } from "@/lib/export/proposal/build";
import { LOCKUP_LABEL, TEMPLATES } from "@/lib/export/proposal/templates";
import { defineView } from "../view";

/**
 * D-177. Draft › Proposal: the branded package's settings and fields, and what a fill of the
 * template would still show as a [bracket], read from a real fill as the page reads it.
 */
export const proposalView = defineView({
  route: "/rfps/[rfp_id]/drafting/proposal",
  title: "Proposal",
  read: async ({ db, params }) => {
    const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, params.rfp_id)).get();
    if (!rfp) return null;
    if (!proposalOpen(rfp.state)) return { open: false, opens: "once Plan & assign is done" };
    const { settings } = proposalSettings(db, params.rfp_id);
    const built = await buildProposal(db, params.rfp_id);
    return {
      open: true,
      template: TEMPLATES[settings.template].label,
      cover: settings.cover,
      lockup: LOCKUP_LABEL[settings.lockup],
      answers_from: settings.answers,
      fields: settings.fields,
      still_to_fill: [...new Set(built.unfilled.map((p) => placeholderField(p).label))],
      questions: built.questions,
      answered: built.answered,
      appendices: built.appendices,
      file_name: built.file_name,
    };
  },
});
