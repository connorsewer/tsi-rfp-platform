import { and, eq, gte, inArray, like } from "drizzle-orm";
import { typeByRule } from "@/lib/domain/actor-kind";
import { randomUUID } from "node:crypto";
import type { Db } from "@/lib/domain/db";
import { content_items, workflow_events } from "@/lib/domain/schema";
import { APPROVED_TRUST, isRetired } from "@/lib/domain/trust-sets";
import { refineLibrary, type RefineDeps } from "@/lib/retrieve/refine";
import { DAY_MS } from "@/lib/time/day";
import { TAKE_BACK_PREFIX } from "./carry";
import { rechecksDue } from "./review-cadence";

/**
 * D-226 step 6. Watching the loop: whether what the library takes from RFP approvals is good.
 * Counted from the event chain over the last 30 days, model-free: what it took, how much of it
 * people took back, how many approvals people still made by hand in the Library, how many
 * approved entries are overdue for a recheck, and how many entries it took may contradict
 * another (the sweep's contradiction read, below). The From RFPs page shows it as a card.
 */

export const LOOP_DAYS = 30;
const CARRY = "library-carry-";

export interface LoopHealth {
  days: number;
  /** One per answer the library took: a next version, a new entry, or a recheck of words sent unchanged. */
  taken: { revise: number; add: number; recheck: number };
  /** Versions and new entries people took back. */
  taken_back: number;
  /** Approvals people made in the Library itself, not carried from an RFP. */
  by_hand: number;
  /** Approved entries past their recheck date. */
  overdue: number;
  /** Entries the library took words into (versions and new entries) that may contradict another entry. */
  conflicts: number;
  /** The first of those, so one flagged entry links straight to itself. */
  conflict_id: string | null;
}

type Refine = { conflicts_with?: unknown[] };

/** The entries whose words the library took from RFPs since `since`: next versions and new entries, not rechecks. */
export function carriedEntries(db: Db, since: string): Set<string> {
  const carried = db
    .select({ id: workflow_events.related_object_id, c: workflow_events.correlation_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.trust_status_changed"), like(workflow_events.correlation_id, `${CARRY}%`), gte(workflow_events.event_at, since)))
    .all();
  const changed = wordsTaken(db, since);
  return new Set(carried.filter((e) => e.id && changed.has(e.c.slice(CARRY.length))).map((e) => e.id!));
}

/** RFP answers whose words became a version or an entry since `since`, by response item id, with which. */
function wordsTaken(db: Db, since: string): Map<string, "revise" | "add"> {
  const rows = db
    .select({ type: workflow_events.event_type, meta: workflow_events.metadata })
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, ["content.edited", "content.created"]), gte(workflow_events.event_at, since)))
    .all();
  const out = new Map<string, "revise" | "add">();
  for (const r of rows) {
    const candidate = (r.meta as { candidate?: string } | null)?.candidate;
    if (candidate?.startsWith("response_item:")) out.set(candidate.slice("response_item:".length), r.type === "content.created" ? "add" : "revise");
  }
  return out;
}

export function loopHealth(db: Db, now: Date = new Date()): LoopHealth {
  const since = new Date(now.getTime() - LOOP_DAYS * DAY_MS).toISOString();
  const trustEvents = db
    .select({ c: workflow_events.correlation_id, id: workflow_events.related_object_id, to: workflow_events.new_state, actor: typeByRule() })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.trust_status_changed"), gte(workflow_events.event_at, since)))
    .all();
  const words = wordsTaken(db, since);
  const taken = { revise: 0, add: 0, recheck: 0 };
  const answers = new Set<string>();
  const entries = new Set<string>();
  let taken_back = 0;
  let by_hand = 0;
  for (const e of trustEvents) {
    if (e.c.startsWith(CARRY)) {
      const rid = e.c.slice(CARRY.length);
      if (answers.has(rid)) continue;
      answers.add(rid);
      const kind = words.get(rid) ?? "recheck";
      taken[kind]++;
      if (kind !== "recheck" && e.id) entries.add(e.id);
    } else if (e.c.startsWith(TAKE_BACK_PREFIX)) taken_back++;
    else if (e.actor === "user" && (APPROVED_TRUST as readonly string[]).includes(e.to ?? "")) by_hand++;
  }
  const flagged = entries.size
    ? db
        .select({ id: content_items.content_item_id, meta: content_items.metadata })
        .from(content_items)
        .where(inArray(content_items.content_item_id, [...entries]))
        .all()
        .filter((r) => ((r.meta as { refine?: Refine } | null)?.refine?.conflicts_with?.length ?? 0) > 0)
    : [];
  return {
    days: LOOP_DAYS,
    taken,
    taken_back,
    by_hand,
    overdue: rechecksDue(db, now).filter((r) => r.overdue).length,
    conflicts: flagged.length,
    conflict_id: flagged[0]?.id ?? null,
  };
}

export interface ContradictionRead {
  /** Entries the library took words into since the last read. */
  entries: number;
  judge_calls: number;
  /** Of those entries, how many now may contradict another. */
  conflicts: number;
  /** Jev's cap stopped the read before it finished. */
  capped: boolean;
  /** Pairs Jev couldn't read (no key, or Jev down). When every call failed, the card says the check did not run. */
  failed: number;
}

/** Jev calls one weekly read may make. Each is one pair; the cache means a pair is read once per wording. */
export const CONTRADICTION_CAP = 100;

/**
 * Step 6's contradiction read, run by the weekly sweep: Jev reads whether each entry the library
 * took words into since `since` contradicts another approved entry, with the refine pass's own
 * conflict question and cache. Jev only flags (the Library's "Conflicting facts"); a person decides.
 * The pass itself is the full model-free refine write that import and compare already make (lexical
 * folds, quality flags, variant tags, a reindex where those change). Nothing runs when the library
 * took nothing.
 */
export async function readContradictions(db: Db, deps: RefineDeps, opts: { since: string; cap?: number; correlation_id?: string }): Promise<ContradictionRead> {
  const ids = carriedEntries(db, opts.since);
  if (!ids.size) return { entries: 0, judge_calls: 0, conflicts: 0, capped: false, failed: 0 };
  const r = await refineLibrary(db, deps, { judgeOnly: ids, maxJudgeCalls: opts.cap ?? CONTRADICTION_CAP, concurrency: 4, correlation_id: opts.correlation_id ?? randomUUID() });
  const conflicts = db
    .select({ meta: content_items.metadata, trust: content_items.trust_status })
    .from(content_items)
    .where(inArray(content_items.content_item_id, [...ids]))
    .all()
    .filter((x) => !isRetired(x.trust) && ((x.meta as { refine?: Refine } | null)?.refine?.conflicts_with?.length ?? 0) > 0).length;
  return { entries: ids.size, judge_calls: r.judge_calls, conflicts, capped: r.stopped === "judge_cap", failed: r.failed };
}
