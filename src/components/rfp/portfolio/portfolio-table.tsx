"use client";

import { columnVisibilityFeature, createColumnHelper, tableFeatures, useTable, type ColumnVisibilityState } from "@tanstack/react-table";
import { Clock, ClockAlert, Ellipsis, OctagonAlert } from "lucide-react";
import Link from "@/components/ui/link";
import { useMemo } from "react";
import { AddToAskItem } from "@/components/ask/add-to-ask";
import { formatDeadlineTime } from "@/components/rfp/dates";
import { LateMark } from "@/components/tsi/deadline-chip";
import { deadlineState, stepLateWords } from "@/lib/rfp/deadline-state";
import { monthDay } from "@/lib/format/date";
import { label } from "@/components/rfp/labels";
import { LifecyclePill } from "@/components/rfp/lifecycle-pill";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SCHEDULE_WORD, type PortfolioRow } from "@/lib/rfp/portfolio-views";
import { PRIORITY_FORMULA, PRIORITY_LEVELS, RISK_EXPLAIN } from "@/lib/shell/prioritize";
import { usd } from "@/lib/format/money";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, type TableHide } from "@/components/ui/table";
import { useZone } from "@/components/shell/zone";
import { Tip } from "@/components/tsi/tip";

export const OPTIONAL_COLUMNS = ["package", "milestones", "spend"] as const;
export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number];
export const OPTIONAL_LABELS: Record<OptionalColumn, string> = { package: "Package", milestones: "Milestones", spend: "AI cost" };

const features = tableFeatures({ columnVisibilityFeature });
const helper = createColumnHelper<typeof features, PortfolioRow>();

/**
 * Widths, drop points and alignment. Fixed layout: the header row sets the widths. Tier, Gates
 * and SME step aside below an 80rem container, then Priority (the rows are already in its order),
 * then Owner, and Next action last because it says what to do, so Name keeps room and nothing
 * scrolls sideways. The optional columns are a table the user
 * widened on purpose, so they keep their width and the frame scrolls.
 */
const COL: Record<string, { w: string; hide?: TableHide; numeric?: boolean; td?: string }> = {
  priority: { w: "w-[128px]", hide: "6xl" },
  name: { w: "w-auto" },
  owner: { w: "w-[120px]", hide: "5xl" },
  state: { w: "w-[160px]" },
  tier: { w: "w-[96px]", hide: "7xl" },
  deadline: { w: "w-[176px]", td: "tabular-nums" },
  open: { w: "w-[64px]", hide: "4xl", numeric: true },
  next: { w: "w-[196px]", hide: "3xl" },
  gates: { w: "w-[56px]", hide: "7xl", numeric: true },
  sme: { w: "w-[48px]", hide: "7xl", numeric: true },
  package: { w: "w-[140px]" },
  milestones: { w: "w-[88px]", numeric: true },
  spend: { w: "w-[96px]", numeric: true },
  menu: { w: "w-[44px] !px-1", td: "!px-1 text-right" },
};

const Count = ({ n, unit }: { n: number; unit: string }) =>
  n === 0 ? (
    <span className="text-tertiary">0</span>
  ) : (
    <span>
      {n}
      <span className="sr-only"> {unit}</span>
    </span>
  );

/** D-332: the deadline's relative words, or the one late mark when it has gone by. */
function DueWords({ iso, timezone, now, inline = false, mine = false }: { iso: string; timezone: string | null; now: Date; inline?: boolean; mine?: boolean }) {
  const state = deadlineState(iso, timezone, now);
  if (!state) return null;
  if (state.kind === "late") return <LateMark size="sm" words={state.words} mine={mine} className={inline ? undefined : "mt-0.5"} />;
  return inline ? <>{state.words}</> : <Second>{state.words}</Second>;
}

/**
 * D-332 (Design): the next step's own due day, said plain ("Due Sep 18"): when the deadline is late, the Deadline cell holds
 * the row's one late mark. D-355: when the step is late and the Deadline cell carries no late mark (no deadline, or one
 * still ahead), the step carries the mark ("Late 38 days", as Today says it). Null when it is the deadline's own day,
 * which the Deadline cell already says (rule 6).
 */
function ownDueDay(r: PortfolioRow, zone: string, now: Date): { late: string; mine: boolean } | { day: string } | null {
  if (!r.next_action_due_at) return null;
  const day = monthDay(r.next_action_due_at, zone);
  if (r.submission_deadline && monthDay(r.submission_deadline, zone) === day) return null;
  const late = stepLateWords(r.next_action_due_at, now);
  const deadlineLate = deadlineState(r.submission_deadline, r.submission_timezone, now)?.kind === "late";
  return late && !deadlineLate ? { late, mine: !!r.mine } : { day: `Due ${day}` };
}

/** The step's own due day: the late mark, or the day in quiet words. */
function OwnDue({ due, inline = false }: { due: { late: string; mine: boolean } | { day: string }; inline?: boolean }) {
  if ("late" in due) return <LateMark size="sm" words={due.late} mine={due.mine} className={inline ? "shrink-0" : "mt-0.5"} />;
  return inline ? <span className="shrink-0 text-meta text-muted-foreground">{due.day}</span> : <Second>{due.day}</Second>;
}

const Second = ({ children, title }: { children: React.ReactNode; title?: string }) => (
  <span className="block truncate text-meta text-muted-foreground" title={title}>
    {children}
  </span>
);

export interface RowActs {
  onHandoff: (id: string) => void;
  /** Unset for a viewer. */
  onOwner?: (id: string) => void;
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
        {acts.onOwner && (
          <DropdownMenuItem onClick={() => acts.onOwner?.(row.rfp_id)}>
            Assign a deal owner and lead <DropdownMenuShortcut>A</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => acts.onCopyLink(row.rfp_id)}>Copy link</DropdownMenuItem>
        <AddToAskItem pin={{ kind: "rfp", id: row.rfp_id, label: row.rfp_name }} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useColumns(nowIso: string, acts: RowActs) {
  const zone = useZone();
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
            // The word carries the priority; the rows are already in order, so no rank digit. "Routine" stays quiet.
            <span className={cn("block truncate", c.getValue() === 8 ? "text-muted-foreground" : "text-foreground")} title={meta ? `${meta.label}. ${meta.explain}` : undefined}>
              {meta?.short}
              <span className="sr-only">: {meta?.label}</span>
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
              <Link href={`/rfps/${r.rfp_id}`} title={r.rfp_name} className="block truncate rounded-xs text-foreground outline-none hover:underline focus-visible:focus-ring" onClick={(e) => e.stopPropagation()}>
                {r.short_name}
              </Link>
              <Second title={r.issuer_name}>{r.issuer_name}</Second>
            </>
          );
        },
      }),
      helper.accessor("owner_name", {
        id: "owner",
        header: "Deal owner",
        cell: (c) => {
          // One Owner cell. The lead shows only when it's someone else.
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
                  <Tip plain text={job}><span className="text-activity">
                    <Spinner className="size-3.5" />
                    <span className="sr-only">{job}</span>
                  </span></Tip>
                )}
              </span>
              {/* Schedule reads in neutral text: it's timing, not a governance verdict. Nothing to say, nothing drawn. */}
              {schedule && (
                <Tip plain text={RISK_EXPLAIN[schedule]}><span className="mt-0.5 flex items-center gap-1 text-meta text-muted-foreground">
                  <Icon aria-hidden className="size-3 shrink-0" />
                  {SCHEDULE_WORD[schedule]}
                </span></Tip>
              )}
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
          if (!r.submission_deadline) return <span className="text-muted-foreground">No deadline yet</span>;
          return (
            <>
              {/* An unconfirmed time zone is said in the tooltip and to screen readers, not by truncating the cell. */}
              <span
                className={cn("block truncate", !r.submission_timezone && "underline decoration-dotted underline-offset-4")}
                title={r.submission_timezone ? undefined : "The package did not name a time zone. The time shows on your clock until someone confirms it."}
              >
                {formatDeadlineTime(r.submission_deadline, r.submission_timezone, r.deadline_source, zone)}
                {!r.submission_timezone && <span className="sr-only">, time zone not confirmed</span>}
              </span>
              <DueWords iso={r.submission_deadline} timezone={r.submission_timezone} now={now} mine={r.mine} />
            </>
          );
        },
      }),
      // D-481 step 3: the RFP's open-work lines, the count its chip shows. Blank before drafting, where open work is not the list.
      helper.accessor((r) => r.open_count ?? null, {
        id: "open",
        header: "Open",
        cell: (c) => {
          const n = c.getValue();
          if (n === null) return null;
          return n === 0 ? <span className="text-tertiary">None</span> : <span>{n}<span className="sr-only"> open</span></span>;
        },
      }),
      helper.accessor("next_action", {
        id: "next",
        header: "Next action",
        cell: (c) => {
          const r = c.row.original;
          const due = ownDueDay(r, zone, now);
          return (
            <>
              {r.next_action && r.next_action_href ? (
                <Link href={r.next_action_href} title={r.next_action} className="line-clamp-2 rounded-xs text-pretty text-foreground outline-none hover:underline focus-visible:focus-ring" onClick={(e) => e.stopPropagation()}>
                  {r.next_action}
                </Link>
              ) : (
                <span className={cn("line-clamp-2 text-pretty", !r.next_action && "text-muted-foreground")} title={r.next_action ?? undefined}>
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
                due && <OwnDue due={due} />
              )}
            </>
          );
        },
      }),
      helper.accessor("open_gate_count", { id: "gates", header: "Gates", cell: (c) => <Count n={c.getValue()} unit="unresolved gates" /> }),
      helper.accessor("awaiting_sme_count", { id: "sme", header: "Experts", cell: (c) => <Count n={c.getValue()} unit="expert questions waiting" /> }),
      helper.accessor("package_completeness_state", { id: "package", header: "Package", cell: (c) => label(c.getValue()) }),
      helper.accessor("at_risk_milestone_count", { id: "milestones", header: "Milestones", cell: (c) => <Count n={c.getValue()} unit="milestones at risk" /> }),
      helper.accessor("spend_usd", {
        id: "spend",
        header: "AI cost",
        cell: (c) => (c.getValue() ? usd(c.getValue()) : <span className="text-tertiary">$0.00</span>),
      }),
      helper.display({ id: "menu", header: () => <span className="sr-only">Actions</span>, cell: (c) => <RowMenu row={c.row.original} acts={acts} /> }),
    ]);
  }, [nowIso, acts, zone]);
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
  const widened = OPTIONAL_COLUMNS.some((c) => visible[c]);
  return (
    <Table scroll={widened ? "x" : "page"} fixed inset="page" frameClassName="border-t border-border @max-2xl:hidden" className={cn("tabular-nums", widened && "min-w-[1110px]")} aria-label="RFPs in priority order">
      <caption className="sr-only">RFPs in priority order. {PRIORITY_FORMULA}</caption>
      <TableHeader sticky>
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id}>
            {group.headers.map((header) => {
              const c = COL[header.column.id];
              return (
                <TableHead key={header.id} hide={c?.hide} numeric={c?.numeric} className={c?.w}>
                  <table.FlexRender header={header} />
                </TableHead>
              );
            })}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row, index) => {
          const selected = row.id === selectedId;
          return (
            <TableRow key={row.id} data-index={index} aria-current={selected || undefined} selected={selected} onOpen={() => onOpen(row.id)}>
              {row.getVisibleCells().map((cell) => {
                const c = COL[cell.column.id];
                return (
                  <TableCell key={cell.id} top hide={c?.hide} numeric={c?.numeric} className={cn("max-w-0 py-2 whitespace-nowrap", c?.td)}>
                    <table.FlexRender cell={cell} />
                  </TableCell>
                );
              })}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/**
 * The same RFPs on a phone: one tap target per RFP, three lines (name and priority, issuer and
 * due date, state and next action). Row menus stay on the desktop table and the RFP itself.
 */
export function PortfolioList({ rows, nowIso }: { rows: PortfolioRow[]; nowIso: string }) {
  const now = new Date(nowIso);
  const zone = useZone();
  return (
    <ul aria-label="RFPs in priority order" className="flex flex-col border-t border-border">
      {rows.map((r) => {
        // The Next action cell's own due day, as at 1280.
        const ownDue = r.blocker ? null : ownDueDay(r, zone, now);
        return (
          <li key={r.rfp_id}>
            <Link
              href={`/rfps/${r.rfp_id}`}
              className="flex flex-col gap-1 border-b border-border py-3 text-table outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2"
            >
              <span className="truncate">{r.short_name}</span>
              {/* The due words lead and never cut; only the buyer's name gives way on a narrow screen. */}
              <span className="flex min-w-0 gap-1 text-meta text-muted-foreground">
                {r.submission_deadline && (
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
                    <DueWords inline iso={r.submission_deadline} timezone={r.submission_timezone} now={now} mine={r.mine} />
                    {r.issuer_name ? " ·" : ""}
                  </span>
                )}
                <span className="min-w-0 truncate">{r.issuer_name}</span>
              </span>
              {/* The act's words wrap to a second line rather than cut, so a late mark after them never hides them. */}
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <LifecyclePill state={r.lifecycle_state} className="shrink-0" />
                {/* The same schedule word the desktop Stage cell carries; priority is in the row order at both widths. */}
                {r.schedule && <span className="shrink-0 text-meta text-muted-foreground">{SCHEDULE_WORD[r.schedule]}</span>}
                <span className={cn("min-w-0 text-meta break-words", !r.next_action && "text-muted-foreground")}>{r.blocker ? `Blocked: ${r.blocker}` : (r.next_action ?? "Nothing open")}</span>
                {ownDue && <OwnDue due={ownDue} inline />}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
