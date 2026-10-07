"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { SubNav } from "@/components/tsi/sub-nav";
import { INSIGHTS_VIEWS } from "./views";


/** Insights' views, in the section tab row (shell/section-tabs.tsx), as the Library's are. */
export function InsightsTabs() {
  const pathname = usePathname();
  if (pathname !== "/insights") return null;
  return (
    <Suspense>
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
      rule={false}
      items={INSIGHTS_VIEWS.map((v) => ({ href: v.key === "leadership" ? "/insights" : `/insights?view=${v.key}`, label: v.label, active: v === current }))}
    />
  );
}
