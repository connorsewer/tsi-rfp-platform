"use client";

import { monthDayTime, timeOfDay } from "@/lib/format/date";
import { usd } from "@/lib/format/money";
import { ArrowDown, ArrowUp, ChevronRight, CircleAlert, Cpu, Search, X } from "lucide-react";
import Link from "next/link";
import { parseAsString, useQueryStates } from "nuqs";
import { Fragment, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { useKeys } from "@/components/shell/keymap";
import { label } from "@/components/rfp/labels";
import { Avatar } from "@/components/tsi/avatar";
import { EmptyState } from "@/components/tsi/empty-state";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { LINK_ALONE, LINK_INLINE, TextLink } from "@/components/tsi/text-link";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableEmpty, TableGroupRow, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Toggle } from "@/components/ui/toggle";
import { TimelineExport, type ExportRow } from "@/app/rfps/[rfp_id]/timeline/export-button";
import type { ActivityRow, AiWorkRow } from "@/lib/activity/activity-view";
import { ACTOR_KIND_LABEL, familyLabel } from "@/lib/activity/events";
import { cn } from "@/lib/utils";
import { dayInZone } from "@/lib/time/zone";
import { useZone } from "@/components/shell/zone";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";


// Days on the viewer's clock (D-164), so an evening event groups under the same day in every browser.
const dayKey = (iso: string, zone: string) => dayInZone(new Date(iso), zone);
function dayLabel(iso: string, zone: string): string {
  const key = dayKey(iso, zone);
  const now = new Date();
  if (key === dayInZone(now, zone)) return "Today";
  if (key === dayInZone(new Date(now.getTime() - 86_400_000), zone)) return "Yesterday";
  const sameYear = key.slice(0, 4) === dayInZone(now, zone).slice(0, 4);
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: sameYear ? undefined : "numeric", timeZone: zone });
}
const whenFull = (iso: string, zone: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "long", timeZone: zone });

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
  const zone = useZone();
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
        className="px-4 @xl:px-6"
        title="No activity yet"
        body="Every act on this RFP lands here, in order, and nothing is ever edited or removed. Load a package or record a decision to start the trail."
        action={<TextLink href={`/rfps/${rfpId}/package`}>Go to Files</TextLink>}
      />
    );
  }

  const cols = ai ? 9 : 5;
  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-3 px-4 pt-4 pb-3 @2xl:px-6">
        {/* Design audit (plain Tip list): the rule that makes the record worth trusting is said on the page, not on hover. */}
        <p className="text-table text-muted-foreground tabular-nums">
          <span className="text-foreground">
            {rows.length} {rows.length === 1 ? "event" : "events"}
          </span>{" "}
          · {runs} AI {runs === 1 ? "run" : "runs"} · {usd(spend)} spent · Nothing here is edited or removed
        </p>
        {work.length > 0 && <AiWork work={work} openRun={(id) => void setP({ ev: `run:${id}` })} openId={p.ev?.startsWith("run:") ? p.ev.slice(4) : null} />}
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
            <Input ref={findRef} value={p.q ?? ""} onChange={(e) => void setP({ q: e.target.value || null })} placeholder="Find" className="h-7 w-52 pl-7 @max-xl:w-36" />
          </label>
          {/* Rule 11: the key is named in the tooltip and the ? sheet, not on the control. */}
          <Tip text="Show AI run detail · A"><Toggle variant="outline" size="sm" pressed={ai} onPressedChange={(on) => void setP({ ai: on ? "1" : null })}>
            AI run detail
          </Toggle></Tip>
          <span className="ml-auto flex items-center gap-3">
            {filtered && <span className="text-meta text-muted-foreground tabular-nums">{shown.length} shown</span>}
            <TimelineExport rows={shown.map(toExport)} rfpId={rfpId} withAiRuns={ai} />
          </span>
        </div>
      </div>
      {/* Plain view fits its pane and drops Reason and Opens as it narrows (IX-47); AI run detail is
          the one wide view, widened on purpose, so it keeps every column and scrolls. */}
      <Table scroll="pane" fixed inset="page" frameClassName="border-t border-border" className={cn("tabular-nums", ai && "min-w-[1180px]")} aria-label="Workflow events">
        <TableHeader sticky>
          <TableRow>
            <TableHead className={cn("w-[104px]", !ai && "@max-2xl:w-[76px]")} aria-sort={asc ? "ascending" : "descending"}>
              <button type="button" onClick={() => void setP({ order: asc ? null : "asc" })} className="inline-flex items-center gap-1 rounded-xs outline-none hover:text-foreground focus-visible:focus-ring">
                Time {asc ? <ArrowUp aria-hidden className="size-3" /> : <ArrowDown aria-hidden className="size-3" />}
              </button>
            </TableHead>
            <TableHead className={cn("w-[180px]", !ai && "@max-2xl:w-11")}>
              <span className={cn(!ai && "@max-2xl:sr-only")}>Who</span>
            </TableHead>
            {/* A fixed table still sizes hidden columns, so Event takes the width Reason leaves. */}
            <TableHead className={cn("w-[300px]", !ai && "@max-4xl:w-auto")}>Event</TableHead>
            <TableHead hide={ai ? undefined : "4xl"} className="w-auto">
              Reason
            </TableHead>
            <TableHead hide={ai ? undefined : "2xl"} className={ai ? "w-[90px]" : "w-[100px]"}>
              Opens
            </TableHead>
            {ai && (
              <>
                <TableHead className="w-[130px]">Run</TableHead>
                <TableHead className="w-[160px]">Provider and model</TableHead>
                <TableHead numeric className="w-[80px]">
                  Tokens
                </TableHead>
                <TableHead numeric className="w-[90px]">
                  Cost
                </TableHead>
              </>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 && (
            <TableEmpty colSpan={cols}>
              No event matches these filters.{" "}
              <button type="button" className={LINK_INLINE} onClick={() => void setP({ actor_type: null, family: null, correlation_id: null, q: null })}>
                Clear filters
              </button>
            </TableEmpty>
          )}
          {shown.map((r, i) => {
            const on = r.sequence === cursor || p.ev === `event:${r.sequence}` || (!!r.run && p.ev === `run:${r.run.ai_run_id}`);
            const newDay = i === 0 || dayKey(shown[i - 1].event_at, zone) !== dayKey(r.event_at, zone);
            return (
              <Fragment key={r.sequence}>
                {newDay && (
                  <TableGroupRow colSpan={cols}>{dayLabel(r.event_at, zone)}</TableGroupRow>
                )}
                <TableRow data-row={r.sequence} selected={on} onOpen={() => open(r.sequence)}>
                  <Tip plain text={whenFull(r.event_at, zone)}><TableCell top className="whitespace-nowrap text-muted-foreground">
                    {timeOfDay(r.event_at, zone)}
                  </TableCell></Tip>
                  <TableCell top className="max-w-0">
                    {r.person ? (
                      <span className="flex min-w-0 items-center gap-2">
                        <Avatar name={r.person} size="sm" />
                        <span className={cn("truncate", !ai && "@max-2xl:sr-only")}>{r.via === "ask" ? `${r.person} via Ask` : r.person}</span>
                      </span>
                    ) : (
                      <Tip plain text={r.actor_id}>
                        <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
                          <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-track">
                            <Cpu className="size-3" />
                          </span>
                          <span className={cn("truncate", !ai && "@max-2xl:sr-only")}>{r.for_person ? `Agent for ${r.for_person}` : (ACTOR_KIND_LABEL[r.actor_type] ?? label(r.actor_type))}</span>
                        </span>
                      </Tip>
                    )}
                  </TableCell>
                  <TableCell top className="max-w-0">
                    {/* A real control in the row (audit C-09): Tab reaches it, Enter opens the event. */}
                    <button type="button" onClick={() => open(r.sequence)} title={r.event_type} className="block max-w-full truncate rounded-xs text-left outline-none hover:underline focus-visible:focus-ring">
                      {r.label}
                    </button>
                    {(r.previous_state || r.new_state) && (
                      <span className="block truncate text-meta text-muted-foreground">
                        {r.previous_state && r.new_state ? (
                          <>
                            {label(r.previous_state)} <span aria-hidden>→</span>
                            <span className="sr-only">to</span> {label(r.new_state)}
                          </>
                        ) : r.previous_state ? (
                          `Was ${label(r.previous_state).toLowerCase()}`
                        ) : (
                          `Now ${label(r.new_state).toLowerCase()}`
                        )}
                      </span>
                    )}
                    {/* A narrow pane drops the Reason column; the reason reads under the event instead. */}
                    {!ai && r.reason && <span className="mt-0.5 line-clamp-2 text-meta text-pretty text-muted-foreground @4xl:hidden">{r.reason}</span>}
                  </TableCell>
                  <TableCell top hide={ai ? undefined : "4xl"} className="max-w-0 text-muted-foreground">
                    {r.reason && (
                      <span className="line-clamp-2 text-pretty" title={r.reason}>
                        {r.reason}
                      </span>
                    )}
                  </TableCell>
                  <TableCell top hide={ai ? undefined : "2xl"}>
                    {r.home && (
                      <TextLink href={r.home.href}>{r.home.stage}</TextLink>
                    )}
                  </TableCell>
                  {ai && (
                    <>
                      <TableCell top className="max-w-0">
                        <button type="button" title="Show only this run (R)" onClick={() => void setP({ correlation_id: r.correlation_id })} className={cn(LINK_ALONE, "block max-w-full truncate font-mono text-meta")}>
                          {r.correlation_id}
                        </button>
                      </TableCell>
                      <TableCell top className="max-w-0">
                        {r.run && (
                          <Link href={`?ev=run:${r.run.ai_run_id}`} scroll={false} className="block truncate rounded-xs outline-none focus-visible:focus-ring">
                            <span className={LINK_ALONE}>{label(r.run.provider)}</span>
                            <span className="block truncate font-mono text-meta text-muted-foreground">{r.run.model_id}</span>
                          </Link>
                        )}
                      </TableCell>
                      <TableCell top numeric>
                        {r.run ? r.run.tokens.toLocaleString("en-US") : null}
                      </TableCell>
                      <TableCell top numeric>
                        {r.run ? r.run.cost_usd === null ? <span className="text-muted-foreground">Unpriced</span> : usd(r.run.cost_usd) : null}
                      </TableCell>
                    </>
                  )}
                </TableRow>
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * AI plan phase 2. What the AI did on this RFP, by kind of work: calls, failures, stand-in reads,
 * time and cost. A kind of work opens to its newest runs, and a run opens in the evidence panel.
 */
function AiWork({ work, openRun, openId }: { work: AiWorkRow[]; openRun: (id: string) => void; openId: string | null }) {
  const zone = useZone();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [shown, setShown] = useState(RUNS_SHOWN);
  const standIn = work.reduce((n, w) => n + w.stand_in, 0);
  const failed = work.reduce((n, w) => n + w.failed, 0);
  return (
    <details className="group text-table">
      <summary className="w-fit cursor-pointer rounded-xs text-muted-foreground outline-none select-none hover:text-foreground focus-visible:focus-ring">
        What the AI did
        {/* Change 17: a count of failed runs is neutral, with its icon in secondary text (rule 12: no verdict hue on a count). */}
        {failed > 0 && (
          <>
            {" · "}
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <CircleAlert aria-hidden className="size-3.5" />
              {failed} failed
            </span>
          </>
        )}
        {standIn > 0 && <span> · {standIn} read without the fact checker</span>}
      </summary>
      <Table frameClassName="mt-2 max-w-2xl" className="tabular-nums" aria-label="AI work on this RFP">
        <TableHeader>
          <TableRow>
            <TableHead>Work</TableHead>
            <TableHead numeric>Calls</TableHead>
            <TableHead numeric>Failed</TableHead>
            <TableHead numeric>Avg time</TableHead>
            <TableHead numeric>Cost</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {work.map((w) => {
            const open = openKey === w.key;
            return (
              <Fragment key={w.key}>
                <TableRow>
                  <TableCell>
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={`runs-${w.key}`}
                      onClick={() => {
                        setOpenKey(open ? null : w.key);
                        setShown(RUNS_SHOWN);
                      }}
                      className="inline-flex items-center gap-1 rounded-xs text-left outline-none hover:underline focus-visible:focus-ring"
                    >
                      <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--dur-1)", open && "rotate-90")} />
                      {w.name}
                    </button>
                    {w.stand_in > 0 && <span className="text-meta text-muted-foreground"> · {w.stand_in} by the stand-in model</span>}
                  </TableCell>
                  <TableCell numeric>{w.calls}</TableCell>
                  <TableCell numeric className={w.failed > 0 ? "font-semibold text-foreground" : "text-tertiary"}>
                    {w.failed}
                  </TableCell>
                  <TableCell numeric>{w.avg_seconds.toFixed(1)} s</TableCell>
                  <TableCell numeric>{usd(w.cost_usd, w.cost_usd > 0 && w.cost_usd < 0.1 ? 3 : 2)}</TableCell>
                </TableRow>
                {open && (
                  <TableRow id={`runs-${w.key}`}>
                    <TableCell colSpan={5} className="pb-2 pl-5">
                      <ul aria-label={`${w.name}: runs`} className="flex flex-col">
                        {w.runs.slice(0, shown).map((r) => {
                          const on = openId === r.ai_run_id;
                          return (
                            <li key={r.ai_run_id}>
                              <button
                                type="button"
                                onClick={() => openRun(r.ai_run_id)}
                                aria-current={on || undefined}
                                className={cn(
                                  "grid w-full grid-cols-[7.5rem_minmax(0,1fr)_auto_4.5rem] items-baseline gap-x-3 rounded-xs py-0.5 pr-1 text-left outline-none focus-visible:focus-ring",
                                  on ? "bg-surface-selected" : "hover:bg-surface-hover",
                                )}
                              >
                                <span className="text-muted-foreground">{monthDayTime(r.at, zone)}</span>
                                <span className="truncate">{r.on}</span>
                                {r.ok ? <span className="text-muted-foreground">{`${r.seconds.toFixed(1)} s`}</span> : <FormError inline quiet>Failed</FormError>}
                                <span className="text-right">{r.cost_usd === null ? <span className="text-muted-foreground">Unpriced</span> : usd(r.cost_usd, r.cost_usd > 0 && r.cost_usd < 0.1 ? 3 : 2)}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                      {w.runs.length > shown ? (
                        <button type="button" onClick={() => setShown(w.runs.length)} className={cn(LINK_ALONE, "mt-1 text-meta")}>
                          Show {w.runs.length - shown} more
                        </button>
                      ) : (
                        w.calls > w.runs.length && <p className="mt-1 text-meta text-muted-foreground">The newest {w.runs.length} of {w.calls}.</p>
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </details>
  );
}

const RUNS_SHOWN = 8;
