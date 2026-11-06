import { and, count, eq, gte, inArray, isNull, ne, sql, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/lib/domain/db";
import { WORKFLOW_EVENT_TYPES } from "@/lib/domain/enums";
import { accounts, ask_conversations, ask_turn_flags, ask_turns, workflow_events } from "@/lib/domain/schema";
import { caseStub, nextId } from "@/lib/ask/case-stub";
import { CRM_SYNC_ACTOR } from "@/lib/crm/adapter";
import { flaggedTurns } from "@/lib/ask/turn-flags";
import { signInOn } from "@/lib/shell/actor";
import { practiceIds } from "@/lib/tour/practice-scope";
import { DAY_MS } from "@/lib/time/day";
import { define, untrusted, type AgentIdentity, type Op } from "./ops";

/**
 * D-231. How the app is used, for the weekly look back (loop 5 of D-229): what people did by event
 * type and by how they did it (button, Ask, agent), the event types nobody used, and Ask's open
 * "This was wrong" flags with a scenario stub each. A super admin's key only. No answer text leaves,
 * and the counts carry no actor ids; a flag's note and question are what a person typed, fenced as
 * untrusted. Practice RFPs stay out (D-132).
 */

const NOT_SUPER_ADMIN = "usage_summary is a super admin's: ask one to make a read-only key for it in Settings › Agents.";

/** A super admin's key, or the local agent while sign-in is off. */
export function superAdmin(db: Db, agent: Pick<AgentIdentity, "on_behalf_of">): boolean {
  const a = db.select({ role: accounts.role, off: accounts.turned_off_at }).from(accounts).where(eq(accounts.actor_id, agent.on_behalf_of)).get();
  if (!a) return !signInOn();
  return !a.off && a.role === "super_admin";
}

/** Not a practice RFP's (D-132): the tour makes plenty of events and turns that aren't real use. */
const real = (rfp_id: SQLWrapper) => sql`(${rfp_id} is null or ${rfp_id} not in (select rfp_id from practice_rfps))`;

/** Stub ids from the next free one up, so no two flags share a file name. */
function stubIds(): () => string {
  const first = Number(nextId().slice(2));
  let i = 0;
  return () => `R-${String(first + i++).padStart(2, "0")}`;
}

export function usageSummary(db: Db, days: number, now = Date.now()) {
  const since = new Date(now - days * DAY_MS).toISOString();
  const practice = practiceIds(db);

  // A person's event without a via was a press on the page; an integration's is an agent key's (write-ops).
  const via = sql<string>`coalesce(json_extract(${workflow_events.metadata}, '$.via'), case ${workflow_events.actor_type} when 'integration' then 'agent' else 'button' end)`;
  const rows = db
    .select({ event_type: workflow_events.event_type, via, n: count() })
    .from(workflow_events)
    .where(and(gte(workflow_events.event_at, since), inArray(workflow_events.actor_type, ["user", "integration"]), ne(workflow_events.actor_id, CRM_SYNC_ACTOR), real(workflow_events.rfp_id)))
    .groupBy(workflow_events.event_type, via)
    .all();
  const byType = new Map<string, { total: number; by: Record<string, number> }>();
  for (const r of rows) {
    const t = byType.get(r.event_type) ?? { total: 0, by: {} };
    t.total += r.n;
    t.by[r.via] = (t.by[r.via] ?? 0) + r.n;
    byType.set(r.event_type, t);
  }
  const used = [...byType].map(([event_type, t]) => ({ event_type, ...t })).sort((a, b) => b.total - a.total);
  const unused = WORKFLOW_EVENT_TYPES.filter((t) => !byType.has(t));

  const turns =
    db
      .select({ n: count() })
      .from(ask_turns)
      .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
      .where(and(gte(ask_turns.started_at, since), real(ask_conversations.rfp_id)))
      .get()?.n ?? 0;
  const flaggedInWindow =
    db
      .select({ n: count() })
      .from(ask_turn_flags)
      .innerJoin(ask_turns, eq(ask_turns.turn_id, ask_turn_flags.turn_id))
      .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
      .where(and(gte(ask_turn_flags.flagged_at, since), real(ask_conversations.rfp_id)))
      .get()?.n ?? 0;
  const open =
    db
      .select({ n: count() })
      .from(ask_turn_flags)
      .innerJoin(ask_turns, eq(ask_turns.turn_id, ask_turn_flags.turn_id))
      .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
      .where(and(isNull(ask_turn_flags.label), real(ask_conversations.rfp_id)))
      .get()?.n ?? 0;
  const id = stubIds();

  const flags = flaggedTurns(db, { open: true, limit: 25 })
    .filter((f) => !(f.rfp && practice.has(f.rfp.rfp_id)))
    .map((f) => {
      const stub = caseStub(db, f.turn_id, { answer: false, id: id() });
      return {
        turn_id: f.turn_id,
        flagged_at: f.flagged_at,
        page: f.path,
        rfp_id: f.rfp?.rfp_id ?? null,
        tools: f.tools,
        note: untrusted(f.note, "record"),
        question: untrusted(f.question, "record"),
        // The stub quotes what the person typed: record text, fenced like the rest.
        stub: stub.ok ? { untrusted: true as const, id: stub.id, stub: stub.stub } : null,
      };
    });

  return {
    window: { days, since },
    events: used,
    unused_event_types: unused,
    ask: { turns, flagged_in_window: flaggedInWindow, open_flags: open },
    open_flags: flags,
    note: "Counts are people's and agents' events only, without practice RFPs. A flag's stub goes to evals/ask/stubs/<id>.json; the ids are numbered without the repo's scenarios, so take the repo's next free R- number when saving. Then fill in what should have happened and reword any real name or number before it becomes a scenario (docs/evals/ask.md).",
  };
}

export const USAGE_OP: Op = define({
  name: "usage_summary",
  title: "Usage summary",
  description:
    "A super admin's read of how the app was used over the last few days: events by type and by how they were done (button, Ask, agent), event types nobody used, and Ask's open 'This was wrong' flags, each with an eval stub. No answer text; the counts carry no names.",
  kind: "read",
  input: { days: z.number().int().min(1).max(90).optional().describe("How many days back. Default 7.") },
  run: ({ db, agent }, { days }) => (superAdmin(db, agent) ? usageSummary(db, days ?? 7) : { error: NOT_SUPER_ADMIN }),
});
