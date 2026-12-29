import { and, asc, inArray, ne, sql } from "drizzle-orm";
import { typeByRule } from "@/lib/domain/actor-kind";
import type { Db } from "@/lib/domain/db";
import { requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { withoutReversed } from "@/lib/actions/reverse";
import { notPractice } from "@/lib/tour/practice-scope";
import { rawClient } from "@/lib/retrieve/fts";
import { sameKey } from "./requirements";
import { OWNER_CLEARED } from "./gate-mark";

/**
 * What people settled in Triage on other RFPs, by the requirement's words, so a new read starts where
 * they left off. A person's kind for the same words is the kind a new row takes; the same words a person
 * made a gate, or recorded as one, go to the gate model; the same words a person recorded Not a gate
 * (or took off) are not suggested as a gate again. The row says whose call it carries.
 *
 * Practice RFPs teach nothing (D-132). This RFP's own edits are kept by the re-read already. Where
 * people settled the same words differently, the latest call wins. A change Undo took back counts as
 * never made.
 */

export interface Learned {
  rfp_id: string;
  rfp_name: string;
  by: string;
  at: string;
}

export interface LearnedKind extends Learned {
  kind: string;
  heading_level: number | null;
}

export interface LearnedGate extends Learned {
  /** True: a person made it a gate or recorded a disposition on it. False: Not a gate, or taken off. */
  gate: boolean;
  /** made: Make a gate; recorded: a disposition other than Not a gate; not: Not a gate; off: taken off the gates. */
  how: "made" | "recorded" | "not" | "off";
}

export interface Lessons {
  kinds: Map<string, LearnedKind>;
  gates: Map<string, LearnedGate>;
}

type EventType = (typeof workflow_events.$inferSelect)["event_type"];

const GATE_EVENTS: EventType[] = ["requirement_gate.added", "requirement_gate.removed", "requirement_gate.disposition_recorded"];

type Ev = { event_id: string; rfp_id: string | null; type: string; id: string | null; by: string; actor_type: string; at: string; new_state: string | null; reason: string | null; metadata: Record<string, unknown> };

function events(db: Db, rfp_id: string, types: EventType[]): Ev[] {
  return db
    .select({
      event_id: workflow_events.event_id,
      rfp_id: workflow_events.rfp_id,
      type: workflow_events.event_type,
      id: workflow_events.related_object_id,
      by: workflow_events.actor_id,
      actor_type: typeByRule(),
      at: workflow_events.event_at,
      new_state: workflow_events.new_state,
      reason: workflow_events.reason,
      metadata: workflow_events.metadata,
    })
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, types), ne(workflow_events.rfp_id, rfp_id), notPractice(workflow_events.rfp_id)))
    .orderBy(asc(workflow_events.sequence))
    .all()
    .map((e) => ({ ...e, metadata: (e.metadata ?? {}) as Record<string, unknown> }));
}

/**
 * events() with only the metadata lessonsFor reads, since an edit's before and a join's rows can run to pages: of
 * the edits, only kind edits and every Undo, so a kind edit Undo took back still counts as never made.
 */
function lessonEvents(db: Db, rfp_id: string, types: EventType[]): Ev[] {
  const m = workflow_events.metadata;
  const edits = types.includes("requirement.edited");
  return db
    .select({
      event_id: workflow_events.event_id,
      rfp_id: workflow_events.rfp_id,
      type: workflow_events.event_type,
      id: workflow_events.related_object_id,
      by: workflow_events.actor_id,
      actor_type: typeByRule(),
      at: workflow_events.event_at,
      new_state: workflow_events.new_state,
      reason: workflow_events.reason,
      reverses: sql<string | null>`json_extract(${m}, '$.reverses')`,
      changed: sql<string | null>`CASE WHEN json_type(${m}, '$.changed') = 'array' THEN json_extract(${m}, '$.changed') END`,
      after_kind: sql<string | null>`json_extract(${m}, '$.after.kind')`,
      after_text: sql<string | null>`json_extract(${m}, '$.after.requirement_text')`,
      after_level: sql<number | null>`json_extract(${m}, '$.after.heading_level')`,
      via_gate: sql<string | null>`json_extract(${m}, '$.via_gate')`,
      requirement_id: sql<string | null>`json_extract(${m}, '$.requirement_id')`,
    })
    .from(workflow_events)
    .where(
      and(
        inArray(workflow_events.event_type, types),
        ne(workflow_events.rfp_id, rfp_id),
        notPractice(workflow_events.rfp_id),
        edits ? sql`(json_extract(${m}, '$.reverses') IS NOT NULL OR EXISTS (SELECT 1 FROM json_each(${m}, '$.changed') WHERE value = 'kind'))` : undefined,
      ),
    )
    .orderBy(asc(workflow_events.sequence))
    .all()
    .map(({ reverses, changed, after_kind, after_text, after_level, via_gate, requirement_id, ...e }) => {
      const metadata: Record<string, unknown> = {};
      if (reverses != null) metadata.reverses = reverses;
      if (changed != null) metadata.changed = JSON.parse(changed);
      if (after_kind != null || after_text != null || after_level != null) metadata.after = { kind: after_kind ?? undefined, requirement_text: after_text ?? undefined, heading_level: after_level ?? undefined };
      if (via_gate != null) metadata.via_gate = via_gate;
      if (requirement_id != null) metadata.requirement_id = requirement_id;
      return { ...e, metadata };
    });
}

/** What people settled on every other RFP that isn't a practice one. */
export function lessonsFor(db: Db, rfp_id: string): Lessons {
  const kinds = new Map<string, LearnedKind>();
  const gates = new Map<string, LearnedGate>();
  const edits = withoutReversed(lessonEvents(db, rfp_id, ["requirement.edited"]));
  const gateEvents = withoutReversed(lessonEvents(db, rfp_id, GATE_EVENTS));
  const rfpIds = [...new Set([...edits, ...gateEvents].map((e) => e.rfp_id).filter((x): x is string => !!x))];
  if (!rfpIds.length) return { kinds, gates };
  const names = new Map(
    db
      .select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name })
      .from(rfp_opportunities)
      .where(inArray(rfp_opportunities.rfp_id, rfpIds))
      .all()
      .map((r) => [r.id, r.name] as const),
  );
  const from = (e: Ev): Learned | null => {
    const name = e.rfp_id ? names.get(e.rfp_id) : undefined;
    return e.rfp_id && name && e.actor_type === "user" && e.by ? { rfp_id: e.rfp_id, rfp_name: name, by: e.by, at: e.at } : null;
  };

  for (const e of edits) {
    const changed = Array.isArray(e.metadata.changed) ? (e.metadata.changed as unknown[]) : [];
    const after = (e.metadata.after ?? {}) as { requirement_text?: unknown; kind?: unknown; heading_level?: unknown };
    const who = from(e);
    if (!who || !changed.includes("kind") || typeof after.kind !== "string" || typeof after.requirement_text !== "string") continue;
    const key = sameKey(after.requirement_text);
    if (key) kinds.set(key, { ...who, kind: after.kind, heading_level: typeof after.heading_level === "number" ? after.heading_level : null });
  }

  // A gate's row, from its event or from the gate itself: a disposition event names only the gate.
  const gateIds = [...new Set(gateEvents.map((e) => e.id).filter((x): x is string => !!x))];
  const rowOfGate = new Map(
    gateIds.length
      ? db
          .select({ gate: requirement_gates.gate_id, row: requirement_gates.requirement_id })
          .from(requirement_gates)
          .where(inArray(requirement_gates.gate_id, gateIds))
          .all()
          .map((g) => [g.gate, g.row] as const)
      : [],
  );
  for (const e of gateEvents) if (e.id && typeof e.metadata.requirement_id === "string" && !rowOfGate.has(e.id)) rowOfGate.set(e.id, e.metadata.requirement_id);
  const rowIds = [...new Set(rowOfGate.values())];
  const textOf = new Map(
    rowIds.length
      ? db
          .select({ id: requirements.requirement_id, text: requirements.requirement_text })
          .from(requirements)
          .where(inArray(requirements.requirement_id, rowIds))
          .all()
          .map((r) => [r.id, r.text] as const)
      : [],
  );
  for (const e of gateEvents) {
    const who = from(e);
    const row = e.id ? rowOfGate.get(e.id) : undefined;
    const text = row ? textOf.get(row) : undefined;
    if (!who || !text) continue;
    let how: LearnedGate["how"];
    if (e.type === "requirement_gate.added") {
      // Routing an instruction to someone makes a gate on the way (D-209); that says who answers it, not that it is one.
      if (e.metadata.via_gate === "owner") continue;
      how = "made";
    } else if (e.type === "requirement_gate.removed") {
      // Clearing the owner takes the routing's gate off with it: the same, the other way.
      if (e.reason === OWNER_CLEARED) continue;
      how = "off";
    } else if (e.new_state === "not_a_gate") how = "not";
    else if (e.new_state && e.new_state !== "unresolved") how = "recorded";
    else continue;
    const key = sameKey(text);
    if (key) gates.set(key, { ...who, gate: how === "made" || how === "recorded", how });
  }
  return { kinds, gates };
}

/** The kinds of event lessonsFor reads: a new one on another RFP is the only way its lessons change, beyond the clock. */
const LESSON_EVENTS: EventType[] = ["requirement.edited", ...GATE_EVENTS];
const HELD_RFPS = 32;
/** How long held lessons stand without a lesson event: a job's change that leaves no event shows within it. */
const HOLD_MS = 5 * 60_000;
const held = new WeakMap<Db, Map<string, { seen: number; extra: string; at: number; lessons: Lessons }>>();

/**
 * lessonsFor for the Requirements list, held between reads: it is read again only when a lesson event lands on
 * another RFP, the practice RFPs change, or HOLD_MS has passed since they were read (a job's change that leaves no event
 * shows then).
 * The list is read after every act, and the lessons come from every other RFP, so most reads change none of them.
 * The maps it returns are shared: a caller reads them and never changes them.
 */
export function lessonsHeld(db: Db, rfp_id: string, now: Date = new Date()): Lessons {
  const client = rawClient(db);
  const top = (client.prepare("SELECT coalesce(max(sequence), 0) AS top FROM workflow_events").get() as { top: number }).top;
  const practice = client.prepare("SELECT count(*) AS n, coalesce(max(rowid), 0) AS last, coalesce(max(created_at), '') AS made FROM practice_rfps").get() as { n: number; last: number; made: string };
  const extra = `${practice.n}.${practice.last}.${practice.made}`;
  const age = (at: number) => now.getTime() - at;
  let byRfp = held.get(db);
  if (!byRfp) held.set(db, (byRfp = new Map()));
  const hit = byRfp.get(rfp_id);
  if (hit && hit.extra === extra && age(hit.at) >= 0 && age(hit.at) < HOLD_MS) {
    const marks = LESSON_EVENTS.map(() => "?").join(", ");
    const moved = client
      .prepare(`SELECT 1 FROM workflow_events WHERE sequence > ? AND event_type IN (${marks}) AND (rfp_id IS NULL OR rfp_id != ?) LIMIT 1`)
      .get(hit.seen, ...LESSON_EVENTS, rfp_id);
    if (!moved) {
      hit.seen = top;
      return hit.lessons;
    }
  }
  const lessons = lessonsFor(db, rfp_id);
  byRfp.delete(rfp_id);
  byRfp.set(rfp_id, { seen: top, extra, at: now.getTime(), lessons });
  if (byRfp.size > HELD_RFPS) byRfp.delete(byRfp.keys().next().value!);
  return lessons;
}

const A_KIND: Record<string, string> = { question: "a question", instruction: "an instruction", lead_in: "a lead-in", boilerplate: "boilerplate", heading: "a heading" };

/**
 * The calls a row carries from other RFPs, from one key of its words: who gave it its kind when it has the kind a
 * person gave the same words, and the sentences for that kind and for a gate a person's call put on or kept off.
 */
export function rowLessons(
  lessons: Lessons,
  row: { text: string; kind: string; reads_differ: string | null; gate: { system: boolean } | null },
  name: (id: string) => string,
  day: (iso: string) => string,
): { kind_from: string | null; taught: string[] } {
  if (!lessons.kinds.size && !lessons.gates.size) return { kind_from: null, taught: [] };
  const key = sameKey(row.text);
  const taught: string[] = [];
  const on = (l: Learned) => `on ${l.rfp_name}, ${day(l.at)}`;
  const c = lessons.kinds.get(key);
  const k = c && c.kind === row.kind ? `${name(c.by)} marked the same words that way on ${c.rfp_name}, ${day(c.at)}` : null;
  if (k && !row.reads_differ && A_KIND[row.kind]) taught.push(`Marked ${A_KIND[row.kind]} because ${k}.`);
  const g = lessons.gates.get(key);
  if (g && !g.gate && !row.gate) taught.push(`Not suggested as a gate because ${name(g.by)} ${g.how === "off" ? "removed the same words as a gate" : "recorded the same words as not a gate"} ${on(g)}.`);
  if (g && g.gate && row.gate?.system) taught.push(`Suggested as a gate because ${name(g.by)} ${g.how === "made" ? "made the same words a gate" : "recorded a decision on the same words"} ${on(g)}.`);
  return { kind_from: k, taught };
}

export interface LearnedPrint extends Learned {
  print: string;
}

/**
 * D-261: how people said a heading prints on other RFPs, by its words: the latest call wins, and a
 * change Undo took back, or a setting cleared, counts as never made.
 */
export function printLessons(db: Db, rfp_id: string): Map<string, LearnedPrint> {
  const out = new Map<string, LearnedPrint>();
  const sets = withoutReversed(events(db, rfp_id, ["requirement.heading_print_set"]));
  if (!sets.length) return out;
  const rfpIds = [...new Set(sets.map((e) => e.rfp_id).filter((x): x is string => !!x))];
  const names = new Map(
    db
      .select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name })
      .from(rfp_opportunities)
      .where(inArray(rfp_opportunities.rfp_id, rfpIds))
      .all()
      .map((r) => [r.id, r.name] as const),
  );
  for (const e of sets) {
    const name = e.rfp_id ? names.get(e.rfp_id) : undefined;
    const text = typeof e.metadata.text === "string" ? e.metadata.text : null;
    if (!e.rfp_id || !name || e.actor_type !== "user" || !e.by || !text) continue;
    const key = sameKey(text);
    if (!key) continue;
    if (typeof e.metadata.after === "string") out.set(key, { rfp_id: e.rfp_id, rfp_name: name, by: e.by, at: e.at, print: e.metadata.after });
    else out.delete(key);
  }
  return out;
}
