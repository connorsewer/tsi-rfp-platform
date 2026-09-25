"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Command } from "cmdk";
import { ArrowRight, BookOpen, CircleDot, CornerDownLeft, FileText, History, Layers, MessageSquareText, Search, TextQuote, Zap } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { ACT_ICON } from "@/components/today/act-parts";
import { NAV_GROUPS } from "./nav";
import type { ActKind } from "@/lib/today/acts";
import { goToEntries, matchesQuery, type PaletteEntry } from "@/lib/shell/palette-entries";
import type { PaletteResults } from "@/lib/shell/palette";
import { searchPaletteAction } from "@/lib/shell/palette-action";
import { usePalette } from "./palette-context";

const RECENT_KEY = "tsi.palette.recent";
const EMPTY: PaletteResults = { rfps: [], requirements: [], answers: [], library: [], acts: [] };

function readRecent(): PaletteEntry[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((e) => e && typeof e.href === "string" && typeof e.label === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}

function remember(entry: PaletteEntry) {
  try {
    const next = [entry, ...readRecent().filter((e) => e.href !== entry.href)].slice(0, 5);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Private windows can refuse storage; recents are a convenience.
  }
}

/**
 * WO-UI-20, audit T-11. ⌘K anywhere (IA.md Command palette). Groups: Recent (empty query),
 * Today (your open acts), Acts the page registered, Go to, RFPs, Requirements (this RFP's, or
 * any RFP's: "sgi 4.01"), Answers by their text, Library by full text, and Search and ask.
 * cmdk inside a Base UI dialog; server groups come from one read-only action as you type.
 */
export function CommandPalette() {
  const { open, setOpen, acts } = usePalette();
  const pathname = usePathname();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PaletteResults>(EMPTY);
  // The query the results on screen answer. Until it catches up, a search is in flight (IX-31).
  const [answered, setAnswered] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const seq = useRef(0);
  const rfpId = /^\/rfps\/([^/]+)/.exec(pathname)?.[1] ?? null;

  useEffect(() => {
    if (!open) return;
    const mine = ++seq.current;
    const t = window.setTimeout(
      () => {
        searchPaletteAction(query, rfpId)
          .then((r) => {
            if (mine !== seq.current) return;
            setResults(r);
            setAnswered(query);
          })
          .catch(() => {
            if (mine !== seq.current) return;
            setResults(EMPTY);
            setAnswered(query);
          });
      },
      query ? 120 : 0,
    );
    return () => window.clearTimeout(t);
  }, [open, query, rfpId]);

  const onOpenChange = (next: boolean) => {
    if (!next) {
      setQuery("");
      setSelected("");
      setAnswered(null);
    }
    setOpen(next);
  };

  const goTo = useMemo(() => goToEntries(pathname).filter((e) => matchesQuery(query, e.label, e.detail)), [pathname, query]);
  const shownActs = acts.filter((a) => matchesQuery(query, a.label));
  // Read when the palette opens (never on the server: it starts closed).
  const recent = useMemo(() => (open ? readRecent() : []), [open]);
  const shownRecent = query ? [] : recent;

  const go = (entry: PaletteEntry) => {
    remember(entry);
    onOpenChange(false);
    router.push(entry.href);
  };
  const run = (act: (typeof acts)[number]) => {
    onOpenChange(false);
    // Let the dialog hand focus back before the page's act opens its own field.
    window.requestAnimationFrame(() => act.run());
  };

  // Results arrive after the keystroke, so the highlight falls back to the first row whenever
  // the row it was on is gone (cmdk would otherwise keep a stale value and Enter does nothing).
  const todo = results.acts ?? [];
  const answers = results.answers ?? [];
  const values = [
    ...shownRecent.map((e) => `recent:${e.href}`),
    ...todo.map((e) => e.id),
    ...shownActs.map((a) => `act:${a.id}`),
    ...goTo.map((e) => e.id),
    ...results.rfps.map((e) => e.id),
    ...results.requirements.map((e) => e.id),
    ...answers.map((e) => e.id),
    ...results.library.map((e) => e.id),
  ];
  const highlighted = values.includes(selected) ? selected : (values[0] ?? "");

  // Audit A-01: a question of three words or more can go to Search and ask, where Jev reads the matches.
  const ask: PaletteEntry | null = query.trim().split(/\s+/).length >= 3 ? { id: "ask", label: `Ask the library: \u201c${query.trim()}\u201d`, href: `/content/search?q=${encodeURIComponent(query.trim())}` } : null;
  const nothing = !ask && values.length === 0;
  const searching = !!query && answered !== query;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim" />
        <DialogPrimitive.Popup className="fixed top-[12dvh] left-1/2 z-50 w-[min(640px,calc(100%-2rem))] -translate-x-1/2 overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-overlay ring-1 ring-border outline-none">
          <DialogPrimitive.Title className="sr-only">Search RFPs, answers and actions</DialogPrimitive.Title>
          <Command shouldFilter={false} loop value={highlighted} onValueChange={setSelected} label="Search RFPs, answers and actions" className="flex max-h-[min(560px,76dvh)] flex-col">
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search aria-hidden className="size-4 shrink-0 text-tertiary" />
              <Command.Input
                value={query}
                onValueChange={(q) => {
                  setQuery(q);
                  setSelected("");
                }}
                placeholder="Search RFPs, answers and actions"
                className="h-11 min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-tertiary"
              />
              <KbdHint>Esc</KbdHint>
            </div>
            <Command.List className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-label-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-tertiary">
              {nothing && (
                <div role="status" className="px-3 py-8 text-center text-table text-muted-foreground">
                  {searching ? "Searching…" : query ? `Nothing matches “${query}”.` : "Type to search."}
                </div>
              )}
              {shownRecent.length > 0 && (
                <Command.Group heading="Recent">
                  {shownRecent.map((e) => (
                    <Entry key={`recent:${e.href}`} value={`recent:${e.href}`} icon={History} entry={e} onSelect={() => go(e)} />
                  ))}
                </Command.Group>
              )}
              {todo.length > 0 && (
                <Command.Group heading="Today">
                  {todo.map((e) => (
                    <Entry key={e.id} value={e.id} icon={actIcon(e.id)} entry={e} onSelect={() => go(e)} />
                  ))}
                </Command.Group>
              )}
              {shownActs.length > 0 && (
                <Command.Group heading="Acts on this page">
                  {shownActs.map((a) => (
                    <Command.Item key={a.id} value={`act:${a.id}`} onSelect={() => run(a)} className={ITEM}>
                      <Zap aria-hidden className="size-4 shrink-0 text-tertiary" />
                      <span className="min-w-0 flex-1 truncate">{a.label}</span>
                      {a.shortcut && <KbdHint>{a.shortcut}</KbdHint>}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {goTo.length > 0 && (
                <Command.Group heading="Go to">
                  {goTo.map((e) => (
                    <Entry key={e.id} value={e.id} icon={placeIcon(e.href)} entry={e} onSelect={() => go(e)} />
                  ))}
                </Command.Group>
              )}
              {results.rfps.length > 0 && (
                <Command.Group heading="RFPs">
                  {results.rfps.map((e) => (
                    <Entry key={e.id} value={e.id} icon={Layers} entry={e} onSelect={() => go(e)} />
                  ))}
                </Command.Group>
              )}
              {results.requirements.length > 0 && (
                <Command.Group heading={results.requirementsScope === "rfp" ? "Requirements in this RFP" : "Requirements"}>
                  {results.requirements.map((e) => (
                    <Entry key={e.id} value={e.id} icon={FileText} entry={e} onSelect={() => go(e)} leadDetail />
                  ))}
                </Command.Group>
              )}
              {answers.length > 0 && (
                <Command.Group heading="Answers">
                  {answers.map((e) => (
                    <Entry key={e.id} value={e.id} icon={TextQuote} entry={e} onSelect={() => go(e)} leadDetail />
                  ))}
                </Command.Group>
              )}
              {results.library.length > 0 && (
                <Command.Group heading="Library">
                  {results.library.map((e) => (
                    <Entry key={e.id} value={e.id} icon={BookOpen} entry={e} onSelect={() => go(e)} />
                  ))}
                </Command.Group>
              )}
              {ask && (
                <Command.Group heading="Ask the library">
                  <Entry value="ask" icon={MessageSquareText} entry={ask} onSelect={() => go(ask)} />
                </Command.Group>
              )}
            </Command.List>
            <div className="flex items-center gap-3 border-t border-border px-3 py-2 text-meta text-tertiary max-md:hidden pointer-coarse:hidden">
              <span className="flex items-center gap-1">
                <KbdHint announce>↑</KbdHint>
                <KbdHint announce>↓</KbdHint> to move
              </span>
              <span className="flex items-center gap-1">
                <KbdHint>
                  <CornerDownLeft aria-hidden className="size-3" />
                </KbdHint>{" "}
                to open
              </span>
            </div>
          </Command>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

const ITEM =
  "flex min-h-9 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-table data-[selected=true]:bg-surface-hover data-[selected=true]:text-foreground aria-disabled:opacity-50";

/** Audit SH-20: an act shows its kind's icon, as on Today ("todo:<kind>:<rfp>"). */
function actIcon(id: string): typeof Search {
  return ACT_ICON[id.split(":")[1] as ActKind] ?? CircleDot;
}

const RAIL_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

/** A rail page shows its rail icon; anything deeper keeps the plain arrow. */
function placeIcon(href: string): typeof Search {
  return RAIL_ITEMS.find((i) => i.href === href)?.icon ?? ArrowRight;
}

function Entry({ entry, icon: Icon, value, onSelect, leadDetail }: { entry: PaletteEntry; icon: typeof Search; value: string; onSelect: () => void; leadDetail?: boolean }) {
  return (
    <Command.Item value={value} onSelect={onSelect} className={ITEM}>
      <Icon aria-hidden className="size-4 shrink-0 text-tertiary" />
      {leadDetail && entry.detail && <span className="shrink-0 text-muted-foreground tabular-nums">{entry.detail}</span>}
      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
      {!leadDetail && entry.detail && <span className="max-w-[40%] shrink-0 truncate text-meta text-tertiary">{entry.detail}</span>}
    </Command.Item>
  );
}
