import { randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { requirements, response_items, shipped_answers } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { withoutFigures } from "@/lib/exhibits/figures";
import { stripMarkers } from "@/lib/export/word-tags";
import { pairByQuestion } from "@/lib/text/question-pairs";
import { ADDED_BID_PREFIX } from "./added-bid";
import { FINAL_ADDED, readerHidden } from "./inbox-undo";
import { liveReceipts } from "@/lib/export/receipts";
import { sentAnswerIds, sentVersions } from "./sent-answers";
import { repeatsWording } from "./shipped";

/**
 * Zoom-out step 5. A Signet bid's final, the file the team submitted after the last edits in Word, against the
 * versions Signet says the bid sent (D-630, `sentVersions`). Each piece of the final pairs with at most one question by
 * the one pairing rule (`pairByQuestion`); a paired piece is "changed in Word" when it does not repeat the sent version.
 * Read when it is needed, never stored, so the receipt and the final can come in either order and an Undo of the final
 * brings the receipt's versions back by itself.
 */
export interface FinalPair {
  requirement_id: string;
  /** The version Signet says went out. */
  response_item_id: string;
  shipped_answer_id: string;
  /** The final's words are not the sent version's: an edit made in Word after the export. */
  changed: boolean;
  /** D-644: the bid's own words for the question, and how much of them the piece's question shares (`questionOverlap`). */
  question: string;
  question_share: number;
}

export interface FinalPairs {
  pairs: FinalPair[];
  /** Pieces of the final that pair with no question Signet sent: shown as new answers. */
  unpaired: string[];
}

/** The pieces of the finals added for these RFPs, by RFP. A proposal added for another bid never counts. */
function finalPieces(db: Db, rfp_ids: readonly string[]) {
  const out = new Map<string, Array<{ id: string; question: string; answer: string }>>();
  if (!rfp_ids.length) return out;
  const rows = db
    .select({ id: shipped_answers.shipped_answer_id, rfp_id: shipped_answers.rfp_id, question: shipped_answers.question, section: shipped_answers.section, answer: shipped_answers.answer_text })
    .from(shipped_answers)
    .where(and(inArray(shipped_answers.rfp_id, [...rfp_ids]), like(shipped_answers.bid_key, `${ADDED_BID_PREFIX}%`)))
    .orderBy(shipped_answers.ordinal)
    .all();
  // A piece the Undo of its add (or a read again) hid is as if the final never had it.
  const hidden = readerHidden(db, rows.map((r) => `shipped_answer:${r.id}`));
  for (const r of rows) {
    if (hidden.has(`shipped_answer:${r.id}`)) continue;
    const list = out.get(r.rfp_id!) ?? [];
    list.push({ id: r.id, question: r.question || r.section, answer: r.answer });
    out.set(r.rfp_id!, list);
  }
  return out;
}

/** Every RFP an added proposal was filed under. */
const addedRfpIds = (db: Db) =>
  db
    .selectDistinct({ rfp_id: shipped_answers.rfp_id })
    .from(shipped_answers)
    .where(like(shipped_answers.bid_key, `${ADDED_BID_PREFIX}%`))
    .all()
    .flatMap((r) => (r.rfp_id ? [r.rfp_id] : []));

/** The RFPs whose final is in: a proposal was added for the bid, and no Undo took its add back. */
export function rfpsWithFinal(db: Db, rfp_ids?: readonly string[]): Set<string> {
  return new Set(finalPieces(db, rfp_ids ?? addedRfpIds(db)).keys());
}

/** Each RFP with a final added: its final's pieces paired with the versions the bid sent. RFPs with no final are left out. */
export function finalPairs(db: Db, rfp_ids?: readonly string[]): Map<string, FinalPairs> {
  const finals = finalPieces(db, rfp_ids ?? addedRfpIds(db));
  const out = new Map<string, FinalPairs>();
  if (!finals.size) return out;
  const sent = sentVersions(db, [...finals.keys()]);
  const versionIds = [...sent.values()].flatMap((s) => [...s.ids]);
  const versions = versionIds.length
    ? db
        .select({ id: response_items.response_item_id, rfp_id: response_items.rfp_id, requirement_id: response_items.requirement_id, text: response_items.response_text, question: requirements.requirement_text })
        .from(response_items)
        .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
        .where(inArray(response_items.response_item_id, versionIds))
        .all()
    : [];
  for (const [rfp_id, pieces] of finals) {
    const mine = versions.filter((v) => v.rfp_id === rfp_id);
    const byReq = new Map(mine.map((v) => [v.requirement_id, v]));
    const byPiece = new Map(pieces.map((p) => [p.id, p]));
    const matched = pairByQuestion(
      mine.map((v) => ({ id: v.requirement_id, text: v.question })),
      pieces.map((p) => ({ id: p.id, text: p.question })),
    );
    // In the final's own order, whatever order the pairing found them in.
    const order = new Map(pieces.map((p, i) => [p.id, i]));
    matched.sort((x, y) => order.get(x.piece)! - order.get(y.piece)!);
    const pairs = matched.map(({ question, piece, score }) => {
      const v = byReq.get(question)!;
      return {
        requirement_id: question,
        response_item_id: v.id,
        shipped_answer_id: piece,
        changed: !repeatsWording(byPiece.get(piece)!.answer, withoutFigures(stripMarkers(v.text))),
        question: v.question,
        question_share: score,
      };
    });
    const paired = new Set(pairs.map((p) => p.shipped_answer_id));
    out.set(rfp_id, { pairs, unpaired: pieces.filter((p) => !paired.has(p.id)).map((p) => p.id) });
  }
  return out;
}

/** D-644. What proves an answer version went out: a live receipt that names it, or, while its bid has no receipt, a piece of the bid's final that pairs with it. */
export type SentProof = "receipt" | "final";

/** A pair this close names a changed piece by the bid's own question, which the Word reader can cut short. */
export const CONFIDENT_QUESTION_SHARE = 0.8;

/** `replaced`: sent versions a changed piece replaces; `repeats`: pieces that only repeat one; `changed`: pieces changed in Word. */
export interface FinalOverrides {
  replaced: Set<string>;
  repeats: Set<string>;
  changed: Set<string>;
  /**
   * D-644. The one read of what each bid sent, by response_item_id: what a receipt names, and, for a bid with a final and
   * no receipt, the versions its final's pieces pair with (a final proves only what it holds).
   */
  sent: Map<string, SentProof>;
  /** Changed pieces by id, with the bid's own words for their question on a confident pair. */
  questions: Map<string, string>;
}

/** What From RFPs reads from the receipts and finals, worked out once per read. */
export function finalOverrides(db: Db): FinalOverrides {
  const out: FinalOverrides = { replaced: new Set(), repeats: new Set(), changed: new Set(), sent: new Map(), questions: new Map() };
  for (const id of sentAnswerIds(db)) out.sent.set(id, "receipt");
  const finals = finalPairs(db);
  const withReceipt = new Set(liveReceipts(db, { rfp_ids: [...finals.keys()] }).map((r) => r.rfp_id));
  for (const [rfp_id, f] of finals) {
    for (const p of f.pairs) {
      if (!withReceipt.has(rfp_id)) out.sent.set(p.response_item_id, "final");
      if (p.changed) {
        out.replaced.add(p.response_item_id);
        out.changed.add(p.shipped_answer_id);
        if (p.question_share >= CONFIDENT_QUESTION_SHARE) out.questions.set(p.shipped_answer_id, p.question);
      } else out.repeats.add(p.shipped_answer_id);
    }
  }
  return out;
}

export interface FinalOffered {
  /** The batch the add's Undo takes back (the D-626 reverser); null when the file had no answers. */
  batch_id: string | null;
  /** "32 of 60 answers changed in Word. They are in From RFPs." */
  line: string;
}

/**
 * Zoom-out step 5. After a final added from its RFP is imported, every answer of it is recorded under one batch
 * (`content.candidate_offered`, why `final_added`), so one Undo hides the ones nobody decided: the final then reads as
 * never added (`finalPairs` and `rfpsWithFinal` leave out a hidden piece) and the bid's sent versions come back.
 * The line says what changed in Word.
 */
export function offerFinal(db: Db, i: { rfp_id: string; bid_key: string; file: string; actor_id: string; via: "ask" | null }): FinalOffered {
  const mine = db
    .select({ id: shipped_answers.shipped_answer_id })
    .from(shipped_answers)
    .where(and(eq(shipped_answers.bid_key, i.bid_key), eq(shipped_answers.source_file, i.file)))
    .all();
  const pairs = finalPairs(db, [i.rfp_id]).get(i.rfp_id) ?? { pairs: [], unpaired: [] };
  const ids = new Set(mine.map((m) => m.id));
  const changed = new Set(pairs.pairs.filter((p) => p.changed && ids.has(p.shipped_answer_id)).map((p) => p.shipped_answer_id));
  const unpaired = pairs.unpaired.filter((id) => ids.has(id));
  const batch_id = mine.length ? `bulk-${randomUUID()}` : null;
  for (const m of mine)
    recordEvent(db, {
      correlation_id: batch_id!,
      rfp_id: null,
      event_type: "content.candidate_offered",
      actor_type: "user",
      actor_id: i.actor_id,
      related_object_type: "shipped_answer",
      related_object_id: m.id,
      metadata: { candidate: `shipped_answer:${m.id}`, rfp_id: i.rfp_id, bid_key: i.bid_key, file: i.file, from_rfps: batch_id, why: FINAL_ADDED, ...(i.via ? { via: i.via } : {}) },
    });
  return { batch_id, line: finalLine(mine.length, changed.size, unpaired.length) };
}

/** What a final's add found, in plain words: how many answers changed in Word, and how many matched nothing that was sent. */
export function finalLine(total: number, changed: number, unpaired: number): string {
  const they = (n: number) => (n === 1 ? "It is" : "They are");
  const head = changed ? `${changed} of ${count(total, "answer")} changed in Word. ${they(changed)} in From RFPs.` : `None of the ${count(total, "answer")} changed in Word.`;
  return unpaired ? `${head} ${unpaired} could not be matched with what you submitted. ${they(unpaired)} in From RFPs as new.` : head;
}
