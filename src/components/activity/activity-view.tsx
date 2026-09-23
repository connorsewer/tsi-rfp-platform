"use client";

import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import Link from "next/link";
import { parseAsString, useQueryStates } from "nuqs";
import { useEffect, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { label } from "@/components/rfp/labels";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { TimelineExport, type ExportRow } from "@/app/rfps/[rfp_id]/timeline/export-button";
import type { ActivityRow } from "@/lib/activity/activity-view";
import { ACTOR_KIND_LABEL, familyLabel } from "@/lib/activity/events";
import { cn } from "@/lib/utils";

const TH = "sticky top-0 z-10 h-[30px] border-b border-border bg-surface-subtle px-(--cell-px) text-left text-xs font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border px-(--cell-px) py-1.5 align-top";
const LINK = "text-link underline decoration-link/40 underline-offset-2 hover:decoration-link";

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const whenFull = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "long" });
const usd = (n: number, digits = 2) => `$${n.toFixed(digits)}`;

function toExport(r: ActivityRow): ExportRow {
  return {
    sequence: r.sequence, event_at: r.event_at, event_type: r.event_type, actor_type: r.actor_type, actor_id: r.actor_id,
    previous_state: r.previous_state, new_state: r.new_state, reason: r.reason, correlation_id: r.correlation_id,
    related_object_type: r.related_object_type, related_object_id: r.related_object_id,
    provider: r.run?.provider ?? null, model_id: r.run?.model_id ?? null, tokens: r.run?.tokens ?? null, cost_usd: r.run?.cost_usd ?? null,
  };
}

/**
 * docs/ui/pages/activity.md (WO-UI-27). The append-only trail for one RFP: filter by actor,
 * event family and run; each row opens its event in the evidence panel. Read-only (rule 7).
 */
export function ActivityView({ rfpId, rows, runs, spend }: { rfpId: string; rows: ActivityRow[]; runs: number; spend: number }) {
  const [p, setP] = useQueryStates(
    { actor_type: parseAsString, family: parseAsString, correlation_id: parseAsString, ai: parseAsString, q: parseAsString, order: parseAsString, ev: parseAsString },
    { history: "replace" },
  );
  const [cursor, setCursor] = useState<number | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const ai = p.ai === "1";
  const asc = p.order === "asc";

  const q = (p.q ?? "").toLowerCase().trim();
  const shown = rows
    .filter(
      (r) =>
        (!p.actor_type || r.actor_type === p.actor_type) &&
        (!p.family || r.family === p.family) &&
        (!p.correlation_id || r.correlation_id === p.correlation_id) &&
        (!q || [r.label, r.event_type, r.actor_id, r.person ?? "", r.reason ?? ""].some((s) => s.toLowerCase().includes(q))),
    )
    .sort((a, b) => (asc ? a.sequence - b.sequence : b.sequence - a.sequence));
  const actorKinds = [...new Set(rows.map((r) => r.actor_type))];
  const families = [...new Set(rows.map((r) => r.family))].sort((a, b) => familyLabel(a).localeCompare(familyLabel(b)));
  const filtered = !!(p.actor_type || p.family || p.correlation_id || q);

  const open = (seq: number) => {
    setCursor(seq);
    void setP({ ev: `event:${seq}` });
  };

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingIn(e.target)) return;
      const k = e.key.toLowerCase();
      const seqs = shown.map((r) => r.sequence);
      const at = cursor !== null ? seqs.indexOf(cursor) : -1;
      if (k === "j" || k === "k") {
        e.preventDefault();
        const next = seqs[Math.min(seqs.length - 1, Math.max(0, at + (k === "j" ? 1 : -1)))];
        if (next !== undefined) {
          setCursor(next);
          document.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: "nearest" });
        }
      } else if (k === "enter" && cursor !== null && !(e.target as HTMLElement | null)?.closest?.("button,a,input")) {
        e.preventDefault();
        open(cursor);
      } else if (k === "r" && cursor !== null) {
        const row = rows.find((r) => r.sequence === cursor);
        if (row) {
          e.preventDefault();
          void setP({ correlation_id: row.correlation_id });
        }
      } else if (e.key === "Escape" && p.correlation_id && !p.ev) {
        e.preventDefault();
        void setP({ correlation_id: null });
      } else if (k === "a") {
        e.preventDefault();
        void setP({ ai: ai ? null : "1" });
      } else if (e.key === "/") {
        e.preventDefault();
        findRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (rows.length === 0) {
    return (
      <p className="px-6 py-8 text-[13px] text-muted-foreground">
        No events yet. Load a package or record a decision and the trail starts here.{" "}
        <Link href={`/rfps/${rfpId}/package`} className={LINK}>
          Go to Package
        </Link>
      </p>
    );
  }

  const cols = ai ? 10 : 7;
  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-6 pt-4 pb-3">
        <p className="text-[13px]">
          {rows.length} {rows.length === 1 ? "event" : "events"} · {runs} AI {runs === 1 ? "run" : "runs"} · {usd(spend)} spent
          <span className="text-muted-foreground"> · append-only, nothing here is edited or removed</span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <FacetMenu name="Actor" value={p.actor_type} options={actorKinds} onChange={(v) => void setP({ actor_type: v })} labelFor={(v) => ACTOR_KIND_LABEL[v] ?? label(v)} />
          <FacetMenu name="Event" value={p.family} options={families} onChange={(v) => void setP({ family: v })} labelFor={familyLabel} />
          {p.correlation_id && (
            <span className="inline-flex h-7 items-center gap-1.5 rounded-sm border border-activity bg-selection pr-1 pl-2 text-[13px]">
              One run: <span className="font-mono text-xs">{p.correlation_id.length > 14 ? `${p.correlation_id.slice(0, 14)}…` : p.correlation_id}</span>
              <button type="button" aria-label="Clear the run filter" onClick={() => void setP({ correlation_id: null })} className="grid size-5 place-items-center rounded-xs hover:bg-surface-hover">
                <X aria-hidden className="size-3.5" />
              </button>
            </span>
          )}
          <label className="relative">
            <span className="sr-only">Find an event</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={findRef}
              value={p.q ?? ""}
              onChange={(e) => void setP({ q: e.target.value || null })}
              placeholder="Find"
              className="h-7 w-48 rounded-sm border border-border-strong bg-surface pr-2 pl-7 text-[13px] outline-offset-1 placeholder:text-tertiary focus-visible:outline-2 focus-visible:outline-focus"
            />
          </label>
          <button
            type="button"
            aria-pressed={ai}
            onClick={() => void setP({ ai: ai ? null : "1" })}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-sm border px-2.5 text-[13px] outline-offset-1 focus-visible:outline-2 focus-visible:outline-focus",
              ai ? "border-activity bg-selection font-medium" : "border-border-strong bg-surface text-muted-foreground hover:text-foreground",
            )}
          >
            AI run detail <KbdHint>A</KbdHint>
          </button>
          <span className="ml-auto flex items-center gap-3">
            {filtered && <span className="text-xs text-muted-foreground tabular-nums">{shown.length} shown</span>}
            <TimelineExport rows={shown.map(toExport)} rfpId={rfpId} withAiRuns={ai} />
          </span>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        <table className={cn("w-full table-fixed border-separate border-spacing-0 text-[13px] leading-[18px]", ai ? "min-w-[1240px]" : "min-w-[960px]")} aria-label="Workflow events">
          <thead>
            <tr>
              <th scope="col" className={cn(TH, "w-[130px] pl-6")} aria-sort={asc ? "ascending" : "descending"}>
                <button type="button" onClick={() => void setP({ order: asc ? null : "asc" })} className="inline-flex items-center gap-1 hover:text-foreground">
                  Time {asc ? <ArrowUp aria-hidden className="size-3" /> : <ArrowDown aria-hidden className="size-3" />}
                </button>
              </th>
              <th scope="col" className={cn(TH, "w-[190px]")}>
                Actor
              </th>
              <th scope="col" className={cn(TH, "w-[240px]")}>
                Event
              </th>
              <th scope="col" className={cn(TH, "w-[170px]")}>
                State change
              </th>
              <th scope="col" className={cn(TH, "w-auto")}>
                Reason
              </th>
              <th scope="col" className={cn(TH, "w-[90px]")}>
                Opens
              </th>
              <th scope="col" className={cn(TH, ai ? "w-[120px]" : "w-[130px] pr-6")}>
                Run
              </th>
              {ai && (
                <>
                  <th scope="col" className={cn(TH, "w-[150px]")}>
                    Provider and model
                  </th>
                  <th scope="col" className={cn(TH, "w-[80px] text-right")}>
                    Tokens
                  </th>
                  <th scope="col" className={cn(TH, "w-[90px] pr-6 text-right")}>
                    Cost
                  </th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={cols} className="px-6 py-6 text-muted-foreground">
                  No event matches these filters.{" "}
                  <button type="button" className={LINK} onClick={() => void setP({ actor_type: null, family: null, correlation_id: null, q: null })}>
                    Clear filters
                  </button>
                </td>
              </tr>
            )}
            {shown.map((r) => {
              const on = r.sequence === cursor || p.ev === `event:${r.sequence}` || (!!r.run && p.ev === `run:${r.run.ai_run_id}`);
              return (
                <tr
                  key={r.sequence}
                  data-row={r.sequence}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("a,button,input")) return;
                    open(r.sequence);
                  }}
                  className={cn("cursor-pointer", on ? "bg-surface-selected" : "hover:bg-surface-hover")}
                >
                  <td className={cn(TD, "pl-6 whitespace-nowrap text-muted-foreground tabular-nums", on && "shadow-[inset_2px_0_0_var(--activity)]")} title={whenFull(r.event_at)}>
                    {when(r.event_at)}
                  </td>
                  <td className={cn(TD, "max-w-0")}>
                    {r.person ? <span className="block truncate">{r.person}</span> : <span className="block truncate font-mono text-xs">{r.actor_id}</span>}
                  </td>
                  <td className={cn(TD, "max-w-0")}>
                    <span className="block truncate font-medium" title={r.event_type}>
                      {r.label}
                    </span>
                  </td>
                  <td className={cn(TD, "max-w-0")}>
                    {(r.previous_state || r.new_state) && (
                      <span className="block truncate">
                        {r.previous_state ? label(r.previous_state) : "None"} <span aria-hidden>→</span>
                        <span className="sr-only">to</span> {label(r.new_state)}
                      </span>
                    )}
                  </td>
                  <td className={cn(TD, "max-w-0 text-muted-foreground")}>
                    {r.reason && (
                      <span className="line-clamp-2 text-pretty" title={r.reason}>
                        {r.reason}
                      </span>
                    )}
                  </td>
                  <td className={TD}>
                    {r.home && (
                      <Link href={r.home.href} className={LINK}>
                        {r.home.stage}
                      </Link>
                    )}
                  </td>
                  <td className={cn(TD, "max-w-0", !ai && "pr-6")}>
                    <button type="button" title="Show only this run (R)" onClick={() => void setP({ correlation_id: r.correlation_id })} className={cn(LINK, "block max-w-full truncate font-mono text-xs")}>
                      {r.correlation_id}
                    </button>
                  </td>
                  {ai && (
                    <>
                      <td className={cn(TD, "max-w-0")}>
                        {r.run && (
                          <Link href={`?ev=run:${r.run.ai_run_id}`} scroll={false} className="block truncate">
                            <span className={LINK}>{label(r.run.provider)}</span>
                            <span className="block truncate font-mono text-xs text-muted-foreground">{r.run.model_id}</span>
                          </Link>
                        )}
                      </td>
                      <td className={cn(TD, "text-right tabular-nums")}>{r.run ? r.run.tokens.toLocaleString("en-US") : null}</td>
                      <td className={cn(TD, "pr-6 text-right tabular-nums")}>{r.run ? r.run.cost_usd === null ? <span className="text-muted-foreground">Unpriced</span> : usd(r.run.cost_usd) : null}</td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
