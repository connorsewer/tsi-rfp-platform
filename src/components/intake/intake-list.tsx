"use client";

import { Inbox, Search } from "lucide-react";
import { EmptyState } from "@/components/tsi/empty-state";
import { PLACE_HUE } from "@/lib/design/identity";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useRef, useState } from "react";
import { useKeys } from "@/components/shell/keymap";
import { FitCell } from "@/components/radar/fit-line";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { label } from "@/components/rfp/labels";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { Segmented } from "@/components/tsi/sub-nav";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import type { IntakeListRow } from "@/lib/intake/intake-view";
import { outcomeLabel } from "@/lib/intake/outcomes";
import { readInstant } from "@/lib/time/zone";
import { useZone } from "@/components/shell/zone";
import { cn } from "@/lib/utils";
import { ClassificationChip, DuplicateFlag } from "./chips";
import { TextLink, LINK_INLINE } from "@/components/tsi/text-link";

// TSI's clock, the same one the detail page shows (D-052), not the browser's.
const day = (iso: string, zone: string) => readInstant(iso)?.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: zone }) ?? iso;

function State({ r }: { r: IntakeListRow }) {
  if (r.converted)
    return (
      <TextLink href={`/rfps/${r.converted.id}`} className="block max-w-full truncate" title={r.converted.name}>
        {r.converted.name}
      </TextLink>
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
export function IntakeList({ rows, selectedId, compact = false, sharedSource = null }: { rows: IntakeListRow[]; selectedId?: string; compact?: boolean; sharedSource?: string | null }) {
  const zone = useZone();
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
  // The RFPs pattern. Say what was searched and where, and offer the way out.
  const noMatch = needle ? (
    <>
      No intake item matches “{q.trim()}” in {show === "all" ? "All" : "To review"}.{" "}
      <button
        type="button"
        onClick={() => {
          setQ("");
          void setShow("all");
        }}
        className={LINK_INLINE}
      >
        Show all
      </button>
    </>
  ) : null;

  const move = (step: 1 | -1) => {
    const ids = shown.map((r) => r.id);
    const at = cursor ? ids.indexOf(cursor) : -1;
    const next = ids[Math.min(ids.length - 1, Math.max(0, at + step))];
    if (!next) return;
    setCursor(next);
    // The queue renders twice on /intake (phone list, desktop table); scroll the one on screen.
    [...document.querySelectorAll<HTMLElement>(`[data-row="${next}"]`)].find((el) => el.offsetParent !== null)?.scrollIntoView({ block: "nearest" });
    // In list-detail the detail follows the cursor.
    if (compact) router.replace(href(next), { scroll: false });
  };

  useKeys(
    [
      { keys: "j", label: "Next item", run: () => move(1) },
      { keys: "k", label: "Previous item", run: () => move(-1) },
      {
        keys: "enter",
        label: "Open the selected item",
        run: (e) => {
          if (!cursor || (e.target as HTMLElement | null)?.closest?.("button,a,input")) return false;
          router.push(href(cursor));
        },
      },
      {
        keys: "n",
        label: "New intake item",
        run: () => {
          const trigger = document.getElementById("new-intake");
          if (!trigger) return false;
          trigger.click();
        },
      },
      { keys: "/", label: "Find", run: () => void findRef.current?.focus() },
    ],
    { group: "Intake" },
  );

  const tabs = (
    <Segmented
      label="Show"
      value={show}
      onValueChange={(v) => void setShow(v === "open" ? null : v)}
      options={SHOW.map((v) => ({ value: v, label: v === "open" ? "To review" : "All", count: v === "open" ? openCount : rows.length === openCount ? null : rows.length }))}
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
                    <span className={cn("min-w-0 flex-1 truncate", r.mine && "font-semibold")} title={r.subject}>{r.subject}</span>
                    <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{day(r.received, zone)}</span>
                  </span>
                  <span className="truncate text-meta text-muted-foreground" title={r.sender ?? undefined}>
                    {r.sender ?? label(r.channel)}
                    {/* Unread is the norm, said in the count line; only a read or decided item adds its word. */}
                    {(() => {
                      const word = r.converted ? "Converted" : r.review_outcome ? (r.routed_to ? `Routed to ${r.routed_to}` : outcomeLabel(r.review_outcome)) : r.failed || r.classification === "unclassified" ? null : label(r.classification);
                      return word ? ` · ${word}` : "";
                    })()}
                  </span>
                </Link>
              </li>
            );
          })}
          {shown.length === 0 && (
            <li>
              <EmptyState icon={needle ? Search : Inbox} hue={PLACE_HUE.intake} className="px-4 py-6" title={noMatch ?? "Nothing is waiting on a person."} />
            </li>
          )}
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
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex max-w-lg shrink-0 flex-wrap items-center gap-3 px-4 pb-3 @xl:px-7">
        {tabs}
        {find}
      </div>
      {list("min-h-0 flex-1 overflow-y-auto border-t border-border @2xl:hidden")}
      <Table scroll="pane" fixed inset="page" frameClassName="border-t border-border @max-2xl:hidden" aria-label="Intake queue">
        <TableHeader sticky>
          <TableRow>
            <TableHead className="w-[104px]">Received</TableHead>
            <TableHead className="w-auto">Subject</TableHead>
            {!sharedSource && (
              <TableHead hide="4xl" className="w-[170px]">
                Source
              </TableHead>
            )}
            {/* One word and "suggested", only for a row the classifier has read; the unread norm is said in the count line. */}
            <TableHead className="w-[220px]">System read</TableHead>
            {show === "all" && (
              <TableHead hide="5xl" className="w-[180px]">
                State
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((r) => (
            <TableRow key={r.id} data-row={r.id} selected={r.id === cursor} onOpen={() => router.push(href(r.id))}>
              <TableCell top className="text-muted-foreground tabular-nums">
                {day(r.received, zone)}
              </TableCell>
              <TableRowHead top className="max-w-0">
                <Link href={href(r.id)} className={cn("flex min-w-0 items-center gap-1.5 rounded-xs outline-none hover:underline focus-visible:focus-ring", r.mine && "font-semibold")}>
                  {r.mine && <span aria-label="Needs a person" className="size-1.5 shrink-0 rounded-full bg-activity" />}
                  <span className="truncate" title={r.subject}>{r.subject}</span>
                </Link>
                {sharedSource && r.sender && <span className="block truncate text-meta font-normal text-muted-foreground" title={r.sender}>{r.sender}</span>}
                {(r.demo || r.duplicate_of) && (
                  <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    {r.demo && <Tag>Demo data</Tag>}
                    <DuplicateFlag duplicateOf={r.duplicate_of} />
                  </span>
                )}
              </TableRowHead>
              {!sharedSource && (
                <TableCell top hide="4xl" className="max-w-0">
                  <span className="block truncate">{label(r.channel)}</span>
                  {r.sender && <span className="block truncate text-meta text-muted-foreground" title={r.sender}>{r.sender}</span>}
                </TableCell>
              )}
              <TableCell top className="max-w-0">
                {(r.failed || r.classification !== "unclassified") && <ClassificationChip classification={r.classification} unavailable={r.failed} />}
                {/* A small muted cue under the word: how sure, and how past bids like this went. */}
                {!r.failed && r.classification !== "unclassified" && <ConfidenceMeter value={r.confidence} score={false} className="mt-0.5 flex" />}
                <FitCell fit={r.fit} className="mt-0.5" />
              </TableCell>
              {show === "all" && (
                <TableCell top hide="5xl" className="max-w-0">
                  <State r={r} />
                </TableCell>
              )}
            </TableRow>
          ))}
          {shown.length === 0 && (
            <TableEmpty colSpan={(sharedSource ? 3 : 4) + (show === "all" ? 1 : 0)}>{noMatch ?? "Nothing is waiting on a person. All shows what was decided."}</TableEmpty>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
