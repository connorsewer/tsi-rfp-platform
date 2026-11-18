import { actorKinds, KIND_TYPE, kindOf, pressedProposals, whoActed } from "./actor-kind";
import { and, desc, eq, gte, inArray, like, lt, sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { csvCell } from "@/lib/export/csv";
import { actorName } from "@/lib/shell/people";
import { dayInZone, teamZone, zonedWallToUtc } from "@/lib/time/zone";
import { familyLabel, familyOf } from "./events";
import { shownLabel } from "./undid";
import { peopleNames } from "@/lib/people/roster";
import { DAY_MS } from "@/lib/time/day";

/**
 * The record across every RFP, for a super admin: who did what, when, on which RFP, with
 * the filters an auditor asks for (a person, a kind of event, an RFP, a date range) and the
 * filtered set as CSV or JSON. Read-only like the per-RFP Activity page (rule 7); events that
 * belong to no RFP (sign-ins, settings, backups, policy) are here too, which that page can't show.
 */

export interface OrgActivityFilters {
  /** An actor id: a person's, or a system or agent actor's. */
  actor: string | null;
  /** An event family, the part of the type before the dot ("rfp", "account", "backup"). */
  family: string | null;
  /** An RFP's id, or "none" for events that belong to no RFP. */
  rfp: string | null;
  /** Days on the team's clock, both ends included (YYYY-MM-DD). */
  from: string | null;
  to: string | null;
  /** Only events older than this sequence: the next page. */
  before: number | null;
}

export interface OrgActivityRow {
  sequence: number;
  event_at: string;
  event_type: string;
  label: string;
  family: string;
  actor_type: string;
  actor_id: string;
  /** A person's name; a system or agent actor shows its id; Signet's proposal under a person's id says Signet (D-447). */
  who: string;
  /** "started by <name>" under the event, when a person's press started Signet's work (D-447). */
  sub: string | null;
  rfp_id: string | null;
  rfp_name: string | null;
  previous_state: string | null;
  new_state: string | null;
  reason: string | null;
  via: string | null;
  correlation_id: string;
  related_object_type: string | null;
  related_object_id: string | null;
}

export interface OrgActivityView {
  filters: OrgActivityFilters;
  rows: OrgActivityRow[];
  /** Whether older events match past this page. */
  more: boolean;
  /** Every event that matches, all pages. */
  matching: number;
  options: { actors: { id: string; name: string }[]; families: { id: string; name: string }[]; rfps: { id: string; name: string }[] };
}

export const PAGE = 200;
/** An export is the filtered set, up to this many events; narrow the dates for more. */
export const EXPORT_CAP = 50_000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_.:@-]{1,120}$/;

/** Filters from a page's query or an export's, anything malformed dropped rather than trusted. */
export function filtersFrom(search: URLSearchParams | Record<string, string | string[] | undefined>): OrgActivityFilters {
  const get = (k: string): string | null => {
    const v = search instanceof URLSearchParams ? search.get(k) : search[k];
    const s = Array.isArray(v) ? v[0] : v;
    // "any" is what a cleared pick-list sends.
    return typeof s === "string" && s.trim() && s.trim() !== "any" ? s.trim() : null;
  };
  const id = (k: string) => {
    const v = get(k);
    return v && ID.test(v) ? v : null;
  };
  const day = (k: string) => {
    const v = get(k);
    return v && DAY.test(v) ? v : null;
  };
  const before = Number(get("before"));
  return { actor: id("actor"), family: id("family"), rfp: id("rfp"), from: day("from"), to: day("to"), before: Number.isInteger(before) && before > 0 ? before : null };
}

/** The filters as a query string, for links that keep them (an empty filter left out). */
export function queryOf(f: Partial<OrgActivityFilters>): string {
  const q = new URLSearchParams();
  for (const k of ["actor", "family", "rfp", "from", "to", "before"] as const) {
    const v = f[k];
    if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

function where(f: OrgActivityFilters, zone: string): SQL | undefined {
  const next = (d: string) => dayInZone(new Date(zonedWallToUtc(d, "12:00", zone).getTime() + DAY_MS), zone);
  return and(
    f.actor ? eq(workflow_events.actor_id, f.actor) : undefined,
    f.family ? like(workflow_events.event_type, `${f.family.replace(/[%_]/g, "")}.%`) : undefined,
    f.rfp === "none" ? sql`${workflow_events.rfp_id} is null` : f.rfp ? eq(workflow_events.rfp_id, f.rfp) : undefined,
    f.from ? gte(workflow_events.event_at, zonedWallToUtc(f.from, "00:00", zone).toISOString()) : undefined,
    f.to ? lt(workflow_events.event_at, zonedWallToUtc(next(f.to), "00:00", zone).toISOString()) : undefined,
  );
}

function rowsOf(db: Db, events: Array<typeof workflow_events.$inferSelect>): OrgActivityRow[] {
  const roster = peopleNames(db);
  const persons = actorKinds(db);
  const pressed = pressedProposals(db, events, persons);
  const ids = [...new Set(events.map((e) => e.rfp_id).filter((x): x is string => !!x))];
  const names = new Map(ids.length ? db.select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, ids)).all().map((r) => [r.id, r.name] as const) : []);
  return events.map((e) => {
    const meta = (e.metadata ?? {}) as Record<string, unknown>;
    const w = whoActed(e, persons, pressed, roster);
    return {
      sequence: e.sequence,
      event_at: e.event_at,
      event_type: e.event_type,
      label: w.line ?? shownLabel(e),
      family: familyOf(e.event_type),
      actor_type: KIND_TYPE[w.kind],
      actor_id: e.actor_id,
      who: w.person ?? (w.kind !== kindOf(e.actor_id, persons) ? "Signet" : e.actor_id),
      sub: w.sub,
      rfp_id: e.rfp_id,
      rfp_name: e.rfp_id ? (names.get(e.rfp_id) ?? null) : null,
      previous_state: e.previous_state,
      new_state: e.new_state,
      reason: e.reason,
      via: typeof meta.via === "string" ? meta.via : null,
      correlation_id: e.correlation_id,
      related_object_type: e.related_object_type,
      related_object_id: e.related_object_id,
    };
  });
}

/** One page of the record, newest first, with what the filters can pick from. */
export function orgActivity(db: Db, filters: OrgActivityFilters, zone = teamZone()): OrgActivityView {
  const w = where(filters, zone);
  const page = db
    .select()
    .from(workflow_events)
    .where(and(w, filters.before ? lt(workflow_events.sequence, filters.before) : undefined))
    .orderBy(desc(workflow_events.sequence))
    .limit(PAGE + 1)
    .all();
  const matching = db.select({ n: sql<number>`count(*)` }).from(workflow_events).where(w).get()?.n ?? 0;
  const roster = peopleNames(db);
  const persons = actorKinds(db);
  const actors = db
    .selectDistinct({ id: workflow_events.actor_id, type: workflow_events.actor_type })
    .from(workflow_events)
    .all()
    .map((a) => ({ id: a.id, name: kindOf(a.id, persons) === "person" ? actorName(a.id, roster) : a.id }));
  const byId = new Map(actors.map((a) => [a.id, a] as const));
  const families = db
    .selectDistinct({ type: workflow_events.event_type })
    .from(workflow_events)
    .all()
    .map((t) => familyOf(t.type));
  const rfps = db.select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name }).from(rfp_opportunities).orderBy(rfp_opportunities.rfp_name).all();
  return {
    filters,
    rows: rowsOf(db, page.slice(0, PAGE)),
    more: page.length > PAGE,
    matching,
    options: {
      actors: [...byId.values()].sort((a, b) => a.name.localeCompare(b.name)),
      families: [...new Set(families)].map((id) => ({ id, name: familyLabel(id) })).sort((a, b) => a.name.localeCompare(b.name)),
      rfps,
    },
  };
}

/** Every event the filters match, oldest first, up to the cap. `capped` says the cap cut it short. */
export function orgActivityExport(db: Db, filters: OrgActivityFilters, zone = teamZone()): { rows: OrgActivityRow[]; capped: boolean } {
  const events = db
    .select()
    .from(workflow_events)
    .where(where({ ...filters, before: null }, zone))
    .orderBy(workflow_events.sequence)
    .limit(EXPORT_CAP + 1)
    .all();
  return { rows: rowsOf(db, events.slice(0, EXPORT_CAP)), capped: events.length > EXPORT_CAP };
}

const EXPORT_COLUMNS = [
  "sequence",
  "event_at",
  "event_type",
  "label",
  "actor_type",
  "actor_id",
  "who",
  "rfp_id",
  "rfp_name",
  "previous_state",
  "new_state",
  "reason",
  "via",
  "correlation_id",
  "related_object_type",
  "related_object_id",
] as const satisfies readonly (keyof OrgActivityRow)[];

export function toCsv(rows: readonly OrgActivityRow[]): string {
  return [EXPORT_COLUMNS.join(","), ...rows.map((r) => EXPORT_COLUMNS.map((c) => csvCell(r[c])).join(","))].join("\n");
}
