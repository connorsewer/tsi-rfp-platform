import fs from "node:fs";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { jobs, requirement_gates, settings } from "@/lib/domain/schema";
import { backupOn, backupState } from "@/lib/backup/backup";
import { redact } from "@/lib/log/logger";
import { stalledTasks, modelErrorsLastHour, type TaskHealth } from "./background-health";

/**
 * What /api/health?deep=1 tells a super admin: whether the queue moves, which timers fail,
 * how old the last backup is, how full the volume is and whether the AI providers answer. Facts
 * about the platform, never about the work: no RFP names, no keys, no people.
 */
export interface DeepHealth {
  ok: boolean;
  at: string;
  queue: { queued: number; running: number; oldest_queued_at: string | null; oldest_heartbeat_at: string | null };
  background: { stalled: { task: string; label: string; failures: number; failing_since: string | null }[]; tasks: Record<string, TaskHealth> };
  model_errors_last_hour: number;
  backup: { on: boolean; last_at: string | null; age_hours: number | null };
  disk: { free_mb: number; total_mb: number; used_pct: number } | null;
  providers: Record<string, { key: boolean; reachable: boolean | null; ms: number | null }>;
  /** Requirements holding more than one gate row: zero before the one-gate-per-requirement index can ship. */
  requirements_with_two_gates: number;
}

/** Where each provider answers, keyless: any HTTP answer (a 401 included) means the network path is open. */
export const PROVIDER_PROBES: Record<string, { key: string; url: string }> = {
  openai: { key: "OPENAI_API_KEY", url: "https://api.openai.com/v1/models" },
  typesafe: { key: "TYPESAFE_API_KEY", url: "https://api.typesafe.ai/" },
};

/** Below this much free space on the volume a backup or an upload can fail. */
export const DISK_LOW_PCT = 90;

export async function deepHealth(db: Db, opts: { now?: Date; env?: Record<string, string | undefined>; probe?: typeof fetch; dataDir?: string; disk?: (dir: string) => DeepHealth["disk"] } = {}): Promise<DeepHealth> {
  const now = opts.now ?? new Date();
  const env = opts.env ?? process.env;
  const q = db
    .select({ status: jobs.status, n: sql<number>`count(*)`, oldest: sql<string | null>`min(${jobs.created_at})`, beat: sql<string | null>`min(${jobs.heartbeat_at})` })
    .from(jobs)
    .where(inArray(jobs.status, ["queued", "running"]))
    .groupBy(jobs.status)
    .all();
  const queued = q.find((r) => r.status === "queued");
  const running = q.find((r) => r.status === "running");
  const stored = (db.select().from(settings).where(eq(settings.key, "background_health")).get()?.value ?? {}) as Record<string, TaskHealth>;
  // A task's last error is whatever it threw: through the log's redaction before it leaves.
  const tasks = Object.fromEntries(Object.entries(stored).map(([k, h]) => [k, { ...h, last_error: h.last_error ? redact(h.last_error) : null }]));
  const stalled = stalledTasks(db, now).map((t) => ({ task: t.task, label: t.label, failures: t.failures, failing_since: t.failing_since }));
  const last = backupState(db).last?.at ?? null;
  const disk = (opts.disk ?? diskOf)(opts.dataDir ?? path.dirname(path.resolve(env.DATABASE_PATH ?? "./data/rfp.sqlite")));
  const providers = Object.fromEntries(
    await Promise.all(Object.entries(PROVIDER_PROBES).map(async ([name, p]) => [name, { key: !!env[p.key], ...(await reachCached(p.url, opts.probe ?? fetch, now)) }] as const)),
  );
  const backup = { on: backupOn(env), last_at: last, age_hours: last ? Math.round((now.getTime() - new Date(last).getTime()) / 360_000) / 10 : null };
  const ok = stalled.length === 0 && (!disk || disk.used_pct < DISK_LOW_PCT) && Object.values(providers).every((p) => !p.key || p.reachable !== false);
  return {
    ok,
    at: now.toISOString(),
    queue: { queued: queued?.n ?? 0, running: running?.n ?? 0, oldest_queued_at: queued?.oldest ?? null, oldest_heartbeat_at: running?.beat ?? null },
    background: { stalled, tasks },
    model_errors_last_hour: modelErrorsLastHour(db, now).count,
    backup,
    disk,
    providers,
    requirements_with_two_gates: twoGates(db),
  };
}

function twoGates(db: Db): number {
  const twice = db.select({ id: requirement_gates.requirement_id }).from(requirement_gates).groupBy(requirement_gates.requirement_id).having(sql`count(*) > 1`).as("twice");
  return db.select({ n: sql<number>`count(*)` }).from(twice).get()?.n ?? 0;
}

function diskOf(dir: string): DeepHealth["disk"] {
  try {
    const s = fs.statfsSync(dir);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { free_mb: Math.round(free / 1_048_576), total_mb: Math.round(total / 1_048_576), used_pct: total ? Math.round(((total - free) / total) * 1000) / 10 : 0 };
  } catch {
    return null;
  }
}

/** A minute's answer per provider, so a page that polls deep health doesn't probe on every call. */
const PROBE_TTL_MS = 60_000;
const probed = new Map<string, { at: number; probe: typeof fetch; r: { reachable: boolean; ms: number } }>();

async function reachCached(url: string, probe: typeof fetch, now: Date): Promise<{ reachable: boolean; ms: number }> {
  const hit = probed.get(url);
  if (hit && hit.probe === probe && now.getTime() - hit.at < PROBE_TTL_MS) return hit.r;
  const r = await reach(url, probe);
  probed.set(url, { at: now.getTime(), probe, r });
  return r;
}

async function reach(url: string, probe: typeof fetch): Promise<{ reachable: boolean; ms: number }> {
  const start = Date.now();
  try {
    await probe(url, { method: "GET", signal: AbortSignal.timeout(3_000), cache: "no-store" });
    return { reachable: true, ms: Date.now() - start };
  } catch {
    return { reachable: false, ms: Date.now() - start };
  }
}
