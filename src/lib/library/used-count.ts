import { countGrouped, groupedNumber } from "@/lib/format/count";

/**
 * D-256. Used: how many times an entry has gone out to a buyer, one number every sort and count reads.
 * Responsive counted each use until the team left it in July 2026 (`RESPONSIVE_FROZEN_ON`), so its
 * count stands for everything up to then. Since then, each bid sent counts once: an RFP sent from
 * Signet with an approved answer citing the entry, or an added proposal that repeats or rewords it
 * (the bids "Sent in N bids" counts, `shipped.ts`). Redrafts, practice RFPs and drafts that only
 * looked at an entry never add. Nothing is written: the number is read from those rows each time.
 */

export interface SentSince {
  /** Distinct bids sent after Responsive stopped counting. */
  bids: number;
  /** When the latest of them went (YYYY-MM-DD). */
  last: string;
}

export interface Used {
  /** Responsive's count plus each bid sent since. */
  total: number;
  responsive: number;
  sent: number;
  /** The later of Responsive's last use and the last bid sent since. */
  last: string | null;
}

export function usedOf(item: { usage_count: number | null; last_used_at: string | null }, sent: SentSince | undefined): Used {
  const responsive = item.usage_count ?? 0;
  const n = sent?.bids ?? 0;
  const last = [item.last_used_at, sent?.last ?? null].filter((d): d is string => !!d).sort((a, b) => a.slice(0, 10).localeCompare(b.slice(0, 10))).at(-1) ?? null;
  return { total: responsive + n, responsive, sent: n, last };
}

/**
 * "61 times (58 in Responsive, 3 bids sent since July)"; a part that is zero is left out. "Since July"
 * rather than "in Signet": an added proposal went out by email or portal, and only its copy is here.
 */
export function usedWords(u: Used, origin: string): string | null {
  if (!u.total) return null;
  const times = countGrouped(u.total, "time");
  const sent = `${countGrouped(u.sent, "bid")} sent since July`;
  if (u.sent && u.responsive) return `${times} (${groupedNumber(u.responsive)} in Responsive, ${sent})`;
  if (u.sent) return `${times} (${sent})`;
  return `${times}${origin === "responsive_export" ? " in Responsive" : ""}`;
}
