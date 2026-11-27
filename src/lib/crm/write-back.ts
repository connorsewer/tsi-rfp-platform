import { and, desc, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { typeByRule } from "@/lib/domain/actor-kind";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { bid_decisions, outcome_records, people, rfp_opportunities, submission_receipts, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import { IMPORTED_DECISIONS, ZOHO_IMPORT_ACTOR, zohoInstant, type ZohoRow } from "@/lib/rfp/zoho-import";
import { workedRfpIds } from "@/lib/rfp/worked";
import { CRM_SYNC_ACTOR, type CrmAdapter, type CrmUpdate, type CrmUser } from "./adapter";
import { crmOwnedWrites } from "./write-switch";
import { recordEvent } from "@/lib/domain/events";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { PASS_REASONS } from "@/lib/crm/pass-reasons";
import { momentWords } from "@/lib/format/date";
import { storedInstant } from "@/lib/time/zone";
import { emailKey } from "@/lib/people/email";

/**
 * D-139 phase 2: the app writes its own fields back to the CRM, so nobody copies a stage, a date
 * or an outcome across by hand. It writes only what the app owns:
 *
 * - Status, and only forward: the CRM never moves back a step because the app is behind.
 * - Disposition, from an outcome or a pass a person recorded here, and "Awaiting Response" once
 *   the bid went out. A different outcome already in the CRM is never overwritten (rule 12): it
 *   is held for a person.
 * - Submission Date, from the receipt, where the CRM has none.
 * - The dates the app keeps (release, questions due, answers due, pre-bid, due), only while the
 *   CRM shows the bid still being worked. A bid the CRM shows as submitted or passed keeps the
 *   CRM's dates: they record what happened.
 *
 * Only RFPs worked in the app (the import's own test: files, requirements, a stage or detail set
 * by hand, or a receipt) get their status and dates written; the rest follow the CRM already.
 * An outcome or pass a person recorded is written for any RFP.
 *
 * A field someone changed in the CRM since the app last wrote it is held, not overwritten.
 * A person writes first, from the preview in Settings › CRM; after that each five-minute sync
 * writes what changed. CRM_WRITE=off stops the automatic writes; the button still works.
 *
 * D-249. The rest of what Signet owns, on RFPs worked here, behind their own switch
 * (`crmOwnedWrites`, off until a super admin turns it on): Proposal Lead and RFP Analyst (the
 * person's CRM user, by email), Complexity (from the support tier), First Draft Ready Date (the
 * day the last question got its first draft) and Reason for Pass (from a pass recorded here).
 * Off, the preview lists them as waiting. A value the CRM already holds that differs, and that
 * Signet never wrote, is held for a person rather than overwritten.
 */

export const CRM_WRITE_EVENT = "crm.fields_written" as const;
/** D-308. A write the CRM's Blueprint turned down; the field is held until the CRM's value moves. */
export const CRM_REFUSED_EVENT = "crm.write_refused" as const;
const BLUEPRINT = "RECORD_IN_BLUEPRINT";
const BLUEPRINT_HELD = "The CRM's Blueprint step does not allow this change. Signet will try again when the CRM's value for this field changes";
const DEFAULT_ZONE = "America/New_York";

type Kind = "status" | "disposition" | "date" | "datetime" | "text" | "user";
interface Field {
  api: string;
  label: string;
  kind: Kind;
}

/** Field api names are Zoho's; labels are the export's column heads, which the rows carry. */
const FIELDS = {
  status: { api: "Status_Determining_In_Progress", label: "Status", kind: "status" },
  disposition: { api: "Disposition_Won_Lost", label: "Disposition (Won / Lost)", kind: "disposition" },
  submitted: { api: "Submission_Date", label: "Submission Date", kind: "date" },
  release: { api: "RFx_Release_Date", label: "RFx Release Date", kind: "date" },
  questions: { api: "Questions_Due_Date", label: "Questions Due Date", kind: "datetime" },
  answers: { api: "Responses_to_Questions_Due", label: "Responses to Questions Due", kind: "datetime" },
  pre_bid: { api: "Pre_Bid_Conference", label: "Pre-Bid Conference", kind: "datetime" },
  due: { api: "Due_Date", label: "Due Date", kind: "datetime" },
} as const satisfies Record<string, Field>;

/** D-249. Signet's own fields, written only while their switch is on. */
const OWNED = {
  lead: { api: "Proposal_Lead", label: "Proposal Lead", kind: "user" },
  analyst: { api: "RFP_Analyst", label: "RFP Analyst", kind: "user" },
  complexity: { api: "Complexity_Level_of_Effort", label: "Complexity", kind: "text" },
  first_draft: { api: "First_Draft_Ready_Date", label: "First Draft Ready Date", kind: "date" },
  pass_reason: { api: "Reason_for_Pass", label: "Reason for Pass", kind: "text" },
} as const satisfies Record<string, Field>;

/** D-249. The CRM's Complexity for a support tier: the more hands-on the tier, the higher. */
const TIER_COMPLEXITY: Record<string, string> = { white_glove: "High", standard: "Medium", automated: "Low" };
/** D-249. The CRM's Reason for Pass picklist; a pass recorded here starts its rationale with one. */
const PASS_REASON_SET = new Set<string>(PASS_REASONS);
const PASS_REASON = /^Reason for pass: (.+?)\. /;

/**
 * D-308. Per record, the fields a Blueprint refusal named, with the CRM's value then. Refusals add
 * up across syncs; a later successful write of a field ends its hold.
 */
function blueprintRefused(db: Db): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const e of db
    .select({ event_type: workflow_events.event_type, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(inArray(workflow_events.event_type, [CRM_REFUSED_EVENT, CRM_WRITE_EVENT]))
    .orderBy(workflow_events.sequence)
    .all()) {
    const m = (e.metadata ?? {}) as { zoho_record_id?: string; crm?: Record<string, string>; fields?: Record<string, unknown> };
    if (!m.zoho_record_id) continue;
    const held = out.get(m.zoho_record_id);
    if (e.event_type === CRM_REFUSED_EVENT && m.crm) out.set(m.zoho_record_id, { ...held, ...m.crm });
    else if (held && m.fields) for (const api of Object.keys(m.fields)) delete held[api];
  }
  return out;
}

/** The CRM's Status picklist, in the order a bid moves through it. Pass ends it like Submitted. */
const STATUS_RANK: Record<string, number> = {
  "Determining Whether to Respond": 1,
  "In Progress - Analyst Assigned": 2,
  "In Progress - Draft with Sales": 3,
  "In Progress - Final Review": 4,
  Submitted: 5,
  Pass: 5,
};

/** The CRM Status for an app stage. Null leaves the CRM's alone (a cancelled or withdrawn bid). */
export function crmStatusOf(state: RfpLifecycleState): string | null {
  switch (state) {
    case "package_acquisition":
    case "package_ready":
    case "analysis_in_progress":
    case "decision_package_ready":
    case "decision_pending":
    case "work_started_decision_pending":
      return "Determining Whether to Respond";
    case "pursue_approved":
    case "tier_assigned":
    case "kickoff_pending":
    case "planning":
    case "drafting":
      return "In Progress - Analyst Assigned";
    case "owner_review":
    case "domain_review":
      return "In Progress - Draft with Sales";
    case "final_qa":
    case "submission_ready":
      return "In Progress - Final Review";
    case "submitted":
    case "awaiting_outcome":
    case "won_closed":
    case "lost_closed":
      return "Submitted";
    case "no_pursue_closed":
      return "Pass";
    default:
      return null;
  }
}

const AWAITING = "Awaiting Response from Client/Prospect";
const OUTCOME_WORD: Record<string, string> = { won: "Won", lost: "Lost", cancelled: "Cancelled" };

export interface CrmWriteChange {
  api: string;
  label: string;
  /** What the CRM holds now, as a person reads it. */
  from: string | null;
  /** What the app would write, as a person reads it. */
  to: string;
  value: string;
  /** D-249. The value is a CRM user's id, sent as a lookup. */
  user?: true;
  /** D-249. Why a waiting field won't be written even once its switch is on. */
  note?: string;
  /** D-308. The CRM's raw value now, kept with a Blueprint refusal. */
  crm?: string | null;
}

export interface CrmWriteRow {
  record_id: string;
  rfp_id: string;
  name: string;
  changes: CrmWriteChange[];
  /** Differences the app leaves for a person, with why. */
  held: Array<CrmWriteChange & { reason: string }>;
  /** D-249. Signet's own fields that would go once their switch is on. */
  waiting: CrmWriteChange[];
}

export interface CrmWritePlan {
  rows: CrmWriteRow[];
  counts: { records: number; fields: number; held: number; waiting: number };
  /** D-249. Whether Signet's own fields are written (their switch). */
  owned_on: boolean;
}

interface Linked {
  record_id: string;
  rfp_id: string;
  rfp_name: string;
  lifecycle_state: RfpLifecycleState;
  release_datetime: string | null;
  questions_deadline: string | null;
  q_and_a_release_datetime: string | null;
  pre_bid_datetime: string | null;
  submission_deadline: string | null;
  submission_timezone: string | null;
  /** D-161. The record the RFP itself names; the RFP's field is the one that counts. */
  rfp_record_id: string | null;
  rfp_lead_id: string | null;
  proposal_writer_ids: string[];
  support_tier: string | null;
}

/** The date of an instant where the bid is due, as the CRM's date fields hold it. */
function dateIn(instant: string, zone: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(instant)) return instant;
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Zoho takes a datetime with an offset, not "Z". */
const zohoDatetime = (instant: string) => new Date(instant).toISOString().replace(/\.\d{3}Z$/, "+00:00");

function shown(kind: Kind, value: string | null, zone: string): string | null {
  if (!value) return null;
  if (kind === "date") {
    const d = new Date(`${value}T12:00:00Z`);
    return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  }
  if (kind === "datetime") {
    const d = new Date(value);
    // D-359: the one way a moment is written.
    return Number.isNaN(d.getTime()) ? value : momentWords(d.toISOString(), zone);
  }
  return value;
}

/** Whether the CRM's text and the app's value are the same thing. */
function same(kind: Kind, crm: string | null, value: string, zone: string | null): boolean {
  if (!crm) return false;
  if (kind === "datetime") {
    const theirs = zohoInstant(crm);
    // A CRM cell with only a day is stored as its moment on the RFP's clock (zoho-import.ts): that moment is the same date, not a new one.
    if (theirs && /^\d{4}-\d{2}-\d{2}$/.test(theirs)) return storedInstant(theirs, zone) === storedInstant(value, zone);
    return theirs === new Date(value).toISOString();
  }
  return crm.trim() === value;
}

type DateFields = Pick<Linked, "release_datetime" | "questions_deadline" | "q_and_a_release_datetime" | "pre_bid_datetime" | "submission_deadline" | "submission_timezone">;

/** The app's dates, each as the CRM field it writes, in the form write-back sends. */
function appDates(l: DateFields): Array<[Field, string | null]> {
  const zone = l.submission_timezone || DEFAULT_ZONE;
  // A datetime field needs a time; a bare date the app holds stays out.
  const instant = (v: string | null) => (v && !/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(v).getTime()) ? v : null);
  return [
    [FIELDS.release, l.release_datetime ? dateIn(l.release_datetime, zone) || null : null],
    [FIELDS.questions, instant(l.questions_deadline)],
    [FIELDS.answers, instant(l.q_and_a_release_datetime)],
    [FIELDS.pre_bid, instant(l.pre_bid_datetime)],
    [FIELDS.due, instant(l.submission_deadline)],
  ];
}

/** D-180. The app's dates as a new CRM record takes them: the field, the value sent, and how it reads. */
export function crmDates(l: DateFields): Array<{ api: string; label: string; value: string; shown: string }> {
  const zone = l.submission_timezone || DEFAULT_ZONE;
  return appDates(l)
    .filter((x): x is [Field, string] => Boolean(x[1]))
    .map(([f, v]) => ({ api: f.api, label: f.label, value: f.kind === "datetime" ? zohoDatetime(v) : v, shown: shown(f.kind, v, zone) ?? v }));
}

/**
 * D-148. The dates an RFP and a CRM record disagree on, both set, at the moment they're tied
 * together: field api name -> the app's value then. Write-back holds these for a person while the
 * app's value is still that one; once someone changes it, the app's newer value goes as usual.
 */
export function linkDisagreements(rfp: DateFields, cells: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [f, value] of appDates(rfp)) {
    const crm = cells[f.label]?.trim() || null;
    if (value && crm && !same(f.kind, crm, value, rfp.submission_timezone)) out[f.api] = value;
  }
  return out;
}

/** The disagreements recorded when each record was last tied to an RFP, by record id. */
function disagreedAtLink(db: Db): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const e of db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(eq(workflow_events.event_type, "crm.record_linked"))
    .orderBy(workflow_events.sequence)
    .all()) {
    const m = e.metadata as { zoho_record_id?: string; disagreed?: Record<string, string> } | null;
    if (m?.zoho_record_id) out.set(m.zoho_record_id, m.disagreed ?? {});
  }
  return out;
}

/** What the app wrote last, per record and field: the latest write event for each. */
function lastWritten(db: Db): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const events = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(eq(workflow_events.event_type, CRM_WRITE_EVENT))
    .orderBy(workflow_events.sequence)
    .all();
  for (const e of events) {
    const m = e.metadata as { zoho_record_id?: string; fields?: Record<string, string> } | null;
    if (!m?.zoho_record_id || !m.fields) continue;
    out.set(m.zoho_record_id, { ...(out.get(m.zoho_record_id) ?? {}), ...m.fields });
  }
  return out;
}

/**
 * D-249. The day each RFP's last question got its first draft, where every question has one. A
 * File upload question with its exhibit in place counts as answered without a draft; a removed one doesn't count.
 */
function firstDraftDays(db: Db, ids: string[], zones: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of db.all<{ rfp_id: string; questions: number; drafted: number; last: string | null }>(sql`
    select r.rfp_id as rfp_id,
      count(*) as questions,
      sum(case when f.first is not null or ${SLOT_FILLED} then 1 else 0 end) as drafted,
      max(f.first) as last
    from requirements r
    left join (select requirement_id, min(created_at) as first from response_items group by requirement_id) f on f.requirement_id = r.requirement_id
    where r.kind = 'question' and r.status != ${REMOVED_STATUS} and r.rfp_id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
    group by r.rfp_id`)) {
    if (r.questions > 0 && r.drafted === r.questions && r.last) out.set(r.rfp_id, dateIn(r.last, zones.get(r.rfp_id) ?? DEFAULT_ZONE));
  }
  return out;
}
const SLOT_FILLED = sql.raw(`(r.response_type = 'file_upload' and exists (select 1 from exhibit_ties t join rfp_exhibits e on e.exhibit_id = t.exhibit_id where t.requirement_id = r.requirement_id and t.untied_at is null and e.taken_off_at is null))`);

/** D-249. The CRM's Reason for Pass from the latest pass a person recorded here, when it names one. */
function passReasons(db: Db, ids: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of db
    .select({ rfp_id: bid_decisions.rfp_id, rationale: bid_decisions.rationale })
    .from(bid_decisions)
    .where(and(inArray(bid_decisions.rfp_id, ids), eq(bid_decisions.decision, "no_pursue"), notInArray(bid_decisions.next_action, IMPORTED_DECISIONS)))
    .orderBy(bid_decisions.decided_at)
    .all()) {
    const reason = PASS_REASON.exec(d.rationale)?.[1];
    if (reason && PASS_REASON_SET.has(reason)) out.set(d.rfp_id, reason);
    else out.delete(d.rfp_id);
  }
  return out;
}

/**
 * What writing back would do, from the CRM's records as just read. Read only.
 * Only records linked to an app RFP are considered; a record the app doesn't know stays as it is.
 * D-249: `users` are the CRM's users, for the Proposal Lead and RFP Analyst; without them those two wait.
 */
export function planCrmWriteBack(db: Db, rows: readonly ZohoRow[], opts: { users?: readonly CrmUser[]; owned?: boolean } = {}): CrmWritePlan {
  const ownedOn = opts.owned ?? crmOwnedWrites(db).on;
  const users = opts.users ?? [];
  const fresh = new Map(rows.map((r) => [r.cells["Record Id"] ?? "", r.cells]));
  const linked = db
    .select({
      record_id: zoho_rfp_records.zoho_record_id,
      rfp_id: rfp_opportunities.rfp_id,
      rfp_name: rfp_opportunities.rfp_name,
      lifecycle_state: rfp_opportunities.lifecycle_state,
      release_datetime: rfp_opportunities.release_datetime,
      questions_deadline: rfp_opportunities.questions_deadline,
      q_and_a_release_datetime: rfp_opportunities.q_and_a_release_datetime,
      pre_bid_datetime: rfp_opportunities.pre_bid_datetime,
      submission_deadline: rfp_opportunities.submission_deadline,
      submission_timezone: rfp_opportunities.submission_timezone,
      rfp_record_id: rfp_opportunities.zoho_rfp_record_id,
      rfp_lead_id: rfp_opportunities.rfp_lead_id,
      proposal_writer_ids: rfp_opportunities.proposal_writer_ids,
      support_tier: rfp_opportunities.support_tier,
    })
    .from(zoho_rfp_records)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, zoho_rfp_records.rfp_id))
    .all() as Linked[];
  const ids = linked.map((l) => l.rfp_id);
  if (!ids.length) return { rows: [], counts: { records: 0, fields: 0, held: 0, waiting: 0 }, owned_on: ownedOn };

  // A person's outcome and pass, not the ones the import or sync wrote from the CRM itself.
  const outcomes = new Map<string, string>();
  for (const o of db
    .select({ rfp_id: outcome_records.rfp_id, final_outcome: outcome_records.final_outcome, confirmed_by: outcome_records.confirmed_by })
    .from(outcome_records)
    .where(and(inArray(outcome_records.rfp_id, ids), isNotNull(outcome_records.confirmed_by)))
    .orderBy(outcome_records.confirmed_at)
    .all()) {
    if (o.confirmed_by === ZOHO_IMPORT_ACTOR || o.confirmed_by === CRM_SYNC_ACTOR || !o.final_outcome) continue;
    outcomes.set(o.rfp_id, o.final_outcome);
  }
  const passed = new Set(
    db
      .select({ rfp_id: bid_decisions.rfp_id })
      .from(bid_decisions)
      .where(and(inArray(bid_decisions.rfp_id, ids), eq(bid_decisions.decision, "no_pursue"), notInArray(bid_decisions.next_action, IMPORTED_DECISIONS)))
      .all()
      .map((d) => d.rfp_id),
  );
  const submittedAt = new Map<string, string>();
  for (const r of db
    .select({ rfp_id: submission_receipts.rfp_id, submitted_at: submission_receipts.submitted_at })
    .from(submission_receipts)
    .where(inArray(submission_receipts.rfp_id, ids))
    .orderBy(desc(submission_receipts.submitted_at))
    .all()) {
    if (!submittedAt.has(r.rfp_id)) submittedAt.set(r.rfp_id, r.submitted_at);
  }
  const written = lastWritten(db);
  const refused = blueprintRefused(db);
  const atLink = disagreedAtLink(db);
  const worked = workedRfpIds(db);
  const firstDrafts = firstDraftDays(db, ids, new Map(linked.map((l) => [l.rfp_id, l.submission_timezone || DEFAULT_ZONE])));
  const reasons = passReasons(db, ids);
  const persons = new Map(db.select({ id: people.person_id, name: people.name, email: people.email }).from(people).all().map((p) => [p.id, p]));
  const userById = new Map(users.map((u) => [u.id, u]));
  const userByEmail = new Map(users.filter((u) => u.email).map((u) => [emailKey(u.email!), u]));

  const out: CrmWriteRow[] = [];
  for (const l of linked) {
    const cells = fresh.get(l.record_id);
    if (!cells) continue;
    const own = worked.has(l.rfp_id) || submittedAt.has(l.rfp_id);
    const outcome = outcomes.get(l.rfp_id);
    const pass = l.lifecycle_state === "no_pursue_closed" && passed.has(l.rfp_id);
    if (!own && !outcome && !pass) continue;
    const zone = l.submission_timezone || DEFAULT_ZONE;
    const wrote = written.get(l.record_id) ?? {};
    const disagreed = atLink.get(l.record_id) ?? {};
    const blocked = refused.get(l.record_id) ?? {};
    const row: CrmWriteRow = { record_id: l.record_id, rfp_id: l.rfp_id, name: l.rfp_name, changes: [], held: [], waiting: [] };
    // D-161. The link is stored twice; when the two copies disagree, nothing goes to this record until a person relinks it.
    if (l.rfp_record_id !== l.record_id) {
      row.held.push({
        api: "_link",
        label: "CRM link",
        from: l.rfp_record_id ? `The RFP names record ${l.rfp_record_id}` : "The RFP names no CRM record",
        to: `record ${l.record_id}`,
        value: "",
        reason: "The RFP and the app's copy of the CRM disagree on which record this is. Nothing is written to it until a person relinks the RFP",
      });
      out.push(row);
      continue;
    }
    const crmOf = (f: Field) => cells[f.label]?.trim() || null;

    const want = (f: Field, value: string | null, heldReason?: string) => {
      if (!value) return;
      const crm = crmOf(f);
      if (same(f.kind, crm, value, zone)) return;
      const change: CrmWriteChange = {
        api: f.api,
        label: f.label === "Disposition (Won / Lost)" ? "Disposition" : f.label,
        from: shown(f.kind, crm, zone),
        to: shown(f.kind, value, zone) ?? value,
        value: f.kind === "datetime" ? zohoDatetime(value) : value,
        crm,
      };
      const last = wrote[f.api];
      const atLinkValue = disagreed[f.api];
      if (heldReason) row.held.push({ ...change, reason: heldReason });
      else if (Object.hasOwn(blocked, f.api) && blocked[f.api] === (crm ?? "")) row.held.push({ ...change, reason: BLUEPRINT_HELD });
      else if (last !== undefined && !same(f.kind, crm, last, zone)) row.held.push({ ...change, reason: "Changed in the CRM since the app wrote it" });
      else if (last === undefined && atLinkValue !== undefined && atLinkValue === value)
        row.held.push({ ...change, reason: "The CRM had its own date when this RFP was tied to it; a person decides which is right" });
      else row.changes.push(change);
    };

    /**
     * D-249. One of Signet's own fields. `shownTo` is how the value reads (a user's name); the CRM
     * row holds a lookup by name. Off, it waits; on, a CRM value Signet didn't write is held.
     */
    const wantOwned = (f: Field, value: string, shownTo: string, extra: Partial<CrmWriteChange> = {}) => {
      const crm = crmOf(f);
      const reads = (v: string | null) => (f.kind === "user" ? (v ? (userById.get(v)?.name ?? null) : null) : shown(f.kind, v, zone));
      const crmShown = shown(f.kind, crm, zone);
      if (crmShown === shownTo) return;
      const change: CrmWriteChange = { api: f.api, label: f.label, from: crmShown, to: shownTo, value, crm, ...extra };
      if (!ownedOn || change.note) return void row.waiting.push(change);
      const last = wrote[f.api];
      if (Object.hasOwn(blocked, f.api) && blocked[f.api] === (crm ?? "")) row.held.push({ ...change, reason: BLUEPRINT_HELD });
      else if (last !== undefined && crmShown !== reads(last)) row.held.push({ ...change, reason: "Changed in the CRM since the app wrote it" });
      else if (last === undefined && crm) row.held.push({ ...change, reason: "The CRM has its own value; a person decides which is right" });
      else row.changes.push(change);
    };
    const person = (f: Field, person_id: string | null | undefined) => {
      const p = person_id ? persons.get(person_id) : undefined;
      if (!p) return;
      const u = p.email ? userByEmail.get(emailKey(p.email)) : undefined;
      if (u) wantOwned(f, u.id, u.name, { user: true });
      else wantOwned(f, "", p.name, { note: users.length ? `No CRM user has ${p.name}'s email, so it is not written` : "The CRM's users were not read, so it is not written" });
    };
    if (own) {
      person(OWNED.lead, l.rfp_lead_id);
      person(OWNED.analyst, l.proposal_writer_ids[0]);
      const complexity = l.support_tier ? TIER_COMPLEXITY[l.support_tier] : undefined;
      if (complexity) wantOwned(OWNED.complexity, complexity, complexity);
      const drafted = firstDrafts.get(l.rfp_id);
      if (drafted) wantOwned(OWNED.first_draft, drafted, shown("date", drafted, zone) ?? drafted);
    }
    const reason = pass ? reasons.get(l.rfp_id) : undefined;
    if (reason) wantOwned(OWNED.pass_reason, reason, reason);

    // Status: only forward.
    const status = own || pass ? crmStatusOf(l.lifecycle_state) : null;
    const crmStatus = crmOf(FIELDS.status);
    if (status && (STATUS_RANK[status] ?? 0) > (STATUS_RANK[crmStatus ?? ""] ?? 0)) want(FIELDS.status, status);

    // Disposition: a person's outcome or pass; Awaiting once a bid worked here went out.
    const disposition =
      (outcome && OUTCOME_WORD[outcome]) ||
      (pass ? "Pass" : null) ||
      (own && (l.lifecycle_state === "submitted" || l.lifecycle_state === "awaiting_outcome") ? AWAITING : null);
    const crmDisposition = crmOf(FIELDS.disposition);
    if (disposition && crmDisposition !== disposition) {
      if (disposition === AWAITING) {
        if (!crmDisposition) want(FIELDS.disposition, disposition);
      } else if (!crmDisposition || crmDisposition === AWAITING) want(FIELDS.disposition, disposition);
      else want(FIELDS.disposition, disposition, "The CRM records a different outcome; a person decides which is right");
    }

    // Once the CRM shows the bid went out, its dates are the record of what happened: the app
    // writes a submission date only where the CRM has none, and leaves the other dates alone.
    const wentOut = crmStatus === "Submitted" || crmStatus === "Pass" || Boolean(crmOf(FIELDS.submitted)) || Boolean(crmDisposition && crmDisposition !== AWAITING);
    const sub = submittedAt.get(l.rfp_id);
    if (!own || wentOut) {
      if (own && sub && !crmOf(FIELDS.submitted)) want(FIELDS.submitted, dateIn(sub, zone));
      if (row.changes.length || row.held.length || row.waiting.length) out.push(row);
      continue;
    }
    if (sub) want(FIELDS.submitted, dateIn(sub, zone));
    for (const [f, value] of appDates(l)) want(f, value);

    if (row.changes.length || row.held.length || row.waiting.length) out.push(row);
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return {
    rows: out,
    counts: {
      records: out.filter((r) => r.changes.length).length,
      fields: out.reduce((n, r) => n + r.changes.length, 0),
      held: out.reduce((n, r) => n + r.held.length, 0),
      waiting: out.reduce((n, r) => n + r.waiting.length, 0),
    },
    owned_on: ownedOn,
  };
}

/** D-249. The CRM's users, or none when the CRM can't list them (the people fields then wait). */
export async function crmUsers(adapter: CrmAdapter): Promise<CrmUser[]> {
  return adapter.users ? adapter.users().catch(() => []) : [];
}

export interface CrmWriteResult {
  records: number;
  fields: number;
  held: number;
  failed: Array<{ name: string; message: string }>;
  /** D-308. Records whose write the CRM's Blueprint turned down; held from the next sync on. */
  blueprint: Array<{ name: string; fields: string[] }>;
}

/** Whether a person has written to the CRM from Settings. Until then the timer writes nothing. */
export function crmWriteStarted(db: Db): boolean {
  return Boolean(
    db
      .select({ n: sql<number>`1` })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, CRM_WRITE_EVENT), eq(typeByRule(), "user")))
      .limit(1)
      .get(),
  );
}

/**
 * Writes the plan's changes (never the held ones) and records one event per record written,
 * with the values sent, so the next plan can tell a CRM edit from the app's own write.
 */
export async function applyCrmWriteBack(
  db: Db,
  adapter: CrmAdapter,
  plan: CrmWritePlan,
  actor_id: string,
  actor_type: "user" | "integration" = "user",
): Promise<CrmWriteResult> {
  const todo = plan.rows.filter((r) => r.changes.length);
  const result: CrmWriteResult = { records: 0, fields: 0, held: plan.counts.held, failed: [], blueprint: [] };
  if (!todo.length) return result;
  // D-249: a user lookup goes as {id}; the event keeps the id, as it does every value sent.
  const updates: CrmUpdate[] = todo.map((r) => ({ id: r.record_id, fields: Object.fromEntries(r.changes.map((c) => [c.api, c.user ? { id: c.value } : c.value])) }));
  const answers = await adapter.updateRfps(updates);
  const byId = new Map(answers.map((a) => [a.id, a]));
  for (const r of todo) {
    const a = byId.get(r.record_id);
    if (!a?.ok && a?.code === BLUEPRINT) {
      // D-308. Held, not retried every sync: the field waits until the CRM's own value moves.
      // A refusal that names no field holds Status, the field a Blueprint step governs, if it was sent.
      const named = r.changes.filter((c) => c.api === (a.field ?? FIELDS.status.api));
      const held = named.length ? named : r.changes;
      result.blueprint.push({ name: r.name, fields: held.map((c) => c.label) });
      recordEvent(db, {
        correlation_id: `crm-write-${r.record_id}`,
        rfp_id: r.rfp_id,
        event_type: CRM_REFUSED_EVENT,
        actor_type,
        actor_id,
        reason: `The CRM refused the change to ${held.map((c) => c.label).join(", ")} because the record is in a Blueprint step. Signet waits until the CRM's value changes.`,
        metadata: { zoho_record_id: r.record_id, code: a.code, fields: Object.fromEntries(held.map((c) => [c.api, c.value])), crm: Object.fromEntries(held.map((c) => [c.api, c.crm ?? ""])) },
      });
      continue;
    }
    if (!a?.ok) {
      result.failed.push({ name: r.name, message: a?.message ?? "The CRM did not answer for this record." });
      continue;
    }
    result.records++;
    result.fields += r.changes.length;
    recordEvent(db, {
      correlation_id: `crm-write-${r.record_id}`,
      rfp_id: r.rfp_id,
      event_type: CRM_WRITE_EVENT,
      actor_type,
      actor_id,
      reason: `Wrote ${r.changes.map((c) => c.label).join(", ")} to the CRM`,
      metadata: { zoho_record_id: r.record_id, fields: Object.fromEntries(r.changes.map((c) => [c.api, c.value])) },
    });
  }
  return result;
}

export function writeSummary(r: CrmWriteResult): string {
  const parts = [
    r.records ? `${r.fields} ${r.fields === 1 ? "field" : "fields"} on ${r.records} ${r.records === 1 ? "record" : "records"} written` : "nothing to write",
    r.held && `${r.held} not yet written to the CRM (each one shows its reason on Settings › CRM)`,
    r.blueprint.length && `${r.blueprint.length} ${r.blueprint.length === 1 ? "change" : "changes"} refused by the CRM's Blueprint (${r.blueprint[0].name}: ${r.blueprint[0].fields.join(", ")})`,
    r.failed.length && `${r.failed.length} the CRM turned down (${r.failed[0].name}: ${r.failed[0].message})`,
  ].filter(Boolean);
  return `Wrote to the CRM: ${parts.join(", ")}.`;
}
