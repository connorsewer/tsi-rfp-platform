import { and, asc, eq, inArray, lte } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { stripPlanted } from "@/lib/ai-gateway/trust-boundary";
import type { Db } from "@/lib/domain/db";
import { ask_parts, ask_turns, response_items, writer_words } from "@/lib/domain/schema";
import { clip } from "@/lib/text/clip";
import { writerWordId, writerWordRowId, WRITER_WORD_PREFIX } from "@/lib/retrieve/writer-words";

/**
 * D-591. A writer's word is written only from what a person typed, never from a model's wording: in Ask, the
 * person's own messages, read here from the conversation; on Answers, the note they typed into Revise. It is
 * recorded before the drafter runs, so the frozen set can hold it, and kept only when the new words cite it:
 * every other way out deletes it, so a word stands only beside an answer that uses it.
 */

/** How much of what a person said one word keeps. */
export const WORD_CHARS = 1500;
/** How many of the person's messages back one word reaches, at most. */
const TURNS_BACK = 4;

/**
 * Only a person, writer and up, speaking for themselves in Signet gives a word: never an agent's key, a routine
 * or a job, whose words are not a person's.
 */
export const mayGiveWord = (p: Principal): boolean => p.role !== "viewer" && !p.on_behalf_of && (p.via === "ask" || p.via === "button");

const textOf = (parts: Array<{ part: unknown }>) =>
  parts
    .map((p) => p.part as { type?: unknown; text?: unknown })
    .filter((p) => p.type === "text" && typeof p.text === "string")
    .map((p) => (p.text as string).trim())
    .filter(Boolean)
    .join("\n");

const revised = (parts: Array<{ part: unknown }>, requirement_id: string) =>
  parts.some((p) => {
    const part = p.part as { type?: unknown; input?: { requirement_id?: unknown } };
    return part.type === "tool-answer_revise" && part.input?.requirement_id === requirement_id;
  });

/**
 * The person's own messages in this conversation since Ask last rewrote this question, oldest first, ending with
 * the message of `turn_id`: so "yes" on its own still carries what they said a turn before.
 */
export function askWords(db: Db, turn_id: string, requirement_id: string): string {
  const turn = db.select().from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get();
  if (!turn) return "";
  const all = db
    .select({ id: ask_turns.turn_id, actor: ask_turns.actor_id, replaces: ask_turns.replaces_turn_id })
    .from(ask_turns)
    .where(and(eq(ask_turns.conversation_id, turn.conversation_id), lte(ask_turns.ordinal, turn.ordinal)))
    .orderBy(asc(ask_turns.ordinal))
    .all();
  // A message the person edited away, replaced by a later turn, is not what they said.
  const replaced = new Set(all.map((t) => t.replaces).filter(Boolean));
  const turns = all.filter((t) => !replaced.has(t.id)).slice(-TURNS_BACK);
  const parts = db
    .select({ turn: ask_parts.turn_id, role: ask_parts.role, part: ask_parts.part })
    .from(ask_parts)
    .where(inArray(ask_parts.turn_id, turns.map((t) => t.id)))
    .orderBy(asc(ask_parts.ordinal))
    .all();
  const said: string[] = [];
  for (const t of [...turns].reverse()) {
    const own = parts.filter((p) => p.turn === t.id);
    // An earlier rewrite of this question already took what came before it.
    if (t.id !== turn_id && revised(own.filter((p) => p.role === "assistant"), requirement_id)) break;
    // Only the person's own messages: a shared conversation may hold someone else's.
    if (t.actor !== turn.actor_id) continue;
    const text = textOf(own.filter((p) => p.role === "user"));
    if (text) said.unshift(text);
  }
  return said.join("\n");
}

/** Records what the person said, planted instructions taken out, or null when nothing of theirs is left to record. */
export function recordWord(db: Db, input: { rfp_id: string; requirement_id: string; actor_id: string; words: string; via: "ask" | "page"; marked?: boolean }): string | null {
  // A conversation that read a buyer's file may carry its text pasted in, so it loses what a buyer's text loses.
  const words = clip(stripPlanted(input.words.trim(), { buyer: !!input.marked }).text.trim(), WORD_CHARS);
  if (!words) return null;
  const row = db.insert(writer_words).values({ rfp_id: input.rfp_id, requirement_id: input.requirement_id, actor_id: input.actor_id, words, via: input.via }).returning().get();
  return writerWordId(row.writer_word_id);
}

/**
 * After the drafter: a word the new words cite stays, tied to the rewrite that waits (or to none, when the words
 * became a version on the page). A word they do not cite, or a draft that proposed nothing, deletes the word it
 * recorded. A word recorded earlier, carried by a redo, is only tied to the new rewrite.
 */
export function settleWords(db: Db, input: { recorded: string | null; carried: readonly string[]; cited: readonly string[]; proposed_change_id: string | null }): void {
  const cited = new Set(input.cited.filter((id) => id.startsWith(WRITER_WORD_PREFIX)));
  for (const id of [...(input.recorded ? [input.recorded] : []), ...input.carried]) {
    const row = eq(writer_words.writer_word_id, writerWordRowId(id));
    if (cited.has(id)) db.update(writer_words).set({ proposed_change_id: input.proposed_change_id }).where(row).run();
    else if (id === input.recorded) db.delete(writer_words).where(row).run();
    // A carried word the redo dropped stands beside no waiting change once the redone one is set aside, unless an answer still cites it.
    else if (input.proposed_change_id && !citedByAnswer(db, id)) db.delete(writer_words).where(row).run();
  }
}

/** Whether any version of its question's answer cites the word, so its row is the record behind those words. */
function citedByAnswer(db: Db, id: string): boolean {
  const row = db.select({ q: writer_words.requirement_id }).from(writer_words).where(eq(writer_words.writer_word_id, writerWordRowId(id))).get();
  if (!row) return false;
  return db
    .select({ ids: response_items.source_content_item_ids })
    .from(response_items)
    .where(eq(response_items.requirement_id, row.q))
    .all()
    .some((r) => r.ids.includes(id));
}
