import { doneToday, PRIORITY_LABEL, type Act } from "@/lib/today/acts";
import { MINE, TODAY_VIEWS, todayQueue, type TodayView } from "@/lib/today/queue";
import { outside } from "../untrusted";
import { defineView } from "../view";
import { actWords, turnActs } from "./acts";

/** Acts the view lists, in the page's order; the rest are counted. */
const LIST_MAX = 100;

const actOut = (a: Act) => ({
  id: a.id,
  ...actWords(a),
  rfp_id: a.rfpId,
  rfp: a.rfpName,
  stage: a.stage,
  due: a.dueAt ?? a.dueLabel,
  when: a.dueText,
  priority: PRIORITY_LABEL[a.priority],
  waiting_on: a.waitingOn ?? null,
  running: a.running ?? null,
  mine: !!a.mine,
  opens: a.href,
});

/**
 * Today, opened on `?view=` (needs, waiting, done), `?rfp=` (an RFP's id, "library" or "mine")
 * and `?act=` as the page is: this person's acts in the order they're due, with why each is here
 * and where it opens, or what they recorded today. An act's line that names a section, a file, an
 * expert question, an intake item or an agent's ask comes back marked (actWords), and so does a
 * reason typed with a recorded act, which can quote the buyer.
 */
export const todayView = defineView({
  route: "/today",
  title: "Today",
  roleShaped: true,
  lists: {
    acts: {
      label: "Acts",
      one: "act",
      columns: {
        title: { label: "Act", type: "outside" },
        rfp: { label: "RFP", type: "text" },
        stage: { label: "Where", type: "text" },
        when: { label: "Due", type: "text" },
        priority: { label: "Priority", type: "text" },
        waiting_on: { label: "Waiting on", type: "text", at: ["waiting_on", "name"] },
      },
      filters: ["view", "rfp"],
      href: (row) => (typeof row.opens === "string" ? row.opens : null),
    },
  },
  read: (ctx) => {
    const { db, principal, search } = ctx;
    const now = new Date();
    const asked = search.get("view") ?? "";
    const view: TodayView = (TODAY_VIEWS as readonly string[]).includes(asked) ? (asked as TodayView) : "needs";
    const facet = view === "done" ? null : search.get("rfp");
    const done = doneToday(db, principal.actor_id, now);
    const q = todayQueue(turnActs(ctx, now), done, view, facet);
    const open = q.list.find((a) => a.id === search.get("act")) ?? q.list[0] ?? null;
    return {
      view,
      facet: facet === MINE ? "mine" : facet,
      counts: q.counts,
      need_you: q.allNeeds.length,
      waiting_on_others: q.allWaiting.length,
      ...(view === "done"
        ? { done: done.slice(0, LIST_MAX).map((d) => ({ id: d.id, title: d.title, on: d.objectLabel || null, rfp_id: d.rfpId, at: d.at, reason: d.reason ? outside("buyer_file", d.reason) : null, opens: d.href })) }
        : { acts: (q.list as Act[]).slice(0, LIST_MAX).map(actOut) }),
      more: Math.max(0, q.list.length - LIST_MAX),
      open: open?.id ?? null,
    };
  },
});
