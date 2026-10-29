import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { AiGateway, AiTask } from "@/lib/ai-gateway/contracts";
import { complianceMatrix, confirmInstruction } from "@/lib/export/compliance-matrix";
import { checkAddendum, impactOf } from "./addendum-impact";
import { readAddendumRequirements } from "./addendum-requirements";

const NIKKI = "nikki.parker";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI" }).returning().get();
  const file = (name: string, at: string, body: string) => {
    const item = db
      .insert(S.package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: name, normalized_display_name: name, downloaded_or_captured_at: at, captured_by: NIKKI, storage_reference: name })
      .returning()
      .get();
    db.insert(S.document_chunks).values({ package_item_id: item.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text: body, char_count: body.length }).run();
    return item;
  };
  file("RFP.pdf", "2026-09-01T12:00:00.000Z", "4.01 Describe your MFA. 2.3 Proposals must be signed by an officer.");
  const ask = (label: string, text: string, kind: "question" | "instruction") =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: text, normalized_requirement: text, category: "security", kind, mandatory_level: "mandatory", source_label: label, created_at: "2026-09-02T12:00:00.000Z" }).returning().get();
  const mfa = ask("4.01", "Describe your MFA.", "question");
  ask("4.2", "Describe your escalation.", "question");
  ask("4.10", "Describe your reporting.", "question");
  const signed = ask("2.3", "Proposals must be signed by an officer.", "instruction");
  const addendum = file("Addendum 2.pdf", "2026-09-20T12:00:00.000Z", "Addendum 2. Section 2.3 now requires two signatures. New question 4.12: Describe your after-hours coverage.");
  return { db, rfp_id: rfp.rfp_id, mfa, signed, addendum };
}

const req = (label: string | null, text: string, kind: "question" | "instruction" | "boilerplate" = "question") => ({
  temp_id: label ?? text,
  parent_temp_id: null,
  requirement_text: label ? `${label} ${text}` : text,
  normalized_requirement: text,
  category: "operations",
  kind,
  mandatory_level: "mandatory",
  response_type: "narrative",
  character_limit: 1500,
  page_limit: null,
  evaluation_weight: null,
  source_label: label,
  citations: [],
});

function decomposer(requirements: unknown[]): AiGateway & { calls: number } {
  const g = {
    calls: 0,
    async generate<I, O>(task: AiTask<I, O>) {
      g.calls++;
      return { ai_run_id: `stub-${g.calls}`, output: { status: "ok", failure: null, result: { requirements, required_artifacts: [] } } as O, provenance: { task_id: task.id } as never, usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.001, latency_ms: 1 } };
    },
    async judge() {
      throw new Error("no judge here");
    },
  };
  return g;
}

describe("what an addendum adds (D-130)", () => {
  it("reads each addendum once and offers only what the RFP doesn't have", async () => {
    const { db, rfp_id, addendum } = seed();
    const gateway = decomposer([
      req("4.12", "Describe your after-hours coverage."),
      req("2.3", "Proposals must carry two signatures.", "instruction"), // a change to 2.3, not a new row
      req(null, "Describe your MFA."), // already on file
      req(null, "Addendum 2", "boilerplate"),
      req("4.20", "Describe your escalation path."), // on file as "4.2", a spreadsheet's number
    ]);
    expect(await readAddendumRequirements(db, gateway, rfp_id, [addendum.package_item_id], "c1")).toBe(1);
    expect(await readAddendumRequirements(db, gateway, rfp_id, [addendum.package_item_id], "c2")).toBe(0);
    expect(gateway.calls).toBe(1);
    const impact = impactOf(db, rfp_id, addendum.package_item_id)!;
    expect(impact.added.map((a) => [a.source_label, a.requirement_text, a.kind])).toEqual([["4.12", "Describe your after-hours coverage.", "question"]]);
  });

  it("adds what a person ticks, and reopens a confirmed instruction the addendum names", async () => {
    const { db, rfp_id, signed, addendum } = seed();
    await readAddendumRequirements(db, decomposer([req("4.12", "Describe your after-hours coverage.")]), rfp_id, [addendum.package_item_id], "c1");
    confirmInstruction(db, { rfp_id, requirement_id: signed.requirement_id, how: "Cover letter, page 2", actor_id: NIKKI });
    expect(complianceMatrix(db, rfp_id).rows.find((r) => r.ref === "2.3")?.state).toBe("met");

    const impact = impactOf(db, rfp_id, addendum.package_item_id)!;
    expect(impact.rechecks).toEqual([expect.objectContaining({ requirement_id: signed.requirement_id, how: "Cover letter, page 2" })]);
    const r = checkAddendum(db, { rfp_id, package_item_id: addendum.package_item_id, actor_id: NIKKI, apply_dates: [], send_back: [], add: impact.added.map((a) => a.key), reopen: [signed.requirement_id] });
    expect(r.message).toBe("Addendum 2.pdf checked: 1 question added, 1 instruction reopened on the list of mandatory requirements.");

    const added = db.select().from(S.requirements).where(eq(S.requirements.source_label, "4.12")).get()!;
    expect(added).toMatchObject({ kind: "question", status: "confirmed", character_limit: 1500, mandatory_level: "mandatory" });
    const matrix = complianceMatrix(db, rfp_id);
    expect(matrix.rows.find((x) => x.ref === "2.3")).toMatchObject({ state: "open", note: expect.stringContaining("Addendum 2.pdf names 2.3") });
    expect(matrix.rows.find((x) => x.ref === "4.12")).toMatchObject({ state: "open", note: "Not drafted" });

    // Confirming again closes it.
    confirmInstruction(db, { rfp_id, requirement_id: signed.requirement_id, how: "Cover letter, page 3", actor_id: NIKKI });
    expect(complianceMatrix(db, rfp_id).rows.find((x) => x.ref === "2.3")?.state).toBe("met");
  });
});
