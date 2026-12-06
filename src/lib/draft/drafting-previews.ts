import { and, eq, inArray } from "drizzle-orm";
import type { ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import type { DraftingSpeed, Via } from "@/lib/domain/enums";
import { currentResponse, nextVersionNumber } from "@/lib/domain/latest-version";
import { proposed_changes, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { isJobLive } from "@/lib/extract/jobs";
import { count } from "@/lib/format/count";
import { usdFine } from "@/lib/format/money";
import { checkingIds } from "./check-answer";
import { consistencyPlan } from "./consistency";
import { estimatedDraftCostUsd, latestDraftingJob } from "./batch";
import { draftingRefusal } from "./draft";
import { applyWords, notesPlan, NOTES_CHARS, NOTES_SAME } from "./notes";
import { revisedFrom } from "./revise";
import { SPEED_MEANS, SPEED_SAME, SPEED_WORDS, speedOf } from "./speed";
import { sentBackNote } from "@/lib/write/answers";
import { cleanAnswerIds, cleanInSection } from "@/lib/write/clean-approve";
import { lastTime, sourceWords, type LastBid } from "@/lib/write/last-time";
import { sameAnswerSource, sameQuestions } from "@/lib/write/reworded";
import { heldByList, listHold } from "@/lib/extract/list-gate";
import { isApprovedStatus } from "@/lib/review/approved";
import { rowName, rowNamer } from "@/lib/extract/row-name";

/**
 * What each Drafting act's card says before anyone presses it, and what it
 * read to say it. A preview refuses, in the one shape, when there is nothing to show: the question
 * is gone, or the act would change nothing. Answers keep a version; a question, a run and the notes
 * don't, so their versions are digests of the fields read (`digest`). A press draws the preview
 * again and refuses `moved_on` once any of them changed.
 */

type Preview = ActionPreview | ActionRefusal;
type Question = typeof requirements.$inferSelect;
type Answer = typeof response_items.$inferSelect;

const nope = (message: string) => refuse("invalid_input", message);

export const NO_QUESTION = "That question is not on this RFP. Read the Draft page again for its id.";

/** One of this RFP's questions, still on its list. */
export function questionOf(db: Db, rfp_id: string, requirement_id: string): Question | undefined {
  const q = db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  return q && q.rfp_id === rfp_id && q.kind === "question" && q.status !== REMOVED_STATUS ? q : undefined;
}

/** A question and its newest answer, as a card read them. */
export const answerVersion = (q: Question, a: Answer | undefined) => ({ [`requirements:${q.requirement_id}`]: digest(q.status, q.proposed_domain_owner_id, a?.response_item_id ?? null, a?.status ?? null) });

/**
 * Why a new draft of this answer is a person's call on the Draft page, when it is: approved or
 * final words, or words a reviewer sent back with notes. Ask and agents propose a revision instead
 * (hold 6); the page's own Redraft stays the person's.
 */
export function draftHeld(db: Db, q: Question, a: Answer | undefined): string | null {
  // Named only when it holds, so a list of questions checked one by one reads no names (D-585).
  const named = (r: Question) => rowName(db, r.requirement_id) ?? "That question";
  if (!a) return null;
  if (isApprovedStatus(a.status)) return `${named(q)}'s answer is ${a.status}, so a new draft is a person's call on the Draft page. To change its words, propose a revision.`;
  if (a.status === "needs_source" && sentBackNote(db, a.response_item_id)) return `${named(q)}'s answer was sent back with notes, so a new draft is a person's call on the Draft page. To change its words, propose a revision that follows the notes.`;
  return null;
}

/** The card for one draft. A person at the page's Redraft may draft any answer, as the run lets them (review), so only other callers are held. */
export async function draftPreview(db: Db, i: { rfp_id: string; requirement_id: string }, by: { via: Via }): Promise<Preview> {
  const named = rowNamer(db, i.rfp_id);
  const refusal = draftingRefusal(db, i.rfp_id) ?? (currentResponse(db, i.requirement_id) ? null : listHold(db, i.rfp_id, i.requirement_id));
  if (refusal) return nope(refusal);
  const q = questionOf(db, i.rfp_id, i.requirement_id);
  if (!q) return nope(NO_QUESTION);
  const a = currentResponse(db, q.requirement_id);
  const held = by.via === "button" ? null : draftHeld(db, q, a);
  if (held) return nope(held);
  const each = await estimatedDraftCostUsd(db, i.rfp_id);
  const cost = each ? usdFine(each) : null;
  return {
    says: `${a ? `Draft version ${nextVersionNumber(db, a, a.version)} of ${named(q)}` : `Draft ${named(q)}`} from the library${cost ? `, about ${cost}` : ""}, charged to you`,
    shows: { question: named(q), version: nextVersionNumber(db, q, a?.version), replaces: a ? a.version : null, cost },
    versions: answerVersion(q, a),
  };
}

export function stopPreview(db: Db, i: { rfp_id: string }): Preview {
  const job = latestDraftingJob(db, i.rfp_id);
  if (!job || !isJobLive(job) || (job.status !== "running" && job.status !== "queued")) return nope("No drafting run is going.");
  return {
    says: job.status === "queued" ? "Stop the drafting run before it starts" : "Stop the drafting run after the draft in progress",
    shows: { progress: job.progress_message },
    versions: { [`jobs:${job.job_id}`]: digest(job.status) },
  };
}

export function reusePreview(db: Db, i: { rfp_id: string }): Preview {
  const refusal = draftingRefusal(db, i.rfp_id);
  if (refusal) return nope(refusal);
  const lt = lastTime(db, i.rfp_id);
  if (!lt) return nope("TSI has not submitted to this client before.");
  const held = heldByList(db, i.rfp_id);
  const ready = lt.matches.filter((m) => m.sent && !m.rework && !m.drafted && !held.has(m.requirement_id));
  const todo = ready.map((m) => m.requirement_id);
  const others = ready.filter((m) => m.from.rfp_id !== lt.bid.rfp_id);
  if (!todo.length) return nope(`Every question that matches ${sourceWords(lt.bid)} already has a draft.`);
  const what = (b: LastBid) => (b.went_out ? `what was sent in ${b.rfp_name} (${b.year})` : `the approved answers in ${b.rfp_name} (${b.year}, cancelled before it went out)`);
  const fromFirst = todo.length - others.length;
  const where = others.length ? `, ${fromFirst} from ${what(lt.bid)} and ${others.length} from ${what(others[0].from)}` : ` from ${what(lt.bid)}`;
  return {
    says: `Start ${count(todo.length, "question")}${where}, each as a draft that is checked and approved like any other`,
    shows: { from: { rfp: lt.bid.rfp_name, year: lt.bid.year, ...(lt.bid.went_out ? {} : { cancelled_before_submission: true }) }, answers: todo.length, rework_skipped: lt.matches.filter((m) => m.sent && m.rework && !m.drafted).length },
    versions: { [`last_time:${i.rfp_id}`]: digest(lt.bid.rfp_id, [...todo].sort()) },
  };
}

/** The answer a version id names, on this RFP, with its question: what Run checks and Restore act on. */
export function versionOf(db: Db, rfp_id: string, requirement_id: string, version: number | null | undefined): { q: Question; a: Answer } | string {
  const named = rowNamer(db, rfp_id);
  const q = questionOf(db, rfp_id, requirement_id);
  if (!q) return NO_QUESTION;
  const a =
    version == null
      ? currentResponse(db, q.requirement_id)
      : db.select().from(response_items).where(and(eq(response_items.requirement_id, q.requirement_id), eq(response_items.version, version))).get();
  if (!a) return version == null ? `${named(q)} has no answer yet.` : `${named(q)} has no version ${version}.`;
  return { q, a };
}

export function restorePreview(db: Db, i: { rfp_id: string; requirement_id: string; version?: number | null }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
  if (typeof found === "string") return nope(found);
  const { q, a } = found;
  const from = revisedFrom(db, a.response_item_id);
  if (!from) return nope(`Version ${a.version} of ${named(q)} is not a revision, so there is nothing to put back.`);
  const newest = currentResponse(db, q.requirement_id)!;
  const older = db.select().from(response_items).where(and(eq(response_items.requirement_id, q.requirement_id), eq(response_items.version, from.from_version))).get();
  if (!older) return nope(`Version ${from.from_version} of ${named(q)} is gone.`);
  if (older.response_text === newest.response_text) return nope(`Version ${newest.version} of ${named(q)} already has version ${from.from_version}'s words.`);
  return {
    says: `Bring back version ${from.from_version}'s words for ${named(q)}, as version ${nextVersionNumber(db, newest, newest.version)}`,
    shows: { question: named(q), from_version: from.from_version, version: nextVersionNumber(db, newest, newest.version) },
    versions: answerVersion(q, newest),
  };
}

export function copyPreview(db: Db, i: { rfp_id: string; requirement_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const refusal = draftingRefusal(db, i.rfp_id) ?? listHold(db, i.rfp_id, i.requirement_id);
  if (refusal) return nope(refusal);
  const q = questionOf(db, i.rfp_id, i.requirement_id);
  if (!q) return nope(NO_QUESTION);
  const g = sameQuestions(db, i.rfp_id).get(q.requirement_id);
  const from = sameAnswerSource(db, i.rfp_id, q.requirement_id);
  if (!g || !from) return nope("The linked question has no answer to use yet.");
  const a = currentResponse(db, q.requirement_id);
  if (a && a.response_text.trim() === from.response_text.trim()) return nope("This answer already says the same.");
  const primary = questionOf(db, i.rfp_id, g.primary_id);
  return {
    says: `Use ${primary ? named(primary) : "the linked question"}'s answer as version ${nextVersionNumber(db, q, a?.version)} of ${named(q)}`,
    shows: { question: named(q), from: primary ? named(primary) : null, from_version: from.version, version: nextVersionNumber(db, q, a?.version) },
    versions: { ...answerVersion(q, a), [`response_items:${from.response_item_id}`]: from.version },
  };
}

export function unlinkPreview(db: Db, i: { rfp_id: string; requirement_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const q = questionOf(db, i.rfp_id, i.requirement_id);
  if (!q) return nope(NO_QUESTION);
  const g = sameQuestions(db, i.rfp_id).get(q.requirement_id);
  if (!g) return nope("This question is not linked to another.");
  const others = [g.primary_id, ...g.others].filter((id) => id !== q.requirement_id).flatMap((id) => {
    const o = questionOf(db, i.rfp_id, id);
    return o ? [named(o)] : [];
  });
  return {
    says: `Unlink ${named(q)} from ${others.join(", ") || "the questions it repeats"}, so each keeps its own answer`,
    shows: { question: named(q), others },
    versions: { [`same_questions:${q.requirement_id}`]: digest(g.primary_id, g.others) },
  };
}

export function notesPreview(db: Db, i: { rfp_id: string; notes: string }): Preview {
  const rfp = db.select({ notes: rfp_opportunities.drafting_notes }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return nope("That RFP does not exist.");
  const notes = i.notes.replace(/\r\n/g, "\n").trim();
  if (notes.length > NOTES_CHARS) return nope(`Keep the notes under ${NOTES_CHARS.toLocaleString("en-US")} characters.`);
  if (notes === (rfp.notes ?? "")) return nope(NOTES_SAME);
  return {
    says: notes ? "Save the drafting notes. New drafts and revisions follow them" : "Clear the drafting notes",
    // The whole text, before and after: a card in a marked conversation shows every word it would save.
    shows: { before: rfp.notes ?? null, after: notes || null },
    versions: { [`drafting_notes:${i.rfp_id}`]: digest(rfp.notes ?? null) },
  };
}

/** D-515. Setting the RFP's drafting speed: what new drafts will be, and that drafted answers stay. */
export function speedPreview(db: Db, i: { rfp_id: string; speed: DraftingSpeed }): Preview {
  const rfp = db.select({ speed: rfp_opportunities.drafting_speed }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return nope("That RFP does not exist.");
  if (speedOf(db, i.rfp_id)?.speed === i.speed) return nope(SPEED_SAME(i.speed));
  return {
    says: `Make new drafts on this RFP ${SPEED_WORDS[i.speed]}: ${SPEED_MEANS[i.speed].toLowerCase()} Answers already drafted stay as they are`,
    versions: { [`drafting_speed:${i.rfp_id}`]: digest(rfp.speed ?? null) },
  };
}

export function consistencyPreview(db: Db, i: { rfp_id: string }): Preview {
  const plan = consistencyPlan(db, i.rfp_id);
  if (plan.running) return nope("The answers are already being read.");
  if (plan.editable < 2) return nope("It needs at least two drafted answers without a change waiting.");
  return {
    says: `Read ${count(plan.editable, "drafted answer")} together and propose edits where they disagree, charged to you`,
    shows: { answers: plan.editable },
    versions: { [`consistency:${i.rfp_id}`]: digest(plan.editable, plan.last) },
  };
}

export function applyNotesPreview(db: Db, i: { rfp_id: string }): Preview {
  const plan = notesPlan(db, i.rfp_id);
  const what = applyWords(plan);
  if (!what) return nope("Write the notes or choose a drafting speed first.");
  if (plan.running) return nope("Answers are already being brought in line.");
  if (plan.targets.length === 0) return nope(plan.waiting ? "Every drafted answer already has a change to review." : "No drafted answer to apply them to.");
  return {
    says: `Bring ${count(plan.targets.length, "drafted answer")} in line with ${what}, each as a change to review, charged to you`,
    shows: { answers: plan.targets.length, approved_left_alone: plan.approved },
    versions: { [`drafting_notes:${i.rfp_id}`]: digest(plan.notes, plan.speedToApply, [...plan.targets].sort()) },
  };
}

/**
 * The clean answers, each listed for the person to leave out (D-181: the one batch of always-human decisions).
 * The card reads the list and each answer's version, so a list or an answer that moved makes it stale.
 */
export function approveCleanPreview(db: Db, i: { rfp_id: string; section_id?: string | null }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const ids = i.section_id ? cleanInSection(db, i.rfp_id, i.section_id) : cleanAnswerIds(db, i.rfp_id);
  if (!ids.length) return nope(i.section_id ? "No answer in this section is clean right now. Each needs a read." : "No answer is clean right now. Each needs a read.");
  const rows = db
    .select({ id: response_items.response_item_id, requirement_id: response_items.requirement_id, version: response_items.version, ordinal: requirements.ordinal })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(inArray(response_items.response_item_id, ids))
    .all()
    .sort((a, b) => a.ordinal - b.ordinal);
  return {
    says: `Approve ${count(ids.length, "clean answer")} under your name, each as a separate record`,
    shows: { answers: ids.length, items: rows.map((r) => ({ id: r.id, label: `${named(r)}, version ${r.version}` })) },
    versions: { [`clean:${i.rfp_id}${i.section_id ? `:${i.section_id}` : ""}`]: digest([...ids].sort()), ...Object.fromEntries(rows.map((r) => [`response_items:${r.id}`, r.version])) },
  };
}

export function checksPreview(db: Db, i: { rfp_id: string; requirement_id: string; version?: number | null }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
  if (typeof found === "string") return nope(found);
  const { q, a } = found;
  if (checkingIds(db, [a.response_item_id]).size) return nope(`The checks are already reading version ${a.version} of ${named(q)}.`);
  return {
    says: `Run the checks on version ${a.version} of ${named(q)}: each sentence against its sources, then the numbers and promises`,
    shows: { question: named(q), version: a.version },
    versions: { [`response_items:${a.response_item_id}`]: digest(a.status, a.governance_flags) },
  };
}

/**
 * D-250: Accept and approve, on the person's card. Only a pending change to an answer whose newest version is approved: one
 * to words still being drafted is accepted on its own and approved on Review, as before.
 */
export function acceptApprovePreview(db: Db, i: { rfp_id: string; change_id: string }): ActionPreview | ActionRefusal {
  const c = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, i.change_id)).get();
  if (!c || c.rfp_id !== i.rfp_id || c.target_type !== "response_item") return refuse("invalid_input", "That change is not on this RFP's answers.");
  if (c.decision !== "pending") return refuse("invalid_input", `That change was already ${c.decision}.`);
  const q = db.select().from(requirements).where(eq(requirements.requirement_id, c.target_id)).get();
  const a = currentResponse(db, c.target_id);
  if (!q || !a) return refuse("invalid_input", "That answer is no longer on the RFP.");
  if (!isApprovedStatus(a.status)) return refuse("invalid_input", "That answer is not approved, so accept the change alone and approve it on Review.");
  const name = rowName(db, q.requirement_id) ?? "the question";
  return {
    says: `Accept the change to ${name} and approve the new version under your name once the checks pass`,
    shows: { question: name, version: a.version },
    versions: { [`proposed_changes:${c.proposed_change_id}`]: digest(c.decision, c.edited_text ?? c.proposed_text), [`response_items:${a.response_item_id}`]: digest(a.status, a.version) },
  };
}
