import { timeOfDay } from "@/lib/format/date";
import Link from "next/link";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { PageHeader } from "@/components/tsi/page-header";
import { SubNav } from "@/components/tsi/sub-nav";
import { StatePill } from "@/components/tsi/state-pill";
import { VerdictRollup } from "@/components/tsi/verdict-rollup";
import { ACT_GROUPS, PRIORITIES, PRIORITY_LABEL, type Act, type DoneAct } from "@/lib/today/acts";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/tsi/avatar";
import { ACT_ICON } from "./act-parts";
import { shownZone } from "@/lib/time/request-zone";
import { Spinner } from "@/components/ui/spinner";
import { HideWhileHeld } from "@/components/shell/undo";

export type TodayView = "needs" | "waiting" | "done";

export const VIEW_LABEL: Record<TodayView, string> = { needs: "Needs me", waiting: "Waiting", done: "Done today" };

/** The facet that keeps only the person's own acts (audit T-06, D-089). */
export const MINE = "mine";

/** `rfp` narrows the queue to one RFP, "library" to acts outside any RFP, or "mine" to the person's own (audit T-06). */
export function todayHref(view: TodayView, act?: string | null, rfp?: string | null) {
  const q = new URLSearchParams();
  if (view !== "needs") q.set("view", view);
  if (rfp && view !== "done") q.set("rfp", rfp);
  if (act) q.set("act", act);
  const s = q.toString();
  return s ? `/today?${s}` : "/today";
}

const ROW = "grid grid-cols-[18px_minmax(0,1fr)_auto] gap-2.5 border-b border-border px-4 py-2.5 outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2";
const SELECTED = "row-selected hover:bg-surface-selected";

export interface Facet {
  key: string;
  label: string;
  count: number;
}

export function QueueHead({ dateLine, view, counts, facets, facet, mine }: { dateLine: string; view: TodayView; counts: Record<TodayView, number>; facets: Facet[]; facet: string | null; mine?: number | null }) {
  const all = { key: "", label: "All", count: facets.reduce((n, f) => n + f.count, 0) };
  const chips = [all, ...(mine ? [{ key: MINE, label: "Mine", count: mine }] : []), ...facets];
  return (
    <div className="border-b border-border px-4 pt-4 pb-3">
      <PageHeader
        title="Today"
        meta={dateLine}
        nav={<SubNav label="Show" items={(Object.keys(VIEW_LABEL) as TodayView[]).map((v) => ({ href: todayHref(v), label: VIEW_LABEL[v], count: counts[v], active: view === v }))} />}
      />
      {view !== "done" && (facets.length > 1 || !!mine) && (
        // Audit SH-05: the chips wrap, so no RFP hides past the edge.
        <nav aria-label={mine ? "Filter: mine or by RFP" : "Filter by RFP"} className="mt-2 flex flex-wrap gap-1">
          {chips.map((f) => {
            const on = (facet ?? "") === f.key;
            return (
              <Link
                key={f.key || "all"}
                href={todayHref(view, null, f.key || null)}
                scroll={false}
                replace
                aria-current={on ? "page" : undefined}
                className={cn(
                  "inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-meta whitespace-nowrap outline-none transition-colors duration-(--dur-1) ease-out-ui focus-visible:focus-ring",
                  on ? "border-border-strong bg-surface font-medium text-foreground" : "border-border text-muted-foreground hover:border-border-strong hover:text-foreground",
                )}
              >
                <span className="truncate">{f.label}</span>
                <span className="font-normal text-tertiary tabular-nums">{f.count}</span>
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}

function GroupHeading({ label, count }: { label: string; count: number }) {
  return (
    <h2 className="flex items-center gap-1.5 px-4 pt-3.5 pb-1.5 text-meta font-semibold text-muted-foreground">
      {label}
      <span className="font-normal text-tertiary tabular-nums">{count}</span>
    </h2>
  );
}

export function QueueItem({ act, href, selected }: { act: Act; href: string; selected: boolean }) {
  const Icon = ACT_ICON[act.kind];
  const waiting = act.group === "waiting";
  return (
    <li>
      <Link href={href} scroll={false} replace aria-current={selected ? "true" : undefined} tabIndex={selected ? 0 : -1} className={cn(ROW, selected && SELECTED)}>
        {waiting && act.waitingOn ? <Avatar name={act.waitingOn.name} size="xs" decorative className="mt-px" /> : <Icon aria-hidden className="mt-0.5 size-4 text-muted-foreground" />}
        <span className="min-w-0">
          <span className={cn("block text-table", waiting ? "text-muted-foreground" : "text-foreground")}>{act.title}</span>
          <span className="mt-px block truncate text-meta leading-4 text-muted-foreground" title={act.objectLabel}>
            {act.objectLabel}
          </span>
        </span>
        <span className="flex flex-col items-end gap-1 text-meta whitespace-nowrap text-muted-foreground">
          {act.running ? (
            <span className="inline-flex items-center gap-1 text-activity">
              <Spinner className="size-3.5" />
              Running
            </span>
          ) : (
            <span className={cn(act.dueNow && "font-semibold text-foreground")} title={act.dueAt ? new Date(act.dueAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: shownZone() }) : undefined}>
              {act.dueText}
            </span>
          )}
          {/* Verdicts only where something is wrong; a count of work is already in the title (design audit UI-02). */}
          {act.counts && (act.counts.blocked || act.counts.contradicts) ? <VerdictRollup blocked={act.counts.blocked} contradicts={act.counts.contradicts} /> : null}
          {waiting && act.waitingOn && <StatePill>{act.waitingOn.status}</StatePill>}
        </span>
      </Link>
    </li>
  );
}

export function ActQueue({ acts, view, selectedId, facet }: { acts: Act[]; view: TodayView; selectedId: string | null; facet: string | null }) {
  const groups = ACT_GROUPS.map((g) => ({ ...g, acts: acts.filter((a) => a.group === g.key) })).filter((g) => g.acts.length > 0);
  return (
    <>
      {groups.map((g) => (
        <section key={g.key} aria-label={g.label}>
          <GroupHeading label={g.label} count={g.acts.length} />
          <ul>
            {g.acts.map((a) => (
              <HideWhileHeld key={a.id} id={`act:${a.id}`}>
                <QueueItem act={a} href={todayHref(view, a.id, facet)} selected={a.id === selectedId} />
              </HideWhileHeld>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

export function DoneQueue({ done, selectedId }: { done: DoneAct[]; selectedId: string | null }) {
  return (
    <section aria-label="Done today">
      <GroupHeading label="Recorded by you today" count={done.length} />
      <ul>
        {done.map((d) => (
          <li key={d.id}>
            <Link href={todayHref("done", d.id)} scroll={false} replace aria-current={d.id === selectedId ? "true" : undefined} className={cn(ROW, d.id === selectedId && SELECTED)}>
              <span aria-hidden className="mt-0.5 size-4" />
              <span className="min-w-0">
                <span className="block text-table text-foreground">{d.title}</span>
                <span className="mt-px block truncate text-meta leading-4 text-muted-foreground">{d.objectLabel || "No RFP"}</span>
              </span>
              <span className="text-meta whitespace-nowrap text-muted-foreground tabular-nums">
                {timeOfDay(d.at)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The order rule, printed where the queue is (the `?` dialog belongs to the shell). */
export function OrderRule() {
  const groups = ACT_GROUPS.map((g) => g.label.toLowerCase()) as string[];
  return (
    <details className="group px-4 pt-4 pb-5 text-meta text-muted-foreground">
      <summary className="cursor-default list-none rounded-xs hover:text-foreground focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
        How this is ordered
      </summary>
      <p className="mt-2 text-pretty">
        Groups: {groups.slice(0, -1).join(", ")} and {groups.at(-1)}. RFP work with no date of its own is due by the RFP&rsquo;s next milestone; library upkeep is a weekly batch in anytime and never outranks RFP work. Inside a group, the earliest due date comes first; acts due at the same time follow the priority order: {PRIORITIES.map((p) => PRIORITY_LABEL[p]).join(", ")}. There&rsquo;s no hidden score.
      </p>
    </details>
  );
}

export function KeyHints() {
  return (
    <div className="hidden shrink-0 flex-wrap gap-3 border-t border-border px-4 py-2 text-meta text-muted-foreground @3xl/today:flex">
      <span className="inline-flex items-center gap-1">
        <KbdHint announce>J</KbdHint>
        <KbdHint announce>K</KbdHint> move
      </span>
      {/* A5-29: each hint says what its key does. ↵ goes to the form; O opens the act in its stage. */}
      <span className="inline-flex items-center gap-1">
        <KbdHint announce>↵</KbdHint> form
      </span>
      <span className="inline-flex items-center gap-1">
        <KbdHint announce>⌘↵</KbdHint> record
      </span>
      <span className="inline-flex items-center gap-1">
        <KbdHint announce>O</KbdHint> open
      </span>
      <span className="inline-flex items-center gap-1">
        <KbdHint announce>?</KbdHint> all keys
      </span>
    </div>
  );
}
