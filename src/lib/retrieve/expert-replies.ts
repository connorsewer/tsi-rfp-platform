import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, people, sme_questions } from "@/lib/domain/schema";
import type { SearchHit } from "./search";

/**
 * Gaps review item 1 (D-114's "later"). An expert's recorded reply about a question is a source
 * for that question's draft before anyone files it to the library: it is frozen into the
 * snapshot with the library entries, the drafter may cite it, and the citation check reads the
 * claims against it. It stays an unreviewed source (the trust check says so), is never a library
 * entry, and serves only the question on this RFP it answers. Once the reply is added to the
 * library from the Inbox (`origin: sme_answer`), that entry is the own answer and this gives way.
 *
 * Its id in a snapshot is `sme_reply_<sme_question_id>`: no colon, so evidence refs stay
 * `item:<id>:<response_item_id>`.
 */

export const EXPERT_REPLY_PREFIX = "sme_reply_";
export const EXPERT_REPLY_ORIGIN = "sme_reply";
/** An expert reply is unreviewed until it is filed and its owner records trust. */
export const EXPERT_REPLY_TRUST = "imported_unreviewed";
const MAX_REPLIES = 3;

export const expertReplyId = (sme_question_id: string) => `${EXPERT_REPLY_PREFIX}${sme_question_id}`;
export const isExpertReplyId = (id: string) => id.startsWith(EXPERT_REPLY_PREFIX);
export const smeIdOf = (id: string) => id.slice(EXPERT_REPLY_PREFIX.length);

export interface ExpertReply {
  id: string;
  sme_question_id: string;
  rfp_id: string;
  requirement_id: string | null;
  title: string;
  /** What the drafter and the checks read: the question put to the expert and the reply. */
  body: string;
  hash: string;
  expert: string | null;
  answered_at: string | null;
}

type Row = { q: typeof sme_questions.$inferSelect; name: string | null };

function toReply({ q, name }: Row): ExpertReply {
  const body = `Asked: ${q.subject}. ${q.body}\n\nThe expert replied: ${q.answer_text ?? ""}`;
  const day = q.answered_at ? q.answered_at.slice(0, 10) : null;
  return {
    id: expertReplyId(q.sme_question_id),
    sme_question_id: q.sme_question_id,
    rfp_id: q.rfp_id,
    requirement_id: q.requirement_id,
    title: `Expert reply${name ? ` from ${name}` : ""}${day ? `, ${day}` : ""}`,
    body,
    hash: createHash("sha256").update(body, "utf8").digest("hex"),
    expert: name,
    answered_at: q.answered_at,
  };
}

const select = (db: Db) =>
  db
    .select({ q: sme_questions, name: people.name })
    .from(sme_questions)
    .leftJoin(people, eq(people.person_id, sme_questions.sme_person_id));

/** One reply by its snapshot id, as it reads now. Null when it's gone or no longer answered. */
export function expertReply(db: Db, id: string): ExpertReply | null {
  if (!isExpertReplyId(id)) return null;
  const row = select(db)
    .where(and(eq(sme_questions.sme_question_id, smeIdOf(id)), eq(sme_questions.status, "answered"), isNotNull(sme_questions.answer_text)))
    .get();
  return row ? toReply(row) : null;
}

/**
 * The seam agreed with the AI-native thread. The recorded replies about this question on this
 * RFP that aren't in the library yet, newest first, as retrieval hits that go to the top of the
 * frozen set.
 */
export function expertReplySources(db: Db, input: { rfp_id: string; requirement_id: string }): SearchHit[] {
  const rows = select(db)
    .where(
      and(
        eq(sme_questions.rfp_id, input.rfp_id),
        eq(sme_questions.requirement_id, input.requirement_id),
        eq(sme_questions.status, "answered"),
        isNotNull(sme_questions.answer_text),
      ),
    )
    .orderBy(desc(sme_questions.answered_at))
    .all()
    .filter((r) => r.q.answer_text?.trim());
  if (!rows.length) return [];
  const filed = new Set(
    db
      .select({ ref: content_items.origin_ref })
      .from(content_items)
      .where(and(eq(content_items.origin, "sme_answer"), inArray(content_items.origin_ref, rows.map((r) => r.q.sme_question_id))))
      .all()
      .map((r) => r.ref),
  );
  return rows
    .filter((r) => !filed.has(r.q.sme_question_id))
    .slice(0, MAX_REPLIES)
    .map(toReply)
    .map((r) => ({
      content_item_id: r.id,
      title: r.title,
      content_hash: r.hash,
      trust_status: EXPERT_REPLY_TRUST,
      usage_count: 0,
      origin: EXPERT_REPLY_ORIGIN,
      line_of_business_tags: [],
      domain_tags: [],
      lexical_rank: 0,
      score: null,
      snippet: "",
    }));
}
