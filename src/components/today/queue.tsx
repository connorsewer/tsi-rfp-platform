import { timeOfDay } from "@/lib/format/date";
import { PageHeader } from "@/components/tsi/page-header";
import { SubNav } from "@/components/tsi/sub-nav";
import { StatePill } from "@/components/tsi/state-pill";
import { VerdictRollup } from "@/components/tsi/verdict-rollup";
import { ACT_GROUPS, PRIORITIES, PRIORITY_LABEL, type Act, type DoneAct } from "@/lib/today/acts";
import { cn } from "@/lib/utils";
import { LINK_ALONE } from "@/components/tsi/text-link";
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
import { QueueRow } from "@/components/tsi/workbench";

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

export interface Facet {
  key: string;
  label: string;
  count: number;
}

export function QueueHead({ dateLine, view, counts, facets, facet, mine }: { dateLine: string; view: TodayView; counts: Record<TodayView, number>; facets: Facet[]; facet: string | null; mine?: number | null }) {
  const all = { key: "", label: "All", count: facets.reduce((n, f) => n + f.count, 0) };
  const chips = [all, ...(mine ? [{ key: MINE, label: "Mine", count: mine }] : []), ...facets];
  return (
    <div className="px-(--gutter) pt-5 pb-3">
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
    <Card id={`group-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} title={label} meta={count} className="mx-(--gutter) mb-3 [--row-x:1rem]">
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
/** `full`: the RFP's whole name, for the tooltip when the line leads with its cut short name. */
function MetaLine({ text, full }: { text: string; full?: string | null }) {
  return (
    <span className="block overflow-hidden">
      <span className="-ml-3 flex flex-wrap">
        {text.split(" · ").map((part, i) => (
          <Tip key={i} plain text={i === 0 && full && part.endsWith("…") && full.startsWith(part.slice(0, -1).trimEnd()) ? full : undefined}>
            <span className="min-w-0 pl-3 text-pretty before:-ml-3 before:inline-block before:w-3 before:text-center before:content-['·']">{part}</span>
          </Tip>
        ))}
      </span>
    </span>
  );
}

/** `mine`: the row is in Needs me, so everything on it is the person's own (rule 3). */
export function QueueItem({ act, href, selected, mine = false, picked = true }: { act: Act; href: string; selected: boolean; mine?: boolean; /** False when the first act is open only because nothing was picked: a pane too narrow to show it beside the list lights no row. */ picked?: boolean }) {
  const Icon = ACT_ICON[act.kind];
  const waiting = act.group === "waiting";
  const dueTip = act.dueAt ? new Date(act.dueAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: shownZone() }) : undefined;
  // Rule 7: the Overdue group says it once in its header. The chip marks only overdue work met outside that group.
  const chip = mine && act.dueText === "Overdue" && act.group !== "overdue";
  return (
    <li>
      <QueueRow
        href={href}
        replace
        selected={selected}
        className={selected && !picked ? UNPICKED : undefined}
        tabIndex={selected ? 0 : -1}
        tile={waiting && act.waitingOn ? <Avatar name={act.waitingOn.name} size="md" decorative className="mt-0.5 ml-0.5" /> : <IconTile icon={Icon} hue={actHue(act.kind)} />}
        title={act.title}
        titleClassName=""
        muted={waiting}
        meta={<MetaLine text={act.objectLabel} full={act.rfpName} />}
        trailing={
          <>
            {act.running ? (
              <span className="inline-flex items-center gap-1 text-activity">
                <Spinner className="size-3.5" />
                Running
              </span>
            ) : chip ? (
              <Tip plain text={dueTip}><span><OverdueChip /></span></Tip>
            ) : act.group === "overdue" && act.dueText === "Overdue" ? null : (
              <Tip plain text={dueTip}><span className={cn(act.dueNow && "font-semibold text-foreground")}>
                {act.dueText}
              </span></Tip>
            )}
            {/* Verdicts only where something is wrong; a count of work is already in the title. */}
            {act.counts && (act.counts.blocked || act.counts.contradicts) ? <VerdictRollup blocked={act.counts.blocked} contradicts={act.counts.contradicts} /> : null}
            {waiting && act.waitingOn?.status && <StatePill>{act.waitingOn.status}</StatePill>}
          </>
        }
      />
    </li>
  );
}

/** The first act's row, lit only where its act shows beside the list. */
const UNPICKED = "@max-3xl/bench:bg-transparent! @max-3xl/bench:shadow-none! @max-3xl/bench:hover:bg-surface-hover!";

export function ActQueue({ acts, view, selectedId, facet, picked = true }: { acts: Act[]; view: TodayView; selectedId: string | null; facet: string | null; picked?: boolean }) {
  const groups = ACT_GROUPS.map((g) => ({ ...g, acts: acts.filter((a) => a.group === g.key) })).filter((g) => g.acts.length > 0);
  return (
    <>
      {groups.map((g) => (
        <GroupCard key={g.key} label={g.label} count={g.acts.length}>
          {g.acts.map((a) => (
            <HideWhileHeld key={a.id} id={`act:${a.id}`}>
              <QueueItem act={a} href={todayHref(view, a.id, facet)} selected={a.id === selectedId} mine={view === "needs"} picked={picked} />
            </HideWhileHeld>
          ))}
        </GroupCard>
      ))}
    </>
  );
}

export function DoneQueue({ done, selectedId, picked = true }: { done: DoneAct[]; selectedId: string | null; picked?: boolean }) {
  return (
    <GroupCard label="Recorded by you today" count={done.length}>
        {done.map((d) => (
          <li key={d.id}>
            <QueueRow
              href={todayHref("done", d.id)}
              replace
              selected={d.id === selectedId}
              className={d.id === selectedId && !picked ? UNPICKED : undefined}
              tile={<span aria-hidden className="size-[26px]" />}
              title={d.title}
              titleClassName=""
              meta={<MetaLine text={d.objectLabel || "No RFP"} />}
              trailing={<span className="tabular-nums">{timeOfDay(d.at)}</span>}
            />
          </li>
        ))}
    </GroupCard>
  );
}

/** The order rule, printed where the queue is (the `?` dialog belongs to the shell). */
export function OrderRule() {
  const groups = ACT_GROUPS.map((g) => g.label.toLowerCase()) as string[];
  return (
    <details className="group px-(--gutter) pt-4 pb-5 text-meta">
      {/* A text act is drawn in link blue, never in label grey (P-23). */}
      <summary className={cn(LINK_ALONE, "w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>
        How this is ordered
      </summary>
      <p className="mt-2 text-pretty text-muted-foreground">
        Groups: {groups.slice(0, -1).join(", ")} and {groups.at(-1)}. RFP work with no date of its own is due by the RFP&rsquo;s next milestone. Library work is grouped once a week under Anytime, and it always comes after RFP work. Inside a group, the earliest due date comes first. Acts due at the same time follow this order: {PRIORITIES.map((p) => PRIORITY_LABEL[p]).join(", ")}. There&rsquo;s no hidden score.
      </p>
    </details>
  );
}
