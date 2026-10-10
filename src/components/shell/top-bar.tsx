"use client";

import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { Tag } from "@/components/tsi/state-pill";
import { AskButton } from "@/components/ask/ask-button";
import { Breadcrumb } from "./breadcrumb";
import { PaletteTrigger } from "./palette-trigger";
import { useShellState } from "./shell-state";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/tsi/tip";

/** docs/ui/pages/shell.md top bar: breadcrumb, palette trigger, Ask (while it is on), job tray, demo and staging markers. Live across client navigation (audit T-08). */
export function TopBar({ staging = false }: { staging?: boolean }) {
  const { jobs, demo } = useShellState();
  // Audit SH-32: the demo marker is a workspace fact, so it sits with the workspace settings, not on every page.
  const settings = /^\/(settings|policy)(\/|$)/.test(usePathname());
  return (
    <header className="flex h-11 min-w-0 flex-1 items-center gap-3 px-3 lg:px-5">
      <Suspense>
        <Breadcrumb />
      </Suspense>
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {/* Design audit B10: the live region is always there, so the first job is heard; idle, it is visually hidden and out of the row's gap. */}
        <span role="status" className={jobs.length > 0 ? "flex items-center gap-1.5 text-meta text-activity" : "sr-only"}>
          {jobs.length > 0 && (
            <>
              <Spinner tray className="size-3.5" />
              <span className="max-w-[28ch] truncate" title={jobs.join("\n")}>
                {jobs.length === 1 ? jobs[0] : `${jobs.length} jobs running`}
              </span>
            </>
          )}
        </span>
        {/* Before the search, so ⌘K sits in the same place on every page (audit U3-09). */}
        {demo && settings && <Tag>Demo data</Tag>}
        <PaletteTrigger />
        <AskButton />
        {/* Unlike demo data, the staging copy is marked on every page: work done there never reaches the live site (D-104). */}
        {staging && (
          <Tag className="bg-surface-selected text-link">
            <Tip plain text={"Staging copy. Changes here don't reach the live site."}><span>Staging</span></Tip>
          </Tag>
        )}
      </div>
    </header>
  );
}
