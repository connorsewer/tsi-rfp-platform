import { and, desc, eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { LETTER_WORDS, proposalLetterWriterTask } from "@/lib/ai-gateway/tasks/proposal-letter-writer";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import { chargedToStarter, currentCharge } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { jobs, rfp_opportunities } from "@/lib/domain/schema";
import { letterCovers } from "@/lib/export/proposal/asks";
import { letterHeld, letterQuestion, proposalOpen, proposalSettings, saveDraftedLetter } from "@/lib/export/proposal/build";
import { solicitationWord } from "@/lib/export/proposal/fill";
import { introduceCompany, letterTitle, startLetter } from "@/lib/export/proposal/letter";
import { TEMPLATES } from "@/lib/export/proposal/templates";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { log } from "@/lib/log/logger";
import { isClosed } from "@/lib/rfp/lifecycle";
import { keepAnswersWords } from "./proposal-summary";
import { bidSoFar, SUMMARY_MIN_ANSWERS } from "./summary";

/**
 * D-414. The branded proposal's letter body, written by Signet from the bid's answers (AI-TASK-046):
 * at the end of a drafting run, charged to whoever started it, or on Redraft, charged to whoever
 * pressed it. It is saved as Signet's draft, never a person's words; once a person writes or
 * confirms the letter, Signet leaves it. When the RFP asks for its own cover letter, D-127 drafts
 * that letter as the question's answer, so Signet does not write this one.
 */

export const PROPOSAL_LETTER_KIND = "proposal_letter";

export interface LetterDraftPlan {
  /** Why Signet can't write the letter now; null when it can. */
  why: string | null;
  /** The same, leaving a run already writing it aside. */
  blocked: string | null;
  /** The answers it would write from. */
  answers: number;
  running: boolean;
}

const latestJob = (db: Db, rfp_id: string) => withExpiry(db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, PROPOSAL_LETTER_KIND))).orderBy(desc(jobs.created_at)).get());

export function letterDraftPlan(db: Db, rfp_id: string): LetterDraftPlan {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const running = isJobLive(latestJob(db, rfp_id));
  const bid = rfp ? bidSoFar(db, rfp_id, null) : null;
  const answers = bid?.answers.length ?? 0;
  const blocked = (() => {
    if (!rfp) return "That RFP does not exist.";
    if (isClosed(rfp.state)) return "This RFP is closed.";
    if (!proposalOpen(rfp.state)) return "The proposal opens once the support tier is set on Plan & assign.";
    if (letterQuestion(db, rfp_id)) return "The RFP asks for its own cover letter, so it is drafted as that question's answer.";
    if (letterHeld(db, rfp_id)) return "A person wrote the letter, so Signet leaves it as it is. Clear the Letter box to have Signet draft it again.";
    if (!bid) return `The letter is written from this RFP's answers. Draft at least ${SUMMARY_MIN_ANSWERS} of them first.`;
    return null;
  })();
  return { why: blocked ?? (running ? "The letter is being drafted." : null), blocked, answers, running };
}

/** Writes the letter from the answers as they stand. Charged to whoever the work runs for. */
export async function draftProposalLetter(db: Db, gateway: AiGateway, input: { rfp_id: string; correlation_id: string }): Promise<{ ok: boolean; message: string }> {
  const { blocked } = letterDraftPlan(db, input.rfp_id);
  if (blocked) return { ok: false, message: blocked };
  const bid = bidSoFar(db, input.rfp_id, null);
  if (!bid) return { ok: false, message: `Draft at least ${SUMMARY_MIN_ANSWERS} answers first.` };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()!;
  const { settings } = proposalSettings(db, input.rfp_id);
  const t = TEMPLATES[settings.template];
  const f = settings.fields;
  const buyer = f.client.trim() || rfp.issuer_name;
  const buyer_short = rfp.client_short_name?.trim() || null;
  const rfp_named = letterTitle(f.rfp_title || rfp.rfp_name, solicitationWord(rfp.rfx_type));
  const run = await gateway.generate(
    proposalLetterWriterTask,
    {
      buyer,
      buyer_short,
      bidder: t.company,
      bidder_short: t.introduces?.short ?? t.brand,
      rfp_named,
      max_words: LETTER_WORDS,
      drafting_notes: rfp.drafting_notes?.trim() ? { source_object_type: "drafting_notes", source_object_id: rfp.rfp_id, text: rfp.drafting_notes.trim() } : null,
      answers: bid.answers,
      rfp_asks: letterCovers(db, input.rfp_id),
    },
    { rfp_id: input.rfp_id, correlation_id: input.correlation_id },
  );
  if (run.output.status !== "ok" || !run.output.result) return { ok: false, message: run.output.failure?.summary ?? "The letter could not be written safely from the answers." };
  // What the bid already says: its answers, the RFP's record of the buyer and the bid, and the template's own letter words.
  const known = [
    ...bid.answers.map((a) => a.text),
    rfp.issuer_name,
    buyer,
    buyer_short ?? "",
    rfp.rfp_name,
    f.rfp_title,
    rfp_named,
    t.company,
    t.brand,
    t.introduces?.short ?? "",
    rfp.drafting_notes ?? "",
    startLetter({ template: settings.template, title: f.rfp_title, word: solicitationWord(rfp.rfx_type), client: buyer, outcome: "", goal: "" }),
  ].join("\n");
  const kept = keepAnswersWords(run.output.result.body, known);
  if (!kept) return { ok: false, message: "The letter could not be written from the answers alone." };
  const body = introduceCompany(kept, settings.template);
  // Read again after the call: a person who wrote the letter meanwhile, a new cover letter question or a closed RFP each stop it.
  const after = letterDraftPlan(db, input.rfp_id).blocked;
  if (after) return { ok: false, message: after };
  saveDraftedLetter(db, { rfp_id: input.rfp_id, body, drafted: { for: currentCharge().owner, answers: bid.answers.length, ai_run_id: run.ai_run_id } });
  return { ok: true, message: `Drafted the letter from ${bid.answers.length} answers.` };
}

/** Redraft: the letter written again from the answers, in a background run charged to the person. */
export function startLetterDraft(db: Db, gateway: AiGateway, input: { rfp_id: string; actor_id: string }): { ok: boolean; message: string } {
  const plan = letterDraftPlan(db, input.rfp_id);
  if (plan.why) return { ok: false, message: plan.why };
  const correlation_id = `proposal-letter-${input.rfp_id}-${Date.now()}`;
  enqueue(db, { kind: PROPOSAL_LETTER_KIND, rfp_id: input.rfp_id, correlation_id, progress_message: "Drafting the letter", payload: { actor_id: input.actor_id, ...chargedToStarter(input.actor_id) } }, { gateway });
  return { ok: true, message: "Drafting the letter from the answers. It shows here when it is done." };
}

/** The end of a drafting run that drafted something: the letter is written again while it is still Signet's. A failure leaves the run's drafts as they are. */
export async function letterAfterDrafting(db: Db, gateway: AiGateway, input: { rfp_id: string; correlation_id: string; drafted: number }): Promise<void> {
  if (input.drafted === 0 || letterDraftPlan(db, input.rfp_id).why) return;
  try {
    const r = await draftProposalLetter(db, gateway, input);
    if (!r.ok) log.info("proposal-letter", "not drafted", { rfp_id: input.rfp_id, why: r.message });
  } catch (err) {
    log.warn("proposal-letter", "not drafted", { rfp_id: input.rfp_id, err });
  }
}

defineJobKind(PROPOSAL_LETTER_KIND, {
  run: async ({ db, gateway, job }) => {
    const r = await draftProposalLetter(db, gateway, { rfp_id: job.rfp_id!, correlation_id: job.correlation_id });
    db.update(jobs)
      .set({ status: r.ok ? "succeeded" : "failed", progress: 1, progress_message: r.message, error: r.ok ? null : r.message, finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  again: (_db, job) => job.payload,
});

/** How the last Redraft ended, for the line under the button; null while none has, or one is running. */
export function lastLetterDraft(db: Db, rfp_id: string): { ok: boolean; message: string } | null {
  const job = latestJob(db, rfp_id);
  if (!job || isJobLive(job)) return null;
  return { ok: job.status === "succeeded", message: job.status === "failed" ? (job.error ?? "The letter was not drafted.") : (job.progress_message ?? "") };
}
