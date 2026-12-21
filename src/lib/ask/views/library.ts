import { people } from "@/lib/domain/schema";
import { documentImportsFor } from "@/lib/export/upload";
import { stewardCounts } from "@/lib/facts/stewardship";
import { cleanupStatus } from "@/lib/library/cleanup-run";
import { FACET_KEYS, NONE, defaultSort, facetCounts, filterRows, parseLibraryParams, sortRows } from "@/lib/library/facets";
import { libraryHealth, loadLibraryRows } from "@/lib/library/load";
import { bidNames } from "@/lib/library/bid-facet";
import { listViews } from "@/lib/library/views";
import { ownerSuggestions } from "@/lib/library/owner-suggest";
import { MARK_CLOSE, MARK_OPEN, librarySnippets, searchLibrary } from "@/lib/library/search";
import { actorName } from "@/lib/shell/people";
import { snippetText } from "@/lib/text/rich";
import { outside, typed } from "../untrusted";
import { defineView } from "../view";

/**
 * A library entry's words as Ask reads them, its title included: an import nobody has reviewed is
 * the document's, and comes back marked; once a person has reviewed it, the words are TSI's.
 */
export function entryWords(trust_status: string | null, text: string | null | undefined) {
  return trust_status === "imported_unreviewed" ? outside("library_import", text) : text || null;
}

/** Entries the view lists, in the page's order; the rest are counted. */
const LIST_MAX = 50;

const MARKS = new RegExp(`[${MARK_OPEN}${MARK_CLOSE}]`, "g");

/**
 * The Library, filtered, searched and sorted from the URL as the page is (`?trust=`, `?topic=`,
 * `?queue=`, `?sort=`, `?q=`…): its health line, the counts beside each filter, and the first
 * entries in the list by title, trust, owner, use and dates, not their words. A search adds each
 * listed entry's matching snippet. An unreviewed import's title and snippet come back marked.
 */
export const libraryView = defineView({
  route: "/content",
  title: "Library",
  read: async ({ db, search }) => {
    const now = new Date();
    const { filters, sort, q } = parseLibraryParams(search);
    const rows = loadLibraryRows(db);
    const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
    const name = (id: string | null) => (id ? actorName(id, roster) : null);

    // Search runs FTS5 over the whole library, as the page's box does; the filters then narrow the matches.
    const hits = q ? new Map(searchLibrary(db, q, { snippets: 0 }).map((h) => [h.id, h] as const)) : null;
    const base = hits ? rows.filter((r) => hits.has(r.id)) : rows;
    const filtered = filterRows(base, filters, now);
    // A search lists best match first until a sort is picked.
    const order = sort ?? (hits ? "match" : defaultSort(filters.queue));
    const sorted = sort ? sortRows(filtered, sort) : hits ? [...filtered].sort((a, b) => hits.get(a.id)!.rank - hits.get(b.id)!.rank) : sortRows(filtered, defaultSort(filters.queue));
    const shown = sorted.slice(0, LIST_MAX);
    const snippets = q && shown.length ? librarySnippets(db, q, shown.map((r) => r.id)) : {};
    const counts = facetCounts(base, filters, now);
    const bids = bidNames(db);

    const health = libraryHealth(db, now);
    const facts = stewardCounts(db);
    const cleanup = await cleanupStatus(db);
    const fromWord = documentImportsFor(db, null).find((u) => u.pending > 0);
    return {
      search: q || null,
      filters: { ...Object.fromEntries(FACET_KEYS.filter((k) => filters[k]?.length).map((k) => [k, filters[k]])), queue: filters.queue ?? null, retired_shown: !!filters.all },
      sort: order,
      // D-264: the View menu's saved views; a view's filters are the URL params above.
      saved_views: listViews(db).map((v) => ({ view_id: v.id, name: v.name, filters: v.params, assigned_to: v.assigneeName, made_by: v.createdByName })),
      health: {
        entries: health.total,
        approved: health.approved,
        owned: health.owned,
        reviewed: health.reviewed,
        median_days_since_review: health.medianDaysSinceReview,
        stale: health.stale,
        sent_back: health.reviewNeeded,
        recheck_due_within_30_days: health.expiring,
        last_import_at: health.lastImportAt,
        suggested_owners: ownerSuggestions(db, now).suggested,
        // D-101: facts due for their owner's check, or with no owner.
        facts_to_check: facts.due + facts.unowned,
      },
      cleanup: {
        changed_since_tagged: cleanup.changed,
        never_tagged: cleanup.untagged,
        date_flags_to_read_again: cleanup.reread,
        last_tagged_at: cleanup.last_tagged_at,
        next_run: { entries: cleanup.next.entries, cost_usd: cleanup.next.usd },
        run: cleanup.job,
      },
      changes_from_word: fromWord ? { import_id: fromWord.document_import_id, to_review: fromWord.pending } : null,
      facets: Object.fromEntries(
        FACET_KEYS.map((k) => [
          k,
          k === "owner"
            ? counts.owner.map((o) => ({ owner_id: o.value, name: o.value === NONE ? null : name(o.value), entries: o.count }))
            : // D-616, D-643 (Bid, Added from bid): a bid's value is an id; its name is typed onto the record (a buyer's or an RFP's), so it comes back marked.
              k === "bid" || k === "added"
              ? counts[k].map((o) => ({ bid: o.value, name: typed(bids[o.value] ?? null), entries: o.count }))
              : Object.fromEntries(counts[k].map((o) => [o.value, o.count])),
        ]),
      ),
      matched: filtered.length,
      // D-049: retired entries and folded copies stay out of the list until asked for.
      retired_hidden: filters.all ? 0 : filterRows(base, { ...filters, all: true }, now).length - filtered.length,
      entries: shown.map((r) => ({
        id: r.id,
        title: entryWords(r.trust, r.title),
        trust: r.trust,
        type: r.type,
        topics: r.topic,
        writer: name(r.writer ?? null),
        expert: name(r.owner),
        used: r.used,
        last_used: r.lastUsed,
        last_reviewed: r.lastReviewed,
        next_review: r.nextReview,
        cleanup: r.cleanup,
        ...(q ? { snippet: entryWords(r.trust, snippetText((snippets[r.id] ?? "").replace(MARKS, ""))) } : {}),
      })),
      more: Math.max(0, filtered.length - shown.length),
    };
  },
});
