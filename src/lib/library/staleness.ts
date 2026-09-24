import type { JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { policy } from "@/config/policy";
import { plainText } from "@/lib/text/rich";

/**
 * Audit A-05 (D-062). One out-of-date question, asked with this month's date, for the library,
 * rechecks and drafting alike. It is the draft-time read D-034 checked live on 16 passages
 * (stale ones 0.99 to 1.00, current ones 0.01 to 0.78, "founded in 1970" 0.23); the tagging
 * pass's own question, which read the founding year at 0.81, is retired.
 *
 * Every reader asks about the same text, the entry's title and the start of its body, so a read
 * is asked once a month per text: the judge reuses a stored read of the same question and text
 * (A-07), and the entry keeps the latest read in `metadata.stale_read` against its content hash.
 * Pure: the Library list and the item page read it too.
 */

/** Characters of an entry the judge reads: the same slice drafting cites from. */
export const STALE_TEXT_CHARS = 2_000;

/** What the judge reads of an entry, without formatting marks. Drafting's frozen slice starts with the same characters. */
export const staleText = (title: string, body: string) => `${title}\n${plainText(body)}`.slice(0, STALE_TEXT_CHARS);

/** "September 2026". The question changes each month, so a read is never older than its month. */
export function staleMonth(now = new Date()): string {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(now);
}

export function staleQuestion(now = new Date()): JudgeQuestion {
  const month = staleMonth(now);
  return {
    kind: "choice",
    id: "stale",
    question: `As of ${month}, is this library text current or likely stale?`,
    options: ["current", "likely_stale"],
    descriptions: {
      current: `Everything it states as current is likely still true in ${month}; old dates are history (founding year, 'since 1964')`,
      likely_stale: `It states as current a figure, headcount, officeholder, certification or report period dated before ${now.getUTCFullYear() - 1} that has probably changed`,
    },
  };
}

/** The latest read, kept on the entry. */
export interface StaleMark {
  /** The entry's content hash when it was read: an edit makes the read an older text's. */
  content_hash: string;
  at: string;
  month: string;
  probability: number;
  calibrated: boolean;
  ai_run_id: string | null;
}

export interface Staleness {
  probability: number | null;
  /** At or above the line the drafting check uses. */
  stale: boolean;
  at: string;
  calibrated: boolean;
}

interface Source {
  metadata: Record<string, unknown> | null | unknown;
  content_hash?: string | null;
}

/**
 * The entry's out-of-date read of its current text, or null. An entry tagged before D-062 has
 * only the tagging pass's read; it stands until the entry is read again.
 */
export function stalenessOf(item: Source): Staleness | null {
  const m = (item.metadata ?? {}) as { stale_read?: StaleMark; enrichment?: { content_hash?: string; at?: string; out_of_date?: boolean | null; out_of_date_probability?: number | null } };
  const current = (hash: string | undefined) => !item.content_hash || !hash || hash === item.content_hash;
  const mark = m.stale_read;
  if (mark) {
    if (!current(mark.content_hash)) return null;
    return { probability: mark.probability, stale: mark.probability >= policy.drafting.stale_read_accept.value, at: mark.at, calibrated: mark.calibrated };
  }
  const e = m.enrichment;
  if (!e?.at || e.out_of_date == null || !current(e.content_hash)) return null;
  return { probability: e.out_of_date_probability ?? null, stale: e.out_of_date, at: e.at, calibrated: true };
}

/** The read when it says out of date and no review has settled it since. */
export function outOfDateRead(item: Source & { last_reviewed_at: string | null }): Staleness | null {
  const s = stalenessOf(item);
  return s?.stale && (!item.last_reviewed_at || s.at > item.last_reviewed_at) ? s : null;
}
