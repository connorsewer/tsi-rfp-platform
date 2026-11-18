import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { rfp_opportunities } from "@/lib/domain/schema";
import { storedInstant } from "@/lib/time/zone";
import { entityForLine, isEntity } from "./entity";

/** An RFP made by hand: its name, issuer and line, and its deadline in the zone the person typed. */
export interface NewRfp {
  rfp_name: string;
  issuer_name: string;
  line_of_business: string;
  entity: string;
  /** `datetime-local`, with no zone. */
  submission_deadline: string;
  submission_timezone: string;
}

export type CreateRfpResult = { ok: true; rfp_id: string; message: string } | { ok: false; message: string };

/**
 * `datetime-local` has no zone. Interpret it in the zone the user typed (IANA name or a label
 * such as "CST"); an unknown zone falls back to TSI's, the zone every reader uses for it (D-052),
 * and the row keeps the label so a human can correct it (BR-021). A day with no time (Ask can send one) reads as
 * noon on that clock, as every page reads a bare day (D-164). Null when it reads nothing: the row is never written with it.
 */
const zonedLocalToIso = (local: string, timezone: string): string | null => storedInstant(local, timezone);

/** The first check of a new RFP, shared by its card's preview and the act: a sentence when something is missing. */
export function newRfpProblem(r: NewRfp): string | null {
  if (!r.rfp_name.trim()) return "RFP name is required.";
  if (!r.issuer_name.trim()) return "Issuer is required.";
  if (!LINE_OF_BUSINESS.includes(r.line_of_business as LineOfBusiness)) return "Choose a line of business.";
  if (r.submission_deadline.trim() && !r.submission_timezone.trim()) return "Choose the time zone the deadline is in.";
  if (r.submission_deadline.trim() && !zonedLocalToIso(r.submission_deadline.trim(), r.submission_timezone.trim())) return "Enter the deadline as a date, or a date and time.";
  return null;
}

/** An RFP already on file with the same name and issuer: a card says so, since a re-bid can share both. */
export const sameRfp = (db: Db, r: Pick<NewRfp, "rfp_name" | "issuer_name">) =>
  db
    .select({ id: rfp_opportunities.rfp_id })
    .from(rfp_opportunities)
    .where(and(eq(rfp_opportunities.rfp_name, r.rfp_name.trim()), eq(rfp_opportunities.issuer_name, r.issuer_name.trim())))
    .get() ?? null;


/** Minimal RFP row plus its append-only rfp.created event (AGENTS.md rule 7). */
export function createRfpRow(db: Db, r: NewRfp & { actor_id: string }): CreateRfpResult {
  const problem = newRfpProblem(r);
  if (problem) return { ok: false, message: problem };
  const deadline = r.submission_deadline.trim();
  const timezone = r.submission_timezone.trim();
  const rfp_id = crypto.randomUUID();
  db.insert(rfp_opportunities)
    .values({
      rfp_id,
      rfp_name: r.rfp_name.trim(),
      issuer_name: r.issuer_name.trim(),
      line_of_business: r.line_of_business as LineOfBusiness,
      entity: isEntity(r.entity) ? r.entity : entityForLine(r.line_of_business),
      submission_deadline: deadline ? zonedLocalToIso(deadline, timezone) : null,
      submission_timezone: timezone || null,
      next_action: "Acquire the package",
    })
    .run();
  recordEvent(db, {
    event_id: crypto.randomUUID(),
    correlation_id: rfp_id,
    rfp_id,
    event_type: "rfp.created",
    new_state: "package_acquisition",
    actor_type: "user",
    actor_id: r.actor_id,
    reason: "Created by hand in the command center.",
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
  });
  return { ok: true, rfp_id, message: `Added ${r.rfp_name.trim()}.` };
}
