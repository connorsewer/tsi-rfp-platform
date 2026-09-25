import { desc, eq } from "drizzle-orm";
import type { Db } from "./db";
import { response_items } from "./schema";

export type ResponseItem = typeof response_items.$inferSelect;

/**
 * The latest `response_items` version per requirement for one RFP, keyed by requirement_id.
 * With `approvedOnly`, a requirement is kept only when that latest version is approved: an
 * approved v2 under an unapproved v3 is an open question, and nothing ships for it (A10, E2).
 */
export function latestResponses(db: Db, rfp_id: string, opts: { approvedOnly?: boolean } = {}): Map<string, ResponseItem> {
  const latest = new Map<string, ResponseItem>();
  for (const row of db.select().from(response_items).where(eq(response_items.rfp_id, rfp_id)).all()) {
    if ((latest.get(row.requirement_id)?.version ?? 0) < row.version) latest.set(row.requirement_id, row);
  }
  if (opts.approvedOnly) for (const [id, row] of latest) if (row.status !== "approved") latest.delete(id);
  return latest;
}

/** The highest version of one requirement's answer. */
export function currentResponse(db: Db, requirement_id: string): ResponseItem | undefined {
  return db.select().from(response_items).where(eq(response_items.requirement_id, requirement_id)).orderBy(desc(response_items.version)).get();
}

// ------------------------------------------------------------ one row per version (Adversarial H8)

/**
 * The plain refusal when someone else saved first. The stale-version guard says it before a
 * write; once the unique index on (requirement_id, version) is in (a follow-up, since it renumbers
 * live rows), a write that loses the race says it after.
 * `open` is the version the person had open, when they had one.
 */
export function savedMeanwhile(latest: ResponseItem, open?: number): string {
  const who = latest.edited_by ? ` by ${latest.edited_by}` : "";
  const when = open === undefined ? " while you were working" : ` after the one you have open (version ${open})`;
  return `Version ${latest.version} was saved${who}${when}. Reload to see it, then try again.`;
}

/** True when a write hit a unique index. Drizzle may wrap the driver's error, so the causes are read too. */
export function isDuplicateVersion(error: unknown): boolean {
  for (let e = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: unknown }).code === "SQLITE_CONSTRAINT_UNIQUE") return true;
  }
  return false;
}

export type VersionWrite<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Runs one versioned write of a requirement's answer in a transaction. When the insert loses
 * the race for its version number, nothing the write did stays, and the caller gets the
 * refusal instead of an exception. Any other error still throws.
 */
export function writeVersion<T>(db: Db, input: { requirement_id: string; open?: number }, write: () => T): VersionWrite<T> {
  try {
    return { ok: true, value: db.transaction(() => write()) };
  } catch (error) {
    if (!isDuplicateVersion(error)) throw error;
    const latest = currentResponse(db, input.requirement_id);
    return { ok: false, error: latest ? savedMeanwhile(latest, input.open) : "Someone else saved this answer at the same moment. Reload to see it, then try again." };
  }
}
