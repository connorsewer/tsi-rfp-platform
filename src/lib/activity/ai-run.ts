import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import {
  ai_runs,
  extracted_fields,
  people,
  project_milestones,
  requirement_gates,
  requirements,
  response_items,
  retrieval_snapshots,
  sme_questions,
  triage_decision_packages,
  workflow_events,
} from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { aiWorkKey, aiWorkName } from "./events";
import { shownLabel } from "./undid";

/**
 * AI plan phase 2: one AI run, read from Activity. What ran, on what (linked), on which tier,
 * what it cost and took, how it ended in plain words, and what a person did afterwards with
 * what it made. Pure reads; the provider's own error text never reaches the page (audit A-03).
 */

type Run = typeof ai_runs.$inferSelect;

export interface RunSubject {
  /** "Question 4.01", "12 requirements", "Decision package version 2". */
  label: string;
  href: string;
}

export interface RunAfter {
  at: string;
  who: string;
  /** "Answer edited", "Answer approved". */
  what: string;
}

export interface RunDetail {
  /** "Drafting answers". */
  name: string;
  /** "Reasoning tier", "Jev", "Fast tier, standing in for Jev". */
  tier: string;
  ok: boolean;
  /** How it ended, in words a person reads. */
  outcome: string;
  on: RunSubject[];
  /** What people did with what it made, oldest first. */
  after: RunAfter[];
  /** More than `after` shows. */
  after_more: number;
  /** Activity filtered to this run's events. */
  events_href: string | null;
}

/** One run in the Activity list under its kind of work. */
export interface AiRunRow {
  ai_run_id: string;
  at: string;
  ok: boolean;
  /** The first thing it ran on, when it names one. */
  on: string | null;
  cost_usd: number | null;
  seconds: number;
}

export function runTier(r: Pick<Run, "kind" | "tier" | "judge_adapter">): string {
  if (r.kind === "judge") return r.judge_adapter === "llm-fallback" ? "Fast tier, standing in for Jev" : "Jev";
  if (r.kind === "embed") return "Meaning search";
  return r.tier === "reasoning" ? "Reasoning tier" : r.tier === "fast" ? "Fast tier" : "Not recorded";
}

export function runOutcome(r: Pick<Run, "kind" | "status">): { ok: boolean; text: string } {
  switch (r.status) {
    case "ok":
      return { ok: true, text: "Finished." };
    case "refused_ceiling":
      return { ok: false, text: r.kind === "judge" ? "Not checked: today's limit on Jev reads was reached." : "Not run: the AI spend limit was reached." };
    case "schema_invalid":
      return { ok: false, text: "The answer came back in a form the app couldn't use, so nothing was saved." };
    case "cannot_complete_safely":
      return { ok: false, text: "The AI said it couldn't do this safely from what it had, so it was left for a person." };
    default:
      return {
        ok: false,
        text: r.kind === "judge" ? "Jev didn't answer, so the work went on without this read." : "The AI service didn't answer, so nothing was saved.",
      };
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Acts a person takes on what a kind of run made, when the act doesn't point at the made row. */
const FOLLOWED_BY: Record<string, string[]> = {
  "AI-TASK-006": ["bid_decision.recorded", "predecision_work.authorized"],
  "AI-TASK-007": ["support_tier.assigned", "support_tier.overridden"],
  "AI-TASK-008": ["kickoff.waived", "kickoff.answers_recorded"],
};

interface Resolved {
  subjects: RunSubject[];
  /** Rows a person may have acted on since. */
  objects: string[];
}

/**
 * What each run ran on: the rows it made (answers, requirements, fields, gates, a package, a
 * plan, expert questions), the question its frozen sources were for, or the answer or question
 * its correlation id names (the checks after an edit, a single draft).
 */
export function resolveRuns(db: Db, runs: Run[]): Map<string, Resolved> {
  const out = new Map<string, Resolved>(runs.map((r) => [r.ai_run_id, { subjects: [], objects: [] }]));
  if (!runs.length) return out;
  const ids = runs.map((r) => r.ai_run_id);
  const byId = new Map(runs.map((r) => [r.ai_run_id, r] as const));
  const add = (id: string | null, s: RunSubject, objects: string[] = []) => {
    const hit = id ? out.get(id) : undefined;
    if (!hit) return;
    if (!hit.subjects.some((x) => x.label === s.label)) hit.subjects.push(s);
    hit.objects.push(...objects);
  };

  // The question each run is about: from the answers it made, its frozen sources, or its correlation id.
  const questionOf = new Map<string, string>();
  for (const a of db.select({ run: response_items.ai_run_id, req: response_items.requirement_id }).from(response_items).where(inArray(response_items.ai_run_id, ids)).all()) {
    if (a.run && !questionOf.has(a.run)) questionOf.set(a.run, a.req);
  }
  const snapIds = runs.map((r) => r.retrieval_snapshot_id).filter((s): s is string => !!s);
  const snapReq = new Map(
    snapIds.length
      ? db.select({ id: retrieval_snapshots.retrieval_snapshot_id, req: retrieval_snapshots.requirement_id }).from(retrieval_snapshots).where(inArray(retrieval_snapshots.retrieval_snapshot_id, snapIds)).all().map((s) => [s.id, s.req] as const)
      : [],
  );
  const named = [...new Set(runs.flatMap((r) => r.correlation_id.match(UUID) ?? []))];
  const answerReq = new Map(
    named.length ? db.select({ id: response_items.response_item_id, req: response_items.requirement_id }).from(response_items).where(inArray(response_items.response_item_id, named)).all().map((a) => [a.id, a.req] as const) : [],
  );
  const reqIds = new Set(named.length ? db.select({ id: requirements.requirement_id }).from(requirements).where(inArray(requirements.requirement_id, named)).all().map((r) => r.id) : []);
  for (const r of runs) {
    if (questionOf.has(r.ai_run_id)) continue;
    const viaSnap = r.retrieval_snapshot_id ? snapReq.get(r.retrieval_snapshot_id) : undefined;
    const viaName = (r.correlation_id.match(UUID) ?? []).map((u) => answerReq.get(u) ?? (reqIds.has(u) ? u : undefined)).find(Boolean);
    const req = viaSnap ?? viaName;
    if (req) questionOf.set(r.ai_run_id, req);
  }
  const qIds = [...new Set(questionOf.values())];
  const labels = new Map(
    qIds.length
      ? db.select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(inArray(requirements.requirement_id, qIds)).all().map((q) => [q.id, q.label ?? `#${q.ordinal + 1}`] as const)
      : [],
  );
  // Every version of those answers, so an edit made on top of the run's draft counts as acting on it.
  const versions = qIds.length
    ? db.select({ id: response_items.response_item_id, req: response_items.requirement_id, at: response_items.created_at }).from(response_items).where(inArray(response_items.requirement_id, qIds)).all()
    : [];
  for (const [runId, req] of questionOf) {
    const r = byId.get(runId)!;
    if (!r.rfp_id) continue;
    add(runId, { label: `Question ${labels.get(req) ?? ""}`.trim(), href: `/rfps/${r.rfp_id}/drafting?requirement=${req}` }, versions.filter((v) => v.req === req).map((v) => v.id));
  }

  // Rows a run made in bulk.
  const bulk: Array<{ rows: Array<{ run: string | null; id: string }>; one: string; many?: string; path: string }> = [
    { rows: db.select({ run: requirements.ai_run_id, id: requirements.requirement_id }).from(requirements).where(inArray(requirements.ai_run_id, ids)).all(), one: "requirement", path: "requirements" },
    { rows: db.select({ run: extracted_fields.ai_run_id, id: extracted_fields.extracted_field_id }).from(extracted_fields).where(inArray(extracted_fields.ai_run_id, ids)).all(), one: "field", path: "extraction" },
    { rows: db.select({ run: requirement_gates.ai_run_id, id: requirement_gates.gate_id }).from(requirement_gates).where(inArray(requirement_gates.ai_run_id, ids)).all(), one: "gate", path: "requirements" },
    { rows: db.select({ run: sme_questions.ai_run_id, id: sme_questions.sme_question_id }).from(sme_questions).where(inArray(sme_questions.ai_run_id, ids)).all(), one: "expert question", path: "review" },
    { rows: db.select({ run: project_milestones.ai_run_id, id: project_milestones.milestone_id }).from(project_milestones).where(inArray(project_milestones.ai_run_id, ids)).all(), one: "plan milestone", path: "plan" },
  ];
  for (const { rows, one, many, path } of bulk) {
    const grouped = new Map<string, string[]>();
    for (const row of rows) if (row.run) grouped.set(row.run, [...(grouped.get(row.run) ?? []), row.id]);
    for (const [runId, objects] of grouped) {
      const r = byId.get(runId)!;
      if (r.rfp_id) add(runId, { label: plural(objects.length, one, many), href: `/rfps/${r.rfp_id}/${path}` }, objects);
    }
  }
  for (const p of db.select({ run: triage_decision_packages.ai_run_id, id: triage_decision_packages.decision_package_id, version: triage_decision_packages.version, rfp_id: triage_decision_packages.rfp_id }).from(triage_decision_packages).where(inArray(triage_decision_packages.ai_run_id, ids)).all()) {
    add(p.run, { label: `Decision package version ${p.version}`, href: `/rfps/${p.rfp_id}/decision` }, [p.id]);
  }
  for (const r of runs) {
    if (r.task_id === "AI-TASK-007" && r.rfp_id) add(r.ai_run_id, { label: "Support tier suggestion", href: `/rfps/${r.rfp_id}/decision` });
  }
  return out;
}

/** The run list under each kind of work in Activity: newest first, at most `per` of each. */
export function aiRunRows(db: Db, runs: Run[], per = 50): Map<string, { rows: AiRunRow[]; total: number }> {
  const byKey = new Map<string, Run[]>();
  for (const r of [...runs].sort((a, b) => b.generated_at.localeCompare(a.generated_at))) {
    const key = aiWorkKey(r.task_id, r.kind);
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  const shown = [...byKey.values()].flatMap((list) => list.slice(0, per));
  const resolved = resolveRuns(db, shown);
  return new Map(
    [...byKey].map(([key, list]) => [
      key,
      {
        total: list.length,
        rows: list.slice(0, per).map((r) => ({
          ai_run_id: r.ai_run_id,
          at: r.generated_at,
          ok: r.status === "ok",
          on: resolved.get(r.ai_run_id)?.subjects[0]?.label ?? null,
          cost_usd: r.cost_usd,
          seconds: r.latency_ms / 1000,
        })),
      },
    ]),
  );
}

const AFTER_SHOWN = 8;

export function runDetail(db: Db, run: Run): RunDetail {
  const { subjects, objects } = resolveRuns(db, [run]).get(run.ai_run_id)!;
  const followers = FOLLOWED_BY[run.task_id] ?? [];
  const after = run.rfp_id
    ? db
        .select()
        .from(workflow_events)
        .where(and(eq(workflow_events.rfp_id, run.rfp_id), eq(workflow_events.actor_type, "user"), gt(workflow_events.event_at, run.generated_at)))
        .orderBy(asc(workflow_events.sequence))
        .all()
        .filter((e) => (e.related_object_id && objects.includes(e.related_object_id)) || followers.includes(e.event_type))
    : [];
  const roster = after.length ? new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const)) : undefined;
  const outcome = runOutcome(run);
  return {
    name: aiWorkName(aiWorkKey(run.task_id, run.kind)),
    tier: runTier(run),
    ok: outcome.ok,
    outcome: outcome.text,
    on: subjects,
    after: after.slice(0, AFTER_SHOWN).map((e) => ({ at: e.event_at, who: actorName(e.actor_id, roster), what: shownLabel(e) })),
    after_more: Math.max(0, after.length - AFTER_SHOWN),
    events_href: run.rfp_id ? `/rfps/${run.rfp_id}/timeline?correlation_id=${encodeURIComponent(run.correlation_id)}` : null,
  };
}
