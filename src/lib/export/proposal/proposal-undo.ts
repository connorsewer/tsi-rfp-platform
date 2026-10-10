import { and, asc, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, withoutReversed, type Reverser } from "@/lib/actions/reverse";
import { workflow_events } from "@/lib/domain/schema";

/**
 * WO-ask step 2 (S2e-3). The reverse of a save on Draft › Proposal, for Undo this turn
 * (`@/lib/actions/reverse`). The details in force are the newest save's choices (`build.ts`
 * `savedChoices`), so the reverse is a save too: it copies, word for word, the choices the save
 * before this one left, or an empty object when there was none, which reads as the defaults. It is
 * never worked out again from the defaults as they stand at Undo. It runs only while this save is
 * still the newest that counts, so a save someone made since stays.
 */
export const reverseProposalSave: Reverser = (db, e, by) => {
  if (!e.rfp_id) return { ok: false, why: "That proposal is gone, so there is nothing to put back." };
  const saves = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, e.rfp_id), eq(workflow_events.event_type, "proposal.settings_saved")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  // A save Undo already took back, and its reverse, read as never made.
  if (withoutReversed(saves).at(-1)?.event_id !== e.event_id) return { ok: false, why: "The proposal's details were saved again since, so they stay as they are now." };
  const at = saves.findIndex((s) => s.event_id === e.event_id);
  const before = at > 0 ? ((saves[at - 1].metadata as { choices?: unknown }).choices ?? {}) : {};
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "proposal.settings_saved",
    reason: UNDID,
    related_object_type: "proposal",
    metadata: { choices: before, changed: [], ...reverses(e, by) },
  });
  return { ok: true };
};

/** The Proposal event Undo this turn can reverse. */
export const PROPOSAL_REVERSERS = {
  "proposal.settings_saved": reverseProposalSave,
} satisfies Record<string, Reverser>;
