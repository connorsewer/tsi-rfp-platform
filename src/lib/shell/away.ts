import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ask_conversations, ask_turns } from "@/lib/domain/schema";
import { TURN_STALE_MS } from "@/lib/ask/store";
import { UNTITLED, type AskEnded, type AskRunning, type AwayEnd } from "./away-words";

/**
 * R10, away and back. While Ask isn't in front, the shell says a turn of the person's is working
 * (the Ask button's working dot, the tab title's "• "), and how it ended once it ends (one toast,
 * the blue dot). Only the person's own turns, and only the conversation's title: the words the
 * person's own list already shows.
 */

const seen = sql<string>`coalesce(${ask_turns.heartbeat_at}, ${ask_turns.started_at})`;
const staleBefore = (now: Date) => new Date(now.getTime() - TURN_STALE_MS).toISOString();

/** The person's newest turn still running, one a lost turn never counts as. */
export function askRunning(db: Db, actor_id: string, now: Date = new Date()): AskRunning | null {
  const row = db
    .select({ conversation_id: ask_turns.conversation_id, turn_id: ask_turns.turn_id, title: ask_conversations.title })
    .from(ask_turns)
    .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
    .where(and(eq(ask_turns.actor_id, actor_id), eq(ask_turns.status, "running"), gte(seen, staleBefore(now))))
    .orderBy(desc(ask_turns.started_at))
    .limit(1)
    .get();
  return row ? { ...row, title: row.title ?? UNTITLED } : null;
}

/**
 * How the turn the browser watched running came out, by its id (never "the newest ended turn"):
 * null while it still runs, or when it isn't the person's.
 */
export function askEnded(db: Db, actor_id: string, turn_id: string, now: Date = new Date()): AskEnded | null {
  const row = db
    .select({ conversation_id: ask_turns.conversation_id, turn_id: ask_turns.turn_id, status: ask_turns.status, seen, title: ask_conversations.title })
    .from(ask_turns)
    .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
    .where(and(eq(ask_turns.turn_id, turn_id), eq(ask_turns.actor_id, actor_id)))
    .get();
  if (!row) return null;
  const ended = endOf(row.status, row.seen < staleBefore(now));
  return ended ? { conversation_id: row.conversation_id, turn_id: row.turn_id, title: row.title ?? UNTITLED, ended } : null;
}

function endOf(status: (typeof ask_turns.$inferSelect)["status"], stale: boolean): AwayEnd | null {
  switch (status) {
    case "running":
      return stale ? "didnt_finish" : null;
    case "done":
    case "needs_you":
    case "paused":
    case "stopped":
      return status;
    case "interrupted":
    case "over_allowance":
    case "failed":
      return "didnt_finish";
  }
}
