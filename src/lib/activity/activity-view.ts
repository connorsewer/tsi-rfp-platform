import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ai_runs, people, workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { eventLabel, familyOf, objectHome } from "./events";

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
  previous_state: string | null;
  new_state: string | null;
  reason: string | null;
  correlation_id: string;
  related_object_type: string | null;
  related_object_id: string | null;
  home: { href: string; stage: string } | null;
  run: ActivityRun | null;
}

/** AI plan phase 2: one line per kind of AI work on this RFP, in plain words. */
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
}

export interface ActivityView {
  rows: ActivityRow[];
  runs: number;
  spend: number;
  work: AiWorkRow[];
}

const TASK_NAME: Record<string, string> = {
  "AI-TASK-001": "Sorting incoming email",
  "AI-TASK-002": "Reading the package",
  "AI-TASK-003": "Extracting the details",
  "AI-TASK-004": "Splitting out requirements",
  "AI-TASK-005": "Go/no-go gate read",
  "AI-TASK-006": "Writing the decision package",
  "AI-TASK-007": "Recommending a support tier",
  "AI-TASK-008": "Drafting the kick-off plan",
  "AI-TASK-009": "Drafting answers",
  "AI-TASK-010": "Proposing library changes",
  "AI-TASK-011": "Drafting expert questions",
  "AI-TASK-012": "Summarizing library items",
  JUDGE: "Jev reads (checks and ranking)",
};

/** Groups this RFP's AI calls by what they were for: how many, how many failed, how long, what they cost. */
export function aiWork(runList: Array<typeof ai_runs.$inferSelect>): AiWorkRow[] {
  const by = new Map<string, AiWorkRow & { ms: number }>();
  for (const r of runList) {
    const key = r.kind === "judge" ? "JUDGE" : r.task_id;
    const row = by.get(key) ?? { key, name: TASK_NAME[key] ?? key, calls: 0, failed: 0, stand_in: 0, avg_seconds: 0, cost_usd: 0, ms: 0 };
    row.calls++;
    if (r.status !== "ok") row.failed++;
    if (r.kind === "judge" && r.judge_adapter === "llm-fallback") row.stand_in++;
    row.ms += r.latency_ms;
    row.cost_usd += r.cost_usd ?? 0;
    by.set(key, row);
  }
  return [...by.values()]
    .map(({ ms, ...row }) => ({ ...row, avg_seconds: row.calls ? ms / row.calls / 1000 : 0 }))
    .sort((a, b) => b.cost_usd - a.cost_usd || b.calls - a.calls);
}

/** activity.md (WO-UI-27). The RFP's append-only trail in sequence order, each row with its run and its home stage. */
export function activityView(db: Db, rfp_id: string): ActivityView {
  const events = db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).orderBy(asc(workflow_events.sequence)).all();
  const runList = db.select().from(ai_runs).where(eq(ai_runs.rfp_id, rfp_id)).all();
  const runs = new Map(runList.map((r) => [r.ai_run_id, r] as const));
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));

  const rows = events.map((e): ActivityRow => {
    const meta = (e.metadata ?? {}) as Record<string, unknown>;
    const runId = e.related_object_type === "ai_run" ? e.related_object_id : typeof meta.ai_run_id === "string" ? meta.ai_run_id : null;
    const r = runId ? runs.get(runId) : undefined;
    return {
      sequence: e.sequence,
      event_at: e.event_at,
      event_type: e.event_type,
      label: eventLabel(e.event_type),
      family: familyOf(e.event_type),
      actor_type: e.actor_type,
      actor_id: e.actor_id,
      person: e.actor_type === "user" ? actorName(e.actor_id, roster) : null,
      previous_state: e.previous_state,
      new_state: e.new_state,
      reason: e.reason,
      correlation_id: e.correlation_id,
      related_object_type: e.related_object_type,
      related_object_id: e.related_object_id,
      home: objectHome(rfp_id, e.related_object_type, e.event_type),
      run: r ? { ai_run_id: r.ai_run_id, provider: r.provider, model_id: r.model_id, tokens: r.input_tokens + r.output_tokens, cost_usd: r.cost_usd } : null,
    };
  });
  return { rows, runs: runList.length, spend: runList.reduce((s, r) => s + (r.cost_usd ?? 0), 0), work: aiWork(runList) };
}
