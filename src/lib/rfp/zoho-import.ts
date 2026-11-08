import ExcelJS from "exceljs";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Entity, LineOfBusiness, RfpLifecycleState, RfxType } from "@/lib/domain/enums";
import { bid_decisions, outcome_records, people, rfp_opportunities, zoho_rfp_records } from "@/lib/domain/schema";
import { cellText } from "@/lib/ingest/text/xlsx";
import { validZone } from "@/lib/time/zone";
import { readRfxType } from "./rfx-type";
import { isClosed, isLive, WENT_OUT_STATES } from "./lifecycle";
import { deletedCrmRecordIds, releasedCrmRecordIds } from "./delete";
import { notPractice } from "@/lib/tour/practice-scope";
import { txDb } from "@/lib/domain/tx";
import { sameBidScore, matchDecisions, suggestedPairs } from "@/lib/crm/match";
import { linkDisagreements } from "@/lib/crm/write-back";
import { recordEvent } from "@/lib/domain/events";
import { MoveRefused, transition } from "@/lib/decide/context";
import { fromCrm, isPersonActor, STAGE_EVENTS, type MoveName } from "./moves";
import { log } from "@/lib/log/logger";

/**
 * Settings › CRM, the Zoho side (D-135). The app says "CRM" everywhere a person reads it; this
 * file is the one place that knows Zoho's export: its column heads, picklist words and Record Id.
 * A Salesforce reader would sit beside it and produce the same plan.
 *
 * Reads an export of the Zoho CRM RFP module and turns each
 * record into an RFP: live bids at their stage, closed ones as outcomes and pass decisions,
 * so the pipeline, win rate and Insights read Nikki's real history.
 *
 * Two steps. `planZohoImport` is read-only and says what would happen to every row; nothing
 * is written until a person presses Import, which runs `applyZohoImport` on the same plan.
 * Records are keyed by Zoho's Record Id, so a newer export updates instead of duplicating.
 * The app's own work wins: an RFP with a package or questions keeps its fields, and Zoho only
 * fills the ones it left blank. Its stage moves only forward, when Zoho says the bid went out,
 * won or lost and the app hasn't closed it (D-087). No model, no network: Zoho is never called.
 */

export const ZOHO_IMPORT_ACTOR = "zoho.import";
/**
 * The next action on a decision this importer wrote; how a re-import finds its own rows. Rows
 * written before D-135 say "Recorded in Zoho", so a re-import finds both and rewrites them.
 */
const IMPORTED_DECISION = "Recorded in the CRM";
export const IMPORTED_DECISIONS = [IMPORTED_DECISION, "Recorded in Zoho"];

export interface ZohoRow {
  /** Header (trimmed) -> cell text, every column the export has. */
  cells: Record<string, string>;
  line: number;
}

export interface ZohoRecord {
  record_id: string;
  zoho_number: string | null;
  rfp_name: string;
  issuer_name: string;
  solicitation_number: string | null;
  entity: Entity | null;
  rfx_type: RfxType | null;
  line_of_business: LineOfBusiness;
  account_type: "new_logo" | "existing_client" | "mixed" | "unknown";
  complexity: "low" | "moderate" | "high" | "unknown";
  submission_method: string[];
  status: string | null;
  disposition: string | null;
  reason_for_pass: string | null;
  release_datetime: string | null;
  questions_deadline: string | null;
  q_and_a_release_datetime: string | null;
  pre_bid_datetime: string | null;
  submission_deadline: string | null;
  submission_timezone: string | null;
  submission_date: string | null;
  tcv_usd: number | null;
  record_owner: string | null;
  /** D-301: the salesperson on the bid, the first the CRM's Deal Owner names. */
  deal_owner: string | null;
  proposal_lead: string | null;
  analyst: string | null;
  created_at: string | null;
  modified_at: string | null;
  row: Record<string, string>;
}

/** Where a Zoho record lands in the app. */
export interface CrmPlacement {
  lifecycle_state: RfpLifecycleState;
  decision_state: "not_started" | "pursue" | "no_pursue";
  submission_state: "not_started" | "preparing" | "confirmed";
  final_outcome: "won" | "lost" | "cancelled" | null;
  stage: string;
}

export type CrmImportAction = "new" | "update" | "unchanged" | "skip";

export interface CrmImportPlanRow {
  line: number;
  record_id: string;
  crm_number: string | null;
  name: string;
  issuer: string;
  crm_status: string;
  action: CrmImportAction;
  /** Why a row is skipped, or what an update leaves alone. */
  note: string | null;
  placement: CrmPlacement | null;
  rfp_id: string | null;
  /** True when the app RFP has its own work, so Zoho only fills blanks. */
  app_owned: boolean;
  /** An app-owned RFP that Zoho moves ahead: submitted, won or lost (D-087). */
  moves_forward?: boolean;
  /** A Zoho-only copy an earlier import added for an RFP worked in the app; closed as a duplicate. */
  duplicate_rfp_id?: string | null;
  /** D-266: skipped because the CRM marks it as a future RFP. */
  future?: boolean;
  /** D-301: the CRM names a different deal owner than the RFP has, and the import sets it. */
  deal_owner_change?: { from: string | null; to: string } | null;
  /** D-296: a deleted record the CRM marks as future, seen so for the first time since its delete; the import notes it. */
  hold_future?: boolean;
  /** D-346: skipped only because its RFP was deleted here; a person may let it in again. */
  deleted_here?: boolean;
  /** D-148: an RFP started in the app that looks like this record's bid; a person says whether it is. */
  maybe_same?: { rfp_id: string; rfp_name: string; copy_rfp_id: string | null; ask: boolean } | null;
  record: ZohoRecord | null;
}

export interface CrmImportPlan {
  rows: CrmImportPlanRow[];
  counts: Record<CrmImportAction, number>;
  /** Live bids, submitted awaiting outcome, won, lost, passed, cancelled: what the pipeline will show. */
  by_stage: Array<{ stage: string; count: number }>;
  /** Names on the export not in People yet; import adds them so leads and analysts show. */
  new_people: string[];
  /** Columns the app reads, and the ones it keeps only on the Zoho record. */
  mapped_columns: string[];
  kept_columns: string[];
  missing_columns: string[];
  /** D-148: "same RFP?" questions this run would ask for the first time. */
  suggestions: number;
  /** D-296: deleted records this run would note as future for the first time. */
  future_holds: number;
}

/** The columns the importer reads, as Zoho heads them. */
const COL = {
  record_id: "Record Id",
  zoho_number: "Zoho RFP Number",
  rfp_name: "RFP Name",
  issuer: "Client / Prospect Name",
  solicitation: "RFP Number (Client ID)",
  entity: "Entity",
  rfx_type: "RFP Type",
  segment: "BU/Segment",
  account_type: "Account Type (New / Existing)",
  complexity: "Complexity",
  submission_method: "Submission Method",
  status: "Status",
  disposition: "Disposition (Won / Lost)",
  reason_for_pass: "Reason for Pass",
  release: "RFx Release Date",
  questions_due: "Questions Due Date",
  answers_due: "Responses to Questions Due",
  pre_bid: "Pre-Bid Conference",
  due: "Due Date",
  time_zone: "Time Zone",
  submission_date: "Submission Date",
  tcv: "TCV",
  record_owner: "RFP Record Owner",
  proposal_lead: "Proposal Lead",
  analyst: "RFP Analyst",
  created: "Created Time",
  modified: "Modified Time",
} as const;

/**
 * D-301: the CRM's Deal Owner field, read beside the columns above. Not one of them, since an older
 * export without it still imports; the record owner is whoever made the CRM record, not the deal owner.
 */
export const DEAL_OWNER_COL = "Deal Owner";

const REQUIRED = [COL.record_id, COL.rfp_name] as const;

/**
 * D-266: the CRM's "Future / Anticipated RFP?" picklist. Barb logs RFPs a buyer is expected to
 * issue before there's anything to answer; "Yes" keeps such a record out of the app until it's
 * live. Blank or "-None-" reads as live, as on every record older than the field. Kept out of
 * COL so an export from before the field doesn't list it as missing.
 */
export const FUTURE_COL = "Future / Anticipated RFP?";
/** Its api name, which the CRM adapter reads by in case the label is renamed. */
export const FUTURE_FIELD = "Future_Anticipated_RFP";

/** A record the CRM marks as a future RFP, not issued yet. */
export function isFutureRfp(row: ZohoRow): boolean {
  return row.cells[FUTURE_COL]?.trim().toLowerCase() === "yes";
}

/** Rows of the first sheet whose header has a Record Id column. Throws when none does. */
export async function readZohoExport(data: ArrayBuffer | Buffer): Promise<{ rows: ZohoRow[]; headers: string[] }> {
  const wb = new ExcelJS.Workbook();
  // exceljs types want the older Buffer shape; the bytes are the same.
  await wb.xlsx.load(data as unknown as ArrayBuffer);
  for (const ws of wb.worksheets) {
    const headerRow = ws.getRow(1);
    const headers: string[] = [];
    headerRow.eachCell({ includeEmpty: true }, (cell, col) => (headers[col - 1] = cellText(cell).trim()));
    if (!REQUIRED.every((h) => headers.includes(h))) continue;
    const rows: ZohoRow[] = [];
    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cells: Record<string, string> = {};
      headers.forEach((h, i) => {
        if (!h) return;
        const text = cellText(row.getCell(i + 1)).trim();
        if (text) cells[h] = text;
      });
      if (Object.keys(cells).length) rows.push({ cells, line: r });
    }
    return { rows, headers: headers.filter(Boolean) };
  }
  throw new Error("This is not an export of the CRM's RFP module: no sheet has the Record Id and RFP Name columns.");
}

const ENTITY_OF: Record<string, Entity> = { tsi: "TSI", "tsi canada": "TSI_CANADA", debtnext: "DEBTNEXT", uas: "UAS", vetvantage: "VETVANTAGE" };
const LINE_OF: Record<string, LineOfBusiness> = {
  arm: "ARM",
  healthcare: "HCRCM",
  bpo: "CXBPO",
  "debt next": "DEBTNEXT",
  debtnext: "DEBTNEXT",
  uas: "LOAN_SERVICING",
  vetvantage: "VETVANTAGE",
};
const METHOD_OF: Record<string, string> = { portal: "portal", email: "email", "hard copy": "hard_copy", usb: "usb" };

/** A Zoho datetime ("2026-09-25T17:00:00-05:00") as an instant; a bare date stays a date. */
export function zohoInstant(v: string | undefined): string | null {
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

function money(v: string | undefined): number | null {
  if (!v) return null;
  const n = Number(v.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** One export row as the app's fields. Null when it lacks a Record Id or a name. */
export function toRecord(row: ZohoRow): ZohoRecord | null {
  const c = (k: string) => row.cells[k]?.trim() || undefined;
  const record_id = c(COL.record_id);
  const rfp_name = c(COL.rfp_name);
  if (!record_id || !rfp_name) return null;
  const account = c(COL.account_type)?.toLowerCase();
  const complexity = c(COL.complexity)?.toLowerCase();
  return {
    record_id,
    zoho_number: c(COL.zoho_number) ?? null,
    rfp_name,
    issuer_name: c(COL.issuer) ?? rfp_name,
    solicitation_number: c(COL.solicitation) ?? null,
    entity: ENTITY_OF[c(COL.entity)?.toLowerCase() ?? ""] ?? null,
    rfx_type: readRfxType(c(COL.rfx_type)),
    line_of_business: LINE_OF[c(COL.segment)?.toLowerCase() ?? ""] ?? "OTHER",
    account_type: account === "new" ? "new_logo" : account === "existing" ? "existing_client" : account?.includes("/") ? "mixed" : "unknown",
    complexity: complexity === "high" ? "high" : complexity === "medium" ? "moderate" : complexity === "low" ? "low" : "unknown",
    submission_method: [
      ...new Set(
        (c(COL.submission_method) ?? "")
          .split("+")
          .map((m) => METHOD_OF[m.trim().toLowerCase()])
          .filter(Boolean),
      ),
    ],
    status: c(COL.status) ?? null,
    disposition: c(COL.disposition) ?? null,
    reason_for_pass: c(COL.reason_for_pass) ?? null,
    release_datetime: zohoInstant(c(COL.release)),
    questions_deadline: zohoInstant(c(COL.questions_due)),
    q_and_a_release_datetime: zohoInstant(c(COL.answers_due)),
    pre_bid_datetime: zohoInstant(c(COL.pre_bid)),
    submission_deadline: zohoInstant(c(COL.due)),
    submission_timezone: validZone(c(COL.time_zone)),
    submission_date: zohoInstant(c(COL.submission_date)),
    tcv_usd: money(c(COL.tcv)),
    record_owner: c(COL.record_owner) ?? null,
    deal_owner: c(DEAL_OWNER_COL)?.split(",")[0]?.trim() || null,
    proposal_lead: c(COL.proposal_lead) ?? null,
    analyst: c(COL.analyst) ?? null,
    created_at: zohoInstant(c(COL.created)),
    modified_at: zohoInstant(c(COL.modified)),
    row: row.cells,
  };
}

/**
 * Zoho's Status and Disposition as an app stage. The disposition is the outcome, so it wins
 * over a status left behind (a "Draft with Sales" row later marked Pass was passed). A record
 * with neither is new and untriaged. Null only for a status this code doesn't know.
 */
export function placeZohoRecord(r: Pick<ZohoRecord, "status" | "disposition">): CrmPlacement | null {
  const status = r.status?.toLowerCase() ?? "";
  const disposition = r.disposition?.toLowerCase() ?? "";
  const closed = (lifecycle_state: RfpLifecycleState, final_outcome: CrmPlacement["final_outcome"], stage: string): CrmPlacement => ({
    lifecycle_state,
    decision_state: "pursue",
    submission_state: "confirmed",
    final_outcome,
    stage,
  });
  if (disposition === "won") return closed("won_closed", "won", "Won");
  if (disposition === "lost") return closed("lost_closed", "lost", "Lost");
  if (disposition === "cancelled") {
    const submitted = status === "submitted";
    return { ...closed("cancelled_closed", "cancelled", "Cancelled"), submission_state: submitted ? "confirmed" : "not_started", decision_state: submitted ? "pursue" : "no_pursue" };
  }
  if (disposition === "pass" || status === "pass") {
    return { lifecycle_state: "no_pursue_closed", decision_state: "no_pursue", submission_state: "not_started", final_outcome: null, stage: "Passed" };
  }
  if (status === "submitted" || disposition.startsWith("awaiting")) {
    return { lifecycle_state: "awaiting_outcome", decision_state: "pursue", submission_state: "confirmed", final_outcome: null, stage: "Submitted, awaiting outcome" };
  }
  if (status.startsWith("determining") || (!status && !disposition)) {
    return { lifecycle_state: "decision_pending", decision_state: "not_started", submission_state: "not_started", final_outcome: null, stage: "Triage" };
  }
  if (status.includes("final review")) {
    return { lifecycle_state: "final_qa", decision_state: "pursue", submission_state: "preparing", final_outcome: null, stage: "Review" };
  }
  if (status.includes("draft with sales")) {
    return { lifecycle_state: "owner_review", decision_state: "pursue", submission_state: "not_started", final_outcome: null, stage: "Review" };
  }
  if (status.includes("analyst assigned") || status.startsWith("in progress")) {
    return { lifecycle_state: "planning", decision_state: "pursue", submission_state: "not_started", final_outcome: null, stage: "Plan & assign" };
  }
  return null;
}

const STAGE_ORDER = ["Triage", "Plan & assign", "Review", "Submitted, awaiting outcome", "Won", "Lost", "Cancelled", "Passed"];

const norm = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** "RFP-26-26" in Zoho is "26-26" on the package: a leading solicitation type isn't part of the number. */
const normSolicitation = (s: string | null | undefined) => norm(s).replace(/^(rfp|rfq|rfi|rfx|rfs|itb|ifb)\s+(?=\S)/, "");

/** Where Zoho may move a worked RFP: it went out, and maybe heard back. */
const FORWARD_TO = WENT_OUT_STATES;

/**
 * D-087. Zoho may move an RFP worked in the app forward to submitted, won or lost, never back.
 * A closed RFP stays as it is: a hand close, or an outcome recorded in the app, is the app's word.
 */
function crmMovesForward(current: string, p: Pick<CrmPlacement, "lifecycle_state">): boolean {
  return FORWARD_TO.has(p.lifecycle_state) && !isClosed(current) && current !== p.lifecycle_state;
}

/** "Neil Bryan Reforsado" finds "Neil Reforsado": first and last word, when the full name misses. */
export function personMatcher(roster: ReadonlyArray<{ person_id: string; name: string }>) {
  const full = new Map<string, string>();
  const ends = new Map<string, string | null>();
  for (const p of roster) {
    const n = norm(p.name);
    if (!full.has(n)) full.set(n, p.person_id);
    const w = n.split(" ");
    const key = `${w[0]} ${w[w.length - 1]}`;
    ends.set(key, ends.has(key) && ends.get(key) !== p.person_id ? null : p.person_id);
  }
  return (name: string | null | undefined): string | null => {
    const n = norm(name);
    if (!n) return null;
    const w = n.split(" ");
    return full.get(n) ?? ends.get(`${w[0]} ${w[w.length - 1]}`) ?? null;
  };
}

type RfpRow = typeof rfp_opportunities.$inferSelect;

/** The RFP fields a CRM record fills, people matched to People. */
export function crmFields(r: ZohoRecord, match: (name: string | null | undefined) => string | null) {
  const analyst = match(r.analyst);
  return {
    zoho_rfp_record_id: r.record_id,
    rfp_name: r.rfp_name,
    solicitation_number: r.solicitation_number,
    issuer_name: r.issuer_name,
    account_type: r.account_type,
    line_of_business: r.line_of_business,
    entity: r.entity,
    rfx_type: r.rfx_type,
    opportunity_owner_id: dealOwnerName(r) ? match(dealOwnerName(r)) : null,
    rfp_lead_id: match(r.proposal_lead),
    proposal_writer_ids: analyst ? [analyst] : [],
    release_datetime: r.release_datetime,
    questions_deadline: r.questions_deadline,
    q_and_a_release_datetime: r.q_and_a_release_datetime,
    pre_bid_datetime: r.pre_bid_datetime,
    submission_deadline: r.submission_deadline,
    submission_timezone: r.submission_timezone,
    submission_method: r.submission_method,
    estimated_total_value_usd: r.tcv_usd,
    value_source: r.tcv_usd === null ? null : "CRM TCV",
    complexity_candidate: r.complexity,
  };
}

/** D-301: the deal owner the CRM names, when it names a person rather than a system user. */
export function dealOwnerName(r: Pick<ZohoRecord, "deal_owner">): string | null {
  return r.deal_owner && !NOT_A_PERSON.test(r.deal_owner) ? r.deal_owner : null;
}

/**
 * D-301: RFPs whose deal owner a person set in the app. Their choice stands until the CRM's Deal
 * Owner changes; then the CRM's wins, since the CRM owns the deal owner.
 */
function ownerSetByPerson(db: Db): Set<string> {
  return new Set(
    db
      .all<{ rfp_id: string }>(sql`select distinct rfp_id from workflow_events where event_type = 'rfp.owner_assigned' and actor_type = 'user' and json_extract(metadata, '$.source') is not 'crm' and coalesce(json_extract(metadata, '$.previous_owner_id'), '') <> coalesce(json_extract(metadata, '$.opportunity_owner_id'), '')`)
      .map((r) => r.rfp_id),
  );
}

/** The CRM's values for fields the RFP left blank: what an RFP worked in the app takes from it. */
export function blanksFrom(current: RfpRow, fields: Partial<Record<keyof RfpRow, unknown>>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    const cur = current[k as keyof RfpRow];
    const blank = cur === null || cur === "" || cur === "unknown" || cur === "OTHER" || (Array.isArray(cur) && cur.length === 0);
    if (blank) patch[k] = v;
  }
  return patch;
}

/**
 * D-148. A CRM record is now tied to an RFP worked in the app (the import found it, a person said
 * "same RFP", or a duplicate closed and its link moved). One event says so and names the dates the
 * two disagreed on at that moment, so write-back holds them for a person instead of overwriting
 * the CRM's (an extension typed into the CRM would otherwise lose to the app's older date).
 */
export function recordCrmLink(db: Db, rfp: RfpRow, zoho_record_id: string, cells: Record<string, string>, actor_id: string, actor_type: "user" | "integration") {
  recordEvent(db, {
    correlation_id: rfp.rfp_id,
    rfp_id: rfp.rfp_id,
    event_type: "crm.record_linked",
    actor_type,
    actor_id,
    reason: "Tied to its CRM record",
    metadata: { zoho_record_id, disagreed: linkDisagreements(rfp, cells) },
  });
}

/** Words too common in buyer names to tie two records together. */
const GENERIC_ISSUER_WORDS = new Set(
  "the and for of city county state department dept government services service health community college university district authority office commission agency board public national county inc llc corp corporation company group".split(" "),
);

/** Two issuer names share a distinctive word ("Saskatchewan"), not just "County" or "College". */
export function sameIssuer(a: string | null | undefined, b: string | null | undefined): boolean {
  const words = (s: string | null | undefined) => new Set(norm(s).split(" ").filter((w) => w.length >= 4 && !GENERIC_ISSUER_WORDS.has(w)));
  const wa = words(a);
  for (const w of words(b)) if (wa.has(w)) return true;
  return false;
}

/**
 * Columns that move without the RFP changing: Last Activity Time moves on every note or email.
 * The CRM sync doesn't read it (D-136), so a row the export gave doesn't look changed to a sync.
 */
const VOLATILE = new Set(["Last Activity Time"]);

/** The same record, apart from the volatile columns. */
function sameRow(a: Record<string, string> | null | undefined, b: Record<string, string>): boolean {
  if (!a) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (!VOLATILE.has(k) && a[k] !== b[k]) return false;
  return true;
}

/** Records Zoho's system users, not people: a Zoho integration account owns a few records. */
const NOT_A_PERSON = /devteam|admin|integration|zoho/i;

/** Read-only. What importing these rows would do, row by row. */
/**
 * RFPs someone worked in the app: files, requirements, details edited, or any stage move a person made. The app
 * owns these. D-437: a person's stage move counts whatever it was (a bid decision, a tier, a plan approval, final
 * QA, a close), read from the actor id itself (moves.ts isPersonActor), never from the stored actor_type. A move
 * the CRM import made never counts, even when a person ran the import.
 */
export function workedRfpIds(db: Db): Set<string> {
  const worked = new Set(
    db
      .all<{ rfp_id: string }>(sql`select rfp_id from package_items union select rfp_id from requirements union select rfp_id from workflow_events where event_type = 'rfp.details_edited' or (event_type = 'rfp.state_changed' and json_extract(metadata, '$.by_hand') = 1)`)
      .map((r) => r.rfp_id),
  );
  const moves = db.all<{ rfp_id: string; actor_id: string; metadata: string | null }>(
    sql`select rfp_id, actor_id, metadata from workflow_events where rfp_id is not null and event_type in (${sql.join(STAGE_EVENTS.map((t) => sql`${t}`), sql`, `)})`,
  );
  for (const m of moves) {
    if (worked.has(m.rfp_id) || !isPersonActor(m.actor_id)) continue;
    if (!fromCrm({ actor_id: m.actor_id, metadata: m.metadata ? JSON.parse(m.metadata) : null })) worked.add(m.rfp_id);
  }
  return worked;
}

export function planZohoImport(db: Db, rows: readonly ZohoRow[], headers: readonly string[] = []): CrmImportPlan {
  // D-132: a CRM record never matches a practice RFP, even one named the same.
  const rfps = db.select().from(rfp_opportunities).where(notPractice(rfp_opportunities.rfp_id)).all();
  const byZoho = new Map(rfps.filter((r) => r.zoho_rfp_record_id).map((r) => [r.zoho_rfp_record_id as string, r] as const));
  const bySolicitation = new Map<string, (typeof rfps)[number] | null>();
  const byName = new Map<string, (typeof rfps)[number] | null>();
  for (const r of rfps) {
    if (r.zoho_rfp_record_id) continue;
    const s = normSolicitation(r.solicitation_number);
    if (s) bySolicitation.set(s, bySolicitation.has(s) ? null : r);
    const n = norm(r.rfp_name);
    if (n) byName.set(n, byName.has(n) ? null : r);
  }
  const worked = workedRfpIds(db);
  // D-145: a record whose RFP a person deleted here stays out; the CRM keeps it, the app doesn't.
  const deleted = deletedCrmRecordIds(db);
  const held = releasedCrmRecordIds(db);
  const imported = new Map(db.select().from(zoho_rfp_records).all().map((z) => [z.zoho_record_id, z] as const));
  const roster = db.select({ person_id: people.person_id, name: people.name }).from(people).all();
  const match = personMatcher(roster);
  const nameOf = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const ownerSet = ownerSetByPerson(db);
  // D-148: RFPs started in the app and not yet tied to a CRM record, and what people said about pairs.
  const startedHere = new Map(rfps.filter((r) => !r.zoho_rfp_record_id && isLive(r.lifecycle_state)).map((r) => [r.rfp_id, r] as const));
  const decisions = matchDecisions(db);
  const asked = suggestedPairs(db);

  const seen = new Set<string>();
  const claimed = new Set<string>();
  const newPeople = new Set<string>();
  const out: CrmImportPlanRow[] = rows.map((row) => {
    const record = toRecord(row);
    const base = {
      line: row.line,
      record_id: row.cells[COL.record_id] ?? "",
      crm_number: row.cells[COL.zoho_number] ?? null,
      name: row.cells[COL.rfp_name] ?? "(no name)",
      issuer: row.cells[COL.issuer] ?? "",
      crm_status: [row.cells[COL.status], row.cells[COL.disposition]].filter(Boolean).join(" · ") || "(none)",
    };
    const skip = (note: string): CrmImportPlanRow => ({ ...base, action: "skip", note, placement: null, rfp_id: null, app_owned: false, record: null });
    if (!record) return skip("No Record Id or RFP name");
    if (seen.has(record.record_id)) return skip("Same Record Id as an earlier row");
    seen.add(record.record_id);
    // D-296: a record deleted here while the CRM called it future comes in once the CRM says it's live.
    if (deleted.has(record.record_id)) {
      if (isFutureRfp(row)) return { ...skip("Its RFP was deleted in the app. It is marked as a future RFP in the CRM, so it comes in once the CRM says it is live"), future: true, hold_future: !held.has(record.record_id) };
      // D-346: a person may let it in again from Settings › CRM.
      if (!held.has(record.record_id)) return { ...skip("Its RFP was deleted in the app"), deleted_here: true };
    }
    // D-266: a future RFP never adds one, nor links to one started here. One already in the app
    // (synced before the field was set) carries on as before: nothing closes or hides it.
    if (isFutureRfp(row) && !byZoho.has(record.record_id)) return { ...skip("Marked as a future RFP in the CRM. It comes in once the CRM says it is live"), future: true };
    const placement = placeZohoRecord(record);
    if (!placement) return skip(`The CRM status "${record.status}" is not one this import knows`);

    for (const name of [record.proposal_lead, record.analyst, dealOwnerName(record)]) {
      if (name && !NOT_A_PERSON.test(name) && !match(name)) newPeople.add(name);
    }

    // A solicitation number alone isn't enough: "RFP 26-26" was both MassBay's and SGI's. The issuers must share a name too.
    const bySol = record.solicitation_number ? bySolicitation.get(normSolicitation(record.solicitation_number)) : undefined;
    const found = (bySol && sameIssuer(record.issuer_name, bySol.issuer_name) ? bySol : undefined) ?? byName.get(norm(record.rfp_name)) ?? undefined;
    // One app RFP takes one CRM record: a second record that finds the same RFP keeps its own.
    const unlinked = found && !claimed.has(found.rfp_id) ? found : undefined;
    if (unlinked) claimed.add(unlinked.rfp_id);
    let existing = byZoho.get(record.record_id) ?? unlinked;
    // An earlier import added a Zoho-only copy of an RFP the team was already working: follow the worked one.
    let duplicate_rfp_id: string | null = null;
    if (existing && unlinked && existing.rfp_id !== unlinked.rfp_id && !worked.has(existing.rfp_id) && worked.has(unlinked.rfp_id)) {
      duplicate_rfp_id = existing.rfp_id;
      existing = unlinked;
    }
    // D-148: a record that looks like an RFP started in the app waits until a person says whether it is.
    const decided = decisions.get(record.record_id);
    let maybe_same: CrmImportPlanRow["maybe_same"] = null;
    if (decided?.same) {
      const target = startedHere.get(decided.rfp_id);
      if (target && !claimed.has(target.rfp_id)) {
        claimed.add(target.rfp_id);
        if (existing && existing.rfp_id !== target.rfp_id) duplicate_rfp_id = existing.rfp_id;
        existing = target;
      }
    } else if (!decided && !unlinked && (!existing || !worked.has(existing.rfp_id))) {
      // The likeliest RFP started here, when several look like this record.
      const like = [...startedHere.values()]
        .filter((r) => !claimed.has(r.rfp_id))
        .map((r) => ({ r, score: sameBidScore(r, record) }))
        .filter((x) => x.score > 0)
        .sort((x, y) => y.score - x.score)[0]?.r;
      if (like) maybe_same = { rfp_id: like.rfp_id, rfp_name: like.rfp_name, copy_rfp_id: existing?.rfp_id ?? null, ask: !asked.has(`${record.record_id}|${like.rfp_id}`) };
    }
    if (!existing && maybe_same) {
      return {
        ...base,
        action: "skip",
        note: `Looks like "${maybe_same.rfp_name}", started in the app. Waits for a person to say whether it is the same RFP`,
        placement,
        rfp_id: null,
        app_owned: false,
        maybe_same,
        record,
      };
    }
    if (!existing) return { ...base, action: "new", note: null, placement, rfp_id: null, app_owned: false, record };

    const app_owned = worked.has(existing.rfp_id);
    const moves_forward = app_owned && crmMovesForward(existing.lifecycle_state, placement);
    const prev = imported.get(record.record_id);
    const same = prev && prev.rfp_id === existing.rfp_id && sameRow(prev.row as Record<string, string>, record.row);
    // D-301: the CRM owns the deal owner, on RFPs worked here too. A person's choice here stands
    // until the CRM's Deal Owner changes. A row stored before the sync read the Deal Owner has no
    // cell to compare, so it counts as unchanged and the person's choice holds.
    const crmOwner = dealOwnerName(record);
    const prevRow = prev?.row as Record<string, string> | undefined;
    const crmOwnerMoved = !prevRow || (DEAL_OWNER_COL in prevRow && prevRow[DEAL_OWNER_COL] !== record.row[DEAL_OWNER_COL]);
    const deal_owner_change =
      crmOwner && (match(crmOwner) === null || match(crmOwner) !== existing.opportunity_owner_id) && (!ownerSet.has(existing.rfp_id) || crmOwnerMoved)
        ? { from: existing.opportunity_owner_id ? (nameOf.get(existing.opportunity_owner_id) ?? existing.opportunity_owner_id) : null, to: crmOwner }
        : null;
    if (same && !moves_forward && !duplicate_rfp_id && !deal_owner_change) return { ...base, action: "unchanged", note: null, placement, rfp_id: existing.rfp_id, app_owned, maybe_same, record };
    const note = [
      duplicate_rfp_id ? `Links to "${existing.rfp_name}", worked in the app; the copy an earlier import added closes as a duplicate` : null,
      moves_forward
        ? `Has work in the app: the CRM moves it to ${placement.stage.toLowerCase()} and fills blank fields only`
        : app_owned
          ? duplicate_rfp_id
            ? "The CRM fills blank fields only; its stage and outcome stay"
            : `Matches "${existing.rfp_name}", which has work in the app: the CRM fills blank fields only; its stage and outcome stay`
          : byZoho.has(record.record_id)
            ? null
            : `Matches "${existing.rfp_name}" already in the app`,
      deal_owner_change ? `Deal owner ${deal_owner_change.from ? `${deal_owner_change.from} → ` : ""}${deal_owner_change.to}, as the CRM says` : null,
    ]
      .filter(Boolean)
      .join(". ") || null;
    return { ...base, action: "update", note, placement, rfp_id: existing.rfp_id, app_owned, moves_forward, duplicate_rfp_id, deal_owner_change, maybe_same, record };
  });

  const counts: Record<CrmImportAction, number> = { new: 0, update: 0, unchanged: 0, skip: 0 };
  const stages = new Map<string, number>();
  for (const r of out) {
    counts[r.action]++;
    if (r.placement && !r.app_owned) stages.set(r.placement.stage, (stages.get(r.placement.stage) ?? 0) + 1);
  }
  const mapped = new Set<string>([...Object.values(COL), FUTURE_COL]);
  return {
    rows: out,
    counts,
    by_stage: STAGE_ORDER.filter((s) => stages.has(s)).map((stage) => ({ stage, count: stages.get(stage) ?? 0 })),
    new_people: [...newPeople].sort(),
    mapped_columns: headers.filter((h) => mapped.has(h)),
    kept_columns: headers.filter((h) => !mapped.has(h)),
    missing_columns: Object.values(COL).filter((h) => headers.length > 0 && !headers.includes(h)),
    suggestions: out.filter((r) => r.maybe_same?.ask).length,
    future_holds: out.filter((r) => r.hold_future).length,
  };
}

export interface CrmImportResult {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  people_added: number;
}

/**
 * Writes the plan in one transaction. Re-plans first, so what's written matches the database
 * as it is now, not as it was when the preview was drawn.
 */
export function applyZohoImport(
  db: Db,
  rows: readonly ZohoRow[],
  actor_id: string,
  headers: readonly string[] = [],
  /** D-136: who ran it (the CRM sync is an integration) and where the rows came from. */
  opts: { actor_type?: "user" | "integration"; source?: "export" | "crm" } = {},
): CrmImportResult {
  return db.transaction((tx) => {
    const plan = planZohoImport(txDb(tx), rows, headers);
    const at = new Date().toISOString();

    let people_added = 0;
    for (const name of plan.new_people) {
      tx.insert(people).values({ name }).run();
      people_added++;
    }
    const match = personMatcher(tx.select({ person_id: people.person_id, name: people.name }).from(people).all());

    let created = 0;
    let updated = 0;
    for (const row of plan.rows) {
      if (row.hold_future) {
        recordEvent(tx, {
          correlation_id: row.record_id,
          rfp_id: null,
          event_type: "crm.future_held",
          actor_type: opts.actor_type ?? "user",
          actor_id,
          reason: `"${row.name}" was deleted here and the CRM marks it as a future RFP: it comes in once the CRM says it is live`,
          related_object_type: "crm_record",
          related_object_id: row.record_id,
          metadata: { zoho_record_id: row.record_id, crm_name: row.name, crm_issuer: row.issuer },
        });
      }
      if (row.maybe_same?.ask && row.record) {
        const r = row.record;
        recordEvent(tx, {
          correlation_id: row.maybe_same.rfp_id,
          rfp_id: row.maybe_same.rfp_id,
          event_type: "crm.match_suggested",
          actor_type: opts.actor_type ?? "user",
          actor_id,
          reason: `The CRM record "${r.rfp_name}" looks like this RFP`,
          metadata: {
            zoho_record_id: r.record_id,
            crm_name: r.rfp_name,
            crm_issuer: r.issuer_name,
            crm_due: r.submission_deadline,
            crm_number: r.zoho_number,
            copy_rfp_id: row.maybe_same.copy_rfp_id,
          },
        });
      }
      if ((row.action !== "new" && row.action !== "update") || !row.record || !row.placement) continue;
      const r = row.record;
      const p = row.placement;
      const lead = match(r.proposal_lead);
      const owner = r.record_owner && !NOT_A_PERSON.test(r.record_owner) ? match(r.record_owner) : null;
      const zohoFields = crmFields(r, match);
      const state = {
        lifecycle_state: p.lifecycle_state,
        decision_state: p.decision_state,
        submission_state: p.submission_state,
        package_completeness_state: "not_started" as const,
      };

      let rfp_id = row.rfp_id;
      if (row.action === "new") {
        rfp_id = tx
          .insert(rfp_opportunities)
          .values({ ...zohoFields, ...state, created_at: r.created_at ?? at, updated_at: at })
          .returning({ id: rfp_opportunities.rfp_id })
          .get().id;
        created++;
      } else if (rfp_id) {
        const current = tx.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
        if (!current) continue;
        // App-owned: fill what the app left blank, and nothing else.
        // D-301: the deal owner moves only on a change the plan named; a CRM with none leaves it be.
        const { opportunity_owner_id: crmOwnerId, ...otherFields } = zohoFields;
        const patch: Record<string, unknown> = { ...(row.app_owned ? blanksFrom(current, otherFields) : otherFields), zoho_rfp_record_id: r.record_id, updated_at: at };
        if (row.deal_owner_change && crmOwnerId && crmOwnerId !== current.opportunity_owner_id) {
          patch.opportunity_owner_id = crmOwnerId;
          recordEvent(tx, {
            correlation_id: rfp_id,
            rfp_id,
            event_type: "rfp.owner_assigned",
            actor_type: opts.actor_type ?? "user",
            actor_id,
            reason: `The CRM names ${r.deal_owner} as the deal owner`,
            related_object_type: "rfp_opportunity",
            related_object_id: rfp_id,
            metadata: { source: "crm", zoho_record_id: r.record_id, previous_owner_id: current.opportunity_owner_id, opportunity_owner_id: crmOwnerId, previous_lead_id: current.rfp_lead_id, rfp_lead_id: current.rfp_lead_id },
          });
        }
        // D-148: a record newly tied to an RFP worked here. Dates the two disagree on wait for a person.
        if (row.app_owned && current.zoho_rfp_record_id !== r.record_id) recordCrmLink(txDb(tx), current, r.record_id, r.row, actor_id, opts.actor_type ?? "user");
        // D-437: the stage moves through transition(), below, never in this patch.
        const { lifecycle_state: _stage, ...fields } = state;
        if (!row.app_owned) Object.assign(patch, fields);
        // D-087: the bid went out, won or lost in Zoho. The stored next step was about getting it out.
        if (row.moves_forward) Object.assign(patch, { submission_state: p.submission_state, next_action: null, blocker: null });
        if (row.duplicate_rfp_id) closeDuplicate(txDb(tx), row.duplicate_rfp_id, rfp_id, actor_id, at, opts.actor_type ?? "user");
        tx.update(rfp_opportunities).set(patch).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
        // D-437: the CRM's stage, on an RFP no person worked on here, or forward on one a person did (D-087).
        // One Activity line for a real change, none when the CRM's stage is where the RFP already is.
        if ((!row.app_owned || row.moves_forward) && p.lifecycle_state !== current.lifecycle_state) {
          crmMove(txDb(tx), {
            rfp_id,
            from: current.lifecycle_state,
            to: p.lifecycle_state,
            move: row.app_owned ? "crm_forward" : "crm",
            actor_id,
            actor_type: opts.actor_type ?? "user",
            reason: crmStatusWords(r),
            metadata: { via: "zoho_import", zoho_record_id: r.record_id },
          });
        }
        updated++;
      }
      if (!rfp_id) continue;

      if (!row.app_owned || row.moves_forward) writeDecisionAndOutcome(txDb(tx), rfp_id, r, p, lead ?? owner, at);

      const snapshot = {
        rfp_id,
        zoho_number: r.zoho_number,
        status: r.status,
        disposition: r.disposition,
        reason_for_pass: r.reason_for_pass,
        submission_date: r.submission_date,
        tcv_usd: r.tcv_usd,
        analyst: r.analyst,
        proposal_lead: r.proposal_lead,
        row: r.row,
        zoho_modified_at: r.modified_at,
        imported_at: at,
      };
      tx.insert(zoho_rfp_records)
        .values({ zoho_record_id: r.record_id, ...snapshot })
        .onConflictDoUpdate({ target: zoho_rfp_records.zoho_record_id, set: snapshot })
        .run();
    }

    const result = { created, updated, unchanged: plan.counts.unchanged, skipped: plan.counts.skip, people_added };
    // One event for the run: 196 rows of "imported" would bury the activity feed.
    recordEvent(tx, {
      correlation_id: `zoho-import-${at}`,
      rfp_id: null,
      event_type: "zoho.rfps_imported",
      actor_type: opts.actor_type ?? "user",
      actor_id,
      metadata: { ...result, rows: rows.length, source: opts.source ?? "export" },
    });
    return result;
  });
}

/**
 * A Zoho-only copy of an RFP worked in the app: closed as a duplicate, like a hand close for that
 * reason, and its imported decision and outcome removed so the bid counts once.
 */
function closeDuplicate(db: Db, dup_id: string, kept_id: string, actor_id: string, at: string, actor_type: "user" | "integration") {
  const dup = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, dup_id)).get();
  if (!dup) return;
  db.delete(bid_decisions).where(and(eq(bid_decisions.rfp_id, dup_id), inArray(bid_decisions.next_action, IMPORTED_DECISIONS))).run();
  db.delete(outcome_records).where(sql`${outcome_records.rfp_id} = ${dup_id} and ${outcome_records.confirmed_by} = ${ZOHO_IMPORT_ACTOR}`).run();
  db.update(rfp_opportunities).set({ zoho_rfp_record_id: null, updated_at: at }).where(eq(rfp_opportunities.rfp_id, dup_id)).run();
  if (dup.lifecycle_state === "cancelled_closed") return;
  crmMove(db, {
    rfp_id: dup_id,
    from: dup.lifecycle_state,
    to: "cancelled_closed",
    move: "crm_duplicate",
    actor_id,
    actor_type,
    reason: "It is a duplicate: the CRM record belongs to the RFP worked in the app",
    metadata: { via: "zoho_import", close_reason: "duplicate", duplicate_of: kept_id },
    patch: { next_action: null, blocker: null },
  });
}

/** "The CRM's Status is In Progress - Analyst Assigned.", in the CRM's own words, for the Reason column. */
function crmStatusWords(r: Pick<ZohoRecord, "status" | "disposition">): string {
  const status = r.status?.trim();
  const disposition = r.disposition?.trim();
  if (status && disposition) return `The CRM's Status is ${status}, and its Disposition (Won / Lost) is ${disposition}.`;
  if (status) return `The CRM's Status is ${status}.`;
  if (disposition) return `The CRM's Disposition (Won / Lost) is ${disposition}.`;
  return "The CRM has no Status for it yet.";
}

/**
 * D-437: a CRM stage move, through the one writer. A move the list refuses is left out and logged, so one
 * odd record never rolls back the rest of the import.
 */
function crmMove(
  db: Db,
  m: { rfp_id: string; from: RfpLifecycleState; to: RfpLifecycleState; move: MoveName; actor_id: string; actor_type: "user" | "integration"; reason: string; metadata: Record<string, unknown>; patch?: Partial<typeof rfp_opportunities.$inferInsert> },
): void {
  try {
    transition(db, { rfp_id: m.rfp_id, from: m.from, to: m.to, move: m.move, correlation_id: m.rfp_id, actor_id: m.actor_id, actor_type: m.actor_type, reason: m.reason, metadata: m.metadata, patch: m.patch });
  } catch (e) {
    if (!(e instanceof MoveRefused)) throw e;
    log.warn("crm", "the CRM import left a stage move out", { rfp_id: m.rfp_id, from: m.from, to: m.to, reason: e.message });
  }
}

/**
 * The imported pursue or pass decision, and the outcome for a closed bid. Rows this importer
 * wrote before are replaced, so a re-import follows Zoho; a person's own rows are never touched.
 */
function writeDecisionAndOutcome(db: Db, rfp_id: string, r: ZohoRecord, p: CrmPlacement, owner: string | null, at: string) {
  const count = (table: "bid_decisions" | "outcome_records") =>
    db.all<{ n: number }>(sql`select count(*) as n from ${sql.identifier(table)} where rfp_id = ${rfp_id}`)[0]?.n ?? 0;
  db.delete(bid_decisions)
    .where(and(eq(bid_decisions.rfp_id, rfp_id), inArray(bid_decisions.next_action, IMPORTED_DECISIONS)))
    .run();
  const hasPersonDecision = count("bid_decisions") > 0;
  if (!hasPersonDecision && p.decision_state !== "not_started") {
    db.insert(bid_decisions)
      .values({
        rfp_id,
        decision: p.decision_state,
        decision_source: "owner_pre_decided",
        decision_owner_id: owner ?? ZOHO_IMPORT_ACTOR,
        decided_at: r.created_at ?? at,
        rationale:
          p.decision_state === "no_pursue"
            ? r.reason_for_pass
              ? `Reason for pass: ${r.reason_for_pass}. Passed in the CRM.`
              : "Passed in the CRM."
            : "Pursued in the CRM, before this app.",
        system_recommendation: p.decision_state,
        next_action: IMPORTED_DECISION,
      })
      .run();
  }

  db.delete(outcome_records).where(sql`${outcome_records.rfp_id} = ${rfp_id} and ${outcome_records.confirmed_by} = ${ZOHO_IMPORT_ACTOR}`).run();
  const hasPersonOutcome = count("outcome_records") > 0;
  if (p.final_outcome && !hasPersonOutcome) {
    db.insert(outcome_records)
      .values({
        rfp_id,
        rfp_disposition: r.disposition,
        reconciliation_status: "aligned",
        final_outcome: p.final_outcome,
        confirmed_by: ZOHO_IMPORT_ACTOR,
        // When Zoho doesn't say when the outcome came, the submission date places it in its quarter.
        confirmed_at: r.submission_date ?? r.submission_deadline ?? r.modified_at ?? at,
      })
      .run();
  }
}
