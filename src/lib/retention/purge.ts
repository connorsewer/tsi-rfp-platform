import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { policy, type PolicyValue } from "@/config/policy";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { ai_runs, document_chunks, document_passages, intake_events, jobs, prompts, review_requests, rfp_opportunities, sessions, settings } from "@/lib/domain/schema";
import { prune as pruneAsk } from "@/lib/ask/store";
import { CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { dayInZone, teamZone, zonedWallToUtc } from "@/lib/time/zone";
import { CATEGORIES, summary, type Category, type PurgeReport } from "./summary";
import { DAY_MS } from "@/lib/time/day";
import { putSetting } from "@/lib/settings/put";

export { CATEGORIES, CATEGORY_WORDS, summary, type Category, type PurgeReport } from "./summary";

/**
 * One nightly purge of what the retention policy says is past keeping. Every category
 * counts what it would remove; only a category whose policy value a super admin has approved
 * on /policy removes anything. The event record, people, accounts and the library are never
 * purged here (erasure is G-11b, an always-human act). Ask's own 90 days runs here too, so it
 * does not wait for someone to start a turn.
 */

const RETENTION_KIND = "retention_purge";
const STATE_KEY = "retention_last";
/** After the backup (3 a.m.), so the night's copy still holds what goes. */
export const RUN_AT = "04:00";


const VALUE: Record<Category, PolicyValue<number>> = {
  sessions: policy.retention.sessions_days,
  review_links: policy.retention.review_links_days,
  jobs: policy.retention.jobs_days,
  ai_output: policy.retention.ai_output_days,
  export_files: policy.retention.export_files_days,
  closed_rfp_text: policy.retention.closed_rfp_text_days,
  intake_files: policy.retention.intake_files_days,
};
const VALUE_KEY: Record<Category, keyof typeof policy.retention> = {
  sessions: "sessions_days",
  review_links: "review_links_days",
  jobs: "jobs_days",
  ai_output: "ai_output_days",
  export_files: "export_files_days",
  closed_rfp_text: "closed_rfp_text_days",
  intake_files: "intake_files_days",
};



const iso = (d: Date) => d.toISOString();
const countOf = (db: Db, table: SQLiteTable, where: SQL | undefined): number => db.select({ n: sql<number>`count(*)` }).from(table).where(where).get()?.n ?? 0;
const before = (now: Date, days: number) => iso(new Date(now.getTime() - days * DAY_MS));

/** One category: how many rows (or files) are past keeping, and a way to remove them. */
function category(db: Db, c: Category, cutoff: string, dirs: { exports: string; intake: string; cleared: string[] }): { count: () => number; remove: () => number } {
  switch (c) {
    case "sessions": {
      const where = or(lt(sessions.expires_at, cutoff), and(isNotNull(sessions.revoked_at), lt(sessions.revoked_at, cutoff)));
      return { count: () => countOf(db, sessions, where), remove: () => db.delete(sessions).where(where).run().changes };
    }
    case "review_links": {
      // Only links nobody answered: an answered one holds the expert's words.
      const where = and(lt(review_requests.expires_at, cutoff), isNull(review_requests.completed_at), isNull(review_requests.action), isNull(review_requests.result_response_item_id));
      return { count: () => countOf(db, review_requests, where), remove: () => db.delete(review_requests).where(where).run().changes };
    }
    case "jobs": {
      const where = and(inArray(jobs.status, ["succeeded", "failed", "cancelled"]), lt(sql`coalesce(${jobs.finished_at}, ${jobs.created_at})`, cutoff));
      return { count: () => countOf(db, jobs, where), remove: () => db.delete(jobs).where(where).run().changes };
    }
    case "ai_output": {
      // Only runs with no RFP or a closed one: an open RFP still reads its tier recommendation and
      // open questions from ai_runs.output at any age.
      const closed = db
        .select({ id: rfp_opportunities.rfp_id })
        .from(rfp_opportunities)
        .where(inArray(rfp_opportunities.lifecycle_state, [...CLOSED_STATES] as (typeof rfp_opportunities.$inferSelect.lifecycle_state)[]));
      const where = and(isNotNull(ai_runs.output), lt(ai_runs.generated_at, cutoff), or(isNull(ai_runs.rfp_id), inArray(ai_runs.rfp_id, closed)));
      return {
        count: () => countOf(db, ai_runs, where),
        remove: () => {
          const n = db.update(ai_runs).set({ output: null }).where(where).run().changes;
          // The prompts kept for reading a run back hold the same words: one goes once no run
          // that still has its output shares it.
          db.delete(prompts)
            .where(and(lt(prompts.created_at, cutoff), notInArray(prompts.prompt_hash, db.select({ h: ai_runs.prompt_hash }).from(ai_runs).where(isNotNull(ai_runs.output)))))
            .run();
          return n;
        },
      };
    }
    case "closed_rfp_text": {
      const closed = db
        .select({ id: rfp_opportunities.rfp_id })
        .from(rfp_opportunities)
        .where(and(inArray(rfp_opportunities.lifecycle_state, [...CLOSED_STATES] as (typeof rfp_opportunities.$inferSelect.lifecycle_state)[]), lt(rfp_opportunities.updated_at, cutoff)));
      const where = inArray(document_chunks.rfp_id, closed);
      // The passages a file was cut into (parsing step 1) hold the same words, so they go with it.
      const passages = inArray(document_passages.rfp_id, closed);
      return {
        count: () => countOf(db, document_chunks, where) + countOf(db, document_passages, passages),
        remove: () => db.delete(document_chunks).where(where).run().changes + db.delete(document_passages).where(passages).run().changes,
      };
    }
    case "export_files": {
      const old = () => oldFiles(dirs.exports, new Date(cutoff).getTime());
      return {
        count: () => old().length,
        remove: () => {
          const files = old();
          for (const f of files) fs.rmSync(f, { force: true });
          return files.length;
        },
      };
    }
    case "intake_files": {
      // Closing never removes them: a closed notice can be reviewed and converted again, so they wait
      // out the policy's days. Only notices no RFP links: closed ones, and ones whose RFP was deleted
      // (converted, or added to an RFP as an addendum).
      const folders = () =>
        db
          .select({ id: intake_events.intake_event_id })
          .from(intake_events)
          .where(
            and(
              lt(intake_events.updated_at, cutoff),
              isNull(intake_events.converted_rfp_id),
              or(eq(intake_events.state, "closed_pre_zoho"), inArray(intake_events.review_outcome, ["converted_to_rfp_opportunity", "added_to_rfp"])),
              sql`not exists (select 1 from ${rfp_opportunities} where ${rfp_opportunities.intake_event_id} = ${intake_events.intake_event_id})`,
            ),
          )
          .all()
          .map((r) => r.id)
          .filter((id) => fs.existsSync(path.join(dirs.intake, id)));
      return {
        count: () => folders().length,
        remove: () => {
          const found = folders();
          for (const id of found) fs.rmSync(path.join(dirs.intake, id), { recursive: true, force: true });
          // The notice's page reads these to say its files were cleared, not missing from this copy.
          dirs.cleared.push(...found);
          return found.length;
        },
      };
    }
  }
}

function oldFiles(dir: string, beforeMs: number): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return oldFiles(p, beforeMs);
    return e.isFile() && fs.statSync(p).mtimeMs < beforeMs ? [p] : [];
  });
}

function dirsFor(dataDir = path.join(process.cwd(), "data")) {
  // Intake stages under INTAKE_STAGE_DIR when it is set (lib/intake/intake.ts), else data/intake.
  return { exports: path.join(dataDir, "exports"), intake: process.env.INTAKE_STAGE_DIR || path.join(dataDir, "intake"), cleared: [] as string[] };
}

/** The category a `retention.*` policy path keeps, or null for any other path. */
export function retentionCategory(policyPath: string): Category | null {
  return CATEGORIES.find((c) => `retention.${VALUE_KEY[c]}` === policyPath) ?? null;
}

/**
 * D-255. What the next purge would delete in one category if it kept `days`, counted without
 * removing anything, so the person approving a retention value sees the number first.
 */
export function wouldRemove(db: Db, c: Category, days: number, opts: { now?: Date; dataDir?: string } = {}): number {
  return category(db, c, before(opts.now ?? new Date(), days), dirsFor(opts.dataDir)).count();
}

/** Whether the nightly purge runs on this server at all. */
export const purgeOn = () => process.env.RETENTION !== "off";

/** Runs the purge once. Approved categories remove; pending ones only count. */
export function purge(db: Db, opts: { now?: Date; dataDir?: string } = {}): PurgeReport {
  const now = opts.now ?? new Date();
  const dirs = dirsFor(opts.dataDir);
  const removed: PurgeReport["removed"] = {};
  const waiting: PurgeReport["waiting"] = {};
  for (const c of CATEGORIES) {
    const v = VALUE[c];
    const cat = category(db, c, before(now, v.value), dirs);
    if (v.status === "approved") {
      const n = cat.remove();
      if (n) removed[c] = n;
    } else {
      const n = cat.count();
      if (n) waiting[c] = n;
    }
  }
  const ask = pruneAsk(db, now);
  const report: PurgeReport = { at: iso(now), removed, waiting, ask };
  const prior = state(db);
  putSetting(db, STATE_KEY, { last: report, first_at: prior.first_at ?? report.at }, report.at);
  const anything = Object.keys(removed).length || ask.turns || ask.conversations || ask.calls;
  if (anything)
    recordEvent(db, {
      correlation_id: `retention-${dayInZone(now, teamZone())}`,
      event_type: "retention.purged",
      actor_type: "system",
      actor_id: "retention",
      reason: summary(report),
      metadata: { removed, waiting, ask, ...(dirs.cleared.length ? { intake_cleared: dirs.cleared } : {}) },
    });
  return report;
}

type State = { last?: PurgeReport; first_at?: string; failed_at?: string };

export function state(db: Db): State {
  return (db.select().from(settings).where(eq(settings.key, STATE_KEY)).get()?.value as State | undefined) ?? {};
}

/** A run that threw still counts as tonight's try, so a broken purge retries the next night, not every half hour. */
export function noteFailedPurge(db: Db, now = new Date()): void {
  const value = { ...state(db), failed_at: iso(now) };
  putSetting(db, STATE_KEY, value, iso(now));
}


/** Whether tonight's run is due: past 4 a.m. on the team's clock and nothing run since. */
export function purgeDue(last: string | null | undefined, now = new Date(), zone = teamZone()): boolean {
  const mark = zonedWallToUtc(dayInZone(now, zone), RUN_AT, zone);
  return now >= mark && (!last || new Date(last) < mark);
}

/** The nightly tick: puts one run in the queue when due. Off with RETENTION=off. */
export function maybeQueuePurge(db: Db, now = new Date()): boolean {
  const s = state(db);
  const tried = [s.last?.at, s.failed_at].filter((t): t is string => !!t).sort().at(-1);
  if (!purgeOn() || !purgeDue(tried, now)) return false;
  const open = countOf(db, jobs, and(eq(jobs.kind, RETENTION_KIND), inArray(jobs.status, ["queued", "running"])));
  if (open) return false;
  enqueue(db, { kind: RETENTION_KIND, rfp_id: null, correlation_id: `retention-${dayInZone(now, teamZone())}`, progress_message: "Clearing old records" });
  return true;
}

defineJobKind(RETENTION_KIND, {
  run: async ({ db, job }) => {
    let r: PurgeReport;
    try {
      r = purge(db);
    } catch (err) {
      noteFailedPurge(db);
      throw err;
    }
    const message = summary(r);
    db.update(jobs).set({ status: "succeeded", progress: 1, progress_message: message, result: r, finished_at: iso(new Date()) }).where(eq(jobs.job_id, job.job_id)).run();
  },
});
