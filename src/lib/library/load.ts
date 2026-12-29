import { and, count, desc, eq, inArray, isNotNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { sentBefore } from "./sent-before";
import { entryAddedFrom, entryBids } from "./bid-facet";
import type { Db } from "@/lib/domain/db";
import { keptPerFile } from "@/lib/domain/kept-per-file";
import { keptAtTeam } from "@/lib/domain/revisions";
import { content_items, workflow_events } from "@/lib/domain/schema";
import { RETIRED_TRUST, neverUsed, type CleanupFlag } from "./cleanup";
import { cleanupReason, listFlag } from "./cleanup-reason";
import { cleanupListOf } from "./cleanup-lists";
import { openCleanupFlags } from "./cleanup-record";
import { REVIEW_DUE_DAYS, type LibraryRow } from "./facets";
import { libraryListFingerprint } from "./fingerprint";
import { shelfOf } from "./shelves";
import { sentSinceCached, usedOf } from "./used";
import { APPROVED_TRUST } from "@/lib/domain/trust-sets";
import { OPENING_READ, openingOf } from "./reading";
import { DAY_MS } from "@/lib/time/day";

/** Long enough for any real question; the few paragraph-long titles are cut to keep the list payload small. */
const TITLE_MAX = 240;

/** A cut title ends on a word with "…", so it never reads as the whole question. One character past the limit is read to tell. */
export function listTitle(read: string): string {
  if (read.length <= TITLE_MAX) return read;
  const cut = read.slice(0, TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > TITLE_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}

/**
 * One list per database, kept while its fingerprint holds. A new fingerprint replaces it. Any write anywhere makes a
 * new one, so what comes from the entries alone (`entryRows`), nearly all of the work, is kept apart from it.
 */
const listed = new WeakMap<Db, { fingerprint: string; rows: LibraryRow[] }>();

/**
 * Every library item as a lean row: no bodies, only the answer's first words for the reading
 * list (D-258, at most 180 characters each). The list is built once per content fingerprint
 * (`libraryListFingerprint`) and reused until something is written. Each caller gets its own
 * array over shared rows; nothing changes a row in place.
 */
export function loadLibraryRows(db: Db): LibraryRow[] {
  const fingerprint = libraryListFingerprint(db);
  const hit = listed.get(db);
  if (hit && hit.fingerprint === fingerprint) return [...hit.rows];
  const rows = readLibraryRows(db);
  listed.set(db, { fingerprint, rows });
  return [...rows];
}

/** The entries with what other records say of them: the bids they went out in, Sent before and where they came from. */
function readLibraryRows(db: Db): LibraryRow[] {
  const sent = sentSinceCached(db);
  // D-378 PR 2: the Sent before label and its Trust filter value.
  const proven = sentBefore(db);
  const bids = entryBids(db);
  const added = entryAddedFrom(db);
  return entryRows(db).map((entry) => {
    // D-256: Used is Responsive's count plus each bid sent since, and Last used the later of the two.
    const use = usedOf({ usage_count: entry.used, last_used_at: entry.lastUsed }, sent.get(entry.id));
    const row: LibraryRow = { ...entry, used: use.total || entry.used, lastUsed: use.last };
    if (neverUsed(row)) row.cleanup = [...entry.cleanup, "never_used"];
    const p = proven.get(row.id);
    if (p) row.sent = p;
    const b = bids.get(row.id);
    if (b) row.bids = b;
    const a = added.get(row.id);
    if (a) row.addedFrom = a;
    return row;
  });
}

/**
 * What the list shows from the entries' own records, about 100 ms for 3,500, kept until the team's record changes
 * (D-655). It reads only `content_items`. `openings` keeps each entry's first words by what they are made from, so
 * one changed entry does not work out the others' again; it holds the last build's alone.
 */
export const entryRows = (db: Db): readonly LibraryRow[] =>
  keptAtTeam(db, "library_entries", () => {
    const held = keptPerFile(db, "library_openings", () => ({ openings: new Map<string, string | null>() }));
    const openings = new Map<string, string | null>();
    const rows = readEntryRows(db, (text, title) => {
      const key = `${title}\u0000${text ?? ""}`;
      const opening = openings.has(key) ? openings.get(key)! : held.openings.has(key) ? held.openings.get(key)! : openingOf(text, title);
      openings.set(key, opening);
      return opening;
    });
    held.openings = openings;
    return rows;
  });

function readEntryRows(db: Db, opening: (text: string | null, title: string) => string | null): LibraryRow[] {
  // A reason line names the other entry of a pair, so it waits until every title is read.
  const reasons: Array<{ row: LibraryRow; flag: CleanupFlag; metadata: unknown }> = [];
  const rows = db
    .select({
      id: content_items.content_item_id,
      title: sql<string>`substr(${content_items.title}, 1, ${TITLE_MAX + 1})`,
      trust: content_items.trust_status,
      lob: content_items.line_of_business_tags,
      topic: content_items.domain_tags,
      used: content_items.usage_count,
      lastUsed: content_items.last_used_at,
      lastReviewed: content_items.last_reviewed_at,
      content_hash: content_items.content_hash,
      // D-576: an entry on Never has no next review, whatever date an import or a bulk act left on it.
      nextReview: sql<string | null>`CASE WHEN ${content_items.review_cadence} = 'never' THEN NULL ELSE ${content_items.next_review_due_at} END`,
      owner: content_items.owner_id,
      writer: content_items.writer_id,
      origin: content_items.origin,
      type: content_items.content_type,
      length: sql<number>`length(${content_items.content_text_or_reference})`,
      storedShelf: sql<string | null>`json_extract(${content_items.metadata}, '$.shelf')`,
      summary: sql<string | null>`substr(json_extract(${content_items.metadata}, '$.enrichment.summary'), 1, 200)`,
      opening: sql<string | null>`substr(${content_items.content_text_or_reference}, 1, ${OPENING_READ})`,
      // Only the parts of metadata the cleanup flags read, so the list payload stays lean.
      flagsJson: sql<string>`json_object(
        'refine', json_object(
          'duplicate_of', json_extract(${content_items.metadata}, '$.refine.duplicate_of'),
          'conflicts_with', json(coalesce(json_extract(${content_items.metadata}, '$.refine.conflicts_with'), '[]')),
          'quality', json(coalesce(json_extract(${content_items.metadata}, '$.refine.quality'), '[]'))),
        'enrichment', json_object(
          'out_of_date', json_extract(${content_items.metadata}, '$.enrichment.out_of_date'),
          'client_specific', json_extract(${content_items.metadata}, '$.enrichment.client_specific'),
          'content_hash', json_extract(${content_items.metadata}, '$.enrichment.content_hash'),
          'at', json_extract(${content_items.metadata}, '$.enrichment.at')),
        'stale_read', json(json_extract(${content_items.metadata}, '$.stale_read')),
        'one_client', json(json_extract(${content_items.metadata}, '$.one_client')),
        'facts_check', json_object(
          'flags', json(coalesce(json_extract(${content_items.metadata}, '$.facts_check.flags'), '[]')),
          'at', json_extract(${content_items.metadata}, '$.facts_check.at')),
        'family', json_object('probability', json_extract(${content_items.metadata}, '$.family.probability'), 'main_id', json_extract(${content_items.metadata}, '$.family.main_id')),
        'refine_keep_separate', json(coalesce(json_extract(${content_items.metadata}, '$.refine_keep_separate'), '[]')),
        'not_in_export', json_extract(${content_items.metadata}, '$.not_in_export') IS NOT NULL,
        'image_dependent', coalesce(json_extract(${content_items.metadata}, '$.image_dependent'), 0),
        'heavy_use', json_extract(${content_items.metadata}, '$.heavy_use') IS NOT NULL)`,
    })
    .from(content_items)
    .all()
    .map(({ storedShelf, flagsJson, content_hash, ...read }) => {
      const r = { ...read, title: listTitle(read.title) };
      const m = JSON.parse(flagsJson) as {
        refine: Record<string, unknown>;
        enrichment: Record<string, unknown>;
        stale_read: Record<string, unknown> | null;
        one_client: Record<string, unknown> | null;
        facts_check: Record<string, unknown>;
        family: Record<string, unknown>;
        refine_keep_separate: string[];
        not_in_export: number;
        image_dependent: number;
        heavy_use: number;
      };
      const metadata = { refine: m.refine, enrichment: m.enrichment, stale_read: m.stale_read ?? undefined, ...(m.one_client ? { one_client: m.one_client } : {}), facts_check: m.facts_check, family: m.family, refine_keep_separate: m.refine_keep_separate, ...(m.not_in_export ? { not_in_export: true } : {}), ...(m.image_dependent ? { image_dependent: true } : {}) };
      const open = openCleanupFlags({ metadata, last_reviewed_at: r.lastReviewed, content_hash });
      const row: LibraryRow = {
        ...r,
        opening: opening(r.opening, read.title),
        lob: r.lob ?? [],
        topic: r.topic ?? [],
        shelf: shelfOf({ content_type: r.type, origin: r.origin, metadata: { shelf: storedShelf } }),
        cleanup: open,
        heavy: !!m.heavy_use,
        list: cleanupListOf(open),
      };
      const flag = listFlag(row.list, open);
      if (flag) reasons.push({ row, flag, metadata });
      return row;
    });
  const titles = new Map(rows.map((r) => [r.id, r.title]));
  for (const { row, flag, metadata } of reasons) row.reason = cleanupReason(flag, metadata, (id) => titles.get(id));
  return rows;
}

export interface LibraryHealth {
  total: number;
  approved: number;
  owned: number;
  reviewed: number;
  /** Median whole days since `last_reviewed_at` over reviewed items; null when nobody has reviewed one. */
  medianDaysSinceReview: number | null;
  stale: number;
  /** Items with a `next_review_due_at`. Without any, stale and expiring can't be computed. */
  withReviewDates: number;
  reviewNeeded: number;
  expiring: number;
  lastImportAt: string | null;
  /** D-042: unowned entries the SME map suggests an owner for. Set by the page (owner-suggest.ts). */
  suggestedOwners?: number;
  /** D-101: registry facts due for their owner's check, or with no owner. Set by the page (facts/stewardship.ts). */
  factsToCheck?: number;
}

/**
 * Health counts the entries in circulation, the ones the list shows by default (D-049):
 * not archived, superseded or rejected, and not a copy folded into another entry.
 */
const IN_CIRCULATION = sql`${content_items.trust_status} NOT IN (${sql.join(
  RETIRED_TRUST.map((t) => sql`${t}`),
  sql`, `,
)}) AND json_extract(${content_items.metadata}, '$.refine.duplicate_of') IS NULL`;

export function libraryHealth(db: Db, now = new Date()): LibraryHealth {
  const horizon = new Date(now.getTime() + REVIEW_DUE_DAYS * DAY_MS).toISOString();
  // One pass over the entries in circulation; each count is a CASE over the same rows.
  const tally = (cond: SQL) => sql<number>`coalesce(sum(case when ${cond} then 1 else 0 end), 0)`;
  const counts = db
    .select({
      total: count(),
      approved: tally(inArray(content_items.trust_status, [...APPROVED_TRUST])),
      owned: tally(sql`${content_items.owner_id} IS NOT NULL`),
      stale: tally(sql`${content_items.trust_status} = 'stale'`),
      withReviewDates: tally(sql`${content_items.next_review_due_at} IS NOT NULL`),
      reviewNeeded: tally(sql`${content_items.trust_status} = 'review_needed'`),
      expiring: tally(sql`${content_items.next_review_due_at} IS NOT NULL AND ${content_items.next_review_due_at} <= ${horizon} AND ${content_items.review_cadence} IS NOT 'never'`),
    })
    .from(content_items)
    .where(IN_CIRCULATION)
    .get();
  const reviewedAt = db
    .select({ at: content_items.last_reviewed_at })
    .from(content_items)
    .where(and(IN_CIRCULATION, isNotNull(content_items.last_reviewed_at)))
    .all()
    .map((r) => Math.max(0, Math.floor((now.getTime() - new Date(r.at!).getTime()) / DAY_MS)))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  const mid = reviewedAt.length >> 1;
  const median = reviewedAt.length === 0 ? null : reviewedAt.length % 2 ? reviewedAt[mid] : Math.round((reviewedAt[mid - 1] + reviewedAt[mid]) / 2);
  const lastImport = db
    .select({ at: workflow_events.event_at })
    .from(workflow_events)
    // D-256: an import brings entries or proposals in. A refine or tagging run reports with the same event but brings nothing.
    .where(
      or(
        and(eq(workflow_events.event_type, "content.import_completed"), notInArray(workflow_events.actor_id, ["retrieve.refineLibrary", "retrieve.enrichLibrary"])),
        eq(workflow_events.event_type, "content.shipped_imported"),
      ),
    )
    .orderBy(desc(workflow_events.sequence))
    .limit(1)
    .get();
  return {
    total: counts?.total ?? 0,
    approved: counts?.approved ?? 0,
    owned: counts?.owned ?? 0,
    reviewed: reviewedAt.length,
    medianDaysSinceReview: median,
    stale: counts?.stale ?? 0,
    withReviewDates: counts?.withReviewDates ?? 0,
    reviewNeeded: counts?.reviewNeeded ?? 0,
    expiring: counts?.expiring ?? 0,
    lastImportAt: lastImport?.at ?? null,
  };
}
