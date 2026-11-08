import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { practice_rfps, rfp_opportunities, submission_authorizations, submission_receipts, workflow_events } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";
import { packageChecksum } from "./submission";

/**
 * D-438, read only: what the status backfill would do, and which open RFPs the submission download guard
 * (Connor's choice A) would stop. Working-copy downloads stay free. Nothing here writes.
 *
 * - used: an authorization a receipt followed, with no later authorization before the receipt.
 * - revoked: an authorization a later one replaced, or one on an RFP that closed with no receipt.
 * - On an open RFP, the current authorization is "before the checksum change" when it was recorded before the
 *   #943 deploy (Word export ids changed the stored package checksum once), so it is never judged against a
 *   checksum made after it. Otherwise it is stale when the package files changed since, or when a person
 *   edited, wrote, approved or sent back an answer since (library carry and tidy-ups do not count).
 */

/** The #943 deploy (main 019b258d), 2026-11-08 12:48Z. */
export const CHECKSUM_CHANGE_AT = "2026-11-08T12:48:00.000Z";

const PERSON_ANSWER_EVENTS = new Set(["response_item.edited", "response_item.written", "response_item.approved", "response_item.sent_back"]);

export interface AuthDriftRow {
  rfp_id: string;
  name: string;
  stage: string;
  practice: boolean;
  submission_authorization_id: string;
  authorized_at: string;
  /** What the backfill would set, or, for the current authorization on an open RFP, what the guard would say. */
  becomes: "used" | "revoked_replaced" | "revoked_closed" | "before_checksum_change" | "package_changed" | "answers_changed" | "current";
  /** Answers a person changed since, for answers_changed. */
  answers_changed: number;
}

export function authorizationDrift(db: Db): AuthDriftRow[] {
  const practice = new Set(db.select({ id: practice_rfps.rfp_id }).from(practice_rfps).all().map((r) => r.id));
  const auths = db.select().from(submission_authorizations).orderBy(asc(submission_authorizations.authorized_at)).all();
  const receipts = db.select().from(submission_receipts).all();
  const out: AuthDriftRow[] = [];
  const byRfp = new Map<string, typeof auths>();
  for (const a of auths) byRfp.set(a.rfp_id, [...(byRfp.get(a.rfp_id) ?? []), a]);
  for (const [rfp_id, list] of byRfp) {
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
    if (!rfp) continue;
    const mine = receipts.filter((r) => r.rfp_id === rfp_id);
    list.forEach((a, i) => {
      const next = list[i + 1];
      const row = (becomes: AuthDriftRow["becomes"], answers_changed = 0): AuthDriftRow => ({
        rfp_id, name: rfp.rfp_name, stage: rfp.lifecycle_state, practice: practice.has(rfp_id), submission_authorization_id: a.submission_authorization_id, authorized_at: a.authorized_at, becomes, answers_changed,
      });
      const used = mine.some((r) => r.submitted_at >= a.authorized_at && (!next || r.submitted_at < next.authorized_at));
      if (used) return out.push(row("used"));
      if (next) return out.push(row("revoked_replaced"));
      if (isClosed(rfp.lifecycle_state)) return out.push(row("revoked_closed"));
      if (a.authorized_at < CHECKSUM_CHANGE_AT) return out.push(row("before_checksum_change"));
      if (a.package_checksum !== packageChecksum(db, rfp_id).checksum) return out.push(row("package_changed"));
      const changed = db
        .select({ type: workflow_events.event_type, actor_type: workflow_events.actor_type, at: workflow_events.event_at })
        .from(workflow_events)
        .where(eq(workflow_events.rfp_id, rfp_id))
        .all()
        .filter((e) => e.actor_type === "user" && PERSON_ANSWER_EVENTS.has(e.type) && e.at > a.authorized_at).length;
      out.push(row(changed ? "answers_changed" : "current", changed));
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.authorized_at.localeCompare(b.authorized_at));
}
