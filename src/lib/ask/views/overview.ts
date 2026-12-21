import { rfpFrame } from "@/lib/rfp/frame";
import { rfpOverview } from "@/lib/rfp/overview";
import { outside } from "../untrusted";
import { defineView } from "../view";
import { turnActs } from "./acts";
import { openWorkBlock } from "./open-work";

/**
 * The RFP's Overview (D-193), as the page draws it: the brief (the buyer's scope sentence comes
 * back marked), where TSI stands (a person's word, or "Not yet recorded", and the system's
 * recommendation beside it), the measures with AI spend by stage, how far along it is in one
 * sentence, the analysis, what the system noticed, what's next across the RFP's people and what's
 * done. From drafting to the send, what's next is open work's lead and its list (D-481 step 4), as the
 * page draws it. The analysis, the findings and an act's line are read from the buyer's files, so they
 * come back marked as the buyer's words; the system's labels say which lines are the system's.
 */
export const overviewView = defineView({
  route: "/rfps/[rfp_id]/overview",
  title: "Overview",
  roleShaped: true,
  read: (ctx) => {
    const { db, params } = ctx;
    const frame = rfpFrame(db, params.rfp_id);
    if (!frame) return null;
    const ov = rfpOverview(db, params.rfp_id, { frame, yours: turnActs(ctx).filter((a) => a.rfpId === params.rfp_id) });
    if (!ov) return null;
    const { brief, verdict, analysis, run } = ov;
    const open = ov.closed ? null : openWorkBlock(ctx, params.rfp_id, frame.rfp.lifecycle_state);
    return {
      rfp: { rfp_id: ov.rfp_id, name: ov.name, stage: ov.stage, closed: ov.closed },
      brief: {
        issuer: brief.issuer,
        kind: brief.kind,
        crm: brief.crm,
        scope: brief.scope ? { text: outside("buyer_file", brief.scope.text), file: outside("buyer_file", brief.scope.file), where: brief.scope.locator, cite: brief.scope.ev } : null,
        facts: brief.facts.map((f) => ({ fact: f.label, value: f.value, note: f.sub })),
      },
      decision: {
        word: verdict.word,
        by: verdict.by,
        system_says: verdict.system ? { recommendation: verdict.system.says, confidence: verdict.system.confidence, band: verdict.system.band, undecided: verdict.system.pending } : null,
        system_read: outside("buyer_file", verdict.read),
      },
      measures: ov.measures.map((m) => ({ measure: m.aria, sub: m.sub, opens: m.href })),
      ai_spend: { usd: ov.spend.usd, runs: ov.spend.runs, by_stage: ov.spend.parts.map((p) => ({ stage: p.stage, usd: p.usd })) },
      how_far_along: run ? { sentence: run.sentence, due: run.due ? { on: run.due.when, days_late: run.due.late } : null, plan_milestones: run.ticks.map((t) => ({ milestone: t.label, on: t.when })), answers: run.total } : null,
      system_analysis: analysis
        ? {
            made_at: analysis.made_at,
            changed_since: analysis.stale,
            dimensions: analysis.dimensions.map((d) => ({ dimension: d.name, level: d.level, gate: d.gate?.text ?? null, reason: outside("buyer_file", d.reason), score_of_5: d.score })),
            fit: analysis.fit.map((f) => ({ fit: f.label, value: f.value })),
            tier: analysis.tier ? { assigned: analysis.tier.assigned, by: analysis.tier.by, suggested: analysis.tier.suggested, why: outside("buyer_file", analysis.tier.why) } : null,
            win_themes: analysis.themes.map((t) => outside("buyer_file", t)),
          }
        : null,
      system_noticed: ov.noticed.map((f) => ({ id: f.key, finding: outside("buyer_file", f.text), rests_on: f.sources, at: f.at, where: f.where, opens: f.href })),
      ...(open
        ? { next_up: open.next, open_work: { open: open.open, groups: open.groups } }
        : {
            next_up: {
              acts: ov.next.items.map((a) => ({ act: outside("buyer_file", a.title), detail: outside("buyer_file", a.detail), when: a.when, where: a.where, yours: a.yours, opens: a.href })),
              waiting_on_others: outside("buyer_file", ov.next.waiting),
              more_on_today: ov.next.more,
            },
          }),
      done: ov.done.map((d) => ({ what: d.what, who: d.who, at: d.at, opens: d.href })),
    };
  },
});
