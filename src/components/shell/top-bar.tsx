"use client";

import { LoaderCircle } from "lucide-react";
import { Tag } from "@/components/tsi/state-pill";
import { LibraryTabs } from "@/components/library/library-tabs";
import { Breadcrumb } from "./breadcrumb";
import { PaletteTrigger } from "./palette-trigger";
import { useShellState } from "./shell-state";

/** docs/ui/pages/shell.md top bar: breadcrumb, palette trigger, job tray, demo marker. Live across client navigation (audit T-08). */
export function TopBar() {
  const { jobs, demo } = useShellState();
  return (
    <header className="flex h-11 min-w-0 flex-1 items-center gap-3 px-3 lg:px-5">
      <LibraryTabs fallback={<Breadcrumb />} />
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {jobs.length > 0 && (
          <span role="status" className="flex items-center gap-1.5 text-xs font-medium text-activity" title={jobs.join("\n")}>
            <LoaderCircle aria-hidden className="size-3.5 animate-[tsi-spin_900ms_linear_infinite]" />
            <span className="max-w-[28ch] truncate">{jobs.length === 1 ? jobs[0] : `${jobs.length} jobs running`}</span>
          </span>
        )}
        <PaletteTrigger />
        {demo && <Tag>Demo data</Tag>}
      </div>
    </header>
  );
}
