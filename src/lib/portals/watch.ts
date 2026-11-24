import { log } from "@/lib/log/logger";
import crypto from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNotNull } from "drizzle-orm";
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
import { backgroundRunFailed, backgroundRunWorked } from "@/lib/shell/background-health";
import { dayInZone, teamZone, zonedWallToUtc } from "@/lib/time/zone";
import { recordEvent } from "@/lib/domain/events";
import { DAY_MS } from "@/lib/time/day";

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
const FIRST_LOOK_BACK_DAYS = 3;
const MAX_LOOK_BACK_DAYS = 7;
/** The daily run goes at or after this time on the team's clock (D-164), before Nikki's morning. */
export const RUN_AT = "06:00";
/**
 * A portal the morning run could not read is read again, alone, on the timer's next ticks: at most
 * this many times a day, at least RETRY_GAP_MS apart, and not after RETRY_UNTIL on the team's clock.
 * One busy minute at a portal then costs half an hour, not a day of its notices.
 */
export const MAX_RETRIES = 4;
const RETRY_GAP_MS = 25 * 60_000;
const RETRY_UNTIL = "18:00";


export function portalSources(): PortalSource[] {
  return [samSource(), canadaBuysSource(), cityRecordSource(), seaoSource()];
}

export const reference = (n: Pick<PortalNotice, "source" | "notice_id">) => `portal:${n.source}:${n.notice_id}`;

export interface SourceRead {
  id: PortalSourceId;
  name: string;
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
  /** A run that reads again only the portals an earlier run today could not read. */
  retry?: boolean;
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

interface RanMetadata {
  added?: string[];
  sources?: SourceRead[];
  retry?: boolean;
}

/**
 * The last run as a person reads it: the last full run with the retries after it laid over, so each
 * portal shows its latest read and the added count covers them all.
 */
export function lastPortalWatch(db: Db): LastWatch | null {
  const runs = db
    .select()
    .from(workflow_events)
    .where(eq(workflow_events.event_type, "portal_watch.ran"))
    .orderBy(desc(workflow_events.sequence))
    .limit(MAX_RETRIES + 2)
    .all();
  const latest = runs[0];
  if (!latest) return null;
  const fold: typeof runs = [];
  for (const e of runs) {
    fold.unshift(e);
    if (!(e.metadata as RanMetadata).retry) break;
  }
  const sources = new Map<PortalSourceId, SourceRead>();
  let added = 0;
  for (const e of fold) {
    const m = e.metadata as RanMetadata;
    added += m.added?.length ?? 0;
    for (const s of m.sources ?? []) sources.set(s.id, s);
  }
  return { at: latest.event_at, actor_type: latest.actor_type === "user" ? "user" : "system", added, sources: [...sources.values()] };
}

/** Whether a person has run the watch. Until then the timer does nothing. */
export function portalWatchStarted(db: Db): boolean {
  return Boolean(db.select({ s: workflow_events.sequence }).from(workflow_events).where(eq(workflow_events.event_type, "portal_watch.ran")).limit(1).get());
}

/**
 * Where the next run starts reading: a day before the last run, or FIRST_LOOK_BACK_DAYS back, never
 * more than a week. For one portal, a day before its own last good read, so mornings it could not
 * be read are read on the next one that works.
 */
export function readSince(db: Db, now: Date, source?: PortalSourceId): Date {
  const cap = now.getTime() - MAX_LOOK_BACK_DAYS * DAY_MS;
  const last = lastPortalWatch(db)?.at;
  // A portal with no good read inside the week, on a watch older than that, reads the whole week.
  const at = source ? (lastGoodRead(db, source, now) ?? (last && Date.parse(firstPortalWatch(db)!) < cap ? new Date(cap + DAY_MS).toISOString() : null)) : last;
  const from = at ? Date.parse(at) - DAY_MS : now.getTime() - FIRST_LOOK_BACK_DAYS * DAY_MS;
  return new Date(Math.max(from, cap));
}

function firstPortalWatch(db: Db): string | null {
  return db.select({ at: workflow_events.event_at }).from(workflow_events).where(eq(workflow_events.event_type, "portal_watch.ran")).orderBy(asc(workflow_events.sequence)).limit(1).get()?.at ?? null;
}

function lastGoodRead(db: Db, source: PortalSourceId, now: Date): string | null {
  const runs = db
    .select({ at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "portal_watch.ran"), gte(workflow_events.event_at, new Date(now.getTime() - MAX_LOOK_BACK_DAYS * DAY_MS).toISOString())))
    .orderBy(desc(workflow_events.sequence))
    .all();
  for (const r of runs) {
    const read = (r.metadata as RanMetadata).sources?.find((s) => s.id === source);
    if (read && !read.error && !read.missing) return r.at;
  }
  return null;
}

/** Today's run mark on the team's clock (D-164). */
function runMark(now: Date, wall = RUN_AT): Date {
  const zone = teamZone();
  return zonedWallToUtc(dayInZone(now, zone), wall, zone);
}

/** Whether the daily run is due: started, past the morning hour, and not yet run since it. */
export function watchDue(db: Db, now: Date): boolean {
  if (!portalWatchStarted(db)) return false;
  const mark = runMark(now);
  if (now < mark) return false;
  const last = lastPortalWatch(db);
  return !last || Date.parse(last.at) < mark.getTime();
}

/**
 * The portals to read again now: those whose latest read today failed, while today has tries left
 * and the last run was at least RETRY_GAP_MS ago. Empty when nothing is owed.
 */
export function retrySources(db: Db, now: Date): PortalSourceId[] {
  const mark = runMark(now);
  if (now < mark || now >= runMark(now, RETRY_UNTIL)) return [];
  const today = db
    .select({ at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "portal_watch.ran"), gte(workflow_events.event_at, mark.toISOString())))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const last = today.at(-1);
  if (!last || now.getTime() - Date.parse(last.at) < RETRY_GAP_MS) return [];
  if (today.filter((r) => (r.metadata as RanMetadata).retry).length >= MAX_RETRIES) return [];
  const failed = new Map<PortalSourceId, boolean>();
  for (const r of today) for (const s of (r.metadata as RanMetadata).sources ?? []) failed.set(s.id, Boolean(s.error) && !s.missing);
  return [...failed].filter(([, f]) => f).map(([id]) => id);
}

/** Read every portal given and say what a run would add. Writes nothing. */
export async function planPortalWatch(db: Db, sources: PortalSource[], now = new Date(), opts: { retry?: boolean } = {}): Promise<WatchPlan> {
  const since = readSince(db, now);
  const reads: SourceRead[] = [];
  const found: Array<{ notice: PortalNotice; match: PortalMatch }> = [];
  for (const s of sources) {
    const missing = s.missing();
    const row: SourceRead = { id: s.id, name: s.name, read: 0, matched: 0, missing, error: null };
    reads.push(row);
    if (missing) continue;
    try {
      const notices = await s.read(readSince(db, now, s.id), now);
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
  return { since: since.toISOString(), retry: Boolean(opts.retry), sources: reads, add, skipped };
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
      metadata: { since: plan.since, sources: plan.sources, skipped: plan.skipped, added: out, ...(plan.retry ? { retry: true } : {}) },
    });
    return out;
  });
  return ids;
}

/** Words for a run, for a toast and the settings row. */
export function watchSummary(sources: SourceRead[], added: number): string {
  const read = sources.reduce((n, s) => n + s.read, 0);
  const failed = sources.filter((s) => s.error).map((s) => s.name);
  return `${added === 0 ? "Nothing new" : `${added} added`} to Intake from ${read.toLocaleString()} notices read${failed.length ? `. ${failed.join(" and ")} could not be read` : ""}.`;
}

let ticking = false;

/**
 * The timer's tick: runs the watch when it's due, or reads again the portals this morning could
 * not, adds what it finds, and starts the arrival read on the new items. One run at a time; a
 * failure is logged and the next tick tries again.
 */
export async function tickPortalWatch(db: Db, gateway: AiGateway, now = new Date(), sources = portalSources()): Promise<string[] | null> {
  if (ticking) return null;
  const due = watchDue(db, now);
  const again = due ? [] : retrySources(db, now);
  if (!due && !again.length) return null;
  ticking = true;
  try {
    const plan = await planPortalWatch(db, due ? sources : sources.filter((s) => again.includes(s.id)), now, { retry: !due });
    const ids = applyPortalWatch(db, plan, { id: PORTAL_WATCH_ACTOR, type: "system" }, now);
    if (ids.length) (await import("@/lib/intake/auto-classify")).classifyInBackground(db, gateway, ids);
    log.info("portals", watchSummary(plan.sources, ids.length), { added: ids.length });
    // D-162. A portal that couldn't be read is a failed morning for that portal, though the others came in.
    const failed = plan.sources.filter((s) => s.error);
    if (failed.length) backgroundRunFailed(db, "portal_watch", failed.map((s) => `${s.name}: ${s.error}`).join("; "), now);
    else backgroundRunWorked(db, "portal_watch", now);
    return ids;
  } catch (err) {
    log.error("portals", "watch failed", { err });
    backgroundRunFailed(db, "portal_watch", err, now);
    return null;
  } finally {
    ticking = false;
  }
}
