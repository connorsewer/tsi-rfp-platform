import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { letterDraftPlan, startLetterDraft } from "@/lib/draft/proposal-letter";
import { startSummaryDraft, summaryDraftPlan } from "@/lib/draft/proposal-summary";
import { ANSWER_SOURCES, FIELD_KEYS, SUMMARY_MAX_PAGES, proposalClosed, proposalOpen, proposalSettings, saveProposalSettings, saveSummaryChoice, summaryOf, summaryRead, type FieldKey, type ProposalSettings, type SavedChoices, type SummaryChoice } from "./build";
import { COVERS, LOCKUP_LABEL, LOCKUPS, TEMPLATE_IDS, TEMPLATES } from "./templates";

/**
 * Draft › Proposal's Save, defined once (D-177). The template, cover,
 * lockup, which answers go in and the short factual fields (names, titles, the address, the date,
 * the contact) fill the document a buyer reads, so Ask puts a change to them on a card that shows
 * each one whole before anyone presses it. Undo this turn puts the details back as they were
 * (`./proposal-undo`).
 *
 * The proposal's own sentences (the lead, the summary, the closing lines, what the client is buying
 * and their goal) go to the buyer with no source or check behind them, so only a person types them:
 * the page's button saves them as it always has, and anyone else is refused (`buttonOnly`). D-265:
 * Signet may draft the lead and summary from the bid's answers (`proposal_summary_redraft`), saved
 * as Signet's draft for a person to read, never as anyone's typing. D-414: the same for the letter's
 * body (`proposal_letter_redraft`).
 */

/** The proposal's own sentences: a person types them on the page. */
export const PROSE_FIELDS = ["lead", "summary", "closing_line", "closing_headline", "letter_body", "outcome", "goal"] as const satisfies readonly FieldKey[];

/** Each field as the page labels it, for the card. */
const FIELD_WORDS: Record<FieldKey, string> = {
  response_title: "the cover title",
  client: "the client name",
  rfp_number: "the RFP number",
  rfp_title: "the RFP title",
  submitted_on: "the date",
  buyer_name: "the buyer's contact",
  buyer_title: "the buyer's title",
  buyer_org: "the buyer's organization",
  buyer_address: "the buyer's street address",
  buyer_city: "the buyer's city, state and ZIP",
  salutation: "the letter's greeting",
  outcome: "what the client is buying",
  goal: "the client's goal",
  letter_body: "the letter",
  contact_name: "TSI's contact",
  contact_title: "TSI's contact's title",
  contact_email: "TSI's contact's email",
  contact_phone: "TSI's contact's phone",
  lead: "the lead sentence",
  summary: "the executive summary",
  closing_line: "the closing line",
  closing_headline: "the closing headline",
  signer_name: "the signer",
  signer_title: "the signer's title",
};

const COVER_WORDS: Record<(typeof COVERS)[number], string> = { editorial: "editorial", full_bleed: "full-bleed" };
const ANSWER_WORDS: Record<(typeof ANSWER_SOURCES)[number], string> = { latest: "each question's newest answer", approved: "approved answers only" };

const PROSE: ReadonlySet<string> = new Set(PROSE_FIELDS);

/** Every field, each left out or null to keep what it says now. */
const fields = z
  .object(Object.fromEntries(FIELD_KEYS.map((k) => [k, z.string().nullish()])) as Record<FieldKey, z.ZodOptional<z.ZodNullable<z.ZodString>>>)
  .nullish()
  .describe(
    `The fields to change, by key, each with its new text: an empty string clears it. Only the short factual ones (names, titles, the address, the date, the contact, the signer); ${PROSE_FIELDS.join(", ")} are the proposal's own sentences, typed by a person on the page. Or null to change no field.`,
  );

const Input = z.object({
  rfp_id: z.string().min(1).describe("The RFP's id."),
  template: z.enum(TEMPLATE_IDS).nullish().describe("The brand's template, or null to keep it."),
  cover: z.enum(COVERS).nullish().describe("The cover's layout, or null to keep it."),
  lockup: z.enum(LOCKUPS).nullish().describe("The logo lockup, for the TSI template, or null to keep it."),
  answers: z.enum(ANSWER_SOURCES).nullish().describe("latest for each question's newest answer, approved for approved answers only, or null to keep it."),
  fields,
  summary_on: z.boolean().nullish().describe("D-265. Whether the proposal has an executive summary page (it does unless a person says no), or null to keep it. Can be set before the proposal opens."),
  summary_pages: z.number().int().min(0).max(SUMMARY_MAX_PAGES).nullish().describe("The executive summary's page limit as a person confirmed it, 0 for no limit, or null to keep it. Can be set before the proposal opens."),
});
type Input = z.output<typeof Input>;

/** D-265. The summary choice after the change, or undefined while nobody has said it. */
function summaryNext(db: Db, now: ProposalSettings, i: Input): SummaryChoice | undefined {
  if (i.summary_on == null && i.summary_pages == null) return now.summary;
  const was = summaryOf(now, summaryRead(db, i.rfp_id));
  return { on: i.summary_on ?? was.on, pages: i.summary_pages == null ? was.pages : i.summary_pages || null };
}

/** Only the summary named: it can be said before the proposal opens (Triage › Fields). */
const summaryOnly = (i: Input) =>
  (i.summary_on != null || i.summary_pages != null) && i.template == null && i.cover == null && i.lockup == null && i.answers == null && !Object.values(i.fields ?? {}).some((v) => v != null);

/** The details after the change: what the input names, over the details as they stand. The page's button names every one. */
function nextOf(db: Db, now: ProposalSettings, i: Input): SavedChoices {
  const named = Object.fromEntries(Object.entries(i.fields ?? {}).filter(([, v]) => v != null)) as Partial<Record<FieldKey, string>>;
  const summary = summaryNext(db, now, i);
  return { template: i.template ?? now.template, cover: i.cover ?? now.cover, lockup: i.lockup ?? now.lockup, answers: i.answers ?? now.answers, fields: { ...now.fields, ...named }, ...(summary ? { summary } : {}) };
}

const summaryWords = (c: SummaryChoice) => (c.on ? `yes, ${c.pages ? `${c.pages}-page limit` : "no page limit"}` : "no");

const rfpState = (db: Db, rfp_id: string) => db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.state;
const quoted = (text: string) => `“${text}”`;

/** Each change the card shows, with the whole text before and after. */
function changesOf(now: ProposalSettings, next: SavedChoices) {
  const out: { what: string; from: string; to: string; says: string }[] = [];
  if (next.template !== now.template) out.push({ what: "the template", from: TEMPLATES[now.template].label, to: TEMPLATES[next.template!].label, says: `the ${TEMPLATES[next.template!].label} template` });
  if (next.cover !== now.cover) out.push({ what: "the cover", from: COVER_WORDS[now.cover], to: COVER_WORDS[next.cover!], says: `the ${COVER_WORDS[next.cover!]} cover` });
  if (next.lockup !== now.lockup) out.push({ what: "the lockup", from: LOCKUP_LABEL[now.lockup], to: LOCKUP_LABEL[next.lockup!], says: `the ${LOCKUP_LABEL[next.lockup!]} lockup` });
  if (next.answers !== now.answers) out.push({ what: "the answers", from: ANSWER_WORDS[now.answers], to: ANSWER_WORDS[next.answers!], says: ANSWER_WORDS[next.answers!] });
  if (next.summary && JSON.stringify(next.summary) !== JSON.stringify(now.summary ?? null)) {
    const from = now.summary ? summaryWords(now.summary) : "not said yet";
    out.push({ what: "the executive summary", from, to: summaryWords(next.summary), says: `the executive summary ${next.summary.on ? "in" : "left out"}${next.summary.on ? `, ${next.summary.pages ? `${next.summary.pages}-page limit` : "no page limit"}` : ""}` });
  }
  for (const k of FIELD_KEYS) {
    const to = (next.fields?.[k] ?? "").trim();
    if (to === now.fields[k].trim()) continue;
    out.push({ what: FIELD_WORDS[k], from: now.fields[k], to, says: to ? `${FIELD_WORDS[k]} ${quoted(to)}` : `${FIELD_WORDS[k]} cleared` });
  }
  return out;
}

function savePreview(db: Db, i: Input): ActionPreview | ActionRefusal {
  const state = rfpState(db, i.rfp_id);
  if (state === undefined) return refuse("invalid_input", "No such RFP.");
  if (!proposalOpen(state) && !summaryOnly(i)) return refuse("invalid_input", proposalClosed(state));
  const { settings } = proposalSettings(db, i.rfp_id);
  const changes = changesOf(settings, nextOf(db, settings, i));
  if (!changes.length) return refuse("invalid_input", "Those are the proposal's details already.");
  return {
    says: `Save the branded proposal with ${changes.map((c) => c.says).join(", ")}`,
    shows: { changes: changes.map(({ what, from, to }) => ({ what, from, to })) },
    versions: { [`proposal:${i.rfp_id}`]: digest(settings) },
  };
}

const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

function redraftPreview(db: Db, i: { rfp_id: string }): ActionPreview | ActionRefusal {
  const plan = summaryDraftPlan(db, i.rfp_id);
  if (plan.why) return refuse("invalid_input", plan.why);
  return {
    says: `Draft the proposal's executive summary page from this RFP's ${plan.answers} answers, charged to you`,
    shows: { answers: plan.answers },
    versions: { [`proposal-summary:${i.rfp_id}`]: digest(plan.answers, proposalSettings(db, i.rfp_id).settings.fields.summary) },
  };
}

function letterRedraftPreview(db: Db, i: { rfp_id: string }): ActionPreview | ActionRefusal {
  const plan = letterDraftPlan(db, i.rfp_id);
  if (plan.why) return refuse("invalid_input", plan.why);
  return {
    says: `Draft the proposal's letter from this RFP's ${plan.answers} answers, charged to you. It replaces Signet's draft`,
    shows: { answers: plan.answers },
    versions: { [`proposal-letter:${i.rfp_id}`]: digest(plan.answers, proposalSettings(db, i.rfp_id).settings.fields.letter_body) },
  };
}

export const PROPOSAL_ACTIONS = {
  proposal_save_choices: defineAction({
    name: "proposal_save_choices",
    title: "Save the branded proposal's details",
    describe: "Saves the branded proposal's look, which answers go in, its executive summary choice and its short factual fields; the next download uses them.",
    class: "show",
    who: "writer",
    undo: "reversed",
    input: Input,
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting/proposal`, `/rfps/${i.rfp_id}/extraction`],
    buttonOnly: (i) => (Object.entries(i.fields ?? {}).some(([k, v]) => v != null && PROSE.has(k)) ? refusal("proposal_prose") : undefined),
    preview: (i, { db }) => savePreview(db, i),
    run: (i, { db, principal }): { ok: boolean; message: string } => {
      const state = rfpState(db, i.rfp_id);
      if (state === undefined) return { ok: false, message: "No such RFP." };
      const { settings } = proposalSettings(db, i.rfp_id);
      const next = nextOf(db, settings, i);
      // D-265: the summary alone can be said at any stage; everything else waits for the proposal to open.
      if (!proposalOpen(state) && summaryOnly(i) && next.summary) return saveSummaryChoice(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id, summary: next.summary });
      return saveProposalSettings(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id, choices: next });
    },
  }),

  /** D-265. The summary page's lead and summary, written again from the answers while they are still Signet's draft. */
  proposal_summary_redraft: defineAction({
    name: "proposal_summary_redraft",
    title: "Redraft the executive summary",
    describe: "Drafts the proposal's executive summary page from the RFP's answers in a background run charged to the person; a person reads it on Draft › Proposal.",
    class: "show",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id: z.string().min(1).describe("The RFP's id.") }),
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting/proposal`],
    preview: (i, { db }) => redraftPreview(db, i),
    run: async (i, { db, principal, gateway }): Promise<{ ok: boolean; message: string }> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      return startSummaryDraft(db, await gatewayOf(gateway), { rfp_id: i.rfp_id, actor_id: principal.actor_id });
    },
  }),

  /** D-414. The letter's body, written again from the answers while it is still Signet's draft. */
  proposal_letter_redraft: defineAction({
    name: "proposal_letter_redraft",
    title: "Redraft the letter",
    describe: "Drafts the branded proposal's letter body from the RFP's answers in a background run charged to the person; a person reads it on Draft › Proposal.",
    class: "show",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id: z.string().min(1).describe("The RFP's id.") }),
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting/proposal`],
    preview: (i, { db }) => letterRedraftPreview(db, i),
    run: async (i, { db, principal, gateway }): Promise<{ ok: boolean; message: string }> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      return startLetterDraft(db, await gatewayOf(gateway), { rfp_id: i.rfp_id, actor_id: principal.actor_id });
    },
  }),
};
