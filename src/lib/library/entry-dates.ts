/**
 * D-257. The four dates an entry's page lists under Dates: last used, created, last reviewed and
 * last updated. Every one is read from what is already stored; nothing is written.
 */

/** Where an entry's rows arrive from an import, so its row date is the day Signet took it in, not the day it was written. */
const IMPORTED = new Set(["responsive_export", "library_doc", "kb_wiki", "facts_registry", "document_library"]);
/** Where an entry's use and review dates came from Responsive (its export, or the library document made from it). */
const RESPONSIVE = new Set(["responsive_export", "library_doc"]);

export interface EntryDates {
  /** D-256's last use: the later of Responsive's last use and the last bid sent since. */
  used: string | null;
  /** The last use is Responsive's, from before Signet: no bid has gone out with it since. */
  usedInResponsive: boolean;
  /** When the entry was written: its source's Created date, else the day it was written in Signet. */
  created: string | null;
  /** An imported entry whose source gives no Created date: the day Signet took it in, said as such. */
  added: string | null;
  /** The last trust decision or recheck (or the source's own review date before any). */
  reviewed: string | null;
  /** The review date is the source's own: no one has decided its trust in Signet. */
  reviewedInResponsive: boolean;
  /** The later of the source's Last Updated date and the latest change to its words in Signet. */
  updated: string | null;
}

interface DatedItem {
  origin: string;
  created_at: string;
  last_reviewed_at: string | null;
  /** Set by a trust decision in Signet, never by an import. */
  approver_id: string | null;
  metadata: Record<string, unknown> | null;
}

const latest = (dates: Array<string | null | undefined>) =>
  dates.filter((d): d is string => typeof d === "string" && d.length > 0).sort((a, b) => a.slice(0, 10).localeCompare(b.slice(0, 10))).at(-1) ?? null;

/** `versions` is the entry's word history (`content_item_versions`); `used` is D-256's `Used`. */
export function entryDates(item: DatedItem, versions: Array<{ version: number; via: string; created_at: string }>, used: { last: string | null; sent: number }): EntryDates {
  const m = item.metadata ?? {};
  const own = typeof m.created_date === "string" && m.created_date ? m.created_date : null;
  const imported = IMPORTED.has(item.origin) && !m.uploaded;
  // An import writes no version until the first edit, which saves the imported words as the row it started
  // from, stamped with the edit's time: so only versions a person or Ask wrote count as changes here.
  const edited = versions.filter((v) => v.via !== "import").map((v) => v.created_at);
  const responsive = RESPONSIVE.has(item.origin);
  return {
    used: used.last,
    usedInResponsive: responsive && !!used.last && !used.sent,
    created: own ?? (imported ? null : item.created_at),
    added: own || !imported ? null : item.created_at,
    reviewed: item.last_reviewed_at,
    reviewedInResponsive: responsive && !!item.last_reviewed_at && !item.approver_id,
    updated: latest([typeof m.responsive_updated === "string" ? m.responsive_updated : null, ...edited]),
  };
}

/** Responsive's own tags and collection on the entry, once each: the export writes the same text as `tags` and `library_tags`. */
export function sourceTags(metadata: Record<string, unknown> | null): string[] {
  const m = metadata ?? {};
  const words = [m.collections, m.library_tags, m.tags]
    .flatMap((t) => (Array.isArray(t) ? t : typeof t === "string" ? t.split(/[;\n]/) : []))
    .map((t) => String(t).trim())
    .filter(Boolean);
  const seen = new Set<string>();
  return words.filter((w) => (seen.has(w.toLowerCase()) ? false : (seen.add(w.toLowerCase()), true)));
}
