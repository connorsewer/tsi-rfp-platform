import { and, desc, eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { proposalSummaryWriterTask, WORDS_PER_PAGE } from "@/lib/ai-gateway/tasks/proposal-summary-writer";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import { chargedToStarter, currentCharge } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { jobs, rfp_opportunities } from "@/lib/domain/schema";
import { proposalOpen, proposalSettings, saveDraftedSummary, summaryOf, summaryQuestion, summaryRead, summaryWriter } from "@/lib/export/proposal/build";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { log } from "@/lib/log/logger";
import { COMPANY } from "@/lib/rfp/entity";
import { isClosed } from "@/lib/rfp/lifecycle";
import { ABBREVIATIONS } from "@/lib/text/rich";
import { summaryCovers } from "@/lib/export/proposal/asks";
import { bidSoFar, SUMMARY_MIN_ANSWERS } from "./summary";

/**
 * D-265. Every proposal has an executive summary page. When the RFP asks for a summary of its own,
 * D-127 drafts it as that question's answer and D-241 puts it on the page. When it asks for none,
 * Signet writes the page's lead and summary from the bid's answers (AI-TASK-040): at the end of a
 * drafting run, charged to whoever started it, or on Redraft, charged to whoever pressed it.
 * Signet's words are saved as Signet's, never a person's, and once a person writes either field
 * Signet leaves the page to them.
 */

export const PROPOSAL_SUMMARY_KIND = "proposal_summary";

export interface SummaryDraftPlan {
  /** Why Signet can't write the page now; null when it can. */
  why: string | null;
  /** The same, leaving a run already writing it aside. */
  blocked: string | null;
  /** The answers it would write from. */
  answers: number;
  running: boolean;
}

const latestJob = (db: Db, rfp_id: string) => withExpiry(db.select().from(jobs).where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, PROPOSAL_SUMMARY_KIND))).orderBy(desc(jobs.created_at)).get());

/** A person's words hold the summary page: the newest to write it was a person, and it isn't empty. Cleared, it is Signet's to draft again. */
export function personHolds(db: Db, rfp_id: string): boolean {
  if (summaryWriter(db, rfp_id)?.by !== "person") return false;
  const { lead, summary } = proposalSettings(db, rfp_id).settings.fields;
  return !!(lead.trim() || summary.trim());
}

export function summaryDraftPlan(db: Db, rfp_id: string): SummaryDraftPlan {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const running = isJobLive(latestJob(db, rfp_id));
  const bid = rfp ? bidSoFar(db, rfp_id, null) : null;
  const answers = bid?.answers.length ?? 0;
  const blocked = (() => {
    if (!rfp) return "That RFP does not exist.";
    if (isClosed(rfp.state)) return "This RFP is closed.";
    if (!proposalOpen(rfp.state)) return "The proposal opens once the support tier is set on Plan & assign.";
    if (proposalSettings(db, rfp_id).settings.summary?.on === false) return "A person said the proposal has no executive summary.";
    if (summaryQuestion(db, rfp_id)) return "The RFP asks for its own executive summary, so it is drafted as that question's answer.";
    if (personHolds(db, rfp_id)) return "A person wrote the summary, so Signet leaves it as it is. Clear both boxes to have Signet draft it again.";
    if (!bid) return `The summary is written from this RFP's answers. Draft at least ${SUMMARY_MIN_ANSWERS} of them first.`;
    return null;
  })();
  return { why: blocked ?? (running ? "The summary is being drafted." : null), blocked, answers, running };
}

const NUMBER = /\d[\d,.]*\d%?|\d%?/g;
const bare = (n: string) => n.replace(/[,%]/g, "").replace(/\.$/, "");
/** A capitalized word: a name, a place, a product, a certification, or a sentence's first word. */
const NAME = /\b[A-Z][A-Za-z'’&-]*\b/g;
/** Words that open a sentence without naming anyone. */
const OPENERS = new Set(["a", "an", "the", "this", "that", "these", "those", "we", "our", "us", "it", "its", "each", "every", "with", "in", "on", "as", "for", "by", "from", "to", "and", "but", "so", "when", "while", "where", "today", "together", "through", "across", "over", "since", "beyond", "all", "both", "no", "your", "you", "i"]);

/**
 * A sentence: up to a stop followed by a space or the end. A stop inside a word ("U.S", "3.5") or
 * after a short form ("Inc.", "St.", "No.") does not end it, so "Transworld Systems Inc., thank you"
 * stays one sentence (the short forms are the heading rule's ABBREVIATIONS; D-414: the letter names the company that way). A sentence that ends on "Inc." or "LLC." runs on into the next, which can only drop more.
 */
const SHORT_FORMS = [...ABBREVIATIONS].flatMap((w) => [w, w[0].toUpperCase() + w.slice(1), w.toUpperCase()]).concat("U\\.S").join("|");
const SENTENCE = new RegExp(`(?:[^.!?]|(?<=\\b(?:${SHORT_FORMS}))\\.|[.!?](?!\\s|$))+(?:[.!?]+(?=\\s|$)|$)`, "g");

/**
 * Sentences carrying a figure or a name that the answers (or the RFP's own record) don't have are
 * dropped: the page says only what the bid already says, to a buyer who reads it first.
 */
export function keepAnswersWords(text: string, known: string): string {
  const figures = new Set((known.match(NUMBER) ?? []).map(bare));
  const words = new Set((known.match(/[A-Za-z][A-Za-z'’&-]*/g) ?? []).map((w) => w.toLowerCase()));
  const said = (sentence: string) =>
    (sentence.match(NUMBER) ?? []).every((n) => figures.has(bare(n))) && (sentence.match(NAME) ?? []).every((w) => words.has(w.toLowerCase()) || OPENERS.has(w.toLowerCase()));
  return text
    .split(/\n\s*\n/)
    .map((para) =>
      (para.match(SENTENCE) ?? [para])
        .filter(said)
        .join("")
        .trim(),
    )
    .filter(Boolean)
    .join("\n\n");
}

/** Writes the page from the answers as they stand. Charged to whoever the work runs for. */
export async function draftProposalSummary(db: Db, gateway: AiGateway, input: { rfp_id: string; correlation_id: string }): Promise<{ ok: boolean; message: string }> {
  // A Redraft's own job is live while it writes, so a live run doesn't stop it here.
  const { blocked } = summaryDraftPlan(db, input.rfp_id);
  if (blocked) return { ok: false, message: blocked };
  const bid = bidSoFar(db, input.rfp_id, null);
  if (!bid) return { ok: false, message: `Draft at least ${SUMMARY_MIN_ANSWERS} answers first.` };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()!;
  const { settings } = proposalSettings(db, input.rfp_id);
  const pages = summaryOf(settings, summaryRead(db, input.rfp_id)).pages;
  const run = await gateway.generate(
    proposalSummaryWriterTask,
    {
      buyer: rfp.issuer_name,
      bidder: rfp.entity ? COMPANY[rfp.entity] : COMPANY.TSI,
      rfp_title: settings.fields.rfp_title || rfp.rfp_name,
      max_words: pages ? pages * WORDS_PER_PAGE : null,
      drafting_notes: rfp.drafting_notes?.trim() ? { source_object_type: "drafting_notes", source_object_id: rfp.rfp_id, text: rfp.drafting_notes.trim() } : null,
      answers: bid.answers,
      rfp_asks: summaryCovers(db, input.rfp_id),
    },
    { rfp_id: input.rfp_id, correlation_id: input.correlation_id },
  );
  if (run.output.status !== "ok" || !run.output.result) return { ok: false, message: run.output.failure?.summary ?? "The summary could not be written safely from the answers." };
  // What the bid already says: its answers, and the RFP's own record of the buyer and the bid.
  const known = [...bid.answers.map((a) => a.text), rfp.issuer_name, rfp.client_short_name ?? "", rfp.rfp_name, settings.fields.rfp_title, settings.fields.client, rfp.entity ? COMPANY[rfp.entity] : COMPANY.TSI, rfp.drafting_notes ?? ""].join("\n");
  const lead = keepAnswersWords(run.output.result.lead, known);
  const summary = keepAnswersWords(run.output.result.summary, known);
  if (!summary) return { ok: false, message: "The summary could not be written from the answers alone." };
  // Read again after the call: a person who wrote the summary meanwhile, a No, a new summary question or a closed RFP each stop it.
  const after = summaryDraftPlan(db, input.rfp_id).blocked;
  if (after) return { ok: false, message: after };
  saveDraftedSummary(db, { rfp_id: input.rfp_id, lead, summary, drafted: { for: currentCharge().owner, answers: bid.answers.length, ai_run_id: run.ai_run_id } });
  return { ok: true, message: `Drafted the executive summary from ${bid.answers.length} answers.` };
}

/** Redraft: the page written again from the answers, in a background run charged to the person. */
export function startSummaryDraft(db: Db, gateway: AiGateway, input: { rfp_id: string; actor_id: string }): { ok: boolean; message: string } {
  const plan = summaryDraftPlan(db, input.rfp_id);
  if (plan.why) return { ok: false, message: plan.why };
  const correlation_id = `proposal-summary-${input.rfp_id}-${Date.now()}`;
  enqueue(db, { kind: PROPOSAL_SUMMARY_KIND, rfp_id: input.rfp_id, correlation_id, progress_message: "Drafting the executive summary", payload: { actor_id: input.actor_id, ...chargedToStarter(input.actor_id) } }, { gateway });
  return { ok: true, message: "Drafting the executive summary from the answers. It shows here when it is done." };
}

/**
 * The end of a drafting run that drafted something: the page is written again while it is still
 * Signet's. Inside the run, so it is charged to whoever started it. A failure leaves the run's drafts as they are.
 */
export async function afterDrafting(db: Db, gateway: AiGateway, input: { rfp_id: string; correlation_id: string; drafted: number }): Promise<void> {
  if (input.drafted === 0 || summaryDraftPlan(db, input.rfp_id).why) return;
  try {
    const r = await draftProposalSummary(db, gateway, input);
    if (!r.ok) log.info("proposal-summary", "not drafted", { rfp_id: input.rfp_id, why: r.message });
  } catch (err) {
    log.warn("proposal-summary", "not drafted", { rfp_id: input.rfp_id, err });
  }
}

defineJobKind(PROPOSAL_SUMMARY_KIND, {
  run: async ({ db, gateway, job }) => {
    const r = await draftProposalSummary(db, gateway, { rfp_id: job.rfp_id!, correlation_id: job.correlation_id });
    db.update(jobs)
      .set({ status: r.ok ? "succeeded" : "failed", progress: 1, progress_message: r.message, error: r.ok ? null : r.message, finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  // One call; writing again after a restart costs the same and reads the answers as they are now.
  again: (_db, job) => job.payload,
});

/** How the last Redraft ended, for the line under the button; null while none has, or one is running. */
export function lastSummaryDraft(db: Db, rfp_id: string): { ok: boolean; message: string } | null {
  const job = latestJob(db, rfp_id);
  if (!job || isJobLive(job)) return null;
  return { ok: job.status === "succeeded", message: job.status === "failed" ? (job.error ?? "The summary was not drafted.") : (job.progress_message ?? "") };
}
