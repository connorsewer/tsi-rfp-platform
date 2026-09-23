"use client";

import { CircleDashed, CircleX, FileOutput, History, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsArrayOf, parseAsString, parseAsStringLiteral, useQueryState, useQueryStates } from "nuqs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FACET_KEYS, QUEUES, SORTS, facetCounts, filterRows, sortRows, type FacetKey, type LibraryFilters, type LibraryRow } from "@/lib/library/facets";
import type { LibraryHealth } from "@/lib/library/load";
import type { LibraryHit } from "@/lib/library/search";
import { cn } from "@/lib/utils";
import { FacetColumn } from "./facet-column";
import { HealthStrip } from "./health-strip";
import { fmt, plural, shortDate } from "./labels";
import { LibraryTable, OPTIONAL_COLUMNS, type LibraryTableHandle, type LibraryTableRow, type OptionalColumn } from "./library-table";
import { ColumnsMenu, SortMenu } from "./table-menus";
import { typingIn } from "./keys";

const list = parseAsArrayOf(parseAsString).withDefault([]);
const PARAMS = {
  q: parseAsString.withDefault(""),
  shelf: list,
  trust: list,
  lob: list,
  topic: list,
  type: list,
  origin: list,
  queue: parseAsStringLiteral(QUEUES),
  sort: parseAsStringLiteral([...SORTS, "match"] as const),
  cols: parseAsArrayOf(parseAsStringLiteral(OPTIONAL_COLUMNS)).withDefault([]),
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
  initialSearch: { q: string; hits: LibraryHit[]; limit: number } | null;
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
  useEffect(() => {
    if (!p.q || search?.q === p.q) return;
    const ctl = new AbortController();
    fetch(`/content/hits?q=${encodeURIComponent(p.q)}`, { signal: ctl.signal })
      .then((r) => r.json() as Promise<{ q: string; hits: LibraryHit[]; limit: number }>)
      .then((data) => setSearch(data))
      .catch(() => {});
    return () => ctl.abort();
  }, [p.q, search?.q]);
  // While a new query loads, the last results stay on screen.
  const searching = !!p.q && search?.q !== p.q;

  // ---------------------------------------------------------------- filter, count, sort
  const filters: LibraryFilters = useMemo(() => ({ shelf: p.shelf, trust: p.trust, lob: p.lob, topic: p.topic, type: p.type, origin: p.origin, queue: p.queue }), [p.shelf, p.trust, p.lob, p.topic, p.type, p.origin, p.queue]);
  const hitMap = useMemo(() => (search && p.q ? new Map(search.hits.map((h) => [h.id, h])) : null), [search, p.q]);
  const base = useMemo(() => (hitMap ? rows.filter((r) => hitMap.has(r.id)) : rows), [rows, hitMap]);
  const counts = useMemo(() => facetCounts(base, filters, now), [base, filters, now]);
  const sort = p.sort ?? (hitMap ? "match" : "used");
  const view: LibraryTableRow[] = useMemo(() => {
    const filtered = filterRows(base, filters, now);
    const sorted = sort === "match" ? (hitMap ? [...filtered].sort((a, b) => hitMap.get(a.id)!.rank - hitMap.get(b.id)!.rank) : sortRows(filtered, "used")) : sortRows(filtered, sort);
    return hitMap ? sorted.map((r) => ({ ...r, snippet: hitMap.get(r.id)?.snippet })) : sorted;
  }, [base, filters, now, sort, hitMap]);
  const words = useMemo(() => (p.q ? p.q.split(/\s+/).filter((w) => w.length > 1) : []), [p.q]);

  const anyFilter = FACET_KEYS.some((k) => filters[k]?.length) || !!p.queue;
  const clearFilters = () => void setP({ shelf: null, trust: null, lob: null, topic: null, type: null, origin: null, queue: null });
  const toggleFacet = (k: FacetKey, v: string) => {
    const cur = p[k];
    void setP({ [k]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] });
  };

  // ---------------------------------------------------------------- selection (the shell's evidence panel is the preview)
  const selectedId = ev?.startsWith("item:") ? ev.split(":")[1] : null;
  const select = useCallback((id: string) => void setEv(`item:${id}`, { history: ev ? "replace" : "push" }), [ev, setEv]);
  const open = useCallback((id: string) => router.push(`/content/${id}`), [router]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      const key = e.key;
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
  }, [view, selectedId, select, open]);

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
              <span className="inline-flex h-8 items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-[13px]">
                <CircleX aria-hidden className="size-3.5 text-muted-foreground" />
                Conflicting <span className="text-xs text-muted-foreground">not checked yet</span>
              </span>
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
            <div className="flex h-11 items-center gap-2 border-b border-border px-3 text-[13px] text-muted-foreground">
              <span aria-live="polite" className="truncate">
                {searching && !search ? "Searching" : hitMap ? `${plural(view.length, "match", "matches")} for “${p.q}”` : plural(view.length, "item")}
                {hitMap && search && search.hits.length >= search.limit && ` (top ${fmt(search.limit)})`}
              </span>
              {anyFilter && (
                <button type="button" onClick={clearFilters} className="shrink-0 rounded-sm px-1 text-link hover:underline focus-visible:outline-2 focus-visible:outline-focus">
                  Clear filters
                </button>
              )}
              <span className="ml-auto shrink-0">Sort</span>
              <SortMenu value={sort} searching={!!hitMap} onChange={(v) => void setP({ sort: v === (hitMap ? "match" : "used") ? null : v })} />
              <ColumnsMenu shown={p.cols} onToggle={toggleColumn} />
            </div>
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
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
