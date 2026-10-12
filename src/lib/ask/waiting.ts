import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ask_turns, proposed_changes } from "@/lib/domain/schema";

/**
 * Ask UI, Needs you: the conversation where something in Ask waits on this person, for the blue
 * dot on the top bar's Ask button while Ask is closed (DESIGN.md: a blue dot means the next act is
 * yours), and for the button to open (audit B1: the dot opens what waits). Either a conversation
 * whose latest turn stopped with "Needs you", or a card of theirs nobody has pressed, or new answer
 * words nobody has decided (S2b), that its conversation's latest turn made. One left behind when
 * the person asked something else stops lighting the dot (oversight on #380), and stays on its turn
 * to decide. With more than one, the one whose turn started last.
 */
export function askWaiting(db: Db, actor_id: string): string | null {
  return waitingConversations(db, actor_id)[0] ?? null;
}

/** Every conversation where something waits on this person, by `askWaiting`'s rule, newest turn first: sidebar v2's dot on each of the rail's conversations. */
export function waitingConversations(db: Db, actor_id: string): string[] {
  const latest = sql`${ask_turns.ordinal} = (select max(t2.ordinal) from ask_turns t2 where t2.conversation_id = ${ask_turns.conversation_id})`;
  const stopped = db
    .select({ conversation_id: ask_turns.conversation_id, started_at: ask_turns.started_at })
    .from(ask_turns)
    .where(and(eq(ask_turns.status, "needs_you"), eq(ask_turns.actor_id, actor_id), latest))
    .all();
  // A card's batch, and a proposal's, is the turn that made it.
  const card = db
    .select({ conversation_id: ask_turns.conversation_id, started_at: ask_turns.started_at })
    .from(proposed_changes)
    .innerJoin(ask_turns, eq(ask_turns.turn_id, proposed_changes.batch_id))
    .where(and(eq(proposed_changes.source, "chat"), eq(proposed_changes.created_by, actor_id), eq(proposed_changes.decision, "pending"), latest))
    .all();
  const newest = [...stopped, ...card].sort((a, b) => b.started_at.localeCompare(a.started_at));
  return [...new Set(newest.map((w) => w.conversation_id))];
}
