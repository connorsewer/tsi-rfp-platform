import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { isRetired } from "@/lib/domain/trust-sets";
import { changeRows } from "@/lib/export/changes-view";
import { waitingOnEntry } from "@/lib/library/change-home";
import { loadContentDetail, mustAlsoReview } from "@/lib/library/detail";
import { openSuggestions } from "@/lib/library/entry-acts";
import { verdictsFor } from "@/lib/library/expert-verdicts";
import { entryVerdict } from "@/lib/library/trust-lead";
import { entryCleanup } from "@/lib/library/cleanup-record";
import { cadenceMonths, recheckDue } from "@/lib/library/review-cadence";
import { shippedEvidence } from "@/lib/library/shipped";
import { sentSinceCached, usedOf } from "@/lib/library/used";
import { contentVersions } from "@/lib/library/edit";
import { entryDates } from "@/lib/library/entry-dates";
import { outcomeSignals } from "@/lib/outcomes/outcomes";

/**
 * What a library entry's page shows: the page renders it, and Ask reads
 * it through the entry's view. Null when the entry doesn't exist.
 */
export function entryPage(db: Db, id: string) {
  const detail = loadContentDetail(db, id);
  if (!detail) return null;
  const { item } = detail;
  const outcomes = outcomeSignals(db).get(id);
  const shipped = shippedEvidence(db).get(id);
  const use = usedOf(item, sentSinceCached(db).get(id));
  const dates = entryDates(item, contentVersions(db, id), use.last);
  const decided = item.trust_status !== "imported_unreviewed" && item.approver_id;
  const approved = item.trust_status === "approved_trusted" || item.trust_status === "approved_with_conditions";
  const retired = isRetired(item.trust_status);
  const replacedById = (item.metadata as { replaced_by?: { id?: string } } | null)?.replaced_by?.id;
  const replacedBy = replacedById
    ? (db.select({ id: content_items.content_item_id, title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, replacedById)).get() ?? null)
    : null;
  const verdicts = verdictsFor(db, id);
  // Writer view W2: changes sent from an answer, or an edited copy from Word, wait here for the owner.
  const waiting = retired ? [] : changeRows(db, waitingOnEntry(db, id));
  const verdict = entryVerdict(item, verdicts);
  const due = recheckDue(item);
  const cadence = { months: cadenceMonths(item.domain_tags, item.review_cadence), due: approved ? due : null, overdue: approved && !!due && due < new Date().toISOString() };
  const open = openSuggestions(item);
  const alsoReview = mustAlsoReview(item.domain_tags);
  const cleanup = entryCleanup(db, item, detail.roster);
  return { detail, cleanup, outcomes, shipped, use, dates, decided, approved, retired, replacedBy, verdicts, waiting, verdict, cadence, open, alsoReview };
}

export type EntryPage = NonNullable<ReturnType<typeof entryPage>>;
