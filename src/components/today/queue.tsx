import Link from "next/link";
import { LoaderCircle } from "lucide-react";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { StatePill } from "@/components/tsi/state-pill";
import { VerdictRollup } from "@/components/tsi/verdict-rollup";
import { ACT_GROUPS, PRIORITIES, PRIORITY_LABEL, type Act, type DoneAct } from "@/lib/today/acts";
import { cn } from "@/lib/utils";
import { ACT_ICON, Avatar } from "./act-parts";

export type TodayView = "needs" | "waiting" | "done";

export const VIEW_LABEL: Record<TodayView, string> = { needs: "Needs me", waiting: "Waiting", done: "Done today" };

/** `rfp` narrows the queue to one RFP, or "library" to acts outside any RFP (audit T-06). */
export function todayHref(view: TodayView, act?: string | null, rfp?: string | null) {
  const q = new URLSearchParams();
  if (view !== "needs") q.set("view", view);
  if (rfp && view !== "done") q.set("rfp", rfp);
  if (act) q.set("act", act);
  const s = q.toString();
  return s ? `/today?${s}` : "/today";
}

const ROW = "grid grid-cols-[18px_minmax(0,1fr)_auto] gap-2.5 border-b border-border px-4 py-[9px] outline-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus";
const SELECTED = "bg-surface-selected shadow-[inset_2px_0_0_var(--activity)] hover:bg-surface-selected";

export interface Facet {
  key: string;
  label: string;
  count: number;
}

export function QueueHead({ dateLine, view, counts, facets, facet }: { dateLine: string; view: TodayView; counts: Record<TodayView, number>; facets: Facet[]; facet: string | null }) {
  return (
    <div className="border-b border-border px-4 pt-4 pb-3">
      <h1 className="text-lg leading-6 font-semibold">Today</h1>
      <p className="mt-0.5 mb-3 text-[13px] text-muted-foreground">{dateLine}</p>
      <nav aria-label="Show" className="inline-flex gap-0.5 rounded-sm bg-gray-100 p-0.5">
        {(Object.keys(VIEW_LABEL) as TodayView[]).map((v) => (
          <Link
            key={v}
            href={todayHref(v)}
            scroll={false}
            replace
            aria-current={view === v ? "page" : undefined}
            className={cn(
              "inline-flex h-6 items-center gap-1.5 rounded-[4px] px-2 text-xs font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-focus",
              view === v ? "bg-surface text-foreground shadow-raised" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {VIEW_LABEL[v]}
            <span className="font-normal text-tertiary tabular-nums">{counts[v]}</span>
          </Link>
        ))}
      </nav>
      {view !== "done" && facets.length > 1 && (
        <nav aria-label="Filter by RFP" className="mt-2 flex flex-wrap gap-1">
          {[{ key: "", label: "All", count: facets.reduce((n, f) => n + f.count, 0) }, ...facets].map((f) => {
            const on = (facet ?? "") === f.key;
            return (
              <Link
                key={f.key || "all"}
                href={todayHref(view, null, f.key || null)}
                scroll={false}
                replace
                aria-current={on ? "page" : undefined}
                className={cn(
                  "inline-flex h-6 max-w-[16ch] items-center gap-1 rounded-full border px-2 text-xs focus-visible:outline-2 focus-visible:outline-focus",
                  on ? "border-border-strong bg-surface font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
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
    <h2 className="flex items-center gap-1.5 px-4 pt-3.5 pb-1.5 text-xs font-medium text-muted-foreground">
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
      <Link href={href} scroll={false} replace aria-current={selected ? "true" : undefined} className={cn(ROW, selected && SELECTED)}>
        {waiting && act.waitingOn ? <Avatar name={act.waitingOn.name} size="sm" className="mt-px" /> : <Icon aria-hidden className="mt-0.5 size-4 text-muted-foreground" />}
        <span className="min-w-0">
          <span className={cn("block text-[13px] leading-[18px]", waiting ? "text-muted-foreground" : "font-medium text-foreground")}>{act.title}</span>
          <span className="mt-px block truncate text-xs leading-4 text-muted-foreground" title={act.objectLabel}>
            {act.objectLabel}
          </span>
        </span>
        <span className="flex flex-col items-end gap-1 text-xs whitespace-nowrap text-muted-foreground">
          {act.running ? (
            <span className="inline-flex items-center gap-1 text-activity">
              <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
              Running
            </span>
          ) : (
            <span className={cn(act.dueNow && "font-semibold text-foreground")} title={act.dueAt ? new Date(act.dueAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : undefined}>
              {act.dueText}
            </span>
          )}
          {act.counts && <VerdictRollup {...act.counts} />}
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
              <QueueItem key={a.id} act={a} href={todayHref(view, a.id, facet)} selected={a.id === selectedId} />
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
                <span className="block text-[13px] leading-[18px] text-foreground">{d.title}</span>
                <span className="mt-px block truncate text-xs leading-4 text-muted-foreground">{d.objectLabel || "No RFP"}</span>
              </span>
              <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {new Date(d.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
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
    <details className="group px-4 pt-4 pb-5 text-xs text-muted-foreground">
      <summary className="cursor-default list-none rounded-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus [&::-webkit-details-marker]:hidden">
        How this is ordered
      </summary>
      <p className="mt-2 text-pretty">
        Groups: {groups.slice(0, -1).join(", ")} and {groups.at(-1)}. Overdue acts sit in due today. RFP work with no date of its own is due by the RFP&rsquo;s next milestone; library upkeep is a weekly batch in anytime and never outranks RFP work. Inside a group, the earliest due date comes first; acts due at the same time follow the priority order: {PRIORITIES.map((p) => PRIORITY_LABEL[p]).join(", ")}. There&rsquo;s no hidden score.
      </p>
    </details>
  );
}

export function KeyHints() {
  return (
    <div className="hidden shrink-0 flex-wrap gap-3 border-t border-border px-4 py-2 text-xs text-muted-foreground lg:flex">
      <span className="inline-flex items-center gap-1">
        <KbdHint>J</KbdHint>
        <KbdHint>K</KbdHint> move
      </span>
      <span className="inline-flex items-center gap-1">
        <KbdHint>↵</KbdHint> open
      </span>
      <span className="inline-flex items-center gap-1">
        <KbdHint>⌘↵</KbdHint> record
      </span>
      <span className="inline-flex items-center gap-1">
        <KbdHint>?</KbdHint> all keys
      </span>
    </div>
  );
}
