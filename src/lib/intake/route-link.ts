import { and, desc, eq, gte } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ROUTE_ANSWER } from "@/lib/domain/enums";
import { intake_events, people, review_requests, workflow_events } from "@/lib/domain/schema";
import { monthDay, weekdayMonthDay } from "@/lib/format/date";
import { label } from "@/components/rfp/labels";
import { bandFor } from "@/lib/draft/confidence";
import { actorName } from "@/lib/shell/people";
import { firstName } from "@/lib/text/first-name";
import { createReviewRequest, resolveReviewLink, revokeReviewRequest, type ReviewRequestRow } from "@/lib/review/review-links";
import { classificationFailures, intakeDetail, portalDocuments } from "./intake";
import { decisionItem } from "./intake-view";

/**
 * D-176. Routing an intake item reaches the person it goes to, whoever they are. The router gets
 * a link and a full note to paste into an email or Teams; with app email on (D-142) the same note
 * goes by email. The link opens the item for that person alone, with no account, and asks one
 * thing: pursue, pass, or someone else should look. The answer comes back to the router's Today.
 * The link is a D-018 review link (target `intake_event`), so expiry, withdrawal and the
 * reminder email all work as they do for expert questions.
 */

export type RouteAnswer = (typeof ROUTE_ANSWER)[number];

export const ROUTE_ANSWER_LABEL: Record<RouteAnswer, string> = {
  pursue: "Pursue it",
  pass: "Pass on it",
  not_mine: "Someone else should look",
};

/** What the router reads back: "Lucien says pursue". */
export const ROUTE_ANSWER_SAYS: Record<RouteAnswer, string> = {
  pursue: "says pursue",
  pass: "says pass",
  not_mine: "says it's not theirs",
};

/** The decision each answer points the router to. */
export const ROUTE_ANSWER_OUTCOME: Record<RouteAnswer, string> = {
  pursue: "converted_to_rfp_opportunity",
  pass: "passed_before_zoho",
  not_mine: "routed",
};

/** How long the person has to answer before the router's Today asks again. */
const ANSWER_DAYS = 2;
const DAY = 86_400_000;

/** Everything about the item a person needs to decide, in words. */
export interface RouteBrief {
  intake_event_id: string;
  subject: string;
  buyer: string | null;
  where: string | null;
  solicitation: string | null;
  due: string | null;
  notice_url: string | null;
  read: string | null;
  fit: string | null;
  notes: string | null;
  files: Array<{ name: string; checksum: string }>;
  portal_documents: Array<{ url: string; label: string }>;
  received: string;
}

export function routeBrief(db: Db, intake_event_id: string): RouteBrief | null {
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, intake_event_id)).get();
  if (!row) return null;
  const detail = intakeDetail(db, intake_event_id);
  const failed = classificationFailures(db).has(intake_event_id);
  // The fit line reads only for an open item; the person routed to is deciding it afresh.
  const item = decisionItem(db, { ...row, review_outcome: null }, failed);
  const read = row.classification !== "unclassified" && !failed && row.recommendation_rationale ? row.recommendation_rationale : null;
  const band = row.recommendation_confidence != null ? `, ${bandFor(row.recommendation_confidence)} confidence` : "";
  const portal = detail.portal;
  return {
    intake_event_id,
    subject: row.subject_line ?? "No subject",
    buyer: portal?.buyer || item.convert.issuer_name || row.sender_name || null,
    where: portal?.source_name ?? row.portal_name ?? (row.sender_name ? `Email from ${row.sender_name}` : null),
    solicitation: portal?.solicitation_number || item.convert.solicitation_number || null,
    due: item.convert.due_said ?? (portal?.due ? weekdayMonthDay(portal.due) : null),
    notice_url: portal?.url ?? null,
    read: read ? `${read} (${label(row.classification).toLowerCase()}${band})` : null,
    fit: item.fit?.full ?? null,
    notes: detail.notes,
    files: detail.files.map((f) => ({ name: f.original_filename, checksum: f.checksum })),
    portal_documents: portalDocuments(portal),
    received: row.received_datetime,
  };
}

/** The note's body: what it is and why it came to them. The link and sign-off are added by whoever sends it. */
export function routeNoteBody(brief: RouteBrief, input: { to_name: string; from_name: string; reason?: string | null }): string {
  const lines = [
    `Hi ${firstName(input.to_name)},`,
    "",
    `${input.from_name} routed this opportunity to you. Can you tell us whether TSI should pursue it?`,
    "",
    `What it is: ${brief.subject}`,
    brief.buyer && `Buyer: ${brief.buyer}`,
    brief.where && `Where it came from: ${brief.where}`,
    brief.solicitation && `Solicitation: ${brief.solicitation}`,
    brief.due && `Responses due: ${brief.due}`,
    brief.notice_url && `Notice: ${brief.notice_url}`,
    brief.read && `Our read: ${brief.read}`,
    brief.fit && `Past bids like this: ${brief.fit}`,
    brief.files.length ? `Files: ${brief.files.map((f) => f.name).join(", ")} (open them from the link)` : null,
    input.reason?.trim() ? `From ${firstName(input.from_name)}: ${input.reason.trim()}` : null,
  ];
  return lines.filter((l): l is string => typeof l === "string").join("\n");
}

/** The note to paste into an email or Teams: the body, the link, and how long it works. */
export function routeNote(body: string, input: { url: string; expires_at: string; from_name: string }): string {
  return `${body}\n\nSay pursue, pass, or that someone else should look, on any device: ${input.url}\nThe link is for you alone and works until ${monthDay(input.expires_at)}.\n\nThanks,\n${firstName(input.from_name)}`;
}

export const routeSubject = (brief: RouteBrief) => `For your review: ${brief.subject}${brief.buyer && !brief.subject.includes(brief.buyer) ? ` (${brief.buyer})` : ""}`;

/** The person a routed item went to, from its latest review. */
function routedTo(db: Db, intake_event_id: string): { person_id: string; reviewed_at: string | null; reviewed_by: string | null; reason: string | null } | null {
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, intake_event_id)).get();
  if (row?.review_outcome !== "routed") return null;
  const ev = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.intake_event_id, intake_event_id), eq(workflow_events.event_type, "intake_event.reviewed")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const person = (ev?.metadata as { routed_to?: string } | null)?.routed_to;
  return person ? { person_id: person, reviewed_at: row.reviewed_at, reviewed_by: row.reviewed_by, reason: ev?.reason ?? null } : null;
}

export type MadeRouteLink = { ok: true; request: ReviewRequestRow; path: string; note_body: string; subject: string; to_name: string; to_email: string | null; from_name: string; expires_at: string } | { ok: false; message: string };

/**
 * A link and note for the person a routed item went to. An earlier open link for the item is
 * withdrawn first, so only the newest one works. The token is in the result and nowhere else.
 */
export function createRouteLink(db: Db, input: { intake_event_id: string; requested_by: string; now?: Date }): MadeRouteLink {
  const now = input.now ?? new Date();
  const routed = routedTo(db, input.intake_event_id);
  if (!routed) return { ok: false, message: "This item isn't routed to anyone. Route it first." };
  const brief = routeBrief(db, input.intake_event_id);
  const person = db.select().from(people).where(eq(people.person_id, routed.person_id)).get();
  if (!brief || !person) return { ok: false, message: "That person isn't on the list any more." };
  for (const open of db
    .select()
    .from(review_requests)
    .where(and(eq(review_requests.target_type, "intake_event"), eq(review_requests.target_id, input.intake_event_id), eq(review_requests.status, "open")))
    .all()) {
    revokeReviewRequest(db, { review_id: open.review_id, actor_id: input.requested_by, reason: "A new link replaced it.", now });
  }
  const from_name = actorName(input.requested_by);
  const made = createReviewRequest(db, {
    target_type: "intake_event",
    target_id: input.intake_event_id,
    reviewer_person_id: person.person_id,
    requested_by: input.requested_by,
    requested_action: `Pursue, pass, or someone else should look: ${brief.subject}`,
    due_at: new Date(now.getTime() + ANSWER_DAYS * DAY).toISOString(),
    now,
  });
  if (!made.ok) return made;
  return {
    ok: true,
    request: made.request,
    path: made.path,
    note_body: routeNoteBody(brief, { to_name: person.name, from_name, reason: routed.reason }),
    subject: routeSubject(brief),
    to_name: person.name,
    to_email: person.email?.includes("@") ? person.email : null,
    from_name,
    expires_at: made.request.expires_at,
  };
}

/** Where a routed item stands with the person it went to. */
export interface RouteStatus {
  intake_event_id: string;
  person_id: string;
  person: string;
  routed_by: string | null;
  routed_at: string | null;
  reason: string | null;
  /** The newest link made since it was routed. */
  link: { state: "open" | "completed" | "revoked" | "expired"; created_at: string; due_at: string | null; expires_at: string; emailed: boolean } | null;
  answer: { value: RouteAnswer; note: string | null; at: string } | null;
}

export function routeStatus(db: Db, intake_event_id: string, now = new Date()): RouteStatus | null {
  const routed = routedTo(db, intake_event_id);
  if (!routed) return null;
  const person = db.select({ name: people.name }).from(people).where(eq(people.person_id, routed.person_id)).get();
  const since = routed.reviewed_at ?? "";
  const req = db
    .select()
    .from(review_requests)
    .where(and(eq(review_requests.target_type, "intake_event"), eq(review_requests.target_id, intake_event_id), eq(review_requests.reviewer_person_id, routed.person_id), gte(review_requests.created_at, since)))
    .orderBy(desc(review_requests.created_at))
    .get();
  const emailed = req
    ? !!db
        .select({ id: workflow_events.event_id })
        .from(workflow_events)
        .where(and(eq(workflow_events.event_type, "email.sent"), eq(workflow_events.correlation_id, req.review_id)))
        .get()
    : false;
  const state = req ? (req.status === "open" && new Date(req.expires_at).getTime() <= now.getTime() ? "expired" : req.status) : null;
  const answer = req?.status === "completed" && req.action && (ROUTE_ANSWER as readonly string[]).includes(req.action) ? { value: req.action as RouteAnswer, note: req.reason, at: req.completed_at ?? req.created_at } : null;
  return {
    intake_event_id,
    person_id: routed.person_id,
    person: person?.name ?? "them",
    routed_by: routed.reviewed_by,
    routed_at: routed.reviewed_at,
    reason: routed.reason,
    link: req && state ? { state, created_at: req.created_at, due_at: req.due_at, expires_at: req.expires_at, emailed } : null,
    answer,
  };
}

export type RouteAnswerResult = { ok: true; message: string; request: ReviewRequestRow } | { ok: false; message: string };

/**
 * The person's answer through the link, recorded under their name. A pass or "not mine" needs a
 * sentence on why, so the router can act on it. The item's outcome is still the router's to record.
 */
export function recordRouteAnswer(db: Db, input: { token: string; answer: string; note?: string; now?: Date }): RouteAnswerResult {
  const now = input.now ?? new Date();
  const link = resolveReviewLink(db, input.token, now);
  if (link.state === "unknown" || link.request.target_type !== "intake_event") return { ok: false, message: "This link doesn't match an open request. Ask the person who sent it." };
  if (link.state === "revoked") return { ok: false, message: "This link was replaced or withdrawn. Ask the person who sent it for the newest one." };
  if (link.state === "expired") return { ok: false, message: "This link has expired. Ask the person who sent it for a new one." };
  if (link.state === "completed") return { ok: false, message: "Your answer is already recorded." };
  const answer = input.answer as RouteAnswer;
  if (!(ROUTE_ANSWER as readonly string[]).includes(answer)) return { ok: false, message: "Choose pursue, pass, or someone else." };
  const note = input.note?.trim() ?? "";
  if (answer !== "pursue" && !note) return { ok: false, message: answer === "pass" ? "Say why, in a sentence. It goes back with your answer." : "Say who should look, or why it isn't yours." };
  const request = link.request;
  const done = db
    .update(review_requests)
    .set({ status: "completed", completed_at: now.toISOString(), action: answer, reason: note || null })
    .where(and(eq(review_requests.review_id, request.review_id), eq(review_requests.status, "open")))
    .returning()
    .get();
  if (!done) return { ok: false, message: "Your answer is already recorded." };
  db.insert(workflow_events)
    .values({
      correlation_id: done.review_id,
      intake_event_id: done.target_id,
      event_type: "review_request.recorded",
      actor_type: "user",
      actor_id: done.reviewer_person_id,
      previous_state: "open",
      new_state: "completed",
      reason: note || null,
      related_object_type: "intake_event",
      related_object_id: done.target_id,
      metadata: { review_id: done.review_id, via: "review_link", route_answer: answer },
    })
    .run();
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, done.reviewer_person_id)).get()?.name ?? "you";
  const from = actorName(done.requested_by);
  return { ok: true, request: done, message: `Thanks, ${firstName(name)}. ${firstName(from)} has your answer.` };
}
