import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_statement_answers, expert_statements, people, requirements, response_items, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions } from "@/lib/ai-gateway/contracts";
import { expertQuestionFor } from "./review-packet";
import { createReviewRequest, recordExpertAnswer } from "./review-links";
import { heldToDraft, makeStatements, missingChoice, NO_DRAFT, ownStatementWords, sentLine, setStatements, statementLines, statementsFor, statementsView } from "./statements";

// D-338: an expert checks short statements with Yes, No or Change instead of writing the answer.

const T0 = new Date("2026-10-30T15:00:00.000Z");
const DRAFT = "TSI records every call. Recordings are kept for 36 months. Only quality staff may listen to a recording.";

function seed(status: "pending_dispatch_approval" | "awaiting_response" = "pending_dispatch_approval", draft: string | null = DRAFT) {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI" }).returning().get();
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe call recording.", normalized_requirement: "recording", category: "operations", source_label: "4.02" }).returning().get();
  if (draft) db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, version: 1, response_text: draft, retrieval_snapshot_id: "snap-1" }).run();
  const jen = db.insert(people).values({ name: "Jen Ortiz", department: "Operations" }).returning().get();
  const q = db
    .insert(sme_questions)
    .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, domain: "operations", sme_person_id: jen.person_id, subject: "Call recordings", body: "How long do we keep call recordings?", status })
    .returning()
    .get();
  return { db, rfp, jen, q };
}

/** A stand-in splitter that says what the test tells it to. */
function splitter(statements: Array<{ text: string; source: string }> | "fail") {
  const calls: GenerateOptions[] = [];
  const gateway = {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, _input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      if (task.id !== "AI-TASK-043") throw new Error("not in this test");
      calls.push(opts);
      const output = statements === "fail" ? { status: "cannot_complete_safely", failure: { code: "P001", message: "no" }, result: null } : { status: "ok", failure: null, result: { statements } };
      return {
        ai_run_id: "run-1",
        output: output as TOutput,
        provenance: { task_id: task.id, task_version: task.version, provider: "openai", model_id: "stub", prompt_hash: "stub", schema_version: "1.0.0", retrieval_snapshot_id: null, source_reference_ids: [], generated_at: T0.toISOString(), human_confirmed: false },
        usage: { input_tokens: 10, output_tokens: 10, cost_usd: 0.01, latency_ms: 1 },
      };
    },
    async judge() {
      throw new Error("not in this test");
    },
  } as AiGateway;
  return { gateway, calls };
}

const SPLIT = [
  { text: "TSI records every call.", source: "TSI records every call." },
  { text: "TSI keeps recordings for 36 months.", source: "Recordings are kept for 36 months." },
  { text: "TSI deletes recordings after a year.", source: "Recordings are deleted after a year." },
  { text: "Only quality staff may listen.", source: "only  quality staff may listen to a recording" },
];

const eventsOf = (db: Db, type: string) => db.select().from(workflow_events).where(eq(workflow_events.event_type, type as never)).all();

describe("statements an expert checks (D-338)", () => {
  it("keeps only statements whose source words are in the draft, without repeats, at most six", () => {
    expect(heldToDraft(SPLIT, DRAFT).map((s) => s.text)).toEqual(["TSI records every call.", "TSI keeps recordings for 36 months.", "Only quality staff may listen."]);
    expect(heldToDraft([...SPLIT, SPLIT[0]], DRAFT)).toHaveLength(3);
    const many = Array.from({ length: 9 }, (_, i) => ({ text: `Statement number ${i}.`, source: "TSI records every call." }));
    expect(heldToDraft(many, DRAFT)).toHaveLength(6);
  });

  it("makes statements from the draft before the question is sent, charged to the writer, and says who changed them", async () => {
    const { db, rfp, q } = seed();
    const { gateway, calls } = splitter(SPLIT);
    const made = await makeStatements(db, gateway, { rfp_id: rfp.rfp_id, sme_question_id: q.sme_question_id, actor_id: "neil", correlation_id: "c1", now: T0 });
    expect(made).toMatchObject({ ok: true, message: "Signet made 3 statements from the draft." });
    expect(calls[0]).toMatchObject({ spend_owner: "neil", rfp_id: rfp.rfp_id });
    const shown = statementsFor(db, q.sme_question_id);
    expect(shown.map((s) => [s.text, s.changed_by])).toEqual([
      ["TSI records every call.", null],
      ["TSI keeps recordings for 36 months.", null],
      ["Only quality staff may listen.", null],
    ]);
    expect(eventsOf(db, "sme_question.statements_set").at(-1)!.metadata).toMatchObject({ count: 3, removed: 0, made_by_signet: true, ai_run_id: "run-1" });

    // A writer edits one, removes one and adds one; Signet's own stays Signet's.
    const [a, b] = shown;
    const set = setStatements(db, { rfp_id: rfp.rfp_id, sme_question_id: q.sme_question_id, statements: [{ id: a.id, text: a.text }, { id: b.id, text: "TSI keeps recordings for 24 months." }, { id: null, text: "Agents cannot delete a recording." }], actor_id: "joanna", now: T0 });
    expect(set).toMatchObject({ ok: true, message: "Saved 3 statements." });
    expect(statementsFor(db, q.sme_question_id).map((s) => [s.text, s.changed_by, s.source !== null])).toEqual([
      ["TSI records every call.", null, true],
      ["TSI keeps recordings for 24 months.", "joanna", true],
      ["Agents cannot delete a recording.", "joanna", false],
    ]);
    expect(db.select().from(expert_statements).all().filter((r) => r.removed_at)).toHaveLength(1);
  });

  it("refuses to make statements with no draft, after the question is sent, on a failed run, or when nothing is in the draft", async () => {
    const none = seed("pending_dispatch_approval", null);
    expect(await makeStatements(none.db, splitter(SPLIT).gateway, { rfp_id: none.rfp.rfp_id, sme_question_id: none.q.sme_question_id, actor_id: "neil", correlation_id: "c" })).toEqual({ ok: false, message: NO_DRAFT });
    expect(statementsView(none.db, none.q)).toMatchObject({ can_make: true, draft: false, changeable: true });

    const sent = seed("awaiting_response");
    const r = await makeStatements(sent.db, splitter(SPLIT).gateway, { rfp_id: sent.rfp.rfp_id, sme_question_id: sent.q.sme_question_id, actor_id: "neil", correlation_id: "c" });
    expect(r).toMatchObject({ ok: false, message: "The expert already has this question. Write or edit the statements yourself." });
    // A writer may still write one by hand.
    expect(setStatements(sent.db, { rfp_id: sent.rfp.rfp_id, sme_question_id: sent.q.sme_question_id, statements: [{ text: "TSI keeps recordings for 36 months." }], actor_id: "neil" })).toMatchObject({ ok: true });
    expect(statementsView(sent.db, sent.q)).toMatchObject({ can_make: false, changeable: true });

    const failed = seed();
    expect(await makeStatements(failed.db, splitter("fail").gateway, { rfp_id: failed.rfp.rfp_id, sme_question_id: failed.q.sme_question_id, actor_id: "neil", correlation_id: "c" })).toMatchObject({ ok: false });
    const off = seed();
    expect(await makeStatements(off.db, splitter([SPLIT[2]]).gateway, { rfp_id: off.rfp.rfp_id, sme_question_id: off.q.sme_question_id, actor_id: "neil", correlation_id: "c" })).toMatchObject({ ok: false });
    expect(off.db.select().from(expert_statements).all()).toHaveLength(0);
  });

  it("refuses a writer's list that is too long, has an empty or long line, or names a statement not on the question", () => {
    const { db, rfp, q } = seed();
    const put = (statements: Array<{ id?: string | null; text: string }>) => setStatements(db, { rfp_id: rfp.rfp_id, sme_question_id: q.sme_question_id, statements, actor_id: "neil" });
    expect(put(Array.from({ length: 7 }, (_, i) => ({ text: `Statement ${i}` })))).toMatchObject({ ok: false, message: "A question takes at most 6 statements." });
    expect(put([{ text: "ok then" }, { text: " " }])).toMatchObject({ ok: false, message: "Write statement 2, or remove it." });
    expect(put([{ text: "x".repeat(301) }])).toMatchObject({ ok: false, message: "Statement 1 is too long. Keep it to one short sentence." });
    expect(put([{ id: "nope", text: "TSI records calls." }])).toMatchObject({ ok: false });
    expect(put([])).toMatchObject({ ok: true, message: "Removed the statements." });
  });

  it("records the expert's choices under their name, adds them to the answer, and shows the expert no source words", () => {
    const { db, rfp, jen, q } = seed("awaiting_response");
    setStatements(db, { rfp_id: rfp.rfp_id, sme_question_id: q.sme_question_id, statements: [{ text: "TSI records every call." }, { text: "TSI keeps recordings for 36 months." }, { text: "Agents may listen." }, { text: "Recordings are encrypted." }], actor_id: "neil" });
    const link = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "neil", now: T0 });
    if (!link.ok) throw new Error(link.message);
    const shown = expertQuestionFor(db, link.request).question!.statements;
    expect(shown).toHaveLength(4);
    expect(JSON.stringify(shown)).not.toContain("source");
    const [s1, s2, s3, s4] = shown;

    // A change with no words, and a statement from elsewhere, are refused and nothing is kept.
    expect(recordExpertAnswer(db, { token: link.token, answer_text: "", statements: [{ statement_id: s2.id, text: s2.text, answer: "change" }], now: T0 })).toMatchObject({ ok: false });
    expect(recordExpertAnswer(db, { token: link.token, answer_text: "", statements: [{ statement_id: "other", text: "TSI records every call.", answer: "yes" }], now: T0 })).toMatchObject({ ok: false });
    expect(db.select().from(expert_statement_answers).all()).toHaveLength(0);

    const done = recordExpertAnswer(db, {
      token: link.token,
      answer_text: "Ask Sam about storage.",
      statements: [
        { statement_id: s1.id, text: s1.text, answer: "yes" },
        { statement_id: s2.id, text: s2.text, answer: "change", correction: " TSI keeps recordings for 24 months. " },
        { statement_id: s3.id, text: s3.text, answer: "no" },
      ],
      now: T0,
    });
    expect(done).toMatchObject({ ok: true, message: "Sent. You said Yes to 1, No to 1 and changed 1." });
    expect(db.select().from(expert_statement_answers).all().every((a) => a.person_id === jen.person_id)).toBe(true);
    const after = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, q.sme_question_id)).get()!;
    expect(after.status).toBe("answered");
    expect(after.answer_text).toBe(
      [
        "Ask Sam about storage.",
        "",
        "Statements checked:",
        "Yes: TSI records every call.",
        'Changed: "TSI keeps recordings for 36 months." to "TSI keeps recordings for 24 months."',
        "No: Agents may listen.",
        "Not checked: Recordings are encrypted.",
      ].join("\n"),
    );
    const rows = statementsFor(db, q.sme_question_id);
    expect(ownStatementWords(after.answer_text!, rows)).toBe("Ask Sam about storage.");
    expect(rows.find((r) => r.id === s4.id)!.answer).toBeNull();
    expect(eventsOf(db, "sme_question.statements_answered")[0]).toMatchObject({ actor_id: jen.person_id, metadata: { yes: 1, no: 1, change: 1, not_checked: 1 } });
    // Once answered, a writer can no longer change them.
    expect(setStatements(db, { rfp_id: rfp.rfp_id, sme_question_id: q.sme_question_id, statements: [], actor_id: "neil" })).toMatchObject({ ok: false });
  });

  it("refuses a choice made on words a writer changed after the link went out", () => {
    const { db, rfp, jen, q } = seed("awaiting_response");
    setStatements(db, { rfp_id: rfp.rfp_id, sme_question_id: q.sme_question_id, statements: [{ text: "TSI keeps recordings for 36 months." }], actor_id: "neil" });
    const link = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "neil", now: T0 });
    if (!link.ok) throw new Error(link.message);
    const [seen] = expertQuestionFor(db, link.request).question!.statements;
    // The expert has the page open; a writer changes the words under the same statement.
    setStatements(db, { rfp_id: rfp.rfp_id, sme_question_id: q.sme_question_id, statements: [{ id: seen.id, text: "TSI keeps recordings for 7 years." }], actor_id: "neil" });
    expect(recordExpertAnswer(db, { token: link.token, answer_text: "", statements: [{ statement_id: seen.id, text: seen.text, answer: "yes" }], now: T0 })).toEqual({ ok: false, message: "These statements changed. Open the question again." });
    expect(db.select().from(expert_statement_answers).all()).toHaveLength(0);
    expect(db.select().from(sme_questions).get()!.status).toBe("awaiting_response");
  });

  it("lets words go without choices, and an answer with choices only", () => {
    const { db, rfp, jen, q } = seed("awaiting_response");
    setStatements(db, { rfp_id: rfp.rfp_id, sme_question_id: q.sme_question_id, statements: [{ text: "TSI records every call." }], actor_id: "neil" });
    const link = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: jen.person_id, requested_by: "neil", now: T0 });
    if (!link.ok) throw new Error(link.message);
    const [s1] = statementsFor(db, q.sme_question_id);
    expect(recordExpertAnswer(db, { token: link.token, answer_text: "", statements: [{ statement_id: s1.id, text: s1.text, answer: "yes" }], now: T0 })).toMatchObject({ ok: true, message: "Sent. You said Yes to 1." });
    expect(db.select().from(sme_questions).get()!.answer_text).toBe("Statements checked:\nYes: TSI records every call.");
  });
});

describe("the words for statements (D-338)", () => {
  it("leaves zero parts out of the line after Send", () => {
    expect(sentLine([{ answer: "yes" }, { answer: "yes" }, { answer: "no" }, { answer: "change" }])).toBe("Sent. You said Yes to 2, No to 1 and changed 1.");
    expect(sentLine([{ answer: "yes" }])).toBe("Sent. You said Yes to 1.");
    expect(sentLine([{ answer: "change" }, { answer: "change" }])).toBe("Sent. You changed 2.");
    expect(sentLine([{ answer: "no" }, { answer: "change" }])).toBe("Sent. You said No to 1 and changed 1.");
    expect(sentLine([])).toBe("Sent.");
  });

  it("names the first statement missing a choice, unless the expert wrote words", () => {
    const st = [
      { id: "a", position: 0 },
      { id: "b", position: 1 },
      { id: "c", position: 2 },
    ];
    expect(missingChoice(st, [{ statement_id: "a", answer: "yes" }], "")).toBe("Choose Yes, No or Change on statement 2 first.");
    expect(missingChoice(st, [{ statement_id: "a", answer: "yes" }], "Ask Sam.")).toBeNull();
    expect(missingChoice(st, [{ statement_id: "c", answer: "change", correction: " " }], "Ask Sam.")).toBe("Write what is right for statement 3 first.");
    expect(missingChoice(st, ["a", "b", "c"].map((id) => ({ statement_id: id, answer: "no" as const })), "")).toBeNull();
  });

  it("strips only the exact lines the choices added", () => {
    const rows = [{ text: "TSI records every call.", answer: { answer: "yes" as const, correction: null } }];
    expect(ownStatementWords(`Hello.\n\n${statementLines(rows)}`, rows)).toBe("Hello.");
    expect(ownStatementWords("Hello. Statements checked: none", rows)).toBe("Hello. Statements checked: none");
  });
});
