"use client";

import { Columns3, Layers, Plus, Search, X } from "lucide-react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { parseAsArrayOf, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useKeys } from "@/components/shell/keymap";
import { ExportButton } from "@/components/tsi/export-button";
import { FindField } from "@/components/tsi/list-toolbar";
import { usePaletteActs } from "@/components/shell/palette-context";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { EmptyState } from "@/components/tsi/empty-state";
import { Tip } from "@/components/tsi/tip";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Segmented } from "@/components/tsi/sub-nav";
import { TextLink, LINK_ALONE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { OwnerForm } from "@/components/work/owner-form";
import { addPersonFromPicker } from "@/app/settings/people/actions";
import { setNextStepAction } from "@/app/work/actions";
import { TSI_ZONE } from "@/lib/time/zone";
import { monthDay } from "@/lib/format/date";
import { PORTFOLIO_VIEWS, PORTFOLIO_VIEW_KEYS, inView, isLive, lifecycleFacts, matchesFilter, orderForView, portfolioCsv, type PortfolioRow } from "@/lib/rfp/portfolio-views";
import { shownStageOf, shownStages, STAGES } from "@/components/rfp/stages";
import { useTeamFeatures } from "@/components/policy/policy-provider";
import { AddRfpDialog } from "./add-rfp-dialog";
import { HandoffSheet } from "./handoff-sheet";
import { OPTIONAL_COLUMNS, OPTIONAL_LABELS, PortfolioList, PortfolioTable, type OptionalColumn, type RowActs } from "./portfolio-table";
import { teamDay, tsiDay, tsiDayOf } from "@/lib/time/days";

const PARAMS = {
  view: parseAsStringLiteral(PORTFOLIO_VIEW_KEYS).withDefault("all"),
  q: parseAsString.withDefault(""),
  cols: parseAsArrayOf(parseAsStringLiteral(OPTIONAL_COLUMNS)).withDefault([]),
  // Insights › Leadership links a stage row here.
  stage: parseAsStringLiteral(STAGES.map((s) => s.key)),
};

export interface PortfolioViewProps {
  rows: PortfolioRow[];
  roster: Array<{ person_id: string; name: string }>;
  actorId: string;
  nowIso: string;
  /** Outcomes and library health, drawn on the server at the end of the facts line. */
  facts: React.ReactNode;
  /** False for a viewer, whose role can't add an RFP or assign an owner, so neither is offered. */
  canWrite?: boolean;
  /** A super admin can name someone new from the owner picker. */
  canAddPeople?: boolean;
}

/** rfps-portfolio.md. View, filter and columns live in the URL; selection is J/K on the page. */
export function PortfolioView({ rows, roster, actorId, nowIso, facts, canWrite = true, canAddPeople = false }: PortfolioViewProps) {
  const router = useRouter();
  const now = useMemo(() => new Date(nowIso), [nowIso]);
  const [p, setP] = useQueryStates(PARAMS, { history: "replace" });
  const filterRef = useRef<HTMLInputElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [handoffId, setHandoffId] = useState<string | null>(null);
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const counts = useMemo(() => Object.fromEntries(PORTFOLIO_VIEWS.map((v) => [v.key, rows.filter((r) => inView(r, v.key, now)).length])), [rows, now]);
  // A view with nothing in it isn't offered. All stays, and so does the view you're on.
  const team = useTeamFeatures();
  const views = useMemo(() => PORTFOLIO_VIEWS.filter((v) => v.key === "all" || v.key === p.view || (counts[v.key] > 0 && (team || !("team" in v)))), [counts, p.view, team]);
  const stage = shownStages(team).find((s) => s.key === p.stage) ?? null;
  const shown = useMemo(
    () => orderForView(rows.filter((r) => inView(r, p.view, now) && matchesFilter(r, p.q) && (!stage || shownStageOf(r.lifecycle_state, team) === stage.key)), p.view),
    [rows, p.view, p.q, now, stage, team],
  );
  const visible = useMemo(() => Object.fromEntries(OPTIONAL_COLUMNS.map((c) => [c, p.cols.includes(c)])), [p.cols]);
  const selected = shown.find((r) => r.rfp_id === selectedId) ?? null;
  const byId = useCallback((id: string | null) => rows.find((r) => r.rfp_id === id) ?? null, [rows]);

  const open = useCallback((id: string) => router.push(`/rfps/${id}`), [router]);
  const acts: RowActs = useMemo(
    () => ({
      onHandoff: (id) => setHandoffId(id),
      onOwner: canWrite ? (id) => setOwnerId(id) : undefined,
      onCopyLink: (id) => {
        navigator.clipboard
          .writeText(`${window.location.origin}/rfps/${id}`)
          .then(() => toast("Link copied."))
          .catch(() => toast.error("The browser did not let Signet copy the text."));
      },
    }),
    [canWrite],
  );

  const exportCsv = useCallback(() => {
    const blob = new Blob([portfolioCsv(shown)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rfps-${teamDay(new Date(nowIso))}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [shown, nowIso]);

  usePaletteActs([
    ...(canWrite ? [{ id: "add-rfp", label: "Add RFP", shortcut: "N", run: () => setAdding(true) }] : []),
    { id: "export-csv", label: "Export RFPs as CSV", run: exportCsv },
    ...(selected
      ? [
          { id: "handoff", label: `Open handoff card for ${selected.short_name}`, shortcut: "H", run: () => setHandoffId(selected.rfp_id) },
          ...(canWrite ? [{ id: "owner", label: `Assign a deal owner and lead for ${selected.short_name}`, shortcut: "A", run: () => setOwnerId(selected.rfp_id) }] : []),
        ]
      : []),
  ]);

  const move = (step: 1 | -1) => {
    const index = selected ? shown.indexOf(selected) : -1;
    const next = shown[Math.max(0, Math.min(shown.length - 1, index + step))] ?? shown[0];
    if (!next) return;
    setSelectedId(next.rfp_id);
    document.querySelector(`tr[data-index="${shown.indexOf(next)}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const viewKeys = views.slice(0, 9);

  useKeys(
    [
      { keys: "j", moves: true, label: "Next RFP", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous RFP", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
        label: "Open the selected RFP",
        run: (e) => {
          if (!selected || (e.target as HTMLElement | null)?.closest?.("a[href], button, summary, [role=button], [role=menuitem]")) return false;
          open(selected.rfp_id);
        },
      },
      // O opens, as it does on Today; assigning an owner is A.
      { keys: "o", moves: true, label: "Open the selected RFP", enabled: !!selected, run: () => void (selected && open(selected.rfp_id)) },
      { keys: "h", moves: true, label: "Open the handoff card", enabled: !!selected, run: () => void (selected && setHandoffId(selected.rfp_id)) },
      { keys: "a", label: "Assign a deal owner and lead", enabled: !!selected && canWrite, run: () => void (selected && setOwnerId(selected.rfp_id)) },
      { keys: "n", moves: true, label: "New RFP", enabled: canWrite, run: () => setAdding(true) },
      { keys: "/", moves: true, label: "Filter", run: () => void filterRef.current?.focus() },
      ...viewKeys.map((v, i) => ({
        keys: String(i + 1),
        label: i === 0 ? `Switch view (1 to ${viewKeys.length})` : undefined,
        run: () => void setP({ view: v.key }),
      })),
    ],
    { group: "RFPs" },
  );

  const activeView = PORTFOLIO_VIEWS.find((v) => v.key === p.view)!;
  const handoff = byId(handoffId);
  const owner = byId(ownerId);

  return (
    <PageFrame width="full" className="gap-4">
      <PageHeader
        title="RFPs"
        meta={
          <>
            {lifecycleFacts(rows, team)}
            {facts}
          </>
        }
        primary={
          canWrite && (
            <Tip text="Add RFP · N">
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden />
                Add RFP
              </Button>
            </Tip>
          )
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        {/* Views are 1 to 9 on the keyboard, in the order shown. */}
        <Segmented
          label="Views"
          value={p.view}
          onValueChange={(v) => void setP({ view: v })}
          options={views.map((v) => ({ value: v.key, label: v.label, count: counts[v.key] }))}
          className="max-w-full @max-2xl:hidden"
        />
        {/* Up to nine views don't fit a phone's width; there they are one pick list instead of a strip that scrolls sideways. */}
        <ChoiceSelect
          aria-label="Views"
          value={p.view}
          onValueChange={(v) => void setP({ view: v as typeof p.view })}
          options={views.map((v) => ({ value: v.key, label: `${v.label} · ${counts[v.key] ?? 0}` }))}
          className="w-full @2xl:hidden"
        />
        {/* X-8, rule 16: Find gives up width first, so Columns and Export CSV stay at the row's end at 1280. */}
        <FindField ref={filterRef} value={p.q} onChange={(q) => void setP({ q })} label="Find an RFP by name, issuer or solicitation number" className="min-w-0 @max-2xl:basis-0 @2xl:min-w-40 @2xl:max-w-72 @3xl:ml-2" />
        {stage && (
          <button
            type="button"
            onClick={() => void setP({ stage: null })}
            aria-label={`Showing ${stage.label} only. Show every stage`}
            className="inline-flex h-7 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring"
          >
            {stage.label}
            <X aria-hidden className="size-3.5 text-muted-foreground" />
          </button>
        )}
        <span className="ml-auto flex items-center gap-1">
          <span className="contents @max-2xl:hidden">
            <ColumnsMenu shown={p.cols} onToggle={(c, on) => void setP({ cols: on ? [...p.cols, c] : p.cols.filter((x) => x !== c) })} />
          </span>
          {/* On a phone it sits beside Find and says "Export", not alone on a row. */}
          <ExportButton onClick={exportCsv} shown={shown.length} noun="RFPs" />
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState icon={Layers}
          variant="panel"
          title="No RFPs yet"
          body="Convert an item from intake, or add one by hand."
          action={
            <Button size="sm" render={<Link href="/intake" />} nativeButton={false}>
              Open the intake queue
            </Button>
          }
          secondary={
            <TextLink href="/settings/system#demo-data" className="text-table">
              Load demo data
            </TextLink>
          }
        />
      ) : shown.length === 0 ? (
        <EmptyState icon={Search}
          className="border-t border-border pt-3"
          title={p.q ? `No RFP matches “${p.q}” in ${activeView.label}.` : stage ? `No ${activeView.label.toLowerCase()} RFP is at ${stage.label}.` : activeView.empty}
          action={
            <button type="button" onClick={() => void setP({ view: null, q: null, stage: null })} className={LINK_ALONE}>
              Show all
            </button>
          }
        />
      ) : (
        <div className="@container">
          <div className="@2xl:hidden">
            <PortfolioList rows={shown} nowIso={nowIso} />
          </div>
          <PortfolioTable rows={shown} visible={visible} selectedId={selectedId} nowIso={nowIso} acts={acts} onOpen={open} />
        </div>
      )}

      <HandoffSheet
        rfpName={handoff?.rfp_name ?? ""}
        card={handoff?.handoff ?? null}
        open={!!handoff}
        onOpenChange={(o) => !o && setHandoffId(null)}
        next={
          canWrite && handoff && isLive(handoff)
            ? {
                text: handoff.next_step_by ? (handoff.next_action ?? "") : "",
                due: handoff.next_step_by && handoff.next_action_due_at ? tsiDayOf(handoff.next_action_due_at) : "",
                by: handoff.next_step_by ? `${handoff.next_step_by}${handoff.next_step_at ? `, ${monthDay(handoff.next_step_at, TSI_ZONE)}` : ""}` : null,
                removed: handoff.next_step_removed
                  ? {
                      text: handoff.next_step_removed.text,
                      // A due day that has passed is dropped, so the line does not come back already late.
                      due: removedDue(handoff.next_step_removed.due),
                      by: `${handoff.next_step_removed.by} on ${monthDay(handoff.next_step_removed.at, TSI_ZONE)}`,
                    }
                  : null,
                save: setNextStepAction.bind(null, handoff.rfp_id),
              }
            : null
        }
      />
      {owner && (
        <OwnerForm
          key={owner.rfp_id}
          rfp_id={owner.rfp_id}
          actor_id={actorId}
          owner_id={owner.owner_id}
          lead_id={owner.lead_id}
          roster={roster}
          addPerson={canAddPeople ? addPersonFromPicker : undefined}
          open
          onOpenChange={(o) => !o && setOwnerId(null)}
        />
      )}
      <AddRfpDialog open={adding} onOpenChange={setAdding} />
    </PageFrame>
  );
}

function ColumnsMenu({ shown, onToggle }: { shown: OptionalColumn[]; onToggle: (col: OptionalColumn, on: boolean) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" />}>
        <Columns3 aria-hidden />
        Columns
        {shown.length > 0 && <span className="text-meta font-normal text-muted-foreground tabular-nums">+{shown.length}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Show columns</DropdownMenuLabel>
          {OPTIONAL_COLUMNS.map((c) => (
            <DropdownMenuCheckboxItem key={c} checked={shown.includes(c)} onCheckedChange={(on) => onToggle(c, on)} closeOnClick={false}>
              {OPTIONAL_LABELS[c]}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The removed line's due day for Put it back, or "" when it has none or it has passed. */
function removedDue(due: string | null): string {
  if (!due) return "";
  const day = tsiDayOf(due);
  return day < tsiDay() ? "" : day;
}
