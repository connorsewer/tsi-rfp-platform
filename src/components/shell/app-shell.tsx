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
import { useKeys } from "./keymap";
import { PaletteProvider, usePalette } from "./palette-context";
import { ShellStateProvider, useShellState } from "./shell-state";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { TourCard } from "./tour-card";
import { DockOpenProvider, RightDock, type DockTab, type DockTabId } from "./right-dock";
import { GuideDialog } from "./guide-dialog";
import { PageHint } from "./page-hint";
import type { ShellState } from "@/lib/shell/state";
import { SectionTabs } from "./section-tabs";

/** Nikki's six stages in key order (shell.md Keyboard: 1 to 6 inside an RFP), each at its first view. */
const STAGE_SEGMENTS = STAGES.map((s) => s.sub[0].path);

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
 * docs/ui/pages/shell.md. Rail, top bar, page slot and the right dock (right-dock.tsx).
 * The dock exists only while one of its tabs is open (`?ev=` for Evidence), so Back closes
 * it and a link to evidence can be pasted into a message. Registers ⌘K, `[`, ⌘\, ⌘⇧D, G then T/R/L/I, 1 to 6 and ? with the keymap (docs/ui/interaction.md).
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
  // Audit RF-29: the rail keeps the person's choice on every page, so the header never jumps between stages.
  const railCollapsed = collapsed;

  useEffect(() => {
    if (ev) lastEv.current = ev;
  }, [ev]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((c) => {
      setPref(PREF_COOKIES.rail, c ? "expanded" : "collapsed");
      return !c;
    });
  }, []);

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

  const stageKeys = STAGE_SEGMENTS.map((segment, i) => ({
    keys: String(i + 1),
    label: i === 0 ? "Go to a stage (1 to 6)" : undefined,
    enabled: /^\/rfps\/[^/]+/.test(pathname),
    run: () => {
      const m = /^\/rfps\/([^/]+)/.exec(pathname);
      if (!m) return false;
      router.push(`/rfps/${m[1]}/${segment}`);
    },
  }));

  useKeys(
    [
      { keys: "mod+k", label: "Search RFPs, answers and acts", run: () => setPaletteOpen(true) },
      { keys: "?", label: "The keys that work on this page", run: () => setShortcutsOpen(true) },
      { keys: "[", label: "Collapse or expand the rail", run: toggleCollapsed },
      { keys: "mod+\\", label: "Open or close the evidence panel", run: () => void setEv(ev ? null : lastEv.current) },
      { keys: "mod+shift+d", label: "Compact or comfortable rows", run: toggleDensity },
      {
        keys: "escape",
        run: () => {
          if (!ev || !document.activeElement?.closest("aside[aria-label=Evidence]")) return false;
          closePanel();
        },
      },
      ...(
        [
          ["t", "/today", "Go to Today"],
          ["r", "/rfps", "Go to RFPs"],
          ["l", "/content", "Go to the Library"],
          ["i", "/intake", "Go to Intake"],
        ] as const
      ).map(([k, to, label]) => ({ keys: `g ${k}`, label, run: () => router.push(to) })),
      ...stageKeys,
    ],
    { layer: "global", group: "Everywhere" },
  );

  const page = (
    <main id="main" tabIndex={-1} className="@container relative h-full min-w-0 overflow-y-auto px-4 pt-5 pb-10 outline-none sm:px-6 has-[[data-bleed]]:p-0">
      {children}
    </main>
  );

  // Ask step 1 adds its tab here, open while `?ask=` is set.
  const tabs: DockTab[] = ev ? [{ id: "evidence", label: "Evidence", content: <EvidencePanel ev={ev} onClose={closePanel} onSelect={(next) => void setEv(next)} /> }] : [];
  const [activeTab, setActiveTab] = useState<DockTabId | null>(null);
  const docked = tabs.length > 0;
  const panel = <RightDock tabs={tabs} active={activeTab} onActivate={setActiveTab} />;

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
        <SectionTabs />
        <Suspense>
          <PageHint />
        </Suspense>
        <div className="min-h-0 flex-1">
          {/* The page panel stays mounted when the evidence panel opens, so form state survives a citation click. */}
          <Group orientation="horizontal" className="h-full">
            <Panel id="page" minSize="480px">
              <DockOpenProvider open={docked}>{page}</DockOpenProvider>
            </Panel>
            {docked && roomy && (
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
        <Sheet open={docked} onOpenChange={(open) => !open && closePanel()}>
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
        <GuideDialog />
      </Suspense>
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <CommandPalette />
    </div>
  );
}
