import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ai_runs, workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { aiRunRows, type AiRunRow } from "./ai-run";
import { aiWorkKey, aiWorkName, familyOf, objectHome } from "./events";
import { shownLabel } from "./undid";
import { peopleNames } from "@/lib/people/roster";
import { clearedNextStep } from "@/lib/rfp/next-step";
import { dayInZone, TSI_ZONE } from "@/lib/time/zone";
import { actorKinds, KIND_TYPE, pressedProposals, whoActed } from "./actor-kind";

export interface ActivityRun {
  ai_run_id: string;
  provider: string;
  model_id: string;
  tokens: number;
  cost_usd: number | null;
}

export interface ActivityRow {
  sequence: number;
  event_at: string;
  event_type: string;
  label: string;
  family: string;
  actor_type: string;
  actor_id: string;
  /** A person's name; null for a system actor, which stays `module.function`. */
  person: string | null;
  /** "started by <name>" under the event, when a person's press started Signet's work (D-447). */
  sub: string | null;
  /** The person an outside agent acted for (D-189): its run is an integration's, never theirs, but names them. */
  for_person: string | null;
  previous_state: string | null;
  new_state: string | null;
  reason: string | null;
  /** How the act came in, when not on a page: "ask", "review_link", "mcp", "zoho_import" (the writer's `via`). */
  via: string | null;
  correlation_id: string;
  related_object_type: string | null;
  related_object_id: string | null;
  home: { href: string; stage: string } | null;
  run: ActivityRun | null;
}

export interface AiWorkRow {
  key: string;
  name: string;
  calls: number;
  /** Calls that failed, were refused by a ceiling, or came back unusable. */
  failed: number;
  /** Judge reads made by the stand-in model because Jev was unavailable. */
  stand_in: number;
  avg_seconds: number;
  cost_usd: number;
  /** The newest runs of this kind, each one opens in the evidence panel. */
  runs: AiRunRow[];
}

/** A person's next step the RFP no longer shows because its work is done, with what puts it back (D-481 step 5). */
export interface ClearedNextStep {
  text: string;
  by: string;
  at: string;
  /** The day it was due, as the handoff card takes it (`YYYY-MM-DD`), or "" for none. */
  due: string;
}

export interface ActivityView {
  rows: ActivityRow[];
  cleared: ClearedNextStep | null;
  runs: number;
  spend: number;
  work: AiWorkRow[];
}

export function aiWork(runList: Array<typeof ai_runs.$inferSelect>, runs: Map<string, { rows: AiRunRow[] }> = new Map()): AiWorkRow[] {
  const by = new Map<string, AiWorkRow & { ms: number }>();
  for (const r of runList) {
    const key = aiWorkKey(r.task_id, r.kind);
    const row = by.get(key) ?? { key, name: aiWorkName(key), calls: 0, failed: 0, stand_in: 0, avg_seconds: 0, cost_usd: 0, ms: 0, runs: [] };
    row.calls++;
    if (r.status !== "ok") row.failed++;
    if (r.kind === "judge" && r.judge_adapter === "llm-fallback") row.stand_in++;
    row.ms += r.latency_ms;
    row.cost_usd += r.cost_usd ?? 0;
    by.set(key, row);
  }
  return [...by.values()]
    .map(({ ms, ...row }) => ({ ...row, avg_seconds: row.calls ? ms / row.calls / 1000 : 0, runs: runs.get(row.key)?.rows ?? [] }))
    .sort((a, b) => b.cost_usd - a.cost_usd || b.calls - a.calls);
}

export function activityView(db: Db, rfp_id: string): ActivityView {
  const events = db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).orderBy(asc(workflow_events.sequence)).all();
  const runList = db.select().from(ai_runs).where(eq(ai_runs.rfp_id, rfp_id)).all();
  const runs = new Map(runList.map((r) => [r.ai_run_id, r] as const));
  const roster = peopleNames(db);
  const persons = actorKinds(db);
  const pressed = pressedProposals(db, events, persons);

  const rows = events.map((e): ActivityRow => {
    const who = whoActed(e, persons, pressed, roster);
    const meta = (e.metadata ?? {}) as Record<string, unknown>;
    const runId = e.related_object_type === "ai_run" ? e.related_object_id : typeof meta.ai_run_id === "string" ? meta.ai_run_id : null;
    const r = runId ? runs.get(runId) : undefined;
    return {
      sequence: e.sequence,
      event_at: e.event_at,
      event_type: e.event_type,
      label: who.line ?? shownLabel(e),
      family: familyOf(e.event_type),
      actor_type: KIND_TYPE[who.kind],
      actor_id: e.actor_id,
      person: who.person,
      sub: who.sub,
      for_person: who.kind === "agent" && typeof meta.on_behalf_of === "string" ? actorName(meta.on_behalf_of, roster) : null,
      previous_state: e.previous_state,
      new_state: e.new_state,
      reason: e.reason,
      via: typeof meta.via === "string" ? meta.via : null,
      correlation_id: e.correlation_id,
      related_object_type: e.related_object_type,
      related_object_id: e.related_object_id,
      home: objectHome(rfp_id, e.related_object_type, e.event_type),
      run: r ? { ai_run_id: r.ai_run_id, provider: r.provider, model_id: r.model_id, tokens: r.input_tokens + r.output_tokens, cost_usd: r.cost_usd } : null,
    };
  });
  const c = clearedNextStep(db, rfp_id);
  const cleared = c ? { text: c.text, by: actorName(c.by, roster), at: c.at, due: c.due ? dayInZone(new Date(c.due), TSI_ZONE) : "" } : null;
  return { rows, cleared, runs: runList.length, spend: runList.reduce((s, r) => s + (r.cost_usd ?? 0), 0), work: aiWork(runList, aiRunRows(db, runList)) };
}
