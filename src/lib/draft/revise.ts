import { and, desc, eq, gt } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { buyer_questions, requirements, sme_questions, workflow_events } from "@/lib/domain/schema";
import { isAnswerWords } from "@/lib/review/verdict-words";
import { currentResponse } from "@/lib/domain/latest-version";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import { plainText } from "@/lib/text/rich";
import { withoutFigures } from "@/lib/exhibits/figures";
import { textForMode } from "@/lib/export/word-tags";
import type { ResponseItemRow } from "./draft";
import { clip as clipTo } from "@/lib/text/clip";

/**
 * D-115. Revise with a note. A send-back reason, an expert's reply, the
 * buyer's answer to a question about it, or the character limit is applied by a revision, not by
 * hand and not by a Redraft from scratch that loses the person's edits. A revision
 * writes the next version of the answer as it stands, changing what the notes ask: same
 * sources, same citations where they still hold, the usual checks after. Every earlier version
 * stays, the review is the Accept, and Undo puts the previous words back as a new version.
 */

export type RevisionNoteKind = "sent_back" | "expert_reply" | "buyer_answer" | "over_limit" | "person" | "drafting_notes";

export interface RevisionNote {
  kind: RevisionNoteKind;
  /** The record it came from: the send-back event, the expert or buyer question; the kind for the limit and a typed note. */
  id: string;
  /** What it asks, as the drafter reads it. */
  text: string;
  /** Who said it, when a person did. */
  by: string | null;
  /** Their words as they said them, for Write. Null for the limit. */
  quote: string | null;
}

/** How long a typed note may be. Enough for a paragraph of direction. */
export const NOTE_CHARS = 1_500;
const QUOTE_CHARS = 1_200;
const clip = (s: string, n = QUOTE_CHARS) => clipTo(s, n);

/** The characters the buyer counts: no formatting marks, no citation markers. Same count as the compliance matrix. */
const shippedLength = (text: string) => textForMode(plainText(text), "s").length;

/**
 * What asks this answer to change, newest words first: the send-back that put it back with the
 * writer, and the expert and buyer replies recorded since this version was written, then the
 * limit when the answer runs over it. Empty when nothing does.
 */
export function revisionNotes(db: Db, requirement_id: string, item: ResponseItemRow | undefined = currentResponse(db, requirement_id)): RevisionNote[] {
  if (!item || item.status === "final") return [];
  const notes: RevisionNote[] = [];
  if (item.status === "needs_source") {
    const sent = db
      .select({ sequence: workflow_events.sequence, reason: workflow_events.reason, by: workflow_events.actor_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, "response_item.sent_back"), eq(workflow_events.related_object_id, item.response_item_id)))
      .orderBy(desc(workflow_events.sequence))
      .get();
    if (sent?.reason?.trim()) notes.push({ kind: "sent_back", id: `send-back-${sent.sequence}`, text: `A reviewer sent it back: ${clip(sent.reason.trim())}`, by: sent.by, quote: sent.reason.trim() });
  }
  const experts = db
    .select({ id: sme_questions.sme_question_id, subject: sme_questions.subject, reply: sme_questions.answer_text, by: sme_questions.sme_person_id, verdict: sme_questions.verdict })
    .from(sme_questions)
    .where(and(eq(sme_questions.requirement_id, requirement_id), eq(sme_questions.status, "answered"), gt(sme_questions.answered_at, item.created_at)))
    .orderBy(desc(sme_questions.answered_at))
    .all();
  for (const e of experts) if (e.reply?.trim() && isAnswerWords(e.verdict)) notes.push({ kind: "expert_reply", id: e.id, text: `An expert, asked "${clip(e.subject, 200)}", replied: ${clip(e.reply.trim())}`, by: e.by, quote: e.reply.trim() });
  const buyer = db
    .select({ id: buyer_questions.buyer_question_id, q: buyer_questions.question_text, a: buyer_questions.answer_text })
    .from(buyer_questions)
    .where(and(eq(buyer_questions.requirement_id, requirement_id), eq(buyer_questions.status, "answered"), gt(buyer_questions.answered_at, item.created_at)))
    .orderBy(desc(buyer_questions.answered_at))
    .all();
  for (const b of buyer) if (b.a?.trim()) notes.push({ kind: "buyer_answer", id: b.id, text: `TSI asked the buyer "${clip(b.q, 400)}" and the buyer answered: ${clip(b.a.trim())}`, by: null, quote: b.a.trim() });
  const limit = db.select({ limit: requirements.character_limit }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get()?.limit;
  const length = shippedLength(item.response_text);
  if (limit && length > limit) {
    notes.push({ kind: "over_limit", id: "over_limit", text: `The answer is ${length - limit} characters over the buyer's limit of ${limit}. Bring it under ${limit} characters, counted without formatting marks or citations.`, by: null, quote: `${(length - limit).toLocaleString("en-US")} characters over the ${limit.toLocaleString("en-US")}-character limit.` });
  }
  return notes;
}

/** A person's own direction ("lead with the 24/7 desk"), typed where they revise. */
export function personNote(text: string, actor_id: string): RevisionNote | null {
  const t = text.trim();
  return t ? { kind: "person", id: "person", text: `The writer asks: ${clip(t, NOTE_CHARS)}`, by: actor_id, quote: t } : null;
}

/** The drafter's revision input: the answer as it stands and the notes, both fenced. */
export function revisionInput(item: ResponseItemRow, notes: RevisionNote[]): { current_answer: UntrustedText; notes: UntrustedText[] } {
  return {
    // D-233: the words only; its graphics stay where they are, whatever the drafter writes.
    current_answer: { source_object_type: "current_answer", source_object_id: item.response_item_id, text: withoutFigures(item.response_text) },
    notes: notes.map((n) => ({ source_object_type: "revision_note", source_object_id: n.id, text: n.text })),
  };
}

/** What the drafted event keeps of each note: enough for Write to say what the revision answered. */
export const noteRecord = (n: RevisionNote) => ({ kind: n.kind, id: n.id, by: n.by, ...(n.kind === "person" ? { text: n.text } : {}) });

export interface RevisedFrom {
  from_version: number;
  kinds: RevisionNoteKind[];
}

/** For a version a revision wrote: which version it revised and what for. Null for anything else. */
export function revisedFrom(db: Db, response_item_id: string): RevisedFrom | null {
  const m = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "response_item.drafted"), eq(workflow_events.related_object_id, response_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get()?.metadata as { revised_from?: number; notes?: Array<{ kind: RevisionNoteKind }> } | undefined;
  if (typeof m?.revised_from !== "number") return null;
  return { from_version: m.revised_from, kinds: [...new Set((m.notes ?? []).map((n) => n.kind))] };
}

const KIND_WORDS: Record<RevisionNoteKind, string> = {
  sent_back: "the send-back note",
  expert_reply: "the expert's reply",
  buyer_answer: "the buyer's answer",
  over_limit: "the character limit",
  person: "your note",
  drafting_notes: "the drafting notes",
};

/** "the send-back note and the character limit". */
export function kindsPhrase(kinds: readonly RevisionNoteKind[]): string {
  const words = kinds.map((k) => KIND_WORDS[k]);
  return words.length < 2 ? (words[0] ?? "a note") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
