import { log } from "@/lib/log/logger";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { settings } from "@/lib/domain/schema";
import { clipAtWord } from "@/lib/text/clip";

/**
 * D-162. The timers in src/instrumentation.ts aren't jobs rows, so a failure used to reach only the
 * server log. Each run records here whether it worked; a task that keeps failing becomes one
 * act on the keeper's Today (background_stalled), which clears itself on the next run that works.
 */

export const BACKGROUND_TASKS = ["crm_sync", "portal_watch", "email_reminders", "library_sweep", "backup"] as const;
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
};

export interface TaskHealth {
  last_run_at: string;
  last_ok_at: string | null;
  /** When the current run of failures began; null while the task works. */
  failing_since: string | null;
  failures: number;
  last_error: string | null;
}

export interface StalledTask extends TaskHealth {
  task: BackgroundTask;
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

/** Record one run of a timer. Never throws: a broken record must not stop the timer it watches. */
export function recordBackgroundRun(db: Db, task: BackgroundTask, ok: boolean, error: unknown = null, now = new Date()): void {
  try {
    const all = read(db);
    const was = all[task];
    const at = now.toISOString();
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
export function stalledTasks(db: Db): StalledTask[] {
  const all = read(db);
  return BACKGROUND_TASKS.flatMap((task) => {
    const h = all[task];
    const info = TASK_INFO[task];
    if (!h || h.failures < info.stallAfter) return [];
    const reason = plainReason(h.last_error, info.service);
    return [{ ...h, task, label: info.label, noun: info.noun, href: info.href, reason }];
  });
}

/** Like plainError (audit A-03): a key, a host or a status code never reaches the page. */
function plainReason(error: string | null, service: string): string {
  if (!error) return "It didn't say why.";
  if (/\b(api key|token|OPENAI_|TYPESAFE_|CRM_|SAM_|SMTP|\.env\b|ECONN|ENOTFOUND|ETIMEDOUT|fetch failed|status code \d{3}|\b[45]\d\d\b)/i.test(error)) return `${service} couldn't be reached or refused the app's sign-in.`;
  return clipAtWord(error, 200);
}
