import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { APPROVED_TRUST, RETIRED_TRUST } from "@/lib/domain/trust-sets";
import type { LibraryReviewProgress } from "./progress";
import { SHELVES } from "./shelves";

/** Trust states that count as reviewed for the top-100 review: a person has decided it, one way or another. */
export const REVIEWED = ["approved_trusted", "approved_with_conditions", "reference_only", "opportunity_specific", "superseded", "archived", "rejected"];

/**
 * The top-100 review's pool: the most-used entries still in use. Archived, rejected and superseded
 * entries and folded duplicates are out of circulation, so they neither fill a slot nor count as done.
 */
export const TOP100_POOL = sql`trust_status not in ('archived', 'rejected', 'superseded') and json_extract(metadata, '$.refine.duplicate_of') is null`;

const list = (values: readonly string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);

/** Not retired and not folded into another entry: what Entries lists by default (facets.ts `isRetired`). */
const IN_CIRCULATION = sql`trust_status not in (${list(RETIRED_TRUST)}) and coalesce(json_extract(metadata, '$.refine.duplicate_of'), '') = ''`;

/** facets.ts `awaitsFirstReview`: unreviewed, on the answers shelf (shelves.ts `shelfOf`), not folded, with a usable answer. */
const FIRST_REVIEW = sql`trust_status = 'imported_unreviewed'
  and (case when json_extract(metadata, '$.shelf') in (${list(SHELVES)}) then json_extract(metadata, '$.shelf')
            when content_type in ('atomic_answer', 'past_response_example') then 'answers' else 'other' end) = 'answers'
  and coalesce(json_extract(metadata, '$.refine.duplicate_of'), '') = ''
  and not exists (select 1 from json_each(coalesce(json_extract(metadata, '$.refine.quality'), '[]')) where value in ('empty', 'pointer_only'))`;

/**
 * Library review progress, counted once (app-map "facts everywhere": one shared count, same numbers,
 * same words). Today's top-100 row, the Library's To review tab, the To review page and Entries'
 * count line all render from this; the words are `REVIEW_COUNT_WORDS` (progress.ts, GLOSSARY.md).
 *
 * `toReview` is the review queue's own rule (review-queue.ts): every entry sent back or stale, then
 * every usable answer nobody has reviewed. One aggregate query plus the top-100 pool, so the rail
 * can read it on every poll.
 */
export function libraryReviewProgress(db: Db): LibraryReviewProgress {
  const tally = (cond: ReturnType<typeof sql>) => sql`coalesce(sum(case when ${cond} then 1 else 0 end), 0)`;
  const r = db.get<Record<"toReview" | "inReview" | "unreviewed" | "stale" | "approved", number>>(sql`select
    ${tally(sql`trust_status in ('review_needed', 'stale') or (${FIRST_REVIEW})`)} as toReview,
    ${tally(sql`trust_status = 'review_needed' and ${IN_CIRCULATION}`)} as inReview,
    ${tally(sql`trust_status = 'imported_unreviewed' and ${IN_CIRCULATION}`)} as unreviewed,
    ${tally(sql`trust_status = 'stale' and ${IN_CIRCULATION}`)} as stale,
    ${tally(sql`trust_status in (${list(APPROVED_TRUST)}) and ${IN_CIRCULATION}`)} as approved
    from content_items`);
  const top = db.get<{ size: number; reviewed: number }>(sql`select count(*) as size, coalesce(sum(case when trust_status in (${list(REVIEWED)}) then 1 else 0 end), 0) as reviewed
    from (select trust_status from content_items where ${TOP100_POOL} order by coalesce(usage_count, 0) desc limit 100)`);
  return {
    toReview: Number(r?.toReview ?? 0),
    inReview: Number(r?.inReview ?? 0),
    unreviewed: Number(r?.unreviewed ?? 0),
    stale: Number(r?.stale ?? 0),
    approved: Number(r?.approved ?? 0),
    top: { size: Number(top?.size ?? 0), reviewed: Number(top?.reviewed ?? 0) },
  };
}
