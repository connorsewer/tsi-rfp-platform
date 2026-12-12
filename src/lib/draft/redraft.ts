import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { RFP_LIFECYCLE_STATE } from "@/lib/domain/enums";
import { ai_runs, answer_comments, jobs, proposed_changes, response_items, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { contentRetrievalAndResponseDraftTask } from "@/lib/ai-gateway/tasks/content-retrieval-and-response-draft";
import { heldByList } from "@/lib/extract/list-gate";
import { draftDeclines, draftingRefusal } from "./draft";
import { withdrawVersion } from "./draft-undo";
import { FIRST_DRAFTS_GUESS_BY } from "./guess-hold";
import { drafterLive } from "@/lib/extract/jobs";
import { txDb } from "@/lib/domain/tx";
import { personDraftWork, personWorkedOn, putBackSetAside, type Actor } from "./untouched";

/**
 * D-595 PR B. Redraft untouched answers: the drafter before D-595 declined a question the library had nothing for and
 * wrote more timidly, so each answer only it wrote, that nobody has touched, is drafted again by the current drafter.
 * - Which questions (`redraftable`, read by the count and the run alike): an answer whose newest version the older
 *   drafter wrote and no person has worked on (D-521, `personDraftWork`); a question the older drafter declined; and a
 *   question that has only a best guess first drafts wrote. Never one with a comment or an expert question on it, one
 *   a list review holds, or any question once the RFP is submitted or closed. A version with no AI run (a copy, an
 *   import) is not redraftable. The current drafter's own versions are not, so pressing twice redrafts nothing.
 * - The run sets each question's Signet work aside just before drafting it, under the run's correlation, so a stopped
 *   run leaves the rest as they were. Put back (`putBackRedrafted`) withdraws the new drafts nobody has touched and
 *   brings back what was set aside, for every run nobody has undone, never while a redraft is running.
 */

/** The reason a set-aside version carries, which Activity shows. */
export const REDRAFTED = "Redraft untouched answers drafted this question again.";
/** The reason a version brought back carries when the redraft wrote no new draft for it. */
export const REDRAFT_KEPT = "Redraft untouched answers wrote no new draft here, so this version came back.";
/** The reason one brought back carries. */
export const REDRAFT_BACK = "Undo of Redraft untouched answers brought this version back.";

/**
 * The first drafter under D-595's rule. A later prompt change that keeps the rule (a minor version, such as D-591's
 * writer words) makes no draft worth paying for again, so "older" is measured against this, not the task's version now.
 */
export const RULE_DRAFTER = "2.0.0";

/** Whether a drafter version came before D-595's rule, as numbers: "1.14.0" is older than "2.0.0". */
export function olderDrafter(version: string, current = RULE_DRAFTER): boolean {
  const parts = (v: string) => v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [a, b] = [parts(version), parts(current)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

/** Questions a person has started a conversation on: a comment not withdrawn, or an expert question in any state (a closed one too, which is the safe side). */
function talkedAbout(db: Db, rfp_id: string): Set<string> {
  const ids = db.select({ id: answer_comments.requirement_id }).from(answer_comments).where(and(eq(answer_comments.rfp_id, rfp_id), isNull(answer_comments.withdrawn_at))).all();
  const asked = db.select({ id: sme_questions.requirement_id }).from(sme_questions).where(eq(sme_questions.rfp_id, rfp_id)).all();
  return new Set([...ids, ...asked].map((r) => r.id).filter((id): id is string => !!id));
}

const SUBMITTED_AT = RFP_LIFECYCLE_STATE.indexOf("submitted");

/** The questions Redraft untouched answers would draft again, in no order. Empty when the RFP may not be drafted. */
export function redraftable(db: Db, rfp_id: string): Set<string> {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || RFP_LIFECYCLE_STATE.indexOf(rfp.state) >= SUBMITTED_AT || draftingRefusal(db, rfp_id)) return new Set();
  const person = personDraftWork(db, rfp_id);
  const talked = talkedAbout(db, rfp_id);
  const held = heldByList(db, rfp_id);
  const open = (id: string) => !person.has(id) && !talked.has(id) && !held.has(id);
  const out = new Set<string>();

  // The newest version of each answer, and the drafter that wrote it.
  const newest = new Map<string, { version: number; task: string | null; task_version: string | null }>();
  for (const r of db
    .select({ id: response_items.requirement_id, version: response_items.version, task: ai_runs.task_id, task_version: ai_runs.task_version })
    .from(response_items)
    .leftJoin(ai_runs, eq(ai_runs.ai_run_id, response_items.ai_run_id))
    .where(eq(response_items.rfp_id, rfp_id))
    .all()) {
    const seen = newest.get(r.id);
    if (!seen || r.version > seen.version) newest.set(r.id, { version: r.version, task: r.task, task_version: r.task_version });
  }
  // A decline by the current drafter is its answer, even where the older version came back, so pressing again never pays for it twice.
  const declinedBy = declinedVersions(db, rfp_id);
  const currentDeclined = (id: string) => { const v = declinedBy.get(id); return !!v && !olderDrafter(v); };
  for (const [id, v] of newest) if (open(id) && !currentDeclined(id) && v.task === contentRetrievalAndResponseDraftTask.id && v.task_version && olderDrafter(v.task_version)) out.add(id);

  // A decline by an older drafter, or one that names no run (the drafter before D-595 declined a question with no source without one).
  const declines = draftDeclines(db, rfp_id);
  for (const id of declines.keys()) {
    const v = declinedBy.get(id);
    if (open(id) && (!v || olderDrafter(v))) out.add(id);
  }

  for (const g of db
    .select({ id: proposed_changes.target_id })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.decision, "pending"), eq(proposed_changes.created_by, FIRST_DRAFTS_GUESS_BY)))
    .all())
    if (open(g.id) && !newest.has(g.id) && !currentDeclined(g.id)) out.add(g.id);
  return out;
}

/** The drafter version of each question's newest decline; null when the decline names no run (written before runs were kept). */
function declinedVersions(db: Db, rfp_id: string): Map<string, string | null> {
  const runId = sql<string | null>`json_extract(${workflow_events.metadata}, '$.ai_run_id')`;
  const rows = db
    .select({ id: workflow_events.related_object_id, task_version: ai_runs.task_version })
    .from(workflow_events)
    .leftJoin(ai_runs, eq(ai_runs.ai_run_id, runId))
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "response_item.draft_declined")))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const out = new Map<string, string | null>();
  for (const r of rows) if (r.id && !out.has(r.id)) out.set(r.id, r.task_version ?? null);
  return out;
}

/** The newest Redraft untouched answers run on the RFP. */
export function latestRedraftRun(db: Db, rfp_id: string) {
  const redraft = sql`json_extract(${jobs.payload}, '$.redraft')`;
  return db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, "drafting"), eq(redraft, 1))).orderBy(desc(jobs.created_at)).get();
}

/** The questions a redraft run set Signet's work aside on, from the events it wrote. */
function setAsideBy(db: Db, rfp_id: string, correlation_id: string): string[] {
  const setBy = sql`json_extract(${workflow_events.metadata}, '$.set_aside_by')`;
  const ofRow = sql<string>`json_extract(${workflow_events.metadata}, '$.requirement_id')`;
  const fromVersions = db.select({ id: ofRow }).from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "response_item.draft_withdrawn"), eq(setBy, correlation_id))).all();
  const fromGuesses = db.select({ id: proposed_changes.target_id }).from(proposed_changes).where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.note, `set aside by ${correlation_id}`))).all();
  return [...new Set([...fromVersions, ...fromGuesses].map((r) => r.id).filter(Boolean))];
}

interface Redrafted {
  /** The run each question was redrafted by, newest run first. Runs never share a question: a redrafted one is the current drafter's. */
  runs: { correlation_id: string; ids: string[] }[];
  ids: string[];
  touched: string[];
}

/** The redraft runs nobody has undone, newest first, what each redrafted, and each new draft a person has worked on since. */
function redrafted(db: Db, rfp_id: string): Redrafted {
  const redraft = sql`json_extract(${jobs.payload}, '$.redraft')`;
  const undone = sql`json_extract(${workflow_events.metadata}, '$.redraft_undone')`;
  const runs: Redrafted["runs"] = [];
  for (const run of db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, "drafting"), eq(redraft, 1))).orderBy(desc(jobs.created_at)).all()) {
    if (db.select({ id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), eq(undone, run.correlation_id))).get()) continue;
    const wrote = (id: string) => drafted(db, id, run.correlation_id);
    const empty = (id: string) => !db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.requirement_id, id)).get();
    const ids = [...new Set([...setAsideBy(db, rfp_id, run.correlation_id).filter((id) => wrote(id) || empty(id)), ...((run.payload as { only?: string[] }).only ?? []).filter(wrote)])];
    if (ids.length) runs.push({ correlation_id: run.correlation_id, ids });
  }
  const ids = runs.flatMap((r) => r.ids);
  return { runs, ids, touched: ids.filter((id) => personWorkedOn(db, id)) };
}

const STILL_RUNNING = "The redraft is still running. Stop it first, then undo it.";

/** Whether the run wrote a version on this question. */
const drafted = (db: Db, requirement_id: string, correlation_id: string) =>
  !!db.select({ id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.event_type, "response_item.drafted"), eq(workflow_events.correlation_id, correlation_id), eq(sql`json_extract(${workflow_events.metadata}, '$.requirement_id')`, requirement_id))).get();

export function redraftBackPreview(db: Db, rfp_id: string): { ok: true; correlation_id: string; back: number; kept: number } | { ok: false; message: string } {
  if (drafterLive(latestRedraftRun(db, rfp_id))) return { ok: false, message: STILL_RUNNING };
  const r = redrafted(db, rfp_id);
  if (!r.ids.length) return { ok: false, message: "No redraft is left to undo." };
  return { ok: true, correlation_id: r.runs.map((x) => x.correlation_id).join(","), back: r.ids.length - r.touched.length, kept: r.touched.length };
}

/**
 * Undo of Redraft untouched answers: on each question the run redrafted that nobody has touched since, the new
 * versions are withdrawn and the old versions and best guess come back. One a person worked on since stays as it is.
 */
export function putBackRedrafted(db: Db, principal: Actor, rfp_id: string): { ok: boolean; message: string; back: number; kept: number } {
  if (drafterLive(latestRedraftRun(db, rfp_id))) return { ok: false, message: STILL_RUNNING, back: 0, kept: 0 };
  const r = redrafted(db, rfp_id);
  if (!r.ids.length) return { ok: false, message: "No redraft is left to undo.", back: 0, kept: 0 };
  const back = db.transaction((t) => {
    const tx = txDb(t);
    let n = 0;
    for (const run of r.runs) {
      // Every withdrawal and every put back carries the mark, so an Undo that put anything back is never offered again.
      const link = { redraft_undone: run.correlation_id };
      for (const id of run.ids) {
        if (r.touched.includes(id)) continue;
        for (const row of tx.select().from(response_items).where(eq(response_items.requirement_id, id)).all()) {
          withdrawVersion(tx, row, { principal, reason: REDRAFT_BACK, status_before: null, link });
        }
        putBackSetAside(tx, id, { principal, correlation_id: run.correlation_id, reason: REDRAFT_BACK, link });
        n += 1;
      }
    }
    return n;
  });
  const kept = r.touched.length;
  const n = (k: number) => `${k} ${k === 1 ? "answer" : "answers"}`;
  return { ok: true, message: `Put back ${n(back)} as they were before the redraft.${kept ? ` ${n(kept)} someone changed since stay as they are.` : ""}`, back, kept };
}

