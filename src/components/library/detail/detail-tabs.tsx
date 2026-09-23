"use client";

import { Tabs } from "@base-ui/react/tabs";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useEffect } from "react";
import { typingIn } from "../keys";

export const DETAIL_TABS = ["content", "evidence", "usage", "reviews"] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];

const LABELS: Record<DetailTab, string> = { content: "Content", evidence: "Evidence", usage: "Usage", reviews: "Reviews" };


/**
 * content-detail.md tabs, `?tab=` in the URL (shallow: the server already rendered every panel).
 * 1 to 4 switch tabs. `actions` sits at the right end of the tab line.
 */
export function DetailTabs({
  counts,
  panels,
  actions,
  side,
}: {
  counts: Partial<Record<DetailTab, number>>;
  panels: Record<DetailTab, React.ReactNode>;
  actions?: React.ReactNode;
  /** The governance column, beside every tab. */
  side?: React.ReactNode;
}) {
  const [tab, setTab] = useQueryState("tab", parseAsStringLiteral(DETAIL_TABS).withDefault("content"));

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      const n = Number(e.key);
      if (n >= 1 && n <= DETAIL_TABS.length) void setTab(DETAIL_TABS[n - 1]);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setTab]);

  return (
    <Tabs.Root value={tab} onValueChange={(v) => void setTab(v as DetailTab)}>
      <div className="flex items-center gap-3 border-b border-border">
        <Tabs.List aria-label="Item views" className="flex gap-1">
          {DETAIL_TABS.map((t) => (
            <Tabs.Tab
              key={t}
              value={t}
              className="-mb-px flex h-10 items-center gap-1.5 border-b-2 border-transparent px-2 text-[13px] font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus data-active:border-foreground data-active:text-foreground"
            >
              {LABELS[t]}
              {counts[t] !== undefined && <span className="text-xs font-normal text-tertiary tabular-nums">{counts[t]}</span>}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {actions && <div className="ml-auto flex items-center gap-2 pb-1.5">{actions}</div>}
      </div>
      <div className="@container">
        <div className="grid grid-cols-[minmax(0,1fr)_300px] gap-8 @max-[52rem]:grid-cols-1">
          <div className="min-w-0">
            {DETAIL_TABS.map((t) => (
              <Tabs.Panel key={t} value={t} className="pt-5 outline-none">
                {panels[t]}
              </Tabs.Panel>
            ))}
          </div>
          {side && <aside aria-label="Governance" className="pt-5">{side}</aside>}
        </div>
      </div>
    </Tabs.Root>
  );
}
