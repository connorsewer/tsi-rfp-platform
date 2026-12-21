import { eq } from "drizzle-orm";
import type { ProposeResult } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal as refusalFor } from "@/lib/actions/refusals";
import { SpendCeilingError, type AiGateway } from "@/lib/ai-gateway/contracts";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import { allowanceUsedUp } from "@/lib/ask/spend";
import type { Db } from "@/lib/domain/db";
import { currentResponse } from "@/lib/domain/latest-version";
import { proposed_changes, requirements } from "@/lib/domain/schema";
import { writeBestGuess } from "@/lib/draft/best-guess";
import { draftingRefusal } from "@/lib/draft/draft";
import { isApprovedStatus } from "@/lib/review/approved";
import { rowName } from "@/lib/extract/row-name";

/**
 * D-423. The act behind "Write a best guess", for the page's button and for Ask alike. The guess
 * waits as a proposed change (D-178); a person keeps it on the answer's page. Ask leaves an approved
 * or final answer alone, as it does for a rewrite; the person at the button may still ask for one.
 */
export async function bestGuessFor(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string }, gateway: AiGateway): Promise<ProposeResult | ActionRefusal> {
  const requirement = db.select().from(requirements).where(eq(requirements.requirement_id, input.requirement_id)).get();
  if (!requirement || requirement.rfp_id !== input.rfp_id) return refuse("invalid_input", "That question is not on this RFP. Read the RFP's Draft page again for its id.");
  const label = rowName(db, requirement.requirement_id) ?? "That question";
  const left = (why: string): ProposeResult => ({ left: { label, why } });

  const closed = draftingRefusal(db, input.rfp_id);
  if (closed) return refuse("not_allowed", closed);
  const current = currentResponse(db, input.requirement_id);
  if (principal.via !== "button" && (isApprovedStatus(current?.status))) return left(`It is ${current.status}, so it stays as it is.`);
  if (await allowanceUsedUp(db, principal.actor_id)) return refusalFor("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });

  try {
    const r = await writeBestGuess(db, gateway, { rfp_id: input.rfp_id, requirement_id: input.requirement_id, actor_id: principal.actor_id, correlation_id: principal.turn_id ?? principal.correlation_id });
    if (!r.ok) return left(r.reason);
    // From a conversation that read text from outside TSI, the proposal says so, as a rewrite's does, so the review says where it came from.
    if (principal.marked) {
      const row = db.select({ provenance: proposed_changes.provenance }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, r.change_id)).get();
      if (row?.provenance) db.update(proposed_changes).set({ provenance: { ...row.provenance, marked: true } }).where(eq(proposed_changes.proposed_change_id, r.change_id)).run();
    }
    return { proposed: { change_id: r.change_id, label } };
  } catch (err) {
    // The page shows this under the answer, so it names the allowance, never the provider or the dollars.
    if (err instanceof SpendCeilingError) return refusalFor("drafter_stopped", { scope: err.scope, period: err.period });
    return left("The writer did not answer. Try again in a minute.");
  }
}
