"use client";

import { Menu } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { EvidencePanel } from "@/components/evidence/evidence-panel";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { STAGES } from "@/components/rfp/stages";
import { Rail, type RailProps } from "./rail";
import { clampEvidenceWidth, EVIDENCE_WIDTH, PREF_COOKIES, setPref, type Density } from "./prefs";
import { CommandPalette } from "./command-palette";
import { PaletteProvider, usePalette } from "./palette-context";
import { ShellStateProvider, useShellState } from "./shell-state";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { TourCard } from "./tour-card";
import type { ShellState } from "@/lib/shell/state";

/** Pages that want the width: the rail folds to icons there until someone opens it (design audit UI-03). */
const FOCUS_PAGE = /^\/rfps\/[^/]+\/drafting\/?$/;

/** Nikki's six stages in key order (shell.md Keyboard: 1 to 6 inside an RFP), each at its first view. */
const STAGE_SEGMENTS = STAGES.map((s) => s.sub[0].path);

function typingIn(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !!el.closest("[role=dialog]");
}

function useMediaQuery(query: string, initial: boolean) {
  const [matches, setMatches] = useState(initial);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatches(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return matches;
}

export interface AppShellProps {
  rail: Omit<RailProps, "counts" | "collapsed" | "density" | "onToggleCollapsed" | "onToggleDensity" | "onNavigate" | "inSheet">;
  /** Counts, crumb names and jobs for the first paint; kept live after that (audit T-08). */
  initialState: ShellState;
  initialCollapsed: boolean;
  initialDensity: Density;
  initialEvidenceWidth: number;
  topBar: React.ReactNode;
  children: React.ReactNode;
}

/**
 * docs/ui/pages/shell.md. Rail, top bar, page slot and the global evidence panel.
 * The panel exists only while `?ev=` is set, so Back closes it and a link to
 * evidence can be pasted into a message. Owns ⌘K, `[`, ⌘\, ⌘⇧D, G then T/R/L/I, 1 to 5, ?.
 */
export function AppShell({ initialState, ...props }: AppShellProps) {
  return (
    <ShellStateProvider initial={initialState}>
      <PaletteProvider>
        <Shell {...props} />
      </PaletteProvider>
    </ShellStateProvider>
  );
}

function Shell({ rail: railProps, initialCollapsed, initialDensity, initialEvidenceWidth, topBar, children }: Omit<AppShellProps, "initialState">) {
  const rail = { ...railProps, counts: useShellState().counts };
  const palette = usePalette();
  const setPaletteOpen = palette.setOpen;
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [density, setDensity] = useState<Density>(initialDensity);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [ev, setEv] = useQueryState("ev");
  const lastEv = useRef<string | null>(ev);
  const [width, setWidth] = useState(initialEvidenceWidth);
  const wide = useMediaQuery("(min-width: 1024px)", true);
  // Below 1280 px the evidence panel overlays the page instead of squeezing it (design audit UI-03).
  const roomy = useMediaQuery("(min-width: 1280px)", true);
  const pathname = usePathname();
  const router = useRouter();
  const focusPage = FOCUS_PAGE.test(pathname);
  // On Write the rail starts folded; opening it there lasts for the visit and leaves the saved preference alone.
  const [openOnFocus, setOpenOnFocus] = useState(false);
  const railCollapsed = focusPage ? !openOnFocus : collapsed;

  useEffect(() => {
    if (ev) lastEv.current = ev;
  }, [ev]);

  const toggleCollapsed = useCallback(() => {
    if (focusPage) {
      setOpenOnFocus((o) => !o);
      return;
    }
    setCollapsed((c) => {
      setPref(PREF_COOKIES.rail, c ? "expanded" : "collapsed");
      return !c;
    });
  }, [focusPage]);

  const toggleDensity = useCallback(() => {
    setDensity((d) => {
      const next = d === "compact" ? "comfortable" : "compact";
      setPref(PREF_COOKIES.density, next);
      document.documentElement.dataset.density = next;
      return next;
    });
  }, []);

  // Settings › Display sets density too; keep the rail's toggle label in step.
  useEffect(() => {
    const follow = (e: Event) => setDensity((e as CustomEvent<Density>).detail === "compact" ? "compact" : "comfortable");
    window.addEventListener("tsi:density", follow);
    return () => window.removeEventListener("tsi:density", follow);
  }, []);

  const closePanel = useCallback(() => void setEv(null), [setEv]);

  useEffect(() => {
    let gPressed = 0;
    function onKey(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (mod && e.key === "\\") {
        e.preventDefault();
        void setEv(ev ? null : lastEv.current);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        toggleDensity();
        return;
      }
      if (e.key === "Escape" && ev && document.activeElement?.closest("aside[aria-label=Evidence]")) {
        closePanel();
        return;
      }
      if (mod || e.altKey || typingIn(e.target)) return;
      if (e.key === "[") {
        e.preventDefault();
        toggleCollapsed();
      } else if (e.key === "?") {
        setShortcutsOpen(true);
      } else if (e.key.toLowerCase() === "g") {
        gPressed = Date.now();
      } else if (gPressed && Date.now() - gPressed < 1200) {
        const to = { t: "/today", r: "/rfps", l: "/content", i: "/intake" }[e.key.toLowerCase()];
        gPressed = 0;
        if (to) router.push(to);
      } else if (/^[1-6]$/.test(e.key)) {
        const m = /^\/rfps\/([^/]+)/.exec(pathname);
        // Pages with their own number keys (Write: 1 to 9 opens citations) mark themselves.
        // A form that took the digit (the pursue form's 1 to 5) prevented it first.
        if (m && !e.defaultPrevented && !document.querySelector("[data-owns-number-keys]")) router.push(`/rfps/${m[1]}/${STAGE_SEGMENTS[Number(e.key) - 1]}`);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ev, setEv, closePanel, toggleCollapsed, toggleDensity, pathname, router, setPaletteOpen]);

  const page = (
    <main id="main" tabIndex={-1} className="relative h-full min-w-0 overflow-y-auto px-4 pt-5 pb-10 outline-none sm:px-6 has-[[data-bleed]]:p-0">
      {children}
    </main>
  );

  const panel = <EvidencePanel ev={ev} onClose={closePanel} onSelect={(next) => void setEv(next)} />;

  return (
    <div className="flex h-dvh overflow-hidden">
      <div className="hidden shrink-0 lg:block">
        <Rail {...rail} collapsed={railCollapsed} density={density} onToggleCollapsed={toggleCollapsed} onToggleDensity={toggleDensity} />
      </div>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" showCloseButton={false} className="w-[224px] max-w-[224px] p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <Rail {...rail} collapsed={false} density={density} onToggleDensity={toggleDensity} onNavigate={() => setMobileOpen(false)} inSheet />
        </SheetContent>
      </Sheet>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center border-b border-border bg-surface">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
            className="ml-3 inline-grid size-8 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring lg:hidden"
          >
            <Menu aria-hidden className="size-4" />
          </button>
          {topBar}
        </div>
        <div className="min-h-0 flex-1">
          {/* The page panel stays mounted when the evidence panel opens, so form state survives a citation click. */}
          <Group orientation="horizontal" className="h-full">
            <Panel id="page" minSize="480px">
              {page}
            </Panel>
            {ev && roomy && (
              <>
                <Separator className="relative w-px bg-border outline-none after:absolute after:inset-y-0 after:-left-1 after:w-2 hover:bg-activity focus-visible:bg-focus data-[separator=active]:bg-activity" />
                <Panel
                  id="evidence"
                  defaultSize={`${width}px`}
                  minSize={`${EVIDENCE_WIDTH.min}px`}
                  maxSize={`${EVIDENCE_WIDTH.max}px`}
                  onResize={(size) => {
                    const px = clampEvidenceWidth(size.inPixels);
                    if (px !== width) {
                      setWidth(px);
                      setPref(PREF_COOKIES.evidenceWidth, String(px));
                    }
                  }}
                >
                  {panel}
                </Panel>
              </>
            )}
          </Group>
        </div>
      </div>
      {!roomy && (
        <Sheet open={!!ev} onOpenChange={(open) => !open && closePanel()}>
          <SheetContent
            side={wide ? "right" : "bottom"}
            showCloseButton={false}
            className={cn("p-0", wide ? "data-[side=right]:w-[min(420px,90vw)] data-[side=right]:sm:max-w-none" : "h-[70dvh]")}
          >
            <SheetTitle className="sr-only">Evidence</SheetTitle>
            {panel}
          </SheetContent>
        </Sheet>
      )}
      <Suspense>
        <TourCard />
      </Suspense>
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <CommandPalette />
    </div>
  );
}
