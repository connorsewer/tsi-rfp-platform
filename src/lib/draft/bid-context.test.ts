import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordKickoffAnswers } from "@/lib/decide/kickoff";
import { contentRetrievalAndResponseDraftTask } from "@/lib/ai-gateway/tasks/content-retrieval-and-response-draft";
import { bidContext, byWeight, hasBidContext, scoringWeights } from "./bid-context";
import { autopilotPlan, firstDraftsPreview } from "./autopilot";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
  const q = (ordinal: number, extra: Partial<typeof S.requirements.$inferInsert> = {}) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, category: "security", requirement_text: `q${ordinal}`, normalized_requirement: `q${ordinal}`, ...extra }).returning().get();
  return { db, rfp_id: rfp.rfp_id, q };
}

describe("the drafter's bid context (D-114)", () => {
  it("is empty for a bid nobody has said anything about", () => {
    const { db, rfp_id, q } = seed();
    expect(hasBidContext(bidContext(db, rfp_id, q(0).requirement_id))).toBe(false);
  });

  it("carries the kick-off answers that shape the writing, the win themes until key themes is saved, the buyer's answers and the expert's reply", () => {
    const { db, rfp_id, q } = seed();
    const mine = q(0).requirement_id;
    const other = q(1).requirement_id;
    // References and competitors don't say how to write, so they stay out.
    recordKickoffAnswers(db, { rfp_id, actor_id: "nikki.parker", answers: { problem: "Wait times over 20 minutes at peak.", references: "Three references.", competitors: "Acme" } });
    db.insert(S.workflow_events).values({ correlation_id: "c", rfp_id, event_type: "project_plan.generated", actor_type: "system", actor_id: "ai", metadata: { win_themes: [{ theme: "Canadian data residency", drawn_from: "2024 debrief" }] } }).run();
    const bq = (requirement_id: string | null, status: "answered" | "sent", answer_text: string | null) =>
      db.insert(S.buyer_questions).values({ rfp_id, requirement_id, question_text: `about ${requirement_id ?? "the RFP"}`, status, asked_by: "nikki.parker", answer_text, answered_at: "2026-09-20T00:00:00Z" }).run();
    bq(mine, "answered", "Only English is required.");
    bq(null, "answered", "Pricing is in CAD.");
    bq(other, "answered", "Not about this one.");
    bq(mine, "sent", null);
    db.insert(S.sme_questions).values({ rfp_id, requirement_id: mine, domain: "information_security", subject: "MFA", body: "Which MFA?", status: "answered", answer_text: "Entrust for remote staff." }).run();
    db.insert(S.sme_questions).values({ rfp_id, requirement_id: mine, domain: "information_security", subject: "Pending", body: "?", status: "awaiting_response" }).run();

    const c = bidContext(db, rfp_id, mine);
    expect(c.positioning.map((p) => p.source_object_id)).toEqual(["kickoff-problem", "win-themes"]);
    expect(c.positioning[0].text).toContain("What problem are we solving?\nWait times");
    expect(c.buyer_answers.map((b) => [b.source_object_type, b.text.split("\n")[1]])).toEqual([
      ["buyer_answer_this_question", "The buyer answered: Only English is required."],
      ["buyer_answer_whole_rfp", "The buyer answered: Pricing is in CAD."],
    ]);
    expect(c.expert_replies.map((e) => e.text)).toEqual(["Asked: MFA. Which MFA?\nThe expert replied: Entrust for remote staff."]);

    // A saved key-themes answer replaces the drafted themes.
    recordKickoffAnswers(db, { rfp_id, actor_id: "nikki.parker", answers: { problem: "Wait times over 20 minutes at peak.", themes: "- Local staff" } });
    expect(bidContext(db, rfp_id, mine).positioning.map((p) => p.source_object_id)).toEqual(["kickoff-problem", "kickoff-themes"]);
  });

  it("goes to the model fenced, after the sources, with the rules for each kind", () => {
    const prompt = contentRetrievalAndResponseDraftTask.buildPrompt({
      drafting_rule: [],
      requirement_id: "r1",
      requirement_text: "Describe MFA.",
      parent_context: null,
      retrieved_sources: [{ source_object_type: "content_item", source_object_id: "c1", text: "TSI uses Entrust." }],
      format_constraints: null,
      bid_context: {
        positioning: [{ source_object_type: "win_themes", source_object_id: "win-themes", text: "- Canadian data residency" }],
        buyer_answers: [{ source_object_type: "buyer_answer_this_question", source_object_id: "b1", text: "The buyer answered: only remote staff." }],
        expert_replies: [{ source_object_type: "expert_reply", source_object_id: "s1", text: "The expert replied: hardware tokens too." }],
      },
    });
    expect(prompt.system).toMatch(/never cite them/);
    expect(prompt.system).toMatch(/never contradict it/);
    expect(prompt.system).toMatch(/put it in open_questions/);
    const at = (s: string) => prompt.user.indexOf(s);
    expect(at("TSI uses Entrust.")).toBeGreaterThan(-1);
    expect(at("Canadian data residency")).toBeGreaterThan(at("TSI uses Entrust."));
    expect(at("hardware tokens too")).toBeGreaterThan(at("only remote staff"));
    // The context is fenced text, never the JSON half.
    expect(prompt.user.split("Task input (JSON):")[1].split("\n\n")[0]).not.toContain("bid_context");
  });
});

describe("scoring weight orders the work (D-114)", () => {
  it("reads a section's weight for its questions, else the question's own", () => {
    const { db, rfp_id, q } = seed();
    const section = q(0, { evaluation_weight: 40 });
    const inSection = q(1, { parent_requirement_id: section.requirement_id, evaluation_weight: 5 });
    const own = q(2, { evaluation_weight: 10 });
    const none = q(3);
    const w = scoringWeights(db, rfp_id);
    expect(w.get(inSection.requirement_id)).toBe(40);
    expect(w.get(own.requirement_id)).toBe(10);
    expect(w.has(none.requirement_id)).toBe(false);
    expect([none, own, inSection].map((r) => r.requirement_id).sort(byWeight(w))).toEqual([inSection, own, none].map((r) => r.requirement_id));
  });

  it("autopilot spends its cap on the heaviest questions first", () => {
    const { db, rfp_id, q } = seed();
    const light = q(0, { evaluation_weight: 5 });
    const heavy = q(1, { evaluation_weight: 30 });
    const unweighted = q(2);
    const rows = [light, heavy, unweighted].map((r) => ({ r: r.requirement_id, l: "approved", c: null, s: null }));
    db.insert(S.workflow_events).values({ correlation_id: "t", rfp_id, event_type: "library.coverage_read", actor_type: "system", actor_id: "t", metadata: { rows } }).run();
    const plan = autopilotPlan(db, rfp_id, 0.03);
    expect(plan.draft).toEqual([heavy, light, unweighted].map((r) => r.requirement_id));
  });

  it("says what confirming will draft and spend before it runs, and nothing once answers exist (before step 2)", async () => {
    process.env.AUTOPILOT = "plan";
    const { db, rfp_id, q } = seed();
    const covered = q(0).requirement_id;
    const empty = q(1).requirement_id;
    db.insert(S.workflow_events).values({ correlation_id: "t", rfp_id, event_type: "library.coverage_read", actor_type: "system", actor_id: "t", metadata: { rows: [{ r: covered, l: "approved", c: null, s: null }, { r: empty, l: "none", c: null, s: null }] } }).run();
    const p = (await firstDraftsPreview(db, rfp_id))!;
    expect([p.fits, p.covered, p.gaps]).toEqual([1, 1, 1]);
    expect(p.estimated_usd).toBeLessThanOrEqual(p.cap_usd);
    db.insert(S.response_items).values({ rfp_id, requirement_id: covered, response_text: "x", status: "drafted", source_content_item_ids: [], confidence_profile: { source_support: 1, requirement_coverage: 1, freshness: 1, promise_risk: 1, overall: 1 } }).run();
    expect(await firstDraftsPreview(db, rfp_id)).toBeNull();
    delete process.env.AUTOPILOT;
  });

  it("D-506 step 2: says it guesses the gap, and still counts the questions left once some have answers", async () => {
    const { db, rfp_id, q } = seed();
    const covered = q(0).requirement_id;
    const empty = q(1).requirement_id;
    db.insert(S.workflow_events).values({ correlation_id: "t", rfp_id, event_type: "library.coverage_read", actor_type: "system", actor_id: "t", metadata: { rows: [{ r: covered, l: "approved", c: null, s: null }, { r: empty, l: "none", c: null, s: null }] } }).run();
    const p = (await firstDraftsPreview(db, rfp_id))!;
    expect([p.mode, p.fits, p.covered, p.gaps, p.guesses]).toEqual(["reading", 2, 1, 1, 1]);
    db.insert(S.response_items).values({ rfp_id, requirement_id: covered, response_text: "x", status: "drafted", source_content_item_ids: [], confidence_profile: { source_support: 1, requirement_coverage: 1, freshness: 1, promise_risk: 1, overall: 1 } }).run();
    expect((await firstDraftsPreview(db, rfp_id))!.fits).toBe(1);
  });
});
