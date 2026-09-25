"use client";

import { timeOfDay } from "@/lib/format/date";
import { usd } from "@/lib/format/money";
import { ArrowDown, ArrowUp, Cpu, Search, X } from "lucide-react";
import Link from "next/link";
import { parseAsString, useQueryStates } from "nuqs";
import { Fragment, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { useKeys } from "@/components/shell/keymap";
import { label } from "@/components/rfp/labels";
import { Avatar } from "@/components/tsi/avatar";
import { EmptyState } from "@/components/tsi/empty-state";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { TextLink } from "@/components/tsi/text-link";
import { Input } from "@/components/ui/input";
import { Toggle } from "@/components/ui/toggle";
import { TimelineExport, type ExportRow } from "@/app/rfps/[rfp_id]/timeline/export-button";
import type { ActivityRow, AiWorkRow } from "@/lib/activity/activity-view";
import { ACTOR_KIND_LABEL, familyLabel } from "@/lib/activity/events";
import { cn } from "@/lib/utils";
import { dayInZone, TSI_ZONE } from "@/lib/time/zone";

const TH = "sticky top-0 z-10 h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border px-(--cell-px) py-2 align-top";
const LINK = "rounded-xs text-link outline-none hover:underline focus-visible:focus-ring";

// Days on TSI's clock, so an evening event groups under the same day in every browser.
const dayKey = (iso: string) => dayInZone(new Date(iso), TSI_ZONE);
function dayLabel(iso: string): string {
  const key = dayKey(iso);
  const now = new Date();
  if (key === dayInZone(now, TSI_ZONE)) return "Today";
  if (key === dayInZone(new Date(now.getTime() - 86_400_000), TSI_ZONE)) return "Yesterday";
  const sameYear = key.slice(0, 4) === dayInZone(now, TSI_ZONE).slice(0, 4);
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: sameYear ? undefined : "numeric", timeZone: TSI_ZONE });
}
const whenFull = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "long", timeZone: TSI_ZONE });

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
export function ActivityView({ rfpId, rows, runs, spend, work = [] }: { rfpId: string; rows: ActivityRow[]; runs: number; spend: number; work?: AiWorkRow[] }) {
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

  const move = (step: 1 | -1) => {
    const seqs = shown.map((r) => r.sequence);
    const at = cursor !== null ? seqs.indexOf(cursor) : -1;
    const next = seqs[Math.min(seqs.length - 1, Math.max(0, at + step))];
    if (next === undefined) return;
    setCursor(next);
    document.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: "nearest" });
  };

  useKeys(
    [
      { keys: "j", label: "Next event", run: () => move(1) },
      { keys: "k", label: "Previous event", run: () => move(-1) },
      {
        keys: "enter",
        label: "Open the selected event",
        run: (e) => {
          if (cursor === null || (e.target as HTMLElement | null)?.closest?.("button,a,input")) return false;
          open(cursor);
        },
      },
      {
        keys: "r",
        label: "Show only the selected event's run",
        run: () => {
          const row = cursor !== null ? rows.find((r) => r.sequence === cursor) : undefined;
          if (!row) return false;
          void setP({ correlation_id: row.correlation_id });
        },
      },
      {
        keys: "escape",
        label: "Show every run",
        enabled: !!p.correlation_id && !p.ev,
        // Esc in the find box belongs to the box.
        run: (e) => (typingIn(e.target) ? false : void setP({ correlation_id: null })),
      },
      { keys: "a", label: "Show or hide AI work", run: () => void setP({ ai: ai ? null : "1" }) },
      { keys: "/", label: "Find", run: () => void findRef.current?.focus() },
    ],
    { group: "Timeline" },
  );

  if (rows.length === 0) {
    return (
      <EmptyState
        variant="panel"
        className="px-4 sm:px-6"
        title="No activity yet"
        body="Every act on this RFP lands here, in order, and nothing is ever edited or removed. Load a package or record a decision to start the trail."
        action={<TextLink href={`/rfps/${rfpId}/package`}>Go to Package</TextLink>}
      />
    );
  }

  const cols = ai ? 9 : 5;
  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-3 px-4 pt-4 pb-3 sm:px-6">
        <p className="text-table text-muted-foreground tabular-nums" title="Append-only: nothing here is edited or removed">
          <span className="text-foreground">
            {rows.length} {rows.length === 1 ? "event" : "events"}
          </span>{" "}
          · {runs} AI {runs === 1 ? "run" : "runs"} · {usd(spend)} spent
        </p>
        {work.length > 0 && <AiWork work={work} />}
        <div className="flex flex-wrap items-center gap-2">
          <FacetMenu name="Actor" value={p.actor_type} options={actorKinds} onChange={(v) => void setP({ actor_type: v })} labelFor={(v) => ACTOR_KIND_LABEL[v] ?? label(v)} />
          <FacetMenu name="Event" value={p.family} options={families} onChange={(v) => void setP({ family: v })} labelFor={familyLabel} />
          {p.correlation_id && (
            <span className="inline-flex h-7 items-center gap-1.5 rounded-sm border border-border-strong bg-surface-selected pr-1 pl-2 text-table">
              One run <span className="font-mono text-meta text-muted-foreground">{p.correlation_id.length > 14 ? `${p.correlation_id.slice(0, 14)}…` : p.correlation_id}</span>
              <button type="button" aria-label="Clear the run filter" onClick={() => void setP({ correlation_id: null })} className="relative grid size-5 place-items-center rounded-xs outline-none after:absolute after:-inset-1.5 hover:bg-surface-hover focus-visible:focus-ring">
                <X aria-hidden className="size-3.5" />
              </button>
            </span>
          )}
          <label className="relative">
            <span className="sr-only">Find an event</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input ref={findRef} value={p.q ?? ""} onChange={(e) => void setP({ q: e.target.value || null })} placeholder="Find" className="h-7 w-52 pl-7 max-sm:w-36" />
          </label>
          <Toggle variant="outline" size="sm" pressed={ai} onPressedChange={(on) => void setP({ ai: on ? "1" : null })}>
            AI run detail <KbdHint>A</KbdHint>
          </Toggle>
          <span className="ml-auto flex items-center gap-3">
            {filtered && <span className="text-meta text-muted-foreground tabular-nums">{shown.length} shown</span>}
            <TimelineExport rows={shown.map(toExport)} rfpId={rfpId} withAiRuns={ai} />
          </span>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        <table className={cn("w-full table-fixed border-separate border-spacing-0 text-table tabular-nums", ai ? "min-w-[1180px]" : "md:min-w-[860px]")} aria-label="Workflow events">
          <thead>
            <tr>
              <th scope="col" className={cn(TH, "w-[104px] pl-6", !ai && "max-md:w-[76px] max-md:pl-4")} aria-sort={asc ? "ascending" : "descending"}>
                <button type="button" onClick={() => void setP({ order: asc ? null : "asc" })} className="inline-flex items-center gap-1 rounded-xs outline-none hover:text-foreground focus-visible:focus-ring">
                  Time {asc ? <ArrowUp aria-hidden className="size-3" /> : <ArrowDown aria-hidden className="size-3" />}
                </button>
              </th>
              <th scope="col" className={cn(TH, "w-[180px]", !ai && "max-md:w-11")}>
                <span className={cn(!ai && "max-md:sr-only")}>Who</span>
              </th>
              {/* A fixed table still sizes hidden columns, so on phones Event is given the width left after Time and Who. */}
              <th scope="col" className={cn(TH, "w-[300px]", !ai && "max-md:w-[calc(100vw-7.5rem)]")}>
                Event
              </th>
              <th scope="col" className={cn(TH, "w-auto", !ai && "max-md:hidden max-md:w-0")}>
                Reason
              </th>
              <th scope="col" className={cn(TH, ai ? "w-[90px]" : "w-[100px] pr-6 max-md:hidden max-md:w-0")}>
                Opens
              </th>
              {ai && (
                <>
                  <th scope="col" className={cn(TH, "w-[130px]")}>
                    Run
                  </th>
                  <th scope="col" className={cn(TH, "w-[160px]")}>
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
                <td colSpan={cols} className="px-4 py-6 text-muted-foreground md:px-6">
                  No event matches these filters.{" "}
                  <button type="button" className={LINK} onClick={() => void setP({ actor_type: null, family: null, correlation_id: null, q: null })}>
                    Clear filters
                  </button>
                </td>
              </tr>
            )}
            {shown.map((r, i) => {
              const on = r.sequence === cursor || p.ev === `event:${r.sequence}` || (!!r.run && p.ev === `run:${r.run.ai_run_id}`);
              const newDay = i === 0 || dayKey(shown[i - 1].event_at) !== dayKey(r.event_at);
              return (
                <Fragment key={r.sequence}>
                  {newDay && (
                    <tr>
                      <th scope="colgroup" colSpan={cols} className="border-b border-border bg-surface px-4 pt-4 pb-1.5 md:px-6 text-left text-meta font-semibold text-foreground">
                        {dayLabel(r.event_at)}
                      </th>
                    </tr>
                  )}
                  <tr
                    data-row={r.sequence}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest("a,button,input")) return;
                      open(r.sequence);
                    }}
                    className={cn("cursor-pointer transition-colors duration-(--dur-1)", on ? "bg-surface-selected" : "hover:bg-surface-hover")}
                  >
                    <td className={cn(TD, "pl-6 whitespace-nowrap text-muted-foreground", !ai && "max-md:pl-4", on && "shadow-[inset_2px_0_0_var(--activity)]")} title={whenFull(r.event_at)}>
                      {timeOfDay(r.event_at)}
                    </td>
                    <td className={cn(TD, "max-w-0")}>
                      {r.person ? (
                        <span className="flex min-w-0 items-center gap-2">
                          <Avatar name={r.person} size="sm" />
                          <span className={cn("truncate", !ai && "max-md:sr-only")}>{r.person}</span>
                        </span>
                      ) : (
                        <span className="flex min-w-0 items-center gap-2 text-muted-foreground" title={r.actor_id}>
                          <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-track">
                            <Cpu className="size-3" />
                          </span>
                          <span className={cn("truncate", !ai && "max-md:sr-only")}>{ACTOR_KIND_LABEL[r.actor_type] ?? label(r.actor_type)}</span>
                        </span>
                      )}
                    </td>
                    <td className={cn(TD, "max-w-0", !ai && "max-md:pr-4")}>
                      {/* A real control in the row (audit C-09): Tab reaches it, Enter opens the event. */}
                      <button type="button" onClick={() => open(r.sequence)} title={r.event_type} className="block max-w-full truncate rounded-xs text-left outline-none hover:underline focus-visible:focus-ring">
                        {r.label}
                      </button>
                      {(r.previous_state || r.new_state) && (
                        <span className="block truncate text-meta text-muted-foreground">
                          {r.previous_state ? (
                            <>
                              {label(r.previous_state)} <span aria-hidden>→</span>
                              <span className="sr-only">to</span> {label(r.new_state)}
                            </>
                          ) : (
                            `Now ${label(r.new_state).toLowerCase()}`
                          )}
                        </span>
                      )}
                      {/* Phones drop the Reason column; the reason reads under the event instead. */}
                      {!ai && r.reason && <span className="mt-0.5 line-clamp-2 text-meta text-pretty text-muted-foreground md:hidden">{r.reason}</span>}
                    </td>
                    <td className={cn(TD, "max-w-0 text-muted-foreground", !ai && "max-md:hidden")}>
                      {r.reason && (
                        <span className="line-clamp-2 text-pretty" title={r.reason}>
                          {r.reason}
                        </span>
                      )}
                    </td>
                    <td className={cn(TD, !ai && "pr-6 max-md:hidden")}>
                      {r.home && (
                        <Link href={r.home.href} className={LINK}>
                          {r.home.stage}
                        </Link>
                      )}
                    </td>
                    {ai && (
                      <>
                        <td className={cn(TD, "max-w-0")}>
                          <button type="button" title="Show only this run (R)" onClick={() => void setP({ correlation_id: r.correlation_id })} className={cn(LINK, "block max-w-full truncate font-mono text-meta")}>
                            {r.correlation_id}
                          </button>
                        </td>
                        <td className={cn(TD, "max-w-0")}>
                          {r.run && (
                            <Link href={`?ev=run:${r.run.ai_run_id}`} scroll={false} className="block truncate rounded-xs outline-none focus-visible:focus-ring">
                              <span className="text-link hover:underline">{label(r.run.provider)}</span>
                              <span className="block truncate font-mono text-meta text-muted-foreground">{r.run.model_id}</span>
                            </Link>
                          )}
                        </td>
                        <td className={cn(TD, "text-right")}>{r.run ? r.run.tokens.toLocaleString("en-US") : null}</td>
                        <td className={cn(TD, "pr-6 text-right")}>{r.run ? r.run.cost_usd === null ? <span className="text-muted-foreground">Unpriced</span> : usd(r.run.cost_usd) : null}</td>
                      </>
                    )}
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** AI plan phase 2. What the AI did on this RFP, by kind of work: calls, failures, stand-in reads, time and cost. */
function AiWork({ work }: { work: AiWorkRow[] }) {
  const standIn = work.reduce((n, w) => n + w.stand_in, 0);
  const failed = work.reduce((n, w) => n + w.failed, 0);
  return (
    <details className="group text-table">
      <summary className="w-fit cursor-pointer rounded-xs text-muted-foreground outline-none select-none hover:text-foreground focus-visible:focus-ring">
        What the AI did
        {failed > 0 && <span className="text-gov-contradicts"> · {failed} failed</span>}
        {standIn > 0 && <span> · {standIn} read without Jev</span>}
      </summary>
      <table className="mt-2 w-full max-w-2xl border-separate border-spacing-0 tabular-nums" aria-label="AI work on this RFP">
        <thead>
          <tr className="text-meta text-muted-foreground">
            <th scope="col" className="py-1 pr-4 text-left font-normal">Work</th>
            <th scope="col" className="py-1 pr-4 text-right font-normal">Calls</th>
            <th scope="col" className="py-1 pr-4 text-right font-normal">Failed</th>
            <th scope="col" className="py-1 pr-4 text-right font-normal">Avg time</th>
            <th scope="col" className="py-1 text-right font-normal">Cost</th>
          </tr>
        </thead>
        <tbody>
          {work.map((w) => (
            <tr key={w.key} className="border-t border-border">
              <td className="py-1 pr-4">
                {w.name}
                {w.stand_in > 0 && <span className="text-meta text-muted-foreground"> · {w.stand_in} by the stand-in model</span>}
              </td>
              <td className="py-1 pr-4 text-right">{w.calls}</td>
              <td className={cn("py-1 pr-4 text-right", w.failed > 0 ? "text-gov-contradicts" : "text-tertiary")}>{w.failed}</td>
              <td className="py-1 pr-4 text-right">{w.avg_seconds.toFixed(1)} s</td>
              <td className="py-1 text-right">{usd(w.cost_usd, w.cost_usd > 0 && w.cost_usd < 0.1 ? 3 : 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
