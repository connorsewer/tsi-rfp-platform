import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { REVIEWER_ACTION } from "@/lib/domain/enums";
import { holdForVerdict } from "@/lib/library/expert-verdicts";
import { content_items, expert_desks, expert_pages, intake_events, people, response_items, review_requests, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { editContentItem } from "@/lib/library/edit";
import { afterRecheckReview } from "@/lib/library/recheck-packets";
import { goNoGoVersion, newerGoNoGoSequence } from "@/lib/go-no-go/store";
import { recordAnswer } from "./sme";
import { asksAboutGate, MEETS_WORDS, recordVerdict, type Verdict } from "./gate-verdicts";
import { wordsMissing } from "./verdict-words";
import { choiceLists, choiceProblem, keptChoices } from "./gate-choice-ask";
import { CLOSED_BY_APPROVAL, editResponse } from "./states";
import { answerStatements, choicesProblem, sentLine, statementLines, type StatementChoice } from "./statements";
import { firstName } from "@/lib/text/first-name";
import { recordEvent } from "@/lib/domain/events";
import { DAY_MS } from "@/lib/time/day";
import { isClosed } from "@/lib/rfp/lifecycle";


/** D-430: an expert's edit refused because the answer changed at TSI after the link was made. */
export const EXPERT_SAVED_FIRST = "This answer was changed at TSI after your link was made. Your words are still in the box. Copy them, and ask the person who sent the link for a new one.";
/**
 * D-018 review links. Until Entra, a link is the credential for one review: 32 random
 * bytes, stored only as a sha256 hash, scoped to one target at one version, and spent
 * once the review is recorded. Every act through it records the named reviewer with
 * `metadata.via = "review_link"`. Nothing sends (rule 8): the person who makes the link
 * pastes it into their own email.
 */

export type ReviewRequestRow = typeof review_requests.$inferSelect;
export type ReviewerAction = (typeof REVIEWER_ACTION)[number];

export const REVIEWER_ACTION_LABEL: Record<ReviewerAction, string> = {
  approve_accurate: "Approve as written",
  approve_with_conditions: "Approve with conditions",
  edit_and_approve: "Edit and approve",
  return_for_clarification: "Send back with a question",
  mark_unsupported: "We cannot support or deliver this",
  ask_other_domain: "Another subject area should review it",
};

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const reviewPath = (token: string) => `/r/${token}`;


function event(
  db: Db,
  row: ReviewRequestRow,
  event_type: "review_request.created" | "review_request.revoked" | "review_request.recorded",
  actor_id: string,
  previous_state: string | null,
  reason: string | null,
  metadata: Record<string, unknown>,
) {
  recordEvent(db, {
    correlation_id: row.review_id,
    rfp_id: row.rfp_id,
    event_type,
    actor_type: "user",
    actor_id,
    previous_state,
    new_state: row.status,
    reason,
    related_object_type: row.target_type,
    related_object_id: row.target_id,
    // Never the token: the event log is readable by anyone who can see the RFP.
    metadata: { review_id: row.review_id, version: row.version, retrieval_snapshot_id: row.retrieval_snapshot_id, ...metadata },
  });
}

export type CreateResult = { ok: true; request: ReviewRequestRow; token: string; path: string } | { ok: false; message: string };

/** Makes a link. The token is returned once and never stored. */
export function createReviewRequest(
  db: Db,
  input: {
    target_type: "response_item" | "content_item" | "sme_question" | "intake_event" | "go_no_go_summary";
    /** A go/no-go summary link names the version it shares: its event sequence. */
    version?: number;
    target_id: string;
    reviewer_person_id: string;
    requested_by: string;
    requested_action?: string;
    due_at?: string | null;
    sme_question_id?: string | null;
    now?: Date;
  },
): CreateResult {
  if (!input.requested_by.trim()) return { ok: false, message: "A person has to make the link." };
  const reviewer = db.select().from(people).where(eq(people.person_id, input.reviewer_person_id)).get();
  if (!reviewer) return { ok: false, message: "Choose a reviewer from the roster." };

  let frame: { rfp_id: string | null; version: number | null; retrieval_snapshot_id: string | null };
  if (input.target_type === "response_item") {
    const item = db.select().from(response_items).where(eq(response_items.response_item_id, input.target_id)).get();
    if (!item) return { ok: false, message: "No such answer." };
    frame = { rfp_id: item.rfp_id, version: item.version, retrieval_snapshot_id: item.retrieval_snapshot_id };
  } else if (input.target_type === "intake_event") {
    // D-176: a routed intake item. No RFP yet and no version: the person is asked about the item as it is.
    const item = db.select({ id: intake_events.intake_event_id }).from(intake_events).where(eq(intake_events.intake_event_id, input.target_id)).get();
    if (!item) return { ok: false, message: "No such intake item." };
    frame = { rfp_id: null, version: null, retrieval_snapshot_id: null };
  } else if (input.target_type === "go_no_go_summary") {
    // One frozen version of an RFP's summary, to read: the target is the RFP, the version its event sequence.
    if (input.version == null || !goNoGoVersion(db, input.target_id, input.version)) return { ok: false, message: "No such summary version." };
    frame = { rfp_id: input.target_id, version: input.version, retrieval_snapshot_id: null };
  } else if (input.target_type === "sme_question") {
    const q = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, input.target_id)).get();
    if (!q) return { ok: false, message: "No such question." };
    frame = { rfp_id: q.rfp_id, version: null, retrieval_snapshot_id: null };
  } else {
    const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.target_id)).get();
    if (!item) return { ok: false, message: "No such library item." };
    // The version pins the words the reviewer is asked about; an edit after this makes a new link necessary.
    frame = { rfp_id: null, version: item.version, retrieval_snapshot_id: null };
  }

  const now = input.now ?? new Date();
  const token = randomBytes(32).toString("base64url");
  const request = db
    .insert(review_requests)
    .values({
      token_hash: hashToken(token),
      target_type: input.target_type,
      target_id: input.target_id,
      ...frame,
      sme_question_id: input.target_type === "sme_question" ? input.target_id : (input.sme_question_id ?? null),
      requested_action: input.requested_action?.trim() || null,
      reviewer_person_id: reviewer.person_id,
      requested_by: input.requested_by,
      due_at: input.due_at ?? null,
      expires_at: new Date(now.getTime() + policy.sme.review_link_expiry_days.value * DAY_MS).toISOString(),
      created_at: now.toISOString(),
    })
    .returning()
    .get();
  event(db, request, "review_request.created", input.requested_by, null, null, { reviewer_person_id: reviewer.person_id, expires_at: request.expires_at });
  return { ok: true, request, token, path: reviewPath(token) };
}

export type LinkState =
  | { state: "unknown" }
  | {
      /** D-612: "closed" is an open question or review on an RFP that has closed since; nothing more is recorded on it. */
      state: "open" | "completed" | "revoked" | "expired" | "closed";
      request: ReviewRequestRow;
      /** The answer moved on since the link was made: a newer version exists. */
      superseded: { latest_version: number; latest_response_item_id: string } | null;
    };

/**
 * D-212. An entry opened from an expert's one link per RFP is addressed `<link>~<review_id>`: the
 * link's token, then the question or answer's own id. Anything holding the link can open exactly the
 * entries routed to that person on that RFP; the entry's own review_request is what every act records
 * through, so nothing downstream knows the difference. `~` is not in a token's alphabet.
 */
export const ENTRY_SEP = "~";
export const entryRef = (desk: string, review_id: string) => `${desk}${ENTRY_SEP}${review_id}`;

/** The expert link a token opens, or null. Reads nothing else. */
export function deskByToken(db: Db, token: string) {
  if (!token || token.length < 20 || token.includes(ENTRY_SEP)) return null;
  return db.select().from(expert_desks).where(eq(expert_desks.token_hash, hashToken(token))).get() ?? null;
}

/** D-273. The person's expert link across RFPs a token opens, or null. Reads nothing else. */
export function pageByToken(db: Db, token: string) {
  if (!token || token.length < 20 || token.includes(ENTRY_SEP)) return null;
  return db.select().from(expert_pages).where(eq(expert_pages.token_hash, hashToken(token))).get() ?? null;
}

/** Reads a link without writing: expiry is computed, not stored, so opening a link changes nothing. */
export function resolveReviewLink(db: Db, token: string, now = new Date()): LinkState {
  if (!token || token.length < 20) return { state: "unknown" };
  if (token.includes(ENTRY_SEP)) {
    const [desk_token, review_id, ...rest] = token.split(ENTRY_SEP);
    if (rest.length || !review_id) return { state: "unknown" };
    const desk = deskByToken(db, desk_token);
    // D-273: the person's link across RFPs opens what each of their RFP links would.
    const page = desk ? null : pageByToken(db, desk_token);
    if (page) {
      const request = db.select().from(review_requests).where(eq(review_requests.review_id, review_id)).get();
      if (!request || !request.rfp_id || request.reviewer_person_id !== page.person_id || !DESK_TARGETS.includes(request.target_type)) return { state: "unknown" };
      if (page.status === "revoked") return { state: "revoked", request: { ...request, status: "revoked" }, superseded: null };
      return linkStateOf(db, request, now, page.expires_at);
    }
    if (!desk) return { state: "unknown" };
    const request = db.select().from(review_requests).where(eq(review_requests.review_id, review_id)).get();
    // Only what is routed to this person on this RFP, and only the kinds an expert answers.
    if (!request || request.rfp_id !== desk.rfp_id || request.reviewer_person_id !== desk.person_id || !DESK_TARGETS.includes(request.target_type)) return { state: "unknown" };
    if (desk.status === "revoked") return { state: "revoked", request: { ...request, status: "revoked" }, superseded: null };
    // The link's expiry governs: it moves on whenever something new is routed.
    return linkStateOf(db, request, now, desk.expires_at);
  }
  const request = db.select().from(review_requests).where(eq(review_requests.token_hash, hashToken(token))).get();
  if (!request) return { state: "unknown" };
  return linkStateOf(db, request, now);
}

/**
 * D-341. An item as its expert's page shows it, read inside Signet by a writer with no link at all: the
 * item's own state, with the link's expiry set aside, since the view is about the item, not the link.
 */
export function previewLinkState(db: Db, request: ReviewRequestRow, now = new Date()): FoundLink {
  return linkStateOf(db, request, now, "9999-12-31T00:00:00.000Z");
}

export type FoundLink = Exclude<LinkState, { state: "unknown" }>;

/** What an expert's one link carries: expert questions, and answers sent for review. */
export const DESK_TARGETS: string[] = ["sme_question", "response_item"];

function linkStateOf(db: Db, request: ReviewRequestRow, now: Date, expires_at = request.expires_at): Exclude<LinkState, { state: "unknown" }> {
  let superseded: { latest_version: number; latest_response_item_id: string } | null = null;
  if (request.target_type === "response_item") {
    const target = db.select().from(response_items).where(eq(response_items.response_item_id, request.target_id)).get();
    if (target) {
      const latest = db
        .select()
        .from(response_items)
        .where(eq(response_items.requirement_id, target.requirement_id))
        .orderBy(desc(response_items.version))
        .get();
      if (latest && latest.version > (request.version ?? target.version)) superseded = { latest_version: latest.version, latest_response_item_id: latest.response_item_id };
    }
  } else if (request.target_type === "go_no_go_summary") {
    // A newer version doesn't close the link: the page still shows the version sent, and says a newer one exists.
    const newer = request.version === null ? null : newerGoNoGoSequence(db, request.target_id, request.version);
    if (newer !== null) superseded = { latest_version: newer, latest_response_item_id: request.target_id };
  } else if (request.target_type === "content_item" && request.version !== null) {
    // Links made before library versions existed carry no version and never go stale.
    const item = db.select({ version: content_items.version }).from(content_items).where(eq(content_items.content_item_id, request.target_id)).get();
    if (item && item.version > request.version) superseded = { latest_version: item.version, latest_response_item_id: request.target_id };
  }
  const expired = request.status === "open" && new Date(expires_at).getTime() <= now.getTime();
  return { state: expired ? "expired" : request.status === "open" && closedRfp(db, request) ? "closed" : request.status, request, superseded };
}

/**
 * D-612: a closed RFP takes no more review. Only an answer to review closes with it: approving or editing it would
 * change words on a bid that is not going out. A question to an expert stays open, because an answer that comes in
 * after the bid closed is still material for the Library (D-545). A go/no-go summary is only read, and a Library
 * entry has no RFP.
 */
function closedRfp(db: Db, request: ReviewRequestRow): boolean {
  if (!request.rfp_id || request.target_type !== "response_item") return false;
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, request.rfp_id)).get();
  return !!rfp && isClosed(rfp.s);
}

/** What an expert reads when they open or send on a link whose RFP has closed. */
export const RFP_CLOSED_FOR_EXPERT = "This RFP is closed, so nothing more is needed here. Thank you.";

/** A claim in the answer's current words that our checks blocked (verdict "blocked"; contradicted claims don't count). */
function blocksAClaim(db: Db, response_item_id: string): boolean {
  const row = db.select({ flags: response_items.governance_flags }).from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  return !!row?.flags?.some((f) => f.verdict === "blocked");
}

export type RecordResult = { ok: true; request: ReviewRequestRow; message: string } | { ok: false; message: string };

/**
 * Records the reviewer's disposition. The actor is always the named reviewer on the request,
 * whoever holds the link. A reason is required for every action except a plain approve; an
 * edit needs its text and a change rationale. An answer edit writes a new version (never an
 * approval), and every approve outcome is refused while our checks block a claim in the answer (D-253); a library edit writes the entry's next version and never promotes it to trusted.
 */
export function recordReview(
  db: Db,
  input: { token: string; action: string; reason?: string; conditions?: string; edited_text?: string; requested_domain?: string; now?: Date },
): RecordResult {
  const now = input.now ?? new Date();
  const link = resolveReviewLink(db, input.token, now);
  if (link.state === "unknown") return { ok: false, message: "This review link does not match an open request. Ask the person who sent it." };
  if (link.state === "revoked") return { ok: false, message: "This link was withdrawn. Ask the person who sent it for a new one." };
  if (link.state === "expired") return { ok: false, message: "This link has expired. Ask the person who sent it for a new one." };
  if (link.state === "completed") return { ok: false, message: "This review is already recorded. A new review needs a new link." };
  if (link.state === "closed") return { ok: false, message: RFP_CLOSED_FOR_EXPERT };
  // D-430: an expert who typed an edit keeps it in the box; copying it and asking for a new link is their only way.
  if (link.superseded) return { ok: false, message: input.action === "edit_and_approve" ? EXPERT_SAVED_FIRST : `The answer changed after this link was made. Version ${link.superseded.latest_version} needs a new link.` };

  if (link.request.target_type === "intake_event") return { ok: false, message: "This link asks whether to pursue an opportunity. Answer it on its page." };
  if (link.request.target_type === "go_no_go_summary") return { ok: false, message: "This link shares a summary to read. There is nothing to record on it." };
  const action = input.action as ReviewerAction;
  if (!REVIEWER_ACTION.includes(action)) return { ok: false, message: "Choose one of the six actions." };
  const reason = input.reason?.trim() ?? "";
  const conditions = input.conditions?.trim() ?? "";
  const domain = input.requested_domain?.trim() ?? "";
  const edited = input.edited_text ?? "";
  if (action !== "approve_accurate" && !reason) return { ok: false, message: "Say why. The reason stays on the record with your name." };
  if (action === "approve_with_conditions" && !conditions) return { ok: false, message: "Write the conditions for sending this answer." };
  if (action === "ask_other_domain" && !domain) return { ok: false, message: "Choose the domain that should review this too." };
  // D-253: no approval of any kind from the packet while our checks block a claim in the words; the requester clears it in Signet.
  if ((action === "approve_accurate" || action === "approve_with_conditions" || action === "edit_and_approve") && link.request.target_type === "response_item" && blocksAClaim(db, link.request.target_id))
    return { ok: false, message: "Our checks blocked a claim in this answer, so it cannot be approved here. Tell us what to change; the person who sent the link clears it in Signet." };

  const request = link.request;
  const reviewer = request.reviewer_person_id;
  let resultId: string | null = null;
  let libraryVersion: number | null = null;
  if (action === "edit_and_approve") {
    if (!edited.trim()) return { ok: false, message: "An edit needs text." };
    if (request.target_type === "response_item") {
      const edit = editResponse(db, { response_item_id: request.target_id, response_text: edited, actor_id: reviewer });
      // D-430: someone at TSI saved a newer version after the link was made. The expert cannot see Signet, so the words
      // stay in their box and they ask for a new link; copying them is their only way, and nothing says Reload.
      if (!edit.ok && edit.saved_first) return { ok: false, message: EXPERT_SAVED_FIRST };
      if (!edit.ok) return { ok: false, message: edit.error };
      resultId = edit.response_item.response_item_id;
    } else {
      // A library edit is a new version of the entry. It never promotes: the owner still records trust.
      const edit = editContentItem(db, { content_item_id: request.target_id, body: edited, actor_id: reviewer, via: "review_link", note: reason, related_object_id: request.review_id });
      if (!edit.ok && edit.message !== "Nothing changed, so no version was written.") return { ok: false, message: edit.message };
      libraryVersion = edit.ok ? edit.version : null;
    }
  }

  const done = db
    .update(review_requests)
    .set({
      status: "completed",
      completed_at: now.toISOString(),
      action,
      reason: reason || null,
      conditions: conditions || null,
      edited_text: action === "edit_and_approve" ? edited : null,
      requested_domain: domain || null,
      result_response_item_id: resultId,
    })
    .where(and(eq(review_requests.review_id, request.review_id), eq(review_requests.status, "open")))
    .returning()
    .get();
  if (!done) return { ok: false, message: "This review is already recorded." };
  event(db, done, "review_request.recorded", reviewer, "open", reason || null, {
    via: "review_link",
    action,
    conditions: conditions || null,
    requested_domain: domain || null,
    result_response_item_id: resultId,
    result_content_version: libraryVersion,
    edited: action === "edit_and_approve",
  });
  // D-029: approving a recheck-packet entry is the recheck; its next date moves on.
  afterRecheckReview(db, done, now);
  // "we can't support this" keeps the entry out of drafts until its owner decides.
  if (done.target_type === "content_item" && action === "mark_unsupported") {
    const who = db.select({ name: people.name }).from(people).where(eq(people.person_id, reviewer)).get()?.name ?? reviewer;
    holdForVerdict(db, { content_item_id: done.target_id, review_id: done.review_id, reviewer: who, reason: reason || null, at: now.toISOString() });
  }
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, reviewer)).get()?.name ?? "you";
  const first = firstName(name);
  return {
    ok: true,
    request: done,
    message:
      resultId || libraryVersion
        ? `Thanks, ${first}. Your edit is saved as a new version and your review is recorded.`
        : `Thanks, ${first}. Your review is recorded${request.version ? ` for version ${request.version}` : ""}.`,
  };
}

/**
 * The expert answers the drafted question through the link, in their own words. The
 * answer lands on the expert question under their name, exactly as a pasted reply would, and the
 * link is spent. Nothing is approved, and the reply records no model's words. D-337: one model call
 * may run for a link, to read a file the expert sent (charged to who asked, ten a day); its reading
 * is shown as Signet's, and `expert_file_read_ids` name the files on the event (D-337b1: up to five).
 */
/** Signet Lite B5: a question the writer closed by approving without it. An expert who answers from an open tab is told so, not that the link was withdrawn. */
function closedByApprovalWords(db: Db, sme_question_id: string): string | null {
  const q = db.select({ status: sme_questions.status }).from(sme_questions).where(eq(sme_questions.sme_question_id, sme_question_id)).get();
  if (q?.status !== "withdrawn") return null;
  const last = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.related_object_type, "sme_question"), eq(workflow_events.related_object_id, sme_question_id), eq(workflow_events.event_type, "sme_question.withdrawn")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  return last?.metadata?.reason === CLOSED_BY_APPROVAL ? "No longer needed. The answer was approved without this question, so nothing was recorded. Thank you." : null;
}

export function recordExpertAnswer(db: Db, input: { token: string; answer_text: string; verdict?: Verdict | null; gate_choices?: Record<string, string> | null; expert_file_read_ids?: readonly string[]; statements?: readonly StatementChoice[]; now?: Date }): RecordResult {
  const now = input.now ?? new Date();
  const link = resolveReviewLink(db, input.token, now);
  if (link.state === "unknown" || link.request?.target_type !== "sme_question") return { ok: false, message: "This link does not match an open question. Ask the person who sent it." };
  if (link.state === "revoked") return { ok: false, message: closedByApprovalWords(db, link.request.target_id) ?? "This link was withdrawn. Ask the person who sent it for a new one." };
  if (link.state === "expired") return { ok: false, message: "This link has expired. Ask the person who sent it for a new one." };
  if (link.state === "completed") return { ok: false, message: "Your answer is already recorded. A new answer needs a new link." };
  const request = link.request;
  // D-271: on a gate, the expert says for themselves whether TSI meets it; words alone never decide.
  const verdict = input.verdict ?? null;
  const question = verdict ? db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, request.target_id)).get() : undefined;
  if (verdict && (!question || !asksAboutGate(db, question))) return { ok: false, message: "This one asks for an answer, not whether TSI meets it." };
  const missing = wordsMissing(verdict, input.answer_text);
  if (missing) return { ok: false, message: missing };
  // D-402: a "We meet this" on a one-choice gate names the choice that is true for TSI.
  const lists = question && verdict ? choiceLists(db, question) : [];
  const unchosen = choiceProblem(lists, verdict, input.gate_choices);
  if (unchosen) return { ok: false, message: unchosen };
  const gate_choices = keptChoices(lists, verdict, input.gate_choices);
  // D-338: choices on the question's statements, each checked here; the words may go without them.
  const choices = verdict ? [] : (input.statements ?? []);
  if (choices.length) {
    const problem = choicesProblem(db, request.target_id, choices);
    if (problem) return { ok: false, message: problem };
  }
  const text = input.answer_text.trim() || (verdict === "meets" ? MEETS_WORDS : "");
  if (!text && !choices.length) return { ok: false, message: "Write your answer first." };
  if (!choices.length) return db.transaction(() => recordOnce(db, request, text, question && verdict ? { question, verdict, gate_choices } : null, now, input.expert_file_read_ids));

  // A refused record undoes the choices with it: the transaction throws, and the refusal is returned.
  let refused: RecordResult | null = null;
  try {
    return db.transaction((tx) => {
      const q = tx.select().from(sme_questions).where(eq(sme_questions.sme_question_id, request.target_id)).get();
      if (!q) {
        refused = { ok: false, message: "This link does not match an open question. Ask the person who sent it." };
        throw new Error("refused");
      }
      const rows = answerStatements(tx, { question: q, person_id: request.reviewer_person_id, review_id: request.review_id, choices, now });
      const r = recordOnce(db, request, [text, statementLines(rows)].filter(Boolean).join("\n\n"), null, now, input.expert_file_read_ids);
      if (!r.ok) {
        refused = r;
        throw new Error("refused");
      }
      return { ...r, message: sentLine(choices) };
    });
  } catch (err) {
    if (refused) return refused;
    throw err;
  }
}

function recordOnce(db: Db, request: typeof review_requests.$inferSelect, text: string, verdict: { question: typeof sme_questions.$inferSelect; verdict: Verdict; gate_choices?: Record<string, string> | null } | null, now: Date, files?: readonly string[]): RecordResult {
  const answered = recordAnswer(db, { sme_question_id: request.target_id, answer_text: text, actor_id: request.reviewer_person_id });
  if (!answered.ok) return { ok: false, message: answered.error };
  const done = db
    .update(review_requests)
    .set({ status: "completed", completed_at: now.toISOString(), edited_text: text })
    .where(and(eq(review_requests.review_id, request.review_id), eq(review_requests.status, "open")))
    .returning()
    .get();
  if (!done) return { ok: false, message: "Your answer is already recorded." };
  if (verdict) recordVerdict(db, { question: verdict.question, verdict: verdict.verdict, person_id: request.reviewer_person_id, now, gate_choices: verdict.gate_choices });
  event(db, done, "review_request.recorded", request.reviewer_person_id, "open", null, { via: "review_link", answered_question: true, characters: text.length, ...(files?.length ? { expert_file_read_ids: [...files] } : {}) });
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, request.reviewer_person_id)).get()?.name ?? "you";
  const first = firstName(name);
  return { ok: true, request: done, message: `Thanks, ${first}. Your answer is recorded.` };
}

/** Withdraws an open link. The row stays; the token stops working. */
export function revokeReviewRequest(db: Db, input: { review_id: string; actor_id: string; reason?: string; now?: Date }): RecordResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to withdraw the link." };
  const now = input.now ?? new Date();
  const row = db
    .update(review_requests)
    .set({ status: "revoked", revoked_by: input.actor_id, revoked_at: now.toISOString() })
    .where(and(eq(review_requests.review_id, input.review_id), eq(review_requests.status, "open")))
    .returning()
    .get();
  if (!row) return { ok: false, message: "Only an open link can be withdrawn." };
  event(db, row, "review_request.revoked", input.actor_id, "open", input.reason?.trim() || null, {});
  return { ok: true, request: row, message: "Link withdrawn. It no longer opens." };
}

/** Every link on an RFP, newest first, with the reviewer's name, for Write › Expert questions. */
export function reviewRequestsFor(db: Db, rfp_id: string, now = new Date()) {
  return db
    .select({ request: review_requests, reviewer: people.name, department: people.department })
    .from(review_requests)
    .innerJoin(people, eq(people.person_id, review_requests.reviewer_person_id))
    // A shared go/no-go summary is read, not reviewed: its links are listed on the summary's own page.
    .where(and(eq(review_requests.rfp_id, rfp_id), ne(review_requests.target_type, "go_no_go_summary")))
    .orderBy(desc(review_requests.created_at))
    .all()
    .map(({ request, reviewer, department }) => ({
      ...request,
      reviewer,
      department,
      shownStatus: request.status === "open" && new Date(request.expires_at).getTime() <= now.getTime() ? ("expired" as const) : request.status,
    }));
}

/**
 * The review links on one question's answer, any version: the ones still open and the ones
 * recorded, newest first. Write shows them under the question so a send-back isn't missed.
 */
export function answerReviewsFor(db: Db, requirement_id: string, now = new Date()) {
  return db
    .select({ request: review_requests, reviewer: people.name })
    .from(review_requests)
    .innerJoin(response_items, eq(response_items.response_item_id, review_requests.target_id))
    .innerJoin(people, eq(people.person_id, review_requests.reviewer_person_id))
    .where(and(eq(review_requests.target_type, "response_item"), eq(response_items.requirement_id, requirement_id), inArray(review_requests.status, ["open", "completed"])))
    .orderBy(desc(review_requests.created_at))
    .all()
    .filter(({ request }) => request.status === "completed" || new Date(request.expires_at).getTime() > now.getTime());
}
