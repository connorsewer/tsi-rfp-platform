import { questionWords } from "@/lib/write/checkbox-options";
import fs from "node:fs";
import JSZip from "jszip";
import { figureFiles } from "@/lib/exhibits/figure-files";
import { figureIds } from "@/lib/exhibits/figures";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { withoutReversed } from "@/lib/actions/reverse";
import { stageOfState } from "@/lib/rfp/stages";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { document_passages, people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { namesSummary, summaryKind } from "@/lib/draft/summary";
import { headingPaths, headingsToWrite, printedHeading, inDocumentOrder, isHeading, levelOf, printedOutline } from "@/lib/extract/outline";
import { headingPrints, printOf } from "@/lib/extract/heading-print";
import { joinedRows } from "@/lib/extract/joined";
import { destinations, FORM_LINE, leavesWord, pointsToForm } from "@/lib/extract/destinations";
import { appendixLines } from "@/lib/exhibits/separate-files";
import { labelFixer, printedLabels } from "@/lib/rfp/source-label";
import { printable } from "@/lib/text/printable";
import { crmBuyerContact, crmDealOwner } from "@/lib/rfp/crm-tracked";
import { foundField } from "@/lib/decide/kickoff";
import { personMatcher } from "@/lib/rfp/zoho-import";
import { leadIns, leadInToWrite } from "@/lib/write/lead-in";
import { zoneOr } from "@/lib/time/zone";
import { printedMatrix } from "../matrix";
import { exportKey, lastEvent, recordEvent } from "../paths";
import { formatTag, normalizeText, textForMode, type FieldTag } from "../word-tags";
import { fillProposal, solicitationWord, type BodyItem, type ProposalFields, type ProposalAppendix, type ProposalInput } from "./fill";
import { fieldTarget, isWordField, printedWords, wordsHash, WORD_FIELD_LABEL, type WordField } from "./word-fields";
import { startLetter } from "./letter";
import { COVERS, LOCKUPS, TEMPLATE_IDS, TEMPLATES, defaultLockup, defaultTemplate, lockupPath, signersFor, templatePath, type Cover, type Lockup, type TemplateId } from "./templates";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * D-177. An RFP's branded proposal: what goes into Nikki's template, from where, and what a
 * person changed. Everything the app already knows fills itself (client, RFP number and title,
 * the due date, TSI's and the buyer's contacts, the brand's usual signer, the answers in the
 * RFP's own order and headings, one appendix per exhibit). What only a person can say (the lead
 * sentence) is typed on Draft › Proposal and kept as an event, so there is no new table. Only what differs from the defaults is kept, so a default that
 * changes later (a new RFP lead, a new due date) still flows through.
 */

export const ANSWER_SOURCES = ["latest", "approved"] as const;
export type AnswerSource = (typeof ANSWER_SOURCES)[number];

export const FIELD_KEYS = [
  "response_title",
  "client",
  "rfp_number",
  "rfp_title",
  "submitted_on",
  "buyer_name",
  "buyer_title",
  "buyer_org",
  "buyer_address",
  "buyer_city",
  "salutation",
  "outcome",
  "goal",
  "letter_body",
  "contact_name",
  "contact_title",
  "contact_email",
  "contact_phone",
  "lead",
  "summary",
  "closing_line",
  "closing_headline",
  "signer_name",
  "signer_title",
] as const satisfies ReadonlyArray<keyof ProposalFields>;
export type FieldKey = (typeof FIELD_KEYS)[number];

/**
 * D-265, Nikki and Connor: every proposal has an executive summary unless a person says no, with the
 * page limit a person confirmed (null: no limit).
 */
export interface SummaryChoice {
  on: boolean;
  pages: number | null;
}

/** D-265. How a saved event names a change to the summary choice in `changed`; "summary" is the field. */
const SUMMARY_CHOICE = "summary_choice";

/** The longest page limit a person can set; a summary is a page or two. */
export const SUMMARY_MAX_PAGES = 50;

export interface ProposalSettings {
  template: TemplateId;
  cover: Cover;
  lockup: Lockup;
  answers: AnswerSource;
  fields: ProposalFields;
  /** D-265. Only once a person said it; until then the proposal has a summary and `summaryRead` suggests the limit. */
  summary?: SummaryChoice;
}

/** What a person changed, as kept on the event. */
export interface SavedChoices {
  template?: TemplateId;
  cover?: Cover;
  lockup?: Lockup;
  answers?: AnswerSource;
  fields?: Partial<Record<FieldKey, string>>;
  summary?: SummaryChoice;
}

/** Field limits: long enough for a summary, short enough that a form can't fill the volume. */
const FIELD_LIMIT = (k: FieldKey) => (k === "summary" ? 20_000 : k === "letter_body" ? LETTER_MAX : 1_000);

/** D-414. The longest letter body: a page or two of a letter. The page says so before a save would cut it. */
export const LETTER_MAX = 6_000;

type Rfp = typeof rfp_opportunities.$inferSelect;

/** The proposal opens once Plan & assign is done: from Draft on. */
export function proposalOpen(state: string): boolean {
  return !["triage", "plan"].includes(stageOfState(state));
}

/**
 * D-220. Why the proposal isn't open yet, naming the step that opens it. An RFP planning with its plan
 * approved (one the CRM brought in) waits only on its tier.
 */
export function proposalClosed(state: string): string {
  return state === "planning"
    ? "The proposal opens once the support tier is set on Plan & assign."
    : "The proposal opens once the tier and plan are confirmed on Plan & assign.";
}

/**
 * D-225. A super admin may take the proposal before it opens, so a held-up RFP can still go out for a
 * read. The file says so on the response's first line and in every running header; nothing is saved,
 * approved or moved by taking it.
 */
export const EARLY_DRAFT_NOTE =
  "DRAFT. Not ready to submit: taken before the tier and plan were confirmed on Plan & assign. A question with no answer yet is left empty.";

/** Whether this person may take the proposal now: anyone the routes serve once it opens, a super admin at any stage. */
export const proposalTakeable = (state: string, role: string): boolean => proposalOpen(state) || role === "super_admin";

/** Approved answers are the default once the RFP is ready to submit; before that, the latest. */
export const defaultAnswers = (state: string): AnswerSource => (["submit", "debrief"].includes(stageOfState(state)) ? "approved" : "latest");

/** "RFP 26-26" reads "RFP No. RFP 26-26" in the template; the number alone reads right. */
export function rfpNumber(solicitation: string | null): string {
  const s = (solicitation ?? "").trim();
  const bare = s.replace(/^(?:RFP|RFQ|RFI|RFX|ITB|IFB|Solicitation)\s*(?:No\.?|Number|#)?\s*[:#-]?\s*/i, "");
  return /\d/.test(bare) ? bare : s;
}

/**
 * D-263, Nikki: the RFP title without the client's name the CRM puts in front of it, "Rhode Island
 * Health Center Association - Coding Consultant Services" reads "Coding Consultant Services". Only a
 * leading client name goes; a title that starts with anything else is kept whole.
 */
export function proposalTitle(name: string, clients: Array<string | null | undefined>): string {
  const title = name.trim();
  for (const c of clients) {
    const client = (c ?? "").trim();
    if (!client || title.length <= client.length || title.slice(0, client.length).toLowerCase() !== client.toLowerCase()) continue;
    // A spaced dash or a colon only: "Smith-Jones Hospital" and "NYC-DOT Traffic" are names, not a prefix.
    const rest = title.slice(client.length).replace(/^(\s+[-\u2013\u2014]\s+|\s*:\s+)/, "");
    if (rest !== title.slice(client.length) && rest.trim()) return rest.trim();
  }
  return title;
}

/** D-263, Nikki: with no named person the letter opens "Dear Evaluation Committee". */
export const NO_PERSON_SALUTATION = "Evaluation Committee";

/** "October 19, 2026", the date in the RFP's own zone. */
export function proposalDate(deadline: string | null, zone: string | null): string {
  if (!deadline) return "";
  const at = new Date(deadline);
  if (Number.isNaN(at.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: zoneOr(zone) }).format(at);
}

function rfpOf(db: Db, rfp_id: string): Rfp {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error("No such RFP.");
  return rfp;
}

/** The answer the RFP's own executive summary question holds, when it asks for one. */
function summaryAnswer(db: Db, rfp_id: string): string {
  const latest = latestResponses(db, rfp_id);
  for (const r of inDocumentOrder(db, rfp_id)) {
    if (r.kind !== "question" || summaryKind(r) !== "executive_summary") continue;
    const answer = latest.get(r.requirement_id)?.response_text;
    if (answer?.trim()) return textForMode(answer, "s");
  }
  return "";
}

/** D-241. The RFP's own executive summary question, when it asks for one: where the proposal's summary comes from, and its page limit. */
export function summaryQuestion(db: Db, rfp_id: string): { requirement_id: string; label: string | null; page_limit: number | null } | null {
  const fix = labelFixer(db, rfp_id);
  const q = inDocumentOrder(db, rfp_id).find((r) => r.kind === "question" && summaryKind(r) === "executive_summary");
  return q ? { requirement_id: q.requirement_id, label: fix(q.source_label), page_limit: q.page_limit } : null;
}

/** D-414. The RFP's own cover letter question, when it asks for one: D-127 drafts that letter as its answer, so Signet does not write the proposal's letter too. */
export function letterQuestion(db: Db, rfp_id: string): { requirement_id: string; label: string | null } | null {
  const fix = labelFixer(db, rfp_id);
  const q = inDocumentOrder(db, rfp_id).find((r) => r.kind === "question" && summaryKind(r) === "cover_letter");
  return q ? { requirement_id: q.requirement_id, label: fix(q.source_label) } : null;
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const PAGES = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b(?:\s*\(\d{1,2}\))?[\s-]*(?:single-sided\s+|typed\s+)?pages?\b/i;

/** D-265. A page limit the words give the executive summary: "not to exceed two (2) pages", "a one-page executive summary". */
export function summaryPagesIn(text: string): number | null {
  const at = text.search(/\b(executive|management) summary\b/i);
  if (at < 0) return null;
  // Only near the words, so a page count about another part of the bid isn't read as the summary's.
  // Else a later sentence about "the summary" that gives one: "The summary should be … no more than two pages".
  const m = PAGES.exec(text.slice(Math.max(0, at - 60), at + 160)) ?? (text.slice(at).match(/[^.!?]*\bsummary\b[^.!?]*[.!?]?/gi) ?? []).map((s) => PAGES.exec(s)).find(Boolean);
  if (!m) return null;
  const n = NUMBER_WORDS[m[1].toLowerCase()] ?? Number(m[1]);
  return n >= 1 && n <= SUMMARY_MAX_PAGES ? n : null;
}

/**
 * D-265. The executive summary's page limit as Signet reads it from the RFP, for a person to confirm:
 * the summary question's own limit, else a requirement or instruction that gives the summary one.
 */
export function summaryRead(db: Db, rfp_id: string): { pages: number; requirement_id: string; label: string | null } | null {
  const fix = labelFixer(db, rfp_id);
  const rows = inDocumentOrder(db, rfp_id).filter((r) => !isHeading(r));
  const asks = rows.find((r) => r.kind === "question" && summaryKind(r) === "executive_summary");
  const ordered = asks ? [asks, ...rows.filter((r) => r !== asks)] : rows;
  for (const r of ordered) {
    if (!namesSummary(r)) continue;
    const pages = (r === asks && r.page_limit ? Math.round(r.page_limit) : null) ?? summaryPagesIn(r.requirement_text);
    if (pages) return { pages, requirement_id: r.requirement_id, label: fix(r.source_label) };
  }
  return null;
}

type Contact = { name: string; title: string; email: string; phone: string };

/**
 * D-242. The letter's TSI contact. Nikki's ask: the CRM record's deal owner (the salesperson the buyer
 * deals with), with their title, email and phone from People. A deal owner People doesn't have
 * still gives the name. No deal owner in the CRM: the RFP lead, as before.
 */
export function tsiContact(db: Db, rfp: Pick<Rfp, "rfp_id" | "rfp_lead_id">): Contact {
  const of = (p: { name: string; title: string | null; email: string | null; phone: string | null }): Contact => ({ name: p.name, title: p.title ?? "", email: p.email ?? "", phone: p.phone ?? "" });
  const owner = crmDealOwner(db, rfp.rfp_id);
  if (owner) {
    const roster = db.select({ person_id: people.person_id, name: people.name, title: people.title, email: people.email, phone: people.phone }).from(people).all();
    const id = personMatcher(roster)(owner);
    const p = id ? roster.find((r) => r.person_id === id) : undefined;
    return p ? of(p) : { name: owner, title: "", email: "", phone: "" };
  }
  const lead = rfp.rfp_lead_id ? db.select().from(people).where(eq(people.person_id, rfp.rfp_lead_id)).get() : undefined;
  return lead ? of(lead) : { name: "", title: "", email: "", phone: "" };
}

/**
 * D-247. The letter's To block: the contact the RFP itself names (read at extraction, or as a
 * person confirmed it), else the CRM record's RFP Contact. "Generic Contact" in the CRM is a
 * placeholder, never a name, so the block stays empty for a person to fill.
 */
export function buyerContact(db: Db, rfp_id: string): { name: string; title: string; address: string; city: string } {
  const read = (name: string) => foundField(db, rfp_id, name) ?? "";
  const named = read("buyer_contact_name");
  if (named) return { name: named, title: read("buyer_contact_title"), address: read("buyer_address"), city: read("buyer_city") };
  const crm = crmBuyerContact(db, rfp_id);
  return { name: crm ?? "", title: "", address: read("buyer_address"), city: read("buyer_city") };
}

/** The fields as the app would fill them, for one template. D-414: `clauses`, what a person typed before the one letter body. */
function defaultFields(db: Db, rfp: Rfp, template: TemplateId, clauses: { outcome?: string; goal?: string } = {}): ProposalFields {
  const contact = tsiContact(db, rfp);
  const buyer = buyerContact(db, rfp.rfp_id);
  const t = TEMPLATES[template];
  return {
    response_title: "",
    client: rfp.issuer_name,
    rfp_number: rfpNumber(rfp.solicitation_number),
    rfp_title: proposalTitle(rfp.rfp_name, [rfp.issuer_name, rfp.client_short_name]),
    submitted_on: proposalDate(rfp.submission_deadline, rfp.submission_timezone),
    buyer_name: buyer.name,
    buyer_title: buyer.title,
    buyer_org: rfp.issuer_name,
    buyer_address: buyer.address,
    buyer_city: buyer.city,
    salutation: buyer.name ? "" : NO_PERSON_SALUTATION,
    outcome: "",
    goal: "",
    letter_body: startLetter({ template, title: proposalTitle(rfp.rfp_name, [rfp.issuer_name, rfp.client_short_name]), word: solicitationWord(rfp.rfx_type), client: rfp.issuer_name, outcome: clauses.outcome ?? "", goal: clauses.goal ?? "" }),
    contact_name: contact.name,
    contact_title: contact.title,
    contact_email: contact.email,
    contact_phone: contact.phone,
    lead: "",
    summary: summaryAnswer(db, rfp.rfp_id),
    closing_line: "",
    closing_headline: "",
    signer_name: t.signer.name,
    signer_title: t.signer.title,
  };
}

const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (list as readonly unknown[]).includes(v) ? (v as T) : undefined;

/** A saved event's choices, kept to what is allowed. */
export function cleanChoices(raw: unknown): SavedChoices {
  const m = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const f = (m.fields && typeof m.fields === "object" ? m.fields : {}) as Record<string, unknown>;
  const fields: Partial<Record<FieldKey, string>> = {};
  for (const k of FIELD_KEYS) if (typeof f[k] === "string") fields[k] = (f[k] as string).slice(0, FIELD_LIMIT(k));
  return {
    template: oneOf(TEMPLATE_IDS, m.template),
    cover: oneOf(COVERS, m.cover),
    lockup: oneOf(LOCKUPS, m.lockup),
    answers: oneOf(ANSWER_SOURCES, m.answers),
    fields,
    ...(cleanSummary(m.summary) ? { summary: cleanSummary(m.summary) } : {}),
  };
}

function cleanSummary(raw: unknown): SummaryChoice | undefined {
  const m = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null;
  if (!m || typeof m.on !== "boolean") return undefined;
  const pages = typeof m.pages === "number" && Number.isInteger(m.pages) && m.pages >= 1 && m.pages <= SUMMARY_MAX_PAGES ? m.pages : null;
  return { on: m.on, pages };
}

const savedChoices = (db: Db, rfp_id: string): SavedChoices => cleanChoices(lastEvent(db, rfp_id, "proposal.settings_saved")?.metadata.choices);

/** Defaults, then what a person changed. */
export function proposalSettings(db: Db, rfp_id: string): { settings: ProposalSettings; defaults: ProposalSettings } {
  const rfp = rfpOf(db, rfp_id);
  const saved = savedChoices(db, rfp_id);
  const template = saved.template ?? defaultTemplate(rfp);
  const defaults: ProposalSettings = {
    template,
    cover: "editorial",
    lockup: TEMPLATES[template].lockups ? defaultLockup(rfp.line_of_business) : "tsi",
    answers: defaultAnswers(rfp.lifecycle_state),
    fields: defaultFields(db, rfp, template),
  };
  const fields = { ...defaults.fields, ...saved.fields };
  // D-414: the body starts as the letter printed before, with the cover's title and the clauses a
  // person typed; an emptied box prints that start again.
  if (!saved.fields?.letter_body?.trim()) fields.letter_body = startLetter({ template, title: fields.rfp_title, word: solicitationWord(rfp.rfx_type), client: fields.client, outcome: fields.outcome, goal: fields.goal });
  // A signer from another brand's template doesn't sign this one.
  if (!signersFor(template).some((s) => s.name === fields.signer_name)) {
    fields.signer_name = defaults.fields.signer_name;
    fields.signer_title = defaults.fields.signer_title;
  }
  return {
    defaults,
    settings: {
      template,
      cover: saved.cover ?? defaults.cover,
      lockup: TEMPLATES[template].lockups ? (saved.lockup ?? defaults.lockup) : "tsi",
      answers: saved.answers ?? defaults.answers,
      fields,
      ...(saved.summary ? { summary: saved.summary } : {}),
    },
  };
}

/** D-265. The summary as the file takes it: a person's word, else on with the limit Signet read. */
export const summaryOf = (settings: Pick<ProposalSettings, "summary">, read: { pages: number } | null): SummaryChoice => settings.summary ?? { on: true, pages: read?.pages ?? null };

/** D-265. Who last said whether the proposal has a summary, and when; null while it is Signet's suggestion. */
export function summarySaidBy(db: Db, rfp_id: string): { actor_id: string; at: string } | null {
  const rows = db
    .select({ actor_id: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "proposal.settings_saved")))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const said = rows.find((e) => {
    const changed = (e.metadata as { changed?: unknown } | null)?.changed;
    return Array.isArray(changed) && changed.includes(SUMMARY_CHOICE);
  });
  return said ? { actor_id: said.actor_id, at: said.at } : null;
}

/** Keeps a person's choices: only those that differ from the defaults. */
export function saveProposalSettings(db: Db, input: { rfp_id: string; actor_id: string; choices: SavedChoices }): { ok: boolean; message: string } {
  const rfp = rfpOf(db, input.rfp_id);
  if (!proposalOpen(rfp.lifecycle_state)) return { ok: false, message: proposalClosed(rfp.lifecycle_state) };
  const choices = cleanChoices(input.choices);
  const template = choices.template ?? defaultTemplate(rfp);
  const base: ProposalSettings = {
    template: defaultTemplate(rfp),
    cover: "editorial",
    lockup: TEMPLATES[template].lockups ? defaultLockup(rfp.line_of_business) : "tsi",
    answers: defaultAnswers(rfp.lifecycle_state),
    fields: defaultFields(db, rfp, template),
  };
  // D-414: the body a person sees on the page is its start from the details as saved, so an untouched box is not saved as theirs.
  const before = savedChoices(db, input.rfp_id).fields ?? {};
  const was = { ...base.fields, ...before };
  const startFor = (t: TemplateId) => startLetter({ template: t, title: was.rfp_title, word: solicitationWord(rfp.rfx_type), client: was.client, outcome: was.outcome, goal: was.goal });
  if (!before.letter_body?.trim()) base.fields.letter_body = startFor(template);
  // The start of the template this save leaves is untouched too: switching template never saves the old one's words as a person's.
  const leaving = savedChoices(db, input.rfp_id).template ?? defaultTemplate(rfp);
  const untouchedStart = (v: string) => !before.letter_body?.trim() && v.trim() === startFor(leaving).trim();
  // Signet's draft named the template this save leaves: on a switch it is cleared, so the new template's start prints and Signet drafts again.
  const dropDraft = (v: string) => !!choices.template && choices.template !== leaving && !!before.letter_body?.trim() && v.trim() === before.letter_body.trim() && letterWriter(db, input.rfp_id)?.by === "signet";
  const fields: Partial<Record<FieldKey, string>> = {};
  for (const k of FIELD_KEYS) {
    const v = choices.fields?.[k];
    if (k === "letter_body" && v !== undefined && untouchedStart(v)) continue;
    if (k === "letter_body" && v !== undefined && dropDraft(v)) {
      fields.letter_body = "";
      continue;
    }
    if (v !== undefined && v.trim() !== base.fields[k].trim()) fields[k] = v.trim();
  }
  const kept: SavedChoices = {
    ...(choices.template && choices.template !== base.template ? { template: choices.template } : {}),
    ...(choices.cover && choices.cover !== base.cover ? { cover: choices.cover } : {}),
    ...(choices.lockup && choices.lockup !== base.lockup ? { lockup: choices.lockup } : {}),
    ...(choices.answers && choices.answers !== base.answers ? { answers: choices.answers } : {}),
    fields,
    // D-265: a person's word on the summary is kept even when it matches the suggestion; it is what confirms it.
    ...(choices.summary ? { summary: choices.summary } : {}),
  };
  return recordChoices(db, input.rfp_id, input.actor_id, kept);
}

/** The fields whose words this save changes, against the save before it. */
const fieldsChanged = (before: SavedChoices, kept: SavedChoices) => FIELD_KEYS.filter((k) => (kept.fields?.[k] ?? "").trim() !== (before.fields?.[k] ?? "").trim());

function recordChoices(db: Db, rfp_id: string, actor_id: string, kept: SavedChoices, drafted?: SummaryDraft, draftedLetter?: SummaryDraft): { ok: boolean; message: string } {
  const before = savedChoices(db, rfp_id);
  if (JSON.stringify(cleanChoices(kept)) === JSON.stringify(before)) return { ok: true, message: "Nothing changed." };
  const summaryChanged = JSON.stringify(kept.summary ?? null) !== JSON.stringify(before.summary ?? null);
  recordEvent(db, {
    rfp_id,
    event_type: "proposal.settings_saved",
    actor_id,
    actor_type: drafted || draftedLetter ? "system" : "user",
    correlation_id: `proposal-${rfp_id}`,
    related_object_type: "proposal",
    // The choice is named apart from the summary field's own words, which a person typing them doesn't confirm it.
    // D-414: Signet's letter draft is marked apart from its summary draft, so neither reads as the other's writer.
    metadata: { choices: kept, changed: [...fieldsChanged(before, kept), ...(summaryChanged ? [SUMMARY_CHOICE] : [])], ...(drafted ? { drafted } : {}), ...(draftedLetter ? { drafted_letter: draftedLetter } : {}) },
  });
  return { ok: true, message: "Saved." };
}

/** D-265. What Signet's draft of the summary page rested on. */
export interface SummaryDraft {
  /** The person whose drafting run (or Redraft) it was, and who it was charged to. */
  for: string;
  answers: number;
  ai_run_id: string | null;
}

/** The actor Signet's summary drafts are saved as: never a person, so never a person's word. */
export const SUMMARY_DRAFTER = "draft.proposalSummary";

/**
 * D-265. Signet's draft of the summary page's lead and summary, saved over Signet's last draft or
 * empty words only: once a person has written either, `summaryWriter` says so and this isn't called.
 */
export function saveDraftedSummary(db: Db, input: { rfp_id: string; lead: string; summary: string; drafted: SummaryDraft }): { ok: boolean; message: string } {
  const saved = savedChoices(db, input.rfp_id);
  const fields = { ...saved.fields, lead: input.lead.trim().slice(0, FIELD_LIMIT("lead")), summary: input.summary.trim().slice(0, FIELD_LIMIT("summary")) };
  return recordChoices(db, input.rfp_id, SUMMARY_DRAFTER, { ...saved, fields }, input.drafted);
}

/**
 * D-265. A person read Signet's draft and keeps its words as they stand: from now on they are the
 * person's (`summaryWriter`), so Signet leaves them and the page stops calling them a draft. Only
 * while they are still Signet's; the words themselves don't change.
 */
export function confirmSummaryWords(db: Db, input: { rfp_id: string; actor_id: string }): { ok: boolean; message: string } {
  if (summaryWriter(db, input.rfp_id)?.by !== "signet") return { ok: false, message: "The summary is not Signet's draft now, so there is nothing to confirm." };
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "proposal.settings_saved",
    actor_id: input.actor_id,
    actor_type: "user",
    correlation_id: `proposal-${input.rfp_id}`,
    related_object_type: "proposal",
    metadata: { choices: savedChoices(db, input.rfp_id), changed: ["lead", "summary"], confirmed_words: true },
  });
  return { ok: true, message: "Confirmed. The summary's words are yours now." };
}

/**
 * D-265. Who last wrote the summary page's words: Signet (its draft, which a person hasn't read for
 * them) or a person, from the newest save that changed the lead or the summary. Null while nobody has.
 */
export function summaryWriter(db: Db, rfp_id: string): { by: "signet"; at: string; drafted: SummaryDraft } | { by: "person"; actor_id: string; at: string } | null {
  const rows = db
    .select({ event_id: workflow_events.event_id, actor_id: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "proposal.settings_saved")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  // A save Undo took back, and its reverse, read as never made.
  for (const e of withoutReversed(rows).reverse()) {
    const m = (e.metadata ?? {}) as { changed?: unknown; drafted?: SummaryDraft };
    if (!Array.isArray(m.changed) || !m.changed.some((k) => k === "lead" || k === "summary")) continue;
    return m.drafted ? { by: "signet", at: e.at, drafted: m.drafted } : { by: "person", actor_id: e.actor_id, at: e.at };
  }
  return null;
}

/** D-414. The fields whose words make the letter's body: the body, and the two clauses it replaced. */
const LETTER_FIELDS: readonly string[] = ["letter_body", "outcome", "goal"];

/** D-414. Signet's letter draft: saved as Signet's, for a person to read, never as anyone's typing. */
export const LETTER_DRAFTER = "draft.proposalLetter";

export function saveDraftedLetter(db: Db, input: { rfp_id: string; body: string; drafted: SummaryDraft }): { ok: boolean; message: string } {
  const saved = savedChoices(db, input.rfp_id);
  const fields = { ...saved.fields, letter_body: input.body.trim().slice(0, LETTER_MAX) };
  return recordChoices(db, input.rfp_id, LETTER_DRAFTER, { ...saved, fields }, undefined, input.drafted);
}

/**
 * D-414. Who last wrote the letter's body: Signet's draft, or a person (their save, an accepted Word
 * change, Confirm words). A save of the old clauses counts, so a letter a person finished before
 * the one body stays theirs. Null while nobody has.
 */
export function letterWriter(db: Db, rfp_id: string): { by: "signet"; at: string; drafted: SummaryDraft } | { by: "person"; actor_id: string; at: string } | null {
  const rows = db
    .select({ event_id: workflow_events.event_id, actor_id: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "proposal.settings_saved")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  for (const e of withoutReversed(rows).reverse()) {
    const m = (e.metadata ?? {}) as { changed?: unknown; drafted_letter?: SummaryDraft };
    if (!Array.isArray(m.changed) || !m.changed.some((k) => LETTER_FIELDS.includes(k))) continue;
    return m.drafted_letter ? { by: "signet", at: e.at, drafted: m.drafted_letter } : { by: "person", actor_id: e.actor_id, at: e.at };
  }
  return null;
}

/** D-414. A person's words hold the letter: the newest to write it was a person, and what they left is not empty. Cleared, it is Signet's to draft. */
export function letterHeld(db: Db, rfp_id: string): boolean {
  if (letterWriter(db, rfp_id)?.by !== "person") return false;
  const f = savedChoices(db, rfp_id).fields ?? {};
  if (f.letter_body !== undefined) return !!f.letter_body.trim();
  return !!(f.outcome?.trim() || f.goal?.trim());
}

/** D-414. A person read Signet's letter and keeps its words as they stand: from now on they are the person's. */
export function confirmLetterWords(db: Db, input: { rfp_id: string; actor_id: string }): { ok: boolean; message: string } {
  if (letterWriter(db, input.rfp_id)?.by !== "signet") return { ok: false, message: "The letter is not Signet's draft now, so there is nothing to confirm." };
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "proposal.settings_saved",
    actor_id: input.actor_id,
    actor_type: "user",
    correlation_id: `proposal-${input.rfp_id}`,
    related_object_type: "proposal",
    metadata: { choices: savedChoices(db, input.rfp_id), changed: ["letter_body"], confirmed_words: true },
  });
  return { ok: true, message: "Confirmed. The letter's words are yours now." };
}

/**
 * D-265. Whether the proposal has an executive summary, and its page limit, said at any stage: Triage ›
 * Fields shows it before the proposal opens. Every other choice stays as it was saved.
 */
export function saveSummaryChoice(db: Db, input: { rfp_id: string; actor_id: string; summary: SummaryChoice }): { ok: boolean; message: string } {
  rfpOf(db, input.rfp_id);
  const summary = cleanSummary(input.summary);
  if (!summary) return { ok: false, message: "Say yes or no." };
  return recordChoices(db, input.rfp_id, input.actor_id, { ...savedChoices(db, input.rfp_id), summary });
}

/** The response in the RFP's order: its headings and marked lead-ins (D-221), each once, above the questions under them. */
export function proposalBody(db: Db, rfp_id: string, answers: AnswerSource): BodyItem[] {
  const rows = inDocumentOrder(db, rfp_id);
  const latest = latestResponses(db, rfp_id);
  const fix = labelFixer(db, rfp_id);
  const printed = printedLabels(db, rfp_id);
  // D-261: a heading that doesn't print is left out, and one inside the response only takes a TSI Heading.
  const { paths, levels, inside } = printedOutline(rows, printOf(headingPrints(db, rfp_id, { rows })));
  const bullets = bulletRows(db, rows);
  // D-452: a row a person joined prints line by line, as the RFP laid the rows out.
  const joined = joinedRows(db, rfp_id);
  const written = new Set<string>();
  const leads = leadIns(rows, fix);
  const leadsWritten = new Set<string>();
  const body: BodyItem[] = [];
  // D-250: a question a person sent somewhere other than Word isn't in it, nor a heading with nothing left under it.
  const places = destinations(db, rfp_id);
  // D-298: the compliance matrix goes after everything under the heading the team chose, or at the end.
  const matrix = printedMatrix(db, rfp_id);
  // The chosen heading's section ends at the first heading outside it, as the outline nests it ("3" holds "3.1" at one level).
  const under = matrix ? headingPaths(rows) : null;
  let inChosen = false;
  let placed = false;
  let matrixLevel = 1;
  const placeMatrix = () => {
    placed = true;
    // With every row left out there is nothing to show the buyer: no heading over an empty table.
    if (matrix?.rows.length) body.push({ kind: "matrix", level: matrixLevel, rows: matrix.rows });
  };
  for (const q of rows) {
    if (matrix && !placed && isHeading(q)) {
      if (q.requirement_id === matrix.after_requirement_id) {
        inChosen = true;
        matrixLevel = levels.get(q.requirement_id) ?? levelOf(q);
      } else if (inChosen && !under?.get(q.requirement_id)?.some((h) => h.requirement_id === matrix.after_requirement_id)) placeMatrix();
    }
    if (isHeading(q) || q.kind !== "question") continue;
    const form = pointsToForm(places.get(q.requirement_id));
    if (!form && leavesWord(places.get(q.requirement_id))) continue;
    for (const h of headingsToWrite(paths.get(q.requirement_id) ?? [], written)) body.push({ kind: "heading", id: h.requirement_id, level: levels.get(h.requirement_id) ?? levelOf(h), text: printedHeading(h, printed), ...(inside.has(h.requirement_id) ? { inside: inside.get(h.requirement_id) } : {}) });
    const lead = leadInToWrite(leads, q.requirement_id, leadsWritten);
    if (lead) body.push({ kind: "lead_in", label: lead.label, text: printable(lead.text) });
    // D-426: a question a person sent to the buyer's form keeps its place, with a pointer and no answer box.
    if (form) {
      body.push({ kind: "form", id: q.requirement_id, label: printed(q), text: questionWords(q), line: FORM_LINE, ...(bullets.has(q.requirement_id) ? { bullet: true } : {}), ...(joined.has(q.requirement_id) ? { joined: true } : {}), ...(q.question_print === false ? { answer_only: true } : {}) });
      continue;
    }
    const found = latest.get(q.requirement_id);
    const answer = found && (answers === "latest" || isApprovedStatus(found.status)) ? found : undefined;
    const label = fix(q.source_label);
    body.push({
      kind: "question",
      id: q.requirement_id,
      // "A." as the RFP prints it, before the question's words (Nikki, RIHCA 2026-10-21).
      label: printed(q),
      text: questionWords(q),
      ...(bullets.has(q.requirement_id) ? { bullet: true } : {}),
      ...(joined.has(q.requirement_id) ? { joined: true } : {}),
      // D-342: a writer left the question's words out, so only its answer prints, in its place.
      ...(q.question_print === false ? { answer_only: true } : {}),
      answer: {
        tag: formatTag({ target_type: "response_item", target_id: q.requirement_id, version: answer?.version ?? 0, mode: "s" }),
        alias: `Answer ${label ?? `#${q.ordinal + 1}`}`,
        text: answer ? textForMode(answer.response_text, "s") : "",
      },
    });
  }
  if (matrix && !placed) placeMatrix();
  return body;
}

/** The questions the RFP set as a bulleted item (a typed "•" or a Word bullet list), by their first passage. */
function bulletRows(db: Db, rows: Array<{ requirement_id: string; kind: string; passage_ids: string[] }>): Set<string> {
  const first = new Map(rows.filter((r) => r.kind === "question" && r.passage_ids.length).map((r) => [r.passage_ids[0], r.requirement_id] as const));
  const out = new Set<string>();
  const ids = [...first.keys()];
  for (let i = 0; i < ids.length; i += 500) {
    for (const p of db.select({ passage_id: document_passages.passage_id, style: document_passages.style }).from(document_passages).where(inArray(document_passages.passage_id, ids.slice(i, i + 500))).all()) {
      if (p.style.bullet || (p.style.list && !p.style.list.ordered)) out.add(first.get(p.passage_id)!);
    }
  }
  return out;
}

/**
 * Exhibits TSI provides with the bid (D-150), one appendix each. D-419: every buyer's exhibit and every
 * separate file, in the RFP's order and under the name the .zip uses. A separate file without its file
 * yet says it is still to be sent, so the proposal never says a file went that did not.
 */
function proposalAppendices(db: Db, rfp_id: string): ProposalAppendix[] {
  return appendixLines(db, rfp_id).map((l) => ({
    title: l.title,
    separate: l.place === "appendix" ? null : l.file_name ? `Sent as a separate file: ${l.file_name}` : "To be sent as a separate file.",
  }));
}

function proposalInput(db: Db, rfp_id: string, settings: ProposalSettings): ProposalInput {
  const lockup = TEMPLATES[settings.template].lockups ? settings.lockup : "tsi";
  return {
    // D-265: the summary page stays unless a person said no.
    ...(settings.summary?.on === false ? { no_summary: true } : {}),
    template: settings.template,
    cover: settings.cover,
    lockup,
    lockupPng: lockup === "tsi" ? undefined : fs.readFileSync(lockupPath(lockup)),
    fields: settings.fields,
    body: proposalBody(db, rfp_id, settings.answers),
    appendices: proposalAppendices(db, rfp_id),
  };
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

export interface BuiltProposal {
  buffer: Buffer;
  file_name: string;
  unfilled: string[];
  questions: number;
  answered: number;
  appendices: number;
  /** Taken before the proposal opened (D-225). */
  draft: boolean;
  /** D-417: the cover the file has, so the checklist knows whether it shows the client's logo. */
  cover: Cover;
}

/** The filled template for one RFP, as it stands. Before the proposal opens it is marked as a draft (D-225). */
export async function buildProposal(db: Db, rfp_id: string): Promise<BuiltProposal> {
  const rfp = rfpOf(db, rfp_id);
  const { settings } = proposalSettings(db, rfp_id);
  const draft = !proposalOpen(rfp.lifecycle_state);
  const base = proposalInput(db, rfp_id, settings);
  // D-233: the pictures its answers show go into the file at their spots.
  const shown = base.body.flatMap((b) => (b.kind === "question" ? figureIds(b.answer.text) : []));
  // After its first mention the client goes by the short name a person set in the RFP's details (D-219).
  // D-277: the lines a person writes go in tagged controls, so an edited copy brings them back.
  const input = { ...base, rfp_id, client_short: rfp.client_short_name ?? undefined, rfx_type: rfp.rfx_type, figures: figureFiles(db, rfp_id, [...new Set(shown)]), ...(draft ? { draft: EARLY_DRAFT_NOTE } : {}) };
  const { buffer, unfilled } = await fillProposal(fs.readFileSync(templatePath(settings.template)), input);
  const questions = input.body.filter((b) => b.kind === "question");
  const name = rfp.solicitation_number ? `RFP ${rfpNumber(rfp.solicitation_number)}` : rfp.rfp_name;
  return {
    buffer,
    file_name: `${safeName(settings.fields.client || rfp.issuer_name)} - ${safeName(name)} - proposal${draft ? " DRAFT" : ""}.docx`,
    unfilled,
    questions: questions.length,
    answered: questions.filter((q) => q.kind === "question" && q.answer.text.trim()).length,
    appendices: input.appendices.length,
    draft,
    cover: settings.cover,
  };
}

/** Records a download once per distinct file (S-04): the same choices and answers again record nothing. */
export function recordProposalDownload(db: Db, rfp_id: string, actor_id: string, built: BuiltProposal): void {
  const key = exportKey([built.buffer.length.toString(), built.file_name, ...[...latestResponses(db, rfp_id)].map(([id, r]) => `${id}:${r.version}`).sort(), JSON.stringify(savedChoices(db, rfp_id))]);
  if (lastEvent(db, rfp_id, "proposal.downloaded")?.metadata.key === key) return;
  recordEvent(db, {
    rfp_id,
    event_type: "proposal.downloaded",
    actor_id,
    actor_type: "user",
    correlation_id: `proposal-${rfp_id}`,
    related_object_type: "proposal",
    metadata: { file_name: built.file_name, questions: built.questions, answered: built.answered, appendices: built.appendices, unfilled: built.unfilled, cover: built.cover, key, ...(built.draft ? { draft: true } : {}) },
  });
}

/**
 * Words a person reads for each placeholder still in the document. The keys are the template's
 * own brackets; the field is where on the page it is filled.
 */
export function placeholderField(placeholder: string): { field: FieldKey | null; label: string } {
  const p = placeholder.toLowerCase();
  const table: Array<[RegExp, FieldKey | null, string]> = [
    [/^\[response title\]$/, "response_title", "Cover title"],
    [/^\[client( \/ prospect)? name\]$/, "client", "Client name"],
    [/^\[rfp( \/ solicitation)? title\]$/, "rfp_title", "RFP title"],
    [/^\[00000\]$/, "rfp_number", "RFP number"],
    [/^\[month dd, yyyy\]$/, "submitted_on", "Date on the cover and letter"],
    [/^\[contact name\]$/, "buyer_name", "Buyer's contact name (letter)"],
    [/^\[organization name\]$/, "buyer_org", "Buyer's organization (letter)"],
    [/^\[mr\.\/ms\. last name\]$/, "salutation", "Dear … (letter)"],
    [/^\[state the core outcome/, "letter_body", "Letter: what the client is buying"],
    [/^\[reference the client/, "letter_body", "Letter: the client's goal"],
    [/^\[(authorized contact name|title)\]$/, "contact_name", "TSI contact (letter and closing page)"],
    [/^\[(email|phone|email \| phone)\]$/, "contact_email", "TSI contact email"],
    [/^\[one or two sentences/, "lead", "Lead sentence (executive summary)"],
    [/^\[replace this section/, "summary", "Executive summary (the template's guidance)"],
    [/^\[one closing line/, "closing_line", "Closing line"],
    [/^\[closing headline\]$/, "closing_headline", "Closing headline"],
    [/^\[(metric|add a uas proof point)\]$/, null, "UAS third proof point (in the template itself)"],
    [/^\[appendix content/, null, "Each appendix's content: add the exhibit in Word"],
  ];
  const hit = table.find(([re]) => re.test(p));
  return hit ? { field: hit[1], label: hit[2] } : { field: null, label: placeholder };
}

/** D-277. The client as the file names it after its first mention: the short name a person set, else the client. */
const shortOf = (rfp: Rfp, fields: ProposalFields) => rfp.client_short_name?.trim() || fields.client.trim();

/** D-277. The words the file prints for a line now. */
export function printedNow(db: Db, rfp_id: string, field: WordField): string {
  const rfp = rfpOf(db, rfp_id);
  const { settings } = proposalSettings(db, rfp_id);
  return printedWords(field, settings.fields[field], shortOf(rfp, settings.fields));
}

/**
 * D-277. The words the letter prints before a clause line, so its row on Changes from Word reads as
 * the sentence does: "TSI Canada will …", "RIHCA is working to …". Other lines stand alone.
 */
export function lineLeadIn(db: Db, rfp_id: string, field: WordField): string | null {
  if (field !== "outcome" && field !== "goal") return null;
  const { settings } = proposalSettings(db, rfp_id);
  if (field === "outcome") return `${TEMPLATES[settings.template].brand} will`;
  const short = shortOf(rfpOf(db, rfp_id), settings.fields);
  return short ? `${short} is working to` : "The client is working to";
}

/**
 * D-277. Where a line stands: the sequence of the newest save that changed its words (0 while
 * nobody has). A change from Word is read against it, so a save meanwhile asks for a fresh read.
 */
export function fieldMark(db: Db, rfp_id: string, field: WordField): number {
  const rows = db
    .select({ event_id: workflow_events.event_id, sequence: workflow_events.sequence, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "proposal.settings_saved")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const changed = rows.filter((e) => {
    const c = (e.metadata as { changed?: unknown } | null)?.changed;
    return Array.isArray(c) && c.includes(field);
  });
  return changed.at(-1)?.sequence ?? 0;
}

/**
 * D-277. The words a downloaded copy printed for a line, found by the fingerprint its control
 * carries: what the line says now, else what each earlier save made it say, newest first. Null when
 * none match (a default that moved since), and the change is read against today's words.
 */
function printedThen(db: Db, rfp: Rfp, field: WordField, hash: string): string | null {
  const { settings, defaults } = proposalSettings(db, rfp.rfp_id);
  const short = shortOf(rfp, settings.fields);
  const now = printedWords(field, settings.fields[field], short);
  if (wordsHash(now) === hash) return now;
  const saves = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp.rfp_id), eq(workflow_events.event_type, "proposal.settings_saved")))
    .orderBy(desc(workflow_events.sequence))
    .all();
  for (const e of [...saves, { metadata: {} }]) {
    const saved = cleanChoices((e.metadata as { choices?: unknown } | null)?.choices).fields?.[field];
    const words = printedWords(field, saved ?? defaults.fields[field], short);
    if (wordsHash(words) === hash) return words;
  }
  return null;
}

/**
 * D-277. A line from an edited copy: null when its words are the ones the copy printed, else the
 * change to propose. `same` is the upload's own test of the same words (lists, blank lines).
 */
export function lineFromWord(
  db: Db,
  tag: FieldTag,
  uploaded: string,
  same: (uploaded: string, base: string) => boolean,
): { target_id: string; base_text: string; base_version: number; current_version: number; proposed_text: string } | null {
  if (!isWordField(tag.field)) return null;
  const field = tag.field;
  const words = normalizeText(uploaded);
  if (wordsHash(words) === tag.hash) return null;
  const rfp = rfpOf(db, tag.rfp_id);
  const base = printedThen(db, rfp, field, tag.hash) ?? printedNow(db, tag.rfp_id, field);
  if (same(words, normalizeText(base))) return null;
  const mark = fieldMark(db, tag.rfp_id, field);
  return { target_id: fieldTarget(tag.rfp_id, field), base_text: base, base_version: mark, current_version: mark, proposed_text: words };
}

/**
 * D-277. A person accepted a line's words from Word: saved as theirs, as if typed on Draft ›
 * Proposal, so the summary's words are a person's from then on (`summaryWriter`). `seen` is the mark
 * the person read the change against; a save since then asks for a fresh read.
 */
export function acceptLineWords(
  db: Db,
  input: { rfp_id: string; field: WordField; words: string; actor_id: string; seen?: number },
): { ok: true; already: boolean } | { ok: false; message: string; code?: "moved_on" } {
  const rfp = rfpOf(db, input.rfp_id);
  if (!proposalOpen(rfp.lifecycle_state)) return { ok: false, message: proposalClosed(rfp.lifecycle_state) };
  if (input.seen !== undefined && fieldMark(db, input.rfp_id, input.field) > input.seen)
    return { ok: false, message: `${WORD_FIELD_LABEL[input.field]} changed since you opened this. Read it again before accepting.`, code: "moved_on" };
  if (normalizeText(printedNow(db, input.rfp_id, input.field)) === normalizeText(input.words)) return { ok: true, already: true };
  const saved = savedChoices(db, input.rfp_id);
  // D-414: an older copy's clause, once the letter has its own body, no longer prints; a person puts it in the Letter box.
  if ((input.field === "outcome" || input.field === "goal") && saved.fields?.letter_body?.trim())
    return { ok: false, message: "The letter is one Letter box now, so this older clause would not print. Copy the words into the Letter box on Draft › Proposal, or reject this change." };
  const words = input.words.trim().slice(0, FIELD_LIMIT(input.field));
  const r = recordChoices(db, input.rfp_id, input.actor_id, { ...saved, fields: { ...saved.fields, [input.field]: words } });
  return r.ok ? { ok: true, already: false } : { ok: false, message: r.message };
}

/**
 * D-277. Whether a paragraph outside the boxes is the branded file's own: its words as a fresh fill
 * prints them, every control (answers and lines) left out, compared without spacing. An edited
 * copy's review lists only the paragraphs a person changed or typed, not the cover and the letter.
 */
export async function proposalWords(db: Db, rfp_id: string): Promise<(text: string) => boolean> {
  const { buffer } = await buildProposal(db, rfp_id);
  const xml = (await (await JSZip.loadAsync(buffer)).file("word/document.xml")?.async("string")) ?? "";
  const outside = xml.replace(/<w:sdt>(?:(?!<\/w:sdt>)[\s\S])*?<\/w:sdt>/g, "");
  const key = (t: string) => t.replace(/\s+/g, "");
  const own = new Set((outside.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).map((p) => key(textOfXml(p))).filter(Boolean));
  return (text) => own.has(key(text));
}

const textOfXml = (xml: string) =>
  [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")).join("");
