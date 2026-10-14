"use client";

import { usePathname } from "next/navigation";
import { useShellState } from "@/components/shell/shell-state";
import { SubNav } from "@/components/tsi/sub-nav";

/**
 * Flow review FX-07: the Library's views as one set of tabs, in place of rail items. Audit 2 P4:
 * Ask is not a tab; it is "Draft an answer from these" on a search of the entries. Audit A5-22:
 * Facts and Owners are tabs too, always there, not only links that vanish at zero.
 */
const TABS = [
  { href: "/content", label: "Entries", count: null },
  { href: "/content/review", label: "To review", count: "review" },
  { href: "/content/inbox", label: "From RFPs", count: "inbox" },
  { href: "/content/facts", label: "Facts", count: null },
  { href: "/content/owners", label: "Owners", count: null },
] as const;

/** The Library's views, in the section tab row (shell/section-tabs.tsx) on those views only. */
export function LibraryTabs() {
  const pathname = usePathname();
  const { counts } = useShellState();
  // Only the views carry the tabs; an entry, a compare or the Word changes page keeps its own header.
  // Rule 20 (change 20): the search is a view of the entries, so it keeps the row with Entries marked.
  const current = TABS.find((t) => pathname === t.href) ?? (pathname === "/content/search" ? TABS[0] : undefined);
  if (!current) return null;
  return (
    <SubNav
      label="Library views"
      rule={false}
      items={TABS.map((t) => ({ href: t.href, label: t.label, count: t.count && counts[t.count] > 0 ? counts[t.count] : null, active: t === current }))}
    />
  );
}
