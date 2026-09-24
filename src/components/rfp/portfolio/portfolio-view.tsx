"use client";

import { Menu } from "@base-ui/react/menu";
import { Check, Columns3, Download, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsArrayOf, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { typingIn } from "@/components/library/keys";
import { usePaletteActs } from "@/components/shell/palette-context";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button, buttonVariants } from "@/components/ui/button";
import { OwnerForm } from "@/components/work/owner-form";
import { PORTFOLIO_VIEWS, PORTFOLIO_VIEW_KEYS, inView, lifecycleFacts, matchesFilter, portfolioCsv, type PortfolioRow } from "@/lib/rfp/portfolio-views";
import { cn } from "@/lib/utils";
import { AddRfpDialog } from "./add-rfp-dialog";
import { HandoffSheet } from "./handoff-sheet";
import { OPTIONAL_COLUMNS, OPTIONAL_LABELS, PortfolioTable, type OptionalColumn, type RowActs } from "./portfolio-table";

const PARAMS = {
  view: parseAsStringLiteral(PORTFOLIO_VIEW_KEYS).withDefault("all"),
  q: parseAsString.withDefault(""),
  cols: parseAsArrayOf(parseAsStringLiteral(OPTIONAL_COLUMNS)).withDefault([]),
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
  const shown = useMemo(() => rows.filter((r) => inView(r, p.view, now) && matchesFilter(r, p.q)), [rows, p.view, p.q, now]);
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
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg leading-6 font-semibold">RFPs</h1>
          <p className="mt-0.5 text-[13px] text-muted-foreground tabular-nums">
            {lifecycleFacts(rows)}
            {facts}
          </p>
        </div>
        <Button onClick={() => setAdding(true)}>
          <Plus aria-hidden />
          Add RFP
          <KbdHint onDark>N</KbdHint>
        </Button>
      </div>
      <nav aria-label="Views" className="flex gap-1 overflow-x-auto border-b border-border">
        {views.map((v, i) => {
          const on = v.key === p.view;
          return (
            <button
              key={v.key}
              type="button"
              aria-current={on ? "page" : undefined}
              aria-keyshortcuts={String(i + 1)}
              onClick={() => void setP({ view: v.key })}
              className={cn(
                "-mb-px flex h-8 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-[13px] whitespace-nowrap outline-none focus-visible:outline-2 focus-visible:outline-focus",
                on ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {v.label}
              <span className={cn("text-xs tabular-nums", counts[v.key] ? "text-muted-foreground" : "text-tertiary")}>{counts[v.key]}</span>
            </button>
          );
        })}
      </nav>

      <div className="mt-3 mb-2 flex flex-wrap items-center gap-2">
        <label className="flex h-7 w-full max-w-[340px] items-center gap-2 rounded-sm border border-border bg-surface px-2 focus-within:outline-2 focus-within:outline-focus">
          <Search aria-hidden className="size-3.5 shrink-0 text-tertiary" />
          <span className="sr-only">Filter RFPs</span>
          <input
            ref={filterRef}
            value={p.q}
            onChange={(e) => void setP({ q: e.target.value || null })}
            onKeyDown={(e) => e.key === "Escape" && (e.currentTarget.blur(), void setP({ q: null }))}
            placeholder="Filter by name, issuer or solicitation number"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-tertiary"
          />
          <KbdHint>/</KbdHint>
        </label>
        <span className="flex-1" />
        <ColumnsMenu shown={p.cols} onToggle={(c, on) => void setP({ cols: on ? [...p.cols, c] : p.cols.filter((x) => x !== c) })} />
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={!shown.length}>
          <Download aria-hidden />
          Export CSV
        </Button>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-md border border-border bg-surface px-6 py-12">
          <p className="text-[15px] font-semibold">No RFPs yet.</p>
          <p className="mt-1 text-[13px] text-muted-foreground">Convert an item from intake, or add one by hand.</p>
          <div className="mt-3 flex items-center gap-3">
            <Link href="/intake" className={buttonVariants({ size: "sm" })}>
              Open the intake queue
            </Link>
            <Link href="/settings#demo-data" className="text-[13px] text-link underline underline-offset-2">
              Load demo data
            </Link>
          </div>
        </div>
      ) : shown.length === 0 ? (
        <div className="rounded-md border border-border bg-surface px-6 py-10">
          <p className="text-[13px] text-muted-foreground">{p.q ? `No RFP matches “${p.q}” in ${activeView.label}.` : activeView.empty}</p>
          <button type="button" onClick={() => void setP({ view: null, q: null })} className="mt-2 text-[13px] text-link underline underline-offset-2">
            Show all
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border bg-surface">
          <PortfolioTable rows={shown} visible={visible} selectedId={selectedId} nowIso={nowIso} acts={acts} onOpen={open} />
        </div>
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
    </>
  );
}

function ColumnsMenu({ shown, onToggle }: { shown: OptionalColumn[]; onToggle: (col: OptionalColumn, on: boolean) => void }) {
  const ITEM = "flex h-7 cursor-default items-center gap-2 rounded-sm pr-2 pl-1.5 outline-none select-none data-highlighted:bg-surface-hover";
  return (
    <Menu.Root>
      <Menu.Trigger className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-[13px] font-medium text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus data-popup-open:bg-surface-hover">
        <Columns3 aria-hidden className="size-3.5" />
        Columns
        {shown.length > 0 && <span className="text-xs text-tertiary tabular-nums">+{shown.length}</span>}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="end" className="z-50">
          <Menu.Popup className="min-w-[200px] rounded-md border border-border bg-popover p-1 text-[13px] text-popover-foreground shadow-overlay outline-none">
            <div className="px-1.5 pt-1 pb-1.5 text-xs text-muted-foreground">Show columns</div>
            {OPTIONAL_COLUMNS.map((c) => (
              <Menu.CheckboxItem key={c} checked={shown.includes(c)} onCheckedChange={(on) => onToggle(c, on)} closeOnClick={false} className={ITEM}>
                <span className={cn("grid size-3.5 place-items-center rounded-[3px] border", shown.includes(c) ? "border-primary bg-primary text-primary-foreground" : "border-border-strong bg-surface")}>
                  <Menu.CheckboxItemIndicator>
                    <Check aria-hidden strokeWidth={3} className="size-2.5" />
                  </Menu.CheckboxItemIndicator>
                </span>
                {OPTIONAL_LABELS[c]}
              </Menu.CheckboxItem>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
