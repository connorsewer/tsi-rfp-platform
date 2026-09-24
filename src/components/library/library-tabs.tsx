"use client";

import { usePathname } from "next/navigation";
import { useShellState } from "@/components/shell/shell-state";
import { SubNav } from "@/components/tsi/sub-nav";

/** Flow review FX-07: the Library's four views as one set of tabs, in place of four rail items. */
const TABS = [
  { href: "/content", label: "Entries", count: null },
  { href: "/content/review", label: "To review", count: "review" },
  { href: "/content/inbox", label: "From RFPs", count: "inbox" },
  { href: "/content/search", label: "Ask", count: null },
] as const;

/** In the top bar on the four views, in place of the breadcrumb; anywhere else the breadcrumb shows. */
export function LibraryTabs({ fallback }: { fallback: React.ReactNode }) {
  const pathname = usePathname();
  const { counts } = useShellState();
  // Only the four views carry the tabs; an entry, a compare or the Word changes page keeps its own header.
  const current = TABS.find((t) => pathname === t.href);
  if (!current) return fallback;
  return (
    <SubNav
      label="Library views"
      className="h-8 min-w-0 shrink"
      items={TABS.map((t) => ({ href: t.href, label: t.label, count: t.count && counts[t.count] > 0 ? counts[t.count] : null, active: t === current }))}
    />
  );
}
