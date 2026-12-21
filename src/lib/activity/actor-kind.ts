import { jobActor } from "@/lib/actions/principal";
import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { jobs, type workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { actorKinds, kindOf, type ActorKind } from "@/lib/domain/actor-kind";

export { type ActorKind, LEGACY_PERSON_IDS, KIND_TYPE, actorKinds, kindOf } from "@/lib/domain/actor-kind";

type Ev = Pick<typeof workflow_events.$inferSelect, "sequence" | "event_type" | "actor_id" | "correlation_id" | "metadata">;

/**
 * The proposals a person's press started: from Ask's chat or their Word upload, a job they started, or after
 * their own act in the same batch. Any other proposal under a person's id is Signet's (Design, D-447).
 * One query for the jobs, whatever the number of events.
 */
export function pressedProposals(db: Db, events: readonly Ev[], persons: ReadonlySet<string>): Set<number> {
  const proposals = events.filter((e) => e.event_type === "proposed_change.proposed" && kindOf(e.actor_id, persons) === "person");
  const out = new Set<number>();
  if (!proposals.length) return out;
  const batches = [...new Set(proposals.map((e) => e.correlation_id))];
  const started = new Map(
    db
      .select({ c: jobs.correlation_id, payload: jobs.payload })
      .from(jobs)
      .where(inArray(jobs.correlation_id, batches))
      .all()
      .map((j) => [j.c, jobActor({ payload: j.payload as Record<string, unknown> })] as const),
  );
  const ownActs = new Map<string, number>();
  for (const e of events) if (e.event_type !== "proposed_change.proposed" && kindOf(e.actor_id, persons) === "person") ownActs.set(`${e.correlation_id}|${e.actor_id}`, Math.min(ownActs.get(`${e.correlation_id}|${e.actor_id}`) ?? Infinity, e.sequence));
  for (const e of proposals) {
    const source = (e.metadata as { source?: unknown } | null)?.source;
    const own = ownActs.get(`${e.correlation_id}|${e.actor_id}`);
    if (source === "chat" || source === "word" || started.get(e.correlation_id) === e.actor_id || (own !== undefined && own < e.sequence)) out.add(e.sequence);
  }
  return out;
}

export interface WhoActed {
  kind: ActorKind;
  /** The person's name, when a person acted or started it; null when Signet, an agent or the CRM did. */
  person: string | null;
  /** The event's line, when the act needs its own words; null keeps the event's label. */
  line: string | null;
  /** "started by Nikki Parker", under the line, when a person's press started Signet's work. */
  sub: string | null;
}

/** One sentence for every place that says who did something: Activity, the record, and Ask's reads of them. */
export function whoActed(e: Ev, persons: ReadonlySet<string>, pressed: ReadonlySet<number>, roster: Map<string, string>): WhoActed {
  const kind = kindOf(e.actor_id, persons);
  if (e.event_type === "proposed_change.proposed" && kind === "person") {
    const name = actorName(e.actor_id, roster);
    return pressed.has(e.sequence) ? { kind, person: name, line: "Signet proposed a change", sub: `started by ${name}` } : { kind: "system", person: null, line: "Signet proposed a change", sub: null };
  }
  if (kind === "system" && e.actor_id.startsWith("scripts.") && e.event_type === "content.restricted_set") return { kind, person: null, line: "Signet marked this restricted", sub: null };
  return { kind, person: kind === "person" ? actorName(e.actor_id, roster) : null, line: null, sub: null };
}

/** The name a short line shows for who acted: the person, or what acted instead. */
export function actorLabel(w: WhoActed): string {
  if (w.person) return w.person;
  return w.kind === "agent" ? "An agent" : w.kind === "integration" ? "The CRM" : "Signet";
}

/** Who acted on each event of a short list, read once for the list (one query for people, one for jobs). */
export function whoActedOn(db: Db, events: readonly Ev[], roster: Map<string, string>): (e: Ev) => WhoActed {
  const persons = actorKinds(db);
  const pressed = pressedProposals(db, events, persons);
  return (e) => whoActed(e, persons, pressed, roster);
}
