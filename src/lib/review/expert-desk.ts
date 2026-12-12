import { randomBytes } from "node:crypto";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { accounts, expert_desks, people, requirements, response_items, review_requests, sme_questions, workflow_events } from "@/lib/domain/schema";
import { expertQuestionText } from "@/lib/governance/expert-text";
import { labelFixer } from "@/lib/rfp/source-label";
import type { PacketEntry } from "@/lib/library/recheck-packets";
import { createReviewRequest, DESK_TARGETS, entryRef, hashToken, previewLinkState, resolveReviewLink, reviewPath, type ReviewRequestRow } from "./review-links";
import { setQuestionExpert, type ExpertUpdate } from "./sme";
import { hasOpenPage, routeToPage, type PageRow } from "./expert-page";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-212. One expert link per person per RFP. The person gets a single link that lists every expert
 * question and every answer sent for review that is routed to them on that RFP, including ones routed
 * after they were first sent it. Each item is still its own review request, so due dates, comments, answers and
 * the record stay per item; the link is only the credential that opens them (`resolveReviewLink`, an
 * entry addressed `<link>~<review_id>`). Links made before this, one per question, keep working and
 * list on the person's link too. The token is shown once, like a review link's: only its hash is kept.
 * Nothing is sent from here (rule 8).
 */

export type DeskRow = typeof expert_desks.$inferSelect;

/** What a list of one RFP's items for one person needs: either kind of link reaches the same rows. */
export type DeskScope = Pick<DeskRow, "rfp_id" | "person_id">;


/** The link a person has open on an RFP, if any. */
export function openDeskFor(db: Db, rfp_id: string, person_id: string): DeskRow | null {
  return (
    db
      .select()
      .from(expert_desks)
      .where(and(eq(expert_desks.rfp_id, rfp_id), eq(expert_desks.person_id, person_id), eq(expert_desks.status, "open")))
      .get() ?? null
  );
}

/** The link's own expiry, computed from the clock: opening it writes nothing. */
export const deskLapsed = (desk: DeskRow, now: Date = new Date()) => new Date(desk.expires_at).getTime() <= now.getTime();

/** Keeps every open item of the person's on the RFP good for as long as the link is. */
function carryExpiry(db: Db, desk: DeskRow) {
  db.update(review_requests)
    .set({ expires_at: desk.expires_at })
    .where(and(eq(review_requests.rfp_id, desk.rfp_id), eq(review_requests.reviewer_person_id, desk.person_id), eq(review_requests.status, "open"), inArray(review_requests.target_type, DESK_TARGETS as never[]), lt(review_requests.expires_at, desk.expires_at)))
    .run();
}

/** D-273: a desk made now is the RFP's record only; its token is never shown, since the person's link across RFPs opens it. */
function newDesk(db: Db, input: { rfp_id: string; person_id: string; created_by: string; now: Date; replaces?: DeskRow }) {
  const token = randomBytes(32).toString("base64url");
  const expires_at = new Date(input.now.getTime() + policy.sme.review_link_expiry_days.value * DAY_MS).toISOString();
  const desk = db
    .insert(expert_desks)
    .values({ token_hash: hashToken(token), rfp_id: input.rfp_id, person_id: input.person_id, created_by: input.created_by, created_at: input.now.toISOString(), expires_at })
    .returning()
    .get();
  recordEvent(db, {
    correlation_id: desk.desk_id,
    rfp_id: desk.rfp_id,
    event_type: input.replaces ? "expert_desk.replaced" : "expert_desk.created",
    actor_type: "user",
    actor_id: input.created_by,
    previous_state: input.replaces ? "open" : null,
    new_state: "open",
    reason: null,
    related_object_type: "expert_desk",
    related_object_id: desk.desk_id,
    // Never the token: the event log is readable by anyone who can see the RFP.
    metadata: { person_id: desk.person_id, expires_at, ...(input.replaces ? { replaced_desk_id: input.replaces.desk_id } : {}) },
  });
  return { desk };
}

export type ExpertRequestResult =
  | {
      ok: true;
      request: ReviewRequestRow;
      /** The RFP's record of what is routed to the person on it (D-212); its own token is never shown now. */
      desk: DeskRow;
      /** D-273: the person's one link across RFPs, which opens it. */
      page: PageRow;
      /** When the person's link stops working, unless more is routed to them first. */
      expires_at: string;
      /** The link, once, when this made or replaced it. Null when the item went on a link the person already has. */
      token: string | null;
      path: string | null;
      /** An earlier link of theirs stopped working: the item was already out to them, so a new link replaced it, or theirs had lapsed. */
      replaced: boolean;
    }
  | { ok: false; message: string };

/**
 * Routes one expert question or answer review to a person on its RFP. It goes on the RFP's desk (the
 * record, D-212) and on the person's one link across RFPs (D-273), which is made when they have none.
 * Asked again for an item that is already out to them, it replaces their link, so the person who lost
 * it gets a new one; the link it replaces stops working.
 */
export function makeExpertRequest(
  db: Db,
  input: {
    target_type: "sme_question" | "response_item";
    target_id: string;
    reviewer_person_id: string;
    requested_by: string;
    requested_action?: string;
    due_at?: string | null;
    sme_question_id?: string | null;
    now?: Date;
  },
): ExpertRequestResult {
  const now = input.now ?? new Date();
  try {
    return db.transaction(() => {
      let request = db
        .select()
        .from(review_requests)
        .where(
          and(
            eq(review_requests.target_type, input.target_type),
            eq(review_requests.target_id, input.target_id),
            eq(review_requests.reviewer_person_id, input.reviewer_person_id),
            eq(review_requests.status, "open"),
          ),
        )
        .get();
      const already = !!request;
      if (!request) {
        const made = createReviewRequest(db, { ...input, now });
        if (!made.ok) throw new Error(made.message);
        // The item's own token is never handed out: the person's link opens it.
        request = made.request;
      }
      if (!request.rfp_id) throw new Error("This item is not on an RFP.");
      const existing = openDeskFor(db, request.rfp_id, input.reviewer_person_id);
      let desk: DeskRow;
      if (!existing) {
        ({ desk } = newDesk(db, { rfp_id: request.rfp_id, person_id: input.reviewer_person_id, created_by: input.requested_by, now }));
      } else if (already || deskLapsed(existing, now)) {
        db.update(expert_desks).set({ status: "revoked", revoked_by: input.requested_by, revoked_at: now.toISOString() }).where(eq(expert_desks.desk_id, existing.desk_id)).run();
        ({ desk } = newDesk(db, { rfp_id: request.rfp_id, person_id: input.reviewer_person_id, created_by: input.requested_by, now, replaces: existing }));
      } else {
        const expires_at = request.expires_at > existing.expires_at ? request.expires_at : existing.expires_at;
        desk = db.update(expert_desks).set({ expires_at }).where(eq(expert_desks.desk_id, existing.desk_id)).returning().get();
      }
      carryExpiry(db, desk);
      const routed = routeToPage(db, { person_id: input.reviewer_person_id, requested_by: input.requested_by, expires_at: desk.expires_at, replace: already, keep_desk: desk.desk_id, now });
      request = db.select().from(review_requests).where(eq(review_requests.review_id, request.review_id)).get()!;
      return { ok: true as const, request, desk, page: routed.page, expires_at: routed.page.expires_at, token: routed.token, path: routed.path, replaced: routed.replaced };
    });
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

/** Passes an expert question to someone else, and onto their link when it is already out and they have one. */
export type MovedQuestion = Extract<ExpertUpdate, { ok: true }> & { onto_link: boolean };

export function moveQuestionToExpert(db: Db, input: { sme_question_id: string; sme_person_id: string; actor_id: string; now?: Date }): MovedQuestion | Extract<ExpertUpdate, { ok: false }> {
  const moved = setQuestionExpert(db, input);
  if (!moved.ok) return moved;
  const q = moved.question;
  // Out to the earlier expert (dispatch approved) and the new one already has a link: it goes on that link.
  const out = !!q.dispatch_approved_at && q.status !== "pending_dispatch_approval";
  // A lapsed link is never revived: the approver makes a fresh one.
  if (!out || !moved.changed || !hasOpenPage(db, input.sme_person_id, input.now ?? new Date())) return { ...moved, onto_link: false };
  const made = makeExpertRequest(db, {
    target_type: "sme_question",
    target_id: q.sme_question_id,
    reviewer_person_id: input.sme_person_id,
    requested_by: input.actor_id,
    requested_action: expertQuestionText(q.subject),
    due_at: q.due_at,
    now: input.now,
  });
  return { ...moved, onto_link: made.ok };
}

/**
 * D-341. The person's page read inside Signet, with no link: each item shows its own state, and the
 * page's paths start at `base` instead of a link.
 */
export interface Preview {
  base: string;
}

/** One item on an expert's link, as its list shows it. */
export interface DeskEntry extends PacketEntry {
  path: string;
  kind: "question" | "answer";
  due_at: string | null;
  /** Signet Lite B5: the writer approved the answer without this question, so it is no longer needed. Who and when. */
  closed?: { by: string; at: string };
}

/** Questions closed by "Approve without expert input" on this RFP, by question: who closed each and when, and its link item. */
export function closedByApproval(db: Db, rfp_id: string): Map<string, { by: string; at: string; reason: string; review_ids: string[] }> {
  const rows = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "sme_question.withdrawn")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  // Only a question's latest withdrawal counts: after an approval's Undo, a later withdrawal for another reason is not this close.
  const latest = new Map(rows.filter((e) => e.related_object_id).map((e) => [e.related_object_id!, e] as const));
  const out = new Map<string, { by: string; at: string; reason: string; review_ids: string[] }>();
  for (const e of latest.values()) {
    if ((e.metadata as { reason?: string } | null)?.reason !== "approved_without_expert") continue;
    const by = db.select({ name: people.name }).from(accounts).innerJoin(people, eq(people.person_id, accounts.person_id)).where(eq(accounts.actor_id, e.actor_id)).get()?.name ?? "TSI";
    out.set(e.related_object_id!, { by, at: e.event_at, reason: e.reason ?? "", review_ids: ((e.metadata as { review_ids?: string[] }).review_ids ?? []) });
  }
  return out;
}

/** What the person's link lists: every open and answered item routed to them on the RFP, open ones first by due date. */
export function deskEntries(db: Db, desk: DeskScope, token: string, now: Date = new Date(), preview?: Preview): DeskEntry[] {
  const rows = db
    .select()
    .from(review_requests)
    .where(
      and(
        eq(review_requests.rfp_id, desk.rfp_id),
        eq(review_requests.reviewer_person_id, desk.person_id),
        inArray(review_requests.target_type, DESK_TARGETS as never[]),
        inArray(review_requests.status, ["open", "completed", "revoked"]),
      ),
    )
    .orderBy(asc(review_requests.created_at))
    .all();
  const fix = labelFixer(db, desk.rfp_id);
  const labels = new Map(
    db
      .select({ id: requirements.requirement_id, label: requirements.source_label })
      .from(requirements)
      .where(eq(requirements.rfp_id, desk.rfp_id))
      .all()
      .map((r) => [r.id, fix(r.label)] as const),
  );
  const answers = new Map(db.select({ id: response_items.response_item_id, requirement_id: response_items.requirement_id }).from(response_items).where(eq(response_items.rfp_id, desk.rfp_id)).all().map((a) => [a.id, a.requirement_id] as const));
  const questions = new Map(db.select().from(sme_questions).where(eq(sme_questions.rfp_id, desk.rfp_id)).all().map((q) => [q.sme_question_id, q] as const));
  const closed = closedByApproval(db, desk.rfp_id);
  const entries = rows.flatMap((r): Omit<DeskEntry, "index">[] => {
    // A revoked item shows only when "Approve without expert input" closed it, so the expert reads why it went.
    const shut = r.status === "revoked" && r.target_type === "sme_question" ? closed.get(r.target_id) : undefined;
    if (r.status === "revoked" && !(shut && shut.review_ids.includes(r.review_id))) return [];
    const q0 = r.target_type === "sme_question" ? questions.get(r.target_id) : undefined;
    if (shut && q0?.status !== "withdrawn") return [];
    const ref = preview ? r.review_id : entryRef(token, r.review_id);
    const link = preview ? previewLinkState(db, r, now) : resolveReviewLink(db, ref, now);
    if (link.state === "unknown") return [];
    const q = r.target_type === "sme_question" ? questions.get(r.target_id) : undefined;
    const label = labels.get(answers.get(r.target_id) ?? "") ?? null;
    const title = q ? expertQuestionText(q.subject) : label ? `Check the answer to ${label}` : "Check an answer";
    return [{ token: ref, title, link, kind: r.target_type === "sme_question" ? "question" : "answer", due_at: r.due_at, path: `${preview?.base ?? reviewPath(token)}?entry=${r.review_id}`, ...(shut ? { closed: { by: shut.by, at: shut.at } } : {}) }];
  });
  const rank = (e: Omit<DeskEntry, "index">) => (e.link.state === "completed" || e.link.state === "closed" ? 2 : e.link.state === "expired" || (e.link.state !== "unknown" && e.link.superseded) ? 1 : 0);
  entries.sort((a, b) => rank(a) - rank(b) || (a.due_at ?? "9").localeCompare(b.due_at ?? "9"));
  return entries.map((e, i) => ({ ...e, index: i + 1 }));
}

/** Who the link is for and which RFP, for its header. */
export function deskHeader(db: Db, desk: Pick<DeskRow, "person_id">) {
  return db.select({ name: people.name }).from(people).where(eq(people.person_id, desk.person_id)).get()?.name ?? null;
}

/** What the person who passed a question on reads after. Shared by the page's button and Ask's card. */
export function expertMovedMessage(moved: MovedQuestion): string {
  if (!moved.changed) return "They are already the one asked.";
  if (moved.onto_link) return `Passed on, and it is on their expert link now.${moved.links_stopped ? " The earlier link for it stopped working." : ""}`;
  return moved.links_stopped ? "Passed on. The earlier link stopped working, so make a new one for them." : "Passed on.";
}
