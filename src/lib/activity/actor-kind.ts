import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { accounts, jobs, people, type workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";

/**
 * D-447. Who acted, worked out from the actor id and never from the label a caller wrote. A person is an
 * account's id, a person's id (an outside expert on a review link), an erased colleague (`former.`), or
 * the one id from before sign-in ids existed. Everything else that is not an agent or the CRM is Signet.
 */
export type ActorKind = "person" | "agent" | "integration" | "system";

/** Ids people acted under before sign-in ids existed. Closed: a test fails if one is added. */
export const LEGACY_PERSON_IDS: ReadonlySet<string> = new Set(["Connor Laughlin"]);

/** Every id that is a person, read once for a page or a read, never once per row. */
export function actorKinds(db: Db): ReadonlySet<string> {
  return new Set([
    ...db.select({ id: accounts.actor_id }).from(accounts).all().map((r) => r.id),
    ...db.select({ id: people.person_id }).from(people).all().map((r) => r.id),
    ...LEGACY_PERSON_IDS,
  ]);
}

export function kindOf(actor_id: string, persons: ReadonlySet<string>): ActorKind {
  if (actor_id.startsWith("agent.")) return "agent";
  if (persons.has(actor_id) || actor_id.startsWith("former.")) return "person";
  if (actor_id.startsWith("crm.")) return "integration";
  return "system";
}

/** The stored words for a kind, so `?actor_type=` links and the CSV keep the words they had. */
export const KIND_TYPE: Record<ActorKind, "user" | "integration" | "system"> = { person: "user", agent: "integration", integration: "integration", system: "system" };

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
      .map((j) => [j.c, (j.payload as { actor_id?: unknown }).actor_id] as const),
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
