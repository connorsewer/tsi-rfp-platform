"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { eq } from "drizzle-orm";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { DEMO_ACTOR_TYPE } from "@/lib/shell/actor";
import { acting, superAdmin, writer } from "@/lib/shell/me";
import { entityForLine, isEntity } from "@/lib/rfp/entity";
import { closeRfp, reopenRfp } from "@/lib/rfp/close";
import { decideMatch } from "@/lib/crm/match";
import { settlePastDeadline } from "@/lib/rfp/past-deadline";
import { updateRfpDetails } from "@/lib/rfp/details";
import { cleanLine } from "@/lib/shell/clean-text";
import { instantOrNull } from "@/lib/time/zone";

export interface CreateRfpResult {
  ok: boolean;
  error?: string;
  rfp_id?: string;
}

/** Minimal RFP row plus its append-only rfp.created event (AGENTS.md rule 7). */
export async function createRfp(formData: FormData): Promise<CreateRfpResult> {
  const rfp_name = cleanLine(formData.get("rfp_name"));
  const issuer_name = cleanLine(formData.get("issuer_name"));
  const lob = String(formData.get("line_of_business") ?? "");
  const entity = String(formData.get("entity") ?? "");
  const deadline = String(formData.get("submission_deadline") ?? "").trim();
  const timezone = String(formData.get("submission_timezone") ?? "").trim();

  if (!rfp_name) return { ok: false, error: "RFP name is required." };
  if (!issuer_name) return { ok: false, error: "Issuer is required." };
  if (!LINE_OF_BUSINESS.includes(lob as LineOfBusiness)) return { ok: false, error: "Pick a line of business." };
  if (deadline && !timezone) return { ok: false, error: "Pick the time zone the deadline is in." };

  const db = getDb();
  const rfp_id = crypto.randomUUID();
  await db.insert(rfp_opportunities).values({
    rfp_id,
    rfp_name,
    issuer_name,
    line_of_business: lob as LineOfBusiness,
    entity: isEntity(entity) ? entity : entityForLine(lob),
    submission_deadline: deadline ? zonedLocalToIso(deadline, timezone) : null,
    submission_timezone: timezone || null,
    next_action: "Acquire the package",
  });
  await db.insert(workflow_events).values({
    event_id: crypto.randomUUID(),
    correlation_id: rfp_id,
    rfp_id,
    event_type: "rfp.created",
    new_state: "package_acquisition",
    actor_type: DEMO_ACTOR_TYPE,
    actor_id: (await acting()),
    reason: "Created by hand in the command center.",
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
  });
  revalidatePath("/today");
  revalidatePath("/rfps");
  return { ok: true, rfp_id };
}

/**
 * `datetime-local` has no zone. Interpret it in the zone the user typed (IANA name or a label
 * such as "CST"); an unknown zone falls back to TSI's, the zone every reader uses for it (D-052),
 * and the row keeps the label so a human can correct it (BR-021).
 */
// Not exported: a "use server" module may only export async functions, and nothing outside
// this file calls it.
function zonedLocalToIso(local: string, timezone: string): string {
  return instantOrNull(local, timezone) ?? local;
}

/** The owner form's choice: blank keeps what's there, "none" clears it, anything else is a person. */
const pick = (chosen: string, current: string | null) => (chosen === "none" ? null : chosen || current);

export interface AssignOwnerResult {
  ok: boolean;
  error?: string;
}

/**
 * WO item 5. The command center's owner column says Unassigned until someone
 * answers this, so it is a form on the RFP header rather than a settings page.
 */
export async function assignOwner(formData: FormData): Promise<AssignOwnerResult> {
  const rfp_id = String(formData.get("rfp_id") ?? "");
  const owner = String(formData.get("opportunity_owner_id") ?? "").trim();
  const lead = String(formData.get("rfp_lead_id") ?? "").trim();
  const writer_id = String(formData.get("writer_id") ?? "").trim();
  const actor_id = await acting();
  if (!rfp_id) return { ok: false, error: "No RFP." };
  if (!owner && !lead && !writer_id) return { ok: false, error: "Name an owner, a lead or a writer." };

  const db = getDb();
  const before = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!before) return { ok: false, error: "That RFP does not exist." };

  await db
    .update(rfp_opportunities)
    .set({
      opportunity_owner_id: pick(owner, before.opportunity_owner_id),
      rfp_lead_id: pick(lead, before.rfp_lead_id),
      // D-149: the writer is the first proposal writer; any others stay after it.
      ...(writer_id ? { proposal_writer_ids: writer_id === "none" ? before.proposal_writer_ids.slice(1) : [writer_id, ...before.proposal_writer_ids.filter((w) => w !== writer_id)] } : {}),
      updated_at: new Date().toISOString(),
    })
    .where(eq(rfp_opportunities.rfp_id, rfp_id));

  await db.insert(workflow_events).values({
    event_id: crypto.randomUUID(),
    correlation_id: rfp_id,
    rfp_id,
    event_type: "rfp.owner_assigned",
    actor_type: DEMO_ACTOR_TYPE,
    actor_id,
    reason: "Owner and lead set from the RFP header.",
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
    metadata: {
      previous_owner_id: before.opportunity_owner_id,
      previous_lead_id: before.rfp_lead_id,
      opportunity_owner_id: pick(owner, before.opportunity_owner_id),
      rfp_lead_id: pick(lead, before.rfp_lead_id),
      ...(writer_id ? { previous_writer_ids: before.proposal_writer_ids, writer_id: writer_id === "none" ? null : writer_id } : {}),
    },
  });

  revalidatePath(`/rfps/${rfp_id}`);
  revalidatePath("/today");
  revalidatePath("/rfps");
  return { ok: true };
}

/** The RFP's name, issuer, solicitation number, line, entity, dates and the fields the CRM used to own, fixed from the header. */
export async function saveRfpDetails(formData: FormData): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const f = (k: string) => String(formData.get(k) ?? "");
  const has = (k: string) => formData.has(k);
  const list = (k: string) => (has(k) ? f(k).split(",").map((x) => x.trim()).filter(Boolean) : undefined);
  const rfp_id = f("rfp_id");
  const r = updateRfpDetails(getDb(), {
    rfp_id,
    rfp_name: f("rfp_name"),
    issuer_name: f("issuer_name"),
    solicitation_number: f("solicitation_number"),
    line_of_business: f("line_of_business"),
    entity: f("entity"),
    submission_deadline: f("submission_deadline"),
    submission_timezone: f("submission_timezone"),
    questions_deadline: f("questions_deadline"),
    rfx_type: f("rfx_type"),
    // AE-2: the fields that used to come only from the CRM. Left out of the form, each stays as it is.
    account_type: has("account_type") ? f("account_type") : undefined,
    estimated_annual_value: has("estimated_annual_value") ? f("estimated_annual_value") : undefined,
    estimated_total_value: has("estimated_total_value") ? f("estimated_total_value") : undefined,
    strategic_value: has("strategic_value") ? f("strategic_value") : undefined,
    complexity: has("complexity") ? f("complexity") : undefined,
    service_scope: list("service_scope"),
    proposal_writer_ids: list("proposal_writer_ids"),
    submission_method: list("submission_method"),
    actor_id: gate.me.actorId,
  });
  if (r.ok && r.changed.length) revalidatePath("/", "layout");
  return { ok: r.ok, message: r.message };
}

/** Close an RFP by hand (withdrew, cancelled, duplicate), or reopen one that was. */
export async function setRfpClosed(formData: FormData): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const f = (k: string) => String(formData.get(k) ?? "");
  const db = getDb();
  const r = f("reopen") === "1" ? reopenRfp(db, { rfp_id: f("rfp_id"), actor_id: gate.me.actorId }) : closeRfp(db, { rfp_id: f("rfp_id"), reason: f("reason"), note: f("note"), actor_id: gate.me.actorId, keep_rfp_id: f("keep_rfp_id") || undefined });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/** D-088: the deadline passed; a person says whether it went out, was withdrawn or never bid. */
export async function settlePastDeadlineAction(formData: FormData): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const f = (k: string) => String(formData.get(k) ?? "");
  const r = settlePastDeadline(getDb(), { rfp_id: f("rfp_id"), choice: f("choice"), note: f("note"), actor_id: gate.me.actorId });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

/** D-148: a person says whether a CRM record is an RFP started in the app. Same gate as closing a duplicate by hand. */
/** D-148. Any writer answers: it's the person working the RFP who knows whether the record is theirs. */
export async function decideCrmMatchAction(formData: FormData): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const f = (k: string) => String(formData.get(k) ?? "");
  const choice = f("choice");
  if (choice !== "same" && choice !== "different") return { ok: false, message: "Pick whether they're the same RFP." };
  const r = decideMatch(getDb(), { zoho_record_id: f("zoho_record_id"), rfp_id: f("rfp_id"), same: choice === "same", actor_id: gate.me.actorId });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}
