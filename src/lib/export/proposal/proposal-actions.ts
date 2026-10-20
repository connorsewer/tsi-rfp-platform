import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { ANSWER_SOURCES, FIELD_KEYS, proposalClosed, proposalOpen, proposalSettings, saveProposalSettings, type FieldKey, type ProposalSettings, type SavedChoices } from "./build";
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
 * the page's button saves them as it always has, and anyone else is refused (`buttonOnly`).
 */

/** The proposal's own sentences: a person types them on the page. */
export const PROSE_FIELDS = ["lead", "summary", "closing_line", "closing_headline", "outcome", "goal"] as const satisfies readonly FieldKey[];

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

/** The fields Ask may set: every one but the phone, which the proposal doesn't give (D-263). */
const ASK_FIELDS = FIELD_KEYS.filter((k) => k !== "contact_phone");

/** Every field, each left out or null to keep what it says now. */
const fields = z
  .object(Object.fromEntries(ASK_FIELDS.map((k) => [k, z.string().nullish()])) as Record<Exclude<FieldKey, "contact_phone">, z.ZodOptional<z.ZodNullable<z.ZodString>>>)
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
});
type Input = z.output<typeof Input>;

/** The details after the change: what the input names, over the details as they stand. The page's button names every one. */
function nextOf(now: ProposalSettings, i: Input): SavedChoices {
  const named = Object.fromEntries(Object.entries(i.fields ?? {}).filter(([, v]) => v != null)) as Partial<Record<FieldKey, string>>;
  return { template: i.template ?? now.template, cover: i.cover ?? now.cover, lockup: i.lockup ?? now.lockup, answers: i.answers ?? now.answers, fields: { ...now.fields, ...named } };
}

const rfpState = (db: Db, rfp_id: string) => db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.state;
const quoted = (text: string) => `“${text}”`;

/** Each change the card shows, with the whole text before and after. */
function changesOf(now: ProposalSettings, next: SavedChoices) {
  const out: { what: string; from: string; to: string; says: string }[] = [];
  if (next.template !== now.template) out.push({ what: "the template", from: TEMPLATES[now.template].label, to: TEMPLATES[next.template!].label, says: `the ${TEMPLATES[next.template!].label} template` });
  if (next.cover !== now.cover) out.push({ what: "the cover", from: COVER_WORDS[now.cover], to: COVER_WORDS[next.cover!], says: `the ${COVER_WORDS[next.cover!]} cover` });
  if (next.lockup !== now.lockup) out.push({ what: "the lockup", from: LOCKUP_LABEL[now.lockup], to: LOCKUP_LABEL[next.lockup!], says: `the ${LOCKUP_LABEL[next.lockup!]} lockup` });
  if (next.answers !== now.answers) out.push({ what: "the answers", from: ANSWER_WORDS[now.answers], to: ANSWER_WORDS[next.answers!], says: ANSWER_WORDS[next.answers!] });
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
  if (!proposalOpen(state)) return refuse("invalid_input", proposalClosed(state));
  const { settings } = proposalSettings(db, i.rfp_id);
  const changes = changesOf(settings, nextOf(settings, i));
  if (!changes.length) return refuse("invalid_input", "Those are the proposal's details already.");
  return {
    says: `Save the branded proposal with ${changes.map((c) => c.says).join(", ")}`,
    shows: { changes: changes.map(({ what, from, to }) => ({ what, from, to })) },
    versions: { [`proposal:${i.rfp_id}`]: digest(settings) },
  };
}

export const PROPOSAL_ACTIONS = {
  proposal_save_choices: defineAction({
    name: "proposal_save_choices",
    title: "Save the branded proposal's details",
    describe: "Saves the branded proposal's template, cover, lockup, which answers go in, and its short factual fields; the next download uses them.",
    class: "show",
    who: "writer",
    undo: "reversed",
    input: Input,
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting/proposal`],
    buttonOnly: (i) => (Object.entries(i.fields ?? {}).some(([k, v]) => v != null && PROSE.has(k)) ? refusal("proposal_prose") : undefined),
    preview: (i, { db }) => savePreview(db, i),
    run: (i, { db, principal }): { ok: boolean; message: string } => {
      if (rfpState(db, i.rfp_id) === undefined) return { ok: false, message: "No such RFP." };
      const { settings } = proposalSettings(db, i.rfp_id);
      return saveProposalSettings(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id, choices: nextOf(settings, i) });
    },
  }),
};
