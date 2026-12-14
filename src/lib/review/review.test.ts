import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import {
  domain_owners,
  people,
  requirements,
  response_items,
  review_requests,
  rfp_opportunities,
  source_references,
  sme_questions,
  workflow_events,
  type GovernanceFlag,
} from "@/lib/domain/schema";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions, JudgeResult } from "@/lib/ai-gateway/contracts";
import { policy } from "@/config/policy";
import { approveResponse, editResponse, RED_ON_REVIEW, sendBack } from "./states";
import { riskFromFlags, triageQueue } from "./triage";
import { approveDispatch, draftSmeQuestion, markOverdue, recordAnswer, routeToOwner, setQuestionDue, setQuestionExpert, setQuestionWords } from "./sme";
import { createReviewRequest } from "./review-links";
import { dayAfter, dueAtFor, usualDueAt } from "./due-choice";
import { evidenceWords, reviewerPacket } from "./packets";

const PROFILE = { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 };
const flag = (verdict: GovernanceFlag["verdict"], claim_text = "claim"): GovernanceFlag => ({ kind: "citation_check", verdict, claim_text, detail: `${verdict} detail` });

interface SeedAnswer {
  text: string;
  flags?: GovernanceFlag[];
  risk_score?: number | null;
  overall?: number;
  reviews?: string[];
}

function seed(answers: SeedAnswer[]) {
  const db: Db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Review test", issuer_name: "Province of Testing", line_of_business: "TSI_CANADA", lifecycle_state: "domain_review", submission_deadline: "2099-01-01T00:00:00.000Z" })
    .returning()
    .get();

  const items = answers.map((answer, i) => {
    const requirement = db
      .insert(requirements)
      .values({
        rfp_id: rfp.rfp_id,
        ordinal: i,
        requirement_text: `Requirement ${i}`,
        normalized_requirement: `requirement ${i}`,
        category: "security",
        source_label: `Q${i}`,
      })
      .returning()
      .get();
    const reference = db
      .insert(source_references)
      .values({ source_object_type: "content_item", source_object_id: `content-${i}`, locator_type: "whole_document", locator_value: `Library answer ${i}`, captured_by: "test" })
      .returning()
      .get();
    const item = db
      .insert(response_items)
      .values({
        rfp_id: rfp.rfp_id,
        requirement_id: requirement.requirement_id,
        response_text: answer.text,
        status: "needs_domain_review",
        governance_flags: answer.flags ?? [],
        risk_score: answer.risk_score ?? null,
        confidence_profile: { ...PROFILE, overall: answer.overall ?? 0.9, requirement_coverage: answer.overall ?? 0.9 },
        required_domain_reviews: answer.reviews ?? [],
        source_reference_ids: [reference.source_reference_id],
      })
      .returning()
      .get();
    return { requirement, item };
  });

  return { db, rfp_id: rfp.rfp_id, items };
}

function addPerson(db: Db, name: string, department: string, domain: string, role_type: "primary" | "backup" | "contributor") {
  const person = db.insert(people).values({ name, department, email: `${name.replace(/\s/g, ".").toLowerCase()}@example.invalid`, rfp_responsibility: `Answers for ${domain}` }).returning().get();
  db.insert(domain_owners).values({ person_id: person.person_id, domain, role_type }).run();
  return person;
}

const eventTypes = (db: Db) => db.select().from(workflow_events).all().map((e) => e.event_type);

/** Returns the AI-TASK-011 body the real drafter would return. Never touches the network. */
function stubGateway(): AiGateway {
  return {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      expect(task.id).toBe("AI-TASK-011");
      // The SME's name and what they answer for reach the model; their email never does.
      expect(JSON.stringify(input)).not.toMatch(/@/);
      expect(opts.rfp_id).toBeTruthy();
      return {
        ai_run_id: "run-1",
        output: {
          status: "ok",
          result: { domain: "information_security", subject: "MFA coverage for the Saskatchewan response", body: "Hello,\n\nCan you confirm MFA coverage?\n\nThanks", what_is_needed: "MFA coverage", why_it_matters: "The answer cites it", suggested_due_days: 3 },
          failure: null,
        } as TOutput,
        provenance: {
          task_id: "AI-TASK-011",
          task_version: "1.0.0",
          provider: "openai",
          model_id: "stub",
          prompt_hash: "hash",
          schema_version: "1",
          retrieval_snapshot_id: null,
          source_reference_ids: [],
          generated_at: new Date().toISOString(),
          human_confirmed: false,
        },
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 },
      };
    },
    async judge(): Promise<JudgeResult> {
      throw new Error("The review module never judges.");
    },
  };
}

describe("response states", () => {
  // The old way (D-528 off): approving the last answer does not start final QA. final-qa-start.test.ts has the new way.
  beforeEach(() => vi.stubEnv("FINAL_QA_START", "press"));
  afterEach(() => vi.unstubAllEnvs());
  it("writes a new version on edit, keeps the status, and grows change_history", () => {
    const { db, items } = seed([{ text: "First draft." }]);
    const before = items[0].item;

    const edited = editResponse(db, { response_item_id: before.response_item_id, response_text: "Second draft.", actor_id: "nikki.parker" });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;

    expect(edited.response_item.version).toBe(2);
    expect(edited.response_item.status).toBe(before.status);
    expect(edited.response_item.change_history).toEqual([{ at: expect.any(String), actor_id: "nikki.parker", action: "edited", from_version: 1 }]);
    expect(db.select().from(response_items).all()).toHaveLength(2);
    expect(eventTypes(db)).toEqual(["response_item.edited"]);

    const again = editResponse(db, { response_item_id: edited.response_item.response_item_id, response_text: "Third draft.", actor_id: "nikki.parker" });
    expect(again.ok && again.response_item.version).toBe(3);
    expect(again.ok && again.response_item.change_history).toHaveLength(2);
  });

  it("refuses a second edit or an approval of a version someone already replaced", () => {
    const { db, items } = seed([{ text: "First draft." }]);
    const open = items[0].item;
    const first = editResponse(db, { response_item_id: open.response_item_id, response_text: "Dana's edit.", actor_id: "dana" });
    expect(first.ok).toBe(true);
    const second = editResponse(db, { response_item_id: open.response_item_id, response_text: "Sam's edit.", actor_id: "sam" });
    expect(second).toMatchObject({ ok: false, error: expect.stringMatching(/^Dana saved version 2 on .+, after version 1 was opened\. Read version 2 first, then try again\.$/), saved_first: { version: 2, by: "Dana", drafted: false } });
    expect(approveResponse(db, { response_item_id: open.response_item_id, actor_id: "sam" }).ok).toBe(false);
    expect(db.select().from(response_items).all()).toHaveLength(2);
  });

  it("approves a clean answer and marks the requirement reviewed", () => {
    const { db, items } = seed([{ text: "Clean.", flags: [flag("green")] }]);
    const result = approveResponse(db, { response_item_id: items[0].item.response_item_id, actor_id: "nikki.parker", note: "Reads well." });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response_item.status).toBe("approved");
    expect(result.response_item.owner_approved_by).toBe("nikki.parker");
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, items[0].requirement.requirement_id)).get()?.status).toBe("reviewed");
    expect(eventTypes(db)).toEqual(["response_item.approved"]);
  });

  it("approves over a blocked claim on the person's second press, recording the claim they vouched for (D-632)", () => {
    const { db, items } = seed([{ text: "Claims HITRUST certified.", flags: [flag("green"), flag("blocked", "TSI is HITRUST certified.")] }]);
    const id = items[0].item.response_item_id;

    expect(approveResponse(db, { response_item_id: id, actor_id: "nikki.parker" })).toEqual({ ok: false, error: RED_ON_REVIEW });
    const r = approveResponse(db, { response_item_id: id, actor_id: "nikki.parker", override_reason: "Budish cleared the aligned wording on 2026-09-19.", over_doubts: true });
    expect(r.ok && r.response_item.status).toBe("approved");
    const ev = db.select().from(workflow_events).all().find((e) => e.event_type === "response_item.approved");
    expect(ev?.metadata).toMatchObject({ overridden_flags: ["TSI is HITRUST certified"], override_reason: "Budish cleared the aligned wording on 2026-09-19." });
  });

  it("approves a contradicted statement with the person's reason, or records no reason given (D-545)", () => {
    const { db, items } = seed([{ text: "Says TSI has 900 staff.", flags: [flag("red", "TSI has 900 staff.")] }, { text: "Says TSI has 900 staff.", flags: [flag("red", "TSI has 900 staff.")] }]);
    const [bare, given] = items.map((i) => i.item.response_item_id);
    // A batch or an agent's request leaves it for a person; a person's own Approve takes it with no reason.
    expect(approveResponse(db, { response_item_id: bare, actor_id: "nikki.parker" })).toEqual({ ok: false, error: RED_ON_REVIEW });
    const r = approveResponse(db, { response_item_id: bare, actor_id: "nikki.parker", over_doubts: true });
    expect(r.ok && r.response_item.change_history.at(-1)?.action).toBe("approved_with_override");
    const ev = db.select().from(workflow_events).all().filter((e) => e.event_type === "response_item.approved" && e.related_object_id === bare);
    // The seed records no checks on these words, so the entry also says the checks had not read them (D-560).
    expect(ev.at(-1)).toMatchObject({ reason: "No reason given. The checks had not read this version.", metadata: expect.objectContaining({ override_reason: "No reason given.", checks_read: false }) });
    expect(approveResponse(db, { response_item_id: given, actor_id: "nikki.parker", override_reason: "HR confirmed the count this week.", over_doubts: true }).ok).toBe(true);
  });

  it("approves once the blocked claim is edited out", () => {
    const { db, items } = seed([{ text: "TSI is HITRUST certified." }]);
    const edited = editResponse(db, { response_item_id: items[0].item.response_item_id, response_text: "TSI keeps its security controls under an annual outside audit.", actor_id: "nikki.parker" });
    if (!edited.ok) throw new Error(edited.error);
    const approved = approveResponse(db, { response_item_id: edited.response_item.response_item_id, actor_id: "nikki.parker" });
    expect(approved.ok).toBe(true);
    expect(db.select().from(workflow_events).all().findLast((e) => e.event_type === "response_item.approved")?.metadata.overridden_flags).toEqual([]);
  });

  it("sends back with a reason and refuses an empty one", () => {
    const { db, items } = seed([{ text: "Thin." }]);
    const id = items[0].item.response_item_id;

    expect(sendBack(db, { response_item_id: id, actor_id: "nikki.parker", reason: "  " }).ok).toBe(false);
    const result = sendBack(db, { response_item_id: id, actor_id: "nikki.parker", reason: "No source for the retention claim." });
    expect(result.ok && result.response_item.status).toBe("needs_source");
    expect(eventTypes(db)).toEqual(["response_item.sent_back"]);
  });
});

describe("triage", () => {
  it("orders by risk (AI plan 3.6), then weakest confidence", () => {
    const { db, items } = seed([
      { text: "no flags, strong", overall: 0.95 },
      { text: "amber only", flags: [flag("amber")], overall: 0.6 },
      { text: "red", flags: [flag("red"), flag("amber")] },
      { text: "scored by governance", risk_score: 4.5 },
      { text: "no flags, weak", overall: 0.4 },
      { text: "blocked", flags: [flag("blocked")] },
    ]);

    const order = triageQueue(db, items[0].item.rfp_id).map((row) => row.response_item.response_text);
    // An amber citation read is a sentence no source backs: new text, read before the rest.
    expect(order).toEqual(["blocked", "red", "amber only", "scored by governance", "no flags, weak", "no flags, strong"]);

    const scored = triageQueue(db, items[0].item.rfp_id)[3];
    expect(scored.risk_score).toBe(4.5);
    expect(triageQueue(db, items[0].item.rfp_id)[1].counts).toEqual({ blocked: 0, red: 1, amber: 1, green: 0 });
  });

  it("stands in for an unscored answer without a model call", () => {
    expect(riskFromFlags([flag("blocked")])).toBe(5);
    expect(riskFromFlags([flag("red")])).toBe(4);
    expect(riskFromFlags([flag("amber")])).toBe(3);
    expect(riskFromFlags([flag("green")])).toBe(1);
  });

  it("shows only the version a reviewer would act on", () => {
    const { db, items } = seed([{ text: "First." }]);
    editResponse(db, { response_item_id: items[0].item.response_item_id, response_text: "Second.", actor_id: "nikki.parker" });
    const queue = triageQueue(db, items[0].item.rfp_id);
    expect(queue).toHaveLength(1);
    expect(queue[0].response_item.version).toBe(2);
  });
});

describe("Expert questions", () => {
  it("runs the D3 check itself, so a blocked claim with no stored flag is still asked about and recorded", () => {
    const { db, items } = seed([{ text: "TSI is HITRUST certified." }]);
    const id = items[0].item.response_item_id;
    expect(approveResponse(db, { response_item_id: id, actor_id: "nikki.parker" })).toEqual({ ok: false, error: RED_ON_REVIEW });
    expect(approveResponse(db, { response_item_id: id, actor_id: "nikki.parker", over_doubts: true }).ok).toBe(true);
    const ev = db.select().from(workflow_events).all().find((e) => e.event_type === "response_item.approved");
    expect((ev?.metadata as { overridden_flags?: string[] }).overridden_flags).toHaveLength(1);
  });

  it("refuses a dispatch approval with nobody named", async () => {
    const { db, items } = seed([{ text: "Draft." }]);
    const drafted = await draftSmeQuestion(db, stubGateway(), { response_item_id: items[0].item.response_item_id, domain: "information_security", open_question: "q", correlation_id: "test" });
    if (!drafted.ok) throw new Error(drafted.error);
    expect(approveDispatch(db, { sme_question_id: drafted.question.sme_question_id, approved_by: "  " }).ok).toBe(false);
  });

  it("routes to the domain's primary owner, falls back to any owner, then says unassigned", async () => {
    const { db, items } = seed([{ text: "Draft." }]);
    addPerson(db, "Backup Person", "IT", "information_security", "contributor");
    const primary = addPerson(db, "Dani Smathers", "Client Audits", "information_security", "primary");
    addPerson(db, "Only Backup", "Operations", "implementation", "backup");

    expect(routeToOwner(db, "information_security")).toMatchObject({ person_id: primary.person_id, name: "Dani Smathers", department: "Client Audits", routing: "primary" });
    expect(routeToOwner(db, "implementation")).toMatchObject({ name: "Only Backup", routing: "backup" });
    expect(routeToOwner(db, "nobody_owns_this")).toMatchObject({ person_id: null, name: "Unassigned", routing: "unassigned" });

    const drafted = await draftSmeQuestion(db, stubGateway(), {
      response_item_id: items[0].item.response_item_id,
      domain: "information_security",
      open_question: "Does MFA cover every account?",
      correlation_id: "test",
    });
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    expect(drafted.question.sme_person_id).toBe(primary.person_id);
    expect(drafted.question.status).toBe("pending_dispatch_approval");
    expect(drafted.question.body).toBe("Hello,\n\nCan you confirm MFA coverage?\n\nThanks");
    // D-300: the end of the day the usual days away.
    expect(drafted.question.due_at).toBe(usualDueAt(policy.sme.default_question_due_days.value));
    expect(eventTypes(db)).toEqual(["sme_question.drafted"]);
  });

  it("starts the due clock at approval, and keeps a day a person picked while it waited", async () => {
    const { db, items } = seed([{ text: "Draft." }, { text: "Another." }]);
    addPerson(db, "Dani Smathers", "Client Audits", "information_security", "primary");
    const ask = async (i: number) => {
      const d = await draftSmeQuestion(db, stubGateway(), { response_item_id: items[i].item.response_item_id, domain: "information_security", open_question: "q", correlation_id: `test-${i}` });
      if (!d.ok) throw new Error(d.error);
      return d.question;
    };
    const stale = await ask(0);
    // Drafted four days ago: the date it carried is already past when someone approves.
    db.update(sme_questions).set({ due_at: new Date(Date.now() - 86_400_000).toISOString() }).where(eq(sme_questions.sme_question_id, stale.sme_question_id)).run();
    const approved = approveDispatch(db, { sme_question_id: stale.sme_question_id, approved_by: "nikki.parker" });
    if (!approved.ok) throw new Error(approved.error);
    expect(approved.question.due_at).toBe(usualDueAt(policy.sme.default_question_due_days.value));

    const chosen = await ask(1);
    const day = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    expect(setQuestionDue(db, { sme_question_id: chosen.sme_question_id, due: day, actor_id: "nikki.parker" }).ok).toBe(true);
    const kept = approveDispatch(db, { sme_question_id: chosen.sme_question_id, approved_by: "nikki.parker" });
    if (!kept.ok) throw new Error(kept.error);
    // Nine days out, not the three the policy would have given at approval.
    expect((Date.parse(kept.question.due_at!) - Date.now()) / 86_400_000).toBeGreaterThan(8);
  });

  it("takes the day picked on the send over the usual days and a day picked while it waited (D-300)", async () => {
    const { db, items } = seed([{ text: "Draft." }, { text: "Another." }]);
    addPerson(db, "Dani Smathers", "Client Audits", "information_security", "primary");
    const ask = async (i: number) => {
      const d = await draftSmeQuestion(db, stubGateway(), { response_item_id: items[i].item.response_item_id, domain: "information_security", open_question: "q", correlation_id: `pick-${i}` });
      if (!d.ok) throw new Error(d.error);
      return d.question;
    };
    const one = await ask(0);
    const picked = approveDispatch(db, { sme_question_id: one.sme_question_id, approved_by: "nikki.parker", due: dayAfter(1) });
    expect(picked.ok && picked.question.due_at).toBe(dueAtFor(dayAfter(1)));

    const two = await ask(1);
    expect(setQuestionDue(db, { sme_question_id: two.sme_question_id, due: dayAfter(9), actor_id: "nikki.parker" }).ok).toBe(true);
    const over = approveDispatch(db, { sme_question_id: two.sme_question_id, approved_by: "nikki.parker", due: dayAfter(2) });
    expect(over.ok && over.question.due_at).toBe(dueAtFor(dayAfter(2)));

    const late = await ask(0);
    expect(approveDispatch(db, { sme_question_id: late.sme_question_id, approved_by: "nikki.parker", due: dayAfter(-1) })).toEqual({ ok: false, error: "Pick today or a later day." });
  });

  it("passes a question to someone else, and stops the link made for the earlier expert", async () => {
    const { db, items } = seed([{ text: "Draft." }]);
    const dani = addPerson(db, "Dani Smathers", "Client Audits", "information_security", "primary");
    const teresa = addPerson(db, "Teresa Gill", "Compliance", "compliance", "primary");
    const d = await draftSmeQuestion(db, stubGateway(), { response_item_id: items[0].item.response_item_id, domain: "information_security", open_question: "q", correlation_id: "test" });
    if (!d.ok) throw new Error(d.error);
    const id = d.question.sme_question_id;
    expect(setQuestionExpert(db, { sme_question_id: id, sme_person_id: dani.person_id, actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: false });
    expect(setQuestionExpert(db, { sme_question_id: id, sme_person_id: "nobody", actor_id: "nikki.parker" }).ok).toBe(false);

    approveDispatch(db, { sme_question_id: id, approved_by: "nikki.parker" });
    const link = createReviewRequest(db, { target_type: "sme_question", target_id: id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", requested_action: d.question.subject, due_at: d.question.due_at });
    expect(link.ok).toBe(true);

    const moved = setQuestionExpert(db, { sme_question_id: id, sme_person_id: teresa.person_id, actor_id: "nikki.parker" });
    expect(moved).toMatchObject({ ok: true, changed: true, links_stopped: 1 });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, id)).get()).toMatchObject({ sme_person_id: teresa.person_id, status: "awaiting_response" });
    expect(db.select().from(review_requests).where(eq(review_requests.sme_question_id, id)).all().map((r) => r.status)).toEqual(["revoked"]);
    expect(eventTypes(db)).toContain("sme_question.expert_changed");
  });

  // D-210: a person rewords a drafted question; after the link is out the link shows the new words, and an answered one keeps its words.
  it("rewords a question until it is answered, and says when the link was out already", async () => {
    const { db, items } = seed([{ text: "Draft." }]);
    addPerson(db, "Dani Smathers", "Client Audits", "information_security", "primary");
    const d = await draftSmeQuestion(db, stubGateway(), { response_item_id: items[0].item.response_item_id, domain: "information_security", open_question: "q", correlation_id: "test" });
    if (!d.ok) throw new Error(d.error);
    const id = d.question.sme_question_id;
    expect(setQuestionWords(db, { sme_question_id: id, subject: "  MFA  coverage ", body: " Does MFA cover every admin account? ", actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: true, sent: false });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, id)).get()).toMatchObject({ subject: "MFA coverage", body: "Does MFA cover every admin account?" });
    expect(eventTypes(db)).toContain("sme_question.words_changed");
    expect(setQuestionWords(db, { sme_question_id: id, body: "Does MFA cover every admin account?", actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: false });
    expect(setQuestionWords(db, { sme_question_id: id, body: " ", actor_id: "nikki.parker" }).ok).toBe(false);
    expect(setQuestionWords(db, { sme_question_id: id, body: "x", actor_id: " " }).ok).toBe(false);

    approveDispatch(db, { sme_question_id: id, approved_by: "nikki.parker" });
    expect(setQuestionWords(db, { sme_question_id: id, body: "Does MFA cover every admin and service account?", actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: true, sent: true });
    db.update(sme_questions).set({ status: "answered" }).where(eq(sme_questions.sme_question_id, id)).run();
    expect(setQuestionWords(db, { sme_question_id: id, body: "Changed.", actor_id: "nikki.parker" })).toEqual({ ok: false, error: "This question is answered, so its words stay as they were asked." });
  });

  it("drops evidence ids the drafter echoed from what an expert reads", async () => {
    const { db, items } = seed([{ text: "Draft." }]);
    addPerson(db, "Dani Smathers", "Client Audits", "information_security", "primary");
    const d = await draftSmeQuestion(db, stubGateway(), { response_item_id: items[0].item.response_item_id, domain: "information_security", open_question: "Does MFA cover everyone? [3f2b8c1e-4d5a-4e6f-8a7b-9c0d1e2f3a4b]", correlation_id: "test" });
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    expect(`${d.question.subject} ${d.question.body}`).not.toMatch(/\[[0-9a-f]{8}-/);
  });

  it("approves the dispatch without touching the network", async () => {
    const { db, items } = seed([{ text: "Draft." }]);
    addPerson(db, "Dani Smathers", "Client Audits", "information_security", "primary");
    const drafted = await draftSmeQuestion(db, stubGateway(), { response_item_id: items[0].item.response_item_id, domain: "information_security", open_question: "q", correlation_id: "test" });
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Nothing in the review module sends.");
    });
    try {
      const approved = approveDispatch(db, { sme_question_id: drafted.question.sme_question_id, approved_by: "nikki.parker" });
      expect(approved.ok).toBe(true);
      if (!approved.ok) return;
      expect(approved.question.status).toBe("awaiting_response");
      expect(approved.question.dispatch_approved_by).toBe("nikki.parker");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }

    expect(approveDispatch(db, { sme_question_id: drafted.question.sme_question_id, approved_by: "nikki.parker" }).ok).toBe(false);
    expect(eventTypes(db)).toEqual(["sme_question.drafted", "sme_question.dispatch_approved"]);
  });

  it("asks the approver to name someone when nobody owns the subject area", async () => {
    const { db, items } = seed([{ text: "Draft." }]);
    const drafted = await draftSmeQuestion(db, stubGateway(), { response_item_id: items[0].item.response_item_id, domain: "nobody_owns_this", open_question: "q", correlation_id: "test" });
    if (!drafted.ok) throw new Error(drafted.error);
    expect(drafted.question.sme_person_id).toBeNull();
    const id = drafted.question.sme_question_id;
    expect(approveDispatch(db, { sme_question_id: id, approved_by: "nikki.parker" })).toMatchObject({ ok: false, error: "Choose who to ask first." });
    const dani = addPerson(db, "Dani Smathers", "Client Audits", "information_security", "primary");
    const approved = approveDispatch(db, { sme_question_id: id, approved_by: "nikki.parker", sme_person_id: dani.person_id });
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.question.sme_person_id).toBe(dani.person_id);
    expect(approved.question.status).toBe("awaiting_response");
  });

  it("marks an unanswered question overdue and leaves the row open", () => {
    const { db, items } = seed([{ text: "Draft." }]);
    const question = db
      .insert(sme_questions)
      .values({
        rfp_id: items[0].item.rfp_id,
        response_item_id: items[0].item.response_item_id,
        domain: "information_security",
        subject: "s",
        body: "b",
        status: "awaiting_response",
        due_at: "2020-01-01T00:00:00.000Z",
      })
      .returning()
      .get();

    const overdue = markOverdue(db);
    expect(overdue).toHaveLength(1);
    expect(overdue[0].status).toBe("overdue");
    expect(overdue[0].answered_at).toBeNull();
    expect(markOverdue(db)).toHaveLength(0);

    const answered = recordAnswer(db, { sme_question_id: question.sme_question_id, answer_text: "Yes, every account.", actor_id: "nikki.parker" });
    expect(answered.ok && answered.question.status).toBe("answered");
    expect(eventTypes(db)).toEqual(["sme_question.overdue", "sme_question.answered"]);
  });
});

describe("reviewer packets", () => {
  it("holds only the items in that person's domains", () => {
    const { db, items } = seed([
      { text: "Security answer.", reviews: ["Information Security and application owner: confirm the RBAC controls are current."] },
      { text: "Pricing answer.", reviews: ["Pricing owner: confirm the rate card."] },
      { text: "Nobody asked.", reviews: [] },
    ]);
    const dani = addPerson(db, "Dani Smathers", "Client Audits", "information_security", "primary");
    const ernest = addPerson(db, "Ernest Samuel", "Finance", "pricing", "primary");

    const packet = reviewerPacket(db, items[0].item.rfp_id, dani.person_id);
    expect(packet?.items.map((i) => i.response_item.response_text)).toEqual(["Security answer."]);
    expect(packet?.items[0].matched_domains).toEqual(["information_security"]);
    expect(packet?.items[0].requested_action).toEqual(["Information Security and application owner: confirm the RBAC controls are current."]);
    expect(packet?.items[0].evidence.map(evidenceWords)).toContain("Source: Library answer 0");
    expect(packet?.due_at).not.toBeNull();

    expect(reviewerPacket(db, items[0].item.rfp_id, ernest.person_id)?.items.map((i) => i.response_item.response_text)).toEqual(["Pricing answer."]);
    expect(eventTypes(db)).toEqual([]);
  });
});
