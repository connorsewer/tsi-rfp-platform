import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { reverserOf } from "@/lib/actions/reversers";
import { changeOf, reverseChanges, type Kept } from "@/lib/actions/undo-core";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { jobs, proposed_changes, requirements, response_items, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { appendEvent } from "@/lib/actions/events";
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
  const reversing = ids.length
    ? db.select({ id: workflow_events.event_id, reverses: reversesOf }).from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), inArray(reversesOf, ids))).all()
    : [];
  // A change taken back and then put back is open again.
  const back = putBackOf(db, rfp_id, reversing.map((r) => r.id));
  const done = new Set(reversing.filter((r) => !back.has(r.id)).map((r) => r.reverses));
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

/** The events among `ids` that Put back the first drafts has put back. */
function putBackOf(db: Db, rfp_id: string, ids: readonly string[]): Set<string> {
  if (!ids.length) return new Set();
  const putsBack = sql<string>`json_extract(${workflow_events.metadata}, '$.puts_back')`;
  return new Set(db.select({ id: putsBack }).from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), inArray(putsBack, [...ids]))).all().map((r) => r.id));
}

/** The newest event on the RFP whose metadata names the run under `key`, by sequence. */
function lastFor(db: Db, rfp_id: string, key: "undoes_run" | "puts_back_run", correlation_id: string): number {
  const named = sql`json_extract(${workflow_events.metadata}, ${`$.${key}`})`;
  return db.select({ s: workflow_events.sequence }).from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), eq(named, correlation_id))).orderBy(desc(workflow_events.sequence)).get()?.s ?? -1;
}

/** Whether a person took back this RFP's newest first-drafts run and has not put it back: first drafts then wait for a person's Draft all. */
export function firstDraftsTakenBack(db: Db, rfp_id: string): boolean {
  const job = latestFirstDraftsRun(db, rfp_id);
  if (!job) return false;
  const took = lastFor(db, rfp_id, "undoes_run", job.correlation_id);
  return took >= 0 && took > lastFor(db, rfp_id, "puts_back_run", job.correlation_id);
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

/**
 * D-506b: Put back the first drafts. Nothing is final until the RFP is sent, so a take back is not final either: each draft
 * it withdrew comes back as it was (its words, its sources, its question's status), and each best guess it removed waits
 * for a person again. One the question no longer has room for stays out: someone answered the question since, or another
 * guess waits on it. No model runs and nothing is charged. Taking the run back again withdraws them again.
 */

type Withdrawn = {
  event: WorkflowEventRow;
  kept: { row: typeof response_items.$inferInsert & { response_item_id: string; requirement_id: string }; sources: Array<typeof source_references.$inferInsert> };
  status_at: string | null;
  status_after: string | null;
};

/** The drafts the run's take back withdrew that are not put back yet, oldest first. */
function withdrawnDrafts(db: Db, rfp_id: string, correlation_id: string): Withdrawn[] {
  const undoes = sql`json_extract(${workflow_events.metadata}, '$.undoes_run')`;
  const rows = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "response_item.draft_withdrawn"), eq(undoes, correlation_id)))
    .orderBy(workflow_events.sequence)
    .all();
  const back = putBackOf(db, rfp_id, rows.map((e) => e.event_id));
  return rows.flatMap((event) => {
    const m = (event.metadata ?? {}) as { kept?: Withdrawn["kept"]; requirement_status_at?: unknown; requirement_status?: unknown };
    if (back.has(event.event_id) || !m.kept?.row) return [];
    return [{ event, kept: m.kept, status_at: typeof m.requirement_status_at === "string" ? m.requirement_status_at : null, status_after: typeof m.requirement_status === "string" ? m.requirement_status : null }];
  });
}

/** The expert questions the run's take back withdrew (a run under "plan" asks them) that are not put back yet. */
function withdrawnQuestions(db: Db, rfp_id: string, correlation_id: string): WorkflowEventRow[] {
  const undoes = sql`json_extract(${workflow_events.metadata}, '$.undoes_run')`;
  const rows = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "sme_question.withdrawn"), eq(undoes, correlation_id)))
    .orderBy(workflow_events.sequence)
    .all();
  const back = putBackOf(db, rfp_id, rows.map((e) => e.event_id));
  return rows.filter((e) => !back.has(e.event_id));
}

/** The run's best guesses its take back removed, still removed. */
function removedGuesses(db: Db, rfp_id: string, correlation_id: string) {
  return db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.batch_id, correlation_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.decision, "rejected"), eq(proposed_changes.note, TAKEN_BACK)))
    .all();
}

/** What Put back the first drafts would bring back now, or why it can't run. Reads and never writes. */
export function putBackPreview(db: Db, rfp_id: string): { ok: true; correlation_id: string; drafts: number; guesses: number } | { ok: false; message: string } {
  const job = latestFirstDraftsRun(db, rfp_id);
  if (!job || !firstDraftsTakenBack(db, rfp_id)) return { ok: false, message: "No first drafts were taken back on this RFP." };
  const drafts = withdrawnDrafts(db, rfp_id, job.correlation_id).length + withdrawnQuestions(db, rfp_id, job.correlation_id).length;
  const guesses = removedGuesses(db, rfp_id, job.correlation_id).length;
  if (!drafts && !guesses) return { ok: false, message: "Nothing that was taken back is left to put back." };
  return { ok: true, correlation_id: job.correlation_id, drafts, guesses };
}

/** Puts back the drafts and best guesses the newest first-drafts run's take back withdrew, where the question still has room for them. */
export function putBackRun(db: Db, principal: Principal, input: { rfp_id: string }): TakeBack {
  const run = putBackPreview(db, input.rfp_id);
  if (!run.ok) return refused(run.message);
  const correlation_id = run.correlation_id;
  const by: Principal = { ...principal, correlation_id: `put-back.${correlation_id}` };
  // A version at or past the one withdrawn means someone answered the question since; an older one is what the draft was written over.
  const answered = (tx: Db, requirement_id: string, version = 1) =>
    !!tx.select({ id: response_items.response_item_id }).from(response_items).where(and(eq(response_items.requirement_id, requirement_id), gte(response_items.version, version))).get();

  const { reversed, kept } = db.transaction((t) => {
    const tx = txDb(t);
    const reversed: string[] = [];
    const kept: Kept[] = [];
    for (const w of withdrawnDrafts(tx, input.rfp_id, correlation_id)) {
      const what = `The draft of ${answerName(tx, w.kept.row.requirement_id)}`;
      if (answered(tx, w.kept.row.requirement_id, w.kept.row.version ?? 1)) {
        kept.push({ what, why: "The question has an answer now, so the draft stays out." });
        continue;
      }
      const have = new Set(
        w.kept.sources.length
          ? tx.select({ id: source_references.source_reference_id }).from(source_references).where(inArray(source_references.source_reference_id, w.kept.sources.map((x) => x.source_reference_id!))).all().map((r) => r.id)
          : [],
      );
      const missing = w.kept.sources.filter((x) => !have.has(x.source_reference_id!));
      if (missing.length) tx.insert(source_references).values(missing).run();
      tx.insert(response_items).values(w.kept.row).run();
      // Its question goes back to the status it had, unless someone moved it since.
      const now = tx.select({ s: requirements.status }).from(requirements).where(eq(requirements.requirement_id, w.kept.row.requirement_id)).get()?.s;
      if (w.status_at && w.status_after && now === w.status_after)
        tx.update(requirements).set({ status: w.status_at as typeof requirements.$inferSelect.status }).where(eq(requirements.requirement_id, w.kept.row.requirement_id)).run();
      appendEvent(tx, by, {
        rfp_id: input.rfp_id,
        event_type: "response_item.draft_put_back",
        previous_state: null,
        new_state: w.kept.row.status ?? "drafted",
        reason: PUT_BACK,
        related_object_type: "response_item",
        related_object_id: w.kept.row.response_item_id,
        metadata: { requirement_id: w.kept.row.requirement_id, version: w.kept.row.version, puts_back: w.event.event_id, puts_back_run: correlation_id },
      });
      reversed.push(what);
    }
    for (const e of withdrawnQuestions(tx, input.rfp_id, correlation_id)) {
      const q = e.related_object_id ? tx.select().from(sme_questions).where(eq(sme_questions.sme_question_id, e.related_object_id)).get() : undefined;
      const what = `The expert question about ${q?.requirement_id ? answerName(tx, q.requirement_id) : "an answer"}`;
      if (!q || q.status !== "withdrawn") {
        kept.push({ what, why: "It changed since, so it stays as it is." });
        continue;
      }
      tx.update(sme_questions).set({ status: "pending_dispatch_approval" }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
      appendEvent(tx, by, {
        rfp_id: input.rfp_id,
        event_type: "sme_question.put_back",
        previous_state: "withdrawn",
        new_state: "pending_dispatch_approval",
        reason: PUT_BACK,
        related_object_type: "sme_question",
        related_object_id: q.sme_question_id,
        metadata: { puts_back: e.event_id, puts_back_run: correlation_id },
      });
      reversed.push(what);
    }
    for (const g of removedGuesses(tx, input.rfp_id, correlation_id)) {
      const what = `The best guess for ${answerName(tx, g.target_id)}`;
      const waiting = tx
        .select({ id: proposed_changes.proposed_change_id })
        .from(proposed_changes)
        .where(and(eq(proposed_changes.target_type, g.target_type), eq(proposed_changes.target_id, g.target_id), eq(proposed_changes.decision, "pending")))
        .get();
      if (answered(tx, g.target_id) || waiting) {
        kept.push({ what, why: waiting ? "Another change waits on the question, so the guess stays out." : "The question has an answer now, so the guess stays out." });
        continue;
      }
      const done = tx
        .update(proposed_changes)
        .set({ decision: "pending", decided_by: null, decided_at: null, note: null })
        .where(and(eq(proposed_changes.proposed_change_id, g.proposed_change_id), eq(proposed_changes.decision, "rejected"), eq(proposed_changes.note, TAKEN_BACK)))
        .run();
      if (!done.changes) continue;
      appendEvent(tx, by, {
        rfp_id: input.rfp_id,
        event_type: "proposed_change.put_back",
        previous_state: "rejected",
        new_state: "pending",
        reason: PUT_BACK,
        related_object_type: g.target_type,
        related_object_id: g.target_id,
        metadata: { source: g.source, batch_id: g.batch_id, proposed_change_id: g.proposed_change_id, puts_back_run: correlation_id },
      });
      reversed.push(what);
    }
    return { reversed, kept };
  });
  const stay = kept.length ? `${count(kept.length, "change")} ${kept.length === 1 ? "stays" : "stay"} out; the list says why.` : null;
  if (!reversed.length) return { ok: false, message: ["Nothing was put back.", stay].filter(Boolean).join(" "), reversed, kept, refresh: [] };
  return { ok: true, message: [`Put back ${count(reversed.length, "change")} from the first drafts.`, stay].filter(Boolean).join(" "), reversed, kept, refresh: [] };
}

/** The reason each putting-back event carries, which Activity shows beside it. */
export const PUT_BACK = "Put back the first drafts brought this back.";
