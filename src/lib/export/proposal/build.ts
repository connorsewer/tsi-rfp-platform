import fs from "node:fs";
import { figureFiles } from "@/lib/exhibits/figure-files";
import { figureIds } from "@/lib/exhibits/figures";
import { and, eq, inArray } from "drizzle-orm";
import { stageOfState } from "@/lib/rfp/stages";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { document_passages, people, required_artifacts, rfp_opportunities } from "@/lib/domain/schema";
import { summaryKind } from "@/lib/draft/summary";
import { headingsToWrite, headingWords, inDocumentOrder, isHeading, levelOf, printedOutline } from "@/lib/extract/outline";
import { headingPrints, printOf } from "@/lib/extract/heading-print";
import { destinations, leavesWord } from "@/lib/extract/destinations";
import { uploadedExhibits } from "@/lib/exhibits/exhibit-place";
import { labelFixer, printedLabels } from "@/lib/rfp/source-label";
import { printable } from "@/lib/text/printable";
import { crmBuyerContact, crmDealOwner } from "@/lib/rfp/crm-tracked";
import { foundField } from "@/lib/decide/kickoff";
import { personMatcher } from "@/lib/rfp/zoho-import";
import { leadIns, leadInToWrite } from "@/lib/write/lead-in";
import { zoneOr } from "@/lib/time/zone";
import { exportKey, lastEvent, recordEvent } from "../paths";
import { formatTag, textForMode } from "../word-tags";
import { fillProposal, type BodyItem, type ProposalFields, type ProposalInput } from "./fill";
import { COVERS, LOCKUPS, TEMPLATE_IDS, TEMPLATES, defaultLockup, defaultTemplate, lockupPath, signersFor, templatePath, type Cover, type Lockup, type TemplateId } from "./templates";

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

export interface ProposalSettings {
  template: TemplateId;
  cover: Cover;
  lockup: Lockup;
  answers: AnswerSource;
  fields: ProposalFields;
}

/** What a person changed, as kept on the event. */
export interface SavedChoices {
  template?: TemplateId;
  cover?: Cover;
  lockup?: Lockup;
  answers?: AnswerSource;
  fields?: Partial<Record<FieldKey, string>>;
}

/** Field limits: long enough for a summary, short enough that a form can't fill the volume. */
const FIELD_LIMIT = (k: FieldKey) => (k === "summary" ? 20_000 : 1_000);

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

/** The fields as the app would fill them, for one template. */
function defaultFields(db: Db, rfp: Rfp, template: TemplateId): ProposalFields {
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
  };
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
    },
  };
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
  const fields: Partial<Record<FieldKey, string>> = {};
  for (const k of FIELD_KEYS) {
    const v = choices.fields?.[k];
    if (v !== undefined && v.trim() !== base.fields[k].trim()) fields[k] = v.trim();
  }
  const kept: SavedChoices = {
    ...(choices.template && choices.template !== base.template ? { template: choices.template } : {}),
    ...(choices.cover && choices.cover !== base.cover ? { cover: choices.cover } : {}),
    ...(choices.lockup && choices.lockup !== base.lockup ? { lockup: choices.lockup } : {}),
    ...(choices.answers && choices.answers !== base.answers ? { answers: choices.answers } : {}),
    fields,
  };
  const before = savedChoices(db, input.rfp_id);
  if (JSON.stringify(cleanChoices(kept)) === JSON.stringify(before)) return { ok: true, message: "Nothing changed." };
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "proposal.settings_saved",
    actor_id: input.actor_id,
    actor_type: "user",
    correlation_id: `proposal-${input.rfp_id}`,
    related_object_type: "proposal",
    metadata: { choices: kept, changed: Object.keys(fields) },
  });
  return { ok: true, message: "Saved." };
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
  const written = new Set<string>();
  const leads = leadIns(rows, fix);
  const leadsWritten = new Set<string>();
  const body: BodyItem[] = [];
  // D-250: a question a person sent somewhere other than Word isn't in it, nor a heading with nothing left under it.
  const places = destinations(db, rfp_id);
  for (const q of rows) {
    if (isHeading(q) || q.kind !== "question") continue;
    if (leavesWord(places.get(q.requirement_id))) continue;
    for (const h of headingsToWrite(paths.get(q.requirement_id) ?? [], written)) body.push({ kind: "heading", level: levels.get(h.requirement_id) ?? levelOf(h), text: headingWords(h, printed), ...(inside.has(h.requirement_id) ? { inside: inside.get(h.requirement_id) } : {}) });
    const lead = leadInToWrite(leads, q.requirement_id, leadsWritten);
    if (lead) body.push({ kind: "lead_in", label: lead.label, text: printable(lead.text) });
    const found = latest.get(q.requirement_id);
    const answer = found && (answers === "latest" || found.status === "approved" || found.status === "final") ? found : undefined;
    const label = fix(q.source_label);
    body.push({
      kind: "question",
      // "A." as the RFP prints it, before the question's words (Nikki, RIHCA 2026-10-21).
      label: printed(q),
      text: printable(q.requirement_text),
      ...(bullets.has(q.requirement_id) ? { bullet: true } : {}),
      answer: {
        tag: formatTag({ target_type: "response_item", target_id: q.requirement_id, version: answer?.version ?? 0, mode: "s" }),
        alias: `Answer ${label ?? `#${q.ordinal + 1}`}`,
        text: answer ? textForMode(answer.response_text, "s") : "",
      },
    });
  }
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

/** Exhibits TSI provides with the bid (D-150), one appendix each, in the order they were found; D-250: not one we upload separately. */
function proposalAppendices(db: Db, rfp_id: string): string[] {
  const uploaded = uploadedExhibits(db, rfp_id);
  return db
    .select()
    .from(required_artifacts)
    .where(and(eq(required_artifacts.rfp_id, rfp_id), inArray(required_artifacts.kind, ["document"])))
    .all()
    .filter((a) => !a.merged_into && (a.timing === null || a.timing === "with_bid") && !uploaded.has(a.required_artifact_id))
    .map((a) => a.name.trim())
    .filter(Boolean);
}

function proposalInput(db: Db, rfp_id: string, settings: ProposalSettings): ProposalInput {
  const lockup = TEMPLATES[settings.template].lockups ? settings.lockup : "tsi";
  return {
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
  const input = { ...base, client_short: rfp.client_short_name ?? undefined, rfx_type: rfp.rfx_type, figures: figureFiles(db, rfp_id, [...new Set(shown)]), ...(draft ? { draft: EARLY_DRAFT_NOTE } : {}) };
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
    metadata: { file_name: built.file_name, questions: built.questions, answered: built.answered, appendices: built.appendices, unfilled: built.unfilled, key, ...(built.draft ? { draft: true } : {}) },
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
    [/^\[state the core outcome/, "outcome", "What the client is buying (letter)"],
    [/^\[reference the client/, "goal", "The client's goal (letter)"],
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
