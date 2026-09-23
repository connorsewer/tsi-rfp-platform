"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { label } from "@/components/rfp/labels";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import type { IntakeListRow } from "@/lib/intake/intake-view";
import { outcomeLabel } from "@/lib/intake/outcomes";
import { cn } from "@/lib/utils";
import { ClassificationChip, DuplicateFlag } from "./chips";

const TH = "sticky top-0 z-10 h-[30px] border-b border-border bg-surface-subtle px-(--cell-px) text-left text-xs font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border px-(--cell-px) py-1.5 align-top";
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function State({ r }: { r: IntakeListRow }) {
  if (r.converted)
    return (
      <Link href={`/rfps/${r.converted.id}`} className="block max-w-full truncate text-xs text-link underline underline-offset-2" title={r.converted.name}>
        {r.converted.name}
      </Link>
    );
  if (r.review_outcome) return <StatePill done>{outcomeLabel(r.review_outcome)}</StatePill>;
  return <StatePill mine={r.mine}>{r.mine ? "Needs a person" : label(r.state)}</StatePill>;
}

/**
 * intake.md (WO-UI-28). The queue: full width at /intake, a 360 px list beside the detail at
 * /intake/[id] so J and K walk it. Newest first; the classifier's reading is a suggestion.
 */
export function IntakeList({ rows, selectedId, compact = false }: { rows: IntakeListRow[]; selectedId?: string; compact?: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState<string | null>(selectedId ?? null);
  const findRef = useRef<HTMLInputElement>(null);
  const needle = q.toLowerCase().trim();
  const shown = rows.filter((r) => !needle || r.subject.toLowerCase().includes(needle) || (r.sender ?? "").toLowerCase().includes(needle));
  const href = (id: string) => `/intake/${id}`;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingIn(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.("form,[role=dialog]")) return;
      const k = e.key.toLowerCase();
      const ids = shown.map((r) => r.id);
      const at = cursor ? ids.indexOf(cursor) : -1;
      if (k === "j" || k === "k") {
        e.preventDefault();
        const next = ids[Math.min(ids.length - 1, Math.max(0, at + (k === "j" ? 1 : -1)))];
        if (!next) return;
        setCursor(next);
        document.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: "nearest" });
        // In list-detail the detail follows the cursor.
        if (compact) router.replace(href(next), { scroll: false });
      } else if (k === "enter" && cursor && !(e.target as HTMLElement | null)?.closest?.("button,a,input")) {
        e.preventDefault();
        router.push(href(cursor));
      } else if (k === "n") {
        const trigger = document.getElementById("new-intake");
        if (trigger) {
          e.preventDefault();
          trigger.click();
        }
      } else if (e.key === "/") {
        e.preventDefault();
        findRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const find = (
    <label className="relative">
      <span className="sr-only">Filter the queue</span>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <input
        ref={findRef}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Filter by subject or sender"
        className="h-7 w-full rounded-sm border border-border-strong bg-surface pr-2 pl-7 text-[13px] outline-offset-1 placeholder:text-tertiary focus-visible:outline-2 focus-visible:outline-focus"
      />
    </label>
  );

  if (compact) {
    return (
      <div className="flex min-h-0 flex-col">
        <div className="shrink-0 border-b border-border px-4 py-2">{find}</div>
        <ul aria-label="Intake queue" className="min-h-0 flex-1 overflow-y-auto">
          {shown.map((r) => {
            const on = r.id === selectedId;
            return (
              <li key={r.id} data-row={r.id}>
                <Link
                  href={href(r.id)}
                  scroll={false}
                  aria-current={on || undefined}
                  className={cn(
                    "flex flex-col gap-0.5 border-b border-border px-4 py-2 text-[13px] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
                    on ? "bg-surface-selected shadow-[inset_2px_0_0_var(--activity)]" : r.id === cursor ? "bg-surface-hover" : "hover:bg-surface-hover",
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    {r.mine && <span aria-label="Needs a person" className="size-1.5 shrink-0 rounded-full bg-activity" />}
                    <span className={cn("min-w-0 flex-1 truncate", r.mine && "font-medium")}>{r.subject}</span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{day(r.received)}</span>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {r.sender ?? label(r.channel)} · {r.converted ? "Converted" : r.review_outcome ? outcomeLabel(r.review_outcome) : r.classification === "unclassified" ? "Not classified" : label(r.classification)}
                  </span>
                </Link>
              </li>
            );
          })}
          {shown.length === 0 && <li className="px-4 py-6 text-[13px] text-muted-foreground">Nothing matches the filter.</li>}
        </ul>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="w-60 shrink-0 px-6 pb-3">{find}</div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        <table className="w-full min-w-[1100px] table-fixed border-separate border-spacing-0 text-[13px] leading-[18px]" aria-label="Intake queue, newest first">
          <thead>
            <tr>
              <th scope="col" className={cn(TH, "w-[90px] pl-6")}>
                Received
              </th>
              <th scope="col" className={cn(TH, "w-auto")}>
                Subject
              </th>
              <th scope="col" className={cn(TH, "w-[170px]")}>
                Source
              </th>
              <th scope="col" className={cn(TH, "w-[190px]")}>
                Classification
              </th>
              <th scope="col" className={cn(TH, "w-[130px]")}>
                Confidence
              </th>
              <th scope="col" className={cn(TH, "w-[130px]")}>
                Suggested action
              </th>
              <th scope="col" className={cn(TH, "w-[180px] pr-6")}>
                State
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr
                key={r.id}
                data-row={r.id}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("a,button")) return;
                  router.push(href(r.id));
                }}
                className={cn("cursor-pointer", r.id === cursor ? "bg-surface-selected" : "hover:bg-surface-hover")}
              >
                <td className={cn(TD, "pl-6 text-muted-foreground tabular-nums", r.id === cursor && "shadow-[inset_2px_0_0_var(--activity)]")}>{day(r.received)}</td>
                <th scope="row" className={cn(TD, "max-w-0 text-left font-normal")}>
                  <Link href={href(r.id)} className={cn("block truncate hover:underline", r.mine && "font-medium")}>
                    {r.subject}
                  </Link>
                  {(r.demo || r.duplicate_of) && (
                    <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      {r.demo && <Tag>Demo data</Tag>}
                      <DuplicateFlag duplicateOf={r.duplicate_of} />
                    </span>
                  )}
                </th>
                <td className={cn(TD, "max-w-0")}>
                  <span className="block truncate">{label(r.channel)}</span>
                  {r.sender && <span className="block truncate text-xs text-muted-foreground">{r.sender}</span>}
                </td>
                <td className={cn(TD, "max-w-0")}>
                  <ClassificationChip classification={r.classification} unavailable={r.failed} />
                </td>
                <td className={TD}>{r.failed ? <span className="text-xs text-muted-foreground">Not scored</span> : r.classification === "unclassified" ? null : <ConfidenceMeter value={r.confidence} />}</td>
                <td className={cn(TD, "max-w-0 truncate")}>{r.recommended_action ? label(r.recommended_action) : null}</td>
                <td className={cn(TD, "max-w-0 pr-6")}>
                  <State r={r} />
                </td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={7} className="px-6 py-6 text-muted-foreground">
                  Nothing matches the filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
