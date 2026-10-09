"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Command } from "cmdk";
import { ArrowRight, BookOpen, CircleDot, CircleHelp, CornerDownLeft, FileText, History, Layers, MessageSquare, MessageSquareText, Search, Sparkles, TextQuote, Zap } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { KbdHint, PlatformKeys } from "@/components/tsi/kbd-hint";
import { ACT_ICON } from "@/components/today/act-parts";
import { openAsk, type AskOpening } from "@/components/ask/open-ask";
import { NAV_GROUPS } from "./nav";
import type { ActKind } from "@/lib/today/acts";
import { askRow, goToEntries, helpOffer, matchesQuery, type PaletteEntry } from "@/lib/shell/palette-entries";
import type { PaletteResults } from "@/lib/shell/palette";
import { searchPaletteAction } from "@/lib/shell/palette-action";
import { usePalette } from "./palette-context";
import { helpWords } from "@/lib/tour/help";
import { matches, parseChord } from "@/lib/keys/chord";
import { answerHowAction } from "@/app/onboarding-actions";
import type { HowAnswer } from "@/lib/tour/help-answer";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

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
 *
 * With Ask on (WO-ask step 1 item 7), "Ask the app" becomes one "Ask…" row: it opens Ask in the
 * dock with what was typed waiting in the composer, unsent, as ⌘J does here. A question to the app
 * puts it first. The "How do I" topics stay, each with its Show me (D-134), and "Ask the library"
 * stays: it is the library's own search and answer.
 */
export function CommandPalette({ ask = false }: { ask?: boolean }) {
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

  // D-134: "How do I…". Topics match as the person types; the AI answers only on Enter. With Ask on, Ask answers instead of the AI; the topics stay.
  const [how, setHow] = useState<{ q: string; result: HowAnswer | { error: string } | null } | null>(null);
  const askHow = async (q: string) => {
    setHow({ q, result: null });
    const result = await answerHowAction(q).catch(() => ({ error: "That didn't go through. Try again in a moment." }));
    setHow((h) => (h?.q === q ? { q, result } : h));
    setSelected("how:answer");
  };
  const howNow = how && how.q === query.trim() ? how : null;
  const { topics: help, askApp: offerHow } = useMemo(() => helpOffer(query, ask, !!howNow), [query, ask, howNow]);
  const toAsk = ask ? askRow(query) : null;

  const onOpenChange = (next: boolean) => {
    if (!next) {
      setQuery("");
      setSelected("");
      setAnswered(null);
      setHow(null);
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
  // Ask opens once the dialog has closed and handed focus back, so Ask's composer keeps focus and Ask gives it back where it was on close.
  const askNext = useRef<AskOpening | null>(null);
  const openInAsk = (prompt: string | undefined, size?: AskOpening["size"]) => {
    askNext.current = { prompt, size, view: `${window.location.pathname}${window.location.search}` };
    onOpenChange(false);
  };
  // ⌘J here does what the Ask row's hint says: what was typed goes to Ask (⌘⇧J: at full size), and the palette closes.
  // The shell leaves the key to the palette while it is open, so Ask never opens behind it.
  const askKey = (e: KeyboardEvent) => {
    const size = matches(e, FULL_KEY) ? "full" : matches(e, PANEL_KEY) ? "dock" : null;
    if (!ask || !size) return;
    e.preventDefault();
    openInAsk(toAsk?.prompt, size === "full" ? "full" : undefined);
  };
  const closed = (next: boolean) => {
    const opening = askNext.current;
    if (next || !opening) return;
    askNext.current = null;
    window.requestAnimationFrame(() => openAsk(opening));
  };

  // P8 (audit U3-10): a question to the app ("how do I…") holds back library, answer and requirement rows
  // until it has three real words, so the help isn't buried under entries that only match "how" and "do".
  const toApp = /^(how (do|can|should) i|where (do|can) i|can i)\b/i.test(query.trim());
  const question = toApp && helpWords(query).length < 3;
  // Results arrive after the keystroke, so the highlight falls back to the first row whenever
  // the row it was on is gone (cmdk would otherwise keep a stale value and Enter does nothing).
  const todo = results.acts ?? [];
  const answers = question ? [] : (results.answers ?? []);
  const places = question ? [] : goTo;
  const library = question ? [] : results.library;
  const requirements = question ? [] : results.requirements;
  // Audit A-01: a question of three words or more can go to Search and ask, where Jev reads the matches.
  // P8: a question to the app gets "Ask the app", not a second Ask row for the library.
  const askLibrary: PaletteEntry | null = !toApp && query.trim().split(/\s+/).length >= 3 ? { id: "ask", label: `Ask the library: \u201c${query.trim()}\u201d`, href: `/content/search?q=${encodeURIComponent(query.trim())}` } : null;
  const askValues = [...(toAsk ? ["ask:dock"] : []), ...(askLibrary ? ["ask"] : [])];
  const askFirst = !!toAsk?.first;
  const values = [
    ...(askFirst ? askValues : []),
    ...(howNow?.result ? ["how:answer"] : []),
    ...help.map((t) => `help:${t.id}`),
    ...(offerHow ? ["how:ask"] : []),
    ...shownRecent.map((e) => `recent:${e.href}`),
    ...todo.map((e) => e.id),
    ...shownActs.map((a) => `act:${a.id}`),
    ...places.map((e) => e.id),
    ...results.rfps.map((e) => e.id),
    ...requirements.map((e) => e.id),
    ...answers.map((e) => e.id),
    ...library.map((e) => e.id),
    ...(askFirst ? [] : askValues),
  ];
  const highlighted = values.includes(selected) ? selected : (values[0] ?? "");

  const searching = !!query && answered !== query;
  const nothing = !askLibrary && !howNow && values.length === 0;
  // Design audit B15: said even when the Ask row is there, so a search that found nothing reads as finished.
  const noMatch = !!query.trim() && !searching && !howNow && values.every((v) => askValues.includes(v)) && !nothing;
  // The palette's one polite line (design audit B15). It also carries the help answer: a live region inside a listbox
  // option is presentational to a screen reader, so the answer row and its spinner don't carry their own.
  const said = nothing
    ? searching
      ? "Searching…"
      : query
        ? `Nothing matches “${query}”.`
        : "Type to search."
    : noMatch
      ? `No RFP, answer, entry or act matches “${query.trim()}”.`
      : howNow && !howNow.result
        ? "Reading the app’s help…"
        : howNow?.result
          ? "error" in howNow.result
            ? howNow.result.error
            : howNow.result.answer
          : "";
  // Design audit B15: one Ask row. The conversation leads; searching the library for the same words is its second line.
  const askItem = (toAsk || askLibrary) && (
    <Command.Group heading="Ask">
      {toAsk && (
        <Command.Item value="ask:dock" onSelect={() => openInAsk(toAsk.prompt)} className={ITEM}>
          <MessageSquare aria-hidden className="size-4 shrink-0 text-tertiary" />
          <span className="min-w-0 flex-1 truncate">{toAsk.label}</span>
          <KbdHint>⌘J</KbdHint>
        </Command.Item>
      )}
      {askLibrary && (
        <Command.Item value="ask" onSelect={() => go(askLibrary)} className={cn(ITEM, toAsk && "min-h-8 pl-8.5 text-meta text-muted-foreground")}>
          {!toAsk && <MessageSquareText aria-hidden className="size-4 shrink-0 text-tertiary" />}
          <span className="min-w-0 flex-1 truncate">{toAsk ? `Or search the library for \u201c${query.trim()}\u201d` : askLibrary.label}</span>
        </Command.Item>
      )}
    </Command.Group>
  );

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange} onOpenChangeComplete={closed}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim" />
        <DialogPrimitive.Popup className="fixed top-[12dvh] left-1/2 z-50 w-[min(640px,calc(100%-2rem))] -translate-x-1/2 overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-overlay ring-1 ring-border outline-none">
          <DialogPrimitive.Title className="sr-only">Search RFPs, answers and actions</DialogPrimitive.Title>
          <Command shouldFilter={false} loop value={highlighted} onValueChange={setSelected} onKeyDown={askKey} label="Search RFPs, answers and actions" className="flex max-h-[min(560px,76dvh)] flex-col">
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
              {/* One live region, always there, so a screen reader hears the line change (design audit B15). */}
              <p
                role="status"
                className={cn(
                  "text-muted-foreground",
                  nothing ? "px-3 py-8 text-center text-table" : noMatch ? "px-2 pt-2 pb-1 text-meta" : "sr-only",
                )}
              >
                {said}
              </p>
              {askFirst && askItem}
              {howNow && (
                <Command.Group heading="Answer">
                  {howNow.result ? (
                    <Command.Item
                      value="how:answer"
                      disabled={"error" in howNow.result || !howNow.result.topic}
                      onSelect={() => {
                        const r = howNow.result;
                        if (r && "topic" in r && r.topic) go({ id: `help:${r.topic.id}`, label: `How do I ${r.topic.q}?`, href: r.topic.href });
                      }}
                      className={`${ITEM} items-start py-2`}
                    >
                      <Sparkles aria-hidden className="mt-0.5 size-4 shrink-0 text-tertiary" />
                      <span className="min-w-0 flex-1 text-pretty whitespace-normal">
                        {"error" in howNow.result ? howNow.result.error : howNow.result.answer}
                        {"topic" in howNow.result && howNow.result.topic && <span className="mt-0.5 block text-meta text-link">Show me</span>}
                      </span>
                    </Command.Item>
                  ) : (
                    <div aria-hidden className="flex items-center gap-2.5 px-2 py-2 text-table text-muted-foreground">
                      <Spinner className="size-4" />
                      Reading the app&rsquo;s help…
                    </div>
                  )}
                </Command.Group>
              )}
              {help.length > 0 && (
                <Command.Group heading="How do I">
                  {help.map((t) => (
                    <Command.Item key={t.id} value={`help:${t.id}`} onSelect={() => go({ id: `help:${t.id}`, label: `How do I ${t.q}?`, href: t.href })} className={`${ITEM} items-start py-2`}>
                      <CircleHelp aria-hidden className="mt-0.5 size-4 shrink-0 text-tertiary" />
                      <span className="min-w-0 flex-1 whitespace-normal">
                        <span className="block">How do I {t.q}?</span>
                        <span className="block text-meta text-pretty text-muted-foreground"><PlatformKeys>{t.a}</PlatformKeys></span>
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {offerHow && (
                <Command.Group heading={help.length ? undefined : "How do I"}>
                  <Command.Item value="how:ask" onSelect={() => void askHow(query.trim())} className={ITEM}>
                    <Sparkles aria-hidden className="size-4 shrink-0 text-tertiary" />
                    <span className="min-w-0 flex-1 truncate">Ask the app: &ldquo;{query.trim()}&rdquo;</span>
                  </Command.Item>
                </Command.Group>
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
              {places.length > 0 && (
                <Command.Group heading="Go to">
                  {places.map((e) => (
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
              {requirements.length > 0 && (
                <Command.Group heading={results.requirementsScope === "rfp" ? "Requirements in this RFP" : "Requirements"}>
                  {requirements.map((e) => (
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
              {library.length > 0 && (
                <Command.Group heading="Library">
                  {library.map((e) => (
                    <Entry key={e.id} value={e.id} icon={BookOpen} entry={e} onSelect={() => go(e)} />
                  ))}
                </Command.Group>
              )}
              {!askFirst && askItem}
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

const PANEL_KEY = parseChord("mod+j");
const FULL_KEY = parseChord("mod+shift+j");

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
