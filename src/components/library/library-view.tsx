"use client";

import { ChevronDown, FileOutput, Replace, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsArrayOf, parseAsString, parseAsStringLiteral, useQueryState, useQueryStates } from "nuqs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageHeader } from "@/components/tsi/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { WORD_MAX } from "@/lib/library/bulk-choices";
import { Input } from "@/components/ui/input";
import { FACET_KEYS, QUEUES, SORTS, defaultSort, facetCounts, filterRows, sortRows, type FacetKey, type LibraryFilters, type LibraryRow, type Queue } from "@/lib/library/facets";
import type { LibraryHealth } from "@/lib/library/load";
import type { LibrarySearch } from "@/lib/library/search";
import { FacetColumn, FacetSheet } from "./facet-column";
import { cn } from "@/lib/utils";
import { HealthStrip } from "./health-strip";
import { countGrouped } from "@/lib/format/count";
import { fmt, shortDate } from "./labels";
import { LibraryTable, OPTIONAL_COLUMNS, type LibraryTableHandle, type LibraryTableRow, type OptionalColumn } from "./library-table";
import { BulkSheet, type BulkMode } from "./bulk-sheet";
import { FindReplaceSheet } from "./find-replace";
import { ColumnsMenu, SortMenu } from "./table-menus";
import { useKeys } from "@/components/shell/keymap";
import { useCanWrite } from "@/components/shell/who-can";
import { typingIn } from "./keys";
import { Tip } from "@/components/tsi/tip";

/** The server builds this many snippets per ask (SNIPPET_BATCH in lib/library/search.ts). */
const SNIPPET_BATCH = 200;


const list = parseAsArrayOf(parseAsString).withDefault([]);
const PARAMS = {
  q: parseAsString.withDefault(""),
  shelf: list,
  trust: list,
  cleanup: list,
  lob: list,
  topic: list,
  owner: list,
  type: list,
  origin: list,
  queue: parseAsStringLiteral(QUEUES),
  sort: parseAsStringLiteral([...SORTS, "match"] as const),
  cols: parseAsArrayOf(parseAsStringLiteral(OPTIONAL_COLUMNS)).withDefault([]),
  all: parseAsStringLiteral(["1"] as const),
};

const QUEUE_WORDS: Record<Queue, string> = { review: "in review", unreviewed: "never reviewed", expiring: "review due in 30 days" };
const IN_APP = new Set(["manual", "rfp_answer", "sme_answer", "document_library"]);

const ORIGIN_WORDS: Record<string, string> = {
  responsive_export: "Responsive",
  kb_wiki: "the knowledge base",
  library_doc: "the library document",
  facts_registry: "the facts registry",
  document_library: "files added in the app",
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
  /** The Add menu (P2), rendered by the page with its server actions bound. */
  newEntry?: React.ReactNode;
  /** D-070: the AI cleanup line under the health figures. */
  cleanup?: React.ReactNode;
}

/** content-home.md. Filters, sort, search and the selected item all live in the URL. */
export function LibraryView({ rows, health, origins, roster, nowIso, initialSearch, newEntry, cleanup }: LibraryViewProps) {
  const router = useRouter();
  // Design C1: a viewer searches and reads; picking, bulk changes and find and replace are a writer's.
  const canWrite = useCanWrite();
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
    () => ({ shelf: p.shelf, trust: p.trust, cleanup: p.cleanup, lob: p.lob, topic: p.topic, owner: p.owner, type: p.type, origin: p.origin, queue: p.queue, all: p.all === "1" }),
    [p.shelf, p.trust, p.cleanup, p.lob, p.topic, p.owner, p.type, p.origin, p.queue, p.all],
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
    return hitMap ? sorted.map((r) => ({ ...r, near: hitMap.get(r.id)?.near, snippet: hitMap.get(r.id)?.snippet ?? (more.q === search?.q ? more.map[r.id] : undefined) })) : sorted;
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
  const words = useMemo(() => (p.q ? p.q.split(/\s+/).filter((w) => w.length > 1) : []), [p.q]);

  const anyFilter = FACET_KEYS.some((k) => filters[k]?.length) || !!p.queue;
  const clearFilters = () => void setP({ shelf: null, trust: null, cleanup: null, lob: null, topic: null, owner: null, type: null, origin: null, queue: null });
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

  // The bulk and find-and-replace sheets are dialogs, so the keymap stands these down while one is open.
  const move = (step: 1 | -1) => {
    if (!view.length) return false;
    const at = selectedId ? view.findIndex((r) => r.id === selectedId) : -1;
    const next = at < 0 ? 0 : Math.min(view.length - 1, Math.max(0, at + step));
    select(view[next].id);
    tableRef.current?.reveal(next);
  };

  useKeys(
    [
      { keys: "j", label: "Next entry", run: () => move(1) },
      { keys: "k", label: "Previous entry", run: () => move(-1) },
      {
        keys: "enter",
        label: "Open the selected entry",
        run: (e) => {
          if (!selectedId || (e.target as HTMLElement).closest?.("a,button,[role=button],aside[aria-label=Evidence]")) return false;
          open(selectedId);
        },
      },
      {
        keys: "x",
        label: "Pick the selected entry",
        enabled: canWrite,
        run: () => {
          if (!selectedId) return false;
          const at = view.findIndex((r) => r.id === selectedId);
          if (at >= 0) pick(selectedId, at, false);
        },
      },
      { keys: "shift+x", label: "Pick every entry shown", enabled: canWrite, run: () => pickAll() },
      {
        keys: "escape",
        label: "Clear picks",
        enabled: picked.size > 0,
        // Esc in a field or the evidence panel belongs there.
        run: (e) => (typingIn(e.target) || (e.target as HTMLElement).closest?.("aside[aria-label=Evidence]") ? false : clearPicks()),
      },
      {
        keys: "/",
        label: "Search",
        run: () => {
          searchRef.current?.focus();
          searchRef.current?.select();
        },
      },
      { keys: "f", label: "Filter by facet", run: () => void document.querySelector<HTMLInputElement>("#library-facets [data-facet-input]")?.focus() },
    ],
    { group: "Library" },
  );

  // ---------------------------------------------------------------- columns
  const hasSummaries = useMemo(() => view.some((r) => r.summary), [view]);
  const visible = useMemo(() => {
    // Search results stack the matching words under each title (LI-03), with only Trust and Used
    // beside them; otherwise the tagging pass's summary line shows, once it has run.
    const v: Record<string, boolean> = { match: false, summary: !hitMap && hasSummaries, topic: !hitMap, lob: !hitMap };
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

  // Entries written here, or added from an approved RFP answer or an expert reply, weren't imported.
  const originText = joinAnd(origins.filter((o) => !IN_APP.has(o)).map((o) => ORIGIN_WORDS[o] ?? o));
  const lastImport = shortDate(health.lastImportAt, now);
  const total = health.total;
  const shownCount = searching && !search ? "Searching" : hitMap ? `${countGrouped(view.length, "match", "matches")} for “${p.q}”` : countGrouped(view.length, "entry", "entries");

  const searchBox = (hideNarrow: boolean) => (
    <div role="search" className={cn("relative w-72 min-w-36 shrink @max-xl:w-auto @max-xl:basis-full", hideNarrow && "@max-xl:hidden")}>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-tertiary" />
      <Input
        ref={searchRef}
        type="search"
        aria-label="Search the library"
        placeholder="Search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            if (text) setText("");
            else e.currentTarget.blur();
          }
        }}
        className="h-8 pr-8 pl-8 text-table [&::-webkit-search-cancel-button]:hidden"
      />
      <kbd aria-hidden className="kbd absolute top-1/2 right-2 -translate-y-1/2 @max-xl:hidden">
        /
      </kbd>
    </div>
  );

  return (
    <div data-bleed className="@container/library flex min-h-full flex-col">
      <div className="@container flex flex-col gap-5 px-6 pt-5 pb-4 @max-xl:gap-4 @max-xl:px-4">
        <PageHeader
          title="Library"
          meta={
            <>
              {countGrouped(total, "entry", "entries")}
              {originText && ` · imported from ${originText}`}
              {lastImport ? ` · last import ${lastImport}` : " · no import recorded"}
            </>
          }
          actions={
            <>
              {newEntry}
              {/* LI-04: with the preview open the header narrows; the labels fold to icons rather than the buttons dropping a row. */}
              <DropdownMenu>
                <Tip text={"Export"}><DropdownMenuTrigger className={buttonVariants({ variant: "ghost", className: "@max-xl:hidden" })}>
                  <FileOutput aria-hidden className="size-3.5" />
                  <span className="@max-3xl:sr-only">Export</span>
                  <ChevronDown aria-hidden className="text-muted-foreground" />
                </DropdownMenuTrigger></Tip>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem render={<a href={exportHref} download />}>CSV, this view</DropdownMenuItem>
                  {/* D-153: the whole usable Library as Markdown files, for other tools to read. */}
                  <DropdownMenuItem render={<a href="/content/export/markdown" download />}>Markdown, whole library</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          }
        />

        {total > 0 && (
          <>
            {/* Beauty pass P7: the cleanup item ends the counts line; the search sits in the table's toolbar. */}
            <div className="-mt-1">
              <HealthStrip health={health} tail={cleanup} />
            </div>
          </>
        )}
      </div>

      {total === 0 ? (
        <div className="px-6">
          <EmptyState variant="panel" title="The library is empty" body="Use Add above: Upload from Word brings in the answer library, and New entry adds one answer at a time." />
        </div>
      ) : (
        <div className="grid flex-1 border-t border-border @2xl/library:grid-cols-[184px_minmax(0,1fr)]">
          <FacetColumn counts={counts} names={roster} selected={filters} onToggle={toggleFacet} onClear={(k) => void setP({ [k]: null })} />
          <div className="@container min-w-0 @2xl/library:border-l @2xl/library:border-border">
            {picked.size > 0 ? (
              <div role="toolbar" aria-label="Change the picked entries" className="flex h-11 items-center gap-2 border-b border-border bg-selection/40 px-3 text-table">
                {searchBox(true)}
                <span aria-live="polite" className="truncate font-semibold">
                  {countGrouped(picked.size, "entry", "entries")} picked
                  {pickedHidden > 0 && <span className="font-normal text-muted-foreground"> · {fmt(pickedHidden)} not in this view</span>}
                </span>
                <button type="button" onClick={clearPicks} className="shrink-0 rounded-sm px-1 text-link hover:underline focus-visible:focus-ring">
                  Clear
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  <DropdownMenu>
                    <DropdownMenuTrigger className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Change
                      <ChevronDown aria-hidden className="text-muted-foreground" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto min-w-52">
                      {(
                        [
                          ["owner", "Owner"],
                          ["topic", "Topics"],
                          ["lob", "Line of business"],
                          ["date", "Next review date"],
                        ] as const
                      ).map(([m, label]) => (
                        <DropdownMenuItem key={m} onClick={() => setBulk(m)}>
                          {label}
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuItem onClick={() => setReplacing(true)}>Find and replace in these</DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem disabled={picked.size > WORD_MAX} onClick={() => wordForm.current?.requestSubmit()}>
                        Download for Word{picked.size > WORD_MAX ? ` (up to ${WORD_MAX})` : ""}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button size="sm" variant="outline" onClick={() => setBulk("review")}>
                    Send for review
                  </Button>
                  <Button size="sm" onClick={() => setBulk("decision")}>
                    Record trust decision
                  </Button>
                </div>
                <form ref={wordForm} method="post" action="/content/word" className="hidden">
                  <input type="hidden" name="ids" value={[...picked].join(",")} />
                </form>
              </div>
            ) : (
            // On a narrow table the search takes the toolbar's first row and the rest wraps under it.
            <div className="flex h-11 items-center gap-2 border-b border-border px-3 text-table text-muted-foreground @max-xl:h-auto @max-xl:flex-wrap @max-xl:gap-y-1 @max-xl:pt-2 @max-xl:pb-0.5">
              {searchBox(false)}
              <span aria-live="polite" className="truncate" title={failed ? undefined : `${shownCount}${p.queue ? ` · ${QUEUE_WORDS[p.queue]}` : ""}`}>
                {failed ? (
                  <>
                    Search didn&rsquo;t load.{" "}
                    <button type="button" onClick={retrySearch} className="rounded-sm px-1 text-link hover:underline focus-visible:focus-ring">
                      Retry
                    </button>
                  </>
                ) : (
                  shownCount
                )}
                {/* LI-05: the Queues control is gone (the trust facets and the To review tab cover it); a link that opens a queue still names it here. */}
                {p.queue && !failed && ` · ${QUEUE_WORDS[p.queue]}`}
                {hitMap && search && search.hits.length >= search.limit && ` (top ${fmt(search.limit)})`}
              </span>
              {/* Audit 2 P4: Ask folded into search. The draft page reads the closest entries by meaning. Design audit B15: not offered on zero matches. */}
              {hitMap && p.q.trim() && view.length > 0 && (
                <Link href={`/content/search?q=${encodeURIComponent(p.q.trim())}`} className="shrink-0 rounded-sm px-1 text-link hover:underline focus-visible:focus-ring">
                  Draft an answer from these
                </Link>
              )}
              {anyFilter && (
                <button type="button" onClick={clearFilters} className="shrink-0 rounded-sm px-1 text-link hover:underline focus-visible:focus-ring">
                  Clear filters
                </button>
              )}
              {(retiredHidden > 0 || filters.all) && (
                <button
                  type="button"
                  onClick={() => void setP({ all: filters.all ? null : "1" })}
                  title="Archived, replaced and rejected entries, and copies folded into another entry"
                  className="shrink-0 truncate rounded-sm px-1 text-muted-foreground hover:text-foreground hover:underline focus-visible:focus-ring"
                >
                  {filters.all ? "Hide retired copies" : `${fmt(retiredHidden)} retired or folded hidden`}
                </button>
              )}
              <span className="ml-auto" />
              <FacetSheet counts={counts} names={roster} selected={filters} onToggle={toggleFacet} onClear={(k) => void setP({ [k]: null })} shown={view.length} />
              <SortMenu value={sort} searching={!!hitMap} onChange={(v) => void setP({ sort: v === (hitMap ? "match" : baseSort) ? null : v })} />
              <ColumnsMenu shown={p.cols} onToggle={toggleColumn} />
              {/* Design audit B15: with nothing listed there is nothing to replace in, so it isn't offered (never a dead button). */}
              {canWrite && view.length > 0 && (
                <Button variant="ghost" size="sm" onClick={() => setReplacing(true)} aria-label="Find and replace" className="@max-xl:px-1.5">
                  <Replace aria-hidden />
                  <span className="@max-xl:hidden">Find and replace</span>
                </Button>
              )}
            </div>
            )}
            {view.length === 0 ? (
              <EmptyState
                className="px-4 py-6"
                title={hitMap ? `No entries match “${p.q}”${anyFilter ? " with these filters" : ""}.` : "No entries match these filters."}
                action={
                  <span className="flex gap-3">
                    {anyFilter && (
                      <button type="button" onClick={clearFilters} className="text-link hover:underline focus-visible:focus-ring">
                        Clear filters
                      </button>
                    )}
                    {hitMap && (
                      <button type="button" onClick={() => setText("")} className="text-link hover:underline focus-visible:focus-ring">
                        Clear search
                      </button>
                    )}
                  </span>
                }
              />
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
                stacked={!!hitMap}
                picked={canWrite ? picked : undefined}
                onPick={canWrite ? pick : undefined}
                onPickAll={canWrite ? pickAll : undefined}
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
        scope={picked.size ? `the ${countGrouped(picked.size, "picked entry", "picked entries")}` : anyFilter || hitMap ? `the ${countGrouped(view.length, "entry", "entries")} shown` : `all ${countGrouped(view.length, "entry", "entries")}`}
      />
    </div>
  );
}
