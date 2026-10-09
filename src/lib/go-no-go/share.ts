import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, review_requests } from "@/lib/domain/schema";
import { createReviewRequest, revokeReviewRequest } from "@/lib/review/review-links";
import { goNoGoVersion, latestGoNoGo } from "./store";

/**
 * A go/no-go summary shared with one person by a D-018 review link (target `go_no_go_summary`):
 * no account, read only, one frozen version. The link names the RFP and the version's event
 * sequence; `/r/<token>` draws that version from its event, checked against its hash, as plain
 * text with its sources unlinked. The token is returned once and only its hash is kept. A new
 * link for the same person withdraws their earlier ones on the RFP, so one link each is live.
 * The person has to be on the People list (D-176). Nothing is sent: the maker pastes the link.
 */

export type Shared = { ok: true; path: string; review_id: string; to_name: string; expires_at: string; sequence: number } | { ok: false; message: string };

export function shareGoNoGo(db: Db, input: { rfp_id: string; person_id: string; requested_by: string; sequence?: number; now?: Date }): Shared {
  const version = input.sequence == null ? latestGoNoGo(db, input.rfp_id) : goNoGoVersion(db, input.rfp_id, input.sequence);
  if (!version) return { ok: false, message: "Make the summary first. A link shares one version of it." };
  const person = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!person) return { ok: false, message: "Choose someone on the People list." };
  const now = input.now ?? new Date();
  for (const open of db
    .select({ review_id: review_requests.review_id })
    .from(review_requests)
    .where(and(eq(review_requests.target_type, "go_no_go_summary"), eq(review_requests.target_id, input.rfp_id), eq(review_requests.reviewer_person_id, person.person_id), eq(review_requests.status, "open")))
    .all()) {
    revokeReviewRequest(db, { review_id: open.review_id, actor_id: input.requested_by, reason: "A new link replaced it.", now });
  }
  const made = createReviewRequest(db, {
    target_type: "go_no_go_summary",
    target_id: input.rfp_id,
    version: version.sequence,
    reviewer_person_id: person.person_id,
    requested_by: input.requested_by,
    requested_action: "Read the go/no-go summary.",
    now,
  });
  if (!made.ok) return made;
  return { ok: true, path: made.path, review_id: made.request.review_id, to_name: person.name, expires_at: made.request.expires_at, sequence: version.sequence };
}

/** Withdraws one of this RFP's summary links. */
export function unshareGoNoGo(db: Db, input: { rfp_id: string; review_id: string; actor_id: string; now?: Date }): { ok: boolean; message: string } {
  const row = db.select().from(review_requests).where(eq(review_requests.review_id, input.review_id)).get();
  if (!row || row.target_type !== "go_no_go_summary" || row.target_id !== input.rfp_id) return { ok: false, message: "That isn't a link to this RFP's summary." };
  const r = revokeReviewRequest(db, { review_id: input.review_id, actor_id: input.actor_id, now: input.now });
  return { ok: r.ok, message: r.message };
}

export interface SummaryLink {
  review_id: string;
  person: string;
  sequence: number | null;
  made_by: string;
  made_at: string;
  expires_at: string;
  state: "open" | "expired" | "revoked";
}

/** The RFP's summary links, newest first, for the summary page. No token: only its hash is kept. */
export function goNoGoLinks(db: Db, rfp_id: string, now = new Date()): SummaryLink[] {
  return db
    .select({ r: review_requests, person: people.name })
    .from(review_requests)
    .innerJoin(people, eq(people.person_id, review_requests.reviewer_person_id))
    .where(and(eq(review_requests.target_type, "go_no_go_summary"), eq(review_requests.target_id, rfp_id)))
    .orderBy(desc(review_requests.created_at))
    .all()
    .map(({ r, person }) => ({
      review_id: r.review_id,
      person,
      sequence: r.version,
      made_by: r.requested_by,
      made_at: r.created_at,
      expires_at: r.expires_at,
      state: r.status === "revoked" ? "revoked" : r.status === "open" && new Date(r.expires_at).getTime() <= now.getTime() ? "expired" : "open",
    }));
}
