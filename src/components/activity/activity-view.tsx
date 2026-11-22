"use client";

import { monthDayTime, timeOfDay, zoneWords } from "@/lib/format/date";
import { usd } from "@/lib/format/money";
import { ArrowDown, ArrowUp, ChevronRight, Cpu, History, X } from "lucide-react";
import Link from "@/components/ui/link";
import { parseAsString, useQueryStates } from "nuqs";
import { type ComponentProps, Fragment, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { useKeys } from "@/components/shell/keymap";
import { label } from "@/components/rfp/labels";
import { Avatar } from "@/components/tsi/avatar";
import { EmptyState } from "@/components/tsi/empty-state";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { LINK_ALONE, LINK_INLINE, TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableEmpty, TableGroupRow, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TimelineExport, type ExportRow } from "@/app/rfps/[rfp_id]/timeline/export-button";
import type { ActivityRow, AiWorkRow, ClearedNextStep } from "@/lib/activity/activity-view";
import { ClearedNextStepNote } from "./cleared-next-step";
import { ACTOR_KIND_LABEL, familyLabel } from "@/lib/activity/events";
import { FindField, ListToolbar } from "@/components/tsi/list-toolbar";
import { cn } from "@/lib/utils";
import { ROLE } from "@/lib/design/roles";
import { dayInZone } from "@/lib/time/zone";
import { useZone } from "@/components/shell/zone";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";
import { InfoTip } from "@/components/tsi/info-tip";
import { DAY_MS } from "@/lib/time/day";


const RECORD_RULE = "Nothing here is edited or removed";

// Days on the viewer's clock (D-164), so an evening event groups under the same day in every browser.
const dayKey = (iso: string, zone: string) => dayInZone(new Date(iso), zone);
function dayLabel(iso: string, zone: string): string {
  const key = dayKey(iso, zone);
  const now = new Date();
  if (key === dayInZone(now, zone)) return "Today";
  if (key === dayInZone(new Date(now.getTime() - DAY_MS), zone)) return "Yesterday";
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
export function ActivityView({
  rfpId,
  rows,
  runs,
  spend,
  work = [],
  cleared = null,
  putBack = null,
}: {
  rfpId: string;
  rows: ActivityRow[];
  runs: number;
  spend: number;
  work?: AiWorkRow[];
  /** D-481 step 5: a person's next step the RFP no longer shows, and the press that puts it back (null for a viewer who cannot). */
  cleared?: ClearedNextStep | null;
  putBack?: ComponentProps<typeof ClearedNextStepNote>["save"];
}) {
  const zone = useZone();
  const [p, setP] = useQueryStates(
    { actor_type: parseAsString, family: parseAsString, correlation_id: parseAsString, ai: parseAsString, q: parseAsString, order: parseAsString, ev: parseAsString },
    { history: "replace" },
  );
  const [cursor, setCursor] = useState<number | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const failed = work.reduce((n, w) => n + w.failed, 0);
  const standIn = work.reduce((n, w) => n + w.stand_in, 0);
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
      { keys: "j", moves: true, label: "Next event", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous event", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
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
        keys: "escape", moves: true,
        label: "Show every run",
        enabled: !!p.correlation_id && !p.ev,
        // Esc in the find box belongs to the box.
        run: (e) => (typingIn(e.target) ? false : void setP({ correlation_id: null })),
      },
      { keys: "a", moves: true, label: "Show or hide AI work", run: () => void setP({ ai: ai ? null : "1" }) },
      { keys: "/", moves: true, label: "Find", run: () => void findRef.current?.focus() },
    ],
    { group: "Timeline" },
  );

  if (rows.length === 0) {
    return (
      <EmptyState icon={History}
        variant="panel"
        className="px-4 @xl:px-7"
        title="No activity yet"
        body="Load the RFP's files or record a decision. Each act is then listed here, in order. Nothing here is ever edited or removed."
        action={<TextLink href={`/rfps/${rfpId}/package`}>Go to Files</TextLink>}
      />
    );
  }

  const cols = ai ? 9 : 5;
  const trust = `${standIn > 0 ? `${standIn} read without the fact checker. ` : ""}${RECORD_RULE}.`;
  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-3 px-4 pt-4 pb-3 @xl:px-7">
        {/* The rule that makes the record worth trusting is said on the page, not on hover; in a narrow pane, where the count
            line must stay one line (rule 16), it and the fact-checker note fold into an info tip at its end. */}
        <p className={cn(ROLE.count, "flex min-w-0 items-center gap-x-1")}>
          <span className="min-w-0">
            <span className="text-foreground">
              {rows.length} {rows.length === 1 ? "event" : "events"}
            </span>
            {filtered && <> · {shown.length} shown</>}{" "}
            ·{" "}
            {work.length > 0 ? (
              <button type="button" aria-expanded={aiOpen} aria-controls="ai-work" onClick={() => setAiOpen((v) => !v)} className={cn(LINK_INLINE, "inline")}>
                {runs} AI {runs === 1 ? "run" : "runs"}
              </button>
            ) : (
              <>
                {runs} AI {runs === 1 ? "run" : "runs"}
              </>
            )}{" "}
            · {usd(spend)} spent
            {failed > 0 && (
              <>
                {" · "}
                {/* X-8: a failed run is a count that differs, said in weight as the table says it; red is for an act that failed for you. */}
                <span className="font-semibold text-foreground">{failed} failed</span>
              </>
            )}
            <span className="@max-2xl:hidden">
              {standIn > 0 && ` · ${standIn} read without the fact checker`} · {RECORD_RULE}
            </span>
          </span>
          <InfoTip label="About this record" text={trust} side="bottom" className="hidden @max-2xl:grid" contentClassName="max-w-[min(24rem,calc(100vw-2rem))] text-meta" />
        </p>
        {cleared && <ClearedNextStepNote cleared={cleared} save={putBack} />}
        {aiOpen && work.length > 0 && <AiWork work={work} openRun={(id) => void setP({ ev: `run:${id}` })} openId={p.ev?.startsWith("run:") ? p.ev.slice(4) : null} />}
        {/* Rule 16: the one list toolbar. A view switch is a facet-menu item, never a bordered toggle. */}
        <ListToolbar
          filters={
            <>
              <FacetMenu name="Actor" value={p.actor_type} options={actorKinds} onChange={(v) => void setP({ actor_type: v })} labelFor={(v) => ACTOR_KIND_LABEL[v] ?? label(v)} />
              <FacetMenu name="Event" value={p.family} options={families} onChange={(v) => void setP({ family: v })} labelFor={familyLabel} />
              {/* Rule 11: the key is named in the tooltip and the ? sheet, not on the control. */}
              <FacetMenu name="Show" value={ai ? "ai" : null} options={["ai"]} labelFor={() => "AI run detail"} anyLabel="Events only" tip="AI run detail · A" onChange={(v) => void setP({ ai: v ? "1" : null })} />
              {p.correlation_id && (
                <span className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm border border-border-strong bg-surface-selected pr-1 pl-2 text-table">
                  One run <span className="font-mono text-meta text-muted-foreground">{p.correlation_id.length > 14 ? `${p.correlation_id.slice(0, 14)}…` : p.correlation_id}</span>
                  <button type="button" aria-label="Clear the run filter" onClick={() => void setP({ correlation_id: null })} className="relative grid size-5 place-items-center rounded-xs outline-none after:absolute after:-inset-1.5 hover:bg-surface-hover focus-visible:focus-ring">
                    <X aria-hidden className="size-3.5" />
                  </button>
                </span>
              )}
            </>
          }
          find={<FindField ref={findRef} value={p.q ?? ""} onChange={(q) => void setP({ q })} label="Find an event" />}
          acts={
<TimelineExport rows={shown.map(toExport)} rfpId={rfpId} withAiRuns={ai} />
          }
        />
      </div>
      {/* Plain view fits its pane and drops Reason and Opens as it narrows; AI run detail is
          the one wide view, widened on purpose, so it keeps every column and scrolls. */}
      <Table scroll="pane" fixed inset="page" frameClassName="border-t border-border" className={cn("tabular-nums", ai && "min-w-[1180px]")} aria-label="Workflow events">
        <TableHeader sticky>
          <TableRow>
            <TableHead className={cn("w-[104px]", !ai && "@max-2xl:w-[100px]")} aria-sort={asc ? "ascending" : "descending"}>
              <button type="button" onClick={() => void setP({ order: asc ? null : "asc" })} className="inline-flex items-center gap-1 rounded-xs outline-none hover:text-foreground focus-visible:focus-ring">
                {/* D-359 (E-31): the rows' times are on this clock, said once here rather than on every row. */}
                {zoneWords(zone)} {asc ? <ArrowUp aria-hidden className="size-3" /> : <ArrowDown aria-hidden className="size-3" />}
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
                      <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
                        <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-track">
                          <Cpu className="size-3" />
                        </span>
                        <span className={cn("truncate", !ai && "@max-2xl:sr-only")}>{r.for_person ? `Agent for ${r.for_person}` : (ACTOR_KIND_LABEL[r.actor_type] ?? label(r.actor_type))}</span>
                      </span>
                    )}
                  </TableCell>
                  <TableCell top className="max-w-0">
                    {/* A real control in the row: Tab reaches it, Enter opens the event. */}
                    <button type="button" onClick={() => open(r.sequence)} title={r.label} className="block max-w-full truncate rounded-xs text-left outline-none hover:underline focus-visible:focus-ring">
                      {r.label}
                    </button>
                    {r.sub && <span className="block truncate text-meta text-muted-foreground">{r.sub}</span>}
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
                    {/* A narrow pane drops the Reason column; the reason reads under the event instead, in full. */}
                    {!ai && r.reason && <span className="mt-0.5 block text-meta text-pretty text-muted-foreground @4xl:hidden">{r.reason}</span>}
                    {/* Below 42rem Who shows only the avatar and Opens drops: the name and where it opens read here (rule 19, names never initials). */}
                    {!ai && (
                      <span className="mt-0.5 block text-meta text-muted-foreground @2xl:hidden">
                        {r.person ? (r.via === "ask" ? `${r.person} via Ask` : r.person) : r.for_person ? `Agent for ${r.for_person}` : (ACTOR_KIND_LABEL[r.actor_type] ?? label(r.actor_type))}
                        {r.home && (
                          <>
                            {" · "}
                            {/* Right under the event's own button, so its press area stays drawn size. */}
                            <TextLink href={r.home.href} className="pointer-coarse:after:hidden">{r.home.stage}</TextLink>
                          </>
                        )}
                      </span>
                    )}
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
 * What the AI did on this RFP, by kind of work: calls, failures, stand-in reads,
 * time and cost. A kind of work opens to its newest runs, and a run opens in the evidence panel.
 */
function AiWork({ work, openRun, openId }: { work: AiWorkRow[]; openRun: (id: string) => void; openId: string | null }) {
  const zone = useZone();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [shown, setShown] = useState(RUNS_SHOWN);
  return (
    <div id="ai-work" className="text-table">
      <Table frameClassName="max-w-2xl" className="tabular-nums" aria-label="AI work on this RFP">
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
    </div>
  );
}

const RUNS_SHOWN = 8;
