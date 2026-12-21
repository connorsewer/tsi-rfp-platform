"use client";

import { Check, History, LayoutDashboard } from "lucide-react";
import Link from "@/components/ui/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { fadeMask, useTabStrip } from "./use-tab-strip";
import { SubNav } from "@/components/tsi/sub-nav";
import { cn } from "@/lib/utils";
import { ACTIVITY_PATH, currentStage, locate, OVERVIEW_PATH, START_PATH, shownStageIndex, shownStages, stageProgress, type StageFacts, type StageKey } from "./stages";
import { useTeamFeatures } from "@/components/policy/policy-provider";
import { OpenCount } from "./open-work-chip";
import { Tip } from "@/components/tsi/tip";

export interface SubCounts {
  answers: number;
  sme: number;
  registry: number;
  requirements: number;
  /** Fields extraction couldn't find; the Fields segment reads "11 missing" (package.md). */
  fieldsMissing: number;
}

const SUB_COUNT: Record<string, keyof SubCounts> = {
  drafting: "answers",
  review: "sme",
  "drafting/registry": "registry",
  requirements: "requirements",
  extraction: "fieldsMissing",
};

const TAB =
  "flex h-10 pointer-coarse:h-11 pointer-coarse:min-w-11 shrink-0 snap-start items-center justify-center gap-1 border-b-2 px-2 text-control font-medium whitespace-nowrap transition-colors duration-(--dur-1) outline-none focus-visible:focus-ring focus-visible:-outline-offset-2";

/**
 * Nikki's stages in order as a numbered stepper (D-206): an ink check on the stages that are done, a
 * blue numbered disc on the one the RFP is in, the stage on screen underlined, and the stage's views on the
 * right. The Overview sits apart at the start and Activity at the end (D-193): each is a reading of
 * the record, not a step, so neither carries a check, a dot or a count. Writer view W1: a stage the
 * writer's lens reads as background (lensFor: Triage and Plan once drafting starts) folds to its
 * marker, named in its title, still one click away; on screen it opens out again.
 *
 * D-198 (DESIGN.md rule 4): the bar never clips a label. It folds only as far as its pane needs, in
 * steps: first Overview and Activity to their icons, then the stages' counts, then the
 * stages' labels. The stage on screen and the stage the RFP is in always keep theirs. Where even
 * that won't fit (a phone), the bar scrolls, the stage on screen is scrolled into view and an edge
 * fade shows while anything is still out of view.
 */
/** Fold steps, least first: 1 readings to icons, 2 stage counts, 3 stage labels. */
const MAX_FOLD = 3;
export function StageBar({ rfpId, facts, counts, status, background = [], has = {}, open }: { rfpId: string; facts: StageFacts; counts: SubCounts; status?: React.ReactNode; background?: readonly string[]; /** Views most RFPs don't have (`SubView.only`), shown while the RFP has them. */ has?: { matrix?: boolean }; /** D-481 step 3: open-work lines done on each stage, the lines the header's chip lists. */ open?: Partial<Record<StageKey, number>> }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const rest = pathname.split("/").slice(3).filter(Boolean);
  const team = useTeamFeatures();
  const { stage: active, sub: activeSub } = locate(rest, search, team);
  const stages = shownStages(team);
  const progress = stages.map((s) => stageProgress(s.key, facts, team));
  // The dot sits on the stage the lifecycle says, the one the RFPs list and Today name too.
  const here = shownStageIndex(stages, currentStage(facts));
  const onActivity = rest[0] === ACTIVITY_PATH;
  // D-650 (E-57): Start sits apart from the stages, as part of the Overview, so it lights the Overview tab.
  const onOverview = rest[0] === OVERVIEW_PATH || rest[0] === START_PATH;
  // How far the bar is folded, for this page: a new page starts unfolded and measures again,
  // before paint, because the stage on screen keeps its label and changes the width.
  const [fold, setFold] = useState({ level: 0, path: pathname });
  const level = fold.path === pathname ? fold.level : 0;
  const readingsFolded = level >= 1;
  // On a phone the tabs scroll sideways; the stage on screen is scrolled into view, and one underline slides to it.
  const { navRef, line, fade } = useTabStrip(`${pathname}#${level}`, `${pathname}?${search}#${level}`);
  // Rule 4: each fold step's width is measured as it shows; the bar folds one step while it won't fit
  // its pane, and opens out a step once the step before it would fit again.
  const widths = useRef<{ path: string; at: number[] }>({ path: pathname, at: [] });
  const [ownLine, setOwnLine] = useState(false);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const row = nav?.parentElement;
    if (!nav || !row) return;
    const check = () => {
      const rs = getComputedStyle(row);
      const ns = getComputedStyle(nav);
      // The pane the nav may fill: the row's content box, plus the nav's own negative margins on a phone.
      const room = row.clientWidth - parseFloat(rs.paddingLeft) - parseFloat(rs.paddingRight) - parseFloat(ns.marginLeft) - parseFloat(ns.marginRight);
      if (widths.current.path !== pathname) widths.current = { path: pathname, at: [] };
      const at = widths.current.at;
      at[level] = nav.scrollWidth;
      if (at[level] > room + 1 && level < MAX_FOLD) setFold({ level: level + 1, path: pathname });
      else if (level > 0 && at[level - 1] !== undefined && at[level - 1] <= room) setFold({ level: level - 1, path: pathname });
      // The working line keeps its slot beside the stages while both fit (its 256 px minimum and the row's gap);
      // where they don't, it takes its own line under them, left-aligned as on a phone, never squeezed in at the edge.
      setOwnLine(nav.scrollWidth + parseFloat(rs.columnGap || "0") + 256 > room + 1);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(row);
    nav.addEventListener("scroll", check, { passive: true });
    return () => {
      ro.disconnect();
      nav.removeEventListener("scroll", check);
    };
  }, [level, pathname, navRef]);
  // What the AI is working on, or a step that stopped (ChainLine). The act the RFP waits on you for is the name row's chip (D-289).
  const move = (className?: string) =>
    status ? (
      <div data-chain className={cn("flex min-w-0 empty:hidden", className)}>
        {status}
      </div>
    ) : null;
  const subs = (stages.find((s) => s.key === active?.key)?.sub ?? []).filter((v) => !v.only || has[v.only] || v === activeSub);
  const views = active && subs.length > 1 ? { label: `${active.label} views`, items: subs } : null;
  return (
    <>
      {/* D-285: on a phone the stages scroll away with the header; where the stage has no views row they stay at the top instead. */}
      <div className={cn("flex min-w-0 flex-wrap items-end gap-x-4 border-b border-border bg-surface px-4 @xl:px-rfp", !views && "@max-xl:sticky @max-xl:top-0 @max-xl:z-20")}>
        <nav ref={navRef} aria-label="Stages" className={cn("relative -mb-px flex min-w-0 snap-x items-center gap-0.5 overflow-x-auto [scrollbar-width:none] @max-xl:-mx-4 @max-xl:px-2", fadeMask(fade))}>
          <Link
            href={`/rfps/${rfpId}/${OVERVIEW_PATH}`}
            aria-current={rest[0] === OVERVIEW_PATH ? "page" : onOverview ? "true" : undefined}
            aria-label={readingsFolded && !onOverview ? "Overview" : undefined}
            className={cn(TAB, "font-normal", readingsFolded && !onOverview && "px-1.5", onOverview ? cn("text-foreground", line ? "border-transparent" : "border-foreground") : "border-transparent text-muted-foreground hover:text-foreground")}
          >
            <LayoutDashboard aria-hidden className="size-3.5" />
            {(!readingsFolded || onOverview) && "Overview"}
          </Link>
          <span aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />
          <ol className="flex items-center gap-0.5">
            {stages.map((s, i) => {
              const on = s.key === active?.key;
              const p = progress[i];
              const isHere = i === here;
              // The stage on screen and the stage the RFP is in always keep their labels.
              const folded = !on && !isHere && (level >= 3 || background.includes(s.key));
              const countShown = on || level < 2;
              return (
                <Fragment key={s.key}>
                {/* D-206: a 2 px line joins the stages, ink up to the one the RFP is in. */}
                {i > 0 && <li aria-hidden className={cn("h-0.5 w-3 shrink-0 rounded-bar", i <= here ? "bg-ink" : "bg-border-strong")} />}
                <li>
                  {/* D-2/S-10 legend: the blue disc is where the RFP is, the underline is the stage on screen. */}
                  <Tip text={`${s.about}${p.done ? " · done" : isHere ? " · the RFP is here" : ""}${on && !isHere ? ` · on screen; the RFP is in ${stages[here]?.label ?? "another stage"}` : ""}`}><Link
                    href={`/rfps/${rfpId}/${s.sub[0].path}`}
                    aria-current={on ? "page" : undefined}
                    data-stage={s.key}
                    aria-label={folded ? `${s.label}${p.done ? ", done" : ""}` : undefined}
                    className={cn(TAB, folded && "px-1.5", on ? cn("text-foreground", line ? "border-transparent" : "border-foreground") : "border-transparent text-muted-foreground hover:text-foreground")}
                  >
                    {/* DESIGN.md rule 4 (D-206): a numbered stepper. An ink disc with a check for done, a blue disc with its
                        number where the RFP is, an outlined disc for what's ahead and for a stage behind with an act still open (D-200). */}
                    {p.done ? (
                      <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-ink text-on-primary">
                        <Check className="size-3" strokeWidth={2.5} />
                      </span>
                    ) : isHere ? (
                      <span aria-label="current stage" role="img" className="grid size-5 shrink-0 place-items-center rounded-full bg-activity text-label-xs font-semibold text-on-you-chip tabular-nums">
                        <span aria-hidden>{i + 1}</span>
                      </span>
                    ) : (
                      <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full border border-border-strong text-label-xs text-muted-foreground tabular-nums">
                        {i + 1}
                      </span>
                    )}
                    {!folded && (
                      <>
                        {s.label}
                        {p.done && <span className="sr-only">, done</span>}
                        {/* Rule 4: Draft's count says what it counts, so it can't be read as approvals. */}
                        {/* D-481 (Design): while open work counts the stage, its badge says what is open, not the words. */}
                        {p.text && countShown && !(open && p.behind) && <span className="text-meta font-normal text-tertiary tabular-nums">{s.key === "draft" ? `${p.text} drafted` : p.text}</span>}
                      </>
                    )}
                    <OpenCount n={open?.[s.key]} />
                  </Link></Tip>
                </li>
                </Fragment>
              );
            })}
          </ol>
          <span aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />
          <Link
            href={`/rfps/${rfpId}/${ACTIVITY_PATH}`}
            aria-current={onActivity ? "page" : undefined}
            aria-label={readingsFolded && !onActivity ? "Activity" : undefined}
            className={cn(TAB, "font-normal", readingsFolded && !onActivity && "px-1.5", onActivity ? cn("text-foreground", line ? "border-transparent" : "border-foreground") : "border-transparent text-muted-foreground hover:text-foreground")}
          >
            <History aria-hidden className="size-3.5" />
            {(!readingsFolded || onActivity) && "Activity"}
          </Link>
          {line && (
            <span
              aria-hidden
              className={cn("pointer-events-none absolute bottom-0 left-0 h-0.5 bg-foreground", line.moved && "transition-[translate,width] duration-(--dur-3) ease-out-ui")}
              style={{ width: line.width, translate: `${line.left}px 0` }}
            />
          )}
        </nav>
        {/* A page with no views row (Overview, Activity, Debrief): the move sits right of the stages where both fit, else on its own line, left-aligned.
            Where it is hidden here (Overview) it keeps no room: with no views row there is no tab row to hold still. */}
        {!views && move(ownLine ? "basis-full justify-start py-1.5" : "ml-auto min-w-64 flex-1 justify-end")}
      </div>
      {/* A stage's views always sit in one place, on their own row under the stages. From @4xl the move sits at that row's
          inline end; narrower, on its own line above the tabs. No act shares the row: a view's acts are in its own toolbar. */}
      {views && (
        // D-285: on a phone this row steps aside (contents): the working line scrolls away under the stages and only the views
        // stick, ordered after it in the frame (the work is order 2 in the RFP layout).
        <div className="grid min-w-0 border-b border-border px-4 @max-xl:contents @xl:px-rfp @4xl:grid-cols-[minmax(0,max-content)_minmax(12rem,1fr)] @4xl:gap-x-4">
          <div className="row-start-2 min-w-0 @max-xl:sticky @max-xl:top-0 @max-xl:z-20 @max-xl:order-1 @max-xl:border-b @max-xl:border-border @max-xl:bg-surface @max-xl:px-4 @4xl:col-start-1 @4xl:row-start-1">
          <SubNav
            label={views.label}
            rule={false}
            className="w-auto"
            items={views.items.map((v) => {
              const key = SUB_COUNT[v.path];
              // A zero is never drawn: the tab names the view, and an empty one says so on its page.
              const show = key && counts[key] > 0;
              // To approve counts what the Review tab counts: drafts still waiting on approval.
              const toApprove = v.path === "review/approve" ? facts.toApprove : 0;
              return {
                href: `/rfps/${rfpId}/${v.path}`,
                active: activeSub?.path === v.path,
                label: (
                  <>
                    {v.label}
                    {show && (
                      <span className="text-meta font-normal text-tertiary tabular-nums">
                        {counts[key]}
                        {key === "fieldsMissing" && " missing"}
                      </span>
                    )}
                    {toApprove > 0 && <span className="text-meta font-normal text-tertiary tabular-nums">{toApprove}</span>}
                  </>
                ),
              };
            })}
          />
          </div>
          {move("row-start-1 pt-2 @max-xl:px-4 @max-xl:pb-1 @4xl:col-start-2 @4xl:items-center @4xl:justify-end @4xl:pt-0 [&>p]:mb-0")}
        </div>
      )}
    </>
  );
}
