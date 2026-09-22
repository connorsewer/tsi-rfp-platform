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
export function zonedLocalToIso(local: string, timezone: string): string {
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
