"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useEffect, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { label } from "@/components/rfp/labels";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { Segmented } from "@/components/tsi/sub-nav";
import { Input } from "@/components/ui/input";
import type { IntakeListRow } from "@/lib/intake/intake-view";
import { outcomeLabel } from "@/lib/intake/outcomes";
import { readInstant, TSI_ZONE } from "@/lib/time/zone";
import { cn } from "@/lib/utils";
import { ClassificationChip, DuplicateFlag } from "./chips";

const TH = "sticky top-0 z-10 h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border px-(--cell-px) py-2 align-top";
// TSI's clock, the same one the detail page shows (D-052), not the browser's.
const day = (iso: string) => readInstant(iso)?.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TSI_ZONE }) ?? iso;

function State({ r }: { r: IntakeListRow }) {
  if (r.converted)
    return (
      <Link href={`/rfps/${r.converted.id}`} className="block max-w-full truncate rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring" title={r.converted.name}>
        {r.converted.name}
      </Link>
    );
  if (r.review_outcome) return <StatePill done>{r.routed_to ? `Routed to ${r.routed_to}` : outcomeLabel(r.review_outcome)}</StatePill>;
  // Exceptions only (audit): "Needs a person" on every open row said nothing. The dot and weight
  // on the subject carry it; the cell speaks only when the state is something else.
  if (r.mine) return null;
  return <span className="text-muted-foreground">{label(r.state)}</span>;
}

const SHOW = ["open", "all"] as const;

/**
 * intake.md (WO-UI-28). The queue: full width at /intake, a 360 px list beside the detail at
 * /intake/[id] so J and K walk it. I-03: it opens on the items still waiting on a person, with
 * All one click away; in All the open ones stay above the decided ones. Newest first within each.
 */
export function IntakeList({ rows, selectedId, compact = false }: { rows: IntakeListRow[]; selectedId?: string; compact?: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [show, setShow] = useQueryState("show", parseAsStringLiteral(SHOW).withDefault("open"));
  const [cursor, setCursor] = useState<string | null>(selectedId ?? null);
  const findRef = useRef<HTMLInputElement>(null);
  const needle = q.toLowerCase().trim();
  const openCount = rows.filter((r) => r.open).length;
  const shown = rows
    .filter((r) => show === "all" || r.open || r.id === selectedId)
    .filter((r) => !needle || r.subject.toLowerCase().includes(needle) || (r.sender ?? "").toLowerCase().includes(needle))
    .sort((a, b) => Number(b.open) - Number(a.open));
  const href = (id: string) => `/intake/${id}${show === "all" ? "?show=all" : ""}`;
  // Audit 2 SH-30: the RFPs pattern. Say what was searched and where, and offer the way out.
  const noMatch = needle ? (
    <>
      No intake item matches “{q.trim()}” in {show === "all" ? "All" : "To review"}.{" "}
      <button
        type="button"
        onClick={() => {
          setQ("");
          void setShow("all");
        }}
        className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring"
      >
        Show all
      </button>
    </>
  ) : null;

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
        // The queue renders twice on /intake (phone list, desktop table); scroll the one on screen.
        [...document.querySelectorAll<HTMLElement>(`[data-row="${next}"]`)].find((el) => el.offsetParent !== null)?.scrollIntoView({ block: "nearest" });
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

  const tabs = (
    <Segmented
      label="Show"
      value={show}
      onValueChange={(v) => void setShow(v === "open" ? null : v)}
      options={SHOW.map((v) => ({ value: v, label: v === "open" ? "To review" : "All", count: v === "open" ? openCount : rows.length }))}
      className={cn("shrink-0", compact && "h-7")}
    />
  );

  const find = (
    <label className="relative min-w-0 flex-1">
      <span className="sr-only">Filter the queue</span>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input ref={findRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Subject or sender" className={cn("pl-7", compact ? "h-7" : "h-(--control-h)")} />
    </label>
  );

  // One list of two-line rows: the queue beside the detail, and the whole queue on a phone.
  const list = (className: string) => (
      <ul aria-label="Intake queue" className={className}>
          {shown.map((r) => {
            const on = r.id === selectedId;
            return (
              <li key={r.id} data-row={r.id}>
                <Link
                  href={href(r.id)}
                  scroll={false}
                  aria-current={on || undefined}
                  className={cn(
                    "flex flex-col gap-0.5 border-b border-border px-4 py-2.5 text-table outline-none transition-colors duration-(--dur-1) focus-visible:focus-ring focus-visible:-outline-offset-2",
                    on ? "row-selected" : r.id === cursor ? "bg-surface-hover" : "hover:bg-surface-hover",
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    {r.mine && <span aria-label="Needs a person" className="size-1.5 shrink-0 rounded-full bg-activity" />}
                    <span className={cn("min-w-0 flex-1 truncate", r.mine && "font-semibold")}>{r.subject}</span>
                    <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{day(r.received)}</span>
                  </span>
                  <span className="truncate text-meta text-muted-foreground">
                    {r.sender ?? label(r.channel)} · {r.converted ? "Converted" : r.review_outcome ? (r.routed_to ? `Routed to ${r.routed_to}` : outcomeLabel(r.review_outcome)) : r.failed ? "Not read" : r.classification === "unclassified" ? "Not read yet" : label(r.classification)}
                  </span>
                </Link>
              </li>
            );
          })}
          {shown.length === 0 && <li className="px-4 py-6 text-table text-muted-foreground">{noMatch ?? "Nothing is waiting on a person."}</li>}
        </ul>
  );

  if (compact) {
    return (
      <div className="flex min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
          {tabs}
          {find}
        </div>
        {list("min-h-0 flex-1 overflow-y-auto")}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex max-w-lg shrink-0 flex-wrap items-center gap-3 px-4 pb-3 sm:px-6">
        {tabs}
        {find}
      </div>
      {list("min-h-0 flex-1 overflow-y-auto border-t border-border md:hidden")}
      <div className="min-h-0 flex-1 overflow-auto border-t border-border max-md:hidden">
        <table className="w-full min-w-[1100px] table-fixed border-separate border-spacing-0 text-table" aria-label="Intake queue">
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
              {/* Audit 2 SH-14: one "System read" cell instead of three that sat empty until the classifier ran. */}
              <th scope="col" className={cn(TH, "w-[240px]", show !== "all" && "pr-6")}>
                System read
              </th>
              {show === "all" && (
                <th scope="col" className={cn(TH, "w-[180px] pr-6")}>
                  State
                </th>
              )}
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
                data-selected={r.id === cursor || undefined}
                className="group cursor-pointer transition-colors duration-(--dur-1) hover:bg-surface-hover data-selected:bg-surface-selected"
              >
                <td className={cn(TD, "pl-6 text-muted-foreground tabular-nums group-data-selected:shadow-[inset_2px_0_0_var(--activity)]")}>{day(r.received)}</td>
                <th scope="row" className={cn(TD, "max-w-0 text-left font-normal")}>
                  <Link href={href(r.id)} className={cn("flex min-w-0 items-center gap-1.5 rounded-xs outline-none hover:underline focus-visible:focus-ring", r.mine && "font-semibold")}>
                    {r.mine && <span aria-label="Needs a person" className="size-1.5 shrink-0 rounded-full bg-activity" />}
                    <span className="truncate">{r.subject}</span>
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
                  {r.sender && <span className="block truncate text-meta text-muted-foreground">{r.sender}</span>}
                </td>
                <td className={cn(TD, "max-w-0", show !== "all" && "pr-6")}>
                  <ClassificationChip classification={r.classification} unavailable={r.failed} />
                  {!r.failed && r.classification !== "unclassified" && (
                    <span className="mt-1 flex min-w-0 items-center gap-2 text-meta text-muted-foreground">
                      <ConfidenceMeter value={r.confidence} />
                      {r.recommended_action && <span className="truncate">{label(r.recommended_action)}</span>}
                    </span>
                  )}
                </td>
                {show === "all" && (
                  <td className={cn(TD, "max-w-0 pr-6")}>
                    <State r={r} />
                  </td>
                )}
              </tr>
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={show === "all" ? 5 : 4} className="px-6 py-6 text-muted-foreground">
                  {noMatch ?? "Nothing is waiting on a person. All shows what was decided."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
