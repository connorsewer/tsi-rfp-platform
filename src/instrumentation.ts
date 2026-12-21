import type { Instrumentation } from "next";
import { log } from "@/lib/log/logger";
import { secretsKeyProblem } from "@/lib/shell/secrets";

/**
 * Next calls this once when the server starts. Start the background queue's worker
 * (src/lib/chain/queue.ts). It first closes the runs the previous process left open and puts the
 * interrupted ones it can resume back in line. RECOVER_JOBS=off leaves every row from before this
 * start alone; the worker then starts with the first new run. Then schedule the weekly library
 * sweep (D-101), start the agent routines tick (D-103), the hourly email reminders (D-142),
 * the CRM sync (D-136), the morning portal watch (D-143) and the nightly backup (D-165).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // A short SECRETS_KEY refuses the start; Railway's healthcheck keeps the running deploy.
  const keyProblem = secretsKeyProblem();
  if (keyProblem) {
    log.error("secrets", keyProblem);
    throw new Error(keyProblem);
  }
  const [{ getDb }, { maybeSweep, liveRefine }] = await Promise.all([import("@/lib/domain/db"), import("@/lib/retrieve/sweep")]);
  // D-226 step 6: the weekly sweep reads what the library took from RFPs for contradictions, with Jev.
  scheduleSweep(async () => maybeSweep(getDb(), Date.now(), await liveRefine()), getDb);
  if (process.env.RECOVER_JOBS !== "off") {
    const bootAt = new Date();
    const [{ gateway }, { startWorker }] = await Promise.all([import("@/lib/ai-gateway/index"), import("@/lib/chain/kinds")]);
    try {
      const r = startWorker(getDb(), gateway, { recover: true, bootAt });
      if (r.closed || r.resumed.length) log.info("queue", "recovered at start", { closed: r.closed, resumed: r.resumed.length });
    } catch (err) {
      log.error("queue", "worker did not start", { err });
    }
  }
  // The answers' fact links are kept on every write; this check, at start and every fifteen
  // minutes, records a failure naming any it had to bring up to date. FACT_LINKS_CHECK=off stops it.
  if (process.env.FACT_LINKS_CHECK !== "off") {
    const [{ checkFactLinks }, { bringReadsUpToRules }] = await Promise.all([import("@/lib/library/fact-links"), import("@/lib/library/facts-refilter")]);
    // D-551: stored facts reads made under older rules are filtered again first, with their links, so the check finds nothing to fix.
    try {
      bringReadsUpToRules(getDb());
    } catch (err) {
      log.error("facts_check", "stored reads were not brought up to the facts rules", { err });
    }
    every("fact-links", 0, 15 * 60_000, () => checkFactLinks(getDb()));
  }
  // D-103: agent routines tick once a minute, and only while AGENT_ACCESS is on.
  if (process.env.AGENT_ROUTINES !== "off") (await import("@/lib/agent/ticker")).startAgentTicker(getDb);
  // D-136: the CRM sync, every five minutes once a person has run the first one.
  if (process.env.CRM_SYNC !== "off") void scheduleCrmSync(getDb);
  // D-143: the portal watch, each morning once a person has run the first one. Checks every half
  // hour and runs once a day, after 6 a.m. on the team's clock (D-164). Imported here, inside the
  // Node-only branch, so the edge build never traces the database.
  if (process.env.PORTAL_WATCH !== "off") {
    const [{ tickPortalWatch }, { gateway }] = await Promise.all([import("@/lib/portals/watch"), import("@/lib/ai-gateway/index")]);
    every("portals", 60_000, 30 * 60_000, () => tickPortalWatch(getDb(), gateway));
  }
  // D-142: once an hour, a reminder for each emailed link now past due. Nothing runs while email is off.
  scheduleEmailReminders(getDb);
  // D-165: the nightly backup to the storage bucket. Checks every half hour, runs once after 3 a.m.
  // on the team's clock. Off until the bucket's variables are set; BACKUP=off stops it. Imported
  // here, inside the Node-only branch, so the edge build never traces better-sqlite3.
  scheduleBackup(await import("@/lib/backup/backup"), getDb);
  // The nightly retention purge, queued after 4 a.m. on the team's clock. Imported here,
  // inside the Node-only branch, so the edge build never traces better-sqlite3.
  scheduleRetention(await import("@/lib/retention/purge"), getDb);
  // The Library Inbox's matches are kept in the database; work out the ones it lacks in the background, so the first
  // pages after a deploy read them instead of working out every candidate inside a request.
  setTimeout(() => {
    void import("@/lib/library/inbox")
      .then(({ warmInboxMatches }) => warmInboxMatches(getDb()))
      .then((n) => n && log.info("library", "inbox matches worked out at start", { items: n }))
      .catch((err) => log.error("library", "inbox matches warm-up failed", { err }));
  }, 2_000).unref();
  // D-386: a program the app starts that the image lacks fails only when someone uses that feature, so say it at start.
  setTimeout(() => {
    void import("@/lib/shell/outside-programs").then(({ missingPrograms }) => {
      const missing = missingPrograms();
      if (missing.length) log.error("programs", "programs the app starts are missing from this machine", { missing });
    });
  }, 5_000).unref();
}

/**
 * Runs `tick` once after `firstMs`, then every `everyMs`, without holding the process open. A tick
 * that throws or rejects is logged under `area` instead of becoming an unhandled rejection.
 */
function every(area: string, firstMs: number, everyMs: number, tick: () => unknown) {
  const run = () => void Promise.resolve().then(tick).catch((err) => log.error(area, "background tick failed", { err }));
  setTimeout(run, firstMs).unref();
  setInterval(run, everyMs).unref();
}

function scheduleBackup({ backupOn, maybeBackup }: typeof import("@/lib/backup/backup"), getDb: () => import("@/lib/domain/db").Db) {
  const tick = async () => {
    if (!backupOn()) return;
    const { backgroundRunFailed, backgroundRunWorked } = await import("@/lib/shell/background-health");
    try {
      const r = await maybeBackup(getDb());
      if (r) backgroundRunWorked(getDb(), "backup");
    } catch (err) {
      log.error("backup", "nightly backup failed", { err });
      backgroundRunFailed(getDb(), "backup", err);
    }
  };
  every("backup", 120_000, 30 * 60_000, tick);
}

/** Checks every half hour; the purge itself runs as a queue job once a night. */
function scheduleRetention({ maybeQueuePurge }: typeof import("@/lib/retention/purge"), getDb: () => import("@/lib/domain/db").Db) {
  const tick = () => {
    try {
      maybeQueuePurge(getDb());
    } catch (err) {
      log.error("retention", "could not queue the purge", { err });
    }
  };
  every("retention", 180_000, 30 * 60_000, tick);
}

/** D-142. Reminds a person once when a link the app emailed them is overdue and still open. */
function scheduleEmailReminders(getDb: () => import("@/lib/domain/db").Db) {
  const tick = async () => {
    const { backgroundRunFailed, backgroundRunWorked } = await import("@/lib/shell/background-health");
    try {
      const { sendReminders } = await import("@/lib/email/send");
      const n = await sendReminders(getDb());
      if (n) log.info("email", "reminders sent", { sent: n });
      backgroundRunWorked(getDb(), "email_reminders");
    } catch (err) {
      log.error("email", "reminders failed", { err });
      backgroundRunFailed(getDb(), "email_reminders", err);
    }
  };
  every("email", 60_000, 3_600_000, tick);
}

/** D-136. Reads the CRM every five minutes; each run writes only when the CRM changed something. */
async function scheduleCrmSync(getDb: () => import("@/lib/domain/db").Db) {
  const [{ crm }, { autoCrmSync, SYNC_EVERY_MS }, { backgroundRunFailed, backgroundRunWorked }] = await Promise.all([import("@/lib/crm/zoho"), import("@/lib/crm/sync"), import("@/lib/shell/background-health")]);
  if (!crm().configured()) return;
  const tick = async () => {
    const r = await autoCrmSync(getDb(), crm());
    if (r && !r.ok) log.error("crm", "sync failed", { reason: r.message });
    // D-162. A run that didn't start (not set up, already running) says nothing either way.
    if (r?.ok) backgroundRunWorked(getDb(), "crm_sync");
    else if (r) backgroundRunFailed(getDb(), "crm_sync", r.message);
  };
  every("crm", 30_000, SYNC_EVERY_MS, tick);
}

/** D-101. The weekly library sweep: checked at boot and every six hours, run when a week has passed. */
function scheduleSweep(maybeSweep: () => Promise<import("@/lib/retrieve/sweep").SweepReport | null>, getDb: () => import("@/lib/domain/db").Db) {
  if (process.env.LIBRARY_SWEEP === "off") return;
  const worked = async () => (await import("@/lib/shell/background-health")).backgroundRunWorked(getDb(), "library_sweep");
  const failed = async (err: unknown) => (await import("@/lib/shell/background-health")).backgroundRunFailed(getDb(), "library_sweep", err);
  const tick = async () => {
    try {
      const r = await maybeSweep();
      if (r) await worked();
      if (r) log.info("sweep", "weekly sweep ran", { fixed: r.fixed.word_index + r.fixed.vectors + r.fixed.fact_links, facts_due: r.facts.due, facts_proposed: r.facts.proposed, repeated_edits: r.edits?.proposals ?? 0 });
      // Once a week with the sweep: walk the event chain, and put its head in the log.
      if (r) {
        const { checkChain } = await import("@/lib/domain/event-chain");
        const { backgroundRunFailed, backgroundRunWorked } = await import("@/lib/shell/background-health");
        checkChain(
          getDb(),
          { worked: () => backgroundRunWorked(getDb(), "event_chain"), failed: (problem) => backgroundRunFailed(getDb(), "event_chain", problem) },
          { verified: (fields) => log.info("events", "chain verified", fields), broken: (fields) => log.error("events", "chain broken", fields) },
        );
      }
    } catch (err) {
      log.error("sweep", "weekly sweep failed", { err });
      await failed(err).catch(() => {});
    }
  };
  every("sweep", 5_000, 6 * 3_600_000, tick);
}

/**
 * Every error a page, route or action throws on the server, as one log line carrying the
 * same reference the error page shows ("Reference 1234567"), so a person can quote it and whoever
 * reads the log finds the line. Path only, never the query string or headers.
 */
export const onRequestError: Instrumentation.onRequestError = (err, request, context) => {
  const digest = (err as { digest?: string } | null)?.digest;
  log.error("request", "unhandled error", { ref: digest ?? null, method: request.method, path: request.path.split("?")[0], route: context.routePath, kind: context.routeType, err });
};
