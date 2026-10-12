import type { Db } from "@/lib/domain/db";
import { siteUrl } from "@/lib/email/mailer";
import { emailLink } from "@/lib/email/send";
import { createRouteLink, routeNote } from "./route-link";

/** D-176. What the router sends: the note to paste, the link alone, and whether email already took it. */
export interface RouteShare {
  to: string;
  subject: string;
  note: string;
  path: string;
  expires_at: string;
  emailed_to: string | null;
  /** Why email didn't take it, when email is on. */
  email_note: string | null;
}

/**
 * D-176: the link and note for a routed item, emailed too when email is on. The note's link opens
 * at the site's address (APP_URL, or Railway's); with neither, the page draws it from its own.
 * A link's token is the button's alone: the intake acts hand this back to the person at the button
 * and to nobody else (WO-ask, conversion slice D).
 */
export async function shareRoute(db: Db, intake_event_id: string, actor_id: string): Promise<RouteShare | { error: string }> {
  const made = createRouteLink(db, { intake_event_id, requested_by: actor_id });
  if (!made.ok) return { error: made.message };
  const sent = await emailLink(db, {
    kind: "intake_route",
    person_id: made.request.reviewer_person_id,
    path: made.path,
    requested_by: actor_id,
    review_ids: [made.request.review_id],
    due_at: made.request.due_at,
    expires_at: made.expires_at,
    topic: made.subject.replace(/^For your review: /, ""),
    body: made.note_body,
  });
  const url = `${siteUrl(process.env) ?? ""}${made.path}`;
  return {
    to: made.to_name,
    subject: made.subject,
    note: routeNote(made.note_body, { url, expires_at: made.expires_at, from_name: made.from_name }),
    path: made.path,
    expires_at: made.expires_at,
    emailed_to: sent.sent ? sent.to : null,
    email_note: sent.sent || sent.why === "off" ? null : sent.why === "no_address" ? `${made.to_name} has no email address on People, so nothing was emailed.` : `The email didn't go (${sent.message}).`,
  };
}
