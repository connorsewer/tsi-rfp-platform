"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, CircleX, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useEffect, useMemo, useRef } from "react";
import { Avatar } from "@/components/today/act-parts";
import { StatePill } from "@/components/tsi/state-pill";
import { VerdictRollup } from "@/components/tsi/verdict-rollup";
import { countVerdicts } from "@/components/tsi/governance-map";
import { ANSWER_FILTERS, filterOf, matchesFilter, type AnswerFilter, type AnswerRow } from "@/lib/write/answers";
import { scanLabel } from "@/lib/write/scan-label";
import { cn } from "@/lib/utils";
import { confirmLeave } from "@/components/tsi/unsaved-guard";

const FILTER_LABEL: Record<AnswerFilter, string> = { all: "All", mine: "Needs me", todraft: "To draft", review: "To review", flagged: "Flagged", approved: "Approved" };
/** A narrow list (the evidence panel open) sets the filters in two rows of three, with shorter words. */
const FILTER_SHORT: Partial<Record<AnswerFilter, string>> = { mine: "Mine", todraft: "Draft", review: "Review" };
const VIRTUAL_AFTER = 200;

type Entry = { kind: "section"; title: string } | { kind: "row"; row: AnswerRow };

export const matches = matchesFilter;

/** The list of questions in the order the RFP asks them, with each answer's state. */
export function AnswerList({ rows, selectedId, basePath, header }: { rows: AnswerRow[]; selectedId: string | null; basePath: string; header: React.ReactNode }) {
  const [filter, setFilter] = useQueryState("filter", parseAsStringLiteral(ANSWER_FILTERS).withDefault("all"));
  const [q, setQ] = useQueryState("q", { defaultValue: "" });
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  const counts = useMemo(() => {
    const c: Record<AnswerFilter, number> = { all: rows.length, mine: 0, todraft: 0, review: 0, flagged: 0, approved: 0 };
    for (const r of rows) {
      const state = filterOf(r);
      if (r.mine && state !== "approved") c.mine += 1;
      if (r.flagged) c.flagged += 1;
      c[state] += 1;
    }
    return c;
  }, [rows]);

  const entries = useMemo(() => {
    const out: Entry[] = [];
    let section = "";
    for (const row of rows) {
      if (!matches(row, filter, q)) continue;
      if (row.section !== section) {
        section = row.section;
        out.push({ kind: "section", title: section });
      }
      out.push({ kind: "row", row });
    }
    return out;
  }, [rows, filter, q]);

  const href = (id: string) => {
    const p = new URLSearchParams({ requirement: id });
    if (filter !== "all") p.set("filter", filter);
    if (q) p.set("q", q);
    return `${basePath}?${p}`;
  };

  // "/" focuses the filter; J and K walk the visible rows (write-answers.md Keyboard).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.closest("[role=dialog]"))) return;
      if (e.key === "/") {
        e.preventDefault();
        inputRef.current?.focus();
        return;
      }
      const step = e.key === "j" ? 1 : e.key === "k" ? -1 : 0;
      if (!step) return;
      const ids = entries.flatMap((x) => (x.kind === "row" ? [x.row.requirement_id] : []));
      const at = selectedId ? ids.indexOf(selectedId) : -1;
      const next = ids[at < 0 ? 0 : Math.min(ids.length - 1, Math.max(0, at + step))];
      if (next && next !== selectedId) {
        e.preventDefault();
        if (!confirmLeave()) return;
        router.push(href(next), { scroll: false });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const virtual = entries.length > VIRTUAL_AFTER;
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual; the list re-renders on every filter change anyway.
  const virtualizer = useVirtualizer({
    count: virtual ? entries.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (entries[i]?.kind === "section" ? 32 : 50),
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
        box.scrollTop = el.offsetTop - box.clientHeight / 3;
      }
    }
  }, [selectedId, virtual, entries, virtualizer]);

  const renderEntry = (entry: Entry) =>
    entry.kind === "section" ? (
      <div className="flex h-8 items-end bg-surface px-4 pb-1.5 text-xs font-semibold text-tertiary" role="presentation">
        {entry.title}
      </div>
    ) : (
      <ListRow row={entry.row} href={href(entry.row.requirement_id)} selected={entry.row.requirement_id === selectedId} />
    );

  return (
    <nav aria-label="Answers" className="flex h-full min-h-0 flex-col border-r border-border bg-surface">
      <div className="shrink-0 space-y-2 border-b border-border p-3">
        <label className="relative block">
          <span className="sr-only">Filter by label or words</span>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-tertiary" />
          <input
            ref={inputRef}
            type="search"
            value={q}
            onChange={(e) => void setQ(e.target.value || null)}
            onKeyDown={(e) => e.key === "Escape" && (e.currentTarget.blur(), void setQ(null))}
            placeholder="Filter by label or words"
            className="h-(--control-h) w-full rounded-sm border border-border-strong bg-surface pr-8 pl-8 text-[13px] placeholder:text-tertiary focus-visible:outline-2 focus-visible:outline-focus"
          />
          <kbd className="kbd absolute top-1/2 right-2 -translate-y-1/2">/</kbd>
        </label>
        <div className="@container">
        <div role="radiogroup" aria-label="Show" className="grid grid-cols-3 gap-0.5 rounded-sm bg-surface-subtle p-0.5 @[22rem]:flex">
          {ANSWER_FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={filter === f}
              title={FILTER_LABEL[f]}
              onClick={() => void setFilter(f === "all" ? null : f)}
              className={cn(
                "flex h-6 flex-1 items-center justify-center gap-1 rounded-xs px-1 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus",
                filter === f && "bg-surface font-medium text-foreground shadow-raised",
              )}
            >
              {f === "approved" ? (
                <Check aria-label="Approved" className="size-3.5" />
              ) : f === "flagged" ? (
                <CircleX aria-label="Flagged" className="size-3.5" />
              ) : FILTER_SHORT[f] ? (
                <>
                  <span className="hidden @[16rem]:inline">{FILTER_LABEL[f]}</span>
                  <span className="@[16rem]:hidden">{FILTER_SHORT[f]}</span>
                </>
              ) : (
                FILTER_LABEL[f]
              )}
              <span className="tabular-nums text-tertiary">{counts[f]}</span>
            </button>
          ))}
        </div>
        </div>
        {header}
      </div>
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto">
        {entries.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-muted-foreground">Nothing matches. Clear the filter to see every question.</p>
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

function ListRow({ row, href, selected }: { row: AnswerRow; href: string; selected: boolean }) {
  const counts = countVerdicts(row.flags);
  const flagged = (counts.blocked ?? 0) + (counts.contradicts ?? 0) > 0;
  return (
    <Link
      href={href}
      data-rid={row.requirement_id}
      aria-current={selected ? "page" : undefined}
      scroll={false}
      className={cn(
        "flex min-h-(--row-h) items-center gap-3 border-b border-border px-4 py-1.5 text-[13px] hover:bg-surface-hover focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus",
        selected && "bg-surface-selected shadow-[inset_2px_0_0_var(--activity)]",
      )}
    >
      <span className="w-10 shrink-0 font-mono text-xs text-muted-foreground">{row.label}</span>
      <span className="line-clamp-2 min-w-0 flex-1 leading-[18px] text-pretty" title={row.text}>
        {scanLabel(row.text)}
      </span>
      <span className="w-[18px] shrink-0" title={row.owner_name ? `Owner: ${row.owner_name}` : "No owner"}>
        {row.owner_name ? <Avatar name={row.owner_name} size="sm" /> : null}
        <span className="sr-only">{row.owner_name ? `Owner ${row.owner_name}` : "No owner"}</span>
      </span>
      <span className="shrink-0">
        {!row.status || row.status === "not_started" ? (
          <span aria-label="Not drafted" title="Not drafted" className="block size-2 rounded-full border border-border-strong" />
        ) : flagged ? (
          <VerdictRollup blocked={counts.blocked} contradicts={counts.contradicts} />
        ) : (
          <StatePill state={row.status} className={cn("h-[18px] px-1.5 text-[11px]", row.status === "needs_source" && "text-gov-unverified")}>
            {filterOf(row) === "approved" ? "Approved" : row.status === "needs_source" ? "Sent back" : `v${row.version}`}
          </StatePill>
        )}
      </span>
    </Link>
  );
}
