import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ACCOUNT_TYPE, COMPLEXITY, ENTITY, LINE_OF_BUSINESS, RFX_TYPE, STRATEGIC_VALUE, SUBMISSION_METHOD, type Entity, type LineOfBusiness, type RfxType } from "@/lib/domain/enums";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { dayInZone, instantOrNull, readInstant, timeInZone, validZone, zoneOr } from "@/lib/time/zone";
import { recordEvent } from "@/lib/domain/events";
import { cleanLine } from "@/lib/shell/clean-text";

/**
 * The RFP's own details, edited by a person from the header: name, issuer, solicitation
 * number, line of business, entity, the due date and its zone, and the questions deadline.
 * Extraction and the CRM import fill these first; this is where someone fixes them. Once
 * edited, the RFP counts as the app's, so a CRM re-import only fills what is still blank.
 *
 * Account type, estimated values, strategic value, complexity, service
 * scope, proposal writers and submission method came only from the CRM; they are edited here the
 * same way. Each is optional in the input: left out, it stays as it is.
 */

export interface RfpDetailsInput {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
  /** D-219. The buyer's short name ("FAU"). Blank clears it; left out, it stays as it is. */
  client_short_name?: string;
  solicitation_number: string;
  line_of_business: string;
  entity: string;
  /** `datetime-local` wall time ("2026-10-03T14:00"), read in `submission_timezone` (TSI's when none). Blank clears it. */
  submission_deadline: string;
  submission_timezone: string;
  questions_deadline: string;
  /** The CRM's RFP Type. Blank clears it; left out, it stays as it is. */
  rfx_type?: string;
  /** ACCOUNT_TYPE. Left out, it stays as it is; so does every field below. */
  account_type?: string;
  /** Dollars as typed ("1,200,000", "$950000"). Blank clears it. */
  estimated_annual_value?: string;
  estimated_total_value?: string;
  strategic_value?: string;
  /** COMPLEXITY, stored as `complexity_candidate`. */
  complexity?: string;
  /** What TSI would do, in the team's words ("Early out", "Bad debt"). */
  service_scope?: string[];
  proposal_writer_ids?: string[];
  submission_method?: string[];
  actor_id: string;
}

export type RfpDetailsResult = { ok: true; message: string; changed: string[] } | { ok: false; message: string };

const clean = (v: string) => v.trim().replace(/\s+/g, " ");

/** D-219. A short name is a few letters or words ("FAU", "Maple Ridge"), never a sentence. */
export const CLIENT_SHORT_NAME_MAX = 40;

/** Where a value typed here came from, for the tier's evidence (tier.ts reads `value_source`). */
export const VALUE_SET_IN_APP = "Entered in the app";

/** "$1,200,000", "950000.50" as dollars; blank as null; anything else as undefined (refused). */
export function readUsd(s: string): number | null | undefined {
  const t = s.trim().replace(/^\$/, "").replace(/,/g, "").trim();
  if (!t) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  return Number(t);
}

const cleanList = (xs: string[]) => [...new Set(xs.map(clean).filter(Boolean))];
const same = (a: unknown, b: unknown) => (Array.isArray(a) || Array.isArray(b) ? JSON.stringify(a ?? []) === JSON.stringify(b ?? []) : a === b);

/** An instant as the `datetime-local` value a person edits, in the RFP's zone. */
export function wallInput(iso: string | null | undefined, zone: string | null | undefined): string {
  const at = readInstant(iso ?? null, zone);
  if (!at) return "";
  const z = zoneOr(zone);
  return `${dayInZone(at, z)}T${timeInZone(at, z).slice(0, 5)}`;
}

/** What a save would change, column by column, without writing anything: Ask's card shows it before anyone presses. */
export type RfpDetailsPlan = { ok: true; rfp: typeof rfp_opportunities.$inferSelect; before: Record<string, unknown>; after: Record<string, unknown> } | { ok: false; message: string };

export function planRfpDetails(db: Db, input: Omit<RfpDetailsInput, "actor_id">): RfpDetailsPlan {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  const rfp_name = clean(input.rfp_name);
  const issuer_name = clean(input.issuer_name);
  if (!rfp_name) return { ok: false, message: "The RFP needs a name." };
  if (!issuer_name) return { ok: false, message: "Name the issuer." };
  if (!LINE_OF_BUSINESS.includes(input.line_of_business as LineOfBusiness)) return { ok: false, message: "Choose a line of business." };
  if (!ENTITY.includes(input.entity as Entity)) return { ok: false, message: "Choose the entity that bids." };
  const zone = input.submission_timezone.trim() || null;
  if (zone && !validZone(zone)) return { ok: false, message: "Choose a time zone from the list." };
  const due = input.submission_deadline.trim();
  const dueIso = due ? instantOrNull(due, zone) : null;
  if (due && !dueIso) return { ok: false, message: "Enter the due date and time." };
  const qs = input.questions_deadline.trim();
  const qsIso = qs ? instantOrNull(qs, zone) : null;
  if (qs && !qsIso) return { ok: false, message: "Enter the questions deadline as a date and time." };
  const short = input.client_short_name === undefined ? undefined : cleanLine(input.client_short_name);
  if (short && short.length > CLIENT_SHORT_NAME_MAX) return { ok: false, message: `Keep the short name to ${CLIENT_SHORT_NAME_MAX} characters, like FAU.` };
  const rfx = input.rfx_type?.trim();
  if (rfx && !(RFX_TYPE as readonly string[]).includes(rfx)) return { ok: false, message: "Choose an RFP type from the list." };
  if (input.account_type !== undefined && !(ACCOUNT_TYPE as readonly string[]).includes(input.account_type)) return { ok: false, message: "Choose an account type from the list." };
  if (input.strategic_value !== undefined && !(STRATEGIC_VALUE as readonly string[]).includes(input.strategic_value)) return { ok: false, message: "Choose a strategic value from the list." };
  if (input.complexity !== undefined && !(COMPLEXITY as readonly string[]).includes(input.complexity)) return { ok: false, message: "Choose a complexity from the list." };
  const annual = input.estimated_annual_value === undefined ? undefined : readUsd(input.estimated_annual_value);
  const total = input.estimated_total_value === undefined ? undefined : readUsd(input.estimated_total_value);
  if ((input.estimated_annual_value !== undefined && annual === undefined) || (input.estimated_total_value !== undefined && total === undefined)) {
    return { ok: false, message: "Enter an estimated value in dollars, like 1,200,000." };
  }
  const methods = input.submission_method === undefined ? undefined : cleanList(input.submission_method);
  if (methods?.some((m) => !(SUBMISSION_METHOD as readonly string[]).includes(m))) return { ok: false, message: "Pick submission methods from the list." };
  const writers = input.proposal_writer_ids === undefined ? undefined : cleanList(input.proposal_writer_ids);
  if (writers?.length) {
    // A writer already on the RFP stays, even one the roster no longer lists.
    const known = new Set([...rfp.proposal_writer_ids, ...db.select({ id: people.person_id }).from(people).where(inArray(people.person_id, writers)).all().map((p) => p.id)]);
    if (writers.some((w) => !known.has(w))) return { ok: false, message: "Pick proposal writers from the roster." };
  }

  const next = {
    rfp_name,
    issuer_name,
    ...(short === undefined ? {} : { client_short_name: short || null }),
    solicitation_number: clean(input.solicitation_number) || null,
    line_of_business: input.line_of_business as LineOfBusiness,
    entity: input.entity as Entity,
    submission_timezone: zone,
    // An unchanged wall time keeps the stored value, so opening and saving never shifts a date.
    submission_deadline: due && due === wallInput(rfp.submission_deadline, rfp.submission_timezone) && zone === rfp.submission_timezone ? rfp.submission_deadline : dueIso,
    ...(input.rfx_type === undefined ? {} : { rfx_type: (rfx || null) as RfxType | null }),
    questions_deadline: qs && qs === wallInput(rfp.questions_deadline, rfp.submission_timezone) && zone === rfp.submission_timezone ? rfp.questions_deadline : qsIso,
    ...(input.account_type === undefined ? {} : { account_type: input.account_type as (typeof ACCOUNT_TYPE)[number] }),
    ...(annual === undefined ? {} : { estimated_annual_value_usd: annual }),
    ...(total === undefined ? {} : { estimated_total_value_usd: total }),
    ...(input.strategic_value === undefined ? {} : { strategic_value: input.strategic_value as (typeof STRATEGIC_VALUE)[number] }),
    ...(input.complexity === undefined ? {} : { complexity_candidate: input.complexity as (typeof COMPLEXITY)[number] }),
    ...(input.service_scope === undefined ? {} : { service_scope: cleanList(input.service_scope) }),
    ...(writers === undefined ? {} : { proposal_writer_ids: writers }),
    ...(methods === undefined ? {} : { submission_method: methods }),
  };
  // A value a person typed is theirs, so the tier's evidence stops calling it the CRM's.
  const valueChanged = (annual !== undefined && annual !== rfp.estimated_annual_value_usd) || (total !== undefined && total !== rfp.estimated_total_value_usd);
  if (valueChanged) {
    const a = annual === undefined ? rfp.estimated_annual_value_usd : annual;
    const t = total === undefined ? rfp.estimated_total_value_usd : total;
    Object.assign(next, { value_source: a === null && t === null ? null : VALUE_SET_IN_APP });
  }
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) {
    const cur = rfp[k as keyof typeof rfp] ?? null;
    if (same(cur, v)) continue;
    before[k] = cur;
    after[k] = v;
  }
  return { ok: true, rfp, before, after };
}

export function updateRfpDetails(db: Db, input: RfpDetailsInput, now: Date = new Date()): RfpDetailsResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const plan = planRfpDetails(db, input);
  if (!plan.ok) return plan;
  const changed = writeDetails(db, plan, input.actor_id, "Details edited from the RFP header.", now);
  return { ok: true, message: changed.length ? "Saved the RFP details." : "Nothing changed.", changed };
}

/** The save and its `rfp.details_edited` record, which Undo this turn reverses (`./details-undo`). */
function writeDetails(db: Db, plan: Extract<RfpDetailsPlan, { ok: true }>, actor_id: string, reason: string, now: Date): string[] {
  const { rfp, after } = plan;
  const changed = Object.keys(after);
  if (!changed.length) return changed;
  db.update(rfp_opportunities).set({ ...after, updated_at: now.toISOString() }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
  recordEvent(db, {
    correlation_id: rfp.rfp_id,
    rfp_id: rfp.rfp_id,
    event_type: "rfp.details_edited",
    actor_type: "user",
    actor_id,
    reason,
    related_object_type: "rfp_opportunity",
    related_object_id: rfp.rfp_id,
    // WO-ask (slice D): the row's stamp before the save, so Undo this turn leaves the row exactly as it was.
    metadata: { before: plan.before, after, updated_at_before: rfp.updated_at, updated_at: now.toISOString() },
  });
  return changed;
}

/**
 * D-415. The client's short name alone, as a writer sets it on Draft › Proposal: stored as it
 * reads inside a sentence ("the City", "FAU"). Blank clears it. Nothing else on the RFP changes.
 */
export function planShortName(db: Db, rfp_id: string, value: string): RfpDetailsPlan {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  const short = cleanLine(value);
  if (short.length > CLIENT_SHORT_NAME_MAX) return { ok: false, message: `Keep the short name to ${CLIENT_SHORT_NAME_MAX} characters, like FAU.` };
  const next = short || null;
  if (next === (rfp.client_short_name ?? null)) return { ok: true, rfp, before: {}, after: {} };
  return { ok: true, rfp, before: { client_short_name: rfp.client_short_name ?? null }, after: { client_short_name: next } };
}

export function saveShortName(db: Db, input: { rfp_id: string; value: string; actor_id: string }, now: Date = new Date()): RfpDetailsResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const plan = planShortName(db, input.rfp_id, input.value);
  if (!plan.ok) return plan;
  const changed = writeDetails(db, plan, input.actor_id, "Short name set on Draft › Proposal.", now);
  return { ok: true, message: !changed.length ? "Nothing changed." : plan.after.client_short_name ? "Saved the short name." : "Cleared the short name.", changed };
}
