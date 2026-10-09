import type { Act, DoneAct } from "./acts";

export type TodayView = "needs" | "waiting" | "done";

export const TODAY_VIEWS: readonly TodayView[] = ["needs", "waiting", "done"];

/** The facet that keeps only the person's own acts (audit T-06, D-089). */
export const MINE = "mine";

/** An act's facet: its RFP, or the library's upkeep outside any RFP. */
export const facetKey = (a: Act) => a.rfpId ?? "library";

/**
 * Today's queue for one view and facet (WO-ask step 0b item 6): the page renders it, and Ask
 * reads it through Today's view. Needs me is every act not waiting on someone else; `facet`
 * narrows both lists to one RFP, "library", or the person's own (MINE). Done today ignores it.
 */
export function todayQueue(acts: readonly Act[], done: DoneAct[], view: TodayView, facet: string | null) {
  const allNeeds = acts.filter((a) => a.group !== "waiting");
  const allWaiting = acts.filter((a) => a.group === "waiting");
  const pool = view === "waiting" ? allWaiting : allNeeds;
  const inFacet = (a: Act) => !facet || (facet === MINE ? !!a.mine : facetKey(a) === facet);
  const needs = allNeeds.filter(inFacet);
  const waiting = allWaiting.filter(inFacet);
  const counts = { needs: needs.length, waiting: waiting.length, done: done.length };
  const list: Array<Act | DoneAct> = view === "done" ? done : view === "waiting" ? waiting : needs;
  return { allNeeds, allWaiting, pool, mineCount: pool.filter((a) => a.mine).length, needs, waiting, counts, list };
}
