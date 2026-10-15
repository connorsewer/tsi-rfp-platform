import { timeOfDay } from "@/lib/format/date";
import Link from "next/link";
import { PageHeader } from "@/components/tsi/page-header";
import { SubNav } from "@/components/tsi/sub-nav";
import { StatePill } from "@/components/tsi/state-pill";
import { VerdictRollup } from "@/components/tsi/verdict-rollup";
import { ACT_GROUPS, PRIORITIES, PRIORITY_LABEL, type Act, type DoneAct } from "@/lib/today/acts";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/tsi/avatar";
import { ACT_ICON } from "./act-parts";
import { IconTile } from "@/components/tsi/icon-tile";
import { Card } from "@/components/tsi/card";
import { actHue } from "@/lib/design/identity";
import { shownZone } from "@/lib/time/request-zone";
import { Spinner } from "@/components/ui/spinner";
import { HideWhileHeld } from "@/components/shell/undo";

import { MINE, type TodayView } from "@/lib/today/queue";
import { Tip } from "@/components/tsi/tip";
import { FacetChips } from "./facet-chips";

export { MINE, type TodayView };

const VIEW_LABEL: Record<TodayView, string> = { needs: "Needs me", waiting: "Waiting", done: "Done today" };

/** `rfp` narrows the queue to one RFP, "library" to acts outside any RFP, or "mine" to the person's own. */
export function todayHref(view: TodayView, act?: string | null, rfp?: string | null) {
  const q = new URLSearchParams();
  if (view !== "needs") q.set("view", view);
  if (rfp && view !== "done") q.set("rfp", rfp);
  if (act) q.set("act", act);
  const s = q.toString();
  return s ? `/today?${s}` : "/today";
}

// D-206: a row leads with its kind of work's tile; rows inside a group card are split by the divider.
const ROW = "grid grid-cols-[26px_minmax(0,1fr)_auto] items-start gap-3 border-b border-divider px-3.5 py-2.5 outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2";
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
    <div className="px-4 pt-5 pb-3">
      <PageHeader
        title="Today"
        meta={dateLine}
        nav={<SubNav label="Show" items={(Object.keys(VIEW_LABEL) as TodayView[]).map((v) => ({ href: todayHref(v), label: VIEW_LABEL[v], count: counts[v], active: view === v }))} />}
      />
      {view !== "done" && (facets.length > 1 || !!mine) && (
        <FacetChips
          label={mine ? "Filter: mine or by RFP" : "Filter by RFP"}
          chips={chips.map((f) => ({ key: f.key, label: f.label, count: f.count, href: todayHref(view, null, f.key || null), on: (facet ?? "") === f.key }))}
        />
      )}
    </div>
  );
}

/** D-206: a queue group is a card with a header band, its count at the inline end. */
function GroupCard({ label, count, children }: { label: string; count: number; children: React.ReactNode }) {
  return (
    <Card id={`group-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} title={label} meta={count} className="mx-3 mb-3">
      <ul className="-mb-px">{children}</ul>
    </Card>
  );
}

/** DESIGN.md rule 3: overdue and the person's own is the one filled blue chip; overdue work that isn't theirs stays a 600-weight word. */
function OverdueChip() {
  return <span className="inline-flex h-5 items-center rounded-xs bg-blue-600 px-1.5 text-label-xs font-medium text-on-you-chip">Overdue</span>;
}

/**
 * A row's "SGI RFP 26-26 · submission milestone is due Oct 22" line, wrapped part by part on a
 * narrow pane. Each part carries its own leading dot; the box clips the dot of a part that starts
 * a line, so no line ends or starts with a stray "·". The dot hangs in the part's padding, so a
 * part whose own words wrap starts every line at the box's edge.
 */
function MetaLine({ text }: { text: string }) {
  return (
    <span className="mt-px block overflow-hidden text-meta leading-4 text-muted-foreground">
      <span className="-ml-3 flex flex-wrap">
        {text.split(" · ").map((part, i) => (
          <span key={i} className="min-w-0 pl-3 text-pretty before:-ml-3 before:inline-block before:w-3 before:text-center before:content-['·']">
            {part}
          </span>
        ))}
      </span>
    </span>
  );
}

/** `mine`: the row is in Needs me, so everything on it is the person's own (rule 3). */
export function QueueItem({ act, href, selected, mine = false }: { act: Act; href: string; selected: boolean; mine?: boolean }) {
  const Icon = ACT_ICON[act.kind];
  const waiting = act.group === "waiting";
  return (
    <li>
      <Link href={href} scroll={false} replace aria-current={selected ? "true" : undefined} tabIndex={selected ? 0 : -1} className={cn(ROW, selected && SELECTED)}>
        {waiting && act.waitingOn ? <Avatar name={act.waitingOn.name} size="md" decorative className="mt-0.5 ml-0.5" /> : <IconTile icon={Icon} hue={actHue(act.kind)} />}
        <span className="min-w-0">
          <span className={cn("block text-table font-medium", waiting ? "text-muted-foreground" : "text-foreground")}>{act.title}</span>
          <MetaLine text={act.objectLabel} />
        </span>
        <span className="flex flex-col items-end gap-1 text-meta whitespace-nowrap text-muted-foreground">
          {act.running ? (
            <span className="inline-flex items-center gap-1 text-activity">
              <Spinner className="size-3.5" />
              Running
            </span>
          ) : mine && act.dueText === "Overdue" ? (
            <Tip plain text={act.dueAt ? new Date(act.dueAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: shownZone() }) : undefined}><span><OverdueChip /></span></Tip>
          ) : (
            <Tip plain text={act.dueAt ? new Date(act.dueAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: shownZone() }) : undefined}><span className={cn(act.dueNow && "font-semibold text-foreground")}>
              {act.dueText}
            </span></Tip>
          )}
          {/* Verdicts only where something is wrong; a count of work is already in the title. */}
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
        <GroupCard key={g.key} label={g.label} count={g.acts.length}>
          {g.acts.map((a) => (
            <HideWhileHeld key={a.id} id={`act:${a.id}`}>
              <QueueItem act={a} href={todayHref(view, a.id, facet)} selected={a.id === selectedId} mine={view === "needs"} />
            </HideWhileHeld>
          ))}
        </GroupCard>
      ))}
    </>
  );
}

export function DoneQueue({ done, selectedId }: { done: DoneAct[]; selectedId: string | null }) {
  return (
    <GroupCard label="Recorded by you today" count={done.length}>
        {done.map((d) => (
          <li key={d.id}>
            <Link href={todayHref("done", d.id)} scroll={false} replace aria-current={d.id === selectedId ? "true" : undefined} className={cn(ROW, d.id === selectedId && SELECTED)}>
              <span aria-hidden className="size-[26px]" />
              <span className="min-w-0">
                <span className="block text-table font-medium text-foreground">{d.title}</span>
                <MetaLine text={d.objectLabel || "No RFP"} />
              </span>
              <span className="text-meta whitespace-nowrap text-muted-foreground tabular-nums">
                {timeOfDay(d.at)}
              </span>
            </Link>
          </li>
        ))}
    </GroupCard>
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
