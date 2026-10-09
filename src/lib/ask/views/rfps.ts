import { winRate } from "@/lib/outcomes/outcomes";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { PORTFOLIO_VIEWS, PORTFOLIO_VIEW_KEYS, inView, lifecycleFacts, matchesFilter, orderForView, type PortfolioViewKey } from "@/lib/rfp/portfolio-views";
import { STAGES, stageOfState } from "@/lib/rfp/stages";
import { signInOn, TEAM_QUEUE } from "@/lib/shell/actor";
import { actorName } from "@/lib/shell/people";
import { PRIORITY_LEVELS } from "@/lib/shell/prioritize";
import { compareActs, openActs, type Act, type ActKind } from "@/lib/today/acts";
import { outside, type UntrustedSource } from "../untrusted";
import { defineView } from "../view";

/**
 * A next action is the top act on Today, in the app's words, except where one names a section's
 * heading or a file (the buyer's), an expert question's subject (drafted from the buyer's
 * question, so it can quote it), or an agent's ask.
 */
const TITLE_FROM: Partial<Record<ActKind, UntrustedSource>> = {
  review_section: "buyer_file",
  section_returned: "buyer_file",
  addendum_review: "buyer_file",
  waiting_sme: "buyer_file",
  agent_request: "agent_request",
};

/**
 * RFPs, opened on `?view=`, `?q=` and `?stage=` as the page is: every RFP in priority order with
 * its stage, owner, deadline and next action, the views and their counts, and how bids turned
 * out. The next action comes from this person's Today, so it reads what theirs does; one built
 * from the buyer's or an agent's words comes back marked.
 */
export const rfpsView = defineView({
  route: "/rfps",
  title: "RFPs",
  read: ({ db, principal, search }) => {
    const now = new Date();
    // This person's Today, as `myActs()` reads it: the team queue while sign-in is off.
    const acts = openActs(db, signInOn() ? { ids: [principal.person_id, principal.actor_id], keeper: principal.role === "super_admin", role: principal.role } : TEAM_QUEUE, now);
    const rows = portfolioRows(db, now, acts, [principal.actor_id]);
    const top = new Map<string, Act>();
    for (const a of [...acts].sort(compareActs)) if (a.rfpId && !top.has(a.rfpId)) top.set(a.rfpId, a);

    const asked = search.get("view") ?? "";
    const view = (PORTFOLIO_VIEW_KEYS as readonly string[]).includes(asked) ? (asked as PortfolioViewKey) : "all";
    const q = search.get("q") ?? "";
    const stage = STAGES.find((s) => s.key === search.get("stage"))?.key ?? null;
    const counts = new Map(PORTFOLIO_VIEWS.map((v) => [v.key, rows.filter((r) => inView(r, v.key, now)).length] as const));
    const shown = orderForView(rows.filter((r) => inView(r, view, now) && matchesFilter(r, q) && (!stage || stageOfState(r.lifecycle_state) === stage)), view);
    const o = winRate(db);
    // The list names a person from People; someone not on it is named from their id.
    const name = (id: string | null, listed: string | null) => (id ? (listed && listed !== id ? listed : actorName(id)) : null);
    return {
      view,
      filter: q.trim() || null,
      stage,
      summary: lifecycleFacts(rows),
      outcomes: o.won + o.lost > 0 ? { won: o.won, lost: o.lost, win_rate: o.rate } : null,
      // A view with nothing in it isn't offered; Live stays, and so does the view open now.
      views: PORTFOLIO_VIEWS.filter((v) => v.key === "all" || v.key === view || (counts.get(v.key) ?? 0) > 0).map((v) => ({ view: v.key, label: v.label, rfps: counts.get(v.key) ?? 0 })),
      rfps: shown.map((r) => {
        const act = top.get(r.rfp_id);
        const from = act && act.title === r.next_action ? TITLE_FROM[act.kind] : undefined;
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
          time_zone: r.submission_timezone,
          next: r.next_action ? { what: from ? outside(from, r.next_action) : r.next_action, due: r.next_action_due_at } : null,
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
