import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse } from "@/lib/actions/refusal";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { chargedToStarter } from "@/lib/domain/charge";
import { drafterLive } from "@/lib/extract/jobs";
import { usdFine } from "@/lib/format/money";
import { enqueueDrafting, estimatedDraftCostUsd, latestDraftingJob, requirementsNeedingDraft } from "./batch";
import { draftingRefusal } from "./draft";

/**
 * Draft all, defined once. The Draft page's button runs it as it always
 * has; Ask puts it on a card that says how many it drafts and what that costs, because the run
 * spends in the background after the turn ends (D-059's second press). Pressed by the person who
 * asked, it runs on the card's turn, so Undo this turn withdraws the drafts nobody has touched since
 * (`lib/ask/undo.ts`).
 */
const rfp_id = z.string().min(1).describe("The RFP's id.");

const LIVE = "A drafting run is already going. Its progress is on this page.";
const NONE = "Every question the library can answer has a draft.";
const plural = (n: number) => `${n} ${n === 1 ? "answer" : "answers"}`;

export const DRAFT_ACTIONS = {
  draft_all: defineAction({
    name: "draft_all",
    title: "Draft all",
    describe: "Drafts every question on the RFP that has no draft yet, from the library, in one background run charged to the person.",
    class: "show",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id }),
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    // It refuses as the button does, so no card is made that couldn't run. The questions it would draft and the cost it
    // states are what the card read: a press after either moved draws it again and refuses moved_on.
    preview: async (i, { db }) => {
      const refusal = draftingRefusal(db, i.rfp_id);
      if (refusal) return refuse("invalid_input", refusal);
      const job = latestDraftingJob(db, i.rfp_id);
      if (drafterLive(job)) return refuse("invalid_input", "A drafting run is already going. Its progress is on the Draft page.");
      const ids = requirementsNeedingDraft(db, i.rfp_id).map((r) => r.requirement_id);
      if (!ids.length) return refuse("invalid_input", NONE);
      const each = await estimatedDraftCostUsd(db, i.rfp_id);
      const cost = each ? usdFine(each * ids.length) : null;
      return {
        says: `Draft the ${plural(ids.length)} that have no draft yet${cost ? `, about ${cost}` : ""}, charged to you`,
        shows: { answers: ids.length, cost },
        versions: { [`drafting:${i.rfp_id}`]: digest([...ids].sort(), cost, job?.job_id ?? null) },
      };
    },
    run: async (i, { db, principal, gateway }) => {
      const refusal = draftingRefusal(db, i.rfp_id);
      if (refusal) return { ok: false, message: refusal };
      if (drafterLive(latestDraftingJob(db, i.rfp_id))) return { ok: false, message: LIVE };
      const count = requirementsNeedingDraft(db, i.rfp_id).length;
      if (count === 0) return { ok: false, message: NONE };
      try {
        // The app's gateway unless an eval run stores or replays the drafter's calls; loaded only when it runs.
        const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
        // D-182: charged to the person who pressed it. Pressed on an Ask turn, the run carries the turn and its mark.
        const job = enqueueDrafting(db, g, i.rfp_id, `draft-all-${i.rfp_id}-${Date.now()}`, `${count} to draft`, chargedToStarter(principal.actor_id));
        if (!job) return { ok: false, message: LIVE };
        const message =
          principal.via === "ask"
            ? `Drafting ${plural(count)} in the background. The Draft page shows each as it lands; Stop there ends the run after the current draft.`
            : `Drafting ${count} in the background. This page updates as each one lands, and Stop ends the run after the current draft.`;
        return { ok: true, message, job_id: job.job_id };
      } catch (err) {
        return { ok: false, message: plainError(err) };
      }
    },
  }),
};
