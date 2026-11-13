import { createHash } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { responseConsistencyReaderTask } from "@/lib/ai-gateway/tasks/response-consistency-reader";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import type { ChargeFields } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { COMPANY, TSI_COMPANIES } from "@/lib/rfp/entity";
import { latestResponses } from "@/lib/domain/latest-version";
import { jobs, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { labelFixer } from "@/lib/rfp/source-label";
import { proseText } from "@/lib/text/rich";
import { withoutMarkers } from "./word-tags";
import { recordEvent } from "./paths";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * D-119. The whole response, read once at final QA. The checks read one answer at a time, so
 * this is the only read that sees what an evaluator sees: two answers giving different service
 * levels, another client's name left in reused text, the wrong TSI company, and one paragraph
 * pasted into many answers. Repeated paragraphs are found by the app on every page load; the
 * rest is one AI read, run when final QA starts and again on request, and kept as a
 * `final_qa.read` event. Nothing here changes an answer or blocks the sign-off.
 */

export const READ_KIND = "final-qa-read";

export type FindingKind = "conflict" | "other_client" | "wrong_entity" | "repeat";

export interface ReadFinding {
  kind: FindingKind;
  summary: string;
  questions: Array<{ requirement_id: string; label: string }>;
  quotes: string[];
}

interface Answer {
  requirement_id: string;
  label: string;
  version: number;
  text: string;
  /** The latest version is approved. False for a draft nobody has approved yet. */
  approved: boolean;
}

/** Every approved latest answer in question order, as the buyer will read it (no citation markers, no marks). */
export function approvedAnswers(db: Db, rfp_id: string): Answer[] {
  return answersOf(db, rfp_id, true);
}

/** Every answer with words in it, approved or not, in question order: what the response says so far. */
export function draftedAnswers(db: Db, rfp_id: string): Answer[] {
  return answersOf(db, rfp_id, false);
}

function answersOf(db: Db, rfp_id: string, approvedOnly: boolean): Answer[] {
  const latest = latestResponses(db, rfp_id, { approvedOnly });
  const fix = labelFixer(db, rfp_id);
  return db
    .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all()
    .flatMap((q) => {
      const a = latest.get(q.id);
      const text = a ? proseText(withoutMarkers(a.response_text)) : "";
      return a && (approvedOnly || (a.status !== "not_started" && text.trim())) ? [{ requirement_id: q.id, label: fix(q.label) ?? `#${q.ordinal + 1}`, version: a.version, text, approved: isApprovedStatus(a.status) }] : [];
    });
}

/** Which versions a read covered, so a later edit shows the read is out of date. */
function answersHash(answers: Answer[]): string {
  return createHash("sha256")
    .update(answers.map((a) => `${a.requirement_id}:${a.version}`).join("|"))
    .digest("hex")
    .slice(0, 16);
}

const REPEAT_MIN_WORDS = 25;
const REPEAT_MIN_ANSWERS = 3;
const normal = (p: string) => p.toLowerCase().replace(/[^a-z0-9%$]+/g, " ").trim();

/** A paragraph of 25 words or more that appears in three answers or more. No AI. */
export function repeatedParagraphs(answers: Answer[]): ReadFinding[] {
  const seen = new Map<string, { text: string; in: Answer[] }>();
  for (const a of answers) {
    for (const para of a.text.split(/\n{2,}/)) {
      const key = normal(para);
      if (key.split(" ").length < REPEAT_MIN_WORDS) continue;
      const entry = seen.get(key) ?? { text: para.trim(), in: [] };
      if (!entry.in.includes(a)) entry.in.push(a);
      seen.set(key, entry);
    }
  }
  return [...seen.values()]
    .filter((e) => e.in.length >= REPEAT_MIN_ANSWERS)
    .sort((x, y) => y.in.length - x.in.length)
    .map((e) => ({
      kind: "repeat" as const,
      summary: `The same paragraph appears in ${e.in.length} answers. Evaluators read it once; say it where it fits best and point to it elsewhere.`,
      questions: e.in.map((a) => ({ requirement_id: a.requirement_id, label: a.label })),
      quotes: [e.text.split(/\s+/).slice(0, 18).join(" ") + "…"],
    }));
}

export interface ReadRecord {
  at: string;
  by: string;
  hash: string;
  answers: number;
  findings: ReadFinding[];
}

function lastRead(db: Db, rfp_id: string): ReadRecord | null {
  const e = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "final_qa.read")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  if (!e) return null;
  const m = e.metadata as { hash?: string; answers?: number; findings?: ReadFinding[] };
  return { at: e.event_at, by: e.actor_id, hash: m.hash ?? "", answers: m.answers ?? 0, findings: m.findings ?? [] };
}

const latestJob = (db: Db, rfp_id: string) =>
  withExpiry(db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, READ_KIND))).orderBy(desc(jobs.created_at)).get());

export interface ResponseRead {
  answers: number;
  /** The AI read's findings, then repeated paragraphs, found now. */
  findings: ReadFinding[];
  read: { at: string; by: string; stale: boolean } | null;
  reading: boolean;
  /** Why the last read didn't finish, when it didn't and nothing has finished since. */
  failed: string | null;
}

export function responseRead(db: Db, rfp_id: string): ResponseRead {
  const answers = approvedAnswers(db, rfp_id);
  const last = lastRead(db, rfp_id);
  const job = latestJob(db, rfp_id);
  const failed = job?.status === "failed" && (!last || job.created_at > last.at) ? (job.error ?? "The read did not finish.") : null;
  return {
    answers: answers.length,
    findings: [...(last?.findings ?? []), ...repeatedParagraphs(answers)],
    read: last && { at: last.at, by: last.by, stale: last.hash !== answersHash(answers) },
    reading: isJobLive(job),
    failed,
  };
}

/** One AI read of every approved answer, kept as a `final_qa.read` event. Throws what the gateway throws. */
export async function readWholeResponse(db: Db, gateway: Pick<AiGateway, "generate">, rfp_id: string, actor_id: string, correlation_id: string): Promise<ReadRecord> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error("No such RFP.");
  const answers = approvedAnswers(db, rfp_id);
  const hash = answersHash(answers);
  let findings: ReadFinding[] = [];
  if (answers.length > 1) {
    const run = await gateway.generate(
      responseConsistencyReaderTask,
      {
        buyer: rfp.issuer_name,
        bidder: rfp.entity ? COMPANY[rfp.entity] : null,
        tsi_companies: TSI_COMPANIES,
        answers: answers.map((a) => ({ source_object_type: "response_item", source_object_id: a.label, text: a.text })),
      },
      { rfp_id, correlation_id },
    );
    if (run.output.status !== "ok" || !run.output.result) throw new Error(run.output.failure?.summary ?? "The read could not be done safely.");
    const byLabel = new Map(answers.map((a) => [a.label.toLowerCase(), a]));
    findings = run.output.result.findings.flatMap((f) => {
      // A label the model made up is dropped; a finding left with none is dropped with it.
      const questions = [...new Set(f.labels.map((l) => byLabel.get(l.trim().toLowerCase())).filter((a): a is Answer => !!a))].map((a) => ({ requirement_id: a.requirement_id, label: a.label }));
      return questions.length ? [{ kind: f.kind, summary: f.summary, questions, quotes: f.quotes }] : [];
    });
  }
  const e = recordEvent(db, {
    rfp_id,
    event_type: "final_qa.read",
    actor_id,
    actor_type: "system",
    correlation_id,
    reason: findings.length ? `${findings.length} to look at` : "Nothing found",
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
    metadata: { hash, answers: answers.length, findings },
  });
  return { at: e.event_at, by: actor_id, hash, answers: answers.length, findings };
}

/** Starts a read in the background unless one is already waiting or running. With `charge`, a person who pressed for it pays (D-182); without, the app does. */
export function startResponseRead(db: Db, gateway: AiGateway, rfp_id: string, actor_id: string, charge?: ChargeFields): void {
  if (isJobLive(latestJob(db, rfp_id))) return;
  enqueue(db, { kind: READ_KIND, rfp_id, correlation_id: `final-qa-read-${rfp_id}-${Date.now()}`, progress_message: "Reading the whole response", payload: { actor_id, ...charge } }, { gateway });
}

defineJobKind(READ_KIND, {
  run: async ({ db, gateway, job }) => {
    if (!job.rfp_id) throw new Error("No RFP.");
    const read = await readWholeResponse(db, gateway, job.rfp_id, String((job.payload as { actor_id?: string }).actor_id ?? "system"), job.correlation_id);
    db.update(jobs)
      .set({ status: "succeeded", progress: 1, progress_message: read.findings.length ? `${read.findings.length} to look at` : "Nothing found", finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  // Reading again changes nothing but the cost, and a read of the current answers is what's wanted.
  again: (_db, job) => job.payload,
});
