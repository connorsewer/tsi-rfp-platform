import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { people, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { recordOutcome } from "@/lib/export/submission";
import { clauseOf, contractTermFor, contractTerms, positionOf, readContractPosition } from "./contract-positions";

function bid(db: Db, name: string, due: string, qs: Array<{ text: string; category: string; answer?: string; approved_at?: string }>) {
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26", submission_deadline: due }).returning().get();
  const ids = qs.map((q, i) => {
    const r = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: q.text, normalized_requirement: q.text, category: q.category, source_label: `1.0${i + 1}` }).returning().get();
    if (q.answer) db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: q.answer, status: "approved", owner_approved_by: "p1", owner_approved_at: q.approved_at ?? "2023-05-01T00:00:00.000Z" }).run();
    return r.requirement_id;
  });
  return { rfp_id: rfp.rfp_id, ids };
}

const TERMS = "Proponent accepts the terms identified in Schedule A of Appendix C – Form of Agreement, without material changes.";
const CYBER = "Cyber Liability Insurance: Minimum $5,000,000 coverage for network security incidents.";
const INDEMNITY = "The Contractor shall indemnify and hold harmless SGI from all claims.";

function seed() {
  const db = openDb(":memory:");
  db.insert(people).values({ person_id: "p1", name: "Nikki Parker" }).run();
  const old = bid(db, "SGI 2021", "2021-06-01T20:00:00.000Z", [
    { text: TERMS, category: "contractual", answer: "TSI accepts the Form of Agreement.", approved_at: "2021-05-20T00:00:00.000Z" },
    { text: INDEMNITY, category: "legal", answer: "TSI takes exception and proposes mutual indemnification capped at fees paid.", approved_at: "2021-05-20T00:00:00.000Z" },
  ]);
  const last = bid(db, "SGI 2023", "2023-06-01T20:00:00.000Z", [
    { text: TERMS, category: "contractual", answer: "TSI requests to negotiate section 14 (limitation of liability) before signing.", approved_at: "2023-05-20T00:00:00.000Z" },
    { text: CYBER, category: "insurance", answer: "TSI carries $5M cyber liability coverage with Beazley." },
  ]);
  recordOutcome(db, { rfp_id: last.rfp_id, deal_status: null, rfp_disposition: null, final_outcome: "lost", outcome_reason: "price", confirmed_by: "p1" });
  const now = bid(db, "SGI 2026", "2026-10-22T20:00:00.000Z", [
    { text: TERMS, category: "contractual" },
    { text: CYBER, category: "insurance" },
    { text: INDEMNITY, category: "legal" },
    { text: "Describe your data residency: all data must be stored in Canada.", category: "privacy" },
    { text: "Describe your collections workflow.", category: "operations" },
  ]);
  return { db, now, last, old };
}

describe("contract terms", () => {
  it("reads the term a question asks about, and only in contract-like categories", () => {
    expect(clauseOf(TERMS, "contractual")?.key).toBe("form_of_agreement");
    expect(clauseOf(CYBER, "insurance")?.key).toBe("insurance_cyber");
    expect(clauseOf(INDEMNITY, "legal")?.key).toBe("indemnity");
    expect(clauseOf("Data must be stored in Canada.", "privacy")?.key).toBe("data_residency");
    expect(clauseOf(INDEMNITY, "operations")).toBeNull();
  });

  it("tells an exception from an acceptance", () => {
    expect(positionOf("TSI takes exception to clause 9.")).toBe("exception");
    expect(positionOf("TSI requests to negotiate section 14.")).toBe("exception");
    expect(positionOf("TSI accepts the terms without material changes.")).toBe("accepted");
    expect(positionOf("Our policy covers $5M.")).toBe("stated");
  });

  it("puts each term beside the newest position TSI approved on it, who approved it and how the bid ended", () => {
    const { db, now, last } = seed();
    const terms = contractTerms(db, now.rfp_id);
    expect(terms.map((t) => t.clause.key)).toEqual(["form_of_agreement", "insurance_cyber", "indemnity", "data_residency"]);
    expect(terms[0]).toMatchObject({ earlier: 2, exceptions: 1 });
    expect(terms[0].last).toMatchObject({ rfp_id: last.rfp_id, rfp_label: "SGI RFP 26-26 (2023)", position: "exception", approved_by: "Nikki Parker", outcome: "lost" });
    expect(terms[1].last).toMatchObject({ position: "accepted" });
    expect(terms[2].last).toMatchObject({ position: "exception", rfp_label: "SGI RFP 26-26 (2021)" });
    expect(terms[3].last).toBeNull();
    expect(contractTermFor(db, now.rfp_id, now.ids[4])).toBeNull();
    expect(contractTermFor(db, now.rfp_id, now.ids[0])?.last?.excerpt).toBe("TSI requests to negotiate section 14 (limitation of liability) before signing.");
  });
});

describe("Jev's read of a contract position (Jev audit step 5)", () => {
  const MIXED = "TSI maintains cyber cover and would amend the limits on request.";
  function readBy(p: number, choice = "accepted") {
    const reads: Array<{ state: Record<string, unknown> }> = [];
    const gateway = {
      judge: async (state: Record<string, unknown>, questions: import("@/lib/ai-gateway/contracts").JudgeQuestion[]) => {
        reads.push({ state });
        const { judgePromptHash } = await import("@/lib/ai-gateway/judge");
        const { ai_runs } = await import("@/lib/domain/schema");
        dbRef.db!.insert(ai_runs)
          .values({ correlation_id: "t", task_id: "JUDGE", task_version: "1", kind: "judge", provider: "openai", model_id: "jev-1.13.0", judge_adapter: "typesafe", prompt_hash: judgePromptHash(state, questions), schema_version: "1", status: "ok", output: { calibrated: true, answers: [{ id: "position", kind: "choice", choice, probabilities: { [choice]: p } }] } })
          .run();
        return {} as never;
      },
    };
    return { gateway, reads };
  }
  const dbRef: { db: Db | null } = { db: null };

  it("replaces the keyword guess once Jev's stored read clears the line", async () => {
    const { db, now } = seed();
    dbRef.db = db;
    const r = db.insert(response_items).values({ rfp_id: now.rfp_id, requirement_id: now.ids[1], response_text: MIXED, status: "drafted" }).returning().get();
    expect(positionOf(MIXED, db)).toBe("exception");
    const { gateway } = readBy(0.9);
    expect(await readContractPosition(db, gateway, r.response_item_id, "t")).toBe(true);
    expect(positionOf(MIXED, db)).toBe("accepted");
    expect(positionOf(MIXED)).toBe("exception");
  });

  it("keeps the guess when Jev isn't sure, and never reads an answer that isn't on a contract term", async () => {
    const { db, now } = seed();
    dbRef.db = db;
    const r = db.insert(response_items).values({ rfp_id: now.rfp_id, requirement_id: now.ids[1], response_text: MIXED, status: "drafted" }).returning().get();
    const unsure = readBy(0.5);
    await readContractPosition(db, unsure.gateway, r.response_item_id, "t");
    expect(positionOf(MIXED, db)).toBe("exception");
    const w = db.insert(response_items).values({ rfp_id: now.rfp_id, requirement_id: now.ids[4], response_text: "We amend workflows daily.", status: "drafted" }).returning().get();
    const other = readBy(0.9);
    expect(await readContractPosition(db, other.gateway, w.response_item_id, "t")).toBe(false);
    expect(other.reads).toHaveLength(0);
  });
});
