import { eq } from "drizzle-orm";
import { response_items } from "@/lib/domain/schema";
import type { Db } from "@/lib/domain/db";
import { weekdayMonthDay } from "@/lib/format/date";
import { addendaToCheck } from "@/lib/ingest/addendum-impact";
import { restrictedIds, restrictedWords } from "@/lib/library/restricted";
import { sourceChanges, type SourceChange } from "@/lib/library/source-changes";
import { buyerQuestionsByRequirement, type BuyerQuestionRow } from "@/lib/rfp/buyer-questions";
import { sameQuestionNote, sameQuestions, type SameQuestion, type SameQuestionNote } from "./reworded";
import { isApprovedStatus } from "@/lib/review/approved";
import { questionChangedSince } from "./question-changed";

/**
 * The things to know about a question that aren't in its words: a cited entry that
 * changed or was retired, an addendum that mentions it, what TSI asked the buyer, a restricted
 * entry it cites, and the same question asked again. Answers shows them under the answer; the
 * Document shows the same notes in its margin (writer view W1), so both read this one list.
 */

interface NoteBase {
  key: string;
  /** A few words for a folded list: "a cited entry changed". */
  kind: string;
  /** Read before it goes out. */
  urgent: boolean;
  /** The detail under the kind in the Document's margin: one or two plain sentences that don't repeat it. */
  text: string;
  /** Where to act on it. */
  href: string;
}

export type AnswerNote = NoteBase &
  (
    | { type: "changed"; change: SourceChange; approved: boolean }
    | { type: "addendum"; name: string; excerpt: string }
    | { type: "buyer"; question: BuyerQuestionRow }
    | { type: "restricted"; entries: Array<{ id: string; title: string; words: string }> }
    | { type: "same"; same: SameQuestionNote }
    | { type: "question_changed"; approved: boolean }
  );

/** What the notes read once per RFP, so the Document doesn't ask again for every question. */
export interface NotesContext {
  rfp_id: string;
  changes: Map<string, SourceChange>;
  addenda: Map<string, Array<{ name: string; excerpt: string }>>;
  buyer: Map<string, BuyerQuestionRow[]>;
  groups: Map<string, SameQuestion>;
  /** requirement_id → its label ("3.3.1"), for "the same question as 3.2". */
  labels: ReadonlyMap<string, string>;
  /** D-521: the answer versions written on words their question no longer has. */
  moved: ReadonlySet<string>;
}

export function notesContext(db: Db, rfp_id: string, labels: ReadonlyMap<string, string>): NotesContext {
  const addenda = new Map<string, Array<{ name: string; excerpt: string }>>();
  for (const a of addendaToCheck(db, rfp_id)) {
    for (const m of a.mentions) addenda.set(m.requirement_id, [...(addenda.get(m.requirement_id) ?? []), { name: a.name, excerpt: m.excerpt }]);
  }
  return {
    rfp_id,
    changes: new Map(sourceChanges(db, { rfp_id }).map((c) => [c.response_item_id, c] as const)),
    addenda,
    buyer: buyerQuestionsByRequirement(db, rfp_id),
    groups: sameQuestions(db, rfp_id),
    labels,
    moved: questionChangedSince(db, db.select({ response_item_id: response_items.response_item_id, requirement_id: response_items.requirement_id, created_at: response_items.created_at }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all()),
  };
}

const trimEnd = (s: string) => s.replace(/[.\s]+$/, "");
const day = (iso: string | null) => (iso ? weekdayMonthDay(iso) : "");

/** The notes on one question, urgent kinds first as Answers has always listed them. `item`: its latest version, when it has one. */
export function answerNotes(
  db: Db,
  ctx: NotesContext,
  q: { requirement_id: string; item: { response_item_id: string; status: string; source_content_item_ids: readonly string[] } | null },
): AnswerNote[] {
  const root = `/rfps/${ctx.rfp_id}`;
  const notes: AnswerNote[] = [];
  const approved = isApprovedStatus(q.item?.status);

  // D-521: the question's words changed after this answer was written (an edit, a Split or Join, or a re-read).
  if (q.item && ctx.moved.has(q.item.response_item_id)) {
    notes.push({
      type: "question_changed",
      approved,
      key: "question_changed",
      kind: "its question changed since this was written",
      urgent: true,
      text: approved
        ? "This was approved, but its question's words changed after it was written. Read it again against them."
        : "Read the answer against the question's words now, or redraft it. It is not approved with the clean answers until then.",
      href: `${root}/requirements?req=${q.requirement_id}`,
    });
  }

  const change = q.item ? ctx.changes.get(q.item.response_item_id) : undefined;
  if (change?.kind === "retired") {
    notes.push({
      type: "changed",
      change,
      approved,
      key: "changed",
      kind: "a cited entry was retired",
      urgent: true,
      text: `${change.retired === 1 ? `${trimEnd(change.title)} was` : `${change.retired} entries, including ${trimEnd(change.title)}, were`} archived or replaced. Redraft it from current sources.`,
      href: `/content/${change.content_item_id}`,
    });
  } else if (change?.kind === "text") {
    notes.push({
      type: "changed",
      change,
      approved,
      key: "changed",
      kind: "a cited entry changed",
      urgent: true,
      text: `${trimEnd(change.title)} is at version ${change.version} since this was ${approved ? "approved" : "written"}${change.changed_by ? `, changed by ${change.changed_by}` : ""}. Read it against the new words.`,
      href: `/content/${change.content_item_id}`,
    });
  }

  for (const n of ctx.addenda.get(q.requirement_id) ?? []) {
    notes.push({ type: "addendum", ...n, key: `addendum-${n.name}`, kind: `${n.name} mentions it`, urgent: false, text: `“${n.excerpt}” Nobody has checked it against this question yet.`, href: `${root}/package` });
  }

  for (const b of (ctx.buyer.get(q.requirement_id) ?? []).filter((x) => x.status !== "withdrawn")) {
    const answered = b.status === "answered";
    notes.push({
      type: "buyer",
      question: b,
      key: `buyer-${b.buyer_question_id}`,
      kind: answered ? `the buyer answered${b.source_name ? ` in ${b.source_name}` : ""}` : b.status === "sent" ? `asked the buyer${b.sent_at ? ` ${day(b.sent_at)}` : ""}` : "a question for the buyer, not sent yet",
      urgent: false,
      text: `“${answered ? b.answer_text : b.question_text}”`,
      href: `${root}/qa`,
    });
  }

  // D-141: a restricted library entry may be cited; the reviewer is always told which and why.
  const restricted = q.item ? [...restrictedIds(db, q.item.source_content_item_ids)].map(([id, r]) => ({ id, title: r.title, words: restrictedWords(r) })) : [];
  if (restricted.length) {
    notes.push({
      type: "restricted",
      entries: restricted,
      key: "restricted",
      kind: restricted.length === 1 ? "cites a restricted entry" : `cites ${restricted.length} restricted entries`,
      urgent: true,
      text: `${restricted.map((x) => `${trimEnd(x.title)}: ${x.words}`).join("; ")}. Check it belongs in this bid, and that anyone named agreed to be.`,
      href: `/content/${restricted[0].id}`,
    });
  }

  const same = sameQuestionNote(db, ctx.rfp_id, q.requirement_id, ctx.groups);
  if (same) {
    const from = same.primary_id ? (ctx.labels.get(same.primary_id) ?? "another") : null;
    const others = same.others.map((id) => ctx.labels.get(id) ?? "another question");
    notes.push({
      type: "same",
      same,
      key: "same",
      kind: from ? `the same question as ${from}` : "asked again in other words",
      urgent: same.drift || same.behind,
      text: [from ? `Its answer starts from ${from}'s.` : `Asked again at ${others.join(", ")}.`, same.behind ? `${from} has a newer answer since this was copied.` : same.drift ? "The answers say different things." : ""].filter(Boolean).join(" "),
      href: `${root}/drafting?requirement=${same.primary_id ?? same.others[0] ?? q.requirement_id}`,
    });
  }
  return notes;
}
