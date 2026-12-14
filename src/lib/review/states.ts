import type { ACTOR_TYPE, SME_QUESTION_STATUS, WorkflowEventType } from "@/lib/domain/enums";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { txDb, type Tx } from "@/lib/domain/tx";
import { currentResponse, firstVersion, nextVersionNumber, savedMeanwhile, writeVersion, type SavedFirst } from "@/lib/domain/latest-version";
import { expert_desks, people, requirements, response_items, review_requests, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { openPageFor, pageLapsed } from "./expert-page";
import { rfpIs } from "@/lib/rfp/state-words";
import { isClosed } from "@/lib/rfp/lifecycle";
import { certificationCheck } from "@/lib/governance/certifications";
import { certificationsForRfp } from "@/lib/governance/certifications-fact";
import { checkedVersions, countVerdicts } from "@/lib/governance/run";
import { recordEvent } from "@/lib/domain/events";
import { turnPerson } from "@/lib/domain/charge";
import { sha256Hex } from "@/lib/text/hash";
import { figuresRefusal } from "@/lib/exhibits/figure-rules";
import { asksAboutGate } from "./gate-verdicts";
import { CHECKS_NOT_READ, isApprovedStatus } from "@/lib/review/approved";
import type { AddedWords } from "@/lib/write/added-words";
import { addedSourceIds } from "@/lib/write/added-sources";
import { reopenWhenUndone, startWhenDone } from "@/lib/export/final-qa-start";
import { reasonOrNone } from "@/lib/domain/reasons";
import { carriedFields, sameFields } from "@/lib/write/field-values";

/**
 * WO-review item 1. The only writers of `response_items.status` after drafting.
 * Every one of them records a person, appends to `change_history`, and writes an
 * append-only workflow event (AGENTS.md rule 7). Nothing here sends anything.
 */

export type ResponseItemRow = typeof response_items.$inferSelect;
/** A refusal because someone saved first carries who and which version (D-430), so a page can keep the words and say so. */
export type StateResult = { ok: true; response_item: ResponseItemRow; needs_sending?: string[] } | { ok: false; error: string; saved_first?: SavedFirst };

/** Ties every write on one answer to one event stream. */
const correlationFor = (response_item_id: string) => `review-${response_item_id}`;

/**
 * Who the event says acted, when it isn't a person at a page: an agent passes its own actor type
 * and its call's correlation id (OpContext). Left out, the event reads as a person's, as before.
 */
export interface EventActor {
  actor_type?: (typeof ACTOR_TYPE)[number];
  correlation_id?: string;
}

function writeEvent(
  db: Db | Tx,
  item: ResponseItemRow,
  event_type: WorkflowEventType,
  actor_id: string,
  previous_state: string,
  new_state: string,
  reason: string | null,
  metadata: Record<string, unknown>,
  by: EventActor = {},
) {
  recordEvent(db, {
    correlation_id: by.correlation_id ?? correlationFor(item.response_item_id),
    rfp_id: item.rfp_id,
    event_type,
    actor_type: by.actor_type ?? "user",
    actor_id,
    previous_state,
    new_state,
    reason,
    related_object_type: "response_item",
    related_object_id: item.response_item_id,
    metadata,
  });
}

/** The row a reviewer is looking at: highest version for that requirement. */
export function currentVersion(db: Db, requirement_id: string): ResponseItemRow | undefined {
  return currentResponse(db, requirement_id);
}

const load = (db: Db, response_item_id: string) => db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();

/**
 * Two people with the same answer open. The second save or approval would act
 * on a version that is no longer current, writing a duplicate version or approving words the
 * other person already replaced. Refuse it and say what changed.
 */
function staleVersion(db: Db, item: ResponseItemRow): { ok: false; error: string; saved_first: SavedFirst } | null {
  const latest = currentVersion(db, item.requirement_id);
  if (!latest || latest.response_item_id === item.response_item_id) return null;
  const said = savedMeanwhile(db, latest, item.version);
  return { ok: false, error: said.message, saved_first: said.saved_first };
}

/**
 * An edit never overwrites a draft: it writes the next version. An approved
 * answer goes back to review, because a reviewer who rewrites it has not approved the new text.
 */
export function editResponse(db: Db, input: { response_item_id: string; response_text: string; actor_id: string; added?: AddedWords } & EventActor): StateResult {
  const previous = load(db, input.response_item_id);
  if (!previous) return { ok: false, error: "No such answer." };
  if (!input.response_text.trim()) return { ok: false, error: "An edit needs text. Use Send back to return it to drafting." };
  if (input.response_text === previous.response_text) return { ok: false, error: "Nothing changed, so no version was written." };
  const stale = staleVersion(db, previous);
  if (stale) return stale;
  // D-459: a picture new to the answer holds the rules Put a picture in holds, whoever saves it.
  const pictures = figuresRefusal(db, { requirement_id: previous.requirement_id, before: previous.response_text, after: input.response_text });
  if (pictures) return { ok: false, error: pictures };
  return nextVersion(db, { latest: previous, from: previous, response_text: input.response_text, actor_id: input.actor_id, ...(input.added ? { added: input.added } : {}), by: { actor_type: input.actor_type, correlation_id: input.correlation_id } });
}

/**
 * An older version's words come back as the next version, under the name of the
 * person who restored them. History is never rewritten: every version stays. Like an edit, it
 * clears an approval, and the checks read it again. D-563: the newest version's fields stay; a version
 * with the same words comes back for its fields alone.
 */
export function restoreVersion(db: Db, input: { response_item_id: string; actor_id: string }): StateResult {
  const older = load(db, input.response_item_id);
  if (!older) return { ok: false, error: "No such answer." };
  const latest = currentVersion(db, older.requirement_id)!;
  if (latest.response_item_id === older.response_item_id) return { ok: false, error: "This is already the latest version." };
  if (latest.response_text === older.response_text && sameFields(latest.fields, older.fields)) return { ok: false, error: `Version ${latest.version} already has these words.` };
  return nextVersion(db, { latest, from: older, response_text: older.response_text, actor_id: input.actor_id, restored: true });
}

/** D-563: one of the row's other cells in the buyer's spreadsheet, by its cell and the buyer's header, and its new value ("" empties it). */
export interface FieldChange {
  cell: string;
  label: string;
  value: string;
}

/**
 * D-563. The answer's next version with one field's value changed, as a person's edit: the words stay as they are, so what
 * the checks found on them stays, and an approval is cleared, since the buyer reads the new value too.
 */
export function changeField(db: Db, input: { response_item_id: string; actor_id: string; field: FieldChange } & EventActor): StateResult {
  const previous = load(db, input.response_item_id);
  if (!previous) return { ok: false, error: "No such answer." };
  if ((previous.fields?.[input.field.cell] ?? "") === input.field.value) return { ok: false, error: "Nothing changed, so no version was written." };
  const stale = staleVersion(db, previous);
  if (stale) return stale;
  return nextVersion(db, { latest: previous, from: previous, response_text: previous.response_text, actor_id: input.actor_id, field: input.field, by: { actor_type: input.actor_type, correlation_id: input.correlation_id } });
}

/** D-233: a graphic put in, taken out or moved, which Undo withdraws as it withdraws restored words. */
export interface FigureChange {
  figure: "inserted" | "removed" | "moved";
  exhibit_id: string;
  /** The exhibit's name, for the history and Undo's list. */
  exhibit: string;
}

/**
 * D-233. The answer's next version with a graphic put in, taken out or moved: the words stay as
 * they are. Like an edit, it clears an approval, and the checks read it again. It records what Undo
 * checks before it withdraws it, on a page or in an Ask turn.
 */
export function changeFigures(db: Db, input: { response_item_id: string; response_text: string; actor_id: string; change: FigureChange } & EventActor): StateResult {
  const previous = load(db, input.response_item_id);
  if (!previous) return { ok: false, error: "No such answer." };
  if (input.response_text === previous.response_text) return { ok: false, error: "Nothing changed, so no version was written." };
  const stale = staleVersion(db, previous);
  if (stale) return stale;
  const pictures = figuresRefusal(db, { requirement_id: previous.requirement_id, before: previous.response_text, after: input.response_text });
  if (pictures) return { ok: false, error: pictures };
  return nextVersion(db, { latest: previous, from: previous, response_text: input.response_text, actor_id: input.actor_id, figure: input.change, by: { actor_type: input.actor_type, correlation_id: input.correlation_id } });
}

/**
 * Words restored in an Ask turn record what Undo this turn checks before it withdraws
 * them (`lib/draft/draft-undo.ts`): the text it left, and the question's status, which a restore
 * leaves as it was, so there is no status to put back.
 */
function restoredInTurn(db: Db, row: ResponseItemRow): { text_sha256: string; requirement_status: string | null } | Record<string, never> {
  if (!turnPerson()) return {};
  const status = db.select({ status: requirements.status }).from(requirements).where(eq(requirements.requirement_id, row.requirement_id)).get()?.status;
  return { text_sha256: sha256Hex(row.response_text), requirement_status: status ?? null };
}

/** The checks read the version before, and the words are the same: this version counts as checked too. */
function carryChecks(db: Db, from: ResponseItemRow, row: ResponseItemRow) {
  recordEvent(db, {
    correlation_id: correlationFor(row.response_item_id),
    rfp_id: row.rfp_id,
    event_type: "response_item.governance_checked",
    actor_type: "system",
    actor_id: "governance.runGovernance",
    previous_state: row.status,
    new_state: row.status,
    related_object_type: "response_item",
    related_object_id: row.response_item_id,
    metadata: { ...countVerdicts(row.governance_flags), risk_score: row.risk_score, carried_from_version: from.version },
  });
}

/** What Undo checks before it takes a graphic's or a field's change back (D-233, D-563), on a page or in a turn: the text it left and the question's status. */
function figureUndo(db: Db, row: ResponseItemRow) {
  const status = db.select({ status: requirements.status }).from(requirements).where(eq(requirements.requirement_id, row.requirement_id)).get()?.status;
  return { text_sha256: sha256Hex(row.response_text), requirement_status: status ?? null };
}

/**
 * Writes the version after `latest` with these words. Everything else rides along from `from`,
 * the version the words came from: an edit's own version, or the older one a restore brings back.
 */
function nextVersion(
  db: Db,
  /** `added`: D-540, words a person added with no source. The edit's event records who added which words; no expert is asked. */
  input: { latest: ResponseItemRow; from: ResponseItemRow; response_text: string; actor_id: string; restored?: boolean; figure?: FigureChange; added?: AddedWords; field?: FieldChange; by?: EventActor },
): StateResult {
  const { latest, from } = input;
  const at = new Date().toISOString();
  // The checks read the words: a graphic, a field beside them, or a version brought back for its fields alone (D-563) leaves what they found standing.
  const sameWords = !!input.figure || !!input.field || (!!input.restored && input.response_text === latest.response_text);
  // D-563: a restore of older words keeps the newest version's fields, so a value set since is never emptied; only a
  // restore for the fields alone (the same words) brings back the older version's fields.
  const fieldsFrom = input.restored && !sameWords ? latest : from;
  const added_sources = sameWords ? [] : addedSourceIds(db, from, input.response_text);
  // Two saves in the same instant both pass the stale check; writeVersion gives the loser the same refusal.
  const written = writeVersion(db, { requirement_id: latest.requirement_id, open: latest.version }, () => {
    const row = db
      .insert(response_items)
      .values({
        // Sources and routing ride along; approval and every check belong to the old text.
        ...from,
        // D-563: the row's other cells ride along as the words do, unless this version sets one.
        ...carriedFields(fieldsFrom, input.field && { [input.field.cell]: input.field.value }),
        status: isApprovedStatus(latest.status) ? "needs_domain_review" : latest.status,
        owner_approved_by: null,
        owner_approved_at: null,
        final_approved_at: null,
        // D-233: a graphic put in, out or moved leaves the words as they were, so what the checks found on them stays.
        ...(sameWords
          ? {}
          : {
              governance_flags: [],
              risk_score: null,
              // The drafter's confidence graded the old words; showing it on new ones reads as checked (D-050).
              confidence_profile: null,
              // So were its claims: the sentence check fills them from these words.
              claims: [],
            }),
        response_item_id: crypto.randomUUID(),
        created_at: at,
        version: nextVersionNumber(db, latest, latest.version),
        response_text: input.response_text,
        edited_by: input.actor_id,
        edited_at: at,
        change_history: [...latest.change_history, { at, actor_id: input.actor_id, action: input.restored ? "restored" : "edited", from_version: from.version, ...(input.field ? { field: input.field.cell } : {}) } as ResponseItemRow["change_history"][number]],
      })
      .returning()
      .get();

    writeEvent(db, row, "response_item.edited", input.actor_id, latest.status, row.status, null, {
      requirement_id: row.requirement_id,
      from_version: latest.version,
      version: row.version,
      characters: row.response_text.length,
      ...(input.restored ? { restored_from: from.version, ...restoredInTurn(db, row) } : {}),
      ...(input.figure ? { ...input.figure, ...figureUndo(db, row) } : {}),
      ...(input.added ? { added_words: input.added } : {}),
      ...(added_sources.length ? { added_sources } : {}),
      ...(input.field ? { field: { cell: input.field.cell, label: input.field.label, before: from.fields?.[input.field.cell] ?? "", after: input.field.value }, ...figureUndo(db, row) } : {}),
    }, input.by);
    if (sameWords && checkedVersions(db, [latest.response_item_id]).has(latest.response_item_id)) carryChecks(db, latest, row);
    return row;
  });
  return written.ok ? { ok: true, response_item: written.value } : written;
}

/**
 * An answer written by a person where no draft exists yet. It starts at version 1 with no
 * run, no frozen set and no citations: nothing claims a source it didn't read. From here it
 * is an answer like any other, so checks, edits, review links and approval all apply.
 */
export function writeResponse(db: Db, input: { rfp_id: string; requirement_id: string; response_text: string; actor_id: string } & EventActor): StateResult {
  if (!input.actor_id.trim()) return { ok: false, error: "A person has to write the answer." };
  const text = input.response_text.replace(/\r\n/g, "\n").trim();
  if (!text) return { ok: false, error: "Write the answer first." };
  const requirement = db.select().from(requirements).where(eq(requirements.requirement_id, input.requirement_id)).get();
  if (!requirement || requirement.rfp_id !== input.rfp_id) return { ok: false, error: "No such question on this RFP." };
  const latest = currentVersion(db, input.requirement_id);
  // D-430: the drafter or another tab wrote version 1 while this person was writing; their words are kept on the page.
  if (latest) {
    const said = savedMeanwhile(db, latest);
    // An agent or Ask reads the words: writing again cannot work, so they say to edit the version that is there.
    const error = said.message.replace(/Read version (\d+) first, then try again\.$/, "Edit version $1 instead, so its history stays.");
    return { ok: false, error, saved_first: said.saved_first };
  }
  const pictures = figuresRefusal(db, { requirement_id: input.requirement_id, before: "", after: text });
  if (pictures) return { ok: false, error: pictures };

  const added = addedSourceIds(db, null, text);
  const at = new Date().toISOString();
  const written = writeVersion(db, { requirement_id: input.requirement_id }, () => {
    const row = db
      .insert(response_items)
      .values({
        rfp_id: input.rfp_id,
        requirement_id: input.requirement_id,
        version: firstVersion(db, input),
        response_text: text,
        status: "drafted",
        edited_by: input.actor_id,
        edited_at: at,
        change_history: [{ at, actor_id: input.actor_id, action: "written" }],
        created_at: at,
      })
      .returning()
      .get();

    writeEvent(db, row, "response_item.written", input.actor_id, "not_started", row.status, null, {
      requirement_id: row.requirement_id,
      version: row.version,
      characters: row.response_text.length,
      ...(added.length ? { added_sources: added } : {}),
    }, { actor_type: input.actor_type, correlation_id: input.correlation_id });
    db.update(requirements).set({ status: "drafted" }).where(eq(requirements.requirement_id, input.requirement_id)).run();
    return row;
  });
  return written.ok ? { ok: true, response_item: written.value } : written;
}

/**
 * Why Approve refuses this version, in the words it refuses with, or null when it can be approved: already approved, a newer
 * version saved since, or a blocked claim in its words. Ask's always-human card reads it too, so it refuses as the button does.
 */

export function approveRefusal(db: Db, item: ResponseItemRow): string | null {
  if (isApprovedStatus(item.status)) return "This version is already approved.";
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, item.rfp_id)).get();
  if (rfp && isClosed(rfp.state)) return `This RFP is ${rfpIs(rfp.state)}, so nothing more is approved for it.`;
  const stale = staleVersion(db, item);
  if (stale) return stale.error;
  // Stored flags can be missing (fresh draft, or an edit cleared them), so the pure D3 check runs on this text every time.
  const stored = item.governance_flags.filter((f) => f.verdict === "blocked");
  const fresh = certificationCheck(item.response_text, certificationsForRfp(db, item.rfp_id)).filter((f) => f.verdict === "blocked" && !stored.some((s) => s.claim_text.toLowerCase().includes(f.claim_text.toLowerCase())));
  const blocked = [...stored, ...fresh];
  if (blocked.length > 0) {
    const named = [...new Set(blocked.map((f) => `“${f.claim_text.replace(/[.\s]+$/, "")}”`))].join(", ");
    return `${blocked.length} blocked ${blocked.length === 1 ? "claim" : "claims"} on this answer: ${named}. TSI cannot say ${blocked.length === 1 ? "this" : "these"}, so edit ${blocked.length === 1 ? "it" : "them"} out, then approve the new version.`;
  }
  return null;
}

/**
 * A `blocked` governance flag is a compliance stop, not a warning: the answer can't be
 * approved while the claim is in its text. Edit
 * the claim out and approve the new version. A written reason still rides along with an
 * approval over contradicted claims, and it lands in the event ledger.
 */
/** What a batch or an agent's approval says when a check doubts a statement: a person approves that one on Review. */
export const RED_ON_REVIEW = "A check found a statement in it that may not be correct, so approve it on Review.";

/**
 * `over_doubts` is a person's own Approve on this one answer, where the doubted statements were shown (Review and Ask's
 * card): it approves over them, with their reason or "No reason given." (D-545, NB-4). A batch, a clean approve or an
 * agent's request never sets it, so an answer a check doubts is left for a person to read.
 */
export function approveResponse(db: Db, input: { response_item_id: string; actor_id: string; note?: string; override_reason?: string; over_doubts?: boolean }): StateResult {
  const item = load(db, input.response_item_id);
  if (!item) return { ok: false, error: "No such answer." };
  const refused = approveRefusal(db, item);
  if (refused) return { ok: false, error: refused };
  // D-545 (NB-4): approving over a statement a check doubts is recorded as an override, with the person's reason or
  // "No reason given." A blocked claim still refuses above (`approveRefusal`): it is a compliance stop, not a reason.
  const red = item.governance_flags.some((f) => f.verdict === "red");
  if (red && !input.over_doubts) return { ok: false, error: RED_ON_REVIEW };
  const override = red ? reasonOrNone(input.override_reason) : input.override_reason?.trim() || undefined;
  // D-560: approval never waits on the checks (D-545). The event records whether they had read these words.
  const checks_read = checkedVersions(db, [item.response_item_id]).has(item.response_item_id);

  const at = new Date().toISOString();
  const row = db.transaction((tx) => {
    const row = tx
      .update(response_items)
      .set({
        status: "approved",
        owner_approved_by: input.actor_id,
        owner_approved_at: at,
        change_history: [...item.change_history, { at, actor_id: input.actor_id, action: override ? "approved_with_override" : "approved", from_version: item.version }],
      })
      .where(eq(response_items.response_item_id, input.response_item_id))
      .returning()
      .get();

    // D-560: the Activity entry says so when the checks had not read these words.
    const said = [override ?? input.note, checks_read ? null : CHECKS_NOT_READ].filter(Boolean).join(" ") || null;
    writeEvent(tx, row, "response_item.approved", input.actor_id, item.status, "approved", said, {
      requirement_id: row.requirement_id,
      version: row.version,
      override_reason: override ?? null,
      // A blocked claim refuses above, so none is ever approved over; the field stays as older approvals wrote it.
      overridden_flags: [] as string[],
      note: input.note ?? null,
      checks_read,
    });
    tx.update(requirements).set({ status: "reviewed" }).where(eq(requirements.requirement_id, row.requirement_id)).run();
    withdrawUnsentSignetQuestions(tx, row, input.actor_id);
    // D-528: the approval that makes the last question done starts final QA, in this transaction.
    startWhenDone(tx, { rfp_id: row.rfp_id, actor_id: input.actor_id, correlation_id: correlationFor(row.response_item_id), by: { response_item_id: row.response_item_id } });
    return row;
  });
  return { ok: true, response_item: row };
}

/** The reason a withdrawal by approval carries in its event. */
export const WITHDRAWN_BY_APPROVAL = "answer_approved";

/**
 * D-456 (Nikki, Nov 9). An approved answer no longer waits on the expert questions Signet drafted
 * for it on its own (autopilot's thin-draft questions), so approving withdraws each one that is
 * still unsent and that nobody has touched since it was drafted. A question a person drafted,
 * approved to send or worked on stays, and so does a gate question or one inside an expert
 * document: those ask for more than a missing fact. Approval's way back is Send back, and sending
 * the approved version back brings these questions back too (`restoreWithdrawnByApproval`).
 */
function withdrawUnsentSignetQuestions(tx: Tx, row: ResponseItemRow, actor_id: string): void {
  const waiting = tx
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.requirement_id, row.requirement_id), eq(sme_questions.status, "pending_dispatch_approval")))
    .all();
  for (const q of waiting) {
    if (q.expert_document_id || asksAboutGate(tx, q)) continue;
    const events = tx
      .select({ type: workflow_events.event_type, actor_type: workflow_events.actor_type })
      .from(workflow_events)
      .where(and(eq(workflow_events.related_object_type, "sme_question"), eq(workflow_events.related_object_id, q.sme_question_id)))
      .all();
    // Only Signet's own draft, and nothing since: the drafted event is the question's only one.
    if (events.length !== 1 || events[0].type !== "sme_question.drafted" || events[0].actor_type !== "system") continue;
    tx.update(sme_questions).set({ status: "withdrawn" }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
    recordEvent(tx, {
      correlation_id: correlationFor(row.response_item_id),
      rfp_id: q.rfp_id,
      event_type: "sme_question.withdrawn",
      actor_type: "user",
      actor_id,
      previous_state: "pending_dispatch_approval",
      new_state: "withdrawn",
      reason: "The answer was approved before this question was sent.",
      related_object_type: "sme_question",
      related_object_id: q.sme_question_id,
      metadata: { reason: WITHDRAWN_BY_APPROVAL, response_item_id: row.response_item_id, version: row.version, domain: q.domain },
    });
  }
}

/** The reason a close by "Approve without expert input" carries in its event (Signet Lite B5). */
export const CLOSED_BY_APPROVAL = "approved_without_expert";

/** An expert question already sent and not yet answered: what "Approve without expert input" closes. */
const SENT_OPEN = ["approved_for_dispatch", "awaiting_response", "overdue"] as const;

/** The sent, unanswered expert questions on an answer's question that "Approve without expert input" would close. Gate and document questions stay out. */
export function openSentAsks(db: Db | Tx, requirement_id: string) {
  return db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.requirement_id, requirement_id), inArray(sme_questions.status, [...SENT_OPEN])))
    .all()
    .filter((q) => !q.expert_document_id && !asksAboutGate(db as Db, q));
}

/** The open sent asks with each expert's name, for the Answers page's "Approve without expert input". */
export function openSentAskNames(db: Db, requirement_id: string): Array<{ id: string; name: string }> {
  return openSentAsks(db, requirement_id).map((q) => ({
    id: q.sme_question_id,
    name: (q.sme_person_id && db.select({ name: people.name }).from(people).where(eq(people.person_id, q.sme_person_id)).get()?.name) || "the expert",
  }));
}

/**
 * Signet Lite B5 (D-489). Approves a version and closes the expert questions it no longer waits on, with the person's
 * name and reason: a writer often gets the answer another way (a call, an email, the lead). `seen` is the open asks the
 * dialog showed; one the expert answered since is never closed, and the act says so, so their answer is read first.
 * Each closed question's link item stops, and Send back on this version opens them again (`restoreWithdrawnByApproval`).
 */
export function approveWithoutExpert(
  db: Db,
  input: { response_item_id: string; actor_id: string; reason: string; seen: string[]; override_reason?: string },
): { ok: true; response_item: ResponseItemRow; closed: Array<{ sme_question_id: string; name: string | null }> } | { ok: false; error: string } {
  const reason = reasonOrNone(input.reason);
  const item = load(db, input.response_item_id);
  if (!item) return { ok: false, error: "No such answer." };
  const seen = db.select().from(sme_questions).where(inArray(sme_questions.sme_question_id, input.seen.length ? input.seen : [""])).all();
  const answered = seen.find((q) => q.requirement_id === item.requirement_id && q.status === "answered");
  if (answered) {
    const who = answered.sme_person_id ? db.select({ name: people.name }).from(people).where(eq(people.person_id, answered.sme_person_id)).get()?.name : null;
    return { ok: false, error: `${who ?? "The expert"} answered while you were approving. Read the answer first.` };
  }
  // Only the asks the person saw are closed: one sent after the dialog opened stays open for its expert.
  const open = openSentAsks(db, item.requirement_id).filter((q) => input.seen.includes(q.sme_question_id));
  if (!open.length) return { ok: false, error: "No expert question is open on this answer, so use Approve." };
  const at = new Date().toISOString();
  try {
    return db.transaction((tx) => {
      const approved = approveResponse(tx as unknown as Db, { response_item_id: input.response_item_id, actor_id: input.actor_id, note: reason, override_reason: input.override_reason, over_doubts: true });
      if (!approved.ok) throw new Error(approved.error);
      const closed: Array<{ sme_question_id: string; name: string | null }> = [];
      for (const q of open) {
        tx.update(sme_questions).set({ status: "withdrawn" }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
        const links = tx
          .update(review_requests)
          .set({ status: "revoked", revoked_by: input.actor_id, revoked_at: at })
          .where(and(eq(review_requests.target_type, "sme_question"), eq(review_requests.target_id, q.sme_question_id), eq(review_requests.status, "open")))
          .returning({ review_id: review_requests.review_id })
          .all();
        recordEvent(tx, {
          correlation_id: correlationFor(item.response_item_id),
          rfp_id: q.rfp_id,
          event_type: "sme_question.withdrawn",
          actor_type: "user",
          actor_id: input.actor_id,
          previous_state: q.status,
          new_state: "withdrawn",
          reason,
          related_object_type: "sme_question",
          related_object_id: q.sme_question_id,
          metadata: { reason: CLOSED_BY_APPROVAL, response_item_id: item.response_item_id, version: item.version, domain: q.domain, review_ids: links.map((l) => l.review_id) },
        });
        const name = q.sme_person_id ? (tx.select({ name: people.name }).from(people).where(eq(people.person_id, q.sme_person_id)).get()?.name ?? null) : null;
        closed.push({ sme_question_id: q.sme_question_id, name });
      }
      return { ok: true as const, response_item: approved.response_item, closed };
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Nothing was approved. Try again." };
  }
}

/** Back to drafting with a reason. `needs_source` says what is missing: a source. */
export function sendBack(db: Db, input: { response_item_id: string; actor_id: string; reason: string }): StateResult {
  const item = load(db, input.response_item_id);
  if (!item) return { ok: false, error: "No such answer." };
  if (!input.reason.trim()) return { ok: false, error: "Say what is missing. The drafter reads this reason." };

  const at = new Date().toISOString();
  const row = db.transaction((tx) => {
    const row = tx
      .update(response_items)
      .set({
        status: "needs_source",
        change_history: [...item.change_history, { at, actor_id: input.actor_id, action: "sent_back", from_version: item.version }],
      })
      .where(eq(response_items.response_item_id, input.response_item_id))
      .returning()
      .get();

    writeEvent(tx, row, "response_item.sent_back", input.actor_id, item.status, "needs_source", input.reason, {
      requirement_id: row.requirement_id,
      version: row.version,
    });
    const needs_sending = isApprovedStatus(item.status) ? restoreWithdrawnByApproval(tx, row, input.actor_id) : [];
    // D-528: sending back the approval that started final QA moves the RFP back.
    if (isApprovedStatus(item.status)) reopenWhenUndone(tx, { rfp_id: row.rfp_id, actor_id: input.actor_id, correlation_id: correlationFor(row.response_item_id), by: { response_item_id: row.response_item_id } });
    return { row, needs_sending };
  });
  return { ok: true, response_item: row.row, needs_sending: row.needs_sending };
}

/**
 * D-456's way back. Send back is approval's (`answer_approve` names it), so sending back an approved
 * version brings back the expert questions that approving it withdrew: each goes back to waiting for
 * approval to send. Only while the question still is as the approval left it, withdrawn with that
 * event its newest. The event is the swapped one, `sme_question.drafted`, naming the withdrawal it
 * reverses, so readers that drop reversed events (`withoutReversed`) no longer show the withdrawal.
 */
/**
 * Whether the person still has a link that works on this RFP: their link across RFPs, open and not lapsed, or an open
 * RFP link not yet expired. A lapsed or replaced link is never revived (expert-page.ts), so a question can only go back
 * on a link that works.
 */
function linkWorks(tx: Tx, person_id: string, rfp_id: string, now: Date): boolean {
  const page = openPageFor(txDb(tx), person_id);
  if (page && !pageLapsed(page, now)) return true;
  return tx
    .select({ expires_at: expert_desks.expires_at })
    .from(expert_desks)
    .where(and(eq(expert_desks.person_id, person_id), eq(expert_desks.rfp_id, rfp_id), eq(expert_desks.status, "open")))
    .all()
    .some((d) => new Date(d.expires_at).getTime() > now.getTime());
}

/** Returns the names of the experts whose questions went back but need sending again, because their link no longer works. */
function restoreWithdrawnByApproval(tx: Tx, row: ResponseItemRow, actor_id: string, now: Date = new Date()): string[] {
  const needs: string[] = [];
  const withdrawals = tx
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, row.rfp_id), eq(workflow_events.event_type, "sme_question.withdrawn"), eq(workflow_events.related_object_type, "sme_question")))
    .all()
    .filter((e) => (e.metadata?.reason === WITHDRAWN_BY_APPROVAL || e.metadata?.reason === CLOSED_BY_APPROVAL) && e.metadata?.response_item_id === row.response_item_id);
  for (const e of withdrawals) {
    if (!e.related_object_id) continue;
    const q = tx.select().from(sme_questions).where(eq(sme_questions.sme_question_id, e.related_object_id)).get();
    if (!q || q.status !== "withdrawn") continue;
    const newest = tx
      .select({ id: workflow_events.event_id, sequence: workflow_events.sequence })
      .from(workflow_events)
      .where(and(eq(workflow_events.related_object_type, "sme_question"), eq(workflow_events.related_object_id, q.sme_question_id)))
      .all()
      .sort((a, b) => b.sequence - a.sequence)[0];
    if (newest?.id !== e.event_id) continue;
    // B5: a question "Approve without expert input" closed goes back to where it was, and its link item opens again,
    // but only while the expert's link still works. Otherwise it waits, approved, to be sent again on a new link.
    const closedByApproval = e.metadata?.reason === CLOSED_BY_APPROVAL;
    const reopened = ((e.metadata?.review_ids as string[] | undefined) ?? []).filter(Boolean);
    const onLink = closedByApproval && !!q.sme_person_id && linkWorks(tx, q.sme_person_id, q.rfp_id, now);
    const back = (closedByApproval ? (onLink ? (e.previous_state ?? "awaiting_response") : "approved_for_dispatch") : "pending_dispatch_approval") as (typeof SME_QUESTION_STATUS)[number];
    tx.update(sme_questions).set({ status: back }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
    if (onLink && reopened.length) tx.update(review_requests).set({ status: "open", revoked_by: null, revoked_at: null }).where(and(inArray(review_requests.review_id, reopened), eq(review_requests.status, "revoked"))).run();
    const name = closedByApproval && !onLink && q.sme_person_id ? (tx.select({ name: people.name }).from(people).where(eq(people.person_id, q.sme_person_id)).get()?.name ?? "the expert") : null;
    if (name && !needs.includes(name)) needs.push(name);
    recordEvent(tx, {
      correlation_id: correlationFor(row.response_item_id),
      rfp_id: q.rfp_id,
      event_type: "sme_question.drafted",
      actor_type: "user",
      actor_id,
      previous_state: "withdrawn",
      new_state: back,
      reason:
        back === "pending_dispatch_approval"
          ? "The answer was sent back, so this question waits to be sent again."
          : onLink
            ? "The answer was sent back, so this question is open for the expert again."
            : `The answer was sent back. ${name}\u2019s link no longer works, so this question needs sending again.`,
      related_object_type: "sme_question",
      related_object_id: q.sme_question_id,
      metadata: { reverses: e.event_id, reverses_type: e.event_type, reason: "answer_sent_back", response_item_id: row.response_item_id, domain: q.domain },
    });
  }
  return needs;
}
