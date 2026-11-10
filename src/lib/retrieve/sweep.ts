import { log } from "@/lib/log/logger";
import { randomUUID } from "node:crypto";
import type { Db } from "@/lib/domain/db";
import { factProposals, forgetProposals } from "@/lib/facts/proposals";
import { stewardCounts } from "@/lib/facts/stewardship";
import { runEditProposalSweep } from "@/lib/library/edit-proposals";
import { carryApprovals } from "@/lib/library/carry";
import { readContradictions, type ContradictionRead } from "@/lib/library/loop-health";
import type { RefineDeps } from "./refine";
import { refreshFactLinks } from "@/lib/library/fact-links";
import { invalidateIndex } from "./embeddings";
import { reindexAll, rawClient } from "./fts";
import { libraryHealth, type LibraryHealth } from "./health";
import { recordEvent } from "@/lib/domain/events";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-101. The weekly library sweep. Model-free but for one read (D-226 step 6, below): it puts back in step what drifts
 * without a person (the word index, leftover vectors, fact links for gone entries or facts) and
 * counts what needs one: facts due for a check or with no owner, facts the library proposes, and
 * facts checks on changed text (those need Jev, so the Library's cleanup runs them). It also
 * compares drafted answers with the words people left (D-096, learn from edits), so repeated
 * edits reach the Inbox without anyone pressing Compare. One event records each sweep; Settings
 * shows the last one.
 */

const SWEEP_EVERY_DAYS = 7;

export interface SweepReport {
  before: LibraryHealth;
  after: LibraryHealth;
  fixed: { word_index: number; vectors: number; fact_links: number };
  facts: { total: number; due: number; unowned: number; proposed: number };
  /** D-096: edits people made again across RFPs, offered back to their entries. Null when the step failed. */
  edits: { compared: number; proposals: number } | null;
  /** D-226 step 6: Jev's read of the entries the library took from RFPs since the last sweep. Null without a judge, or when it failed. */
  contradictions?: ContradictionRead | null;
}

export interface LastSweep {
  at: string;
  report: SweepReport;
}

/**
 * `refine` is Jev, for step 6's contradiction read; the boot schedule passes it (`liveRefine`).
 * Without it the sweep stays model-free.
 */
export async function runLibrarySweep(db: Db, opts: { actor_id?: string; correlation_id?: string; now?: Date; refine?: RefineDeps } = {}): Promise<SweepReport> {
  const last = lastSweep(db);
  const before = libraryHealth(db);
  const client = rawClient(db);
  const fixed = { word_index: 0, vectors: 0, fact_links: 0 };

  if (before.word_index_missing + before.word_index_orphans > 0) {
    reindexAll(db);
    fixed.word_index = before.word_index_missing + before.word_index_orphans;
  }
  if (before.vectors_orphaned > 0) {
    fixed.vectors = client
      .prepare(
        `DELETE FROM content_embeddings WHERE rowid IN (
           SELECT e.rowid FROM content_embeddings e LEFT JOIN content_items c ON c.content_item_id = e.content_item_id
           WHERE c.content_item_id IS NULL OR (e.owner_type = 'passage' AND e.content_hash <> c.content_hash))`,
      )
      .run().changes;
    invalidateIndex(db);
  }
  if (before.fact_links_stale > 0) {
    // Links whose entry or fact is gone go; links on changed text are read again.
    fixed.fact_links = client
      .prepare(
        `DELETE FROM fact_links WHERE NOT EXISTS (SELECT 1 FROM content_items c WHERE c.content_item_id = fact_links.content_item_id)
            OR NOT EXISTS (SELECT 1 FROM facts_registry r WHERE r.fact_id = fact_links.fact_id)`,
      )
      .run().changes;
    fixed.fact_links += refreshFactLinks(db).changed.length;
  }

  let edits: SweepReport["edits"] = null;
  try {
    const r = await runEditProposalSweep(db, opts.now);
    edits = { compared: r.compared, proposals: r.proposals };
  } catch (err) {
    log.error("sweep", "edit comparison failed", { err });
  }

  // D-226: approvals a write path missed (an error, or a setting changed since) reach the library here.
  try {
    carryApprovals(db);
  } catch (err) {
    log.error("sweep", "carrying approvals failed", { err });
  }

  // Step 6: whether what the library took since the last sweep contradicts another entry. Flags only.
  let contradictions: ContradictionRead | null = null;
  if (opts.refine) {
    try {
      const since = last?.at ?? new Date((opts.now ?? new Date()).getTime() - SWEEP_EVERY_DAYS * DAY_MS).toISOString();
      contradictions = await readContradictions(db, opts.refine, { since, correlation_id: opts.correlation_id });
    } catch (err) {
      log.error("sweep", "contradiction read failed", { err });
    }
  }

  forgetProposals(db);
  const steward = stewardCounts(db);
  const report: SweepReport = {
    before,
    after: libraryHealth(db),
    fixed,
    edits,
    contradictions,
    facts: { total: steward.facts, due: steward.due, unowned: steward.unowned, proposed: factProposals(db).length },
  };
  recordEvent(db, {
    correlation_id: opts.correlation_id ?? randomUUID(),
    event_type: "library.swept",
    actor_type: "system",
    actor_id: opts.actor_id ?? "retrieve.runLibrarySweep",
    metadata: { ...report },
  });
  return report;
}

export function lastSweep(db: Db): LastSweep | null {
  const row = rawClient(db).prepare(`SELECT event_at AS at, metadata FROM workflow_events WHERE event_type = 'library.swept' ORDER BY sequence DESC LIMIT 1`).get() as { at: string; metadata: string } | undefined;
  return row ? { at: row.at, report: JSON.parse(row.metadata) as SweepReport } : null;
}

/** Runs the sweep when the last one is a week old (or there never was one). Cheap to call often. */
export async function maybeSweep(db: Db, now = Date.now(), refine?: RefineDeps): Promise<SweepReport | null> {
  const last = lastSweep(db);
  if (last && now - Date.parse(last.at) < SWEEP_EVERY_DAYS * DAY_MS) return null;
  return runLibrarySweep(db, { now: new Date(now), refine });
}

/** Jev, as the Library's cleanup reads with it, for the scheduled sweep. Loaded only when the sweep runs. */
export async function liveRefine(): Promise<RefineDeps> {
  const { judge } = await import("@/lib/ai-gateway/judge");
  return { judge: (state, questions, o, d) => judge(state, questions, o, d) };
}
