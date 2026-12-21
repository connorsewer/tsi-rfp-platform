import { z } from "zod";
import { whatOfChange } from "@/lib/actions/change-words";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { reverseChanges, type Kept } from "@/lib/actions/undo-core";
import { openChanges, stillWriting, unitEvents, unitProposals, withdrawProposals } from "@/lib/actions/undo-unit";
import { chargeOf, chargeTo } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { txDb } from "@/lib/domain/tx";
import { answerName } from "@/lib/write/answer-name";
import { agentPrincipal } from "./acts";
import { define, type AgentIdentity, type Op } from "./ops";
import { correlationPrefix } from "./spend";
import { agentActsOn } from "./switch";
import { rowNamers } from "@/lib/extract/row-name";

/**
 * D-568 step C. Undo for an agent's call: what one call of a key changed comes back as a stack, the
 * same reverses and the same stop as Ask's Undo this turn (`lib/ask/undo.ts`). A call is one unit:
 * every event, background run and proposal it wrote carries its call id (`runOp`'s charge). A key
 * undoes only its own calls (its actor and its own call ids), and only while its person can still
 * change things: an agent acts as a writer or reads only, and no act a key runs is a super admin's
 * (`agentDoor`), so its person's role now is each act's check. Undo's own call is never undone again
 * (no redo). Its events say `via: "mcp"`, name the call in `undoes_turn` and carry no unit of their own.
 */

/** The note on proposed words an undo_call withdrew. */
const WITHDRAWN = "Withdrawn when its call was undone.";

export type CallUndone = { ok: true; message: string; reversed: string[]; kept: Kept[]; withdrawn: number } | (ActionRefusal & { reversed?: string[]; kept?: Kept[]; withdrawn?: number });

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Takes back what one of this agent's calls changed, as a stack, and says what came back and what stays. */
export function undoCall(db: Db, agent: AgentIdentity, call_id: string): CallUndone {
  const prefix = correlationPrefix(agent.name);
  if (!call_id.startsWith(prefix)) return refusal("call_missing");
  if (call_id.slice(prefix.length).split(":")[0] === UNDO_CALL) return refusal("call_was_undo");
  if (!unitEvents(db, agent.actor_id, [call_id]).length && !unitProposals(db, agent.actor_id, [call_id]).length) return refusal("call_missing");
  const writing = stillWriting(db, call_id);
  if (writing === "drafting") return refusal("call_drafting");
  if (writing) return refusal("call_run_going");
  const principal = agentPrincipal(db, agent, `undo.${call_id}`);
  if (!principal) return refusal("call_reads_only");
  // Its reversing events carry no unit: they are never a call's own writes.
  const { turn_id: _unit, ...by } = principal;

  return chargeTo(chargeOf(by), () =>
    db.transaction((tx): CallUndone => {
      const t = txDb(tx);
      const named = rowNamers(t);
      const { reversed, kept, stop, older } = reverseChanges(tx, openChanges(t, agent.actor_id, call_id).values(), { principal: by, undoes_turn: call_id }, { what: (events) => whatOfChange(events, (id) => answerName(t, id, named)) });
      const withdrawn = withdrawProposals(t, agent.actor_id, call_id, kept, WITHDRAWN);
      const report = { reversed, kept, withdrawn };
      const did = [reversed.length ? `Undid ${count(reversed.length, "change")}.` : null, withdrawn ? `Withdrew the new words it proposed for ${count(withdrawn, "answer")}.` : null];
      if (stop) {
        const message = [...did, stop.why, older > 0 ? `Undo stopped there, so ${count(older, "older change")} ${older === 1 ? "stays" : "stay"} too.` : "Undo stopped there."];
        return { ...refuse("moved_on", message.filter(Boolean).join(" ")), ...report };
      }
      if (!reversed.length && !withdrawn) return { ...refusal(kept.length ? "call_all_kept" : "call_nothing_left"), ...report };
      return { ok: true, message: [...did, kept.length ? `${count(kept.length, "change")} ${kept.length === 1 ? "stays" : "stay"}.` : null].filter(Boolean).join(" "), ...report };
    }),
  );
}

const UNDO_CALL = "undo_call";

/**
 * undo_call, in the work lane: a call is not an act, so the surface keeps it as its own op beside the definitions.
 * Served only with AGENT_ACTS on, where a run says its call_id: off, the ops of D-079 stay exactly as they are.
 */
export const UNDO_CALL_OP: Op = define({
  name: UNDO_CALL,
  title: "Undo one of your calls",
  description:
    "Takes back what one of your earlier calls changed, by the call_id that call returned. Its changes come back newest first, each one whole; it stops at a change someone has made since, and says which changes came back and which stay. New words the call proposed that still wait are withdrawn. It undoes only your own calls, never another agent's or a person's work.",
  kind: "work",
  input: { call_id: z.string().min(1).max(200).describe("The call_id an earlier call returned.") },
  run: (ctx, args) => undoCall(ctx.db, ctx.agent, args.call_id),
  when: agentActsOn,
});
