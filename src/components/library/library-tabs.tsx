"use client";

import { useAddress } from "@/components/shell/address";
import { useShellState } from "@/components/shell/shell-state";
import { SubNav } from "@/components/tsi/sub-nav";

/** Facts and Owners are always tabs, never links that vanish at zero. */
const TABS = [
  { href: "/content", label: "Entries", count: null },
  { href: "/content/review", label: "To review", count: "review" },
  { href: "/content/inbox", label: "From RFPs", count: "inbox" },
  { href: "/content/facts", label: "Facts", count: null },
  { href: "/content/owners", label: "Experts", count: null },
] as const;

/** So `/content/<id>` is an entry. */
// A new /content/<view> route must be added here, or its page is read as an entry.
const NOT_ENTRY = new Set(["review", "inbox", "facts", "owners", "search", "changes", "export", "hits", "word"]);

/** Rule 16. */
export const isEntryPath = (pathname: string) => {
  const m = /^\/content\/([^/]+)$/.exec(pathname);
  return !!m && !NOT_ENTRY.has(m[1]);
};

export function LibraryTabs() {
  // On a missing entry's 404 the server path is internal (L-9).
  const pathname = useAddress();
  const { counts } = useShellState();
  // Rule 20; L-9.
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
