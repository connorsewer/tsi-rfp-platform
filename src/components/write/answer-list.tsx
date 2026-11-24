"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import { Figure } from "@/components/tsi/figure";
import { FindField } from "@/components/tsi/list-toolbar";
import { POP, useChanged } from "./settle";
import { Check, PenLine, Search } from "lucide-react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import type { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useTransition } from "react";
import { Avatar } from "@/components/tsi/avatar";
import { VerdictWord } from "@/components/tsi/verdict-rollup";
import { countVerdicts } from "@/components/tsi/governance-map";
import { filterOf, LIST_FILTERS, matchesFilter, type AnswerFilter, type AnswerRow, type ListFilter } from "@/lib/write/answer-filters";
import { scanLabel } from "@/lib/write/scan-label";
import { cn } from "@/lib/utils";
import { Segmented } from "@/components/tsi/sub-nav";
import { confirmLeave } from "@/components/tsi/unsaved-guard";
import { useKeys } from "@/components/shell/keymap";
import { useHeldKeys } from "@/components/shell/undo";
import { useSetMoving, useSetSteps } from "./write-split";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { EmptyState } from "@/components/tsi/empty-state";
import { ReqLabel } from "@/components/tsi/req-label";
import { notDrafted } from "@/lib/write/not-drafted";

/** Change 7: what an empty filter says, once, in the list; the answer pane beside it stays blank. */
const EMPTY_FILTER: Record<ListFilter, string> = {
  all: "No questions yet.",
  mine: "Nothing waiting on you.",
  todraft: "Every question has a draft.",
  review: "Nothing waiting for approval.",
  flagged: "No flagged answers.",
  approved: "No questions done yet.",
  comments: "No open comments.",
};

const FILTER_LABEL: Record<ListFilter, string> = { all: "All", mine: "Needs me", todraft: "To draft", review: "To approve", flagged: "Flagged", approved: "Done", comments: "Comments" };
/** A narrow list (the evidence panel open) sets the filters in two rows of three, with shorter words. */
const FILTER_SHORT: Partial<Record<ListFilter, string>> = { mine: "Mine", todraft: "Draft", review: "Approve" };
const VIRTUAL_AFTER = 200;

type Entry = { kind: "section"; title: string } | { kind: "subsection"; title: string } | { kind: "row"; row: AnswerRow };

export const matches = matchesFilter;

/**
 * D-204: Comments shows the answers with an open thread, matched by the words typed as any filter is;
 * Needs me also holds an answer whose comment waits on the person.
 */
const listMatches = (row: AnswerRow, filter: ListFilter, q: string, comments: Record<string, number>, forYou: ReadonlySet<string>) =>
  filter === "comments"
    ? (comments[row.requirement_id] ?? 0) > 0 && matchesFilter(row, "all", q)
    : filter === "mine" && forYou.has(row.requirement_id)
      ? matchesFilter(row, "all", q)
      : matchesFilter(row, filter, q);

/** The list of questions in the order the RFP asks them, with each answer's state. `comments`: open threads by question. */
export function AnswerList({
  rows: loaded,
  selectedId: shownId,
  basePath,
  header,
  status,
  comments = {},
  forYou: forYouIds = [],
}: {
  rows: AnswerRow[];
  selectedId: string | null;
  basePath: string;
  header: React.ReactNode;
  /** D-5: the one count line above the toolbar ("82 not drafted · 1 flagged"). */
  status?: React.ReactNode;
  comments?: Record<string, number>;
  /** Questions with an open comment waiting on the person. */
  forYou?: string[];
}) {
  const forYou = useMemo(() => new Set(forYouIds), [forYouIds]);
  // D-100: an approval held for Undo shows as approved here straight away.
  const held = useHeldKeys();
  const rows = useMemo(
    () => loaded.map((r) => (held.includes(`approve:${r.requirement_id}`) ? { ...r, status: "approved" } : r)),
    [loaded, held],
  );
  // J, K or a click selects the row at once; the answer follows when the server has it.
  const [moving, startMove] = useTransition();
  const [target, setTarget] = useState<string | null>(null);
  const selectedId = moving && target ? target : shownId;
  const setMoving = useSetMoving();
  useEffect(() => setMoving(moving), [moving, setMoving]);
  const go = async (id: string, to = href(id)) => {
    if (!(await confirmLeave())) return;
    setTarget(id);
    startMove(() => router.push(to, { scroll: false }));
  };
  // Review › To approve opens on the answers waiting for approval.
  const approveView = basePath.endsWith("/review/approve");
  const defaultFilter: AnswerFilter = approveView ? "review" : "all";
  const [filter, setFilter] = useQueryState("filter", parseAsStringLiteral(LIST_FILTERS).withDefault(defaultFilter as ListFilter));
  const [q, setQ] = useQueryState("q", { defaultValue: "" });
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  const counts = useMemo(() => {
    const c: Record<ListFilter, number> = { all: rows.length, mine: 0, todraft: 0, review: 0, flagged: 0, approved: 0, comments: 0 };
    for (const r of rows) {
      const state = filterOf(r);
      if ((r.mine && state !== "approved") || forYou.has(r.requirement_id)) c.mine += 1;
      if (r.flagged) c.flagged += 1;
      if ((comments[r.requirement_id] ?? 0) > 0) c.comments += 1;
      c[state] += 1;
    }
    return c;
  }, [rows, comments, forYou]);

  const shown = LIST_FILTERS.filter((f) => f === "all" || f === filter || counts[f] > 0);

  const entries = useMemo(() => {
    const out: Entry[] = [];
    let section = "";
    let subsection: string | null = null;
    for (const row of rows) {
      if (!listMatches(row, filter, q, comments, forYou)) continue;
      if (row.section !== section) {
        section = row.section;
        subsection = null;
        out.push({ kind: "section", title: section });
      }
      // The heading under the section, so a writer coming back finds where they left off.
      const sub = row.subsection ?? null;
      if (sub && sub !== subsection) out.push({ kind: "subsection", title: sub });
      subsection = sub;
      out.push({ kind: "row", row });
    }
    return out;
  }, [rows, filter, q, comments, forYou]);

  const href = (id: string) => {
    const p = new URLSearchParams({ requirement: id });
    if (filter !== defaultFilter) p.set("filter", filter);
    if (q) p.set("q", q);
    return `${basePath}?${p}`;
  };
  // A question the filter hides opens with the filter cleared, so the list and the arrows still hold it.
  const hrefShown = (id: string) => {
    if (ids.includes(id)) return href(id);
    const p = new URLSearchParams({ requirement: id });
    if (defaultFilter !== "all") p.set("filter", "all");
    return `${basePath}?${p}`;
  };

  // The next answer is loaded ahead, whole, once the person has stayed on this one a moment, so J
  // lands at once. Only the next: each load ahead renders the whole page on the server, and a big RFP
  // pays for every one. A refresh with the same next answer does not load it again.
  const ids = useMemo(() => entries.flatMap((x) => (x.kind === "row" ? [x.row.requirement_id] : [])), [entries]);
  const at = shownId ? ids.indexOf(shownId) : -1;
  const nextId = at >= 0 ? ids[at + 1] : undefined;
  const prefetch = useEffectEvent((id: string) => router.prefetch(href(id), { kind: "full" as PrefetchKind }));
  useEffect(() => {
    if (moving || !nextId) return;
    const t = window.setTimeout(() => prefetch(nextId), 1000);
    return () => window.clearTimeout(t);
  }, [moving, nextId]);

  // "/" focuses the filter; J and K walk the visible rows (write-answers.md Keyboard).
  const step = (by: 1 | -1) => {
    const at = selectedId ? ids.indexOf(selectedId) : -1;
    const next = ids[at < 0 ? 0 : Math.min(ids.length - 1, Math.max(0, at + by))];
    if (!next || next === selectedId) return false;
    go(next);
  };

  // The answer's arrows and its "Next question with no draft" read these. The next without a draft is
  // looked for in every row, after this one and then from the top, whatever the filter shows.
  const setSteps = useSetSteps();
  const publishSteps = useEffectEvent(() => {
    const at = selectedId ? ids.indexOf(selectedId) : -1;
    const from = rows.findIndex((r) => r.requirement_id === selectedId);
    const undrafted = [...rows.slice(from + 1), ...rows.slice(0, Math.max(0, from))].find((r) => r.requirement_id !== selectedId && filterOf(r) === "todraft");
    setSteps({
      prev: at > 0 ? () => step(-1) : null,
      next: at >= 0 && at < ids.length - 1 ? () => step(1) : null,
      undrafted: undrafted
        ? { label: undrafted.label, href: hrefShown(undrafted.requirement_id), go: () => go(undrafted.requirement_id, hrefShown(undrafted.requirement_id)) }
        : null,
    });
  });
  useEffect(() => publishSteps(), [selectedId, ids, rows, filter, q]);
  useKeys(
    [
      { keys: "/", moves: true, label: "Filter the answers", run: () => inputRef.current?.focus() },
      { keys: "j", moves: true, label: "Next answer", run: () => step(1) },
      { keys: "k", moves: true, label: "Previous answer", run: () => step(-1) },
    ],
    { group: "Draft › Answers" },
  );

  // The list is one tab stop. Arrows, Home and End walk the rows; Enter opens one.
  function rowKeys(e: React.KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity };
    if (!(e.key in moves) || !(e.target as HTMLElement).dataset.rid) return;
    const links = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-rid]")];
    const at = links.indexOf(e.target as HTMLElement);
    const step = moves[e.key];
    const next = links[Math.max(0, Math.min(links.length - 1, Number.isFinite(step) ? at + step : step < 0 ? 0 : links.length - 1))];
    if (!next) return;
    e.preventDefault();
    for (const l of links) l.tabIndex = l === next ? 0 : -1;
    next.focus();
  }
  const firstRow = entries.find((x): x is Extract<Entry, { kind: "row" }> => x.kind === "row");
  const stopId = selectedId && entries.some((x) => x.kind === "row" && x.row.requirement_id === selectedId) ? selectedId : (firstRow?.row.requirement_id ?? null);

  const virtual = entries.length > VIRTUAL_AFTER;
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual; the list re-renders on every filter change anyway.
  const virtualizer = useVirtualizer({
    count: virtual ? entries.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (entries[i]?.kind === "section" ? 32 : entries[i]?.kind === "subsection" ? 28 : 36),
    overscan: 12,
  });

  // Keep the selected row in view after J/K or a reload.
  useEffect(() => {
    if (!selectedId) return;
    if (virtual) {
      const i = entries.findIndex((e) => e.kind === "row" && e.row.requirement_id === selectedId);
      if (i >= 0) virtualizer.scrollToIndex(i, { align: "auto" });
    } else {
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-rid="${selectedId}"]`);
      const box = scrollRef.current;
      if (el && box && (el.offsetTop < box.scrollTop || el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight)) {
        // A third of the way down, landing on a row's top edge so no row shows cut in half.
        const target = el.offsetTop - box.clientHeight / 3;
        const top = [...box.querySelectorAll<HTMLElement>("[data-rid]")].find((r) => r.offsetTop >= target);
        box.scrollTop = top ? top.offsetTop : target;
      }
    }
  }, [selectedId, virtual, entries, virtualizer]);

  const renderEntry = (entry: Entry) =>
    entry.kind === "section" ? (
      <div className="flex h-8 items-end bg-surface px-(--gutter) pb-1.5 text-meta font-semibold text-tertiary" role="presentation">
        {entry.title}
      </div>
    ) : entry.kind === "subsection" ? (
      <div className="flex h-7 items-end px-(--gutter) pb-1 text-meta text-tertiary" role="presentation">
        <span className="truncate" title={entry.title}>
          {entry.title}
        </span>
      </div>
    ) : (
      <ListRow row={entry.row} href={href(entry.row.requirement_id)} selected={entry.row.requirement_id === selectedId} tabStop={entry.row.requirement_id === stopId} onGo={go} />
    );

  return (
    <nav aria-label="Answers" className="relative flex h-full min-h-0 flex-col border-r border-border bg-surface">
      <a
        href="#answer"
        className={cn(LINK_ALONE, "sr-only absolute z-20 rounded-sm bg-surface px-3 py-1.5 text-table shadow-raised focus-visible:not-sr-only focus-visible:absolute focus-visible:top-2 focus-visible:left-2")}
      >
        Skip to the answer
      </a>
      <div className="shrink-0 space-y-2 border-b border-border px-(--gutter) py-3">
        {status && <p className="text-pretty text-meta text-tertiary tabular-nums">{status}</p>}
        <FindField ref={inputRef} fit="pane" value={q} onChange={(v) => void setQ(v)} label="Find a question by its label or words" />
        {/* A scope with one value is not drawn (rule 7). */}
        {shown.length > 1 && (
        <div className="@container">
        {/* Exceptions only: a filter with nothing in it hides, unless it is the one showing. One row; where the words don't fit the pane, a select.
            The shared segmented control, in words (no icon-only filter). */}
        <Segmented
          label="Show"
          value={filter}
          onValueChange={(f) => void setFilter(f === defaultFilter ? null : f)}
          wide
          options={shown.map((f) => ({
            value: f,
            name: FILTER_LABEL[f],
            selectLabel: `${FILTER_LABEL[f]} · ${counts[f]}`,
            // A count ticks when an approve or send-back moves a question.
            label: (
              <>
                {FILTER_SHORT[f] ? (
                  <>
                    <span className="hidden @[20rem]:inline">{FILTER_LABEL[f]}</span>
                    <span className="@[20rem]:hidden">{FILTER_SHORT[f]}</span>
                  </>
                ) : (
                  FILTER_LABEL[f]
                )}
                <Figure value={counts[f]} className="text-meta font-normal tabular-nums text-tertiary" />
              </>
            ),
          }))}
        />
        </div>
        )}
        {header}
      </div>
      <div ref={scrollRef} onKeyDown={rowKeys} className="relative min-h-0 flex-1 overflow-y-auto">
        {entries.length === 0 ? (
          q ? (
            <EmptyState
              icon={Search}
              className="px-(--gutter) py-6"
              title="Nothing matches."
              action={
                <button type="button" onClick={() => void setQ("")} className={LINK_ALONE}>
                  Clear search
                </button>
              }
            />
          ) : approveView && filter === "review" ? null : (
            <EmptyState
              icon={PenLine}
              className="px-(--gutter) py-6"
              title={EMPTY_FILTER[filter]}
              body={counts.todraft > 0 && filter !== "todraft" ? `${notDrafted(counts.todraft)}.` : undefined}
              action={counts.todraft > 0 && filter !== "todraft" ? <TextLink href={`${basePath}?filter=todraft`}>Show the answers not drafted</TextLink> : undefined}
            />
          )
        ) : virtual ? (
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualizer.getVirtualItems().map((v) => (
              <div key={v.key} data-index={v.index} ref={virtualizer.measureElement} className="absolute inset-x-0" style={{ transform: `translateY(${v.start}px)` }}>
                {renderEntry(entries[v.index])}
              </div>
            ))}
          </div>
        ) : (
          entries.map((entry, i) => <div key={entry.kind === "row" ? entry.row.requirement_id : `s${i}`}>{renderEntry(entry)}</div>)
        )}
      </div>
    </nav>
  );
}

/**
 * One question: its label and a one-line title. Marks only where a row differs: approved, sent back or flagged. A question with no draft yet reads quieter.
 */
function ListRow({ row, href, selected, tabStop, onGo }: { row: AnswerRow; href: string; selected: boolean; tabStop: boolean; onGo: (id: string) => void }) {
  const counts = countVerdicts(row.flags);
  const flagged = (counts.blocked ?? 0) + (counts.contradicts ?? 0) > 0;
  const drafted = !!row.status && row.status !== "not_started";
  const state = filterOf(row);
  const mark = flagged ? "flagged" : row.status === "needs_source" ? "sentback" : state === "approved" ? "approved" : null;
  // A row whose mark changed here (approved, sent back) settles with a brief fill.
  const moved = useChanged(mark);
  return (
    <Link
      href={href}
      data-rid={row.requirement_id}
      data-row={row.requirement_id}
      aria-current={selected ? "page" : undefined}
      tabIndex={tabStop ? 0 : -1}
      scroll={false}
      onClick={(e) => {
        // A plain click goes through the list's move, so the row is selected at once; a new tab stays a link.
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onGo(row.requirement_id);
      }}
      className={cn(
        "grid min-h-row grid-cols-[2.75rem_minmax(0,1fr)_auto] items-center gap-x-2 border-b border-border px-(--gutter) py-1.5 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2",
        selected && "row-selected hover:bg-surface-selected",
        moved && !selected && "animate-land",
      )}
    >
      <ReqLabel className="text-meta text-muted-foreground">{row.label}</ReqLabel>
      <span className={cn("line-clamp-2", !drafted && "text-muted-foreground")} title={row.text}>
        {scanLabel(row.text)}
        <span className="sr-only">{drafted ? `, version ${row.version}` : ", no draft yet"}</span>
      </span>
      <span className="flex items-center gap-1.5">
        {row.owner_name && <Avatar name={row.owner_name} size="sm" />}
        <span key={mark ?? "none"} className={cn("flex empty:hidden", moved && POP)}>
          {flagged ? (
          <VerdictWord blocked={counts.blocked} contradicts={counts.contradicts} />
        ) : row.status === "needs_source" ? (
          <span className="text-meta text-attention">Sent back</span>
        ) : state === "approved" ? (
          <Check aria-label={row.slot === "filled" ? "Done" : "Approved"} className="size-3.5 text-muted-foreground" />
          ) : null}
        </span>
      </span>
    </Link>
  );
}
