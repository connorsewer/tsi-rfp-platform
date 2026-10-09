import { log } from "@/lib/log/logger";
import crypto from "node:crypto";
import { desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { intake_events, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { createIntakeEvent } from "@/lib/intake/intake";
import { loadFitHistory } from "@/lib/radar/history";
import { sameIssuer } from "@/lib/rfp/zoho-import";
import { matchNotice } from "./match";
import { noticeNotes, packageFor } from "./package";
import { canadaBuysSource } from "./sources/canadabuys";
import { cityRecordSource } from "./sources/nyc";
import { samSource } from "./sources/sam";
import { seaoSource } from "./sources/seao";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { PortalMatch, PortalNotice, PortalPackage, PortalSource, PortalSourceId } from "./types";
import { recordBackgroundRun } from "@/lib/shell/background-health";
import { dayInZone, teamZone, zonedWallToUtc } from "@/lib/time/zone";
import { recordEvent } from "@/lib/domain/events";

/**
 * D-143. The portal watch: once a day, read each public portal, keep the notices that match a
 * saved search, and add the new ones to Intake with their package. The arrival read then runs on
 * them like on any mail (I-01). Nothing is pursued, answered or sent: a person decides each item.
 *
 * Like the CRM sync (D-136), a person starts it: the first run is theirs, from Settings › System,
 * after seeing what it would add. From then on it runs each morning on its own. PORTAL_WATCH=off
 * stops the timer; the button still works.
 */

export const PORTAL_WATCH_ACTOR = "portals.watch";
/** At most this many new items a run, the surest first: Intake stays a queue a person can clear. */
export const MAX_PER_RUN = 25;
/** The first run looks back this far; later runs read from the last run, a day of overlap included. */
export const FIRST_LOOK_BACK_DAYS = 3;
export const MAX_LOOK_BACK_DAYS = 7;
/** The daily run goes at or after this time on the team's clock (D-164), before Nikki's morning. */
export const RUN_AT = "06:00";

const DAY = 86_400_000;

export function portalSources(): PortalSource[] {
  return [samSource(), canadaBuysSource(), cityRecordSource(), seaoSource()];
}

export const reference = (n: Pick<PortalNotice, "source" | "notice_id">) => `portal:${n.source}:${n.notice_id}`;

export interface SourceRead {
  id: PortalSourceId;
  name: string;
  /** Notices read from the portal in the window. */
  read: number;
  /** Of those, how many matched a saved search. */
  matched: number;
  /** Not read: what it's missing ("Needs a SAM.gov API key"). */
  missing: string | null;
  error: string | null;
}

export interface WatchCandidate {
  notice: PortalNotice;
  match: PortalMatch;
  package: PortalPackage;
}

export interface WatchPlan {
  since: string;
  sources: SourceRead[];
  /** New notices to add, surest first, at most MAX_PER_RUN. */
  add: WatchCandidate[];
  /** Matched but left out, with how many for each reason. */
  skipped: { already_in_intake: number; already_an_rfp: number; closed: number; over_cap: number };
}

export interface LastWatch {
  at: string;
  actor_type: "user" | "system";
  added: number;
  sources: SourceRead[];
}

/** The last run, from its event. */
export function lastPortalWatch(db: Db): LastWatch | null {
  const e = db.select().from(workflow_events).where(eq(workflow_events.event_type, "portal_watch.ran")).orderBy(desc(workflow_events.sequence)).limit(1).get();
  if (!e) return null;
  const m = e.metadata as { added?: string[]; sources?: SourceRead[] };
  return { at: e.event_at, actor_type: e.actor_type === "user" ? "user" : "system", added: m.added?.length ?? 0, sources: m.sources ?? [] };
}

/** Whether a person has run the watch. Until then the timer does nothing. */
export function portalWatchStarted(db: Db): boolean {
  return Boolean(db.select({ s: workflow_events.sequence }).from(workflow_events).where(eq(workflow_events.event_type, "portal_watch.ran")).limit(1).get());
}

/** Where the next run starts reading: a day before the last run, or FIRST_LOOK_BACK_DAYS back, never more than a week. */
export function readSince(db: Db, now: Date): Date {
  const last = lastPortalWatch(db);
  const from = last ? Date.parse(last.at) - DAY : now.getTime() - FIRST_LOOK_BACK_DAYS * DAY;
  return new Date(Math.max(from, now.getTime() - MAX_LOOK_BACK_DAYS * DAY));
}

/** Whether the daily run is due: started, past the morning hour, and not yet run since it. */
export function watchDue(db: Db, now: Date): boolean {
  if (!portalWatchStarted(db)) return false;
  const zone = teamZone();
  const mark = zonedWallToUtc(dayInZone(now, zone), RUN_AT, zone);
  if (now < mark) return false;
  const last = lastPortalWatch(db);
  return !last || Date.parse(last.at) < mark.getTime();
}

/** Read every portal and say what a run would add. Writes nothing. */
export async function planPortalWatch(db: Db, sources: PortalSource[], now = new Date()): Promise<WatchPlan> {
  const since = readSince(db, now);
  const reads: SourceRead[] = [];
  const found: Array<{ notice: PortalNotice; match: PortalMatch }> = [];
  for (const s of sources) {
    const missing = s.missing();
    const row: SourceRead = { id: s.id, name: s.name, read: 0, matched: 0, missing, error: null };
    reads.push(row);
    if (missing) continue;
    try {
      const notices = await s.read(since, now);
      row.read = notices.length;
      for (const notice of notices) {
        const match = matchNotice(notice);
        if (match) found.push({ notice, match });
      }
      row.matched = found.filter((f) => f.notice.source === s.id).length;
    } catch (err) {
      row.error = err instanceof Error ? err.message : String(err);
    }
  }

  const skipped = { already_in_intake: 0, already_an_rfp: 0, closed: 0, over_cap: 0 };
  const refs = found.map((f) => reference(f.notice));
  const known = new Set(
    refs.length
      ? db.select({ r: intake_events.raw_message_reference }).from(intake_events).where(inArray(intake_events.raw_message_reference, refs)).all().map((x) => x.r)
      : [],
  );
  const rfps = db.select({ n: rfp_opportunities.solicitation_number, issuer: rfp_opportunities.issuer_name }).from(rfp_opportunities).where(isNotNull(rfp_opportunities.solicitation_number)).all();
  const numberKey = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const seen = new Set<string>();
  const fresh: typeof found = [];
  for (const f of found) {
    const ref = reference(f.notice);
    const num = numberKey(f.notice.solicitation_number);
    if (known.has(ref) || seen.has(ref) || (num && seen.has(`n:${num}`))) {
      skipped.already_in_intake++;
      continue;
    }
    if (f.notice.due && Date.parse(f.notice.due) < now.getTime()) {
      skipped.closed++;
      continue;
    }
    if (num.length >= 4 && rfps.some((r) => numberKey(r.n) === num && sameIssuer(r.issuer, f.notice.buyer))) {
      skipped.already_an_rfp++;
      continue;
    }
    seen.add(ref);
    if (num) seen.add(`n:${num}`);
    fresh.push(f);
  }
  fresh.sort((a, b) => b.match.score - a.match.score || b.notice.posted.localeCompare(a.notice.posted));
  skipped.over_cap = Math.max(0, fresh.length - MAX_PER_RUN);

  const history = loadFitHistory(db);
  const add = fresh.slice(0, MAX_PER_RUN).map((f) => ({ ...f, package: packageFor(f.notice, f.match, history, now) }));
  return { since: since.toISOString(), sources: reads, add, skipped };
}

/** Add the plan's notices to Intake and record the run. Returns the new intake item ids. */
export function applyPortalWatch(db: Db, plan: WatchPlan, actor: { id: string; type: "user" | "system" }, now = new Date()): string[] {
  const correlation_id = `portal-watch-${crypto.randomUUID()}`;
  const ids = db.transaction(() => {
    const out: string[] = [];
    for (const c of plan.add) {
      const ref = reference(c.notice);
      // Another run may have added it since the plan was read.
      if (db.select({ id: intake_events.intake_event_id }).from(intake_events).where(eq(intake_events.raw_message_reference, ref)).get()) continue;
      const row = createIntakeEvent(db, {
        source_channel: "portal_notification",
        source_name: "Portal watch",
        sender: { name: c.notice.buyer, email: c.notice.contact?.email ?? null },
        subject: c.notice.title,
        raw_message_reference: ref,
        portal: { name: c.package.source_name, url: c.notice.url },
        notes: noticeNotes(c.notice, c.package),
        received_datetime: now.toISOString(),
        actor_id: actor.type === "user" ? actor.id : PORTAL_WATCH_ACTOR,
        actor_type: actor.type,
        correlation_id,
        portal_package: c.package,
      });
      out.push(row.intake_event_id);
    }
    recordEvent(db, {
      correlation_id,
      event_type: "portal_watch.ran",
      actor_type: actor.type,
      actor_id: actor.type === "user" ? actor.id : PORTAL_WATCH_ACTOR,
      event_at: now.toISOString(),
      reason: `${out.length} added to Intake`,
      metadata: { since: plan.since, sources: plan.sources, skipped: plan.skipped, added: out },
    });
    return out;
  });
  return ids;
}

/** Words for a run, for a toast and the settings row. */
export function watchSummary(sources: SourceRead[], added: number): string {
  const read = sources.reduce((n, s) => n + s.read, 0);
  const failed = sources.filter((s) => s.error).map((s) => s.name);
  return `${added === 0 ? "Nothing new" : `${added} added`} to Intake from ${read.toLocaleString()} notices read${failed.length ? `. ${failed.join(" and ")} couldn't be read` : ""}.`;
}

let ticking = false;

/**
 * The timer's tick: runs the watch when it's due, adds what it finds, and starts the arrival read
 * on the new items. One run at a time; a failure is logged and the next tick tries again.
 */
export async function tickPortalWatch(db: Db, gateway: AiGateway, now = new Date(), sources = portalSources()): Promise<string[] | null> {
  if (ticking || !watchDue(db, now)) return null;
  ticking = true;
  try {
    const plan = await planPortalWatch(db, sources, now);
    const ids = applyPortalWatch(db, plan, { id: PORTAL_WATCH_ACTOR, type: "system" }, now);
    if (ids.length) (await import("@/lib/intake/auto-classify")).classifyInBackground(db, gateway, ids);
    log.info("portals", watchSummary(plan.sources, ids.length), { added: ids.length });
    // D-162. A portal that couldn't be read is a failed morning for that portal, though the others came in.
    const failed = plan.sources.filter((s) => s.error);
    recordBackgroundRun(db, "portal_watch", failed.length === 0, failed.length ? failed.map((s) => `${s.name}: ${s.error}`).join("; ") : null, now);
    return ids;
  } catch (err) {
    log.error("portals", "watch failed", { err });
    recordBackgroundRun(db, "portal_watch", false, err, now);
    return null;
  } finally {
    ticking = false;
  }
}
