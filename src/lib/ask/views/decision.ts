import { decisionRecord } from "@/lib/decide/decision-record";
import { decisionView, factorLines, type FactorLine } from "@/lib/decide/decision-view";
import { actorName } from "@/lib/shell/people";
import { teamNotes } from "@/lib/decide/team-notes";
import { noteSource } from "@/lib/go-no-go/outside";
import { outside } from "../untrusted";
import { defineView } from "../view";

type Summary = Record<string, unknown> & { classification?: string; level?: string };

/** The reader's lines about the package. They are made of the RFP's own files and can quote them, so they come back marked as the buyer's. */
const lines = (l: FactorLine[]) => l.map((f) => ({ text: outside("buyer_file", f.text), cites: f.cites.map((c) => c.ev) }));

/**
 * Decision: the package's suggestion and its reading, the decisions on record, and similar past
 * bids. The package's summary, gates, factors, risks and missing information are the reader's
 * words about the buyer's files, so they come back marked, as a gate's reasons do on Requirements.
 * A past bid's reasons from the CRM come back marked as the CRM's. The team's notes (D-194) come back
 * marked as Activity marks the same words, since people paste emails into them.
 */
export const decisionPageView = defineView({
  route: "/rfps/[rfp_id]/decision",
  title: "Decision",
  read: async ({ db, params }) => {
    const v = decisionView(db, params.rfp_id);
    if (!v) return null;
    const r = await decisionRecord(db, params.rfp_id);
    const { rfp, pkg } = v;
    const roster = new Map(v.roster.map((p) => [p.id, p.name] as const));
    const who = (id: string | null | undefined) => (id ? actorName(id, roster) : null);
    const state = rfp.lifecycle_state;
    const summary = (s: unknown) => (s ?? {}) as Summary;
    const gate = summary(pkg?.gate_summary);
    const attr = summary(pkg?.attractiveness_summary);
    const feas = summary(pkg?.delivery_feasibility_summary);
    const risk = summary(pkg?.risk_summary);
    return {
      rfp: { rfp_id: rfp.rfp_id, state, line_of_business: rfp.line_of_business },
      // The acts open on the page now; each is a person's, on the page.
      open: {
        decide: state === "decision_pending" || state === "work_started_decision_pending",
        authorize_work: state === "decision_pending",
        assign_tier: state === "pursue_approved" || state === "tier_assigned",
      },
      // D-194: what the team said, oldest first; the package weighs them the next time it is written.
      from_the_team: teamNotes(db, params.rfp_id).map((n) => ({
        note: outside(noteSource(n), n.text),
        by: who(n.by),
        via_ask: n.via_ask,
        where: n.source === "intake" ? "converting from Intake" : n.source === "routed" ? "answering a routed link" : "on Decision",
        at: n.at,
        after_package: !!pkg && n.at > pkg.generated_at,
      })),
      package: pkg && {
        id: pkg.decision_package_id,
        version: pkg.version,
        suggested: pkg.recommended_decision,
        confidence: pkg.recommendation_confidence,
        tier_suggested: v.tierRec?.recommendation.recommended_tier ?? pkg.recommended_support_tier,
        decision_due: pkg.decision_due_at,
        generated_at: pkg.generated_at,
        run: pkg.ai_run_id,
        executive_summary: outside("buyer_file", pkg.executive_summary),
        scores: pkg.dimension_scores,
        gates: { classification: gate.classification ?? null, blockers: lines(factorLines("Candidate blocker", gate.blockers)), conditions: lines(factorLines("Condition", gate.conditions)) },
        attractiveness: { level: attr.level ?? null, factors: lines(factorLines("Factor", attr.positive_factors)), concerns: lines(factorLines("Concern", attr.concerns)) },
        feasibility: { level: feas.level ?? null, factors: lines(factorLines("Factor", feas.factors)) },
        risk: { level: risk.level ?? null, risks: lines(factorLines("Risk", risk.risks)) },
        missing: pkg.missing_information.map((m) => outside("buyer_file", m)),
      },
      decisions: v.decisions.map((d) => ({
        decision: d.decision,
        by: who(d.decision_owner_id),
        at: d.decided_at,
        rationale: d.rationale,
        over_suggestion: d.override_flag ? d.system_recommendation : null,
        conditions: d.conditions,
        next: d.next_action,
      })),
      work_authorization: v.auth && { status: v.auth.status, by: who(v.auth.authorized_by), at: v.auth.authorized_at, expires: v.auth.expiration_at, effort_cap_hours: v.auth.effort_cap_hours },
      tiers: v.tiers.map((t) => ({ tier: t.assigned_tier, by: who(t.assigned_by), at: t.assigned_at, over_suggestion: t.override_flag ? t.override_reason : null })),
      similar_bids: {
        won: r.record.all.won,
        lost: r.record.all.lost,
        since: r.record.since,
        bids: r.record.lines.map((l) => {
          // A bid imported from the CRM carries the CRM's words for why it went the way it did.
          const said = (text: string | null) => (l.from_crm ? outside("crm_note", text) : text);
          return { rfp_id: l.rfp_id, name: l.rfp_name, client: l.issuer_name, outcome: l.final_outcome, at: l.at, reason: said(l.reason), what_to_change: said(l.what_to_change), awarded_to: l.awarded_to, award: l.award, lost_on: r.themesByBid[l.rfp_id] ?? [] };
        }),
        lost_on: r.lessons.themes,
        winning_material: r.lessons.material,
        last_bid_with_this_client: r.last,
      },
      contract_terms: r.terms.map((t) => ({ question: t.requirement_id, label: t.label, term: t.clause.label, last_position: t.last && { rfp: t.last.rfp_label, position: t.last.position, approved_by: t.last.approved_by }, earlier: t.earlier, exceptions: t.exceptions })),
    };
  },
});
