import { and, desc, eq } from "drizzle-orm";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { advisory, readNoul } from "@/lib/ai-gateway/judge-read";
import { mapLimit } from "@/lib/concurrency";
import { policy } from "@/config/policy";
import { compliancePlacementTask } from "@/lib/ai-gateway/tasks/compliance-placement";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import type { ChargeFields } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { jobs, workflow_events } from "@/lib/domain/schema";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { count } from "@/lib/format/count";
import { artifactLibraryStates } from "@/lib/library/artifact-match";
import { complianceMatrix } from "./compliance-matrix";
import { recordEvent } from "./paths";
import { draftedAnswers } from "./response-read";

/**
 * D-121. "How it's met", suggested. Every open mandatory instruction on the compliance matrix
 * needed someone to type where the response meets it. One AI read proposes, for each, the
 * answer or document that meets it and the words that do. Each suggestion waits on its row with
 * Use, which fills the Confirm field; a person still confirms, and the words they confirm are
 * the record. It runs when final QA starts and on request, and is kept as a
 * `requirement.compliance_suggested` event. Instructions with no place found get no suggestion.
 *
 * D-208: it reads every answer with words in it, drafts nobody has approved too, so a writer finds out
 * before final QA. A place in a draft says so, and an instruction the read looked at and found no place for
 * says that on its row. A confirm still needs the person.
 *
 * Jev reads each place the model names: does this part of the response do what the instruction
 * requires? A place under the line is dropped, and a quote that isn't in the answer's words is
 * not shown as one. Checked live on 10 placements before building: right ones read 0.77 to 0.96,
 * wrong ones (an answer on the subject that doesn't do what was asked) 0.02 to 0.09.
 */

const PLACEMENT_QUESTION: JudgeQuestion = { kind: "noul", id: "meets", question: "Does this part of TSI's response do what the instruction requires?" };
const JUDGE_CHARS = 4000;
const squash = (t: string) => t.toLowerCase().replace(/[\u2018\u2019\u201c\u201d"'`]/g, "").replace(/\s+/g, " ").trim();

export const PLACE_KIND = "compliance-placement";

export interface Placement {
  requirement_id: string;
  where: string;
  passage: string | null;
  /** The place is an answer nobody has approved yet: the words may still change. */
  draft?: true;
  /** Jev's read that this place meets the instruction. Absent when Jev couldn't be asked, and on older suggestions. */
  probability?: number;
}

const MAX_ANSWER_CHARS = 1500;

function lastRun(db: Db, rfp_id: string) {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.compliance_suggested")))
    .orderBy(desc(workflow_events.sequence))
    .get();
}

const latestJob = (db: Db, rfp_id: string) =>
  withExpiry(db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, PLACE_KIND))).orderBy(desc(jobs.created_at)).get());

const openInstructions = (db: Db, rfp_id: string) => complianceMatrix(db, rfp_id).rows.filter((r) => r.type === "Instruction" && r.state === "open");

export interface PlacementState {
  /** Suggestions by requirement, for rows that are still open. */
  suggested: Record<string, Placement>;
  running: boolean;
  last_at: string | null;
  failed: string | null;
  /** Open instructions on the matrix: nothing to suggest when there are none. */
  open: number;
  /** Open instructions the last read looked at and found no place for, in the answers (drafts too) or the documents. */
  none: string[];
}

export function placementState(db: Db, rfp_id: string): PlacementState {
  const open = openInstructions(db, rfp_id);
  const ids = new Set(open.map((r) => r.id));
  const last = lastRun(db, rfp_id);
  const job = latestJob(db, rfp_id);
  const meta = last?.metadata as { placements?: Placement[]; checked?: string[] } | undefined;
  const all = meta?.placements ?? [];
  const placed = new Set(all.map((p) => p.requirement_id));
  return {
    suggested: Object.fromEntries(all.filter((p) => ids.has(p.requirement_id)).map((p) => [p.requirement_id, p])),
    none: (meta?.checked ?? []).filter((id) => ids.has(id) && !placed.has(id)),
    running: isJobLive(job),
    last_at: last?.event_at ?? null,
    failed: job?.status === "failed" && (!last || job.created_at > last.event_at) ? (job.error ?? "The suggestions did not finish.") : null,
    open: open.length,
  };
}

/** One AI read of the open instructions against the approved answers and the documents. Throws what the gateway throws. */
export async function suggestPlacements(db: Db, gateway: Pick<AiGateway, "generate" | "judge">, rfp_id: string, actor_id: string, correlation_id: string): Promise<Placement[]> {
  const open = openInstructions(db, rfp_id);
  let placements: Placement[] = [];
  let ai_run_id: string | null = null;
  if (open.length) {
    const answers = draftedAnswers(db, rfp_id);
    const documents = artifactLibraryStates(db, rfp_id).map((a) => ({ name: a.name, provided: a.provided }));
    const run = await gateway.generate(
      compliancePlacementTask,
      {
        instructions: open.map((r) => ({ source_object_type: "requirement", source_object_id: r.ref, text: r.requirement })),
        answers: answers.map((a) => ({ source_object_type: "response_item", source_object_id: `Answer ${a.label}`, text: a.text.slice(0, MAX_ANSWER_CHARS) })),
        documents,
      },
      { rfp_id, correlation_id },
    );
    if (run.output.status !== "ok" || !run.output.result) throw new Error(run.output.failure?.summary ?? "The suggestions could not be made safely.");
    ai_run_id = run.ai_run_id;
    const byRef = new Map(open.map((r) => [r.ref.toLowerCase(), r]));
    const places = new Set([...answers.map((a) => `answer ${a.label}`.toLowerCase()), ...documents.filter((d) => d.provided).map((d) => d.name.toLowerCase())]);
    // A place the model made up is dropped: every part of `where` must be an answer or a provided document.
    const real = (where: string) => places.has(where.toLowerCase()) || where.split(/\s+and\s+/i).every((w) => places.has(w.trim().toLowerCase()));
    const seen = new Set<string>();
    const answerText = new Map(answers.map((a) => [`answer ${a.label}`.toLowerCase(), a.text]));
    const unapproved = new Set(answers.filter((a) => !a.approved).map((a) => `answer ${a.label}`.toLowerCase()));
    // D-208: an answer nobody has approved can still change, so a place in one says so.
    const inDraft = (where: string) => unapproved.has(where.toLowerCase()) || where.split(/\s+and\s+/i).some((w) => unapproved.has(w.trim().toLowerCase()));
    const proposed = run.output.result.placements.flatMap((p) => {
      const r = byRef.get(p.about.trim().toLowerCase());
      const where = p.where?.trim();
      if (!r || !where || seen.has(r.id) || !real(where)) return [];
      seen.add(r.id);
      // A quote is shown as the answer's words only when it is in them.
      const text = answerText.get(where.toLowerCase());
      const quoted = p.passage?.trim() || null;
      const passage = quoted && (!text || squash(text).includes(squash(quoted))) ? quoted : null;
      return [{ requirement_id: r.id, instruction: r.requirement, where, passage, draft: inDraft(where), read: (passage ?? text ?? where).slice(0, JUDGE_CHARS) }];
    });
    const judged = await mapLimit(proposed, 4, async (p) => {
      const result = await advisory(() => gateway.judge({ instruction: p.instruction, where: p.where, passage: p.read }, [PLACEMENT_QUESTION], { rfp_id, correlation_id, cache: true, feature: "placement" }));
      const probability = result ? readNoul(result, "meets") : null;
      return { requirement_id: p.requirement_id, where: p.where, passage: p.passage, ...(p.draft ? { draft: true as const } : {}), ...(probability === null ? {} : { probability }) };
    });
    // Unread places stay as suggestions: a person confirms every one either way.
    placements = judged.filter((p) => p.probability === undefined || p.probability >= policy.drafting.placement_accept.value);
  }
  recordEvent(db, {
    rfp_id,
    event_type: "requirement.compliance_suggested",
    actor_id,
    actor_type: "system",
    correlation_id,
    reason: placements.length ? `${count(placements.length, "place")} suggested for ${count(open.length, "instruction")}` : "No places found",
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
    metadata: { placements, open: open.length, checked: open.map((r) => r.id), ai_run_id },
  });
  return placements;
}

/** Starts a run in the background unless one is waiting or running, or nothing is open. With `charge`, a person who pressed for it pays (D-182); without, the app does. */
export function startPlacements(db: Db, gateway: AiGateway, rfp_id: string, actor_id: string, charge?: ChargeFields): { ok: boolean; message: string } {
  if (isJobLive(latestJob(db, rfp_id))) return { ok: false, message: "Already looking." };
  if (!openInstructions(db, rfp_id).length) return { ok: false, message: "Every instruction is confirmed." };
  enqueue(db, { kind: PLACE_KIND, rfp_id, correlation_id: `compliance-place-${rfp_id}-${Date.now()}`, progress_message: "Finding where instructions are met", payload: { actor_id, ...charge } }, { gateway });
  return { ok: true, message: "Finding where each instruction is met." };
}

defineJobKind(PLACE_KIND, {
  run: async ({ db, gateway, job }) => {
    if (!job.rfp_id) throw new Error("No RFP.");
    const p = await suggestPlacements(db, gateway, job.rfp_id, String((job.payload as { actor_id?: string }).actor_id ?? "system"), job.correlation_id);
    db.update(jobs)
      .set({ status: "succeeded", progress: 1, progress_message: p.length ? `${count(p.length, "place")} suggested` : "No places found", finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  again: (_db, job) => job.payload,
});
