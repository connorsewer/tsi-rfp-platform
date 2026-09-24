"use client";

import { Menu } from "@base-ui/react/menu";
import { ChevronDown, CircleDashed, FileOutput, History, ListChecks, Replace, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsArrayOf, parseAsString, parseAsStringLiteral, useQueryState, useQueryStates } from "nuqs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { WORD_MAX } from "@/lib/library/bulk-choices";
import { Input } from "@/components/ui/input";
import { FACET_KEYS, QUEUES, SORTS, awaitsFirstReview, defaultSort, facetCounts, filterRows, sortRows, type FacetKey, type LibraryFilters, type LibraryRow } from "@/lib/library/facets";
import type { LibraryHealth } from "@/lib/library/load";
import type { LibrarySearch } from "@/lib/library/search";
import { cn } from "@/lib/utils";
import { FacetColumn } from "./facet-column";
import { HealthStrip } from "./health-strip";
import { fmt, plural, shortDate } from "./labels";
import { LibraryTable, OPTIONAL_COLUMNS, type LibraryTableHandle, type LibraryTableRow, type OptionalColumn } from "./library-table";
import { BulkSheet, type BulkMode } from "./bulk-sheet";
import { FindReplaceSheet } from "./find-replace";
import { ColumnsMenu, SortMenu } from "./table-menus";
import { typingIn } from "./keys";

/** The server builds this many snippets per ask (SNIPPET_BATCH in lib/library/search.ts). */
const SNIPPET_BATCH = 200;

const MENU_POPUP = "min-w-[200px] rounded-md border border-border bg-popover p-1 text-[13px] text-popover-foreground shadow-overlay outline-none origin-(--transform-origin) transition-opacity duration-(--dur-1) data-ending-style:opacity-0 data-starting-style:opacity-0";
const MENU_ITEM = "flex h-7 cursor-default items-center gap-2 rounded-sm px-2 outline-none select-none data-highlighted:bg-surface-hover data-disabled:opacity-50";

const list = parseAsArrayOf(parseAsString).withDefault([]);
const PARAMS = {
  q: parseAsString.withDefault(""),
  shelf: list,
  trust: list,
  cleanup: list,
  lob: list,
  topic: list,
  type: list,
  origin: list,
  queue: parseAsStringLiteral(QUEUES),
  sort: parseAsStringLiteral([...SORTS, "match"] as const),
  cols: parseAsArrayOf(parseAsStringLiteral(OPTIONAL_COLUMNS)).withDefault([]),
  all: parseAsStringLiteral(["1"] as const),
};

const ORIGIN_WORDS: Record<string, string> = {
  responsive_export: "Responsive",
  kb_wiki: "the KB",
  library_doc: "the library document",
  facts_registry: "the facts registry",
  document_library: "SharePoint",
  manual: "hand-written entries",
};

function joinAnd(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}


export interface LibraryViewProps {
  rows: LibraryRow[];
  health: LibraryHealth;
  origins: string[];
  roster: Record<string, string>;
  /** Server time, so the expiring queue reads the same on server and client. */
  nowIso: string;
  initialSearch: LibrarySearch | null;
  /** The New entry button, rendered by the page with its server action bound. */
  newEntry?: React.ReactNode;
}

/** content-home.md. Filters, sort, search and the selected item all live in the URL. */
export function LibraryView({ rows, health, origins, roster, nowIso, initialSearch, newEntry }: LibraryViewProps) {
  const router = useRouter();
  const now = useMemo(() => new Date(nowIso), [nowIso]);
  const [p, setP] = useQueryStates(PARAMS);
  const [ev, setEv] = useQueryState("ev");
  const tableRef = useRef<LibraryTableHandle>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // ---------------------------------------------------------------- search (debounced 150 ms, FTS on the server)
  const [text, setText] = useState(p.q);
  const [search, setSearch] = useState(initialSearch && initialSearch.q === p.q ? initialSearch : null);
  // The last q this box wrote, and the last q it saw: Back and Forward change `q` without typing.
  const [sentQ, setSentQ] = useState(p.q);
  const [seenQ, setSeenQ] = useState(p.q);
  if (p.q !== seenQ) {
    setSeenQ(p.q);
    if (p.q !== sentQ) {
      setSentQ(p.q);
      setText(p.q);
    }
  }
  useEffect(() => {
    const next = text.trim();
    if (next === p.q) return;
    const t = setTimeout(() => {
      setSentQ(next);
      void setP({ q: next || null, sort: null });
    }, 150);
    return () => clearTimeout(t);
  }, [text, p.q, setP]);
  // L-21: a failed search says so and offers Retry instead of spinning.
  const [failedQ, setFailedQ] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!p.q || search?.q === p.q) return;
    const q = p.q;
    const ctl = new AbortController();
    fetch(`/content/hits?q=${encodeURIComponent(q)}`, { signal: ctl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<LibrarySearch>) : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        setFailedQ(null);
        setSearch(data);
      })
      .catch(() => {
        if (!ctl.signal.aborted) setFailedQ(q);
      });
    return () => ctl.abort();
  }, [p.q, search?.q, attempt]);
  const failed = !!p.q && failedQ === p.q && search?.q !== p.q;
  const retrySearch = () => {
    setFailedQ(null);
    setAttempt((n) => n + 1);
  };
  // While a new query loads, the last results stay on screen.
  const searching = !!p.q && search?.q !== p.q && !failed;

  // ---------------------------------------------------------------- filter, count, sort
  const filters: LibraryFilters = useMemo(
    () => ({ shelf: p.shelf, trust: p.trust, cleanup: p.cleanup, lob: p.lob, topic: p.topic, type: p.type, origin: p.origin, queue: p.queue, all: p.all === "1" }),
    [p.shelf, p.trust, p.cleanup, p.lob, p.topic, p.type, p.origin, p.queue, p.all],
  );
  const hitMap = useMemo(() => (search && p.q ? new Map(search.hits.map((h) => [h.id, h])) : null), [search, p.q]);
  const [more, setMore] = useState<{ q: string; map: Record<string, string> }>({ q: "", map: {} });
  const base = useMemo(() => (hitMap ? rows.filter((r) => hitMap.has(r.id)) : rows), [rows, hitMap]);
  const counts = useMemo(() => facetCounts(base, filters, now), [base, filters, now]);
  const baseSort = defaultSort(p.queue);
  const sort = p.sort ?? (hitMap ? "match" : baseSort);
  const view: LibraryTableRow[] = useMemo(() => {
    const filtered = filterRows(base, filters, now);
    const sorted = sort === "match" ? (hitMap ? [...filtered].sort((a, b) => hitMap.get(a.id)!.rank - hitMap.get(b.id)!.rank) : sortRows(filtered, baseSort)) : sortRows(filtered, sort);
    return hitMap ? sorted.map((r) => ({ ...r, snippet: hitMap.get(r.id)?.snippet ?? (more.q === search?.q ? more.map[r.id] : undefined) })) : sorted;
  }, [base, filters, now, sort, hitMap, baseSort, more, search?.q]);

  // L-09: every match comes back, snippets only for the first rows. The rest are fetched as they scroll into view.
  const [range, setRange] = useState<[number, number]>([0, 60]);
  const onRangeChange = useCallback((start: number, end: number) => setRange((r) => (r[0] === start && r[1] === end ? r : [start, end])), []);
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!hitMap || !search) return;
    const q = search.q;
    const need = view
      .slice(Math.max(0, range[0] - 20), range[1] + 40)
      .filter((r) => r.snippet === undefined && !asked.current.has(`${q}\u0000${r.id}`))
      .map((r) => r.id)
      .slice(0, SNIPPET_BATCH);
    if (need.length === 0) return;
    for (const id of need) asked.current.add(`${q}\u0000${id}`);
    fetch("/content/hits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ q, ids: need }) })
      .then((r) => (r.ok ? (r.json() as Promise<{ q: string; snippets: Record<string, string> }>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => setMore((m) => ({ q: d.q, map: m.q === d.q ? { ...m.map, ...d.snippets } : d.snippets })))
      .catch(() => {
        for (const id of need) asked.current.delete(`${q}\u0000${id}`);
      });
  }, [view, range, hitMap, search]);
  // D-049: retired entries and folded copies stay out of the list until asked for.
  const retiredHidden = useMemo(() => (filters.all ? 0 : filterRows(base, { ...filters, all: true }, now).length - view.length), [base, filters, now, view.length]);
  const firstReview = useMemo(() => rows.filter(awaitsFirstReview).length, [rows]);
  const words = useMemo(() => (p.q ? p.q.split(/\s+/).filter((w) => w.length > 1) : []), [p.q]);

  const anyFilter = FACET_KEYS.some((k) => filters[k]?.length) || !!p.queue;
  const clearFilters = () => void setP({ shelf: null, trust: null, cleanup: null, lob: null, topic: null, type: null, origin: null, queue: null });
  const toggleFacet = (k: FacetKey, v: string) => {
    const cur = p[k];
    void setP({ [k]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] });
  };

  // ---------------------------------------------------------------- selection (the shell's evidence panel is the preview)
  const selectedId = ev?.startsWith("item:") ? ev.split(":")[1] : null;
  const select = useCallback((id: string) => void setEv(`item:${id}`, { history: ev ? "replace" : "push" }), [ev, setEv]);
  const open = useCallback((id: string) => router.push(`/content/${id}`), [router]);

  // ---------------------------------------------------------------- picking for a bulk change (D-048)
  // Picks survive a new search or filter, so a person can gather entries from several.
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [bulk, setBulk] = useState<BulkMode | null>(null);
  const [replacing, setReplacing] = useState(false);
  const wordForm = useRef<HTMLFormElement>(null);
  const pick = useCallback(
    (id: string, index: number, range: boolean) => {
      setPicked((cur) => {
        const next = new Set(cur);
        const on = !cur.has(id);
        if (range && anchor !== null) {
          const [a, b] = anchor < index ? [anchor, index] : [index, anchor];
          for (let i = a; i <= b; i++) if (view[i]) next.add(view[i].id);
        } else if (on) next.add(id);
        else next.delete(id);
        return next;
      });
      setAnchor(index);
    },
    [anchor, view],
  );
  const pickAll = useCallback(() => {
    setPicked((cur) => {
      const all = view.every((r) => cur.has(r.id));
      const next = new Set(cur);
      for (const r of view) {
        if (all) next.delete(r.id);
        else next.add(r.id);
      }
      return next;
    });
  }, [view]);
  const clearPicks = useCallback(() => {
    setPicked(new Set());
    setAnchor(null);
  }, []);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const pickedRows = useMemo(() => [...picked].map((id) => byId.get(id)).filter((r): r is LibraryRow => !!r), [picked, byId]);
  const pickedHidden = useMemo(() => {
    const shown = new Set(view.map((r) => r.id));
    return pickedRows.filter((r) => !shown.has(r.id)).length;
  }, [view, pickedRows]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      if (bulk || replacing) return;
      const key = e.key;
      if (key === "x" && selectedId) {
        e.preventDefault();
        const at = view.findIndex((r) => r.id === selectedId);
        if (at >= 0) pick(selectedId, at, false);
        return;
      }
      if (key === "X") {
        e.preventDefault();
        pickAll();
        return;
      }
      if (key === "Escape" && picked.size && !(e.target as HTMLElement).closest?.("[role=dialog],aside[aria-label=Evidence]")) {
        clearPicks();
        return;
      }
      if (key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (key === "j" || key === "k") {
        if (!view.length) return;
        const at = selectedId ? view.findIndex((r) => r.id === selectedId) : -1;
        const next = at < 0 ? 0 : Math.min(view.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)));
        e.preventDefault();
        select(view[next].id);
        tableRef.current?.reveal(next);
      } else if (key === "Enter" && selectedId) {
        const el = e.target as HTMLElement;
        if (el.closest("a,button,[role=button],aside[aria-label=Evidence]")) return;
        e.preventDefault();
        open(selectedId);
      } else if (key === "f") {
        e.preventDefault();
        document.querySelector<HTMLInputElement>("#library-facets [data-facet-input]")?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, selectedId, select, open, pick, pickAll, clearPicks, picked.size, bulk, replacing]);

  // ---------------------------------------------------------------- columns
  const hasSummaries = useMemo(() => view.some((r) => r.summary), [view]);
  const visible = useMemo(() => {
    // Search results show why each matched; otherwise the tagging pass's summary line, once it has run.
    const v: Record<string, boolean> = { match: !!hitMap, summary: !hitMap && hasSummaries };
    for (const c of OPTIONAL_COLUMNS) v[c] = p.cols.includes(c);
    return v;
  }, [p.cols, hitMap, hasSummaries]);
  const toggleColumn = (c: OptionalColumn, on: boolean) => void setP({ cols: on ? [...new Set([...p.cols, c])] : p.cols.filter((x) => x !== c) });
  const onVisibleChange = useCallback(
    (next: Record<string, boolean>) => void setP({ cols: OPTIONAL_COLUMNS.filter((c) => next[c]) }),
    [setP],
  );

  // ---------------------------------------------------------------- export link: the same params, minus view-only ones
  const exportHref = useMemo(() => {
    const qs = new URLSearchParams();
    if (p.q) qs.set("q", p.q);
    for (const k of FACET_KEYS) if (p[k].length) qs.set(k, p[k].join(","));
    if (p.queue) qs.set("queue", p.queue);
    if (p.all) qs.set("all", "1");
    if (p.sort && p.sort !== "match") qs.set("sort", p.sort);
    const s = qs.toString();
    return `/content/export${s ? `?${s}` : ""}`;
  }, [p]);

  const originText = joinAnd(origins.filter((o) => o !== "manual").map((o) => ORIGIN_WORDS[o] ?? o));
  const lastImport = shortDate(health.lastImportAt, now);
  const total = health.total;

  return (
    <div data-bleed className="flex min-h-full flex-col">
      <div className="px-6 pt-4">
        <div className="mb-3 flex items-end gap-4">
          <div className="min-w-0">
            <h1 className="text-lg leading-6 font-semibold tracking-[-0.005em]">Library</h1>
            <p className="mt-0.5 truncate text-[13px] text-muted-foreground">
              {plural(total, "item")}
              {originText && ` · imported from ${originText}`}
              {lastImport ? ` · last import ${lastImport}` : " · no import recorded"}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {newEntry}
            <a href={exportHref} download className={buttonVariants({ variant: "outline" })}>
              <FileOutput aria-hidden className="size-3.5" />
              Export CSV
            </a>
          </div>
        </div>

        {total > 0 && (
          <>
            <div role="search" className="relative">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-tertiary" />
              <Input
                ref={searchRef}
                type="search"
                aria-label="Search the library"
                placeholder={`Search ${fmt(total)} answers and documents`}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    if (text) setText("");
                    else e.currentTarget.blur();
                  }
                }}
                className="h-10 pr-10 pl-9 text-[14px] [&::-webkit-search-cancel-button]:hidden"
              />
              <kbd aria-hidden className="kbd absolute top-1/2 right-3 -translate-y-1/2">
                /
              </kbd>
            </div>

            <div className="mt-3.5">
              <HealthStrip health={health} />
            </div>

            <div role="group" aria-label="Queues" className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={p.queue === "review"}
                onClick={() => void setP({ queue: p.queue === "review" ? null : "review" })}
                className={cn(
                  "inline-flex h-8 items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-[13px] hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
                  p.queue === "review" && "border-foreground shadow-[inset_0_0_0_1px_var(--text)]",
                )}
              >
                <CircleDashed aria-hidden className="size-3.5 text-muted-foreground" />
                Needs review <span className="font-semibold tabular-nums">{fmt(health.reviewNeeded)}</span>
              </button>
              {firstReview > 0 && (
                <button
                  type="button"
                  aria-pressed={p.queue === "unreviewed"}
                  onClick={() => void setP({ queue: p.queue === "unreviewed" ? null : "unreviewed", sort: null })}
                  className={cn(
                    "inline-flex h-8 items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-[13px] hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
                    p.queue === "unreviewed" && "border-foreground shadow-[inset_0_0_0_1px_var(--text)]",
                  )}
                >
                  <ListChecks aria-hidden className="size-3.5 text-muted-foreground" />
                  Not reviewed yet <span className="font-semibold tabular-nums">{fmt(firstReview)}</span>
                </button>
              )}
              {health.withReviewDates > 0 ? (
                <button
                  type="button"
                  aria-pressed={p.queue === "expiring"}
                  onClick={() => void setP({ queue: p.queue === "expiring" ? null : "expiring" })}
                  className={cn(
                    "inline-flex h-8 items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-[13px] hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
                    p.queue === "expiring" && "border-foreground shadow-[inset_0_0_0_1px_var(--text)]",
                  )}
                >
                  <History aria-hidden className="size-3.5 text-muted-foreground" />
                  Expiring in 30 days <span className="font-semibold tabular-nums">{fmt(health.expiring)}</span>
                </button>
              ) : (
                <span className="inline-flex h-8 items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-[13px]">
                  <History aria-hidden className="size-3.5 text-muted-foreground" />
                  Expiring in 30 days <span className="font-semibold tabular-nums">0</span>
                  <span className="text-xs text-muted-foreground">no review dates set</span>
                </span>
              )}
            </div>
          </>
        )}
      </div>

      {total === 0 ? (
        <div className="mx-6 mt-4 rounded-md border border-dashed border-border-strong bg-surface px-6 py-10 text-center">
          <p className="text-sm">The library is empty. Import the Responsive export from Settings.</p>
          <Link href="/settings" className="mt-2 inline-block text-[13px] text-link hover:underline">
            Open Settings
          </Link>
        </div>
      ) : (
        <div className="mt-3.5 grid flex-1 grid-cols-[184px_minmax(0,1fr)] border-t border-border">
          <FacetColumn counts={counts} selected={filters} onToggle={toggleFacet} onClear={(k) => void setP({ [k]: null })} />
          <div className="@container min-w-0 border-l border-border">
            {picked.size > 0 ? (
              <div role="toolbar" aria-label="Change the picked entries" className="flex h-11 items-center gap-2 border-b border-border bg-selection/40 px-3 text-[13px]">
                <span aria-live="polite" className="truncate font-medium">
                  {plural(picked.size, "entry", "entries")} picked
                  {pickedHidden > 0 && <span className="font-normal text-muted-foreground"> · {fmt(pickedHidden)} not in this view</span>}
                </span>
                <button type="button" onClick={clearPicks} className="shrink-0 rounded-sm px-1 text-link hover:underline focus-visible:outline-2 focus-visible:outline-focus">
                  Clear
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  <Menu.Root>
                    <Menu.Trigger className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Change
                      <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
                    </Menu.Trigger>
                    <Menu.Portal>
                      <Menu.Positioner sideOffset={4} align="end" className="z-50">
                        <Menu.Popup className={MENU_POPUP}>
                          {(
                            [
                              ["owner", "Owner"],
                              ["topic", "Topics"],
                              ["lob", "Line of business"],
                              ["date", "Next review date"],
                            ] as const
                          ).map(([m, label]) => (
                            <Menu.Item key={m} onClick={() => setBulk(m)} className={MENU_ITEM}>
                              {label}
                            </Menu.Item>
                          ))}
                          <Menu.Item onClick={() => setReplacing(true)} className={MENU_ITEM}>
                            Find and replace in these
                          </Menu.Item>
                          <Menu.Separator className="my-1 h-px bg-border" />
                          <Menu.Item disabled={picked.size > WORD_MAX} onClick={() => wordForm.current?.requestSubmit()} className={MENU_ITEM}>
                            Download for Word{picked.size > WORD_MAX ? ` (up to ${WORD_MAX})` : ""}
                          </Menu.Item>
                        </Menu.Popup>
                      </Menu.Positioner>
                    </Menu.Portal>
                  </Menu.Root>
                  <Button size="sm" variant="outline" onClick={() => setBulk("review")}>
                    Send for review
                  </Button>
                  <Button size="sm" onClick={() => setBulk("decision")}>
                    Record decision
                  </Button>
                </div>
                <form ref={wordForm} method="post" action="/content/word" className="hidden">
                  <input type="hidden" name="ids" value={[...picked].join(",")} />
                </form>
              </div>
            ) : (
            <div className="flex h-11 items-center gap-2 border-b border-border px-3 text-[13px] text-muted-foreground">
              <span aria-live="polite" className="truncate">
                {failed ? (
                  <>
                    Search didn&rsquo;t load.{" "}
                    <button type="button" onClick={retrySearch} className="rounded-sm px-1 text-link hover:underline focus-visible:outline-2 focus-visible:outline-focus">
                      Retry
                    </button>
                  </>
                ) : searching && !search ? "Searching" : hitMap ? `${plural(view.length, "match", "matches")} for “${p.q}”` : plural(view.length, "item")}
                {hitMap && search && search.hits.length >= search.limit && ` (top ${fmt(search.limit)})`}
              </span>
              {anyFilter && (
                <button type="button" onClick={clearFilters} className="shrink-0 rounded-sm px-1 text-link hover:underline focus-visible:outline-2 focus-visible:outline-focus">
                  Clear filters
                </button>
              )}
              {(retiredHidden > 0 || filters.all) && (
                <button
                  type="button"
                  onClick={() => void setP({ all: filters.all ? null : "1" })}
                  title="Archived, replaced and rejected entries, and copies folded into another entry"
                  className="shrink-0 truncate rounded-sm px-1 text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {filters.all ? "Hide retired copies" : `${fmt(retiredHidden)} retired or folded hidden`}
                </button>
              )}
              <span className="ml-auto shrink-0">Sort</span>
              <SortMenu value={sort} searching={!!hitMap} onChange={(v) => void setP({ sort: v === (hitMap ? "match" : baseSort) ? null : v })} />
              <ColumnsMenu shown={p.cols} onToggle={toggleColumn} />
              <button
                type="button"
                onClick={() => setReplacing(true)}
                disabled={view.length === 0}
                className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-[13px] font-medium text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50"
              >
                <Replace aria-hidden className="size-3.5" />
                Find and replace
              </button>
            </div>
            )}
            {view.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm">{hitMap ? `No items match “${p.q}”${anyFilter ? " with these filters" : ""}.` : "No items match these filters."}</p>
                <div className="mt-2 flex justify-center gap-3 text-[13px]">
                  {anyFilter && (
                    <button type="button" onClick={clearFilters} className="text-link hover:underline">
                      Clear filters
                    </button>
                  )}
                  {hitMap && (
                    <button type="button" onClick={() => setText("")} className="text-link hover:underline">
                      Clear search
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <LibraryTable
                ref={tableRef}
                rows={view}
                selectedId={selectedId}
                visible={visible}
                onVisibleChange={onVisibleChange}
                onSelect={select}
                onOpen={open}
                roster={roster}
                words={words}
                picked={picked}
                onPick={pick}
                onPickAll={pickAll}
                onRangeChange={onRangeChange}
              />
            )}
          </div>
        </div>
      )}
      <BulkSheet mode={bulk} items={pickedRows} roster={roster} onClose={() => setBulk(null)} onDone={clearPicks} />
      <FindReplaceSheet
        open={replacing}
        onOpenChange={setReplacing}
        ids={picked.size ? [...picked] : view.map((r) => r.id)}
        scope={picked.size ? `the ${plural(picked.size, "picked entry", "picked entries")}` : anyFilter || hitMap ? `the ${plural(view.length, "entry", "entries")} shown` : `all ${plural(view.length, "entry", "entries")}`}
      />
    </div>
  );
}
