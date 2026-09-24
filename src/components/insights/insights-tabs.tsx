"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { SubNav } from "@/components/tsi/sub-nav";
import { INSIGHTS_VIEWS } from "./views";


/**
 * Audit 2 IN-11: Insights' views sit in the top bar, as the Library's do, instead of under a
 * page heading (about 120 px before the first figure). Anywhere else the breadcrumb shows.
 */
export function InsightsTabs({ fallback }: { fallback: React.ReactNode }) {
  const pathname = usePathname();
  if (pathname !== "/insights") return fallback;
  return (
    <Suspense fallback={fallback}>
      <Tabs />
    </Suspense>
  );
}

function Tabs() {
  const raw = useSearchParams().get("view");
  const current = INSIGHTS_VIEWS.find((v) => v.key === raw) ?? INSIGHTS_VIEWS[0];
  return (
    <SubNav
      label="Insights views"
      className="h-8 min-w-0 shrink overflow-x-auto [scrollbar-width:none]"
      items={INSIGHTS_VIEWS.map((v) => ({ href: v.key === "leadership" ? "/insights" : `/insights?view=${v.key}`, label: v.label, active: v === current }))}
    />
  );
}
