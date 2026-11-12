import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { reverserOf } from "@/lib/actions/reversers";
import { changeOf, reverseChanges, type Kept } from "@/lib/actions/undo-core";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { jobs, proposed_changes, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { txDb } from "@/lib/domain/tx";
import { drafterLive } from "@/lib/extract/jobs";
import { answerName } from "@/lib/write/answer-name";

/**
 * D-506: Take back this run. A drafting run that started on its own (first drafts) wrote its drafts
 * and its expert questions under one correlation id. Taking it back withdraws each of them that
 * nobody has changed since, by the same reversers Ask's Undo this turn uses: a draft goes, and the
 * version before it is the answer again; an expert question still waiting for approval is withdrawn.
 * One a person worked on, approved, exported or sent stays, and the others still come back, since no
 * draft of a run builds on another. Nothing is approved and nothing is sent, so nothing else is
 * needed. Only a run that started on its own is taken back here: a person's Draft all is undone by
 * Ask's Undo on its turn, or answer by answer.
 */

/** The reason each withdrawing event carries, which Activity shows beside it. */
export const TAKEN_BACK = "Take back this run put this back.";

export type TakeBack = { ok: boolean; message: string; reversed: string[]; kept: Kept[]; refresh: string[] };

const refused = (message: string): TakeBack => ({ ok: false, message, reversed: [], kept: [], refresh: [] });

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** A change of the run, as the list names it. */
function whatOf(db: Db, events: readonly WorkflowEventRow[]): string {
  const e = events[0];
  const m = (e.metadata ?? {}) as { requirement_id?: unknown };
  const q = typeof m.requirement_id === "string" ? answerName(db, m.requirement_id) : "an answer";
  return e.event_type === "sme_question.drafted" ? `The expert question about ${q}` : `The draft of ${q}`;
}

/** The run's changes Take back can still reverse, newest first, each the events it wrote on one record. */
function openChanges(db: Db, rfp_id: string, correlation_id: string): Map<string, WorkflowEventRow[]> {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.correlation_id, correlation_id)))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .filter((e) => reverserOf(e));
  const ids = events.map((e) => e.event_id);
  const reversesOf = sql<string>`json_extract(${workflow_events.metadata}, '$.reverses')`;
  const done = new Set(
    ids.length
      ? db
          .select({ id: reversesOf })
          .from(workflow_events)
          .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(reversesOf, ids)))
          .all()
          .map((r) => r.id)
      : [],
  );
  const changes = new Map<string, WorkflowEventRow[]>();
  for (const e of events) if (!done.has(e.event_id)) changes.set(changeOf(e), [...(changes.get(changeOf(e)) ?? []), e]);
  return changes;
}

/** The newest run of first drafts on the RFP: one that started on its own, never a person's Draft all. */
export function latestFirstDraftsRun(db: Db, rfp_id: string) {
  const autopilot = sql`json_extract(${jobs.payload}, '$.autopilot')`;
  return db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, "drafting"), eq(autopilot, 1))).orderBy(desc(jobs.created_at)).get();
}

/** D-506 step 2: the run's best guesses still waiting for a person. Taking the run back withdraws them as the person's own removal. */
function waitingGuesses(db: Db, rfp_id: string, correlation_id: string) {
  return db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.batch_id, correlation_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.decision, "pending")))
    .all();
}

/** Whether a person took back this RFP's newest first-drafts run: first drafts then wait for a person's Draft all. */
export function firstDraftsTakenBack(db: Db, rfp_id: string): boolean {
  const job = latestFirstDraftsRun(db, rfp_id);
  if (!job) return false;
  const undoes = sql`json_extract(${workflow_events.metadata}, '$.undoes_run')`;
  return !!db.select({ id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), eq(undoes, job.correlation_id))).get();
}

/** What Take back this run would withdraw now, or why it can't run. Reads and never writes. */
export function takeBackPreview(db: Db, rfp_id: string): { ok: true; correlation_id: string; changes: Map<string, WorkflowEventRow[]>; guesses: number } | { ok: false; message: string } {
  const job = latestFirstDraftsRun(db, rfp_id);
  if (!job) return { ok: false, message: "No first drafts ran on this RFP." };
  if (drafterLive(job)) {
    return { ok: false, message: "First drafts are still running. Stop them first, then take the run back." };
  }
  const changes = openChanges(db, rfp_id, job.correlation_id);
  const guesses = waitingGuesses(db, rfp_id, job.correlation_id).length;
  if (!changes.size && !guesses) return { ok: false, message: "Nothing from the first-drafts run is left to take back." };
  return { ok: true, correlation_id: job.correlation_id, changes, guesses };
}

/** Removes one waiting guess as the person taking the run back. False when someone decided it first. */
function removeGuess(db: Db, g: typeof proposed_changes.$inferSelect, by: { actor_id: string; correlation_id: string; undoes_run: string }): boolean {
  const at = new Date().toISOString();
  const done = db
    .update(proposed_changes)
    .set({ decision: "rejected", decided_by: by.actor_id, decided_at: at, note: TAKEN_BACK })
    .where(and(eq(proposed_changes.proposed_change_id, g.proposed_change_id), eq(proposed_changes.decision, "pending")))
    .run();
  if (!done.changes) return false;
  recordEvent(db, {
    correlation_id: by.correlation_id,
    rfp_id: g.rfp_id,
    event_type: "proposed_change.rejected",
    actor_type: "user",
    actor_id: by.actor_id,
    previous_state: "pending",
    new_state: "rejected",
    reason: TAKEN_BACK,
    related_object_type: g.target_type,
    related_object_id: g.target_id,
    metadata: { source: g.source, batch_id: g.batch_id, base_version: g.base_version, undoes_run: by.undoes_run },
  });
  return true;
}

/** Takes back the drafts, expert questions and waiting best guesses the newest first-drafts run wrote that nobody has changed since. */
export function takeBackRun(db: Db, principal: Principal, input: { rfp_id: string }): TakeBack {
  const run = takeBackPreview(db, input.rfp_id);
  if (!run.ok) return refused(run.message);
  const { correlation_id, changes } = run;

  const by = { principal: { ...principal, correlation_id: `take-back.${correlation_id}` }, undoes_run: correlation_id, reason: TAKEN_BACK };
  const { reversed, kept, refresh } = db.transaction((tx) => {
    const done = reverseChanges(tx, changes.values(), by, { what: (events) => whatOf(txDb(tx), events), independent: true });
    // A best guess waiting for a person is removed as that person's own removal, so first drafts never guess it again.
    for (const g of waitingGuesses(txDb(tx), input.rfp_id, correlation_id)) {
      if (!removeGuess(txDb(tx), g, { actor_id: principal.actor_id, correlation_id: by.principal.correlation_id, undoes_run: correlation_id })) continue;
      done.reversed.push(`The best guess for ${answerName(txDb(tx), g.target_id)}`);
    }
    return done;
  });
  const stay = kept.length ? `${count(kept.length, "change")} ${kept.length === 1 ? "stays" : "stay"}; the list says why.` : null;
  if (!reversed.length) return { ok: false, message: ["Nothing was taken back.", stay].filter(Boolean).join(" "), reversed, kept, refresh };
  return { ok: true, message: [`Took back ${count(reversed.length, "change")} from this run.`, stay].filter(Boolean).join(" "), reversed, kept, refresh };
}
