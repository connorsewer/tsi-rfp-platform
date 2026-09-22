"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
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
    submission_deadline: deadline ? new Date(deadline).toISOString() : null,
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
