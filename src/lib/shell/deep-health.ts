import fs from "node:fs";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { jobs, requirement_gates, settings } from "@/lib/domain/schema";
import { backupOn, backupState } from "@/lib/backup/backup";
import { redact } from "@/lib/log/logger";
import { stalledTasks, modelErrorsLastHour, type TaskHealth } from "./background-health";
import { missingPrograms } from "./outside-programs";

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
  /** What fills the volume, in MB by folder under data/ ("database" is the SQLite file with its journal), largest first. */
  disk_by_area: Record<string, number> | null;
  providers: Record<string, { key: boolean; reachable: boolean | null; ms: number | null }>;
  /** Requirements holding more than one gate row: zero before the one-gate-per-requirement index can ship. */
  requirements_with_two_gates: number;
  /** D-386: programs the app starts that this machine cannot run (lib/shell/outside-programs.ts). */
  missing_programs: string[];
}

/** Where each provider answers, keyless: any HTTP answer (a 401 included) means the network path is open. */
export const PROVIDER_PROBES: Record<string, { key: string; url: string }> = {
  openai: { key: "OPENAI_API_KEY", url: "https://api.openai.com/v1/models" },
  typesafe: { key: "TYPESAFE_API_KEY", url: "https://api.typesafe.ai/" },
};

/** Below this much free space on the volume a backup or an upload can fail. */
export const DISK_LOW_PCT = 90;
/** Past this, Settings warns a super admin, while there is still room to add space before uploads fail. */
export const DISK_WARN_PCT = 70;

export async function deepHealth(
  db: Db,
  opts: { now?: Date; env?: Record<string, string | undefined>; probe?: typeof fetch; programs?: () => string[]; dataDir?: string; disk?: (dir: string) => DeepHealth["disk"]; areas?: (dir: string) => DeepHealth["disk_by_area"] } = {},
): Promise<DeepHealth> {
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
  const dataDir = opts.dataDir ?? dataDirOf(env);
  const disk = (opts.disk ?? diskOf)(dataDir);
  const disk_by_area = (opts.areas ?? ((dir: string) => areasCached(dir, now)))(dataDir);
  const providers = Object.fromEntries(
    await Promise.all(Object.entries(PROVIDER_PROBES).map(async ([name, p]) => [name, { key: !!env[p.key], ...(await reachCached(p.url, opts.probe ?? fetch, now)) }] as const)),
  );
  const backup = { on: backupOn(env), last_at: last, age_hours: last ? Math.round((now.getTime() - new Date(last).getTime()) / 360_000) / 10 : null };
  const missing_programs = (opts.programs ?? missingPrograms)();
  const ok = missing_programs.length === 0 && stalled.length === 0 && (!disk || disk.used_pct < DISK_LOW_PCT) && Object.values(providers).every((p) => !p.key || p.reachable !== false);
  return {
    ok,
    at: now.toISOString(),
    queue: { queued: queued?.n ?? 0, running: running?.n ?? 0, oldest_queued_at: queued?.oldest ?? null, oldest_heartbeat_at: running?.beat ?? null },
    background: { stalled, tasks },
    model_errors_last_hour: modelErrorsLastHour(db, now).count,
    backup,
    disk,
    disk_by_area,
    providers,
    requirements_with_two_gates: twoGates(db),
    missing_programs,
  };
}

function twoGates(db: Db): number {
  const twice = db.select({ id: requirement_gates.requirement_id }).from(requirement_gates).groupBy(requirement_gates.requirement_id).having(sql`count(*) > 1`).as("twice");
  return db.select({ n: sql<number>`count(*)` }).from(twice).get()?.n ?? 0;
}

/** The folder the database and every stored file live in: the volume's mount on Railway. */
export const dataDirOf = (env: Record<string, string | undefined> = process.env) => path.dirname(path.resolve(env.DATABASE_PATH ?? "./data/rfp.sqlite"));

export function diskOf(dir: string): DeepHealth["disk"] {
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

/** Bytes under a folder, following no links; a folder that can't be read counts what could be. */
function bytesUnder(dir: string): number {
  let n = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += bytesUnder(p);
    else if (e.isFile()) {
      try {
        n += fs.statSync(p).size;
      } catch {
        // gone since the listing
      }
    }
  }
  return n;
}

/** MB under each folder of the data directory, the database and its journal as "database", and loose files as "other". */
export function diskByArea(dir: string): DeepHealth["disk_by_area"] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const bytes = new Map<string, number>();
  const add = (k: string, n: number) => bytes.set(k, (bytes.get(k) ?? 0) + n);
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) add(e.name, bytesUnder(p));
    else if (e.isFile()) {
      let size = 0;
      try {
        size = fs.statSync(p).size;
      } catch {
        continue;
      }
      add(/\.sqlite(-wal|-shm|-journal)?$/.test(e.name) ? "database" : "other", size);
    }
  }
  const mb = (n: number) => Math.round((n / 1_048_576) * 10) / 10;
  return Object.fromEntries([...bytes].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, mb(n)]));
}

/** Walking the volume reads every file's size, so one walk serves five minutes of polling. */
const AREAS_TTL_MS = 5 * 60_000;
let walked: { dir: string; at: number; areas: DeepHealth["disk_by_area"] } | null = null;

function areasCached(dir: string, now: Date): DeepHealth["disk_by_area"] {
  if (walked && walked.dir === dir && now.getTime() - walked.at < AREAS_TTL_MS) return walked.areas;
  walked = { dir, at: now.getTime(), areas: diskByArea(dir) };
  return walked.areas;
}
