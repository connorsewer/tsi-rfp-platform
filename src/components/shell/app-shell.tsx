"use client";

import { Menu } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAddress } from "@/components/shell/address";
import { useQueryState } from "nuqs";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { toast } from "sonner";
import { greetMark } from "@/components/ask/agent-mark";
import { AskPanel } from "@/components/ask/ask-panel";
import { NEW_CONVERSATION, OPEN_ASK, type AskOpening } from "@/components/ask/open-ask";
import { EvidencePanel } from "@/components/evidence/evidence-panel";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useDragSheet } from "@/components/tsi/drag-sheet";
import { usePlatformKeys } from "@/components/tsi/kbd-hint";
import { matches, parseChord } from "@/lib/keys/chord";
import { cn } from "@/lib/utils";
import { shownStages } from "@/components/rfp/stages";
import { useTeamFeatures } from "@/components/policy/policy-provider";
import { Rail, type RailProps } from "./rail";
import { clampEvidenceWidth, EVIDENCE_WIDTH, PREF_COOKIES, readPref, setPref, type Density, type Screen } from "./prefs";
import { CommandPalette } from "./command-palette";
import { useKeys } from "./keymap";
import { AskLaunchProvider } from "@/components/ask/ask-button";
import { PaletteProvider, usePalette } from "./palette-context";
import { ShellStateProvider, useShellReload, useShellState } from "./shell-state";
import { useAskAway } from "./away";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { TourCard } from "./tour-card";
import { firstDock, nextDock, placeOf, type DockSeen, type Traversal } from "./keep-dock";
import { DockProvider, dockKey, evidenceCloseFocus, evidenceKey, frontTab, railFolds, RightDock, shownTab, type DockState, type DockTab, type DockTabId } from "./right-dock";
import { GuideDialog } from "./guide-dialog";
import { workspaceAt } from "@/lib/shell/workspace";
import type { ShellState } from "@/lib/shell/state";
import { SectionTabs } from "./section-tabs";

/** Nikki's six stages in key order (shell.md Keyboard: 1 to 6 inside an RFP), each at its first view. */

// The latest Back or Forward and the place it went to, noted as the press happens. A capture
// listener on window runs ahead of the router's own, so the render that brings that URL can tell a
// press of Back from a link (the router renders the new URL before any state set here would).
let traversal: Traversal = { n: 0, place: "" };
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => (traversal = { n: traversal.n + 1, place: placeOf(window.location.pathname, new URLSearchParams(window.location.search)) }), { capture: true });
}

/** Whether the query matches, `initial` until the browser has been asked; `known` says it has, or that `initial` was remembered from this browser. */
function useMediaQuery(query: string, initial: boolean, remembered = false): { matches: boolean; known: boolean } {
  const [state, setState] = useState({ matches: initial, known: remembered });
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setState({ matches: m.matches, known: true });
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return state;
}

export interface AppShellProps {
  rail: Omit<RailProps, "counts" | "rfps" | "rfpsAll" | "conversations" | "collapsed" | "density" | "onToggleCollapsed" | "onToggleDensity" | "onNavigate" | "inSheet">;
  /** Counts, crumb names and jobs for the first paint; kept live after that. */
  initialState: ShellState;
  initialCollapsed: boolean;
  initialDensity: Density;
  initialEvidenceWidth: number;
  /** D-556. The width this browser had last time, from its cookie, so the first draw matches the screen. Unset on a first visit. */
  initialScreen?: Screen;
  /** Ask's tab is in the dock (lib/ask/flag.ts). Off, Ask ships dark: no tab, no ⌘J, and openAsk does nothing. */
  ask?: boolean;
  topBar: React.ReactNode;
  /** One line above the top bar while a super admin sees the app as a writer (view-as.tsx). */
  banner?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * docs/ui/pages/shell.md. Rail, top bar, page slot and the right dock (right-dock.tsx).
 * The dock exists only while one of its tabs is open (`?ev=` for Evidence, `?ask=` for Ask), so
 * Back closes it and a link to evidence can be pasted into a message. Registers ⌘K, `[`, `]`, ⌘\, ⌘⇧D, G then T/R/L/I, 1 to 6 and ? with the keymap (docs/ui/interaction.md), and ⌘J and ⌘⇧J for Ask.
 * Ask at full size (`?askv=full`) is the same dock over the whole content area, with the page kept
 * mounted and inert behind it, so nothing on either side is lost going back. With room enough
 * (lib/shell/workspace.ts) the dock takes the left 948 px instead and the page beside it stays
 * live as the canvas, inert only while a table opened wide lies over it.
 */
/** A dock tab opened by a click fades in from 8 px over dur-2 (DESIGN.md, motion); under reduced motion it only fades. */
function fadeDockTab(id: DockTabId) {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const tab = document.querySelector<HTMLElement>(`[data-dock-tab="${id}"]`);
  // D-228: Ask opened by a click also gets Signet's hello on its empty state; a key opens it still.
  if (id === "ask") greetMark(tab);
  tab
    ?.animate(still ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateX(8px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" });
}

export function AppShell({ initialState, ...props }: AppShellProps) {
  return (
    <ShellStateProvider initial={initialState}>
      <PaletteProvider>
        <Shell {...props} />
      </PaletteProvider>
    </ShellStateProvider>
  );
}

function Shell({ rail: railProps, initialCollapsed, initialDensity, initialEvidenceWidth, initialScreen, ask = false, topBar, banner, children }: Omit<AppShellProps, "initialState">) {
  const shellState = useShellState();
  const team = useTeamFeatures();
  const rail = { ...railProps, counts: shellState.counts, rfps: shellState.railRfps, rfpsAll: shellState.railRfpsAll, conversations: ask ? shellState.railConversations : [] };
  // While something in Ask waits on the person, opening Ask (the button with its dot, or ⌘J) opens that conversation.
  const waiting = shellState.askWaiting;
  const palette = usePalette();
  const setPaletteOpen = palette.setOpen;
  const paletteOpen = palette.open;
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [density, setDensity] = useState<Density>(initialDensity);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [ev, setEv] = useQueryState("ev");
  const lastEv = useRef<string | null>(ev);
  // The conversation open in the Ask tab (`NEW_CONVERSATION` until its first turn), and what it was opened with.
  const [, setAskId] = useQueryState("ask");
  const [, setAskv] = useQueryState("askv");
  // Ask follows the person. A move to another page lands without `ask`; the shell holds the
  // conversation and puts the keys back by a replace (keep-dock.ts), so the panel stays as it was.
  const pathname = useAddress();
  const search = useSearchParams();
  const [seen, setSeen] = useState<DockSeen>(() => firstDock({ pathname, search, traversal }));
  const dock = nextDock(seen, { pathname, search, traversal });
  if (dock !== seen) setSeen(dock);
  const askId = dock.ask;
  const askv = dock.askv;
  useEffect(() => {
    if (!dock.carrying || !dock.ask) return;
    // One replace with both keys, shallow: no new history entry, no server round trip, and the page
    // keeps its scroll. State is null so Next folds in its own and tells useSearchParams (state
    // carrying Next's own `__NA` mark is taken for Next's own call and not synced).
    const url = new URL(window.location.href);
    url.searchParams.set("ask", dock.ask);
    if (dock.askv) url.searchParams.set("askv", dock.askv);
    else url.searchParams.delete("askv");
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [dock]);
  const [opening, setOpening] = useState<AskOpening | null>(null);
  // Counts each time Ask is opened or brought forward by a key or openAsk: the panel puts focus in its composer.
  const [focusAsk, setFocusAsk] = useState(0);
  // Whatever had focus before Ask opened, so closing Ask gives it focus back.
  const askOpener = useRef<HTMLElement | null>(null);
  const askOpen = ask && !!askId;
  const full = askOpen && askv === "full";
  const content = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initialEvidenceWidth);
  const wide = useMediaQuery("(min-width: 1024px)", initialScreen !== "narrow", initialScreen !== undefined).matches;
  // Below 1280 px the evidence panel overlays the page instead of squeezing it.
  // A remembered width counts as known, so Ask draws from the server; a first visit waits one frame for the browser.
  const { matches: roomy, known: roomyKnown } = useMediaQuery("(min-width: 1280px)", (initialScreen ?? "roomy") === "roomy", initialScreen !== undefined);
  // D-556: the width is kept for the next page the server draws.
  useEffect(() => {
    if (!roomyKnown) return;
    const now: Screen = roomy ? "roomy" : wide ? "wide" : "narrow";
    if (readPref(PREF_COOKIES.screen) !== now) setPref(PREF_COOKIES.screen, now);
  }, [roomy, wide, roomyKnown]);
  // The content area's width, measured after mount, picks full size's layout. Unmeasured it is "two", as the server drew it.
  const [contentPx, setContentPx] = useState<number | null>(null);
  useEffect(() => {
    const area = content.current;
    if (!area) return;
    const watch = new ResizeObserver(([entry]) => setContentPx(Math.round(entry.contentRect.width)));
    watch.observe(area);
    return () => watch.disconnect();
  }, []);
  const workspace = workspaceAt(roomy, contentPx);
  const three = full && workspace === "three";
  // The canvas over the page panel, and whether a table opened wide lies on it now.
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const [covered, setCovered] = useState(false);
  const router = useRouter();
  // D-198 (DESIGN.md rule 5): the window's width, measured after mount, says whether the dock leaves the page room for the rail.
  const [windowPx, setWindowPx] = useState<number | null>(null);
  useEffect(() => {
    const measure = () => setWindowPx(window.innerWidth);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  // A fold or unfold the person makes while the rail is folded for the dock: it holds until the dock closes.
  const [railHeld, setRailHeld] = useState<boolean | null>(null);
  const fold = useRef({ auto: false, shown: false });

  useEffect(() => {
    if (ev) lastEv.current = ev;
  }, [ev]);

  const toggleCollapsed = useCallback(() => {
    if (fold.current.auto) return setRailHeld(!fold.current.shown);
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

  // DESIGN.md Ask › Keys: ⌘\ opens Evidence even before anything is cited, with its empty line.
  const [evEmpty, setEvEmpty] = useState(false);
  const evShown = !!ev || evEmpty;
  // What had focus when Evidence opened (a citation, a source link, the field before ⌘\), and whether
  // it closed from inside the dock, so the effect below can give focus back.
  const evOpener = useRef<HTMLElement | null>(null);
  const evFromDock = useRef(false);
  const closePanel = useCallback(() => {
    evFromDock.current = !!document.activeElement?.closest("[data-dock]");
    setEvEmpty(false);
    void setEv(null);
  }, [setEv]);
  const closeAsk = useCallback(() => {
    void setAskId(null);
    void setAskv(null);
  }, [setAskId, setAskv]);

  // The tab opened last is in front: a source opened from Ask's citation brings Evidence forward, and Ask opened brings Ask forward.
  const [activeTab, setActiveTab] = useState<DockTabId | null>(() => frontTab({ ev: null, ask: null }, { ev, ask: askId }, null));
  const [held, setHeld] = useState<DockState>({ ev, ask: askId });
  if (held.ev !== ev || held.ask !== askId) {
    setHeld({ ev, ask: askId });
    setActiveTab(frontTab(held, { ev, ask: askId }, activeTab));
  }
  const shown = shownTab([...(evShown ? [{ id: "evidence" as const }] : []), ...(askOpen ? [{ id: "ask" as const }] : [])], activeTab);
  // ⌘\: behind Ask, Evidence comes forward rather than closing.
  const evByKey = useRef(false);
  const evidenceToggle = useCallback(() => {
    evByKey.current = true;
    const key = evidenceKey({ ev, open: evEmpty, shown, last: lastEv.current });
    if (key.act === "close") closePanel();
    else if (key.act === "front") setActiveTab("evidence");
    else if (key.act === "open-empty") {
      setEvEmpty(true);
      setActiveTab("evidence");
    } else void setEv(key.ev);
  }, [ev, evEmpty, shown, closePanel, setEv]);
  // A citation for the source Evidence already holds still brings it forward.
  const showEvidence = useCallback(
    (next: string) => {
      void setEv(next);
      setActiveTab("evidence");
    },
    [setEv],
  );

  // `]` moves into the tab in front (Ask's composer, else Evidence's first control) and back to where it came from.
  const keys = usePlatformKeys();
  const dockReturn = useRef<HTMLElement | null>(null);
  const intoDock = () => {
    const root = document.querySelector<HTMLElement>("[data-dock]");
    const focus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const act = dockKey({ open: !!root, inDock: !!(focus && root?.contains(focus)), back: !!dockReturn.current?.isConnected });
    if (act === "say") toast(ask ? keys("Nothing is open on the right; ⌘J opens Ask.") : "Nothing is open on the right.");
    else if (act === "back") {
      dockReturn.current?.focus({ preventScroll: true });
      dockReturn.current = null;
    } else if (act === "into") {
      dockReturn.current = focus;
      const tab = root?.querySelector<HTMLElement>("[data-dock-tab]:not([hidden])");
      (tab?.querySelector<HTMLElement>("[data-dock-focus]") ?? tab?.querySelector<HTMLElement>("a[href], button:not([disabled]), input:not([type=hidden]), textarea, select, [tabindex]:not([tabindex='-1'])") ?? tab)?.focus({ preventScroll: true });
    }
  };

  const stageSegments = shownStages(team).map((s) => s.sub[0].path);
  const stageKeys = stageSegments.map((segment, i) => ({
    keys: String(i + 1),
    label: i === 0 ? `Go to a stage (1 to ${stageSegments.length})` : undefined,
    enabled: /^\/rfps\/[^/]+/.test(pathname),
    run: () => {
      const m = /^\/rfps\/([^/]+)/.exec(pathname);
      if (!m) return false;
      router.push(`/rfps/${m[1]}/${segment}`);
    },
  }));

  useKeys(
    [
      { keys: "mod+k", moves: true, label: "Search RFPs, answers and acts", run: () => setPaletteOpen(true) },
      // ⌘/ opens the sheet even with single-key shortcuts turned off, so the switch can be turned back on.
      { keys: "? | mod+/", moves: true, label: "The keys that work on this page", run: () => setShortcutsOpen(true) },
      { keys: "[", moves: true, label: "Collapse or expand the rail", run: toggleCollapsed },
      { keys: "]", moves: true, label: "Move into the panel on the right, or back to the page", run: intoDock },
      { keys: "mod+\\", moves: true, label: "Open or close the evidence panel", run: () => evidenceToggle() },
      { keys: "mod+shift+d", moves: true, label: "Compact or comfortable rows", run: toggleDensity },
      // Listed here; the capture listener below runs it first, so an editor that keeps its keys can't swallow it.
      { keys: "mod+j", moves: true, label: "Open or close Ask", enabled: ask, run: () => toggleAsk() },
      { keys: "mod+shift+j", moves: true, label: "Ask at full size, or back to the panel", enabled: ask, run: () => fullAsk() },
      {
        keys: "escape", moves: true,
        run: () => {
          if (!evShown || !document.activeElement?.closest('[data-dock-tab="evidence"], aside[aria-label=Evidence]')) return false;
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

  // Ask's size. By a click the content settles from a 3 px blur over dur-2, which hides the jump; by a key it swaps at once (Ask UI, motion).
  const sizeAsk = useCallback(
    (size: "dock" | "full", via: "key" | "click" = "key") => {
      void setAskv(size === "full" ? "full" : null);
      const area = roomy ? content.current : document.querySelector<HTMLElement>("[data-dock]");
      if (via === "click") area?.animate([{ opacity: 0.4, filter: "blur(3px)" }, { opacity: 1, filter: "blur(0px)" }], { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    },
    [roomy, setAskv],
  );
  // On a phone the dock is a bottom sheet with a grabber (D-287). On Ask, down takes full size back to the panel, then closes;
  // up goes full. On Evidence, down closes Evidence only, as Esc does there.
  const sheetDrag = useDragSheet({
    onDown: () => {
      if (shown === "evidence") return closePanel();
      if (full) return sizeAsk("dock", "click");
      closePanel();
      closeAsk();
    },
    onUp: shown === "ask" && !full ? () => sizeAsk("full", "click") : undefined,
  });

  const tabs: DockTab[] = [
    ...(evShown ? [{ id: "evidence" as const, label: "Evidence", content: <EvidencePanel ev={ev} onClose={closePanel} onSelect={(next) => void setEv(next)} /> }] : []),
    // D-556: Ask waits until the width is known. On a phone the docked Panel is drawn first, then swapped for the
    // sheet; Ask mounted in both and loaded its data twice. Evidence draws at once, so a shared link shows it from the server.
    ...(askOpen ? [{ id: "ask" as const, label: "Ask", content: !roomyKnown ? null : <AskPanel opening={opening} focusKey={focusAsk} full={full} onSize={sizeAsk} onClose={closeAsk} conversation={askId} workspace={workspace} canvas={canvas} onCanvas={setCovered} personName={railProps.actorName} /> }] : []),
  ];
  const docked = tabs.length > 0;
  // The rail keeps the person's choice on every page, so the header never jumps between stages;
  // rule 5 folds it while the dock would squeeze the page under 640 px, and lets it out when the dock closes.
  const autoFold = roomy && windowPx !== null && railFolds({ windowPx, dockPx: width, docked, full });
  if (!docked && railHeld !== null) setRailHeld(null);
  const railCollapsed = docked && railHeld !== null ? railHeld : collapsed || autoFold;
  useEffect(() => {
    fold.current = { auto: autoFold, shown: railCollapsed };
  }, [autoFold, collapsed, railCollapsed]);
  const panel = (
    <DockProvider open={docked} showEvidence={showEvidence}>
      <RightDock tabs={tabs} active={activeTab} onActivate={setActiveTab} compact={full} />
    </DockProvider>
  );

  // A conversation whose turn runs while Ask is away comes back with ⌘J.
  const askRunningIn = shellState.askRunning?.conversation_id ?? null;
  /**
   * Opens Ask, or brings it forward, with focus in its composer. Opened from closed, it remembers what had focus, to give it back on close.
   * With `to` (Open on a turn that ended while Ask was away, or the blue dot for one), on that conversation, at the size Ask is.
   */
  const showAsk = useCallback(
    (with_?: AskOpening, to?: string) => {
      if (!askId) {
        const focus = document.activeElement;
        askOpener.current = focus instanceof HTMLElement && focus !== document.body && !focus.closest("[data-dock], [data-sonner-toaster]") ? focus : null;
      }
      if (with_) setOpening(with_);
      else if (!askId) setOpening({ view: `${window.location.pathname}${window.location.search}` });
      void setAskId((id) => to ?? id ?? (with_ ? NEW_CONVERSATION : (askRunningIn ?? waiting ?? NEW_CONVERSATION)));
      setActiveTab("ask");
      setFocusAsk((n) => n + 1);
    },
    [askId, setAskId, waiting, askRunningIn],
  );
  const inFront = askOpen && shown === "ask";
  const openFinished = useCallback((conversation_id: string) => showAsk(undefined, conversation_id), [showAsk]);
  const away = useAskAway({ inFront, conversation: askId, open: openFinished });
  // ⌘J opens Ask on this page, brings it forward when Evidence is in front, and closes it when it is in front. With a turn ended while away, it opens that one, as its blue dot does.
  const toggleAsk = useCallback(() => {
    if (inFront) return closeAsk();
    if (away.finished) return openFinished(away.finished);
    showAsk();
  }, [inFront, closeAsk, showAsk, openFinished, away.finished]);
  // ⌘⇧J opens Ask at full size, and takes it back to the panel from there.
  const fullAsk = useCallback(() => {
    if (full) return sizeAsk("dock");
    showAsk();
    sizeAsk("full");
  }, [full, showAsk, sizeAsk]);

  // Opened by a click (openAsk from a button or the palette), Ask's contents fade in from 8 px; by a key they are just there (DESIGN.md, motion).
  const fadeIn = useRef(false);
  // The top bar's Ask button (Ask UI): what ⌘J does, by a click.
  const clickAsk = useCallback(() => {
    fadeIn.current = !askId;
    toggleAsk();
  }, [askId, toggleAsk]);
  // The blue dot: a turn that ended while Ask was away, until its conversation is in front; else what waits on the person, while Ask is closed.
  const blue = (!!away.finished && !inFront) || (!!waiting && !askOpen);
  const launch = useMemo(() => (ask ? { open: askOpen, toggle: clickAsk, working: away.working, waiting: blue } : null), [ask, askOpen, clickAsk, away.working, blue]);
  // The page reads whether Ask is on too, so a row menu's "Add to Ask" shows only then.
  const page = (
    <main id="main" tabIndex={-1} className="@container relative h-full min-w-0 overflow-y-auto px-(--page-gutter) pt-5 pb-10 outline-none has-[[data-bleed]]:p-0">
      <AskLaunchProvider value={launch}>{children}</AskLaunchProvider>
    </main>
  );
  // Ask UI, Needs you: once Ask closes, the shell reads again whether anything in it still waits, for the button's dot.
  // And once it goes behind Evidence, whether a turn of the person's runs, for the working dot.
  const reloadShell = useShellReload();
  const wasFront = useRef(inFront);
  useEffect(() => {
    if (wasFront.current && !inFront) reloadShell();
    wasFront.current = inFront;
  }, [inFront, reloadShell]);
  useEffect(() => {
    if (!ask) return;
    // openAsk() from anywhere on the page, such as Writer's selection toolbar, at the size it asks for.
    const open = (e: Event) => {
      const opening = (e as CustomEvent<AskOpening>).detail;
      fadeIn.current = !askId;
      showAsk({ ...opening, rfp_id: opening.rfp_id ?? /^\/rfps\/([^/]+)/.exec(window.location.pathname)?.[1] });
      if (opening.size) sizeAsk(opening.size);
    };
    const panelKey = parseChord("mod+j");
    const fullKey = parseChord("mod+shift+j");
    const key = (e: KeyboardEvent) => {
      const act = matches(e, panelKey) ? toggleAsk : matches(e, fullKey) ? fullAsk : null;
      if (!act) return;
      e.preventDefault();
      // ⌘K open: the palette takes the key and sends what was typed to Ask, rather than Ask opening behind it.
      if (paletteOpen) return;
      e.stopPropagation();
      act();
    };
    window.addEventListener(OPEN_ASK, open);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener(OPEN_ASK, open);
      window.removeEventListener("keydown", key, true);
    };
  }, [ask, askId, showAsk, sizeAsk, toggleAsk, fullAsk, paletteOpen]);
  useEffect(() => {
    if (!askOpen || !fadeIn.current) return;
    fadeIn.current = false;
    fadeDockTab("ask");
  }, [askOpen]);
  // Evidence opened by a click (a citation, a source link) fades in the same way; by ⌘\ it is just there.
  const evWas = useRef(evShown);
  // The last thing focused outside Evidence, read as Evidence opens: the citation or link pressed, or the field ⌘\ came from.
  const lastFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const remember = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && !e.target.closest('[data-dock-tab="evidence"]')) lastFocus.current = e.target;
    };
    document.addEventListener("focusin", remember);
    return () => document.removeEventListener("focusin", remember);
  }, []);
  useEffect(() => {
    const opened = evShown && !evWas.current;
    if (opened) evOpener.current = lastFocus.current;
    evWas.current = evShown;
    const byKey = evByKey.current;
    evByKey.current = false;
    if (opened && !byKey) fadeDockTab("evidence");
  }, [evShown]);

  // Closing Ask gives focus back to whatever opened it (the tab, the button, the field before ⌘J), else to the dock or the page.
  // Evidence closed from inside the dock gives focus back to what opened it, else to Ask's composer when Ask is behind, else
  // to the page; closed from elsewhere, focus stays where the person put it (evidenceCloseFocus has the rule).
  const had = useRef({ ask: askOpen, ev: evShown });
  useEffect(() => {
    const was = had.current;
    had.current = { ask: askOpen, ev: evShown };
    const lost = !document.activeElement || document.activeElement === document.body;
    if (was.ask && !askOpen) {
      const back = askOpener.current;
      askOpener.current = null;
      if (!lost) return;
      back?.focus({ preventScroll: true });
      if (back && document.activeElement === back) return;
      (document.querySelector<HTMLElement>("[data-dock] [data-dock-tab]:not([hidden])") ?? document.getElementById("main"))?.focus({ preventScroll: true });
    } else if (was.ev && !evShown) {
      const opener = evOpener.current;
      const fromDock = evFromDock.current;
      evOpener.current = null;
      evFromDock.current = false;
      const to = evidenceCloseFocus({ fromDock, lost, opener: !!opener?.isConnected && opener.getClientRects().length > 0, askOpen });
      if (to === "opener") opener?.focus({ preventScroll: true });
      if (to === "stay" || (to === "opener" && document.activeElement === opener)) return;
      // The opener that wouldn't take focus falls through like a missing one: Ask's composer when Ask is behind, else the page.
      const composer = askOpen ? document.querySelector<HTMLElement>('[data-dock-tab="ask"] [data-dock-focus]') : null;
      if (to !== "main" && composer) composer.focus({ preventScroll: true });
      else if (to !== "composer") document.getElementById("main")?.focus({ preventScroll: true });
    }
  }, [askOpen, evShown]);

  return (
    <div className="flex h-dvh overflow-hidden bg-canvas">
      <div className="hidden shrink-0 lg:block">
        <Rail {...rail} collapsed={railCollapsed} density={density} onToggleCollapsed={toggleCollapsed} onToggleDensity={toggleDensity} />
      </div>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" showCloseButton={false} className="w-rail max-w-rail bg-canvas p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <Rail {...rail} collapsed={false} density={density} onToggleDensity={toggleDensity} onNavigate={() => setMobileOpen(false)} inSheet />
        </SheetContent>
      </Sheet>
      {/* D-206: the work panel, one surface inset from the window's top, right and bottom on the canvas. */}
      <div className="flex min-w-0 flex-1 flex-col bg-surface lg:my-shell-inset lg:mr-shell-inset lg:overflow-hidden lg:rounded-md lg:border lg:border-border lg:shadow-raised">
        {banner}
        <div className="flex h-11 shrink-0 items-center border-b border-border bg-surface">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
            className="relative ml-3 inline-grid size-8 place-items-center rounded-sm pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5 text-muted-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring lg:hidden"
          >
            <Menu aria-hidden className="size-4" />
          </button>
          <AskLaunchProvider value={launch}>{topBar}</AskLaunchProvider>
        </div>
        <SectionTabs />
        <div ref={content} className="relative min-h-0 flex-1">
          {/* The page panel stays mounted when the evidence panel opens, so form state survives a citation click. At Ask's full size the dock lies over it, and the page waits, inert, its own layers kept under the dock.
              Widest: the dock lies over the left 948 px only (conversations and the column; set by its insets, as the panel's own inline width is auto) and the page, moved over by a margin so no panel size changes, stays live beside it as the canvas. */}
          <Group
            orientation="horizontal"
            className={cn(
              "h-full",
              full && "relative [&>[data-full]]:absolute [&>[data-full]]:z-10",
              full && (three ? "[&>[data-full]]:inset-y-0 [&>[data-full]]:left-0 [&>[data-full]]:right-[calc(100%-948px)] [&>[data-full]]:border-r [&>[data-full]]:border-border" : "[&>[data-full]]:inset-0"),
            )}
          >
            <Panel id="page" minSize="480px" inert={(full && roomy && (!three || covered)) || undefined} className={cn(full && "isolate", three && "ml-[948px]")}>
              <DockProvider open={docked} showEvidence={showEvidence}>
                {page}
              </DockProvider>
            </Panel>
            {docked && roomy && (
              <>
                <Separator className={cn("relative w-px bg-border outline-none after:absolute after:inset-y-0 after:-left-3 after:w-6 hover:bg-activity focus-visible:bg-focus data-[separator=active]:bg-activity", full && "hidden")} />
                <Panel
                  id="evidence"
                  data-full={full || undefined}
                  defaultSize={`${width}px`}
                  minSize={`${EVIDENCE_WIDTH.min}px`}
                  maxSize={`${EVIDENCE_WIDTH.max}px`}
                  onResize={(size) => {
                    // At full size the dock is as wide as the content area; that isn't the width to remember.
                    if (full) return;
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
          {/* A table opened wide lies here, over the page, until Back; empty, it isn't there at all. */}
          {three && roomy && <div ref={setCanvas} id="ask-canvas" className="absolute inset-y-0 right-0 left-[948px] z-20 empty:hidden" />}
        </div>
      </div>
      {!roomy && (
        <Sheet
          open={docked}
          onOpenChange={(open, details) => {
            if (open) return;
            // Esc belongs to the tab that has focus: Ask's own key stops a running turn or leaves full size, and Esc in Evidence goes back to Ask.
            if (details.reason === "escape-key" && askOpen) {
              const tab = document.activeElement?.closest("[data-dock-tab]")?.getAttribute("data-dock-tab");
              if (tab === "ask" && document.querySelector('[data-dock-tab="ask"] [data-esc]')) {
                details.cancel();
                details.allowPropagation();
                return;
              }
              if (tab === "evidence" && evShown) {
                details.cancel();
                closePanel();
                return;
              }
            }
            closePanel();
            closeAsk();
          }}
        >
          <SheetContent
            side={wide ? "right" : "bottom"}
            showCloseButton={false}
            // Opened as a sheet, Ask takes focus on itself (no ring, no keyboard popping up), not on its first header control.
            initialFocus={() => (shown === "ask" ? (document.querySelector<HTMLElement>('aside[aria-label="Ask"]') ?? true) : true)}
            style={wide ? undefined : sheetDrag.style}
            className={cn("gap-0 p-0", !wide && "pb-[env(safe-area-inset-bottom)]", wide ? cn("data-[side=right]:sm:max-w-none", full ? "data-[side=right]:w-screen" : "data-[side=right]:w-[min(420px,90vw)]") : full ? "data-[side=bottom]:h-dvh" : "data-[side=bottom]:h-[70dvh]", full && "data-[side=bottom]:rounded-none")}
          >
            <SheetTitle className="sr-only">{tabs.find((t) => t.id === shown)?.label ?? "Evidence"}</SheetTitle>
            {!wide && (
              <div {...sheetDrag.handle} className="flex h-11 shrink-0 touch-none items-center">
                <span aria-hidden className="mx-auto block h-1 w-9 rounded-full bg-border-strong" />
              </div>
            )}
            {panel}
          </SheetContent>
        </Sheet>
      )}
      <Suspense>
        <TourCard />
        <GuideDialog />
      </Suspense>
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <CommandPalette ask={ask} />
    </div>
  );
}
