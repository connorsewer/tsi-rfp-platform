import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { getSpendWindowStart } from "@/lib/ai-gateway/settings";
import { spendWindowStart } from "@/lib/ai-gateway/spend";
import type { Db } from "@/lib/domain/db";
import type { ASK_TURN_STATUS } from "@/lib/domain/enums";
import { accounts, ask_conversations, ask_parts, ask_turns, people, rfp_opportunities } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { turnSpend } from "./spend";

/**
 * WO-ask step 1 item 6: a super admin's trace of Ask on Settings › System. Each turn this week:
 * whose it was, the RFP and page it was asked on, the tools it called and how many failed, its
 * steps, what it cost and how it ended. Never words: no question, no answer, no tool's input or
 * output, no selection, no search. The one exception is a conversation its owner shared with the
 * RFP team (step 3), whose question the team can already read.
 *
 * Who may read it is the caller's rule (the page and its view show it to a super admin only).
 */

export type TurnStatus = (typeof ASK_TURN_STATUS)[number];

export interface TracedTool {
  /** The tool's name, as Ask calls it (`page_read`). */
  tool: string;
  calls: number;
  /** Calls that came back as an error, or refused with how to call it instead. */
  failed: number;
}

export interface TracedTurn {
  turn_id: string;
  started_at: string;
  finished_at: string | null;
  person: string;
  /** The RFP the person was on, or null across RFPs and in the library. */
  rfp: { rfp_id: string; rfp_name: string; issuer_name: string; solicitation_number: string | null } | null;
  /** The page's path, without its query (a query can carry a search's words). */
  path: string | null;
  status: TurnStatus;
  /** Why it didn't end done, in the app's words ("Interrupted by an update"). */
  note: string | null;
  steps: number;
  tools: TracedTool[];
  cost_usd: number;
  /** The person's question, only when the conversation is shared. */
  question: string | null;
}

export interface AskTrace {
  /** This week's start, as the spend allowance counts it (D-158). */
  since: string;
  /** Every turn since then, by how it ended. */
  turns: number;
  by_status: Partial<Record<TurnStatus, number>>;
  /** What every turn since then cost. */
  usd: number;
  /** The latest turns, newest first, at most `limit`. */
  latest: TracedTurn[];
}

const round = (usd: number) => Math.round(usd * 10_000) / 10_000;

/** A tool part failed when it errored, or when the tool answered `{ ok: false }` with how to call it instead. */
function toolsOf(rows: Array<{ type: string; state: string | null; ok: number | null }>): TracedTool[] {
  const by = new Map<string, TracedTool>();
  for (const r of rows) {
    const tool = r.type.slice("tool-".length);
    const t = by.get(tool) ?? { tool, calls: 0, failed: 0 };
    t.calls++;
    if (r.state === "output-error" || r.ok === 0) t.failed++;
    by.set(tool, t);
  }
  return [...by.values()].sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
}

/** The question's text parts, joined: what the person typed, and nothing the page added. */
function questionOf(parts: unknown[]): string | null {
  const text = parts
    .filter((p): p is { type: "text"; text: string } => !!p && typeof p === "object" && (p as { type?: unknown }).type === "text" && typeof (p as { text?: unknown }).text === "string")
    .map((p) => p.text)
    .join(" ")
    .trim();
  return text || null;
}

export async function askTrace(db: Db, opts: { now?: Date; limit?: number } = {}): Promise<AskTrace> {
  const since = spendWindowStart(await getSpendWindowStart(db), opts.now);
  const inWeek = gte(ask_turns.started_at, since);

  const statuses = db.select({ status: ask_turns.status, n: sql<number>`count(*)` }).from(ask_turns).where(inWeek).groupBy(ask_turns.status).all();
  const by_status = Object.fromEntries(statuses.map((s) => [s.status, s.n])) as AskTrace["by_status"];
  const turns = statuses.reduce((n, s) => n + s.n, 0);
  const usd =
    db.get<{ usd: number }>(sql`SELECT coalesce(sum(r.cost_usd), 0) AS usd FROM ai_runs r JOIN ask_turns t ON t.turn_id = r.correlation_id WHERE t.started_at >= ${since} AND r.status != 'refused_ceiling' AND coalesce(r.judge_adapter, '') != 'typesafe'`)?.usd ?? 0;

  const rows = db
    .select({
      turn_id: ask_turns.turn_id,
      started_at: ask_turns.started_at,
      finished_at: ask_turns.finished_at,
      actor_id: ask_turns.actor_id,
      status: ask_turns.status,
      note: ask_turns.note,
      steps: ask_turns.steps,
      path: sql<string | null>`json_extract(${ask_turns.context}, '$.path')`,
      owner: ask_conversations.actor_id,
      owner_name: people.name,
      // The turn's own actor, by their account: today always the conversation's owner, but the trace names who asked.
      actor_name: sql<string | null>`(SELECT p.name FROM ${accounts} a JOIN ${people} p ON p.person_id = a.person_id WHERE a.actor_id = ${ask_turns.actor_id})`,
      rfp_id: ask_conversations.rfp_id,
      rfp_name: rfp_opportunities.rfp_name,
      issuer_name: rfp_opportunities.issuer_name,
      solicitation_number: rfp_opportunities.solicitation_number,
      shared_at: ask_conversations.shared_at,
    })
    .from(ask_turns)
    .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
    .leftJoin(people, eq(people.person_id, ask_conversations.person_id))
    .leftJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, ask_conversations.rfp_id))
    .where(inWeek)
    .orderBy(desc(ask_turns.started_at), desc(ask_turns.turn_id))
    .limit(opts.limit ?? 50)
    .all();
  const ids = rows.map((r) => r.turn_id);

  // Only each tool part's name, state and whether it answered ok: never its input or output.
  const tools = ids.length
    ? db
        .select({
          turn_id: ask_parts.turn_id,
          type: sql<string>`json_extract(${ask_parts.part}, '$.type')`,
          state: sql<string | null>`json_extract(${ask_parts.part}, '$.state')`,
          ok: sql<number | null>`json_extract(${ask_parts.part}, '$.output.ok')`,
        })
        .from(ask_parts)
        .where(and(inArray(ask_parts.turn_id, ids), eq(ask_parts.role, "assistant"), sql`json_extract(${ask_parts.part}, '$.type') LIKE 'tool-%'`))
        .all()
    : [];
  const shared = rows.filter((r) => r.shared_at).map((r) => r.turn_id);
  const asked = shared.length
    ? db
        .select({ turn_id: ask_parts.turn_id, part: ask_parts.part })
        .from(ask_parts)
        .where(and(inArray(ask_parts.turn_id, shared), eq(ask_parts.role, "user")))
        .orderBy(ask_parts.turn_id, ask_parts.ordinal)
        .all()
    : [];
  const spent = turnSpend(db, ids);

  return {
    since,
    turns,
    by_status,
    usd: round(usd),
    latest: rows.map((r) => ({
      turn_id: r.turn_id,
      started_at: r.started_at,
      finished_at: r.finished_at,
      person: r.actor_name ?? (r.actor_id === r.owner ? r.owner_name : null) ?? actorName(r.actor_id),
      rfp: r.rfp_id && r.rfp_name ? { rfp_id: r.rfp_id, rfp_name: r.rfp_name, issuer_name: r.issuer_name ?? "", solicitation_number: r.solicitation_number } : null,
      path: r.path ? r.path.split(/[?#]/)[0] : null,
      status: r.status,
      note: r.note,
      steps: r.steps,
      tools: toolsOf(tools.filter((t) => t.turn_id === r.turn_id)),
      cost_usd: spent.get(r.turn_id) ?? 0,
      question: r.shared_at ? questionOf(asked.filter((a) => a.turn_id === r.turn_id).map((a) => a.part)) : null,
    })),
  };
}
