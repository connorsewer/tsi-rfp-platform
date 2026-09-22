"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { eq } from "drizzle-orm";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID, DEMO_ACTOR_TYPE } from "@/lib/shell/actor";

export interface CreateRfpResult {
  ok: boolean;
  error?: string;
  rfp_id?: string;
}

/** Minimal RFP row plus its append-only rfp.created event (AGENTS.md rule 7). */
export async function createRfp(formData: FormData): Promise<CreateRfpResult> {
  const rfp_name = String(formData.get("rfp_name") ?? "").trim();
  const issuer_name = String(formData.get("issuer_name") ?? "").trim();
  const lob = String(formData.get("line_of_business") ?? "");
  const deadline = String(formData.get("submission_deadline") ?? "").trim();
  const timezone = String(formData.get("submission_timezone") ?? "").trim();

  if (!rfp_name) return { ok: false, error: "Name is required." };
  if (!issuer_name) return { ok: false, error: "Issuer is required." };
  if (!LINE_OF_BUSINESS.includes(lob as LineOfBusiness)) return { ok: false, error: "Pick a line of business." };

  const db = getDb();
  const rfp_id = crypto.randomUUID();
  await db.insert(rfp_opportunities).values({
    rfp_id,
    rfp_name,
    issuer_name,
    line_of_business: lob as LineOfBusiness,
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
    actor_id: DEMO_ACTOR_ID,
    reason: "Created by hand in the command center.",
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
  });
  revalidatePath("/work");
  revalidatePath("/rfps");
  return { ok: true, rfp_id };
}

/**
 * `datetime-local` has no zone. Interpret it in the zone the user typed (IANA name, e.g.
 * "America/Regina"); a missing or unknown zone falls back to UTC and the row keeps the label
 * so a human can correct it (BR-021: never assume a zone silently).
 */
// Not exported: a "use server" module may only export async functions, and nothing outside
// this file calls it. (Day-1 review C1 still applies to how the value is stored.)
function zonedLocalToIso(local: string, timezone: string): string {
  const utcGuess = new Date(`${local}Z`);
  if (Number.isNaN(utcGuess.getTime())) return local;
  let zone = timezone;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    zone = "UTC";
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(utcGuess)
      .map((p) => [p.type, p.value]),
  );
  const asIfZone = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offsetMs = asIfZone - utcGuess.getTime();
  return new Date(utcGuess.getTime() - offsetMs).toISOString();
}

export interface AssignOwnerResult {
  ok: boolean;
  error?: string;
}

/**
 * WO item 5. The command center's owner column says Unassigned until someone
 * answers this, so it is a form on the RFP header rather than a settings page.
 *
 * NOTE for the coordinator: the event type `rfp.owner_assigned` is not yet in
 * `WORKFLOW_EVENT_TYPES` (enums.ts is a shared contract, so this builder did not
 * add it). One line is needed there; the column is free text, so this works
 * meanwhile, and the timeline's event-family filter already groups it under `rfp`.
 */
export async function assignOwner(formData: FormData): Promise<AssignOwnerResult> {
  const rfp_id = String(formData.get("rfp_id") ?? "");
  const owner = String(formData.get("opportunity_owner_id") ?? "").trim();
  const lead = String(formData.get("rfp_lead_id") ?? "").trim();
  const actor_id = String(formData.get("actor_id") ?? "").trim() || DEMO_ACTOR_ID;
  if (!rfp_id) return { ok: false, error: "No RFP." };
  if (!owner && !lead) return { ok: false, error: "Name an owner, a lead, or both." };

  const db = getDb();
  const before = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!before) return { ok: false, error: "That RFP does not exist." };

  await db
    .update(rfp_opportunities)
    .set({
      opportunity_owner_id: owner || before.opportunity_owner_id,
      rfp_lead_id: lead || before.rfp_lead_id,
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
      opportunity_owner_id: owner || before.opportunity_owner_id,
      rfp_lead_id: lead || before.rfp_lead_id,
    },
  });

  revalidatePath(`/rfps/${rfp_id}`);
  revalidatePath("/work");
  revalidatePath("/rfps");
  return { ok: true };
}
