import { and, desc, eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { compliancePlacementTask } from "@/lib/ai-gateway/tasks/compliance-placement";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import type { Db } from "@/lib/domain/db";
import { jobs, workflow_events } from "@/lib/domain/schema";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { count } from "@/lib/format/count";
import { artifactLibraryStates } from "@/lib/library/artifact-match";
import { complianceMatrix } from "./compliance-matrix";
import { recordEvent } from "./paths";
import { approvedAnswers } from "./response-read";

/**
 * D-121. "How it's met", suggested. Every open mandatory instruction on the compliance matrix
 * needed someone to type where the response meets it. One AI read proposes, for each, the
 * answer or document that meets it and the words that do. Each suggestion waits on its row with
 * Use, which fills the Confirm field; a person still confirms, and the words they confirm are
 * the record. It runs when final QA starts and on request, and is kept as a
 * `requirement.compliance_suggested` event. Instructions with no place found get no suggestion.
 */

export const PLACE_KIND = "compliance-placement";

export interface Placement {
  requirement_id: string;
  where: string;
  passage: string | null;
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
}

export function placementState(db: Db, rfp_id: string): PlacementState {
  const open = openInstructions(db, rfp_id);
  const ids = new Set(open.map((r) => r.id));
  const last = lastRun(db, rfp_id);
  const job = latestJob(db, rfp_id);
  const all = ((last?.metadata as { placements?: Placement[] } | undefined)?.placements ?? []) as Placement[];
  return {
    suggested: Object.fromEntries(all.filter((p) => ids.has(p.requirement_id)).map((p) => [p.requirement_id, p])),
    running: isJobLive(job),
    last_at: last?.event_at ?? null,
    failed: job?.status === "failed" && (!last || job.created_at > last.event_at) ? (job.error ?? "The suggestions didn't finish.") : null,
    open: open.length,
  };
}

/** One AI read of the open instructions against the approved answers and the documents. Throws what the gateway throws. */
export async function suggestPlacements(db: Db, gateway: Pick<AiGateway, "generate">, rfp_id: string, actor_id: string, correlation_id: string): Promise<Placement[]> {
  const open = openInstructions(db, rfp_id);
  let placements: Placement[] = [];
  let ai_run_id: string | null = null;
  if (open.length) {
    const answers = approvedAnswers(db, rfp_id);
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
    if (run.output.status !== "ok" || !run.output.result) throw new Error(run.output.failure?.summary ?? "The suggestions couldn't be made safely.");
    ai_run_id = run.ai_run_id;
    const byRef = new Map(open.map((r) => [r.ref.toLowerCase(), r]));
    const places = new Set([...answers.map((a) => `answer ${a.label}`.toLowerCase()), ...documents.filter((d) => d.provided).map((d) => d.name.toLowerCase())]);
    // A place the model made up is dropped: every part of `where` must be an answer or a provided document.
    const real = (where: string) => places.has(where.toLowerCase()) || where.split(/\s+and\s+/i).every((w) => places.has(w.trim().toLowerCase()));
    const seen = new Set<string>();
    placements = run.output.result.placements.flatMap((p) => {
      const r = byRef.get(p.about.trim().toLowerCase());
      const where = p.where?.trim();
      if (!r || !where || seen.has(r.id) || !real(where)) return [];
      seen.add(r.id);
      return [{ requirement_id: r.id, where, passage: p.passage?.trim() || null }];
    });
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
    metadata: { placements, open: open.length, ai_run_id },
  });
  return placements;
}

/** Starts a run in the background unless one is waiting or running, or nothing is open. */
export function startPlacements(db: Db, gateway: AiGateway, rfp_id: string, actor_id: string): { ok: boolean; message: string } {
  if (isJobLive(latestJob(db, rfp_id))) return { ok: false, message: "Already looking." };
  if (!openInstructions(db, rfp_id).length) return { ok: false, message: "Every instruction is confirmed." };
  enqueue(db, { kind: PLACE_KIND, rfp_id, correlation_id: `compliance-place-${rfp_id}-${Date.now()}`, progress_message: "Finding where instructions are met", payload: { actor_id } }, { gateway });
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
