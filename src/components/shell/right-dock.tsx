"use client";

import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { Segmented } from "@/components/tsi/sub-nav";

/**
 * The right dock (writer view W1, Ask UI v9): one panel in the shell's evidence slot that holds
 * Evidence and, from Ask step 1, Ask. Each tab owns its own query state (`?ev=`, `?ask=`) and is
 * open while that state is set; the strip shows only when more than one is open. Every open tab
 * stays mounted, so switching never loses a conversation or a scrolled source. The tab opened
 * last is in front, so a citation brings Evidence forward even from behind Ask.
 */

export type DockTabId = "evidence" | "ask";

export interface DockTab {
  id: DockTabId;
  label: string;
  content: ReactNode;
}

interface Dock {
  open: boolean;
  /** Opens a source in Evidence and brings it to the front, even when Evidence already holds that source. */
  showEvidence: (ev: string) => void;
}

const DockContext = createContext<Dock | null>(null);

/** Whether the dock is open beside the page. The Document folds its margin notes while it is. */
export function useDockOpen(): boolean {
  return useContext(DockContext)?.open ?? false;
}

/** The shell's way to open a source in Evidence, in front. Null outside the shell. */
export function useShowEvidence(): ((ev: string) => void) | null {
  return useContext(DockContext)?.showEvidence ?? null;
}

export function DockProvider({ open, showEvidence, children }: Dock & { children: ReactNode }) {
  const dock = useMemo(() => ({ open, showEvidence }), [open, showEvidence]);
  return <DockContext.Provider value={dock}>{children}</DockContext.Provider>;
}

/** The rail's widths (rail.tsx) and the narrowest the page may get beside the dock before the rail gives way. */
export const RAIL_PX = { expanded: 216, folded: 52 } as const;
/** D-206: the work panel sits 8 px in from the window's right edge, inside a 1 px border each side. */
export const SHELL_INSET_PX = 10;
export const PAGE_FLOOR_PX = 640;

/**
 * D-198 (DESIGN.md rule 5): while the dock sits beside the page and would leave it under 640 px, an
 * expanded rail folds to 52. At full size the dock covers the page, so the rail stays as it was.
 */
export function railFolds({ windowPx, dockPx, docked, full }: { windowPx: number; dockPx: number; docked: boolean; full: boolean }): boolean {
  return docked && !full && windowPx - RAIL_PX.expanded - SHELL_INSET_PX - dockPx < PAGE_FLOOR_PX;
}

/** The tab to show: the one asked for when it is open, else the first open one. */
export function shownTab(tabs: readonly Pick<DockTab, "id">[], active: DockTabId | null): DockTabId | null {
  return tabs.find((t) => t.id === active)?.id ?? tabs[0]?.id ?? null;
}

/** What the dock holds: the source in `?ev=` and the conversation in `?ask=`. */
export interface DockState {
  ev: string | null;
  ask: string | null;
}

/**
 * The tab in front once the dock's state changes: the one opened last. A source opened (or another
 * one) brings Evidence forward, and Ask opened brings Ask forward. Anything else, such as a
 * conversation named by its first turn or a tab closed, leaves the front where it was.
 */
export function frontTab(before: DockState, after: DockState, active: DockTabId | null): DockTabId | null {
  if (after.ev && after.ev !== before.ev) return "evidence";
  if (after.ask && !before.ask) return "ask";
  return active;
}

/**
 * What ⌘\ does: closes Evidence while it is in front, brings it forward while it is behind Ask,
 * and opens the last source while it is closed. Null when there is nothing to open.
 */
/**
 * ⌘\ on Evidence. Open (a source, or the empty panel): close it from the front, bring it forward from behind Ask.
 * Closed: reopen the last source, or, with nothing cited yet, the empty panel that says how to fill it (DESIGN.md Ask › Keys).
 */
export function evidenceKey({ ev, open = false, shown, last }: { ev: string | null; open?: boolean; shown: DockTabId | null; last: string | null }): { act: "close" } | { act: "front" } | { act: "open"; ev: string } | { act: "open-empty" } {
  if (ev || open) return shown === "evidence" ? { act: "close" } : { act: "front" };
  return last ? { act: "open", ev: last } : { act: "open-empty" };
}

/**
 * Where focus goes once Evidence closes. Closed from inside the dock (Esc, its
 * close button), focus goes back to what opened it while that is still on the page, else to Ask's
 * composer when Ask is behind, else to the page. Closed from anywhere else, focus stays where the
 * person put it, unless it fell to the body (Back closed it): then Ask's composer, else the page.
 */
export function evidenceCloseFocus({ fromDock, lost, opener, askOpen }: { fromDock: boolean; lost: boolean; opener: boolean; askOpen: boolean }): "opener" | "composer" | "main" | "stay" {
  if (fromDock) return opener ? "opener" : askOpen ? "composer" : "main";
  if (!lost) return "stay";
  return askOpen ? "composer" : "main";
}

/**
 * `]` between the page and the dock. From the page it moves into the tab in
 * front and remembers where it came from; from the dock it goes back there, and does nothing when
 * focus never came from the page. With nothing open it only says so.
 */
export function dockKey({ open, inDock, back }: { open: boolean; inDock: boolean; back: boolean }): "say" | "into" | "back" | "none" {
  if (!open) return "say";
  if (!inDock) return "into";
  return back ? "back" : "none";
}

/** `compact` (Ask at full size): the strip hugs its labels at the left rather than stretching across the workspace. */
export function RightDock({ tabs, active, onActivate, compact = false }: { tabs: DockTab[]; active: DockTabId | null; onActivate: (id: DockTabId) => void; compact?: boolean }) {
  const shown = shownTab(tabs, active);
  const root = useRef<HTMLDivElement>(null);
  // How the strip was last used, so a switch by click settles in and one by key doesn't.
  const via = useRef<"click" | "key">("key");
  const settle = useRef(false);

  // Focus never stays in a tab that went behind: it moves to the tab in front, to its composer when it has one.
  // A tab switched by a click settles from a 3 px blur over dur-1 (Ask UI, One dock); by a key it changes at once.
  // A layout effect, so focus is still on the tab that went behind when this reads it, before the browser drops it to the body.
  useLayoutEffect(() => {
    const tab = root.current?.querySelector<HTMLElement>(`[data-dock-tab="${shown}"]`);
    if (!tab) return;
    const focus = document.activeElement;
    if (focus && [...(root.current?.querySelectorAll("[data-dock-tab][hidden]") ?? [])].some((behind) => behind.contains(focus))) {
      (tab.querySelector<HTMLElement>("[data-dock-focus]") ?? tab).focus({ preventScroll: true });
    }
    if (settle.current) tab.animate([{ opacity: 0, filter: "blur(3px)" }, { opacity: 1, filter: "blur(0px)" }], { duration: 120, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    settle.current = false;
  }, [shown]);

  if (!shown) return null;
  return (
    <div ref={root} data-dock className="flex h-full min-w-0 flex-col bg-surface">
      {tabs.length > 1 && (
        <div className="shrink-0 border-b border-border px-3 py-2" onPointerDown={() => (via.current = "click")} onKeyDown={() => (via.current = "key")}>
          <Segmented
            wide={!compact}
            label="Dock"
            options={tabs.map((t) => ({ value: t.id, label: t.label }))}
            value={shown}
            onValueChange={(id) => {
              settle.current = via.current === "click";
              onActivate(id);
            }}
          />
        </div>
      )}
      {tabs.map((t) => (
        <div key={t.id} data-dock-tab={t.id} tabIndex={-1} hidden={t.id !== shown} className="min-h-0 flex-1 outline-none">
          {t.content}
        </div>
      ))}
    </div>
  );
}
