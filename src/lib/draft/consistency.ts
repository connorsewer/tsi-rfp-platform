import { withoutFigures } from "@/lib/exhibits/figures";
import { and, asc, desc, eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { draftingConsistencyEditorTask } from "@/lib/ai-gateway/tasks/drafting-consistency-editor";
import { pendingTargets, propose, type Proposal } from "@/lib/changes/proposed";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { jobs, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { restoreMarkers, shortenMarkers } from "@/lib/export/word-tags";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { count } from "@/lib/format/count";
import { COMPANY, TSI_COMPANIES } from "@/lib/rfp/entity";
import { isClosed } from "@/lib/rfp/lifecycle";
import { chargedToStarter } from "@/lib/domain/charge";
import { labelFixer } from "@/lib/rfp/source-label";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * D-178. The consistency pass in Draft: one read of every answer together, while
 * they can still change, that proposes the small edits that make them agree: one figure, one
 * term, one voice, the bidder's own name. Approved answers are read as settled and never edited.
 * Each edit waits on Proposed changes as a redline a person can change before accepting. Final
 * QA's read (AI-TASK-016) still reads the approved response at the end.
 */

export const CONSISTENCY_KIND = "consistency";

interface Answer {
  requirement_id: string;
  label: string;
  version: number;
  text: string;
  settled: boolean;
}

function answersFor(db: Db, rfp_id: string): Answer[] {
  const latest = latestResponses(db, rfp_id);
  const fix = labelFixer(db, rfp_id);
  return db
    .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all()
    .flatMap((q) => {
      const a = latest.get(q.id);
      if (!a?.response_text.trim()) return [];
      return [{ requirement_id: q.id, label: fix(q.label) ?? `#${q.ordinal + 1}`, version: a.version, text: withoutFigures(a.response_text), settled: isApprovedStatus(a.status) }];
    });
}

const latestJob = (db: Db, rfp_id: string) => withExpiry(db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, CONSISTENCY_KIND))).orderBy(desc(jobs.created_at)).get());

export interface ConsistencyPlan {
  /** Drafted answers the pass may edit: not approved, nothing already waiting. */
  editable: number;
  running: boolean;
  /** How the last finished pass ended, for the line under the button. */
  last: string | null;
}

export function consistencyPlan(db: Db, rfp_id: string): ConsistencyPlan {
  const answers = answersFor(db, rfp_id).filter((a) => !a.settled);
  const waiting = pendingTargets(db, answers.map((a) => a.requirement_id));
  const job = latestJob(db, rfp_id);
  return { editable: answers.filter((a) => !waiting.has(a.requirement_id)).length, running: isJobLive(job), last: job && !isJobLive(job) ? (job.status === "failed" ? (job.error ?? "The last pass did not finish.") : job.progress_message) : null };
}

/** Applies one edit's replacements to the answer's words. Null when a find isn't there exactly once. */
export function applyReplacements(text: string, replacements: Array<{ find: string; replace: string }>): string | null {
  let out = text;
  for (const r of replacements) {
    const at = out.indexOf(r.find);
    if (at < 0 || out.indexOf(r.find, at + 1) >= 0) return null;
    out = out.slice(0, at) + r.replace + out.slice(at + r.find.length);
  }
  return out === text ? null : out;
}

/** The pass itself: one read, then a proposal per answer it edits. Returns how many it proposed. */
export async function proposeConsistency(db: Db, gateway: AiGateway, input: { rfp_id: string; actor_id: string; batch_id: string }): Promise<number> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) throw new Error("No such RFP.");
  const answers = answersFor(db, input.rfp_id);
  const waiting = pendingTargets(db, answers.map((a) => a.requirement_id));
  const editable = new Map(answers.filter((a) => !a.settled && !waiting.has(a.requirement_id)).map((a) => [a.label.toLowerCase(), a]));
  if (editable.size === 0) return 0;
  const run = await gateway.generate(
    draftingConsistencyEditorTask,
    {
      buyer: rfp.issuer_name,
      bidder: rfp.entity ? COMPANY[rfp.entity] : COMPANY.TSI,
      tsi_companies: TSI_COMPANIES,
      drafting_notes: rfp.drafting_notes?.trim() ? { source_object_type: "drafting_notes", source_object_id: rfp.rfp_id, text: rfp.drafting_notes.trim() } : null,
      // Citations go as [S1] so the model copies them short; they come back as the ids they stood for.
      answers: answers.map((a) => ({ source_object_type: a.settled ? "approved_answer" : "answer", source_object_id: a.label, text: shortenMarkers(a.text) })),
    },
    { rfp_id: input.rfp_id, correlation_id: input.batch_id },
  );
  if (run.output.status !== "ok" || !run.output.result) throw new Error(run.output.failure?.summary ?? "The pass could not be done safely.");
  const proposals: Proposal[] = [];
  for (const edit of run.output.result.edits) {
    // A label the model made up, an approved answer or one already edited this pass is skipped.
    const a = editable.get(edit.label.trim().toLowerCase());
    if (!a) continue;
    editable.delete(edit.label.trim().toLowerCase());
    const changed = applyReplacements(shortenMarkers(a.text), edit.replacements);
    if (!changed) continue;
    proposals.push({ target_type: "response_item", target_id: a.requirement_id, base_version: a.version, base_text: a.text, current_version: a.version, proposed_text: restoreMarkers(changed, a.text), reason: edit.reason, ai_run_id: run.ai_run_id });
  }
  if (proposals.length) propose(db, { rfp_id: input.rfp_id, source: "consistency", actor_id: input.actor_id, batch_id: input.batch_id, proposals });
  return proposals.length;
}

export type ConsistencyResult = { ok: true; message: string } | { ok: false; message: string };

export function startConsistency(db: Db, gateway: AiGateway, input: { rfp_id: string; actor_id: string }): ConsistencyResult {
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (isClosed(rfp.s)) return { ok: false, message: "This RFP is closed." };
  const plan = consistencyPlan(db, input.rfp_id);
  if (plan.running) return { ok: false, message: "The answers are already being read." };
  if (plan.editable < 2) return { ok: false, message: "It needs at least two drafted answers without a change waiting." };
  const batch_id = `consistency-${input.rfp_id}-${Date.now()}`;
  enqueue(db, { kind: CONSISTENCY_KIND, rfp_id: input.rfp_id, correlation_id: batch_id, progress_message: `Reading ${count(plan.editable, "answer")} together`, payload: { actor_id: input.actor_id, ...chargedToStarter(input.actor_id) } }, { gateway });
  return { ok: true, message: "Reading the answers together. Any edits wait for you to review." };
}

defineJobKind(CONSISTENCY_KIND, {
  run: async ({ db, gateway, job }) => {
    const n = await proposeConsistency(db, gateway, { rfp_id: job.rfp_id!, actor_id: String((job.payload as { actor_id?: string }).actor_id ?? "system"), batch_id: job.correlation_id });
    db.update(jobs)
      .set({ status: "succeeded", progress: 1, progress_message: n ? `${count(n, "change")} to review` : "The answers already agree", finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  // One read; reading again after a restart costs the same and reads the answers as they are now.
  again: (_db, job) => job.payload,
});
