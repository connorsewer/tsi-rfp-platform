"use client";

import { columnVisibilityFeature, createColumnHelper, tableFeatures, useTable, type ColumnVisibilityState } from "@tanstack/react-table";
import { Clock, ClockAlert, Ellipsis, LoaderCircle, OctagonAlert } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { dueInLabel, formatDeadlineTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { LifecyclePill } from "@/components/rfp/lifecycle-pill";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SCHEDULE_WORD, type PortfolioRow } from "@/lib/rfp/portfolio-views";
import { PRIORITY_FORMULA, PRIORITY_LEVELS, RISK_EXPLAIN } from "@/lib/shell/prioritize";
import { usd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

export const OPTIONAL_COLUMNS = ["package", "milestones", "spend"] as const;
export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number];
export const OPTIONAL_LABELS: Record<OptionalColumn, string> = { package: "Package", milestones: "Milestones", spend: "AI cost" };

const features = tableFeatures({ columnVisibilityFeature });
const helper = createColumnHelper<typeof features, PortfolioRow>();

/**
 * Widths and alignment. Fixed layout: the header row sets the widths. Audit 2 SH-06: Tier, Gates
 * and SME step aside below an 80rem container, so Name keeps room and nothing scrolls sideways.
 */
const NARROW = "@max-[80rem]:hidden";
const COL: Record<string, { th: string; td?: string }> = {
  priority: { th: "w-[104px]" },
  name: { th: "w-auto" },
  owner: { th: "w-[120px]" },
  state: { th: "w-[160px]" },
  tier: { th: `w-[96px] ${NARROW}`, td: NARROW },
  deadline: { th: "w-[176px]", td: "tabular-nums" },
  next: { th: "w-[196px]" },
  gates: { th: `w-[56px] text-right ${NARROW}`, td: `text-right tabular-nums ${NARROW}` },
  sme: { th: `w-[48px] text-right ${NARROW}`, td: `text-right tabular-nums ${NARROW}` },
  package: { th: "w-[140px]" },
  milestones: { th: "w-[88px] text-right", td: "text-right tabular-nums" },
  spend: { th: "w-[96px] text-right", td: "text-right tabular-nums" },
  menu: { th: "w-[44px] !px-1", td: "!px-1 text-right" },
};

const Count = ({ n, unit }: { n: number; unit: string }) =>
  n === 0 ? (
    <span className="text-tertiary">0</span>
  ) : (
    <span className="font-medium">
      {n}
      <span className="sr-only"> {unit}</span>
    </span>
  );

const Second = ({ children, title }: { children: React.ReactNode; title?: string }) => (
  <span className="block truncate text-meta text-muted-foreground" title={title}>
    {children}
  </span>
);

export interface RowActs {
  onHandoff: (id: string) => void;
  onOwner: (id: string) => void;
  onCopyLink: (id: string) => void;
}

function RowMenu({ row, acts }: { row: PortfolioRow; acts: RowActs }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`More for ${row.short_name}`}
        onClick={(e) => e.stopPropagation()}
        render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground data-popup-open:bg-surface-hover" />}
      >
        <Ellipsis aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-48">
        <DropdownMenuItem onClick={() => acts.onHandoff(row.rfp_id)}>
          Open handoff card <DropdownMenuShortcut>H</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => acts.onOwner(row.rfp_id)}>
          Assign owner <DropdownMenuShortcut>O</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => acts.onCopyLink(row.rfp_id)}>Copy link</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useColumns(nowIso: string, acts: RowActs) {
  return useMemo(() => {
    const now = new Date(nowIso);
    return helper.columns([
      helper.accessor("priority", {
        header: () => (
          <Tooltip>
            <TooltipTrigger className="rounded-xs underline decoration-dotted underline-offset-4 outline-none focus-visible:focus-ring">Priority</TooltipTrigger>
            <TooltipContent className="max-w-sm text-pretty">{PRIORITY_FORMULA}</TooltipContent>
          </Tooltip>
        ),
        cell: (c) => {
          const meta = PRIORITY_LEVELS.find((l) => l.level === c.getValue());
          return (
            <span className="flex items-baseline gap-1.5" title={meta ? `${meta.label}. ${meta.explain}` : undefined}>
              <span className="font-semibold tabular-nums">{c.getValue()}</span>
              <span className="truncate text-meta text-muted-foreground">
                {meta?.short}
                <span className="sr-only">: {meta?.label}</span>
              </span>
            </span>
          );
        },
      }),
      helper.accessor("rfp_name", {
        id: "name",
        header: "Name",
        cell: (c) => {
          const r = c.row.original;
          return (
            <>
              <Link href={`/rfps/${r.rfp_id}`} title={r.rfp_name} className="block truncate rounded-xs font-medium text-foreground outline-none hover:underline focus-visible:focus-ring" onClick={(e) => e.stopPropagation()}>
                {r.short_name}
              </Link>
              <Second title={r.issuer_name}>{r.issuer_name}</Second>
            </>
          );
        },
      }),
      helper.accessor("owner_name", {
        id: "owner",
        header: "Owner",
        cell: (c) => {
          // Audit P-02: one Owner cell. The lead shows only when it's someone else.
          const r = c.row.original;
          const name = r.owner_name ?? r.lead_name;
          const lead = r.lead_name && r.lead_name !== r.owner_name ? r.lead_name : null;
          return (
            <>
              <span className={cn("block truncate", !name && "text-muted-foreground")} title={name ?? undefined}>
                {name ?? "Unassigned"}
              </span>
              {lead && <Second title={`RFP lead: ${lead}`}>{r.owner_name ? `Lead: ${lead}` : "RFP lead"}</Second>}
            </>
          );
        },
      }),
      helper.accessor("lifecycle_state", {
        id: "state",
        header: "Stage",
        cell: (c) => {
          const { job, schedule } = c.row.original;
          const Icon = schedule === "green" ? Clock : ClockAlert;
          return (
            <>
              <span className="flex items-center gap-1.5">
                <LifecyclePill state={c.getValue()} />
                {job && (
                  <span title={job} className="text-activity">
                    <LoaderCircle aria-hidden className="size-3.5 animate-[tsi-spin_900ms_linear_infinite]" />
                    <span className="sr-only">{job}</span>
                  </span>
                )}
              </span>
              {/* Schedule reads in neutral text: it's timing, not a governance verdict. */}
              <span className="mt-0.5 flex items-center gap-1 text-meta text-muted-foreground" title={RISK_EXPLAIN[schedule]}>
                <Icon aria-hidden className="size-3 shrink-0" />
                {SCHEDULE_WORD[schedule]}
              </span>
            </>
          );
        },
      }),
      helper.accessor("support_tier", {
        id: "tier",
        header: "Tier",
        // A value in its own column, not a chip: the column already says what it is (exceptions-only rule).
        cell: (c) => (c.getValue() ? <span className="block truncate">{label(c.getValue())}</span> : <span className="text-tertiary">None</span>),
      }),
      helper.accessor("submission_deadline", {
        id: "deadline",
        header: "Deadline",
        cell: (c) => {
          const r = c.row.original;
          if (!r.submission_deadline) return <span className="text-muted-foreground">Not extracted</span>;
          return (
            <>
              {/* Audit P-02: an unconfirmed time zone is said in the tooltip and to screen readers, not by truncating the cell. */}
              <span
                className={cn("block truncate", !r.submission_timezone && "underline decoration-dotted underline-offset-4")}
                title={r.submission_timezone ? undefined : "The package didn't name a time zone. The time shows on Eastern time until someone confirms it."}
              >
                {formatDeadlineTime(r.submission_deadline, r.submission_timezone, r.deadline_source)}
                {!r.submission_timezone && <span className="sr-only">, time zone not confirmed</span>}
              </span>
              <Second>{dueInLabel(r.submission_deadline, now, r.submission_timezone)}</Second>
            </>
          );
        },
      }),
      helper.accessor("next_action", {
        id: "next",
        header: "Next action",
        cell: (c) => {
          const r = c.row.original;
          return (
            <>
              {r.next_action && r.next_action_href ? (
                <Link href={r.next_action_href} title={r.next_action} className="block truncate rounded-xs text-foreground outline-none hover:underline focus-visible:focus-ring" onClick={(e) => e.stopPropagation()}>
                  {r.next_action}
                </Link>
              ) : (
                <span className={cn("block truncate", !r.next_action && "text-muted-foreground")} title={r.next_action ?? undefined}>
                  {r.next_action ?? "Nothing open"}
                </span>
              )}
              {r.blocker ? (
                <span className="flex items-center gap-1 truncate text-meta text-muted-foreground" title={r.blocker}>
                  <OctagonAlert aria-hidden className="size-3 shrink-0" />
                  <span className="sr-only">Blocked: </span>
                  {r.blocker}
                </span>
              ) : (
                r.next_action_due_at && <Second>{dueInLabel(r.next_action_due_at, now)}</Second>
              )}
            </>
          );
        },
      }),
      helper.accessor("open_gate_count", { id: "gates", header: "Gates", cell: (c) => <Count n={c.getValue()} unit="unresolved gates" /> }),
      helper.accessor("awaiting_sme_count", { id: "sme", header: "SME", cell: (c) => <Count n={c.getValue()} unit="SME questions waiting" /> }),
      helper.accessor("package_completeness_state", { id: "package", header: "Package", cell: (c) => label(c.getValue()) }),
      helper.accessor("at_risk_milestone_count", { id: "milestones", header: "Milestones", cell: (c) => <Count n={c.getValue()} unit="milestones at risk" /> }),
      helper.accessor("spend_usd", {
        id: "spend",
        header: "AI cost",
        cell: (c) => (c.getValue() ? usd(c.getValue()) : <span className="text-tertiary">$0.00</span>),
      }),
      helper.display({ id: "menu", header: () => <span className="sr-only">Actions</span>, cell: (c) => <RowMenu row={c.row.original} acts={acts} /> }),
    ]);
  }, [nowIso, acts]);
}

/** rfps-portfolio.md DataTable. One line per RFP plus a quiet second line; a row click opens the RFP. */
export function PortfolioTable({
  rows,
  visible,
  selectedId,
  nowIso,
  acts,
  onOpen,
}: {
  rows: PortfolioRow[];
  visible: ColumnVisibilityState;
  selectedId: string | null;
  nowIso: string;
  acts: RowActs;
  onOpen: (id: string) => void;
}) {
  const columns = useColumns(nowIso, acts);
  const table = useTable({ features, columns, data: rows, getRowId: (r) => r.rfp_id, state: { columnVisibility: visible } });
  return (
    <table className="w-full min-w-[930px] @min-[80rem]:min-w-[1110px] table-fixed border-separate border-spacing-0 text-table tabular-nums" aria-label="RFPs in priority order">
      <caption className="sr-only">RFPs in priority order. {PRIORITY_FORMULA}</caption>
      <thead>
        {table.getHeaderGroups().map((group) => (
          <tr key={group.id}>
            {group.headers.map((header) => (
              <th
                key={header.id}
                scope="col"
                className={cn("sticky top-0 z-10 h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-medium whitespace-nowrap text-muted-foreground", COL[header.column.id]?.th)}
              >
                <table.FlexRender header={header} />
              </th>
            ))}
          </tr>
        ))}
      </thead>
      <tbody>
        {table.getRowModel().rows.map((row, index) => {
          const selected = row.id === selectedId;
          return (
            <tr
              key={row.id}
              data-index={index}
              aria-current={selected || undefined}
              data-selected={selected || undefined}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("a,button,[role=menu]")) return;
                onOpen(row.id);
              }}
              className="group cursor-pointer transition-colors duration-(--dur-1) hover:bg-surface-hover data-selected:bg-surface-selected"
            >
              {row.getVisibleCells().map((cell, ci) => (
                <td
                  key={cell.id}
                  className={cn(
                    "max-w-0 border-b border-border px-(--cell-px) py-2 align-top whitespace-nowrap",
                    COL[cell.column.id]?.td,
                    ci === 0 && "group-data-selected:shadow-[inset_2px_0_0_var(--activity)]",
                  )}
                >
                  <table.FlexRender cell={cell} />
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * The same RFPs on a phone: one tap target per RFP, three lines (name and priority, issuer and
 * due date, state and next action). Row menus stay on the desktop table and the RFP itself.
 */
export function PortfolioList({ rows, nowIso }: { rows: PortfolioRow[]; nowIso: string }) {
  const now = new Date(nowIso);
  return (
    <ul aria-label="RFPs in priority order" className="flex flex-col border-t border-border">
      {rows.map((r) => {
        const meta = PRIORITY_LEVELS.find((l) => l.level === r.priority);
        return (
          <li key={r.rfp_id}>
            <Link
              href={`/rfps/${r.rfp_id}`}
              className="flex flex-col gap-1 border-b border-border py-3 text-table outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2"
            >
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{r.short_name}</span>
                <span className="shrink-0 text-meta text-muted-foreground tabular-nums" title={meta ? `${meta.label}. ${meta.explain}` : undefined}>
                  <span className="font-semibold text-foreground">{r.priority}</span> {meta?.short}
                </span>
              </span>
              <span className="truncate text-meta text-muted-foreground">
                {r.issuer_name}
                {r.submission_deadline ? ` · ${dueInLabel(r.submission_deadline, now, r.submission_timezone)}` : ""}
              </span>
              <span className="flex min-w-0 items-center gap-2">
                <LifecyclePill state={r.lifecycle_state} className="shrink-0" />
                <span className={cn("min-w-0 truncate text-meta", !r.next_action && "text-muted-foreground")}>{r.blocker ? `Blocked: ${r.blocker}` : (r.next_action ?? "Nothing open")}</span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
