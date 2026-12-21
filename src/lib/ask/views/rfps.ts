import { winRate } from "@/lib/outcomes/outcomes";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { PORTFOLIO_VIEWS, PORTFOLIO_VIEW_KEYS, inView, lifecycleFacts, matchesFilter, orderForView, type PortfolioViewKey } from "@/lib/rfp/portfolio-views";
import { shownStageOf, shownStages } from "@/lib/rfp/stages";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { actorName } from "@/lib/shell/people";
import { PRIORITY_LEVELS } from "@/lib/shell/prioritize";
import { compareActs, type Act } from "@/lib/today/acts";
import { defineView } from "../view";
import { actWords, turnActs } from "./acts";

/**
 * RFPs, opened on `?view=`, `?q=` and `?stage=` as the page is: every RFP in priority order with
 * its stage, owner, deadline and next action, the views and their counts, and how bids turned
 * out. The next action comes from this person's Today, so it reads what theirs does; one built
 * from the buyer's or an agent's words comes back marked.
 */
export const rfpsView = defineView({
  route: "/rfps",
  title: "RFPs",
  roleShaped: true,
  read: (ctx) => {
    const { db, principal, search } = ctx;
    const now = new Date();
    // This person's Today, as `myActs()` reads it: the team queue while sign-in is off. Read once a turn.
    const acts = turnActs(ctx, now);
    const rows = portfolioRows(db, now, acts, [principal.actor_id]);
    const top = new Map<string, Act>();
    for (const a of [...acts].sort(compareActs)) if (a.rfpId && !top.has(a.rfpId)) top.set(a.rfpId, a);

    const asked = search.get("view") ?? "";
    const view = (PORTFOLIO_VIEW_KEYS as readonly string[]).includes(asked) ? (asked as PortfolioViewKey) : "all";
    const q = search.get("q") ?? "";
    const team = teamFeaturesOn();
    const stage = shownStages(team).find((s) => s.key === search.get("stage"))?.key ?? null;
    const counts = new Map(PORTFOLIO_VIEWS.map((v) => [v.key, rows.filter((r) => inView(r, v.key, now)).length] as const));
    const shown = orderForView(rows.filter((r) => inView(r, view, now) && matchesFilter(r, q) && (!stage || shownStageOf(r.lifecycle_state, team) === stage)), view);
    const o = winRate(db);
    // The list names a person from People; someone not on it is named from their id.
    const name = (id: string | null, listed: string | null) => (id ? (listed && listed !== id ? listed : actorName(id)) : null);
    return {
      view,
      filter: q.trim() || null,
      stage,
      summary: lifecycleFacts(rows, team),
      outcomes: o.won + o.lost > 0 ? { won: o.won, lost: o.lost, win_rate: o.rate } : null,
      // A view with nothing in it isn't offered; Live stays, and so does the view open now.
      views: PORTFOLIO_VIEWS.filter((v) => v.key === "all" || v.key === view || (counts.get(v.key) ?? 0) > 0).map((v) => ({ view: v.key, label: v.label, rfps: counts.get(v.key) ?? 0 })),
      rfps: shown.map((r) => {
        const act = top.get(r.rfp_id);
        return {
          rfp_id: r.rfp_id,
          name: r.rfp_name,
          issuer: r.issuer_name,
          solicitation_number: r.solicitation_number,
          priority: PRIORITY_LEVELS.find((l) => l.level === r.priority)?.label ?? null,
          state: r.lifecycle_state,
          schedule: r.schedule,
          running: r.job,
          owner: name(r.owner_id, r.owner_name),
          lead: name(r.lead_id, r.lead_name),
          tier: r.support_tier,
          due: r.submission_deadline,
          submission_time_zone: r.submission_timezone,
          // The top act's line, marked as actWords marks it; a next action from anywhere else is the app's.
          next: r.next_action ? { what: act && act.title === r.next_action ? actWords(act).title : r.next_action, due: r.next_action_due_at } : null,
          // D-481 step 4: how many open-work lines the RFP has, from drafting to the send, as the list's row counts them.
          ...(r.open_count !== null ? { open: r.open_count } : {}),
          blocker: r.blocker,
          work_started_before_decision: r.work_started_before_decision,
          open_gates: r.open_gate_count,
          expert_questions_waiting: r.awaiting_sme_count,
          milestones_at_risk: r.at_risk_milestone_count,
          package: r.package_completeness_state,
          ai_spend_usd: r.spend_usd,
        };
      }),
    };
  },
});
