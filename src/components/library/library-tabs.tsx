"use client";

import { useAddress } from "@/components/shell/address";
import { useShellState } from "@/components/shell/shell-state";
import { SubNav } from "@/components/tsi/sub-nav";

/**
 * The Library's views as one set of tabs, in place of rail items. Ask is not a tab; it is "Draft an answer from these" on a search of the entries. Facts and Owners are tabs too, always there, not only links that vanish at zero.
 */
const TABS = [
  { href: "/content", label: "Entries", count: null },
  { href: "/content/review", label: "To review", count: "review" },
  { href: "/content/inbox", label: "From RFPs", count: "inbox" },
  { href: "/content/facts", label: "Facts", count: null },
  { href: "/content/owners", label: "Experts", count: null },
] as const;

/** The Library views that are not an entry's id, so `/content/<id>` is an entry. */
// A new /content/<view> route must be added here, or its page is read as an entry (and /content/<view> would show the entry tab row).
const NOT_ENTRY = new Set(["review", "inbox", "facts", "owners", "search", "changes", "export", "hits", "word"]);

/** An entry's own page, `/content/<id>`: a page under Entries, so it keeps the row with Entries marked (rule 16). */
export const isEntryPath = (pathname: string) => {
  const m = /^\/content\/([^/]+)$/.exec(pathname);
  return !!m && !NOT_ENTRY.has(m[1]);
};

/** The Library's views, in the section tab row (shell/section-tabs.tsx) on those views only. */
export function LibraryTabs() {
  // The address in the bar, as SectionTabs reads it: on a missing entry's 404 the server path is internal (L-9 made /content/<id> carry the row).
  const pathname = useAddress();
  const { counts } = useShellState();
  // Only the views carry the tabs; a compare or the Word changes page keeps its own header.
  // Rule 20: the search is a view of the entries, so it keeps the row with Entries marked. So does an entry (L-9).
  const current = TABS.find((t) => pathname === t.href) ?? (pathname === "/content/search" || isEntryPath(pathname) ? TABS[0] : undefined);
  if (!current) return null;
  return (
    <SubNav
      label="Library views"
      rule={false}
      items={TABS.map((t) => ({ href: t.href, label: t.label, count: t.count && counts[t.count] > 0 ? counts[t.count] : null, active: t === current }))}
    />
  );
}
