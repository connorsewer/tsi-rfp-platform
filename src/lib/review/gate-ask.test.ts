import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb, type Db } from "@/lib/domain/db";
import { domain_owners, expert_desks, people, requirement_gates, requirements, review_requests, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { requirementsView } from "@/lib/extract/requirements-view";
import { askOnGates, gateQuestion, planGateAsk } from "./gate-ask";
import { dueSentence, usualDueAt } from "./due-choice";
import { QUESTION_BODY_MAX } from "./sme";
const DUE_LINE = dueSentence(usualDueAt(3));
import { recordAnswer } from "./sme";

// D-235: open gates go from Triage to an expert, as expert questions on each person's one link. D-302: a person names who.

const ACT = REGISTRY.gate_ask_experts as unknown as ActionDef;
const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "gate-ask-1" };

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const dana = db.insert(people).values({ name: "Dana Reyes", department: "Security" }).returning().get();
  const lee = db.insert(people).values({ name: "Lee Park", department: "Legal" }).returning().get();
  let n = 0;
  const row = (label: string, owner: string | null, gate: "open" | "decided" | "not_a_gate" | null = "open") => {
    const r = db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: `The vendor must hold ${label} insurance of $5M.`, normalized_requirement: label, category: "insurance", source_label: label, kind: "instruction", proposed_domain_owner_id: owner })
      .returning()
      .get();
    if (gate)
      db.insert(requirement_gates)
        .values({
          rfp_id: rfp.rfp_id,
          requirement_id: r.requirement_id,
          gate_category: "insurance",
          system_classification: "unresolved",
          system_rationale: "Suggested.",
          confidence: 0.6,
          ...(gate === "decided" ? { final_disposition: "pass", decided_by: "someone", decided_at: "2026-10-14T00:00:00Z" } : gate === "not_a_gate" ? { final_disposition: "not_a_gate", decided_by: "someone", decided_at: "2026-10-14T00:00:00Z" } : {}),
        })
        .run();
    return r;
  };
  return { db, rfp, dana, lee, row };
}

describe("gates to their experts (D-235)", () => {
  it("puts each expert's gates on one link for the RFP, approved under the presser's name", () => {
    const { db, rfp, dana, lee, row } = seed();
    const a = row("4.1", null);
    const b = row("4.2", lee.person_id);
    const c = row("4.3", null);
    const r = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [b.requirement_id, a.requirement_id], sme_person_id: dana.person_id, actor_id: "nikki.parker" });
    const r2 = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [c.requirement_id], sme_person_id: lee.person_id, actor_id: "nikki.parker" });
    if (!r.ok || !r2.ok) throw new Error("not sent");
    expect(r.skipped).toEqual([]);
    expect([...r.sent, ...r2.sent].map((s) => [s.name, s.labels])).toEqual([
      ["Dana Reyes", ["4.1", "4.2"]],
      ["Lee Park", ["4.3"]],
    ]);
    expect([...r.sent, ...r2.sent].every((s) => s.path?.startsWith("/r/"))).toBe(true);
    expect(db.select().from(expert_desks).all()).toHaveLength(2);
    const qs = db.select().from(sme_questions).all();
    expect(qs).toHaveLength(3);
    expect(qs.every((q) => q.status === "awaiting_response" && q.dispatch_approved_by === "nikki.parker" && q.due_at)).toBe(true);
    expect(db.select().from(review_requests).all().map((q) => q.requested_action).sort()).toEqual(["4.1 Can TSI meet this?", "4.2 Can TSI meet this?", "4.3 Can TSI meet this?"]);
    const drafted = db.select().from(workflow_events).where(eq(workflow_events.event_type, "sme_question.drafted")).all();
    expect(drafted.map((e) => [e.actor_id, (e.metadata as { from?: string }).from])).toEqual([
      ["nikki.parker", "gate"],
      ["nikki.parker", "gate"],
      ["nikki.parker", "gate"],
    ]);
  });

  it("asks in the RFP's own words, and the app's, never a model's", () => {
    const q = gateQuestion("4.1", "The vendor must hold $5M cyber insurance.");
    expect(q.subject).toBe("4.1 Can TSI meet this?");
    expect(q.body).toContain("The vendor must hold $5M cyber insurance.");
    expect(q.body).toContain("Can TSI meet this as written?");
  });

  it("keeps the question when a long gate fills the body: the RFP's words are clipped instead (D-578)", () => {
    const q = gateQuestion("4.1", "word ".repeat(QUESTION_BODY_MAX).trim(), "4 Insurance › 4.1 Cyber");
    expect(q.body.length).toBeLessThanOrEqual(QUESTION_BODY_MAX);
    expect(q.body.startsWith("Under: 4 Insurance › 4.1 Cyber\n\nThe RFP says:")).toBe(true);
    expect(q.body.endsWith("Say what we would need to attach to show it, if anything.")).toBe(true);
    expect(q.body).toContain("…\n\nCan TSI meet this as written?");
  });

  it("puts the headings the gate sits under above the RFP's words, never in the subject (D-578)", () => {
    const q = gateQuestion("4.1", "The vendor must hold $5M cyber insurance.", "4 Insurance › 4.1 Cyber");
    expect(q.subject).toBe("4.1 Can TSI meet this?");
    expect(q.body.startsWith("Under: 4 Insurance › 4.1 Cyber\n\nThe RFP says:")).toBe(true);
    expect(gateQuestion("4.1", "Words.").body.startsWith("The RFP says:")).toBe(true);
  });

  it("sends each gate with its heading path (D-578)", () => {
    const { db, rfp, dana, row } = seed();
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: -2, requirement_text: "Insurance", normalized_requirement: "Insurance", category: "other", source_label: "4", kind: "heading", heading_level: 1 }).run();
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: -1, requirement_text: "Cyber", normalized_requirement: "Cyber", category: "other", source_label: "4.1", kind: "heading", heading_level: 2 }).run();
    const r = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [row("4.1.1", null).requirement_id], sme_person_id: dana.person_id, actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    expect(db.select().from(sme_questions).get()!.body.startsWith("Under: 4 Insurance › 4.1 Cyber\n\n")).toBe(true);
  });

  it("leaves out a decided gate, a row that isn't a gate and one already out, saying why", () => {
    const { db, rfp, dana, row } = seed();
    const ids = [row("1", dana.person_id, "decided"), row("2", dana.person_id, "not_a_gate"), row("3", dana.person_id, null), row("4", null), row("5", dana.person_id)].map((r) => r.requirement_id);
    const first = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: ids, sme_person_id: dana.person_id, actor_id: "nikki.parker" });
    if (!first.ok) throw new Error(first.message);
    expect(first.sent.map((s) => s.labels)).toEqual([["4", "5"]]);
    expect(first.skipped).toEqual([
      { label: "1", why: "decided" },
      { label: "2", why: "not_a_gate" },
      { label: "3", why: "not_a_gate" },
    ]);
    // Pressing again sends nothing twice.
    const again = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: ids, sme_person_id: dana.person_id, actor_id: "nikki.parker" });
    if (!again.ok) throw new Error(again.message);
    expect(again.sent).toEqual([]);
    expect(again.skipped.at(-1)).toEqual({ label: "5", why: "already_asked" });
    expect(db.select().from(sme_questions).all()).toHaveLength(2);
  });

  it("adds to a link the expert already has, showing no new one", () => {
    const { db, rfp, dana, row } = seed();
    const first = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [row("1", dana.person_id).requirement_id], sme_person_id: dana.person_id, actor_id: "nikki.parker" });
    const second = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [row("2", dana.person_id).requirement_id], sme_person_id: dana.person_id, actor_id: "nikki.parker" });
    if (!first.ok || !second.ok) throw new Error("not sent");
    expect(first.sent[0].path).toMatch(/^\/r\//);
    expect(second.sent[0].path).toBeNull();
    expect(second.sent[0].desk.desk_id).toBe(first.sent[0].desk.desk_id);
  });

  it("sends every gate to one person the card names, whoever owns the rows", () => {
    const { db, rfp, dana, lee, row } = seed();
    const plan = planGateAsk(db, { rfp_id: rfp.rfp_id, requirement_ids: [row("1", dana.person_id).requirement_id, row("2", null).requirement_id], sme_person_id: lee.person_id });
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.items.map((i) => i.person.name)).toEqual(["Lee Park", "Lee Park"]);
    expect(planGateAsk(db, { rfp_id: rfp.rfp_id, requirement_ids: [], sme_person_id: null })).toMatchObject({ ok: false });
  });

  it("never falls back to the row's Writer: with nobody picked it refuses (D-302)", () => {
    const { db, rfp, dana, row } = seed();
    const ids = [row("1", dana.person_id).requirement_id];
    expect(planGateAsk(db, { rfp_id: rfp.rfp_id, requirement_ids: ids, sme_person_id: null })).toEqual({ ok: false, message: "Choose who to ask." });
    expect(askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: ids, actor_id: "nikki.parker" })).toEqual({ ok: false, message: "Choose who to ask." });
    expect(db.select().from(sme_questions).all()).toHaveLength(0);
  });

  it("shows on the gate who has it, then what they answered", () => {
    const { db, rfp, dana, row } = seed();
    const r = row("4.1", dana.person_id);
    askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [r.requirement_id], sme_person_id: dana.person_id, actor_id: "nikki.parker" });
    const gateOf = () => requirementsView(db, rfp.rfp_id).rows.find((x) => x.id === r.requirement_id)!.gate!;
    expect(gateOf().experts).toMatchObject([{ person_id: dana.person_id, name: "Dana Reyes", status: "out", answer: null }]);
    const q = db.select().from(sme_questions).get()!;
    const answered = recordAnswer(db, { sme_question_id: q.sme_question_id, answer_text: "Yes, our policy covers $10M.", actor_id: "nikki.parker", actor_type: "user" });
    expect(answered.ok).toBe(true);
    expect(gateOf().experts).toMatchObject([{ status: "answered", answer: "Yes, our policy covers $10M." }]);
    // Deciding the gate stays a person's act: nothing about it moved.
    expect(gateOf()).toMatchObject({ disposition: "unresolved", decided_by: null });
  });
});

describe("Ask sends a gate only to its expert (D-302, D-537)", () => {
  it("takes the expert a person chose over the subject area's suggestion", () => {
    const { db, rfp, dana, lee, row } = seed();
    db.insert(domain_owners).values({ person_id: dana.person_id, domain: "legal", role_type: "primary" }).run();
    const r = row("4.1", null);
    const plan = (to: string) => planGateAsk(db, { rfp_id: rfp.rfp_id, requirement_ids: [r.requirement_id], sme_person_id: to, suggested_only: true });
    expect(plan(dana.person_id)).toMatchObject({ ok: true, skipped: [] });
    db.update(requirements).set({ expert_person_id: lee.person_id, expert_set_by: "nikki.parker", expert_set_at: "2026-11-17T00:00:00Z" }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    expect(plan(dana.person_id)).toMatchObject({ ok: true, items: [], skipped: [{ label: "4.1", why: "not_suggested" }] });
    expect(plan(lee.person_id)).toMatchObject({ ok: true, skipped: [] });
  });
});

describe("gate_ask_experts", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("says who gets what on the card before anything goes", async () => {
    const { db, rfp, dana, lee, row } = seed();
    const ids = [row("4.1", dana.person_id), row("4.2", lee.person_id), row("4.3", null), row("4.4", null, "decided")].map((r) => r.requirement_id);
    const drawn = await ACT.preview!({ rfp_id: rfp.rfp_id, requirement_ids: ids, sme_person_id: dana.person_id }, { db, principal: NIKKI });
    expect(drawn).toMatchObject({ says: `Send 3 gates to Dana Reyes as expert questions, under your name, on their expert links. ${DUE_LINE} A new link is shown once to paste. Left out: 4.4 (already decided).` });
    expect(db.select().from(sme_questions).all()).toHaveLength(0);
  });

  it("refuses when nothing picked can go", async () => {
    const { db, rfp, dana, row } = seed();
    const drawn = await ACT.preview!({ rfp_id: rfp.rfp_id, requirement_ids: [row("4.4", null, "decided").requirement_id], sme_person_id: dana.person_id }, { db, principal: NIKKI });
    expect(drawn).toMatchObject({ message: "Nothing to send. Left out: 4.4 (already decided)." });
    expect(await ACT.preview!({ rfp_id: rfp.rfp_id, requirement_ids: [row("4.5", dana.person_id).requirement_id] }, { db, principal: NIKKI })).toMatchObject({ message: "Choose who to ask." });
  });

  it("hands the button each new link, and keeps every link from Ask", async () => {
    const { db, rfp, dana, lee, row } = seed();
    // Insurance reads as legal, and Lee covers it: Ask may send there.
    db.insert(domain_owners).values({ person_id: lee.person_id, domain: "legal", role_type: "primary" }).run();
    const ids = [row("4.1", dana.person_id), row("4.2", lee.person_id)].map((r) => r.requirement_id);
    const pressed = (await runAction(ACT, NIKKI, { rfp_id: rfp.rfp_id, requirement_ids: [ids[0]], sme_person_id: dana.person_id }, { db })) as { ok: boolean; message: string; packets: Array<{ path: string; reviewer: string; gates: number }> };
    expect(pressed.ok).toBe(true);
    expect(pressed.packets).toMatchObject([{ reviewer: "Dana Reyes", gates: 1 }]);
    expect(pressed.packets[0].path).toMatch(/^\/r\//);
    expect(pressed.message).toBe("Gate 4.1 for Dana Reyes: link made.");
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
    const asked = await runAction(ACT, { ...NIKKI, via: "ask", correlation_id: "gate-ask-2" }, { rfp_id: rfp.rfp_id, requirement_ids: [ids[1]], sme_person_id: lee.person_id }, { db });
    expect(asked).toMatchObject({ ok: true });
    expect(asked).not.toHaveProperty("packets");
  });

  it("hands the button the link the expert already has, recorded as a copy, and never hands it to Ask (D-470)", async () => {
    vi.stubEnv("SECRETS_KEY", "a test key that is long enough for the seal 2026");
    const { db, rfp, dana, row } = seed();
    // Insurance reads as legal, and Dana covers it: Ask may send there.
    db.insert(domain_owners).values({ person_id: dana.person_id, domain: "legal", role_type: "primary" }).run();
    const ids = [row("4.1", dana.person_id), row("4.2", dana.person_id), row("4.3", dana.person_id)].map((r) => r.requirement_id);
    type Pressed = { ok: boolean; message: string; packets: Array<{ path: string; reviewer: string; gates: number; again?: boolean; emailed_to: string | null }> };
    const first = (await runAction(ACT, NIKKI, { rfp_id: rfp.rfp_id, requirement_ids: [ids[0]], sme_person_id: dana.person_id }, { db })) as Pressed;
    expect(first.packets[0].again).toBeUndefined();
    const second = (await runAction(ACT, { ...NIKKI, correlation_id: "gate-ask-4" }, { rfp_id: rfp.rfp_id, requirement_ids: [ids[1]], sme_person_id: dana.person_id }, { db })) as Pressed;
    expect(second).toMatchObject({ ok: true, message: "Gate 4.2 is on the link Dana Reyes already has. Here it is, to send to them." });
    expect(second.packets).toMatchObject([{ path: first.packets[0].path, reviewer: "Dana Reyes", gates: 1, again: true, emailed_to: null }]);
    const copied = () => db.select().from(workflow_events).where(eq(workflow_events.event_type, "expert_page.link_copied")).all();
    expect(copied()).toHaveLength(1);
    // Ask is never handed a link, so nothing is copied for it.
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
    const asked = await runAction(ACT, { ...NIKKI, via: "ask", correlation_id: "gate-ask-5" }, { rfp_id: rfp.rfp_id, requirement_ids: [ids[2]], sme_person_id: dana.person_id }, { db });
    expect(asked).toMatchObject({ ok: true });
    expect(asked).not.toHaveProperty("packets");
    expect(copied()).toHaveLength(1);
  });

  it("hands the kept link to the maker of an Ask card who presses it, as it does a new link (D-470, seesLink)", async () => {
    vi.stubEnv("SECRETS_KEY", "a test key that is long enough for the seal 2026");
    const { db, rfp, dana, row } = seed();
    db.insert(domain_owners).values({ person_id: dana.person_id, domain: "legal", role_type: "primary" }).run();
    const ids = [row("4.1", dana.person_id), row("4.2", dana.person_id)].map((r) => r.requirement_id);
    const first = (await runAction(ACT, NIKKI, { rfp_id: rfp.rfp_id, requirement_ids: [ids[0]], sme_person_id: dana.person_id }, { db })) as { packets: Array<{ path: string }> };
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
    const pressed = await runAction(ACT, { ...NIKKI, via: "ask", correlation_id: "gate-ask-7" }, { rfp_id: rfp.rfp_id, requirement_ids: [ids[1]], sme_person_id: dana.person_id }, { db, forPerson: true });
    expect(pressed).toMatchObject({ ok: true, packets: [{ path: first.packets[0].path, again: true }] });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "expert_page.link_copied")).all()).toHaveLength(1);
  });

  it("without a kept link, still says the gates are on the link they have (D-470)", async () => {
    vi.stubEnv("SECRETS_KEY", "");
    const { db, rfp, dana, row } = seed();
    const ids = [row("4.1", dana.person_id), row("4.2", dana.person_id)].map((r) => r.requirement_id);
    await runAction(ACT, NIKKI, { rfp_id: rfp.rfp_id, requirement_ids: [ids[0]], sme_person_id: dana.person_id }, { db });
    const second = (await runAction(ACT, { ...NIKKI, correlation_id: "gate-ask-6" }, { rfp_id: rfp.rfp_id, requirement_ids: [ids[1]], sme_person_id: dana.person_id }, { db })) as { ok: boolean; message: string; packets: unknown[] };
    expect(second.ok).toBe(true);
    expect(second.packets).toEqual([]);
    expect(second.message).toMatch(/^Gate 4\.2 on Dana Reyes's expert link, which works until .+\. Tell them it is there\.$/);
  });

  it("from Ask, sends a gate only to its suggested expert, never to someone the person didn't see suggested (D-302)", async () => {
    const { db, rfp, dana, lee, row } = seed();
    db.insert(domain_owners).values({ person_id: lee.person_id, domain: "legal", role_type: "primary" }).run();
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
    const ask = { ...NIKKI, via: "ask" as const, correlation_id: "gate-ask-3" };
    const id = row("4.1", null).requirement_id;
    expect(await ACT.preview!({ rfp_id: rfp.rfp_id, requirement_ids: [id], sme_person_id: dana.person_id }, { db, principal: ask })).toMatchObject({ message: "Nothing to send. Left out: 4.1 (not the gate's suggested expert, so a person picks on Requirements)." });
    // The page's own press may send it to anyone the person picks.
    expect(await ACT.preview!({ rfp_id: rfp.rfp_id, requirement_ids: [id], sme_person_id: dana.person_id }, { db, principal: NIKKI })).toMatchObject({ says: expect.stringContaining("1 gate to Dana Reyes") });
    expect(await ACT.preview!({ rfp_id: rfp.rfp_id, requirement_ids: [id], sme_person_id: lee.person_id }, { db, principal: ask })).toMatchObject({ says: expect.stringContaining("1 gate to Lee Park") });
  });
});
