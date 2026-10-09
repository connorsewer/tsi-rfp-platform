import { randomUUID } from "node:crypto";
import { and, desc, eq, gt } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { workflow_events } from "@/lib/domain/schema";
import { canMakeGoNoGo, goNoGoSummary, GO_NO_GO_VERSION, type GoNoGoSummary } from "@/lib/decide/go-no-go";
import { canonical } from "@/lib/actions/preview";
import { sha256Hex } from "@/lib/text/hash";

/**
 * The go/no-go summary's frozen versions. Each "Make summary" or "Refresh" appends one
 * `go_no_go.summary_made` event holding the summary and its hash (no migration, the
 * `proposal.settings_saved` pattern). A link, a download and a CRM note each point at one version
 * by its event sequence, so what a reader got is what was made. Nothing here rebuilds a version
 * from the live records: a version is read back from its event and checked against its hash.
 */

export const MADE = "go_no_go.summary_made" as const;
export const EXPORTED = "go_no_go.summary_exported" as const;

export interface GoNoGoVersion {
  sequence: number;
  made_at: string;
  made_by: string;
  hash: string;
  summary: GoNoGoSummary;
}

/** The hash a version is checked against: the summary's JSON with its keys in order, so a trip through the database reads the same. */
export const summaryHash = (s: GoNoGoSummary) => sha256Hex(canonical(s));

export type MakeResult = { ok: true; version: GoNoGoVersion } | { ok: false; message: string };

/** Freezes the summary as the records stand now. Refresh is the same act again: earlier versions stay. */
export function makeGoNoGo(db: Db, input: { rfp_id: string; actor_id: string; correlation_id?: string; now?: Date }): MakeResult {
  if (!canMakeGoNoGo(db, input.rfp_id)) return { ok: false, message: "There's nothing to summarize yet. The summary opens once the decision package is made or a decision is recorded." };
  const summary = goNoGoSummary(db, input.rfp_id, input.now);
  const hash = summaryHash(summary);
  const row = recordEvent(db, {
    correlation_id: input.correlation_id ?? `go-no-go-${randomUUID()}`,
    rfp_id: input.rfp_id,
    event_type: MADE,
    actor_type: "user",
    actor_id: input.actor_id,
    reason: summary.package ? `From decision package version ${summary.package.version}.` : "From the decision on record; no decision package.",
    related_object_type: "go_no_go_summary",
    related_object_id: input.rfp_id,
    metadata: { summary, hash, summary_version: GO_NO_GO_VERSION },
  });
  return { ok: true, version: { sequence: row.sequence, made_at: row.event_at, made_by: row.actor_id, hash, summary } };
}

function fromRow(row: typeof workflow_events.$inferSelect | undefined): GoNoGoVersion | null {
  if (!row) return null;
  const m = row.metadata as { summary?: GoNoGoSummary; hash?: string };
  // A version whose stored summary no longer matches its hash is not drawn.
  if (!m.summary || !m.hash || summaryHash(m.summary) !== m.hash) return null;
  return { sequence: row.sequence, made_at: row.event_at, made_by: row.actor_id, hash: m.hash, summary: m.summary };
}

const made = (rfp_id: string) => and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, MADE));

/** The newest version, or null before the first. */
export function latestGoNoGo(db: Db, rfp_id: string): GoNoGoVersion | null {
  return fromRow(db.select().from(workflow_events).where(made(rfp_id)).orderBy(desc(workflow_events.sequence)).get());
}

/** One version by its event sequence, for a link or a download that names it. */
export function goNoGoVersion(db: Db, rfp_id: string, sequence: number): GoNoGoVersion | null {
  return fromRow(db.select().from(workflow_events).where(and(made(rfp_id), eq(workflow_events.sequence, sequence))).get());
}

/** When a newer version than this one was made, for "A newer summary was made on …". */
export function newerGoNoGo(db: Db, rfp_id: string, sequence: number): string | null {
  return (
    db
      .select({ at: workflow_events.event_at })
      .from(workflow_events)
      .where(and(made(rfp_id), gt(workflow_events.sequence, sequence)))
      .orderBy(desc(workflow_events.sequence))
      .get()?.at ?? null
  );
}

/** The newest version after this one, by sequence, or null when this is the newest: a link to an older version says so. */
export function newerGoNoGoSequence(db: Db, rfp_id: string, sequence: number): number | null {
  return (
    db
      .select({ sequence: workflow_events.sequence })
      .from(workflow_events)
      .where(and(made(rfp_id), gt(workflow_events.sequence, sequence)))
      .orderBy(desc(workflow_events.sequence))
      .get()?.sequence ?? null
  );
}

/** Records a download of one version, with its hash, never its words. */
export function recordGoNoGoExport(db: Db, input: { rfp_id: string; actor_id: string; version: GoNoGoVersion; format: "docx" }): void {
  recordEvent(db, {
    correlation_id: `go-no-go-export-${randomUUID()}`,
    rfp_id: input.rfp_id,
    event_type: EXPORTED,
    actor_type: "user",
    actor_id: input.actor_id,
    related_object_type: "go_no_go_summary",
    related_object_id: input.rfp_id,
    metadata: { sequence: input.version.sequence, hash: input.version.hash, summary_version: input.version.summary.version, format: input.format },
  });
}
