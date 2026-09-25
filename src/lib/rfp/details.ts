import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ENTITY, LINE_OF_BUSINESS, RFX_TYPE, type Entity, type LineOfBusiness, type RfxType } from "@/lib/domain/enums";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { dayInZone, instantOrNull, readInstant, timeInZone, validZone, zoneOr } from "@/lib/time/zone";

/**
 * The RFP's own details, edited by a person from the header: name, issuer, solicitation
 * number, line of business, entity, the due date and its zone, and the questions deadline.
 * Extraction and the Zoho import fill these first; this is where someone fixes them. Once
 * edited, the RFP counts as the app's, so a Zoho re-import only fills what is still blank.
 */

export interface RfpDetailsInput {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
  solicitation_number: string;
  line_of_business: string;
  entity: string;
  /** `datetime-local` wall time ("2026-10-03T14:00"), read in `submission_timezone` (TSI's when none). Blank clears it. */
  submission_deadline: string;
  submission_timezone: string;
  questions_deadline: string;
  /** Set-aside M15: Zoho's RFP Type. Blank clears it; left out, it stays as it is. */
  rfx_type?: string;
  actor_id: string;
}

export type RfpDetailsResult = { ok: true; message: string; changed: string[] } | { ok: false; message: string };

const clean = (v: string) => v.trim().replace(/\s+/g, " ");

/** An instant as the `datetime-local` value a person edits, in the RFP's zone. */
export function wallInput(iso: string | null | undefined, zone: string | null | undefined): string {
  const at = readInstant(iso ?? null, zone);
  if (!at) return "";
  const z = zoneOr(zone);
  return `${dayInZone(at, z)}T${timeInZone(at, z).slice(0, 5)}`;
}

export function updateRfpDetails(db: Db, input: RfpDetailsInput, now: Date = new Date()): RfpDetailsResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP doesn't exist." };
  const rfp_name = clean(input.rfp_name);
  const issuer_name = clean(input.issuer_name);
  if (!rfp_name) return { ok: false, message: "The RFP needs a name." };
  if (!issuer_name) return { ok: false, message: "Name the issuer." };
  if (!LINE_OF_BUSINESS.includes(input.line_of_business as LineOfBusiness)) return { ok: false, message: "Pick a line of business." };
  if (!ENTITY.includes(input.entity as Entity)) return { ok: false, message: "Pick the entity that bids." };
  const zone = input.submission_timezone.trim() || null;
  if (zone && !validZone(zone)) return { ok: false, message: "Pick a time zone from the list." };
  const due = input.submission_deadline.trim();
  const dueIso = due ? instantOrNull(due, zone) : null;
  if (due && !dueIso) return { ok: false, message: "Enter the due date and time." };
  const qs = input.questions_deadline.trim();
  const qsIso = qs ? instantOrNull(qs, zone) : null;
  if (qs && !qsIso) return { ok: false, message: "Enter the questions deadline as a date and time." };
  const rfx = input.rfx_type?.trim();
  if (rfx && !(RFX_TYPE as readonly string[]).includes(rfx)) return { ok: false, message: "Pick an RFP type from the list." };

  const next = {
    rfp_name,
    issuer_name,
    solicitation_number: clean(input.solicitation_number) || null,
    line_of_business: input.line_of_business as LineOfBusiness,
    entity: input.entity as Entity,
    submission_timezone: zone,
    // An unchanged wall time keeps the stored value, so opening and saving never shifts a date.
    submission_deadline: due && due === wallInput(rfp.submission_deadline, rfp.submission_timezone) && zone === rfp.submission_timezone ? rfp.submission_deadline : dueIso,
    ...(input.rfx_type === undefined ? {} : { rfx_type: (rfx || null) as RfxType | null }),
    questions_deadline: qs && qs === wallInput(rfp.questions_deadline, rfp.submission_timezone) && zone === rfp.submission_timezone ? rfp.questions_deadline : qsIso,
  };
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) {
    const cur = rfp[k as keyof typeof rfp] ?? null;
    if (cur === v) continue;
    before[k] = cur;
    after[k] = v;
  }
  const changed = Object.keys(after);
  if (!changed.length) return { ok: true, message: "Nothing changed.", changed };
  db.update(rfp_opportunities).set({ ...after, updated_at: now.toISOString() }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
  db.insert(workflow_events)
    .values({
      correlation_id: rfp.rfp_id,
      rfp_id: rfp.rfp_id,
      event_type: "rfp.details_edited",
      actor_type: "user",
      actor_id: input.actor_id,
      reason: "Details edited from the RFP header.",
      related_object_type: "rfp_opportunity",
      related_object_id: rfp.rfp_id,
      metadata: { before, after },
    })
    .run();
  return { ok: true, message: "Saved the RFP details.", changed };
}
