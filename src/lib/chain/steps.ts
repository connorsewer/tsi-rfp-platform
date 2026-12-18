import { jobActor } from "@/lib/actions/principal";
import { log } from "@/lib/log/logger";
import { VIA, type Via } from "@/lib/domain/enums";
import { count } from "@/lib/format/count";
import { isClosed, span } from "@/lib/rfp/lifecycle";
import { and, desc, eq, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { jobs, project_milestones, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { failJobIfOpen, isJobLive, withExpiry, type JobRow } from "@/lib/extract/jobs";
import { defineJobKind, enqueue, type JobContext } from "./queue";
import { extractionRefusal, extractionUnfinished, markPackageReady, requirementsLine, runExtraction } from "@/lib/extract/run";
import { rereadRefusal, rereadRequirements, rereadSentence } from "@/lib/extract/reread";
import { readFilePlan, readOneFile } from "@/lib/extract/read-file";
import { extractMetadata } from "@/lib/extract/metadata";
import { sortRequiredForms, unsortedForms } from "@/lib/extract/required-forms";
import { runInventory } from "@/lib/ingest/inventory";
import { readScansThatWaited, SCAN_ROWS_KIND, SCANS_AFTER, scanReadWaiting } from "@/lib/ingest/passages/ocr-job";
import { generateDecisionPackage } from "@/lib/decide/package";
import { latestPackage } from "@/lib/decide/context";
import { latestTierRecommendation, recommendTier } from "@/lib/decide/tier";
import { generatePlan } from "@/lib/decide/plan";
import { readSimilarLosses } from "@/lib/outcomes/loss-judge";
import { chargedToStarter, chargeOfPayload, currentCharge, SYSTEM_OWNER, type ChargeFields } from "@/lib/domain/charge";
import { coverageSentence, latestCoverage, readCoverage } from "@/lib/library/coverage";
import { addendaToCheck, readAddendumChanges } from "@/lib/ingest/addendum-impact";
import { readAddendumRequirements } from "@/lib/ingest/addendum-requirements";
import { startBuyerSuggestions } from "@/lib/rfp/buyer-suggestions";
import { readAddendumAnswers } from "@/lib/rfp/addendum-answers";
import { addendaLog } from "@/lib/rfp/buyer-questions";
import { label } from "@/lib/rfp/labels";

/**
 * D-067. The AI steps between the human acts, as background jobs. Each
 * step is a `jobs` row: it runs without the request, survives leaving the page, and says
 * what it is doing. A human act that opens the next step starts it (the inventory of files that
 * came in starts extraction (D-151), extraction starts the decision package, the pursue decision starts the tier
 * suggestion, assigning the tier starts the plan, approving the plan fills question owners,
 * adding files re-runs the inventory). The chain stops at every always-human act, and before
 * drafting, which has its own cost estimate and a person's start.
 */

const STEP_KINDS = ["inventory", "extraction", "reread", "coverage", "decision_package", "tier_recommendation", "plan", "owner_fill"] as const;
/** D-604: the steps that write the RFP's requirement rows. The queue runs one at a time per RFP. */
const ROWS_STEPS: ReadonlySet<string> = new Set<StepKind>(["inventory", "extraction", "reread"]);
export type StepKind = (typeof STEP_KINDS)[number];

/** What the status line says while a step runs. */
export const STEP_WORKING: Record<StepKind, string> = {
  inventory: "Reading the files",
  extraction: "Reading fields, requirements and gates",
  reread: "Reading the RFP again",
  coverage: "Reading the library against each question",
  decision_package: "Writing the decision package",
  tier_recommendation: "Suggesting a support tier",
  plan: "Back-planning from the deadline",
  owner_fill: "Matching questions to their owners",
};

/** The step as a noun, for "The decision package stopped: …". */
export const STEP_NAME: Record<StepKind, string> = {
  inventory: "The inventory",
  extraction: "Extraction",
  reread: "The read of the RFP",
  coverage: "The library read",
  decision_package: "The decision package",
  tier_recommendation: "The tier suggestion",
  plan: "The plan",
  owner_fill: "The owner fill",
};

/** Where the step's result is read. */
export const STEP_PATH: Record<StepKind, string> = {
  inventory: "package",
  extraction: "extraction",
  reread: "requirements",
  coverage: "requirements",
  decision_package: "decision",
  tier_recommendation: "decision",
  plan: "plan",
  owner_fill: "drafting",
};

export const latestStepJob = (db: Db, rfp_id: string, kind: StepKind): JobRow | undefined => latestJob(db, rfp_id, kind);

function latestJob(db: Db, rfp_id: string, kind: string): JobRow | undefined {
  return withExpiry(
    db
      .select()
      .from(jobs)
      .where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, kind)))
      .orderBy(desc(jobs.created_at))
      .get(),
  );
}

/** The latest job of every step kind, newest first. */
export function stepJobs(db: Db, rfp_id: string): JobRow[] {
  return STEP_KINDS.map((k) => latestStepJob(db, rfp_id, k))
    .filter((j): j is JobRow => !!j)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

type Work = (db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string, job: JobContext["job"]) => Promise<string>;

const WORK: Record<Exclude<StepKind, "extraction" | "reread">, Work> = {
  inventory: async (db, gateway, rfp_id, correlation_id) => {
    const r = await runInventory(gateway, db, rfp_id, correlation_id);
    // A file added after the questions were read is read for questions it changes without naming them.
    const read = await readAddendumChanges(db, gateway, rfp_id, correlation_id).catch(() => 0);
    // D-130: and for questions it adds. One fast read per file, once.
    const readForNew = await readAddendumRequirements(db, gateway, rfp_id, addendaToCheck(db, rfp_id).map((a) => a.package_item_id), correlation_id).catch(() => 0);
    // And for the buyer's answers, which wait on The RFP › Q&A for a person to record.
    const readForAnswers = await readAddendumAnswers(db, gateway, rfp_id, addendaLog(db, rfp_id).map((a) => a.package_item_id), correlation_id).catch(() => 0);
    // D-151: files in and read make the package ready; extraction follows without waiting for an attestation.
    markPackageReady(db, rfp_id, correlation_id, "chain.inventory");
    return `Inventory done: ${count(r.updated, "file")} classified${r.suspected_missing.length ? `, ${r.suspected_missing.length} suspected missing` : ""}${read ? `; the fact checker read ${count(read, "addendum passage")} against the questions` : ""}${readForNew ? `; ${count(readForNew, "addendum")} read for new questions` : ""}${readForAnswers ? `; ${count(readForAnswers, "addendum")} read for the buyer's answers` : ""}.`;
  },
  coverage: async (db, gateway, rfp_id, correlation_id) => coverageSentence(await readCoverage(db, gateway, rfp_id, correlation_id)),
  decision_package: async (db, gateway, rfp_id, correlation_id) => {
    const r = await generateDecisionPackage(db, gateway, rfp_id, correlation_id);
    if (r.status !== "ok" || !r.decision_package) throw new Error(r.reason ?? "no detail recorded");
    void readSimilarLosses(db, gateway, rfp_id);
    // D-120: the RFP is read and its gates assessed, so questions for the buyer can be suggested while there is time.
    startBuyerSuggestions(db, gateway, rfp_id, { onlyFirst: true });
    return `Decision package version ${r.decision_package.version} is ready.`;
  },
  tier_recommendation: async (db, gateway, rfp_id, correlation_id) => {
    const r = await recommendTier(db, gateway, rfp_id, correlation_id);
    if (r.status !== "ok" || !r.recommendation) throw new Error(r.reason ?? "The tier suggestion did not run.");
    return `Tier suggested: ${label(r.recommendation.recommended_tier)}. A person still assigns it.`;
  },
  plan: async (db, gateway, rfp_id, correlation_id) => {
    const r = await generatePlan(db, gateway, rfp_id, correlation_id);
    if (r.status !== "ok") throw new Error(r.reason ?? "no detail recorded");
    const pulled = r.clamped > 0 ? ` ${count(r.clamped, "date")} past the deadline pulled back to it.` : "";
    return `Plan ready: ${count(r.milestones.length, "milestone")}, ${count(r.tasks.length, "task")}.${pulled}`;
  },
  // D-302: the fill no longer sets a Writer. An old job row of this kind finishes without a change.
  owner_fill: async () => "Writers are set by a person on Plan now, so this run changed nothing.",
};

export type StartResult = { ok: true; job_id: string; message: string } | { ok: false; message: string };

/**
 * Starts one step as a background job and returns at once. A step already running is not
 * started twice. `after` names the step or act that started it, for the record.
 *
 * D-182: a step a person starts (`actor_id`) is charged to them, whether from a
 * button or from Ask, and started on an Ask turn it carries the turn, so what it writes is the turn's
 * and Undo this turn waits for it. `charge` names it otherwise: a retry keeps a system run the system's.
 */
export function startStep(
  db: Db,
  gateway: AiGateway,
  rfp_id: string,
  kind: StepKind,
  opts: { after?: string; actor_id?: string; charge?: ChargeFields | null; file?: string; anyway?: boolean } = {},
): StartResult {
  // `file` (reread only): Read this file, the read that one file's type calls for (extract/read-file.ts).
  // `anyway` (extraction and reread, D-545): a person reads now, without waiting for scanned pages still being read.
  const anyway = !!opts.anyway && (kind === "extraction" || kind === "reread");
  const plan = kind === "reread" && opts.file ? readFilePlan(db, rfp_id, opts.file, { anyway }) : null;
  const refusal = plan?.refusal ?? (kind === "extraction" ? extractionRefusal(db, rfp_id, { anyway }) : kind === "reread" ? rereadRefusal(db, rfp_id, undefined, { anyway }) : null);
  if (refusal) return { ok: false, message: refusal };
  if (isJobLive(latestStepJob(db, rfp_id, kind))) return { ok: false, message: `${STEP_NAME[kind]} is already running.` };

  const correlation_id = `${kind}-${rfp_id}-${Date.now()}`;
  const charge = opts.charge !== undefined ? opts.charge : opts.actor_id ? chargedToStarter(opts.actor_id) : null;
  const payload = {
    ...(opts.after ? { after: opts.after } : {}),
    ...(opts.actor_id ? { actor_id: opts.actor_id } : {}),
    ...(opts.file ? { package_item_id: opts.file, read_kind: plan?.kind } : {}),
    ...(anyway ? { anyway: true } : {}),
    ...(charge ?? {}),
  };
  const working = opts.file ? "Reading one file again" : STEP_WORKING[kind];
  const scanning = anyway ? scanReadWaiting(db, rfp_id, opts.file) : null;
  // D-604: the queue runs one read of an RFP's rows at a time, so a read asked for during another waits its turn and says which.
  const behind = ROWS_STEPS.has(kind) ? readUnderWay(db, rfp_id, kind) : null;
  const job = enqueue(db, { kind, rfp_id, correlation_id, progress_message: behind ? `${working} after ${behind}` : working, payload }, { gateway });
  return { ok: true, job_id: job.job_id, message: `${working}${behind ? ` once ${behind}` : ""}. You can leave this page; the result stays.${scanning ? ` ${SCANS_AFTER}` : ""}` };
}

/** The other read of the RFP's rows under way that a new one waits for, in words, or null. */
function readUnderWay(db: Db, rfp_id: string, kind: StepKind): string | null {
  if (isJobLive(latestJob(db, rfp_id, SCAN_ROWS_KIND))) return "the scanned pages' requirements are read";
  const first = (["inventory", "extraction"] as const).some((k) => k !== kind && isJobLive(latestStepJob(db, rfp_id, k)));
  return first ? "the files are read" : null;
}

/** One step, run by the queue's worker from its row. */
async function runStep({ db, gateway, job }: JobContext): Promise<void> {
  const kind = job.kind as StepKind;
  const rfp_id = job.rfp_id!;
  const anyway = job.payload.anyway === true;
  if (kind === "extraction") {
    await runExtraction(db, gateway, rfp_id, job.correlation_id, { job_id: job.job_id, anyway });
  } else {
    try {
      const file = typeof job.payload.package_item_id === "string" ? job.payload.package_item_id : null;
      const message = kind === "reread" ? (file ? await readOneFile(db, gateway, rfp_id, file, job.correlation_id, jobActor(job) ?? "chain.reread", { anyway }) : await readAgain(db, gateway, rfp_id, job)) : await WORK[kind](db, gateway, rfp_id, job.correlation_id, job);
      db.update(jobs)
        .set({ status: "succeeded", progress: 1, progress_message: message, result: { message }, finished_at: new Date().toISOString() })
        .where(eq(jobs.job_id, job.job_id))
        .run();
    } catch (err) {
      if (kind !== "coverage") throw err;
      failJobIfOpen(db, job.job_id, err);
    }
  }
  const done = db.select({ status: jobs.status }).from(jobs).where(eq(jobs.job_id, job.job_id)).get();
  // An addendum read adds no rows to the list, so the library read stands.
  if (kind === "reread" && done?.status === "succeeded" && job.payload.read_kind !== "addendum") readLibraryAgainIfOnFile(db, gateway, rfp_id);
  // D-506 step 2: a library read that finished starts first drafts, when drafting is allowed; a failed read starts nothing.
  if (kind === "coverage" && done?.status === "succeeded") await startFirstDraftsAfter(db, gateway, rfp_id, "reading");
  // D-069: the library read only informs the package, so the package starts either way.
  if (done?.status === "succeeded" || kind === "coverage") continueChain(db, gateway, rfp_id, kind);
  // D-545: scanned pages that finished while this read ran waited for it; their rows are read now.
  if (ROWS_STEPS.has(kind)) readScansThatWaited(db, rfp_id);
}

/** D-506 step 2: first drafts, started by a step or an act that made drafting possible. Never fails the step that called it. */
export async function startFirstDraftsAfter(db: Db, gateway: AiGateway, rfp_id: string, why: "reading" | "pursue"): Promise<void> {
  try {
    // Loaded here, not at the top: drafting's modules read the chain's queue.
    const { startFirstDrafts } = await import("@/lib/draft/autopilot");
    await startFirstDrafts(db, gateway, rfp_id, why);
  } catch (err) {
    log.warn("chain", "first drafts did not start", { rfp_id, why, err });
  }
}

/**
 * "Read the RFP again", one act for the whole package. The files are typed again, then the
 * fields, the requirements and the forms are read, each keeping what a person confirmed: a corrected
 * file type, a confirmed field (extractMetadata), a requirement someone worked on (D-168) and a
 * sorted form stay as they are. The decision package and anything later are left alone.
 */
async function readAgain(db: Db, gateway: AiGateway, rfp_id: string, job: JobContext["job"]): Promise<string> {
  const say = (progress: number, progress_message: string) =>
    db.update(jobs).set({ progress, progress_message, heartbeat_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  say(0, "Reading the files again");
  await WORK.inventory(db, gateway, rfp_id, job.correlation_id, job);
  say(0.25, "Reading the fields again");
  const fields = await extractMetadata(db, gateway, rfp_id, job.correlation_id);
  say(0.5, "Reading the requirements again");
  const r = await rereadRequirements(db, gateway, rfp_id, job.correlation_id, jobActor(job) ?? "chain.reread", {
    via: viaOf(job.payload.via),
    anyway: job.payload.anyway === true,
    onProgress: (done, total) => say(0.5 + 0.4 * (done / total), requirementsLine(done, total, true)),
  });
  if (unsortedForms(db, rfp_id).length) {
    say(0.9, "Sorting the required forms");
    await sortRequiredForms(db, gateway, rfp_id, job.correlation_id);
  }
  return `${fields.status === "ok" ? `${count(fields.fields_written, "field")} read. ` : ""}${rereadSentence(r)}`;
}

// A step runs again, after a restart or a passing failure, only while its result still isn't there.
for (const kind of STEP_KINDS) defineJobKind(kind, { ...(ROWS_STEPS.has(kind) ? { rows: true as const } : {}), run: runStep, again: (db, job) => (job.rfp_id && readyToStart(db, job.rfp_id, kind) ? job.payload : null) });

const stateOf = (db: Db, rfp_id: string) => db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.s;

/**
 * Whether the step a finished step or act opens should start on its own: the RFP is in the
 * state the step runs from and the step's output isn't there yet. Never re-runs paid work
 * a person already has.
 */
export function readyToStart(db: Db, rfp_id: string, kind: StepKind): boolean {
  const state = stateOf(db, rfp_id);
  if (!state) return false;
  // D-612: nothing starts by itself on a closed RFP. A won or lost bid still takes files (an award letter, the debrief
  // notes), but the paid reads that follow new files wait for a person to reopen it.
  if (isClosed(state)) return false;
  switch (kind) {
    case "inventory":
      return true;
    case "reread":
      // Only ever a person's act, and never run twice on its own: it replaces rows.
      return false;
    case "extraction":
      // A first read stopped part way (a restart, a failure) is finished, not left: its rows are only part of the package.
      return extractionRefusal(db, rfp_id) === null && (extractionUnfinished(db, rfp_id) || !db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).get());
    case "coverage":
      return !latestCoverage(db, rfp_id) && !!db.select({ id: requirements.requirement_id }).from(requirements).where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"), ne(requirements.status, REMOVED_STATUS))).get();
    case "decision_package":
      return (span("analysis_in_progress", "decision_pending") as readonly string[]).includes(state) && !latestPackage(db, rfp_id);
    case "tier_recommendation":
      return state === "pursue_approved" && !latestTierRecommendation(db, rfp_id);
    case "plan":
      return state === "tier_assigned" && !db.select({ id: project_milestones.milestone_id }).from(project_milestones).where(eq(project_milestones.rfp_id, rfp_id)).get();
    case "owner_fill":
      // D-302: never started on its own; a person sets each Writer.
      return false;
  }
}

/**
 * Questions read again carry new ids, so a library read already on file is read again with them: after Read again,
 * and after the scanned-page job's own read of the requirements (D-375). Nothing starts when no read was ever asked for.
 * The read is charged to whoever the read of the rows is charged to: the person who pressed Read again pays for it from
 * their AI allowance, as a pressed Check library coverage would, and it shows in Activity the same way.
 */
export function readLibraryAgainIfOnFile(db: Db, gateway: AiGateway, rfp_id: string): void {
  if (!latestCoverage(db, rfp_id)) return;
  const c = currentCharge();
  startStep(db, gateway, rfp_id, "coverage", { after: "reread", charge: c.owner !== SYSTEM_OWNER ? { spend_owner: c.owner, via: c.via } : null });
}

/**
 * What each step or human act opens next. Acts: attest, pursue, tier, plan approval, files added.
 * D-151: the inventory opens extraction; `attested` still does, for a package that sat unread.
 */
const NEXT_STEP: Partial<Record<StepKind | "attested" | "pursued" | "tier_assigned" | "files_added", StepKind>> = {
  inventory: "extraction",
  attested: "extraction",
  extraction: "coverage",
  coverage: "decision_package",
  pursued: "tier_recommendation",
  tier_assigned: "plan",
  files_added: "inventory",
};

/** Starts the step that `after` opens, when it's ready, for the person whose act opened it. Returns the step started, if any. */
export function continueChain(db: Db, gateway: AiGateway, rfp_id: string, after: keyof typeof NEXT_STEP, opts: { actor_id?: string } = {}): StepKind | null {
  const next = NEXT_STEP[after];
  if (!next || !readyToStart(db, rfp_id, next)) return null;
  return startStep(db, gateway, rfp_id, next, { after, actor_id: opts.actor_id }).ok ? next : null;
}

/** The step a failure on the status line names, while that failure is still the latest of its kind. */
function failedStep(db: Db, rfp_id: string, job_id: string): JobRow | null {
  const job = withExpiry(db.select().from(jobs).where(and(eq(jobs.job_id, job_id), eq(jobs.rfp_id, rfp_id))).get());
  if (!job || !(STEP_KINDS as readonly string[]).includes(job.kind) || job.status !== "failed") return null;
  return latestStepJob(db, rfp_id, job.kind as StepKind)?.job_id === job_id ? job : null;
}

/**
 * Retry on the status line: the stopped step runs again, as the person who pressed it. A step a person
 * started is charged to the one who presses Retry; the system's own work stays the system's (D-182).
 */
export function retryStep(db: Db, gateway: AiGateway, rfp_id: string, job_id: string, actor_id: string): StartResult {
  const job = failedStep(db, rfp_id, job_id);
  if (!job) return { ok: false, message: "That step is not stopped any more." };
  const theirs = chargeOfPayload(job.payload).owner !== SYSTEM_OWNER;
  return startStep(db, gateway, rfp_id, job.kind as StepKind, { after: "retry", actor_id, charge: theirs ? chargedToStarter(actor_id) : null });
}

/**
 * Dismiss on the status line: the failure leaves the line, and the job row keeps who dismissed it
 * and when. The job row is the run's own record, so no workflow event is needed.
 */
export function dismissStep(db: Db, rfp_id: string, job_id: string, actor_id: string): { ok: boolean; message: string } {
  const job = failedStep(db, rfp_id, job_id);
  if (!job) return { ok: false, message: "That step is not stopped any more." };
  db.update(jobs)
    .set({ payload: { ...job.payload, dismissed_by: actor_id, dismissed_at: new Date().toISOString() } })
    .where(eq(jobs.job_id, job_id))
    .run();
  return { ok: true, message: `${STEP_NAME[job.kind as StepKind]} is off the status line.` };
}

/** How the person who started the job acted, when the job says; a job with none ran as a task. */
function viaOf(v: unknown): Via {
  return typeof v === "string" && (VIA as readonly string[]).includes(v) ? (v as Via) : "task";
}
