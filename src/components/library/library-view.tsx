"use client";

import { BookOpen, ChevronDown, FileOutput, Replace, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { parseAsArrayOf, parseAsString, parseAsStringLiteral, useQueryState, useQueryStates } from "nuqs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/tsi/empty-state";
import { FindField } from "@/components/tsi/list-toolbar";
import { PageHeader } from "@/components/tsi/page-header";
import { useAddActs, type AddActsProps } from "./add-menu";
import { DraftAnswerLink } from "./draft-answer-link";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { LibraryDownloadItems } from "./library-downloads";
import { WORD_MAX } from "@/lib/library/bulk-choices";
import { Checkbox } from "@/components/ui/checkbox";
import { cleanupListWords } from "@/lib/library/cleanup-lists";
import { REVIEW_DUE_DAYS, FACET_KEYS, QUEUES, SORTS, defaultSort, facetCounts, filterRows, hasFilters, parseLibraryParams, sortRows, type FacetKey, type LibraryFilters, type LibraryRow, type LibrarySort, type Queue } from "@/lib/library/facets";
import { sameParams, type SavedView } from "@/lib/library/view-params";
import { ViewDialog, mayChange, paramsOf, type SavedViewsProps, type ViewDialogMode } from "./saved-views";
import type { LibraryHealth } from "@/lib/library/load";
import type { LibraryReviewProgress } from "@/lib/library/progress";
import type { LibrarySearch } from "@/lib/library/search";
import { PREVIEW_COPY_ID } from "./copy-answer";
import { FILTER_TRIGGER_ID, FilterChips, FilterMenu, MENU_FACETS, ViewMenu } from "./filter-menus";
import { cn } from "@/lib/utils";
import { HealthStrip } from "./health-strip";
import { countGrouped } from "@/lib/format/count";
import { fmt } from "./labels";
import { LibraryTable, OPTIONAL_COLUMNS, type LibraryTableHandle, type LibraryTableRow, type OptionalColumn } from "./library-table";
import { BulkSheet, type BulkMode } from "./bulk-sheet";
import { FindReplaceSheet } from "./find-replace";
import { ColumnsMenu, LIBRARY_LAYOUTS, LayoutMenu, SortMenu, type LibraryLayout } from "./table-menus";
import { PREF_COOKIES, setPref } from "@/lib/shell/prefs";
import { ReadingList } from "./reading-list";
import { entryHref, groupsUnder, inViewOrder, titleParts } from "@/lib/library/reading";
import { setListFrom } from "@/lib/library/list-from";
import { useKeys } from "@/components/shell/keymap";
import { useCanWrite } from "@/components/shell/who-can";
import { typingIn } from "./keys";
import { TextLink, LINK_ALONE, LINK_INLINE } from "@/components/tsi/text-link";
import { Tip } from "@/components/tsi/tip";

/** The server builds this many snippets per ask (SNIPPET_BATCH in lib/library/search.ts). */
const SNIPPET_BATCH = 200;


const list = parseAsArrayOf(parseAsString).withDefault([]);
/** One URL param per facet, so a facet added to `FACET_KEYS` is read, saved and cleared with the rest. */
const FACET_PARAMS = Object.fromEntries(FACET_KEYS.map((k) => [k, list])) as Record<FacetKey, typeof list>;
const FACETS_CLEARED = Object.fromEntries(FACET_KEYS.map((k) => [k, null])) as Record<FacetKey, null>;
/** The facets the chips show; Clear filters there keeps the cleanup list, which the View menu sets. */
const MENU_CLEARED = Object.fromEntries(MENU_FACETS.map((k) => [k, null])) as Record<(typeof MENU_FACETS)[number], null>;
const PARAMS = {
  q: parseAsString.withDefault(""),
  ...FACET_PARAMS,
  queue: parseAsStringLiteral(QUEUES),
  sort: parseAsStringLiteral([...SORTS, "match"] as const),
  cols: parseAsArrayOf(parseAsStringLiteral(OPTIONAL_COLUMNS)).withDefault([]),
  all: parseAsStringLiteral(["1"] as const),
  // D-258: the reading list or the table; with no `view`, the one this person last chose (a cookie).
  view: parseAsStringLiteral(LIBRARY_LAYOUTS),
};

export const QUEUE_WORDS: Record<Queue, string> = { review: "in review", unreviewed: "never reviewed", expiring: `review due in ${REVIEW_DUE_DAYS} days` };
export interface LibraryViewProps {
  rows: LibraryRow[];
  health: LibraryHealth;
  /** The library's one review count (`libraryReviewProgress`), for the count line. */
  progress: LibraryReviewProgress;
  roster: Record<string, string>;
  /** D-616: each bid's name, for the Bid filter (bid-facet.ts). */
  bidNames?: Record<string, string>;
  /** Server time, so the expiring queue reads the same on server and client. */
  nowIso: string;
  initialSearch: LibrarySearch | null;
  /** A writer's adding acts, with the page's server actions bound; they go in the header's More menu. */
  adds?: AddActsProps | null;
  /** The oldest Word upload with changes waiting, offered from the More menu. */
  pendingChanges?: { href: string; count: number } | null;
  /** D-070: the AI cleanup line under the health figures. */
  cleanup?: React.ReactNode;
  /** D-258: the layout this person last chose (cookie), for the first paint. */
  initialLayout?: LibraryLayout;
  /** D-264: the saved views, who is looking, and the acts that change them (null for a viewer). */
  views?: SavedViewsProps;
}

/** content-home.md. Filters, sort, search and the selected item all live in the URL. */
export function LibraryView({ rows, health, progress, roster, bidNames, nowIso, initialSearch, adds, pendingChanges, cleanup, initialLayout = "list", views }: LibraryViewProps) {
  const router = useRouter();
  const addActs = useAddActs(adds);
  // A viewer searches and reads; picking, bulk changes and find and replace are a writer's.
  const canWrite = useCanWrite();
  const now = useMemo(() => new Date(nowIso), [nowIso]);
  const [p, setP] = useQueryStates(PARAMS);
  const [ev, setEv] = useQueryState("ev");
  const tableRef = useRef<LibraryTableHandle>(null);
  const searchRef = useRef<HTMLInputElement>(null);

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
  // A failed search says so and offers Retry instead of spinning.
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

  // The facets' values as one key, so a search or a column change keeps the same filters object and its counts.
  const facetKey = FACET_KEYS.map((k) => p[k].join(",")).join("|");
  const filters: LibraryFilters = useMemo(
    () => ({ ...(Object.fromEntries(FACET_KEYS.map((k) => [k, p[k]])) as Record<FacetKey, string[]>), queue: p.queue, all: p.all === "1" }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- facetKey stands for every facet's values.
    [facetKey, p.queue, p.all],
  );
  const names = useMemo(() => ({ people: roster, bids: bidNames }), [roster, bidNames]);
  const hitMap = useMemo(() => (search && p.q ? new Map(search.hits.map((h) => [h.id, h])) : null), [search, p.q]);
  const [more, setMore] = useState<{ q: string; map: Record<string, string> }>({ q: "", map: {} });
  const base = useMemo(() => (hitMap ? rows.filter((r) => hitMap.has(r.id)) : rows), [rows, hitMap]);
  const counts = useMemo(() => facetCounts(base, filters, now), [base, filters, now]);
  const baseSort = defaultSort(p.queue);
  const [chosen, setChosen] = useState<LibraryLayout>(initialLayout);
  const layout = p.view ?? chosen;
  const asTable = layout === "table";
  const chooseLayout = (next: LibraryLayout) => {
    setChosen(next);
    setPref(PREF_COOKIES.libraryLayout, next);
    void setP({ view: null });
  };
  // Trust headings only where they help: not while searching, and not under the usage sorts.
  const grouped = !asTable && groupsUnder(p.sort ?? (p.q ? "match" : baseSort), !!(search && p.q));
  const sort = p.sort ?? (hitMap ? "match" : baseSort);
  const view: LibraryTableRow[] = useMemo(() => {
    const filtered = filterRows(base, filters, now);
    const sorted = sort === "match" ? (hitMap ? [...filtered].sort((a, b) => hitMap.get(a.id)!.rank - hitMap.get(b.id)!.rank) : sortRows(filtered, baseSort)) : sortRows(filtered, sort);
    if (hitMap) return sorted.map((r) => ({ ...r, near: hitMap.get(r.id)?.near, snippet: hitMap.get(r.id)?.snippet ?? (more.q === search?.q ? more.map[r.id] : undefined) }));
    // The reading list groups by trust, so the rows run in group order (j and k, and a shift-click range, follow it).
    return inViewOrder(sorted, grouped);
  }, [base, filters, now, sort, hitMap, baseSort, more, search?.q, grouped]);

  // Every match comes back, snippets only for the first rows. The rest are fetched as they scroll into view.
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
  // A cleanup list on its own: its empty state says the list is done, not that filters missed.
  const onlyList = p.list.length > 0 && !p.q && !p.queue && FACET_KEYS.every((k) => k === "list" || !filters[k]?.length);
  // D-264: a saved view is on when the URL holds exactly its params; picking one sets them and nothing else.
  const [viewDialog, setViewDialog] = useState<ViewDialogMode | null>(null);
  const nowParams = useMemo(() => paramsOf({ ...filters, all: p.all, sort: p.sort }), [filters, p.all, p.sort]);
  const savedViews = useMemo(() => (views?.all ?? []).map((v) => ({ ...v, count: filterRows(rows, parseLibraryParams(v.params).filters, now).length })), [views?.all, rows, now]);
  const activeView = savedViews.find((v) => sameParams(v.params, nowParams)) ?? null;
  const viewCleared = { ...FACETS_CLEARED, queue: null, sort: null, all: null };
  const pickView = (v: SavedView) =>
    void setP({
      ...viewCleared,
      ...(Object.fromEntries(FACET_KEYS.flatMap((k) => (v.params[k] ? [[k, v.params[k].split(",")]] : []))) as Partial<Record<FacetKey, string[]>>),
      queue: (v.params.queue as Queue | undefined) ?? null,
      sort: (v.params.sort as LibrarySort | undefined) ?? null,
      all: v.params.all === "1" ? "1" : null,
    });
  // A cleanup list is a view like the saved ones: All entries or a list starts clean, and the menu counts each with no other filter on.
  const pickList = (l: string | null) => void setP({ ...viewCleared, list: l ? [l] : null });
  const listCounts = useMemo(() => facetCounts(rows, {}, now).list, [rows, now]);
  const clearFilters = () => void setP({ ...FACETS_CLEARED, queue: null });
  const toggleFacet = (k: FacetKey, v: string) => {
    const cur = p[k];
    void setP({ [k]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] });
  };

  const selectedId = ev?.startsWith("item:") ? ev.split(":")[1] : null;
  const selectedAt = useMemo(() => (selectedId ? view.findIndex((r) => r.id === selectedId) : -1), [selectedId, view]);
  const select = useCallback((id: string) => void setEv(`item:${id}`, { history: ev ? "replace" : "push" }), [ev, setEv]);
  // In a cleanup list, when fresh rows drop the entry being previewed (its flag settled, a review, a
  // retire), the one that took its place opens, so the list is worked down in place. A filter or a
  // search never moves it: the rows themselves must change.
  const lastSeen = useRef<{ id: string; at: number; rows: LibraryRow[] } | null>(null);
  const [advanced, setAdvanced] = useState("");
  const inList = p.list.length > 0;
  useEffect(() => {
    if (!selectedId) return;
    if (selectedAt >= 0) {
      lastSeen.current = { id: selectedId, at: selectedAt, rows };
      return;
    }
    const seen = lastSeen.current;
    if (!inList || !seen || seen.id !== selectedId || seen.rows === rows || !view.length) return;
    const next = Math.min(seen.at, view.length - 1);
    void setEv(`item:${view[next].id}`, { history: "replace" });
    setAdvanced(`Next: ${titleParts(view[next].title).question}`);
    tableRef.current?.reveal(next);
  }, [selectedId, selectedAt, rows, view, setEv, inList]);
  // A cleanup list on its own (no search, queue, other filter or retired rows): the entry page can
  // step through it, in the order shown here, so the link carries the sort and the trust grouping.
  const from = useMemo(() => (onlyList && p.list.length === 1 && !p.all ? { list: p.list[0], sort, grouped } : null), [onlyList, p.list, p.all, sort, grouped]);
  useEffect(() => {
    setListFrom(from ? { from, ids: view.map((r) => r.id) } : null);
    return () => setListFrom(null);
  }, [from, view]);
  const open = useCallback(
    (id: string) => {
      const at = view.findIndex((r) => r.id === id);
      router.push(entryHref(id, words, from && at >= 0 ? { ...from, at, next: view[at + 1]?.id } : null));
    },
    [router, words, from, view],
  );

  // Picking for a bulk change (D-048)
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
      { keys: "j", moves: true, label: "Next entry", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous entry", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
        label: "Open the selected entry",
        run: (e) => {
          if (!selectedId || (e.target as HTMLElement).closest?.("a,button,[role=button],aside[aria-label=Evidence]")) return false;
          open(selectedId);
        },
      },
      {
        keys: "x",
        label: "Choose the selected entry",
        enabled: canWrite,
        run: () => {
          if (!selectedId) return false;
          const at = view.findIndex((r) => r.id === selectedId);
          if (at >= 0) pick(selectedId, at, false);
        },
      },
      { keys: "shift+x", moves: true, label: "Pick every entry shown", enabled: canWrite, run: () => pickAll() },
      {
        keys: "escape", moves: true,
        label: "Clear picks",
        enabled: picked.size > 0,
        // Esc in a field or the evidence panel belongs there.
        run: (e) => (typingIn(e.target) || (e.target as HTMLElement).closest?.("aside[aria-label=Evidence]") ? false : clearPicks()),
      },
      {
        keys: "/", moves: true,
        label: "Search",
        run: () => {
          searchRef.current?.focus();
          searchRef.current?.select();
        },
      },
      { keys: "f", moves: true, label: "Filter", run: () => void document.getElementById(FILTER_TRIGGER_ID)?.click() },
      {
        keys: "c",
        label: "Copy the selected entry's answer",
        // The preview's own button, so the copy says the same thing (copy-answer.ts); none when the preview is cut short.
        run: () => {
          const b = document.getElementById(PREVIEW_COPY_ID);
          if (!selectedId || !b) return false;
          b.click();
        },
      },
    ],
    { group: "Library" },
  );

  const hasSummaries = useMemo(() => view.some((r) => r.summary), [view]);
  const visible = useMemo(() => {
    // Search results stack the matching words under each title, with only Trust and Used
    // beside them; otherwise the tagging pass's summary line shows, once it has run.
    const v: Record<string, boolean> = { match: false, summary: !hitMap && hasSummaries, topic: !hitMap, lob: !hitMap };
    for (const c of OPTIONAL_COLUMNS) v[c] = p.cols.includes(c);
    // Line of business is always a column (it drops on a narrow pane); a tick in Columns keeps it.
    v.lob = !hitMap;
    return v;
  }, [p.cols, hitMap, hasSummaries]);
  const toggleColumn = (c: OptionalColumn, on: boolean) => void setP({ cols: on ? [...new Set([...p.cols, c])] : p.cols.filter((x) => x !== c) });
  const onVisibleChange = useCallback(
    (next: Record<string, boolean>) => void setP({ cols: OPTIONAL_COLUMNS.filter((c) => (c === "lob" ? p.cols.includes(c) : next[c])) }),
    [setP, p.cols],
  );

  // D-510: the list's own address, so the files hold what the list shows.
  const listQuery = useMemo(() => {
    const qs = new URLSearchParams();
    if (p.q) qs.set("q", p.q);
    for (const k of FACET_KEYS) if (p[k].length) qs.set(k, p[k].join(","));
    if (p.queue) qs.set("queue", p.queue);
    if (p.all) qs.set("all", "1");
    if (p.sort && p.sort !== "match") qs.set("sort", p.sort);
    return qs.toString();
  }, [p]);

  const total = health.total;
  // The search box shows the words, so the count doesn't repeat them (and isn't cut short beside it).
  const shownCount = searching && !search ? "Searching" : hitMap ? countGrouped(view.length, "match", "matches") : countGrouped(view.length, "entry", "entries");

  // The reading list has no header row, so its pick-all box starts both toolbars (the table keeps its own),
  // and it reads as the table's does: ticked when every entry shown is picked, a dash when some are.
  const pickedShown = useMemo(() => view.reduce((n, r) => n + (picked.has(r.id) ? 1 : 0), 0), [view, picked]);
  const allShown = view.length > 0 && pickedShown === view.length;
  const pickAllBox =
    canWrite && !asTable && view.length > 0 ? (
      <Tip text={allShown ? "Unpick all (Shift X)" : `Pick all ${fmt(view.length)} shown (Shift X)`}>
        <Checkbox
          aria-label={allShown ? "Unpick every entry shown" : `Pick all ${fmt(view.length)} entries shown`}
          checked={allShown}
          indeterminate={pickedShown > 0 && !allShown}
          onCheckedChange={() => pickAll()}
          className="size-3.5 shrink-0 cursor-pointer after:hidden [&_svg]:size-3 @max-xl:hidden"
        />
      </Tip>
    ) : null;

  const searchBox = (hideNarrow: boolean) => (
    <div role="search" className={cn("w-72 min-w-28 shrink @max-xl:order-first @max-xl:w-auto @max-xl:basis-full", hideNarrow && "@max-xl:hidden")}>
      <FindField
        ref={searchRef}
        fit="pane"
        label="Search the library"
        value={text}
        onChange={(v) => setText(v ?? "")}
        // Escape clears what's typed first, then a second Escape leaves the field.
        onKeyDown={(e) => {
          if (e.key === "Escape" && text) {
            setText("");
            e.preventDefault();
          }
        }}
      />
    </div>
  );

  return (
    <div data-bleed className="@container/library flex min-h-full flex-col">
      <div className="@container flex flex-col gap-5 px-(--gutter) pt-5 pb-4 @max-xl:gap-4">
        <PageHeader
          title="Entries"
          meta={
            <>
              {countGrouped(total, "entry", "entries")}
              {/* X-9 (PR 6b): one count line, the review counts in it, not a second line under it. */}
              {total > 0 && <HealthStrip inline health={health} progress={progress} />}
              {/* Something waiting stays in sight: the facts line carries it, not the More menu. */}
              {pendingChanges && (
                <>
                  {" · "}
                  <TextLink inline href={pendingChanges.href}>
                    {pendingChanges.count} {pendingChanges.count === 1 ? "change" : "changes"} from Word to review
                  </TextLink>
                </>
              )}
            </>
          }
          // Rule 10 and the Entries charter: opening an entry is the page's act, so no primary; Draft an answer is the one secondary (D-251), and adding and export are the More menu's.
          secondary={
            adds && (
              <>
                {addActs.dialogs}
                <DraftAnswerLink />
              </>
            )
          }
          more={
            <>
              {addActs.items}
              {adds && <DropdownMenuSeparator />}
              <LibraryDownloadItems tab="entries" query={listQuery} />
              {/* D-153: the whole usable Library as Markdown files, for other tools to read. */}
              <DropdownMenuItem render={<a href="/content/export/markdown" download />}>
                <FileOutput aria-hidden />
                Download Markdown files, whole library
              </DropdownMenuItem>
            </>
          }
        />

        {/* The AI cleanup's running line and its confirm, under the count line; nothing while it is idle. */}
        {total > 0 && cleanup && <div className="-mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-meta empty:hidden">{cleanup}</div>}
      </div>

      {total === 0 ? (
        <div className="px-(--gutter)">
          <EmptyState icon={BookOpen} hue="orchid" variant="panel" title="The library is empty" body="In More above, Upload from Word brings in the answer library and New entry adds one answer at a time." />
        </div>
      ) : (
        <div className="flex-1 border-t border-border">
          <div className="@container min-w-0">
            {picked.size > 0 ? (
              <div role="toolbar" aria-label="Change the picked entries" className="z-[3] flex h-11 items-center gap-2 border-b border-border bg-surface bg-linear-to-r from-selection/40 to-selection/40 px-(--gutter) text-table @xl:sticky @xl:top-0">
                {pickAllBox}
                {searchBox(true)}
                <span aria-live="polite" className="truncate font-semibold">
                  {countGrouped(picked.size, "entry", "entries")} picked
                  {pickedHidden > 0 && <span className="font-normal text-muted-foreground"> · {fmt(pickedHidden)} not in this view</span>}
                </span>
                <button type="button" onClick={clearPicks} className={cn(LINK_ALONE, "shrink-0 rounded-sm px-1")}>
                  Clear
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  {/* Two picked: the side-by-side view that settles a pair (D-072) is one click away. */}
                  {picked.size === 2 && (
                    <a href={`/content/${[...picked][0]}/compare/${[...picked][1]}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                      Compare
                    </a>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Change
                      <ChevronDown aria-hidden className="text-muted-foreground" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto min-w-52">
                      {(
                        [
                          ["owner", "Expert"],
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
            // From a tablet's width up the toolbar stays put while the list scrolls, so Search is always one move away.
            <div className="z-[3] flex h-11 items-center gap-2 border-b border-border bg-surface px-(--gutter) text-table text-muted-foreground @xl:sticky @xl:top-0 @max-xl:h-auto @max-xl:flex-wrap @max-xl:gap-x-1 @max-xl:gap-y-1 @max-xl:pt-2 @max-xl:pb-0.5">
              {pickAllBox}
              <ViewMenu
                list={p.list}
                counts={listCounts}
                total={total}
                onChange={pickList}
                saved={
                  views && {
                    views: savedViews,
                    active: activeView,
                    me: views.me.personId,
                    superAdmin: views.me.role === "super_admin",
                    canSave: !!views.acts && !activeView && hasFilters(filters),
                    mayChange: (v) => !!views.acts && mayChange(v, views.me),
                    onPick: pickView,
                    onSave: () => setViewDialog({ kind: "save", params: nowParams }),
                    onAssign: (v) => setViewDialog({ kind: "assign", view: v }),
                    onArchive: (v) => setViewDialog({ kind: "archive", view: v }),
                  }
                }
              />
              {views && <ViewDialog mode={viewDialog} views={views} names={names} counts={counts} onClose={() => setViewDialog(null)} />}
              {searchBox(false)}
              {/* The total is in the title row; the toolbar counts only what a search or filter narrowed it to. */}
              {/* Says which entry opened after a settle moved the preview on. */}
              <span role="status" className="sr-only">
                {advanced}
              </span>
              {(failed || hitMap || searching || anyFilter || view.length !== total) && (
              <span aria-live="polite" className="shrink-0 truncate" title={failed ? undefined : `${shownCount}${hitMap ? ` for “${p.q}”` : ""}${p.queue ? ` · ${QUEUE_WORDS[p.queue]}` : ""}`}>
                {failed ? (
                  <>
                    Search did not load.{" "}
                    <button type="button" onClick={retrySearch} className={cn(LINK_INLINE, "rounded-sm px-1")}>
                      Retry
                    </button>
                  </>
                ) : (
                  shownCount
                )}
                {/* The Queues control is gone (the trust facets and the To review tab cover it); a link that opens a queue still names it here. */}
                {p.queue && !failed && ` · ${QUEUE_WORDS[p.queue]}`}
                {/* In a cleanup list, where the selected entry sits in it: "Entry 3 of 41". */}
                {p.list.length > 0 && !failed && selectedAt >= 0 && ` · entry ${fmt(selectedAt + 1)} of ${fmt(view.length)}`}
                {hitMap && search && search.hits.length >= search.limit && ` (top ${fmt(search.limit)})`}
              </span>
              )}
              {/* Ask folded into search. The draft page reads the closest entries by meaning. Not offered on zero matches. */}
              {hitMap && p.q.trim() && view.length > 0 && (
                <TextLink href={`/content/search?q=${encodeURIComponent(p.q.trim())}`} className="shrink-0 rounded-sm px-1">
                  Draft<span className="@max-3xl:hidden"> an answer</span> from these
                </TextLink>
              )}
              {/* A queue from a link has no chip, so it keeps its own way out. */}
              {p.queue && (
                <button type="button" onClick={() => void setP({ queue: null })} className={cn(LINK_ALONE, "shrink-0 rounded-sm px-1")}>
                  Show all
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
              <FilterMenu counts={counts} names={names} selected={filters} onToggle={toggleFacet} />
              <SortMenu value={sort} searching={!!hitMap} onChange={(v) => void setP({ sort: v === (hitMap ? "match" : baseSort) ? null : v })} />
              <LayoutMenu value={layout} onChange={chooseLayout} />
              {asTable && <ColumnsMenu shown={p.cols} onToggle={toggleColumn} />}
              {/* With nothing listed there is nothing to replace in, so it isn't offered (never a dead button). */}
              {canWrite && view.length > 0 && (
                <Tip text="Find and replace">
                  <Button variant="ghost" size="sm" onClick={() => setReplacing(true)} aria-label="Find and replace" className="@max-3xl:px-1.5">
                    <Replace aria-hidden />
                    <span className="@max-3xl:hidden">Find and replace</span>
                  </Button>
                </Tip>
              )}
            </div>
            )}
            <FilterChips counts={counts} names={names} selected={filters} onToggle={toggleFacet} onClear={() => void setP(MENU_CLEARED)} />
            {view.length === 0 ? (
              <EmptyState icon={Search} hue="orchid"
                className="px-(--gutter) py-6"
                title={
                  hitMap
                    ? `No entries match “${p.q}”${anyFilter ? " with these filters" : ""}.`
                    : onlyList
                      ? `Nothing on ${cleanupListWords(p.list)}.`
                      : "No entries match these filters."
                }
                action={
                  <span className="flex gap-3">
                    {anyFilter && (
                      <button type="button" onClick={clearFilters} className={LINK_ALONE}>
                        {onlyList ? "Show all entries" : "Clear filters"}
                      </button>
                    )}
                    {hitMap && (
                      <button type="button" onClick={() => setText("")} className={LINK_ALONE}>
                        Clear search
                      </button>
                    )}
                  </span>
                }
              />
            ) : !asTable ? (
              <ReadingList
                ref={tableRef}
                rows={view}
                selectedId={selectedId}
                onSelect={select}
                onOpen={open}
                roster={roster}
                words={words}
                from={from}
                grouped={grouped}
                previewing={!!selectedId}
                reasons={p.list.length > 0}
                picked={canWrite ? picked : undefined}
                onPick={canWrite ? pick : undefined}
                onRangeChange={onRangeChange}
              />
            ) : (
              <LibraryTable
                ref={tableRef}
                pinLob={p.cols.includes("lob")}
                rows={view}
                selectedId={selectedId}
                visible={visible}
                onVisibleChange={onVisibleChange}
                onSelect={select}
                onOpen={open}
                roster={roster}
                words={words}
                from={from}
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
