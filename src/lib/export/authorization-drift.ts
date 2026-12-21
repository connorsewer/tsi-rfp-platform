import { asc, eq } from "drizzle-orm";
import { liveReceipts } from "@/lib/export/receipts";
import type { Db } from "@/lib/domain/db";
import { practice_rfps, rfp_opportunities, submission_authorizations, workflow_events } from "@/lib/domain/schema";
import { isPerson } from "@/lib/domain/charge";
import { isClosed } from "@/lib/rfp/lifecycle";
import { latestAuthorization, packageChecksum } from "./submission";

/**
 * D-438, read only: what the status backfill would do, and which open RFPs the submission download guard
 * (Connor's choice A) would stop. Working-copy downloads stay free. Nothing here writes.
 *
 * - used: an authorization a receipt followed, with no later authorization before the receipt.
 * - revoked: an authorization a later one replaced, or the current one on an RFP that closed with no receipt.
 * - On an open RFP, the current authorization (the row latestAuthorization picks) is judged by
 *   `authorizationStale`, the one test the dry run and the D-438 guard both use.
 */

/** The #943 deploy (main 019b258d), 2026-11-08 12:48Z: Word export ids changed the stored package checksum once. */
export const CHECKSUM_CHANGE_AT = "2026-11-08T12:48:00.000Z";

/** The answer events a person's act writes. Any of them after an authorization means the answers changed. */
const ANSWER_EVENTS = new Set(["response_item.edited", "response_item.written", "response_item.approved", "response_item.sent_back", "response_item.draft_withdrawn", "response_item.drafted"]);

export type Staleness = "before_checksum_change" | "package_changed" | "answers_changed";

type Authorization = typeof submission_authorizations.$inferSelect;

/**
 * Why an RFP's current authorization no longer covers what would go out, or null when it still does:
 * - recorded before the #943 Word export change, so it is never judged against a checksum made after it;
 * - the package files changed since (packageChecksum; it throws when a package file is missing);
 * - a person changed an answer since. A person is read from the actor id (isPerson) and the stored actor
 *   type together, so a system id that looks like a name ("library.carry") does not count; library carries
 *   and tidy-ups do not count.
 * The D-438 guard calls this same function.
 */
export function authorizationStale(db: Db, auth: Authorization): Staleness | null {
  if (auth.authorized_at < CHECKSUM_CHANGE_AT) return "before_checksum_change";
  if (auth.package_checksum !== packageChecksum(db, auth.rfp_id).checksum) return "package_changed";
  return personAnswerChanges(db, auth) ? "answers_changed" : null;
}

/** How many answer acts a person made on the RFP after this authorization. */
export function personAnswerChanges(db: Db, auth: Pick<Authorization, "rfp_id" | "authorized_at">): number {
  return db
    .select({ type: workflow_events.event_type, actor_id: workflow_events.actor_id, actor_type: workflow_events.actor_type, at: workflow_events.event_at })
    .from(workflow_events)
    .where(eq(workflow_events.rfp_id, auth.rfp_id))
    .all()
    .filter((e) => e.at > auth.authorized_at && ANSWER_EVENTS.has(e.type) && isPerson(e.actor_id) && e.actor_type === "user").length;
}

export interface AuthDriftRow {
  rfp_id: string;
  name: string;
  stage: string;
  practice: boolean;
  submission_authorization_id: string;
  authorized_at: string;
  /** What the backfill would set, or, for the current authorization on an open RFP, what the guard would say. */
  becomes: "used" | "revoked_replaced" | "revoked_closed" | Staleness | "package_file_missing" | "current";
  /** Answer acts a person made since, for answers_changed. */
  answers_changed: number;
}

export function authorizationDrift(db: Db): AuthDriftRow[] {
  const practice = new Set(db.select({ id: practice_rfps.rfp_id }).from(practice_rfps).all().map((r) => r.id));
  const auths = db.select().from(submission_authorizations).orderBy(asc(submission_authorizations.authorized_at)).all();
  const receipts = liveReceipts(db);
  const out: AuthDriftRow[] = [];
  const byRfp = new Map<string, Authorization[]>();
  for (const a of auths) byRfp.set(a.rfp_id, [...(byRfp.get(a.rfp_id) ?? []), a]);
  for (const [rfp_id, all] of byRfp) {
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
    if (!rfp) continue;
    // "Current" is the row latestAuthorization picks, ties on authorized_at included; every other row came before it.
    const currentId = latestAuthorization(db, rfp_id)!.submission_authorization_id;
    const list = [...all.filter((a) => a.submission_authorization_id !== currentId), all.find((a) => a.submission_authorization_id === currentId)!];
    const mine = receipts.filter((r) => r.rfp_id === rfp_id);
    list.forEach((a, i) => {
      const next = list[i + 1];
      const row = (becomes: AuthDriftRow["becomes"]): AuthDriftRow => ({ rfp_id, name: rfp.rfp_name, stage: rfp.lifecycle_state, practice: practice.has(rfp_id), submission_authorization_id: a.submission_authorization_id, authorized_at: a.authorized_at, becomes, answers_changed: becomes === "answers_changed" ? personAnswerChanges(db, a) : 0 });
      const used = mine.some((r) => r.submitted_at >= a.authorized_at && (!next || r.submitted_at < next.authorized_at));
      if (used) return out.push(row("used"));
      if (next) return out.push(row("revoked_replaced"));
      if (isClosed(rfp.lifecycle_state)) return out.push(row("revoked_closed"));
      let stale: Staleness | null;
      try {
        stale = authorizationStale(db, a);
      } catch {
        // One RFP's missing package file must not stop the run.
        return out.push(row("package_file_missing"));
      }
      out.push(row(stale ?? "current"));
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.authorized_at.localeCompare(b.authorized_at));
}
