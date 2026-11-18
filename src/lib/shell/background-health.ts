import { log } from "@/lib/log/logger";
import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ai_runs, settings } from "@/lib/domain/schema";
import { clipAtWord } from "@/lib/text/clip";

/**
 * D-162. The timers in src/instrumentation.ts aren't jobs rows, so a failure would reach only the
 * server log. Each run records here whether it worked; a task that keeps failing becomes one
 * act on the keeper's Today (background_stalled), which clears itself on the next run that works.
 */

export const BACKGROUND_TASKS = ["crm_sync", "portal_watch", "email_reminders", "library_sweep", "backup", "agent_routines", "embeddings", "job_queue", "reworded", "event_chain", "fact_links"] as const;
export type BackgroundTask = (typeof BACKGROUND_TASKS)[number];

const KEY = "background_health";

export const TASK_INFO: Record<BackgroundTask, { label: string; /** Mid-sentence: "Fix the CRM sync". */ noun: string; service: string; href: string; stallAfter: number }> = {
  // Every five minutes: three misses in a row is a quarter of an hour without the CRM.
  crm_sync: { label: "CRM sync", noun: "CRM sync", service: "The CRM", href: "/settings/crm", stallAfter: 3 },
  // Once a day: one failed morning means a day of notices missed.
  portal_watch: { label: "Buyer portal watch", noun: "buyer portal watch", service: "A buyer portal", href: "/settings/system#portals", stallAfter: 1 },
  email_reminders: { label: "Email reminders", noun: "email reminders", service: "The email relay", href: "/settings/system#email", stallAfter: 3 },
  library_sweep: { label: "Weekly library sweep", noun: "weekly library sweep", service: "The library sweep", href: "/settings/system#library-search", stallAfter: 1 },
  // Once a night (D-165): one failed night is a day with no copy off the volume.
  backup: { label: "Nightly backup", noun: "nightly backup", service: "The backup bucket", href: "/settings/system#backups", stallAfter: 1 },
  // Failures that would reach only the server log.
  // Once a minute: five in a row is five minutes of agent wake-ups and deliveries not going out.
  agent_routines: { label: "Agent routines", noun: "agent routines", service: "An agent's address", href: "/settings/agents", stallAfter: 5 },
  // At most every five minutes, after an edit: three stopped refreshes leave new entries out of meaning search.
  embeddings: { label: "Meaning search refresh", noun: "meaning search refresh", service: "The embeddings service", href: "/settings/system#library-search", stallAfter: 3 },
  // Every fifteen seconds: five in a row is over a minute of queued AI work not starting.
  job_queue: { label: "Background queue", noun: "background queue", service: "The background queue", href: "/settings/system", stallAfter: 5 },
  // After questions change: three passes that stopped mean reworded questions aren't being linked.
  reworded: { label: "Reworded-question check", noun: "reworded-question check", service: "The AI service", href: "/settings/system#models", stallAfter: 3 },
  // Weekly: one broken link means the record was changed outside the app.
  event_chain: { label: "Event record check", noun: "event record check", service: "The event record", href: "/settings/system", stallAfter: 1 },
  // Every fifteen minutes: one finding means a library write left the Facts counts behind.
  fact_links: { label: "Fact links check", noun: "fact links check", service: "A library write", href: "/content/facts", stallAfter: 1 },
};

/** Model calls that failed in the last hour before the keeper hears of it. */
export const MODEL_ERRORS_PER_HOUR = 5;

/** A healthy run of a frequent timer rewrites the row at most this often, not on every tick. */
const OK_REWRITE_MS = 10 * 60_000;

export interface TaskHealth {
  last_run_at: string;
  last_ok_at: string | null;
  /** When the current run of failures began; null while the task works. */
  failing_since: string | null;
  failures: number;
  last_error: string | null;
}

export interface StalledTask extends TaskHealth {
  task: BackgroundTask | "model_errors";
  label: string;
  noun: string;
  href: string;
  /** What went wrong, in words a person can act on. */
  reason: string;
}

function read(db: Db): Partial<Record<BackgroundTask, TaskHealth>> {
  const row = db.select().from(settings).where(eq(settings.key, KEY)).get();
  return (row?.value as Partial<Record<BackgroundTask, TaskHealth>> | undefined) ?? {};
}

/** One timer's last record, or undefined before its first run. */
export function taskHealth(db: Db, task: BackgroundTask): TaskHealth | undefined {
  return read(db)[task];
}

/** Record a run of a timer that worked. Never throws: a broken record must not stop the timer it watches. */
export function backgroundRunWorked(db: Db, task: BackgroundTask, now = new Date()): void {
  recordRun(db, task, { worked: true }, now);
}

/** Record a run of a timer that failed. An error with no words leaves `last_error` null. Never throws. */
export function backgroundRunFailed(db: Db, task: BackgroundTask, error: unknown, now = new Date()): void {
  recordRun(db, task, { worked: false, error }, now);
}

function recordRun(db: Db, task: BackgroundTask, run: { worked: true } | { worked: false; error: unknown }, now: Date): void {
  const ok = run.worked;
  const error = run.worked ? null : run.error;
  try {
    const all = read(db);
    const was = all[task];
    const at = now.toISOString();
    // A timer that works every few seconds needn't write every few seconds: only when it recovers,
    // or now and then so last_ok_at stays roughly true.
    if (ok && was && was.failures === 0 && was.last_ok_at && now.getTime() - new Date(was.last_ok_at).getTime() < OK_REWRITE_MS) return;
    all[task] = ok
      ? { last_run_at: at, last_ok_at: at, failing_since: null, failures: 0, last_error: null }
      : {
          last_run_at: at,
          last_ok_at: was?.last_ok_at ?? null,
          failing_since: was?.failing_since ?? at,
          failures: (was?.failures ?? 0) + 1,
          last_error: (error instanceof Error ? error.message : String(error ?? "")).slice(0, 500) || null,
        };
    db.insert(settings)
      .values({ key: KEY, value: all, updated_at: at })
      .onConflictDoUpdate({ target: settings.key, set: { value: all, updated_at: at } })
      .run();
  } catch (err) {
    log.error("background", "health record failed", { err });
  }
}

/** The tasks that have failed often enough in a row that a person should look. */
export function stalledTasks(db: Db, now = new Date()): StalledTask[] {
  const all = read(db);
  const timers = BACKGROUND_TASKS.flatMap((task) => {
    const h = all[task];
    const info = TASK_INFO[task];
    if (!h || h.failures < info.stallAfter) return [];
    const reason = plainReason(h.last_error, info.service);
    return [{ ...h, task: task as StalledTask["task"], label: info.label, noun: info.noun, href: info.href, reason }];
  });
  const models = modelErrors(db, now);
  return models ? [...timers, models] : timers;
}

/** ai_runs has no index on time alone, so Today reads the count at most once a minute per database. */
const modelCache = new WeakMap<Db, { at: number; value: { count: number; first: string | null } }>();
const MODEL_CACHE_MS = 60_000;

/** The last hour's failed model calls: how many, and when the first of them was. */
export function modelErrorsLastHour(db: Db, now = new Date()): { count: number; first: string | null } {
  const hit = modelCache.get(db);
  if (hit && Math.abs(now.getTime() - hit.at) < MODEL_CACHE_MS) return hit.value;
  const value = countModelErrors(db, now);
  modelCache.set(db, { at: now.getTime(), value });
  return value;
}

function countModelErrors(db: Db, now: Date): { count: number; first: string | null } {
  const since = new Date(now.getTime() - 3_600_000).toISOString();
  const r = db
    .select({ count: sql<number>`count(*)`, first: sql<string | null>`min(${ai_runs.generated_at})` })
    .from(ai_runs)
    .where(and(eq(ai_runs.status, "error"), gte(ai_runs.generated_at, since)))
    .get();
  return { count: r?.count ?? 0, first: r?.first ?? null };
}

/** More than a handful of failed model calls in an hour reads as the provider, not one bad question. */
function modelErrors(db: Db, now: Date): StalledTask | null {
  const { count, first } = modelErrorsLastHour(db, now);
  if (count <= MODEL_ERRORS_PER_HOUR || !first) return null;
  return {
    task: "model_errors",
    label: "AI model calls",
    noun: "AI model calls",
    href: "/settings/system#models",
    reason: `${count} AI calls failed in the last hour. Check the provider keys and models in Settings; each failed step says what it could not do.`,
    last_run_at: now.toISOString(),
    last_ok_at: null,
    failing_since: first,
    failures: count,
    last_error: null,
  };
}

/** Like plainError: a key, a host or a status code never reaches the page. */
function plainReason(error: string | null, service: string): string {
  if (!error) return "It did not say why.";
  if (/\b(api key|token|OPENAI_|TYPESAFE_|CRM_|SAM_|SMTP|\.env\b|ECONN|ENOTFOUND|ETIMEDOUT|fetch failed|status code \d{3}|\b[45]\d\d\b)/i.test(error)) return `${service} could not be reached or refused the app's sign-in.`;
  return clipAtWord(error, 200);
}
