import { mayEdit } from "@/lib/auth/may";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { leaveTurnCards } from "@/lib/actions/cards";
import type { ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { definitions } from "@/lib/actions/registry";
import { reverserOf } from "@/lib/actions/reversers";
import { whatOfChange } from "@/lib/actions/change-words";
import { changeOf, reverseChanges, type Kept } from "@/lib/actions/undo-core";
import { liveJobs, openChanges, reversedIds, stillWriting as unitStillWriting, unitEvents, unitIdOf, unitProposals, withdrawProposals } from "@/lib/actions/undo-unit";
import { answerName } from "@/lib/write/answer-name";
export type { Kept } from "@/lib/actions/undo-core";
import { chargeOf, chargeTo } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { ask_turns, proposed_changes, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { rowNamers } from "@/lib/extract/row-name";

/**
 * Undo this turn. Ask runs an act itself only when this can reverse it
 * (D-181's press rule), so every act a turn ran, and every act its maker pressed on one of its
 * cards, wrote events that name the turn (`turn_id`, from the charge). Undo finds them by that exact
 * id, never a prefix, and takes the turn's changes back as a stack: newest first, each one whole
 * (its events under one savepoint) or not at all. It stops at the first change that can't come
 * back, a record someone changed since or an RFP closed since, and says which changes it took back
 * and which stay, so nothing is left half done and nothing older is reversed under a newer change.
 *
 * Acts the person pressed on the turn's cards that can't be undone stay, and Undo lists them; they
 * never stop it. Draft all pressed on the turn's card is undone draft by draft: each untouched draft
 * is withdrawn, and one someone has touched stays without keeping the others (`lib/draft/draft-undo.ts`). Undo
 * waits while the run is still drafting. A card the turn left waiting is dismissed, so nothing from an undone turn can be
 * pressed later. New words the turn proposed for an answer that still wait are withdrawn, as a
 * rejection; words someone accepted are the answer's version now, and stay with the others.
 *
 * The reverses are Undo's own, never a run through an act's door (`runAction`): they need Ask on and
 * a person who can write, not Ask's acts (`askActsOn`), so a person can still take back what Ask did
 * after the switch goes off. Only the person whose turn it was may undo it. Its events say
 * `via: "ask"`, name what they reverse, and carry no turn, so they are never a turn's own writes.
 */

/** Where a turn's changes stand, for the panel: how many Undo can still take back, and how many it has. */
export interface TurnUndo {
  open: number;
  undone: number;
}

/** What an undo did: the changes it took back, newest first, and the ones that stay. */
export interface UndoReport {
  reversed: string[];
  kept: Kept[];
  dismissed: number;
  /** Proposed words the turn left waiting, withdrawn. */
  withdrawn: number;
  undo: TurnUndo;
  refresh: string[];
}

/** Every change came back. When one couldn't, Undo refuses `moved_on` with the same report. */
export type Undone = ({ ok: true; message: string } & UndoReport) | (ActionRefusal & Partial<UndoReport>);

/** For each turn that changed something Undo can take back, where its changes stand. */
export function undoViews(db: Db, principal: Pick<Principal, "actor_id">, turn_ids: readonly string[]): Record<string, TurnUndo> {
  if (!turn_ids.length) return {};
  const reversed = reversedIds(db, principal.actor_id, turn_ids);
  const byTurn = new Map<string, Map<string, boolean>>();
  for (const e of unitEvents(db, principal.actor_id, turn_ids)) {
    if (!reverserOf(e)) continue;
    const turn = String(e.metadata.turn_id);
    const changes = byTurn.get(turn) ?? new Map<string, boolean>();
    byTurn.set(turn, changes);
    // A change is undone once every event in it is.
    changes.set(changeOf(e), (changes.get(changeOf(e)) ?? true) && reversed.has(e.event_id));
  }
  const views = new Map<string, TurnUndo>(
    [...byTurn].map(([turn, changes]) => {
      const undone = [...changes.values()].filter(Boolean).length;
      return [turn, { open: changes.size - undone, undone }];
    }),
  );
  // Proposed words still waiting count as a change Undo takes back; ones it withdrew, as undone.
  for (const p of unitProposals(db, principal.actor_id, turn_ids)) {
    const v = views.get(p.batch_id) ?? { open: 0, undone: 0 };
    if (p.decision === "pending") v.open++;
    else if (p.decision === "rejected" && p.note === WITHDRAWN) v.undone++;
    else continue;
    views.set(p.batch_id, v);
  }
  return Object.fromEntries(views);
}

/**
 * What a failed turn left behind, for the sentence under it: `nothing` when it
 * wrote no event and made no card or proposal; `undo` when Undo this turn can still take something
 * back; `cards` when all it left is cards still waiting, so nothing of it has run (an act with no
 * reverse, or any act in a marked conversation under `ASK_ACTS_MARKED=cards`); `stays` otherwise.
 */
export type FailedWrote = "nothing" | "undo" | "cards" | "stays";

export function failedWrote(db: Db, principal: Pick<Principal, "actor_id">, turn_ids: readonly string[]): Record<string, FailedWrote> {
  if (!turn_ids.length) return {};
  const wrote = new Set(
    db
      .select({ turn: unitIdOf })
      .from(workflow_events)
      .where(inArray(unitIdOf, [...turn_ids]))
      .all()
      .map((r) => String(r.turn)),
  );
  const made = db.select().from(proposed_changes).where(inArray(proposed_changes.batch_id, [...turn_ids])).all();
  const undo = undoViews(db, principal, turn_ids);
  return Object.fromEntries(
    turn_ids.map((turn): [string, FailedWrote] => {
      const mine = made.filter((p) => p.batch_id === turn);
      if (!wrote.has(turn) && !mine.length) return [turn, "nothing"];
      if ((undo[turn]?.open ?? 0) > 0) return [turn, "undo"];
      if (!wrote.has(turn) && mine.every((p) => p.action !== null && p.decision === "pending")) return [turn, "cards"];
      return [turn, "stays"];
    }),
  );
}

/** The note a proposal Undo withdrew keeps, so the turn reads as undone. */
const WITHDRAWN = "Withdrawn when its turn was undone.";

let byName: Map<string, ActionDef> | null = null;
const defOf = (name: string) => (byName ??= new Map(definitions().map((d) => [d.name, d] as const))).get(name);

/**
 * Whether a background run this turn started is still writing: Draft all pressed on its card (queued,
 * running, or stopped but still finishing the draft in progress, since Stop ends the run between
 * drafts), or another run an act started for the turn, a read of the RFP again or of the library
 * (such runs are charged to their starter and carry the turn). A row whose worker went
 * quiet reads as stopped.
 */
export const stillWriting = unitStillWriting;

/** Of these turns, the ones a background run they started is still writing for: `stillWriting` for a page of them at once (Conversations' Delete). */
export function writingTurns(db: Db, turn_ids: readonly string[]): Set<string> {
  return new Set(liveJobs(db, turn_ids).map((job) => job.unit_id));
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Takes back what one turn changed, as a stack, and reports what came back and what stays. */
export function undoTurn(db: Db, principal: Principal, turn_id: string): Undone {
  const turn = db.select().from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get();
  if (!turn || turn.actor_id !== principal.actor_id) return refusal("turn_missing");
  if (!mayEdit(principal.role)) return refusal("role_writer");
  if (turn.status === "running") return refusal("undo_running");
  const writing = stillWriting(db, turn_id);
  if (writing === "drafting") return refusal("undo_drafting");
  if (writing) return refusal("undo_run_going");

  const { turn_id: _turn, marked: _marked, ...person } = principal;
  const by: Principal = { ...person, via: "ask", correlation_id: `undo.${turn_id}` };

  return chargeTo(chargeOf(by), () =>
    db.transaction((tx): Undone => {
      const t = txDb(tx);
      const named = rowNamers(t);
      const { reversed, kept, stop, older, refresh: pages } = reverseChanges(tx, openChanges(t, principal.actor_id, turn_id).values(), { principal: by, undoes_turn: turn_id }, { what: (events) => whatOfChange(events, (id) => answerName(t, id, named)) });
      const refresh = new Set(pages);

      // Acts pressed on the turn's cards that can't be undone stay, and say so; they don't stop Undo.
      const pressed = t
        .select()
        .from(proposed_changes)
        .where(and(eq(proposed_changes.batch_id, turn_id), isNotNull(proposed_changes.action), eq(proposed_changes.decision, "accepted"), eq(proposed_changes.decided_by, principal.actor_id)))
        .all();
      for (const card of pressed) {
        const def = card.action ? defOf(card.action) : undefined;
        if (def?.undo === "reversed") continue;
        // D-451: an act a person can change again on its page says how, not "cannot be undone".
        kept.push({ what: card.preview?.says ?? card.proposed_text, why: def?.changeable ? `You pressed its card. ${def.changeable}` : "You pressed its card, and it cannot be undone." });
      }

      const dismissed = leaveTurnCards(t, by, turn_id);
      const withdrawn = withdrawProposals(t, principal.actor_id, turn_id, kept, WITHDRAWN);
      if (withdrawn) for (const p of unitProposals(t, principal.actor_id, [turn_id])) if (p.rfp_id) refresh.add(`/rfps/${p.rfp_id}`);
      const report: UndoReport = { reversed, kept, dismissed, withdrawn, undo: undoViews(t, principal, [turn_id])[turn_id] ?? { open: 0, undone: 0 }, refresh: [...refresh] };
      const did = [
        reversed.length ? `Undid ${count(reversed.length, "change")}.` : null,
        withdrawn ? `Withdrew the new words it proposed for ${count(withdrawn, "answer")}.` : null,
        dismissed ? `Dismissed ${count(dismissed, "card")} it left for you.` : null,
      ];
      if (stop) {
        const message = [...did, stop.why, older > 0 ? `Undo stopped there, so ${count(older, "older change")} ${older === 1 ? "stays" : "stay"} too.` : "Undo stopped there.", "Look at it on the page; pressing Undo again will not change it."];
        return { ...refuse("moved_on", message.filter(Boolean).join(" ")), ...report };
      }
      if (!reversed.length && !dismissed && !withdrawn) return { ...refusal(kept.length ? "undo_all_kept" : "undo_nothing_left"), ...report };
      return { ok: true, message: [...did, kept.length ? `${count(kept.length, "change")} ${kept.length === 1 ? "stays" : "stay"}.` : null].filter(Boolean).join(" "), ...report };
    }),
  );
}
