"use client";

import { Columns3, Download, Layers, Plus, Search, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsArrayOf, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { typingIn } from "@/components/library/keys";
import { usePaletteActs } from "@/components/shell/palette-context";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { EmptyState } from "@/components/tsi/empty-state";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Segmented } from "@/components/tsi/sub-nav";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { OwnerForm } from "@/components/work/owner-form";
import { PORTFOLIO_VIEWS, PORTFOLIO_VIEW_KEYS, inView, lifecycleFacts, matchesFilter, orderForView, portfolioCsv, type PortfolioRow } from "@/lib/rfp/portfolio-views";
import { STAGES, stageOfState } from "@/components/rfp/stages";
import { AddRfpDialog } from "./add-rfp-dialog";
import { HandoffSheet } from "./handoff-sheet";
import { OPTIONAL_COLUMNS, OPTIONAL_LABELS, PortfolioList, PortfolioTable, type OptionalColumn, type RowActs } from "./portfolio-table";

const PARAMS = {
  view: parseAsStringLiteral(PORTFOLIO_VIEW_KEYS).withDefault("all"),
  q: parseAsString.withDefault(""),
  cols: parseAsArrayOf(parseAsStringLiteral(OPTIONAL_COLUMNS)).withDefault([]),
  // Insights › Leadership links a stage row here (audit 2 IN-01).
  stage: parseAsStringLiteral(STAGES.map((s) => s.key)),
};

export interface PortfolioViewProps {
  rows: PortfolioRow[];
  roster: Array<{ person_id: string; name: string }>;
  actorId: string;
  nowIso: string;
  /** Outcomes and library health, drawn on the server at the end of the facts line (audit P-03). */
  facts: React.ReactNode;
}

/** rfps-portfolio.md. View, filter and columns live in the URL; selection is J/K on the page. */
export function PortfolioView({ rows, roster, actorId, nowIso, facts }: PortfolioViewProps) {
  const router = useRouter();
  const now = useMemo(() => new Date(nowIso), [nowIso]);
  const [p, setP] = useQueryStates(PARAMS, { history: "replace" });
  const filterRef = useRef<HTMLInputElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [handoffId, setHandoffId] = useState<string | null>(null);
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const counts = useMemo(() => Object.fromEntries(PORTFOLIO_VIEWS.map((v) => [v.key, rows.filter((r) => inView(r, v.key, now)).length])), [rows, now]);
  // Audit P-02: a view with nothing in it isn't offered. All stays, and so does the view you're on.
  const views = useMemo(() => PORTFOLIO_VIEWS.filter((v) => v.key === "all" || v.key === p.view || counts[v.key] > 0), [counts, p.view]);
  const stage = STAGES.find((s) => s.key === p.stage) ?? null;
  const shown = useMemo(
    () => orderForView(rows.filter((r) => inView(r, p.view, now) && matchesFilter(r, p.q) && (!stage || stageOfState(r.lifecycle_state) === stage.key)), p.view),
    [rows, p.view, p.q, now, stage],
  );
  const visible = useMemo(() => Object.fromEntries(OPTIONAL_COLUMNS.map((c) => [c, p.cols.includes(c)])), [p.cols]);
  const selected = shown.find((r) => r.rfp_id === selectedId) ?? null;
  const byId = useCallback((id: string | null) => rows.find((r) => r.rfp_id === id) ?? null, [rows]);

  const open = useCallback((id: string) => router.push(`/rfps/${id}`), [router]);
  const acts: RowActs = useMemo(
    () => ({
      onHandoff: (id) => setHandoffId(id),
      onOwner: (id) => setOwnerId(id),
      onCopyLink: (id) => {
        navigator.clipboard
          .writeText(`${window.location.origin}/rfps/${id}`)
          .then(() => toast("Link copied."))
          .catch(() => toast.error("The browser blocked the copy."));
      },
    }),
    [],
  );

  const exportCsv = useCallback(() => {
    const blob = new Blob([portfolioCsv(shown)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rfps-${nowIso.slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [shown, nowIso]);

  usePaletteActs([
    { id: "add-rfp", label: "Add RFP", shortcut: "N", run: () => setAdding(true) },
    { id: "export-csv", label: "Export RFPs as CSV", run: exportCsv },
    ...(selected
      ? [
          { id: "handoff", label: `Open handoff card for ${selected.short_name}`, shortcut: "H", run: () => setHandoffId(selected.rfp_id) },
          { id: "owner", label: `Assign owner for ${selected.short_name}`, shortcut: "O", run: () => setOwnerId(selected.rfp_id) },
        ]
      : []),
  ]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      const key = e.key.toLowerCase();
      const index = selected ? shown.indexOf(selected) : -1;
      if (key === "j" || key === "k") {
        e.preventDefault();
        const next = shown[Math.max(0, Math.min(shown.length - 1, index + (key === "j" ? 1 : -1)))] ?? shown[0];
        if (next) {
          setSelectedId(next.rfp_id);
          document.querySelector(`tr[data-index="${shown.indexOf(next)}"]`)?.scrollIntoView({ block: "nearest" });
        }
      } else if (e.key === "Enter" && selected && !(e.target as HTMLElement | null)?.closest?.("a[href], button, summary, [role=button], [role=menuitem]")) {
        e.preventDefault();
        open(selected.rfp_id);
      } else if (key === "h" && selected) {
        e.preventDefault();
        setHandoffId(selected.rfp_id);
      } else if (key === "o" && selected) {
        e.preventDefault();
        setOwnerId(selected.rfp_id);
      } else if (key === "n") {
        e.preventDefault();
        setAdding(true);
      } else if (e.key === "/") {
        e.preventDefault();
        filterRef.current?.focus();
      } else if (/^[1-9]$/.test(e.key) && Number(e.key) <= views.length) {
        e.preventDefault();
        void setP({ view: views[Number(e.key) - 1].key });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown, selected, open, setP, views]);

  const activeView = PORTFOLIO_VIEWS.find((v) => v.key === p.view)!;
  const handoff = byId(handoffId);
  const owner = byId(ownerId);

  return (
    <PageFrame width="full" className="gap-4">
      <PageHeader
        title="RFPs"
        meta={
          <>
            {lifecycleFacts(rows)}
            {facts}
          </>
        }
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            Add RFP
            <KbdHint onDark>N</KbdHint>
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        {/* Views are 1 to 9 on the keyboard, in the order shown. */}
        <Segmented
          label="Views"
          value={p.view}
          onValueChange={(v) => void setP({ view: v })}
          options={views.map((v) => ({ value: v.key, label: v.label, count: counts[v.key] }))}
          className="max-w-full max-md:hidden"
        />
        {/* Up to nine views don't fit a phone's width; there they are one pick list instead of a strip that scrolls sideways. */}
        <ChoiceSelect
          aria-label="Views"
          value={p.view}
          onValueChange={(v) => void setP({ view: v as typeof p.view })}
          options={views.map((v) => ({ value: v.key, label: `${v.label} · ${counts[v.key] ?? 0}` }))}
          className="w-full md:hidden"
        />
        <label className="relative min-w-0 flex-1 max-md:basis-0 md:w-full md:max-w-72 md:flex-none @3xl:ml-2">
          <span className="sr-only">Filter RFPs</span>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={filterRef}
            value={p.q}
            onChange={(e) => void setP({ q: e.target.value || null })}
            onKeyDown={(e) => e.key === "Escape" && (e.currentTarget.blur(), void setP({ q: null }))}
            placeholder="Name, issuer or solicitation number"
            className="h-(--control-h) pr-8 pl-7"
          />
          <KbdHint className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2">/</KbdHint>
        </label>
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
          <span className="contents max-md:hidden">
            <ColumnsMenu shown={p.cols} onToggle={(c, on) => void setP({ cols: on ? [...p.cols, c] : p.cols.filter((x) => x !== c) })} />
          </span>
          {/* Audit SH-27: on a phone it sits beside the search as an icon, not alone on a row. */}
          <Button variant="ghost" size="sm" onClick={exportCsv} disabled={!shown.length} aria-label="Export CSV">
            <Download aria-hidden />
            <span className="max-md:sr-only">Export CSV</span>
          </Button>
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          variant="panel"
          icon={<Layers aria-hidden />}
          title="No RFPs yet"
          body="Convert an item from intake, or add one by hand."
          action={
            <span className="flex items-center gap-3">
              <Button size="sm" render={<Link href="/intake" />} nativeButton={false}>
                Open the intake queue
              </Button>
              <TextLink href="/settings#demo-data" className="text-table">
                Load demo data
              </TextLink>
            </span>
          }
        />
      ) : shown.length === 0 ? (
        <EmptyState
          className="border-t border-border pt-3"
          title={p.q ? `No RFP matches “${p.q}” in ${activeView.label}.` : stage ? `No ${activeView.label.toLowerCase()} RFP is at ${stage.label}.` : activeView.empty}
          action={
            <button type="button" onClick={() => void setP({ view: null, q: null, stage: null })} className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              Show all
            </button>
          }
        />
      ) : (
        <>
          <div className="md:hidden">
            <PortfolioList rows={shown} nowIso={nowIso} />
          </div>
          <div className="@container overflow-x-auto border-t border-border max-md:hidden">
            <PortfolioTable rows={shown} visible={visible} selectedId={selectedId} nowIso={nowIso} acts={acts} onOpen={open} />
          </div>
        </>
      )}

      <HandoffSheet rfpName={handoff?.rfp_name ?? ""} card={handoff?.handoff ?? null} open={!!handoff} onOpenChange={(o) => !o && setHandoffId(null)} />
      {owner && (
        <OwnerForm
          key={owner.rfp_id}
          rfp_id={owner.rfp_id}
          actor_id={actorId}
          owner_id={owner.owner_id}
          lead_id={owner.lead_id}
          roster={roster}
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
