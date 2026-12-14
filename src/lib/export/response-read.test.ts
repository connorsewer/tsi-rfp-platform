import { describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { draftedAnswers, readWholeResponse, repeatedParagraphs, responseRead } from "./response-read";

const BOILER = "TSI has served public insurers across Canada for more than twenty years, with a dedicated team in Regina, a named account manager and quarterly business reviews with the client's leadership.";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI 26-26", issuer_name: "Saskatchewan Government Insurance", entity: "TSI_CANADA", lifecycle_state: "final_qa" }).returning().get();
  const answers = [
    ["1.01", `We answer 95% of calls within 60 seconds. [11111111-1111-4111-8111-111111111111]\n\n${BOILER}`, "approved"],
    ["1.02", `Calls are answered within 90 seconds.\n\n${BOILER}`, "approved"],
    ["1.03", `**Fully licensed** in every province.\n\n${BOILER}`, "approved"],
    ["1.04", "Still a draft.", "drafted"],
  ] as const;
  const reqs = answers.map(([label, text, status], i) => {
    const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: label, category: "operations", requirement_text: label, normalized_requirement: label }).returning().get();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: text, status }).run();
    return q;
  });
  return { db, rfp, reqs };
}

const gatewayReturning = (findings: unknown[], seen: { input?: unknown } = {}) =>
  ({
    generate: async (_task: unknown, input: unknown) => {
      seen.input = input;
      return { ai_run_id: "r", usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.02, latency_ms: 1 }, output: { status: "ok", failure: null, result: { findings } } };
    },
  }) as unknown as Pick<AiGateway, "generate">;

describe("whole-response read (D-119)", () => {
  it("reads every answer the buyer will read, approved or not (D-565), and leaves out a question with no words", () => {
    const { db, rfp } = seed();
    const blank = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 9, source_label: "1.05", category: "operations", requirement_text: "1.05", normalized_requirement: "1.05" }).returning().get();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: blank.requirement_id, response_text: "", status: "not_started" }).run();
    const answers = draftedAnswers(db, rfp.rfp_id);
    expect(answers.map((a) => [a.label, a.approved])).toEqual([["1.01", true], ["1.02", true], ["1.03", true], ["1.04", false]]);
    expect(answers[0].text).not.toContain("1111");
    expect(answers[2].text).toMatch(/^Fully licensed in every province\./);
  });

  it("finds a paragraph pasted into three answers without any AI", () => {
    const { db, rfp } = seed();
    const [f] = repeatedParagraphs(draftedAnswers(db, rfp.rfp_id));
    expect(f).toMatchObject({ kind: "repeat", questions: [{ label: "1.01" }, { label: "1.02" }, { label: "1.03" }] });
    expect(repeatedParagraphs(draftedAnswers(db, rfp.rfp_id).slice(0, 2))).toEqual([]);
  });

  it("keeps the AI's findings on real questions, drops made-up labels, and says when answers change", async () => {
    const { db, rfp, reqs } = seed();
    const seen: { input?: { buyer: string; bidder: string | null; answers: Array<{ source_object_id: string }> } } = {};
    const gw = gatewayReturning(
      [
        { kind: "conflict", summary: "1.01 says 60 seconds; 1.02 says 90 seconds.", labels: ["1.01", " 1.02"], quotes: ["within 60 seconds", "within 90 seconds"] },
        { kind: "other_client", summary: "Names Manitoba Public Insurance as the buyer.", labels: ["7.77"], quotes: [] },
      ],
      seen,
    );
    const read = await readWholeResponse(db, gw, rfp.rfp_id, "nikki.parker", "c");
    expect(seen.input).toMatchObject({ buyer: "Saskatchewan Government Insurance", bidder: "TSI Canada" });
    expect(seen.input!.answers.map((a) => a.source_object_id)).toEqual(["1.01", "1.02", "1.03", "1.04"]);
    expect(read.findings).toHaveLength(1);
    expect(read.findings[0].questions.map((q) => q.requirement_id)).toEqual([reqs[0].requirement_id, reqs[1].requirement_id]);

    const shown = responseRead(db, rfp.rfp_id);
    expect(shown.findings.map((f) => f.kind)).toEqual(["conflict", "repeat"]);
    expect(shown.read).toMatchObject({ by: "nikki.parker", stale: false });

    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: reqs[1].requirement_id, version: 2, response_text: "Calls are answered within 60 seconds.", status: "approved" }).run();
    expect(responseRead(db, rfp.rfp_id).read?.stale).toBe(true);
  });

  it("says nothing was found when the response is consistent", async () => {
    const { db, rfp } = seed();
    await readWholeResponse(db, gatewayReturning([]), rfp.rfp_id, "nikki.parker", "c");
    const events = db.select().from(S.workflow_events).all().filter((e) => e.event_type === "final_qa.read");
    expect(events).toHaveLength(1);
    expect(events[0].reason).toBe("Nothing found");
    // D-615: the read names the run that made it.
    expect(events[0].metadata).toMatchObject({ ai_run_id: "r" });
  });
});
