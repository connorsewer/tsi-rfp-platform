"use client";

import { createContext, useContext, type ReactNode } from "react";
import { Segmented } from "@/components/tsi/sub-nav";

/**
 * The right dock (writer view W1, Ask UI v9): one panel in the shell's evidence slot that holds
 * Evidence and, from Ask step 1, Ask. Each tab owns its own query state (`?ev=`, `?ask=`) and is
 * open while that state is set; the strip shows only when more than one is open. Every open tab
 * stays mounted, so switching never loses a conversation or a scrolled source.
 */

export type DockTabId = "evidence" | "ask";

export interface DockTab {
  id: DockTabId;
  label: string;
  content: ReactNode;
}

const DockOpen = createContext(false);

/** Whether the dock is open beside the page. The Document folds its margin notes while it is. */
export function useDockOpen(): boolean {
  return useContext(DockOpen);
}

export function DockOpenProvider({ open, children }: { open: boolean; children: ReactNode }) {
  return <DockOpen.Provider value={open}>{children}</DockOpen.Provider>;
}

/** The tab to show: the one asked for when it is open, else the first open one. */
export function shownTab(tabs: readonly DockTab[], active: DockTabId | null): DockTabId | null {
  return tabs.find((t) => t.id === active)?.id ?? tabs[0]?.id ?? null;
}

export function RightDock({ tabs, active, onActivate }: { tabs: DockTab[]; active: DockTabId | null; onActivate: (id: DockTabId) => void }) {
  const shown = shownTab(tabs, active);
  if (!shown) return null;
  return (
    <div className="flex h-full min-w-0 flex-col bg-surface">
      {tabs.length > 1 && (
        <div className="shrink-0 border-b border-border px-3 py-2">
          <Segmented wide label="Dock" options={tabs.map((t) => ({ value: t.id, label: t.label }))} value={shown} onValueChange={onActivate} />
        </div>
      )}
      {tabs.map((t) => (
        <div key={t.id} hidden={t.id !== shown} className="min-h-0 flex-1">
          {t.content}
        </div>
      ))}
    </div>
  );
}
