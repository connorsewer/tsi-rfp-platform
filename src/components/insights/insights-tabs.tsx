"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { SubNav } from "@/components/tsi/sub-nav";
import { useShellState } from "@/components/shell/shell-state";
import { useInsightsAdd } from "./add-provider";
import { INSIGHTS_VIEWS } from "./views";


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
  const mine = useInsightsAdd().on;
  const { counts } = useShellState();
  const views = INSIGHTS_VIEWS.filter((v) => v.key !== "mine" || mine);
  const current = views.find((v) => v.key === raw) ?? views[0];
  return (
    <SubNav
      label="Insights views"
      rule={false}
      items={views.map((v) => ({ href: v.key === "leadership" ? "/insights" : `/insights?view=${v.key}`, label: v.label, count: v.key === "fix" && counts.fix > 0 ? counts.fix : null, active: v === current }))}
    />
  );
}
