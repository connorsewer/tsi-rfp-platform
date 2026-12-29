import { editResponse, sendBack } from "@/lib/review/states";
import { kindsPhrase, personNote, revisedFrom, revisionNotes } from "./revise";
import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { buyer_questions, content_items, jobs, sme_questions, pre_decision_work_authorizations, requirements, response_items, rfp_opportunities, source_references, workflow_events } from "@/lib/domain/schema";
import { SpendCeilingError, type AiGateway, type AiRunResult, type AiTask, type GenerateOptions, type JudgeResult } from "@/lib/ai-gateway/contracts";
import { contentHash } from "@/lib/retrieve/import";
import { reindexAll } from "@/lib/retrieve/fts";
import { createRetrievalSnapshot } from "@/lib/retrieve/snapshot";
import { searchContent } from "@/lib/retrieve/search";
import { policy } from "@/config/policy";
import { frozenSlice, frozenSourcesFor } from "./sources";
import { PRE_DECISION_DRAFTING_TASK, draftDeclines, draftResponse, enforceFrozenCitations, formatConstraints, lobFilter, withYesNoSupport, draftingRefusal } from "./draft";
import { STALE_MS, withExpiry } from "@/lib/extract/jobs";
import { NOT_CHECKED, checkCitations, verdictFor } from "./citation-check";
import { REVIEWS, bandFor, routingFor } from "./confidence";
import { draftAll, requirementsNeedingDraft, stopDrafting } from "./batch";
import { summaryKind, summaryTooSoon } from "./summary";
import { expertReplyId } from "@/lib/retrieve/expert-replies";
import { trustFlags } from "@/lib/governance/trust";
import { loadEvidence } from "@/lib/evidence/load";
import { setRestricted } from "@/lib/library/restricted";
import { seedPeople } from "@/test/people";
import { answerDetail } from "@/lib/write/answers";

/** D-519: drafting waits for the pursue decision again, for this test only. */
const offBeforePursue = () => {
  vi.stubEnv("DRAFT_BEFORE_PURSUE", "off");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
};


const SOURCES = [
  { title: "Do you enforce multi-factor authentication?", body: "TSI uses Entrust Identity Guard for two-factor authentication for remote users." },
  { title: "Describe your role-based access control model", body: "Access is granted by role, on least privilege and need to know." },
];

const PROFILE = { source_support: 0.9, requirement_coverage: 0.95, freshness: 0.9, promise_risk: 0.9, overall: 0.9 };

function seed() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Draft test", issuer_name: "Province of Testing", line_of_business: "TSI_CANADA", lifecycle_state: "drafting" })
    .returning()
    .get();
  const ids = SOURCES.map(
    (s) =>
      db
        .insert(content_items)
        .values({
          title: s.title,
          content_type: "atomic_answer",
          content_text_or_reference: s.body,
          content_hash: contentHash(s.title, s.body),
          line_of_business_tags: ["TSI_CANADA"],
          domain_tags: ["information_security"],
          origin: "responsive_export",
          usage_count: 7,
        })
        .returning()
        .get().content_item_id,
  );
  reindexAll(db);
  const requirement = db
    .insert(requirements)
    .values({
      rfp_id: rfp.rfp_id,
      requirement_text: "Describe your multi-factor authentication and role-based access control.",
      normalized_requirement: "describe your multi-factor authentication and role-based access control.",
      category: "security",
      character_limit: 2000,
    })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id, requirement_id: requirement.requirement_id, content_ids: ids };
}

interface StubScript {
  /** Claims the model emits; `source_ids` are read literally so a test can cite a ghost. */
  claims?: Array<{ claim_text: string; source_ids: string[] }>;
  profile?: typeof PROFILE;
  /** Choice + probability the judge returns, per call. Cycles when shorter. */
  judge?: Array<{ choice: string; probability: number }>;
  calibrated?: boolean;
  failAfter?: number;
  /** Throw a plain Error (not the spend ceiling) after this many generate calls. */
  crashAfter?: number;
  /** Reranker score for every candidate. Without it the reranker gets no score and lexical order stands. */
  rerankScore?: number;
  /** The judge's coverage read. Without it the judge answers nothing and the drafter's number stands. */
  coverage?: number;
  /** The judge's likely-stale read for every cited source. Without it the drafter's freshness stands. */
  stale?: number;
  /** The subject area Jev picks for the answer's review. Without it there is no pick. */
  review?: { domain: string; probability: number };
  /** The judge's commits-TSI read (D-044). Without it there is no read. */
  binding?: number;
  decline?: boolean;
  /** Called on each generate, e.g. to press Stop mid-run. */
  onGenerate?: (n: number) => void;
}

function stubGateway(script: StubScript = {}): AiGateway & { generateCalls: GenerateOptions[]; inputs: unknown[]; judgeStates: Array<Record<string, unknown>> } {
  const generateCalls: GenerateOptions[] = [];
  const inputs: unknown[] = [];
  const judgeStates: Array<Record<string, unknown>> = [];
  let judgeIndex = 0;
  return {
    generateCalls,
    inputs,
    judgeStates,
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      // D-080: retrieval's question expansion is not a drafting call; it finds nothing extra here.
      if (task.id === "AI-TASK-013") throw new Error("no expansion in this test");
      generateCalls.push(opts);
      inputs.push(input);
      script.onGenerate?.(generateCalls.length);
      if (script.failAfter !== undefined && generateCalls.length > script.failAfter) throw new SpendCeilingError("openai", 10.5, 10);
      if (script.crashAfter !== undefined && generateCalls.length > script.crashAfter) throw new Error("The OpenAI provider refused the call: 503");
      const claims = (script.claims ?? [{ claim_text: "TSI uses two-factor authentication for remote users.", source_ids: opts.source_reference_ids ?? [] }]).map((c) => ({
        ...c,
        support_class: "direct_source" as const,
      }));
      const output = script.decline
        ? { status: "cannot_complete_safely", failure: { reason_code: "insufficient_sources", summary: "The sources do not say how long records are kept." }, result: null }
        : {
        status: "ok",
        failure: null,
        result: {
          response_text: claims.map((c) => c.claim_text).join(" "),
          claims,
          confidence_profile: script.profile ?? PROFILE,
          unsupported_inferences: [],
          required_domain_reviews: ["information_security"],
          open_questions: ["Which MFA methods does the client accept?"],
        },
      };
      return {
        ai_run_id: `stub-${task.id}-${generateCalls.length}`,
        output: output as TOutput,
        provenance: {
          task_id: task.id,
          task_version: task.version,
          provider: "openai",
          model_id: "stub",
          prompt_hash: "stub",
          schema_version: "1.0.0",
          retrieval_snapshot_id: opts.retrieval_snapshot_id ?? null,
          source_reference_ids: opts.source_reference_ids ?? [],
          generated_at: new Date().toISOString(),
          human_confirmed: false,
        },
        usage: { input_tokens: 100, output_tokens: 20, cost_usd: 0.01, latency_ms: 1 },
      };
    },
    async judge(state, questions): Promise<JudgeResult> {
      if (questions.every((q) => q.kind === "score")) {
        const answers = script.rerankScore === undefined ? [] : questions.map((q) => ({ kind: "score" as const, id: q.id, score: script.rerankScore! }));
        return { adapter: "typesafe", calibrated: true, answers, usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "stub-rerank" };
      }
      if (questions.every((q) => q.id === "binding")) {
        const answers = script.binding === undefined ? [] : questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: script.binding! }));
        return { adapter: "typesafe", calibrated: true, answers, usage: { input_tokens: 5, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "stub-binding" };
      }
      if (questions.some((q) => q.id === "review")) {
        const read = (id: string, p: number | undefined) => (p === undefined ? [] : [{ kind: "noul" as const, id, probability: p }]);
        const review = script.review === undefined ? [] : [{ kind: "choice" as const, id: "review", choice: script.review.domain, probabilities: { [script.review.domain]: script.review.probability } }];
        const answers = [...read("coverage", script.coverage), ...read("binding", script.binding), ...review];
        return { adapter: "typesafe", calibrated: true, answers, usage: { input_tokens: 5, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "stub-draft-read" };
      }
      if (questions.every((q) => q.kind === "noul")) {
        const answers = script.coverage === undefined ? [] : questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: script.coverage! }));
        return { adapter: "typesafe", calibrated: true, answers, usage: { input_tokens: 5, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "stub-coverage" };
      }
      if (questions.every((q) => q.id === "stale")) {
        const answers =
          script.stale === undefined
            ? []
            : questions.map((q) => ({ kind: "choice" as const, id: q.id, choice: script.stale! >= 0.5 ? "likely_stale" : "current", probabilities: { likely_stale: script.stale!, current: 1 - script.stale! } }));
        return { adapter: "typesafe", calibrated: true, answers, usage: { input_tokens: 5, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "stub-stale" };
      }
      judgeStates.push(state);
      const scripted = script.judge?.[judgeIndex % (script.judge.length || 1)] ?? { choice: "supports", probability: 0.95 };
      judgeIndex += 1;
      return {
        adapter: script.calibrated === false ? "llm-fallback" : "typesafe",
        calibrated: script.calibrated ?? true,
        answers: questions.map((q) => ({ kind: "choice" as const, id: q.id, choice: scripted.choice, probabilities: { [scripted.choice]: scripted.probability } })),
        usage: { input_tokens: 10, output_tokens: 2, cost_usd: 0.0001, latency_ms: 1 },
        ai_run_id: `stub-judge-${judgeIndex}`,
      };
    },
  };
}

describe("frozenSourcesFor", () => {
  it("excludes a source whose text changed since the snapshot and reports it", () => {
    const { db, rfp_id, requirement_id, content_ids } = seed();
    const hits = searchContent(db, { query: "multi-factor authentication role-based access", limit: 10 });
    const snapshot = createRetrievalSnapshot(db, { rfp_id, requirement_id, query: "q", hits });
    expect(frozenSourcesFor(db, snapshot.retrieval_snapshot_id).sources).toHaveLength(2);

    db.update(content_items).set({ content_hash: "changed-since-the-snapshot" }).where(eq(content_items.content_item_id, content_ids[0])).run();
    const frozen = frozenSourcesFor(db, snapshot.retrieval_snapshot_id);
    expect(frozen.ids).not.toContain(content_ids[0]);
    expect(frozen.stale.map((s) => s.content_item_id)).toEqual([content_ids[0]]);
    expect(frozen.sources[0].source_object_type).toBe("content_item");
  });
});

describe("enforceFrozenCitations", () => {
  it("drops an id outside the frozen set and marks the claim unsupported", () => {
    const { claims, rejected, unsupported } = enforceFrozenCitations(
      [
        { claim_text: "In the set.", source_ids: ["a"], support_class: "direct_source" },
        { claim_text: "Invented.", source_ids: ["a", "ghost"], support_class: "direct_source" },
      ],
      ["a"],
    );
    expect(claims[0].support_class).toBe("direct_source");
    expect(claims[1]).toEqual({ claim_text: "Invented.", source_ids: ["a"], support_class: "unsupported" });
    expect(rejected).toEqual(["ghost"]);
    expect(unsupported).toEqual(["Invented."]);
  });
});

describe("yes/no answers carry their support", () => {
  const id = "9d4bc1b3-dbb6-4856-bb5b-b9a5b42df36d";
  const claims = [
    { claim_text: "The requirement asks for a licence.", source_ids: [], support_class: "unsupported" as const },
    { claim_text: "TSI Canada holds Saskatchewan Collection Agent Licence No. SK-CA-2291.", source_ids: [id], support_class: "direct_source" as const },
  ];
  it("adds the first supported claim, cited, after a bare Yes or No", () => {
    expect(withYesNoSupport("Yes.", claims, "yes_no")).toBe(`Yes. TSI Canada holds Saskatchewan Collection Agent Licence No. SK-CA-2291. [${id}]`);
    expect(withYesNoSupport(" no ", claims, "yes_no")).toBe(`no. TSI Canada holds Saskatchewan Collection Agent Licence No. SK-CA-2291. [${id}]`);
  });
  it("leaves an answer that already says why, other types, and a bare answer with no support", () => {
    expect(withYesNoSupport(`Yes. TSI holds it. [${id}]`, claims, "yes_no")).toBe(`Yes. TSI holds it. [${id}]`);
    expect(withYesNoSupport("Yes.", claims, "narrative")).toBe("Yes.");
    expect(withYesNoSupport("Yes.", claims.slice(0, 1), "yes_no")).toBe("Yes.");
  });
  it("tells the drafter", () => {
    expect(formatConstraints({ response_type: "yes_no", character_limit: null, page_limit: null, answer_slot: null } as never)).toContain("A bare Yes or No is not an answer.");
    expect(formatConstraints({ response_type: "narrative", character_limit: null, page_limit: 2, answer_slot: null } as never)).toContain("Hard limit 2 pages, about 900 words.");
    // D-333: the drafter supports the box a person marked, and never marks one.
    const boxes = { response_type: "checkbox", requirement_text: "Less than the MSA? All \u2610 None \u2610 Some \u2610", character_limit: null, page_limit: null, answer_slot: null };
    expect(formatConstraints({ ...boxes, options_chosen: ["None"] } as never)).toContain("TSI marks the box for None;");
    expect(formatConstraints({ ...boxes, options_chosen: null } as never)).toContain("The question's boxes are All, None, Some. A writer marks the box: never name the option TSI chooses.");
  });
});

describe("draftResponse", () => {
  it("writes a cited draft, one source_references row per cited item, and the event", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const result = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    expect(result.status).toBe("ok");
    const row = result.response_item!;
    expect(row.version).toBe(1);
    expect(row.status).toBe("drafted");
    expect(row.source_content_item_ids.length).toBe(2);
    expect(row.retrieval_snapshot_id).toBe(result.retrieval_snapshot_id);

    const refs = db.select().from(source_references).all();
    expect(refs).toHaveLength(2);
    expect(refs[0].locator_type).toBe("whole_document");
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id)).get()!.status).toBe("drafted");
    const events = db.select().from(workflow_events).all().map((e) => e.event_type);
    expect(events).toContain("retrieval.snapshot_created");
    expect(events).toContain("response_item.drafted");
  });

  it("puts the buyer's name in the client merge field and lists a blank left to fill (D-045)", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const result = await draftResponse(db, stubGateway({ claims: [{ claim_text: "TSI serves [Client Name] with XXX agents.", source_ids: [] }] }), { rfp_id, requirement_id, correlation_id: "c1" });
    const row = result.response_item!;
    expect(row.response_text).toBe("TSI serves Province of Testing with XXX agents.");
    expect(row.unsupported_inferences).toContain("The draft still has a blank to fill before it goes out: XXX");
  });

  it("keeps the cells a person filled beside the answer on a redraft (D-563)", async () => {
    const { db, rfp_id, requirement_id } = seed();
    await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    db.update(response_items).set({ fields: { C4: "Second reference" } }).where(eq(response_items.requirement_id, requirement_id)).run();
    const second = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c2" });
    expect([second.response_item!.version, second.response_item!.fields]).toEqual([2, { C4: "Second reference" }]);
  });

  it("downgrades a claim that cites outside the frozen set and increments the version", async () => {
    const { db, rfp_id, requirement_id } = seed();
    await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const second = await draftResponse(
      db,
      stubGateway({ claims: [{ claim_text: "TSI holds a HITRUST certification.", source_ids: ["not-in-the-frozen-set"] }] }),
      { rfp_id, requirement_id, correlation_id: "c2" },
    );
    const row = second.response_item!;
    expect(row.version).toBe(2);
    expect(row.claims[0].support_class).toBe("unsupported");
    expect(row.claims[0].source_ids).toEqual([]);
    expect(row.source_content_item_ids).toEqual([]);
    expect(row.unsupported_inferences).toContain("TSI holds a HITRUST certification.");
    expect(second.rejected_source_ids).toEqual(["not-in-the-frozen-set"]);
  });

  it("routes a weak profile to review without ever approving it", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const result = await draftResponse(db, stubGateway({ profile: { ...PROFILE, promise_risk: 0.4 } }), { rfp_id, requirement_id, correlation_id: "c1" });
    expect(result.response_item!.status).toBe("needs_domain_review");
    expect(result.response_item!.required_domain_reviews).toContain("ops_or_legal_review");
  });
});

describe("restricted library entries (D-141)", () => {
  it("lets the drafter cite one, tells it why, and labels the draft for the reviewer", async () => {
    const { db, rfp_id, requirement_id, content_ids } = seed();
    expect(setRestricted(db, { content_item_id: content_ids[0], restricted: true, reasons: ["client_contacts"], actor_id: "nikki.parker" }).ok).toBe(true);
    const gw = stubGateway();
    const result = await draftResponse(db, gw, { rfp_id, requirement_id, correlation_id: "c1" });
    const row = result.response_item!;
    expect(row.source_content_item_ids).toContain(content_ids[0]);

    const input = gw.inputs.at(-1) as { source_standing: Array<{ id: string; restricted?: string }> };
    expect(input.source_standing.find((s) => s.id === content_ids[0])?.restricted).toBe("a client reference with named contacts");
    expect(input.source_standing.filter((s) => s.restricted)).toHaveLength(1);

    const flags = trustFlags(db, row).filter((f) => f.kind === "restricted_source");
    expect(flags).toEqual([expect.objectContaining({ verdict: "amber", source_id: content_ids[0], detail: expect.stringMatching(/restricted library entry: a client reference with named contacts/) })]);
    expect(answerDetail(db, rfp_id, requirement_id)!.item!.restricted).toEqual([expect.objectContaining({ id: content_ids[0], words: "a client reference with named contacts" })]);

    // Lifted: the label goes with it, read live.
    setRestricted(db, { content_item_id: content_ids[0], restricted: false, actor_id: "nikki.parker" });
    expect(trustFlags(db, row).some((f) => f.kind === "restricted_source")).toBe(false);
    expect(answerDetail(db, rfp_id, requirement_id)!.item!.restricted).toEqual([]);
  });
});

describe("expert replies as sources (gaps item 1)", () => {
  function withReply(filed = false) {
    const seeded = seed();
    const { db, rfp_id, requirement_id } = seeded;
    const q = db
      .insert(sme_questions)
      .values({ rfp_id, requirement_id, domain: "information_security", subject: "MFA roles", body: "Which roles need MFA?", status: "answered", answer_text: "All admins and every remote user.", answered_at: "2026-09-20T12:00:00Z" })
      .returning()
      .get();
    // Another question's reply is not this one's source.
    db.insert(sme_questions).values({ rfp_id, requirement_id: null, domain: "pricing", subject: "Rates", body: "?", status: "answered", answer_text: "18%." }).run();
    if (filed)
      db.insert(content_items)
        .values({ title: "MFA roles", content_type: "atomic_answer", content_text_or_reference: "All admins.", content_hash: "h", origin: "sme_answer", origin_ref: q.sme_question_id })
        .run();
    return { ...seeded, reply_id: expertReplyId(q.sme_question_id), sme_question_id: q.sme_question_id };
  }

  it("freezes the reply first, lets a claim cite it, and never approves it", async () => {
    const { db, rfp_id, requirement_id, reply_id, sme_question_id } = withReply();
    const result = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const frozen = frozenSourcesFor(db, result.retrieval_snapshot_id!);
    expect(frozen.ids[0]).toBe(reply_id);
    expect(frozen.used[0]).toMatchObject({ title: "Expert reply, 2026-09-20", stale: false });
    expect(frozen.used[0].body).toContain("All admins and every remote user.");

    const row = result.response_item!;
    expect(row.source_content_item_ids).toContain(reply_id);
    const ref = db.select().from(source_references).where(eq(source_references.source_object_type, "sme_question")).get()!;
    expect(ref.source_object_id).toBe(sme_question_id);
    const flag = trustFlags(db, row).find((f) => f.source_id === reply_id)!;
    expect(flag.verdict).toBe("amber");
    expect(flag.detail).toMatch(/is not in the library yet/);
    const ev = loadEvidence(db, { kind: "item", id: reply_id, context: row.response_item_id });
    expect(ev).toMatchObject({ kind: "item", item: { origin: "sme_reply", title: "Expert reply, 2026-09-20" }, answer: { rank: 1 } });

    // The expert's words change: the frozen reply is stale, not silently re-read.
    db.update(sme_questions).set({ answer_text: "Only admins." }).where(eq(sme_questions.sme_question_id, sme_question_id)).run();
    expect(frozenSourcesFor(db, result.retrieval_snapshot_id!).stale.map((s) => s.content_item_id)).toEqual([reply_id]);
  });

  it("gives way to the library entry once the reply is filed", async () => {
    const { db, rfp_id, requirement_id, reply_id } = withReply(true);
    const result = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    expect(frozenSourcesFor(db, result.retrieval_snapshot_id!).ids).not.toContain(reply_id);
  });
});

describe("bandFor and routingFor", () => {
  it("bands on the fixed thresholds", () => {
    expect([bandFor(0.59), bandFor(0.6), bandFor(0.8)]).toEqual(["low", "medium", "high"]);
  });

  it("names one review per threshold it misses", () => {
    expect(routingFor(PROFILE, policy)).toMatchObject({ required_reviews: [], status: "drafted" });
    const weak = routingFor({ source_support: 0.7, requirement_coverage: 0.5, freshness: 0.5, promise_risk: 0.5, overall: 0.5 }, policy);
    expect(weak.required_reviews).toEqual(["domain_review", "content_owner_review", "ops_or_legal_review", "return_to_drafting"]);
    expect(weak.status).toBe("needs_domain_review");
    expect(weak.reasons[0].because).toContain("0.80");
  });

  it("keeps each dimension separate: one weak number routes on its own", () => {
    expect(routingFor({ ...PROFILE, freshness: 0.6 }, policy).required_reviews).toEqual(["content_owner_review"]);
  });
});

describe("checkCitations", () => {
  const accept = policy.drafting.citation_check_accept.value;

  it("maps the judge's choice and probability to a verdict", () => {
    expect(verdictFor("supports", 0.95, accept)).toBe("green");
    expect(verdictFor("contradicts", 0.95, accept)).toBe("red");
    expect(verdictFor("says_nothing", 0.99, accept)).toBe("amber");
    expect(verdictFor("supports", 0.5, accept)).toBe("amber");
    expect(verdictFor("contradicts", 0.5, accept)).toBe("amber");
  });

  it("reads each sentence against its best-matching source, carries the calibrated flag and sets source support", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const gateway = stubGateway();
    const result = await checkCitations(db, gateway, drafted.response_item!.response_item_id, "c1");
    // One sentence; only the MFA source shares its words, so only that pair is read.
    expect(result.flags).toHaveLength(1);
    expect(result.flags.every((f) => f.kind === "citation_check" && f.verdict === "green" && f.calibrated === true)).toBe(true);
    expect(result.flags[0].detail).toContain("supports");
    expect(result.source_support).toBe(1);
    expect(Object.keys(gateway.judgeStates[0])).toEqual(["claim", "source_passage"]);
    const row = db.select().from(response_items).where(eq(response_items.response_item_id, drafted.response_item!.response_item_id)).get()!;
    expect(row.confidence_profile!.source_support).toBe(1);
  });

  it("goes amber on low confidence and says the probability is estimated", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const result = await checkCitations(
      db,
      stubGateway({ judge: [{ choice: "supports", probability: 0.4 }], calibrated: false }),
      drafted.response_item!.response_item_id,
      "c1",
    );
    expect(result.flags.map((f) => f.verdict)).toEqual(["amber"]);
    expect(result.flags[0].calibrated).toBe(false);
    expect(result.flags[0].detail).toContain("estimated");
    expect(result.source_support).toBe(0);
    const row = db.select().from(response_items).where(eq(response_items.response_item_id, drafted.response_item!.response_item_id)).get()!;
    expect(row.status).toBe("needs_domain_review");
  });

  it("one failed read marks that sentence Not checked and keeps the rest", async () => {
    const { db, rfp_id, requirement_id, content_ids } = seed();
    const drafted = await draftResponse(
      db,
      stubGateway({
        claims: [
          { claim_text: "TSI uses two-factor authentication for remote users.", source_ids: [content_ids[0]] },
          { claim_text: "Access is granted by role on least privilege.", source_ids: [content_ids[1]] },
        ],
      }),
      { rfp_id, requirement_id, correlation_id: "c1" },
    );
    const ok = stubGateway();
    let n = 0;
    const flaky = {
      ...ok,
      judge: async (...args: Parameters<typeof ok.judge>) => {
        if ("claim" in args[0] && n++ === 0) throw new Error("The fact checker timed out");
        return ok.judge(...args);
      },
    };
    const result = await checkCitations(db, flaky, drafted.response_item!.response_item_id, "c1");
    expect(result.flags.filter((f) => f.detail === NOT_CHECKED)).toHaveLength(1);
    expect(result.flags.filter((f) => f.verdict === "green")).toHaveLength(1);
  });

  it("caps the sources it checks per claim at three", async () => {
    const { db, rfp_id, requirement_id, content_ids } = seed();
    const drafted = await draftResponse(
      db,
      stubGateway({ claims: [{ claim_text: "One claim, four citations.", source_ids: [...content_ids, ...content_ids] }] }),
      { rfp_id, requirement_id, correlation_id: "c1" },
    );
    const gateway = stubGateway();
    await checkCitations(db, gateway, drafted.response_item!.response_item_id, "c1");
    expect(gateway.judgeStates.length).toBeLessThanOrEqual(3);
  });

  it("takes requirement coverage from the judge and routes on it", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const result = await checkCitations(db, stubGateway({ coverage: 0.1, binding: 0.9 }), drafted.response_item!.response_item_id, "c1");
    expect(result.requirement_coverage).toBe(0.1);
    // One sentence-source pair, one joint coverage and commits-TSI read, one stale read per source read.
    expect(result.calls).toBe(3);
    const row = db.select().from(response_items).where(eq(response_items.response_item_id, drafted.response_item!.response_item_id)).get()!;
    expect(row.confidence_profile!.requirement_coverage).toBe(0.1);
    expect(row.status).toBe("needs_domain_review");
    expect(row.required_domain_reviews).toContain("return_to_drafting");
    expect(row.required_domain_reviews).toContain("information_security");
  });

  it("clears a return-to-drafting the drafter's own grade caused once the judge reads full coverage", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway({ profile: { ...PROFILE, requirement_coverage: 0.5 } }), { rfp_id, requirement_id, correlation_id: "c1" });
    expect(drafted.response_item!.required_domain_reviews).toContain("return_to_drafting");
    const result = await checkCitations(db, stubGateway({ coverage: 0.97 }), drafted.response_item!.response_item_id, "c1");
    expect(result.requirement_coverage).toBe(0.97);
    const row = db.select().from(response_items).where(eq(response_items.response_item_id, drafted.response_item!.response_item_id)).get()!;
    expect(row.required_domain_reviews).not.toContain("return_to_drafting");
    expect(row.required_domain_reviews).toContain("information_security");
  });

  it("adds the subject area the fact checker picks to the reviews, once, and only at or above the line", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const id = drafted.response_item!.response_item_id;
    const reviews = () => db.select().from(response_items).where(eq(response_items.response_item_id, id)).get()!.required_domain_reviews;
    await checkCitations(db, stubGateway({ coverage: 0.9, review: { domain: "information_security", probability: 0.9 } }), id, "c1");
    expect(reviews().filter((r) => r.includes("security"))).toEqual(["information_security"]);
    await checkCitations(db, stubGateway({ coverage: 0.9, review: { domain: "legal", probability: 0.3 } }), id, "c1");
    expect(reviews()).not.toContain("legal");
    await checkCitations(db, stubGateway({ coverage: 0.9, review: { domain: "legal", probability: 0.8 } }), id, "c1");
    expect(reviews()).toContain("legal");
  });

  it("keeps the drafter's coverage when the judge gives no read", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const result = await checkCitations(db, stubGateway(), drafted.response_item!.response_item_id, "c1");
    expect(result.requirement_coverage).toBeNull();
    const row = db.select().from(response_items).where(eq(response_items.response_item_id, drafted.response_item!.response_item_id)).get()!;
    expect(row.confidence_profile!.requirement_coverage).toBe(PROFILE.requirement_coverage);
  });

  it("reads a sentence the drafter never listed, and replaces the old claims after an edit (AI plan phase 1)", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const edited = editResponse(db, {
      response_item_id: drafted.response_item!.response_item_id,
      response_text: `${drafted.response_item!.response_text} We guarantee a 99.99% uptime SLA with service credits for every client.`,
      actor_id: "nikki.parker",
    });
    expect(edited.ok && edited.response_item.claims).toEqual([]);
    const id = edited.ok ? edited.response_item.response_item_id : "";
    const result = await checkCitations(db, stubGateway(), id, "c2");
    const row = db.select().from(response_items).where(eq(response_items.response_item_id, id)).get()!;
    expect(row.claims.map((c) => c.claim_text)).toEqual(["TSI uses two-factor authentication for remote users.", "We guarantee a 99.99% uptime SLA with service credits for every client."]);
    const added = result.flags.find((f) => f.claim_text.startsWith("We guarantee"))!;
    expect(added.verdict).toBe("amber");
    expect(added.detail).toMatch(/New text/);
    // An edited version has no drafter profile, and this stub gives no coverage read, so none is
    // built: a read that never came isn't a coverage of 0 that sends the answer back.
    expect(row.confidence_profile).toBeNull();
    expect(row.required_domain_reviews).not.toContain("return_to_drafting");
  });

  it("counts a sentence one source supports and another contradicts as contradicted", async () => {
    const { db, rfp_id, requirement_id, content_ids } = seed();
    const drafted = await draftResponse(
      db,
      stubGateway({ claims: [{ claim_text: "Access is granted by role on least privilege and two-factor authentication.", source_ids: content_ids }] }),
      { rfp_id, requirement_id, correlation_id: "c1" },
    );
    const ok = stubGateway();
    let n = 0;
    const split = {
      ...ok,
      judge: async (...args: Parameters<typeof ok.judge>) => {
        if ("claim" in args[0] && n++ === 1) {
          return { adapter: "typesafe" as const, calibrated: true, answers: [{ kind: "choice" as const, id: "citation", choice: "contradicts", probabilities: { contradicts: 0.95, supports: 0.03, says_nothing: 0.02 } }], usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "x" };
        }
        return ok.judge(...args);
      },
    };
    const result = await checkCitations(db, split, drafted.response_item!.response_item_id, "c1");
    expect(result.flags.filter((f) => f.kind === "citation_check" && !f.detail.includes("out of date")).map((f) => f.verdict)).toEqual(["red"]);
    expect(result.source_support).toBe(0);
  });

  it("names a source the fact checker reads as out of date and sends the draft to its content owner", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const result = await checkCitations(db, stubGateway({ stale: 0.99 }), drafted.response_item!.response_item_id, "c1");
    const staleFlags = result.flags.filter((f) => f.detail.includes("out of date"));
    expect(staleFlags).toHaveLength(1);
    expect(staleFlags.every((f) => f.verdict === "amber" && f.probability === 0.99)).toBe(true);
    const row = db.select().from(response_items).where(eq(response_items.response_item_id, drafted.response_item!.response_item_id)).get()!;
    expect(row.confidence_profile!.freshness).toBeCloseTo(0.01);
    expect(row.status).toBe("needs_domain_review");
    expect(row.required_domain_reviews).toContain(REVIEWS.content_owner);
    // The claims themselves are still supported.
    expect(result.source_support).toBe(1);
  });

  it("leaves freshness alone on a stale read below the line", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const result = await checkCitations(db, stubGateway({ stale: policy.drafting.stale_read_accept.value - 0.1 }), drafted.response_item!.response_item_id, "c1");
    expect(result.flags.some((f) => f.detail.includes("out of date"))).toBe(false);
    const row = db.select().from(response_items).where(eq(response_items.response_item_id, drafted.response_item!.response_item_id)).get()!;
    expect(row.confidence_profile!.freshness).toBe(PROFILE.freshness);
    expect(row.required_domain_reviews).not.toContain(REVIEWS.content_owner);
  });
});

describe("draftAll", () => {
  function seedQueue(): { db: Db; rfp_id: string } {
    const { db, rfp_id } = seed();
    for (const text of ["Describe your encryption at rest.", "Describe your incident response.", "Describe your retention schedule."]) {
      db.insert(requirements).values({ rfp_id, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "security" }).run();
    }
    return { db, rfp_id };
  }

  it("drafts up to the limit, skips nothing it already drafted, and records progress", async () => {
    const { db, rfp_id } = seedQueue();
    const result = await draftAll(db, stubGateway(), rfp_id, "c1", { limit: 2 });
    expect(result.drafted).toBe(2);
    expect(result.remaining).toBe(2);
    const job = db.select().from(jobs).where(eq(jobs.job_id, result.job_id)).get()!;
    expect(job.status).toBe("succeeded");
    expect(job.progress).toBe(1);
    // A second run picks up where the first stopped.
    expect((await draftAll(db, stubGateway(), rfp_id, "c2", { limit: 1 })).remaining).toBe(1);
  });

  it("drafts a question asked twice in other words once, and copies it to the other (D-124)", async () => {
    const { db, rfp_id } = seed();
    for (const [i, text] of ["Describe your encryption at rest.", "Please describe your encryption at rest."].entries()) {
      db.insert(requirements).values({ rfp_id, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "security", ordinal: 10 + i }).run();
    }
    const gw = stubGateway();
    const result = await draftAll(db, gw, rfp_id, "c1");
    expect(result.drafted).toBe(3);
    expect(gw.generateCalls).toHaveLength(2);
    const copies = db.select().from(response_items).where(eq(response_items.rfp_id, rfp_id)).all().filter((r) => r.change_history.at(-1)?.action === "copied_from_same_question");
    expect(copies).toHaveLength(1);
    expect(copies[0].status).not.toBe("approved");
  });

  it("stops cleanly on the spend ceiling and says how many are left", async () => {
    const { db, rfp_id } = seedQueue();
    const result = await draftAll(db, stubGateway({ failAfter: 1 }), rfp_id, "c1", { limit: 4 });
    expect(result.drafted).toBe(1);
    expect(result.stopped_reason).toContain("spend limit");
    expect(result.stopped_reason).toContain("3 of 4");
    expect(result.remaining).toBe(3);
    const job = db.select().from(jobs).where(eq(jobs.job_id, result.job_id)).get()!;
    expect(job.status).toBe("failed");
    expect(job.error).toContain("spend limit");
  });

  it("keeps each decline and skips it next run, without the reason code", async () => {
    const { db, rfp_id } = seedQueue();
    const first = await draftAll(db, stubGateway({ decline: true }), rfp_id, "c1");
    expect(first.drafted).toBe(0);
    expect(first.skipped[0].reason).toBe("The sources do not say how long records are kept.");
    const declines = draftDeclines(db, rfp_id);
    expect(declines.size).toBe(4);
    expect(requirementsNeedingDraft(db, rfp_id)).toHaveLength(0);
    const again = stubGateway();
    await draftAll(db, again, rfp_id, "c2");
    expect(again.generateCalls).toHaveLength(0);
  });

  it("Stop ends the run between drafts and keeps what it drafted", async () => {
    const { db, rfp_id } = seedQueue();
    const job_id = db.insert(jobs).values({ kind: "drafting", rfp_id, correlation_id: "c1", status: "running", started_at: new Date().toISOString() }).returning().get().job_id;
    const result = await draftAll(db, stubGateway({ onGenerate: (n) => n === 2 && stopDrafting(db, rfp_id) }), rfp_id, "c1", { job_id });
    expect(result.drafted).toBe(2);
    expect(result.remaining).toBe(2);
    expect(db.select().from(jobs).where(eq(jobs.job_id, job_id)).get()!.status).toBe("cancelled");
  });
});

describe("audit fixes", () => {
  it("lets a TSI Canada RFP draw on ARM content, and OTHER everywhere", () => {
    expect(lobFilter("TSI_CANADA")).toEqual(["TSI_CANADA", "ARM", "OTHER"]);
    expect(lobFilter("HCRCM")).toEqual(["HCRCM", "OTHER"]);
  });

  it("drops sources the judge scored 2 or lower, and still drafts when none are left (D-595)", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const gateway = stubGateway({ rerankScore: 2 });
    const result = await draftResponse(db, gateway, { rfp_id, requirement_id, correlation_id: "c1" });
    // The drafter is called with no sources: how TSI will meet it, a blank for each hard fact.
    expect(gateway.generateCalls).toHaveLength(1);
    expect((gateway.inputs[0] as { retrieved_sources: unknown[] }).retrieved_sources).toEqual([]);
    expect(frozenSourcesFor(db, result.retrieval_snapshot_id!).irrelevant).toHaveLength(2);

    const fresh = seed();
    const kept = await draftResponse(fresh.db, stubGateway({ rerankScore: 3 }), { rfp_id: fresh.rfp_id, requirement_id: fresh.requirement_id, correlation_id: "c2" });
    expect(kept.status).toBe("ok");
  });

  it("drafts before the pursue decision with no authorization while D-519's switch is on", async () => {
    const { db, rfp_id, requirement_id } = seed();
    db.update(rfp_opportunities).set({ lifecycle_state: "decision_pending" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    expect(draftingRefusal(db, rfp_id)).toBeNull();
    expect((await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" })).status).toBe("ok");
  });

  it("refuses to draft before the pursue decision unless an authorization permits drafting", async () => {
    offBeforePursue(); // D-519: the vault rule, with the switch turned back
    const { db, rfp_id, requirement_id } = seed();
    db.update(rfp_opportunities).set({ lifecycle_state: "work_started_decision_pending" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    const gateway = stubGateway();
    const refused = await draftResponse(db, gateway, { rfp_id, requirement_id, correlation_id: "c1" });
    expect(refused.status).toBe("skipped");
    expect(refused.reason).toMatch(/after the pursue decision/);
    expect(gateway.generateCalls).toHaveLength(0);

    const future = new Date(Date.now() + 86_400_000).toISOString();
    db.insert(pre_decision_work_authorizations)
      .values({ rfp_id, authorized_by: "nikki.parker", decision_due_at: future, expiration_at: future, effort_cap_hours: 8, permitted_task_types: [PRE_DECISION_DRAFTING_TASK], prohibited_task_types: [], escalation_owner_id: "nikki.parker", status: "active" })
      .run();
    expect((await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c2" })).status).toBe("ok");
  });

  it("gives the citation judge the frozen slice the drafter saw, and flags a source that changed since", async () => {
    const { db, rfp_id, requirement_id, content_ids } = seed();
    const drafted = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const frozen = frozenSourcesFor(db, drafted.retrieval_snapshot_id!);
    const gateway = stubGateway();
    await checkCitations(db, gateway, drafted.response_item!.response_item_id, "c1");
    expect(gateway.judgeStates.map((st) => st.source_passage)).toContain(frozenSlice(frozen.used.find((u) => u.content_item_id === content_ids[0])!));

    db.update(content_items).set({ content_hash: "edited-after-the-draft" }).where(eq(content_items.content_item_id, content_ids[0])).run();
    const after = stubGateway();
    const result = await checkCitations(db, after, drafted.response_item!.response_item_id, "c2");
    expect(result.flags.find((f) => f.source_id === content_ids[0])).toMatchObject({ verdict: "amber" });
    expect(result.flags.find((f) => f.source_id === content_ids[0])!.detail).toMatch(/changed/);
  });

  it("says a draft with no claims has nothing to check, instead of scoring it 0", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const drafted = await draftResponse(db, stubGateway({ claims: [] }), { rfp_id, requirement_id, correlation_id: "c1" });
    const result = await checkCitations(db, stubGateway(), drafted.response_item!.response_item_id, "c1");
    expect(result.no_claims).toBe(true);
    expect(result.calls).toBe(0);
    const routing = routingFor(PROFILE, policy, { claims: 0 });
    expect(routing.reasons[0].because).toMatch(/No claims to check/);
    expect(db.select().from(response_items).get()!.confidence_profile!.source_support).toBe(PROFILE.source_support);
  });

  it("draftAll reads every claim back, and closes its job on a provider failure", async () => {
    const { db, rfp_id } = seed();
    const gateway = stubGateway({ crashAfter: 1 });
    db.insert(requirements).values({ rfp_id, requirement_text: "Describe your encryption at rest.", normalized_requirement: "x", category: "security" }).run();
    const result = await draftAll(db, gateway, rfp_id, "c1", { limit: 2 });
    expect(result.drafted).toBe(1);
    expect(gateway.judgeStates.length).toBeGreaterThan(0);
    expect(db.select().from(response_items).get()!.governance_flags.some((f) => f.kind === "citation_check")).toBe(true);
    const job = db.select().from(jobs).where(eq(jobs.job_id, result.job_id)).get()!;
    expect(job.status).toBe("failed");
    expect(job.error).toContain("503");
  });

  it("reads a running job nobody vouched for in STALE_MS as failed", () => {
    const { db, rfp_id } = seed();
    const old = new Date(Date.now() - STALE_MS - 60_000).toISOString();
    const job = db.insert(jobs).values({ kind: "drafting", rfp_id, correlation_id: "c", status: "running", started_at: old }).returning().get();
    expect(withExpiry(job)!.status).toBe("failed");
    expect(withExpiry({ ...job, started_at: new Date().toISOString() })!.status).toBe("running");
  });
});

describe("revise with a note (D-115)", () => {
  it("writes the next version of the answer as it stands, from the same sources, and says what for", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const first = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" });
    const v1 = first.response_item!;
    // A person edits it, then a reviewer sends it back.
    const edited = editResponse(db, { response_item_id: v1.response_item_id, response_text: "TSI uses **Entrust** for remote staff.", actor_id: "nikki.parker" });
    expect(edited.ok).toBe(true);
    const v2 = edited.ok ? edited.response_item : v1;
    sendBack(db, { response_item_id: v2.response_item_id, actor_id: "alex.chen", reason: "Say which roles need MFA." });
    db.update(requirements).set({ character_limit: 20 }).where(eq(requirements.requirement_id, requirement_id)).run();

    const notes = revisionNotes(db, requirement_id);
    expect(notes.map((n) => n.kind)).toEqual(["sent_back", "over_limit"]);
    expect(notes[0]).toMatchObject({ by: "alex.chen", quote: "Say which roles need MFA." });

    const gw = stubGateway();
    const revised = await draftResponse(db, gw, { rfp_id, requirement_id, correlation_id: "c2", revise: { notes } });
    expect(revised.status).toBe("ok");
    const v3 = revised.response_item!;
    expect(v3.version).toBe(3);
    // Same snapshot, no new retrieval: the citations the person kept still resolve.
    expect(v3.retrieval_snapshot_id).toBe(v1.retrieval_snapshot_id);
    const input = gw.inputs.at(-1) as { revision: { current_answer: { text: string }; notes: Array<{ text: string }> } };
    expect(input.revision.current_answer.text).toBe("TSI uses **Entrust** for remote staff.");
    expect(input.revision.notes.map((n) => n.text)).toEqual([expect.stringContaining("Say which roles need MFA"), expect.stringContaining("over the buyer's limit of 20")]);
    expect(v3.change_history.at(-1)).toMatchObject({ action: "revised", from_version: 2 });
    expect(revisedFrom(db, v3.response_item_id)).toEqual({ from_version: 2, kinds: ["sent_back", "over_limit"] });
    // The send-back is answered by the new version; the limit still reads until the words fit.
    expect(revisionNotes(db, requirement_id).map((n) => n.kind)).toEqual(["over_limit"]);
    expect(draftDeclines(db, rfp_id).size).toBe(0);
  });

  it("an expert reply and a buyer answer recorded after the version ask for a change; older ones do not", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const v1 = (await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" })).response_item!;
    const before = new Date(Date.parse(v1.created_at) - 60_000).toISOString();
    const after = new Date(Date.parse(v1.created_at) + 60_000).toISOString();
    db.insert(sme_questions).values({ rfp_id, requirement_id, domain: "information_security", subject: "MFA", body: "Which?", status: "answered", answer_text: "Old reply.", answered_at: before }).run();
    db.insert(sme_questions).values({ rfp_id, requirement_id, domain: "information_security", subject: "MFA roles", body: "Which roles?", status: "answered", answer_text: "All admins and remote staff.", answered_at: after, sme_person_id: null }).run();
    db.insert(buyer_questions).values({ rfp_id, requirement_id, question_text: "Is SMS acceptable?", status: "answered", asked_by: "nikki.parker", answer_text: "No, app or token only.", answered_at: after }).run();
    expect(revisionNotes(db, requirement_id).map((n) => [n.kind, n.quote])).toEqual([
      ["expert_reply", "All admins and remote staff."],
      ["buyer_answer", "No, app or token only."],
    ]);
  });

  it("with nothing on file, the writer's own note is the note", () => {
    expect(personNote("  ", "nikki.parker")).toBeNull();
    expect(personNote("Lead with the service desk.", "nikki.parker")).toMatchObject({ kind: "person", by: "nikki.parker", quote: "Lead with the service desk." });
    expect(kindsPhrase(["sent_back", "over_limit"])).toBe("the send-back note and the character limit");
  });

  it("refuses when there is no answer to revise", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const r = await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1", revise: { notes: [personNote("Shorter.", "nikki.parker")!] } });
    expect(r).toMatchObject({ status: "skipped", reason: "There is no answer to revise yet." });
  });
});

describe("executive summary and cover letter (D-127)", () => {
  function withSummary(db: Db, rfp_id: string, _content_ids: string[]) {
    const ask = (text: string, label: string) =>
      db.insert(requirements).values({ rfp_id, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", source_label: label, ordinal: label === "1.1" ? 0 : 50 }).returning().get().requirement_id;
    const summary = ask("Provide an executive summary of your proposal.", "1.1");
    const answer = (label: string, text: string, status: "approved" | "drafted", sources: string[]) =>
      db.insert(response_items).values({ rfp_id, requirement_id: ask(`Question ${label}`, label), response_text: text, status, source_content_item_ids: sources, confidence_profile: PROFILE }).run();
    return { summary, answer };
  }

  it("knows a summary or a cover letter by its words", () => {
    expect(summaryKind({ requirement_text: "Provide an Executive Summary (2 pages max)." })).toBe("executive_summary");
    expect(summaryKind({ requirement_text: "Include a cover letter signed by an officer." })).toBe("cover_letter");
    expect(summaryKind({ requirement_text: "Summarize your approach.", source_label: "Letter of Transmittal" })).toBe("cover_letter");
    expect(summaryKind({ requirement_text: "Describe your data retention policy." })).toBeNull();
  });

  it("waits for the rest of the bid, then drafts from its answers and cites what they cite", async () => {
    const { db, rfp_id, content_ids } = seed();
    const { summary, answer } = withSummary(db, rfp_id, content_ids);
    const gateway = stubGateway({ claims: [{ claim_text: "TSI secures access with two-factor authentication.", source_ids: [content_ids[0]] }] });
    expect(await draftResponse(db, gateway, { rfp_id, requirement_id: summary, correlation_id: "c1" })).toMatchObject({ status: "skipped", reason: summaryTooSoon("executive_summary") });
    expect(gateway.generateCalls).toHaveLength(0);
    // Not recorded as a decline: Draft all tries it again once the answers exist.
    expect(draftDeclines(db, rfp_id).has(summary)).toBe(false);

    answer("2.1", "TSI uses Entrust for two-factor authentication [x].", "approved", [content_ids[0]]);
    answer("2.2", "Access follows least privilege.", "drafted", [content_ids[1]]);
    answer("2.3", "TSI answers within one business day.", "drafted", [content_ids[0]]);
    const r = await draftResponse(db, gateway, { rfp_id, requirement_id: summary, correlation_id: "c2" });
    expect(r.status).toBe("ok");
    // Its sources are the entries the answers cite, most-cited first; no search, no rerank.
    expect(gateway.generateCalls[0].source_reference_ids).toEqual([content_ids[0], content_ids[1]]);
    const input = gateway.inputs[0] as { summary?: { kind: string; answers_so_far: Array<{ source_object_id: string; text: string }> } };
    expect(input.summary?.kind).toBe("executive_summary");
    expect(input.summary?.answers_so_far.map((a) => a.source_object_id)).toEqual(["2.1", "2.2", "2.3"]);
    expect(input.summary?.answers_so_far[0].text).not.toContain("[x]");
  });

  it("goes last in Draft all", async () => {
    const { db, rfp_id, content_ids } = seed();
    const { summary } = withSummary(db, rfp_id, content_ids);
    for (const label of ["3.1", "3.2", "3.3"]) db.insert(requirements).values({ rfp_id, requirement_text: `Describe your multi-factor authentication, part ${label}.`, normalized_requirement: "x", category: "security", source_label: label, ordinal: 60 }).run();
    const gateway = stubGateway({ rerankScore: 5 });
    await draftAll(db, gateway, rfp_id, "c3");
    const order = db.select().from(response_items).where(eq(response_items.rfp_id, rfp_id)).all().map((r) => r.requirement_id);
    expect(order.at(-1)).toBe(summary);
  });
});

describe("drafting notes (D-178)", () => {
  it("go to the drafter, and applied to a drafted answer they wait as a change a person can edit before accepting", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const { setDraftingNotes, notesPlan } = await import("./notes");
    const { decideProposed } = await import("@/lib/changes/proposed");
    const v1 = (await draftResponse(db, stubGateway(), { rfp_id, requirement_id, correlation_id: "c1" })).response_item!;
    editResponse(db, { response_item_id: v1.response_item_id, response_text: "Remote staff sign in with Entrust.", actor_id: "nikki.parker" });
    expect(setDraftingNotes(db, { rfp_id, notes: "Say DebtNext, never TSI Canada.", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(notesPlan(db, rfp_id)).toMatchObject({ targets: [requirement_id], approved: 0, waiting: 0 });

    const gw = stubGateway();
    const note = { kind: "drafting_notes" as const, id: "drafting_notes", text: "Say DebtNext.", by: "nikki.parker", quote: "Say DebtNext." };
    const r = await draftResponse(db, gw, { rfp_id, requirement_id, correlation_id: "batch-1", revise: { notes: [note], propose: { batch_id: "batch-1", actor_id: "nikki.parker", reason: "Brought in line with the drafting notes." } } });
    expect(r).toMatchObject({ status: "ok", proposed: true, response_item: null });
    expect((gw.inputs.at(-1) as { drafting_notes?: { text: string } }).drafting_notes?.text).toBe("Say DebtNext, never TSI Canada.");
    // No version was written; the change waits, and the answer is not offered again until it is decided.
    expect(db.select().from(response_items).where(eq(response_items.requirement_id, requirement_id)).all()).toHaveLength(2);
    expect(notesPlan(db, rfp_id)).toMatchObject({ targets: [], waiting: 1 });

    const change = db.select().from((await import("@/lib/domain/schema")).proposed_changes).get()!;
    expect(change).toMatchObject({ source: "notes", batch_id: "batch-1", base_version: 2, base_text: "Remote staff sign in with Entrust." });
    const saved = decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", edited_text: "DebtNext staff sign in with Entrust.", rfp_id });
    expect(saved).toMatchObject({ ok: true, version: 3 });
    expect(db.select().from(response_items).where(eq(response_items.requirement_id, requirement_id)).all().find((x) => x.version === 3)?.response_text).toBe("DebtNext staff sign in with Entrust.");
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", rfp_id }).ok).toBe(false);
  });
});

describe("drafting speed (D-515)", () => {
  it("first drafts on an RFP whose deal owner is set to Full are drafted at Full, with nobody pressing anything", async () => {
    const { db, rfp_id } = seed();
    const { people } = await import("@/lib/domain/schema");
    const barb = db.insert(people).values({ name: "Barb Doe", drafting_speed: "full" }).returning().get();
    db.update(rfp_opportunities).set({ opportunity_owner_id: barb.person_id }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    const gw = stubGateway({ rerankScore: 5 });
    await draftAll(db, gw, rfp_id, "first-drafts");
    const drafts = gw.inputs.filter((i) => typeof (i as { requirement_text?: unknown }).requirement_text === "string" && "retrieved_sources" in (i as object));
    expect(drafts.length).toBeGreaterThan(0);
    for (const i of drafts) expect((i as { speed?: string }).speed).toBe("full");
  });

  it("leaves speed out at Standard, so the prompt reads as before", async () => {
    const { db, rfp_id, requirement_id } = seed();
    const gw = stubGateway();
    await draftResponse(db, gw, { rfp_id, requirement_id, correlation_id: "c1" });
    expect(gw.inputs.at(-1)).not.toHaveProperty("speed");
  });
});

describe("a table the buyer wants filled in (D-651)", () => {
  const TABLE = "Table 2-1: Results Template\n| Measure | Required | Result |\n|---|---|---|\n| Calls answered |  |  |\n| Complaints |  |  |";
  const NAMES = "Describe your results on similar work. Use Table 2-1 and show the last two years.";

  function withTable() {
    const { db, rfp_id, content_ids } = seed();
    const add = (requirement_text: string, extra: Partial<typeof requirements.$inferInsert> = {}) =>
      db.insert(requirements).values({ rfp_id, requirement_text, normalized_requirement: requirement_text.toLowerCase(), kind: "question", category: "operations", ...extra }).returning().get().requirement_id;
    return { db, rfp_id, content_ids, table: add(TABLE), names: add(NAMES), other: add("Table 2-10 lists the holidays.", { kind: "instruction" }) };
  }

  it("is stored whole when the model drops a column and a row, and the reviewer is told what is empty", async () => {
    const { db, rfp_id, content_ids, table, names } = withTable();
    const gateway = stubGateway({ claims: [{ claim_text: `| Measure | Result |\n|---|---|\n| Complaints | 4 [${content_ids[0]}] |`, source_ids: [content_ids[0]] }] });
    const r = await draftResponse(db, gateway, { rfp_id, requirement_id: table, correlation_id: "c1" });
    expect(r.response_item!.response_text).toBe(`| Measure | Required | Result |\n|---|---|---|\n| Calls answered |  |  |\n| Complaints |  | 4 [${content_ids[0]}] |`);
    expect(r.response_item!.unsupported_inferences.join(" ")).toContain("Result (Calls answered)");
    // The drafter reads what the RFP says about this table elsewhere, and nothing about Table 2-10.
    expect(gateway.inputs[0]).toMatchObject({ table_to_fill: { grows: false, asked_in: [{ source_object_id: names, text: NAMES }] } });
  });

  it("is only referred to by the other questions that name it", async () => {
    const { db, rfp_id, names, other } = withTable();
    const gateway = stubGateway();
    await draftResponse(db, gateway, { rfp_id, requirement_id: names, correlation_id: "c1" });
    expect(gateway.inputs[0]).toMatchObject({ tables_elsewhere: [{ text: "Table 2-1: Results Template" }] });
    await draftResponse(db, gateway, { rfp_id, requirement_id: other, correlation_id: "c2" });
    expect(gateway.inputs[1]).not.toHaveProperty("tables_elsewhere");
  });

  it("stays as a person changed it when the answer is revised", async () => {
    const { db, rfp_id, content_ids, table } = withTable();
    seedPeople(db, "lee.writer");
    const first = await draftResponse(db, stubGateway(), { rfp_id, requirement_id: table, correlation_id: "c1" });
    const theirs = "| Measure | Result |\n|---|---|\n| Calls answered | 97% |";
    const edited = editResponse(db, { response_item_id: first.response_item!.response_item_id, response_text: theirs, actor_id: "lee.writer" });
    expect(edited).toMatchObject({ ok: true });
    const gateway = stubGateway({ claims: [{ claim_text: `${theirs}\n| Complaints | 4 |`, source_ids: [content_ids[0]] }] });
    const r = await draftResponse(db, gateway, { rfp_id, requirement_id: table, correlation_id: "c3", revise: { notes: [personNote("Add complaints.", "lee.writer")!] } });
    expect(r.response_item!.response_text).toBe(`${theirs}\n| Complaints | 4 |`);
  });
});
