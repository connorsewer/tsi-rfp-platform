import { createHash } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { writer_words } from "@/lib/domain/schema";
import { currentResponse } from "@/lib/domain/latest-version";
import { monthDay } from "@/lib/format/date";
import { peopleNames } from "@/lib/people/roster";
import { actorName } from "@/lib/shell/people";
import { teamZone } from "@/lib/time/zone";
import type { SearchHit } from "./search";

/**
 * D-591. A writer's word: what a writer told Signet TSI does, will do or is, for one question, in their own
 * words. A rewrite may cite it as a source outside the library, so the answer says what the writer asked and
 * the review shows whose word it is. It is never a library entry and never reviewed trust.
 *
 * Its id in a snapshot is `writer_word_<writer_word_id>`: no colon, so evidence refs keep their shape.
 * The words never change, so the hash is of the words alone and a frozen copy stays true; the name is only
 * the title, read now.
 */

export const WRITER_WORD_PREFIX = "writer_word_";
export const WRITER_WORD_ORIGIN = "writer_word";
const WRITER_WORD_TRUST = "imported_unreviewed";
const MAX_WORDS = 3;

export const writerWordId = (writer_word_id: string) => `${WRITER_WORD_PREFIX}${writer_word_id}`;
export const writerWordRowId = (id: string) => id.slice(WRITER_WORD_PREFIX.length);

type Row = typeof writer_words.$inferSelect;

export interface WriterWord {
  id: string;
  row: Row;
  title: string;
  /** What the drafter and the checks read. */
  body: string;
  hash: string;
  by: string;
  /** Who took it back and when ("<name>, <Mon D>"), or null while it stands. */
  taken_back: string | null;
}

/** The text the drafter reads: the words with who said them in place of a name, so the hash never moves. */
export const writerWordBody = (words: string) => `A TSI writer said, for this question: ${words}`;

function toWord(db: Db, row: Row): WriterWord {
  const names = peopleNames(db);
  const by = actorName(row.actor_id, names);
  const body = writerWordBody(row.words);
  return {
    id: writerWordId(row.writer_word_id),
    row,
    title: `${by} said, ${monthDay(row.created_at, teamZone())}`,
    body,
    hash: createHash("sha256").update(body, "utf8").digest("hex"),
    by,
    taken_back: row.taken_back_at ? `${actorName(row.taken_back_by, names)}, ${monthDay(row.taken_back_at, teamZone())}` : null,
  };
}

/** One by its snapshot id, as it reads now, taken back or not. Null when there is no such row. */
export function writerWord(db: Db, id: string): WriterWord | null {
  if (!id.startsWith(WRITER_WORD_PREFIX)) return null;
  const row = db.select().from(writer_words).where(eq(writer_words.writer_word_id, writerWordRowId(id))).get();
  return row ? toWord(db, row) : null;
}

/**
 * The words for this question that a later draft carries: not taken back, and cited by the question's
 * answer as it stands now. A rewrite that was rejected, or an accept that was undone, leaves the answer
 * not citing them, so they drop out with no flag to keep in step.
 */
export function writerWordSources(db: Db, input: { rfp_id: string; requirement_id: string }): SearchHit[] {
  const cited = new Set(currentResponse(db, input.requirement_id)?.source_content_item_ids ?? []);
  if (![...cited].some((id) => id.startsWith(WRITER_WORD_PREFIX))) return [];
  return db
    .select()
    .from(writer_words)
    .where(and(eq(writer_words.rfp_id, input.rfp_id), eq(writer_words.requirement_id, input.requirement_id), isNull(writer_words.taken_back_at)))
    .orderBy(desc(writer_words.created_at))
    .all()
    .filter((r) => cited.has(writerWordId(r.writer_word_id)))
    .slice(0, MAX_WORDS)
    .map((r) => writerWordHit(toWord(db, r)));
}

/** A word as a retrieval hit, for the top of a frozen set. */
export const writerWordHit = (w: WriterWord): SearchHit => ({
  content_item_id: w.id,
  title: w.title,
  content_hash: w.hash,
  trust_status: WRITER_WORD_TRUST,
  usage_count: 0,
  origin: WRITER_WORD_ORIGIN,
  line_of_business_tags: [],
  domain_tags: [],
  lexical_rank: 0,
  score: null,
  snippet: "",
});
