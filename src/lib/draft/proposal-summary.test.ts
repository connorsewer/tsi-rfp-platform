import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { AiGateway, GenerateOptions } from "@/lib/ai-gateway/contracts";
import { stubRun } from "@/lib/ai-gateway/stub-run";
import { drain } from "@/lib/chain/queue";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { confirmSummaryWords, proposalSettings, saveProposalSettings, saveSummaryChoice, summarySaidBy, summaryWriter, SUMMARY_DRAFTER } from "@/lib/export/proposal/build";
import { chargeTo, currentCharge } from "@/lib/domain/charge";
import { afterDrafting, draftProposalSummary, keepAnswersWords, startSummaryDraft, summaryDraftPlan } from "./proposal-summary";

// D-265: with no summary question in the RFP, Signet writes the proposal's summary page from the answers.

const SUMMARY = { lead: "TSI recovers more for Cedar Plains, at lower cost.", summary: "We recover 38% more than the state average.\n\nWe hold SOC 2 Type II and serve 12 states." };

function gatewayOf(output: unknown, during?: () => void): AiGateway & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    generate: async (task: never, input: unknown, opts: GenerateOptions) => {
      calls.push(input);
      during?.();
      return stubRun(task, output as never, opts, { ai_run_id: `run-${calls.length}` });
    },
    judge: async () => {
      throw new Error("no judge");
    },
  } as unknown as AiGateway & { calls: unknown[] };
}
const ok = (result = SUMMARY) => ({ status: "ok", failure: null, result });

function seed(answers = 3, opts: { question?: string } = {}) {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "Cedar Plains", lifecycle_state: "drafting" as never }).returning().get();
  const texts = ["Our recovery rate is 38% above the state average.", "TSI holds SOC 2 Type II.", "We serve clients in 12 states.", "Our staff of 400 work from three centers."];
  for (let i = 0; i < answers; i++) {
    const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `3.0${i + 1}`, category: "general", requirement_text: `Question ${i + 1}`, normalized_requirement: `q${i}` }).returning().get();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: texts[i], status: "drafted" }).run();
  }
  if (opts.question) db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 9, source_label: "2.1", category: "general", requirement_text: opts.question, normalized_requirement: "summary" }).run();
  return { db, rfp_id: rfp.rfp_id };
}

describe("the proposal's executive summary, drafted from the answers (D-265)", () => {
  it("is saved as Signet's draft: never a person's word, and never a confirm of the summary choice", async () => {
    const { db, rfp_id } = seed();
    const gw = gatewayOf(ok());
    expect(await draftProposalSummary(db, gw, { rfp_id, correlation_id: "c1" })).toEqual({ ok: true, message: "Drafted the executive summary from 3 answers." });
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ lead: SUMMARY.lead, summary: SUMMARY.summary });
    const e = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "proposal.settings_saved")).get()!;
    expect(e).toMatchObject({ actor_id: SUMMARY_DRAFTER, actor_type: "system" });
    expect(summaryWriter(db, rfp_id)).toMatchObject({ by: "signet", drafted: { answers: 3, ai_run_id: "run-1" } });
    expect(summarySaidBy(db, rfp_id)).toBeNull();
    // The page's limit reaches the writer as words.
    saveSummaryChoice(db, { rfp_id, actor_id: "nikki.parker", summary: { on: true, pages: 2 } });
    await draftProposalSummary(db, gw, { rfp_id, correlation_id: "c2" });
    expect(gw.calls[1]).toMatchObject({ buyer: "Cedar Plains", max_words: 900 });
    expect(summaryWriter(db, rfp_id)?.by).toBe("signet");
  });

  it("drafts again once a person clears both boxes", async () => {
    const { db, rfp_id } = seed();
    await draftProposalSummary(db, gatewayOf(ok()), { rfp_id, correlation_id: "c1" });
    const now = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "joanna.neal", choices: { ...now, fields: { ...now.fields, lead: "", summary: "" } } });
    expect(summaryWriter(db, rfp_id)?.by).toBe("person");
    expect(summaryDraftPlan(db, rfp_id).why).toBeNull();
    expect(await draftProposalSummary(db, gatewayOf(ok()), { rfp_id, correlation_id: "c2" })).toMatchObject({ ok: true });
    expect(summaryWriter(db, rfp_id)?.by).toBe("signet");
  });

  it("stops after the call when a person said No meanwhile", async () => {
    const { db, rfp_id } = seed();
    const gw = gatewayOf(ok(), () => saveSummaryChoice(db, { rfp_id, actor_id: "nikki.parker", summary: { on: false, pages: null } }));
    expect(await draftProposalSummary(db, gw, { rfp_id, correlation_id: "c1" })).toMatchObject({ ok: false, message: expect.stringMatching(/no executive summary/) });
    expect(summaryWriter(db, rfp_id)).toBeNull();
  });

  it("charges the call to whoever the run is for: the drafting run's starter, or Redraft's presser", async () => {
    const owners: string[] = [];
    const { db, rfp_id } = seed();
    // The gateway names currentCharge() as the run's spend_owner when the call names none.
    const gw = gatewayOf(ok(), () => owners.push(currentCharge().owner));
    await chargeTo({ owner: "neil.carter", via: "button" }, () => afterDrafting(db, gw, { rfp_id, correlation_id: "c1", drafted: 2 }));
    startSummaryDraft(db, gw, { rfp_id, actor_id: "joanna.neal" });
    await drain(db);
    expect(owners).toEqual(["neil.carter", "joanna.neal"]);
  });

  it("leaves a person's words alone, even ones written over Signet's draft", async () => {
    const { db, rfp_id } = seed();
    await draftProposalSummary(db, gatewayOf(ok()), { rfp_id, correlation_id: "c1" });
    const now = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "joanna.neal", choices: { ...now, fields: { ...now.fields, summary: `${now.fields.summary} Joanna's line.` } } });
    expect(summaryWriter(db, rfp_id)).toMatchObject({ by: "person", actor_id: "joanna.neal" });
    expect(summaryDraftPlan(db, rfp_id).why).toMatch(/A person wrote the summary/);
    const gw = gatewayOf(ok());
    await afterDrafting(db, gw, { rfp_id, correlation_id: "c2", drafted: 2 });
    expect(gw.calls).toHaveLength(0);
    // A save of other details afterwards doesn't hand the words back to Signet, or to that person.
    const later = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "neil.carter", choices: { ...later, fields: { ...later.fields, response_title: "Recovery" } } });
    expect(summaryWriter(db, rfp_id)).toMatchObject({ by: "person", actor_id: "joanna.neal" });
  });

  it("is a person's once they confirm its words as they stand, which only a draft of Signet's takes", async () => {
    const { db, rfp_id } = seed();
    expect(confirmSummaryWords(db, { rfp_id, actor_id: "joanna.neal" }).ok).toBe(false);
    await draftProposalSummary(db, gatewayOf(ok()), { rfp_id, correlation_id: "c1" });
    expect(confirmSummaryWords(db, { rfp_id, actor_id: "joanna.neal" })).toEqual({ ok: true, message: "Confirmed. The summary's words are yours now." });
    expect(summaryWriter(db, rfp_id)).toMatchObject({ by: "person", actor_id: "joanna.neal" });
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ lead: SUMMARY.lead, summary: SUMMARY.summary });
    expect(summaryDraftPlan(db, rfp_id).why).toMatch(/A person wrote the summary/);
  });

  it("keeps words a person saved while it was writing", async () => {
    const { db, rfp_id } = seed();
    const gw = gatewayOf(ok(), () => {
      const now = proposalSettings(db, rfp_id).settings;
      saveProposalSettings(db, { rfp_id, actor_id: "joanna.neal", choices: { ...now, fields: { ...now.fields, lead: "Joanna's lead." } } });
    });
    expect(await draftProposalSummary(db, gw, { rfp_id, correlation_id: "c1" })).toMatchObject({ ok: false });
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ lead: "Joanna's lead.", summary: "" });
  });

  it("isn't written when a person said no, the RFP asks for its own, or too few answers exist", () => {
    const few = seed(2);
    expect(summaryDraftPlan(few.db, few.rfp_id).why).toMatch(/Draft at least 3/);
    const asks = seed(3, { question: "Provide an executive summary of your proposal." });
    expect(summaryDraftPlan(asks.db, asks.rfp_id).why).toMatch(/asks for its own executive summary/);
    const no = seed();
    saveSummaryChoice(no.db, { rfp_id: no.rfp_id, actor_id: "nikki.parker", summary: { on: false, pages: null } });
    expect(summaryDraftPlan(no.db, no.rfp_id).why).toMatch(/no executive summary/);
    const fine = seed();
    expect(summaryDraftPlan(fine.db, fine.rfp_id)).toMatchObject({ why: null, answers: 3 });
  });

  it("runs at the end of a drafting run only when that run drafted something", async () => {
    const { db, rfp_id } = seed();
    const gw = gatewayOf(ok());
    await afterDrafting(db, gw, { rfp_id, correlation_id: "c1", drafted: 0 });
    expect(gw.calls).toHaveLength(0);
    await afterDrafting(db, gw, { rfp_id, correlation_id: "c1", drafted: 1 });
    expect(gw.calls).toHaveLength(1);
  });

  it("Redraft runs in the background, charged to the person who pressed it", async () => {
    const { db, rfp_id } = seed();
    expect(startSummaryDraft(db, gatewayOf(ok()), { rfp_id, actor_id: "joanna.neal" })).toMatchObject({ ok: true });
    await drain(db);
    const job = db.select().from(S.jobs).get()!;
    expect(job).toMatchObject({ kind: "proposal_summary", status: "succeeded", payload: { actor_id: "joanna.neal", spend_owner: "joanna.neal", via: "button" } });
    expect(proposalSettings(db, rfp_id).settings.fields.summary).toBe(SUMMARY.summary);
  });

  it("drops a sentence with a figure no answer gives", async () => {
    expect(keepAnswersWords("We recover 38% more. We cut costs by 25%. We serve 12 states.\n\nSince 1984 we have led.", "we recover; rate 38% above; serve 12 states")).toBe("We recover 38% more. We serve 12 states.");
    // A name no answer and no record of the RFP gives goes too.
    expect(keepAnswersWords("We serve Acme Health. We serve Cedar Plains.", "we serve 12 states; Cedar Plains")).toBe("We serve Cedar Plains.");
    const { db, rfp_id } = seed();
    await draftProposalSummary(db, gatewayOf(ok({ lead: "Proven since 1984.", summary: "We recover 38% more than the state average. We will save you $2,000,000." })), { rfp_id, correlation_id: "c1" });
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ lead: "", summary: "We recover 38% more than the state average." });
  });
});
