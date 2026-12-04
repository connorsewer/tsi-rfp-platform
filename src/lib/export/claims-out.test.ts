import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { certificationClaimsOut } from "./claims-out";
import { submissionChecklist } from "./submission";

/** D-611: an answer going out is read for certification claims as it is now, not from the flags stored on it. */
function seed(answers: { label: string; text: string; status?: "drafted" | "approved" | "not_started" }[]) {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Claims", issuer_name: "Issuer", lifecycle_state: "final_qa" }).returning().get().rfp_id;
  answers.forEach((a, i) => {
    const q = db.insert(requirements).values({ rfp_id, ordinal: i, kind: "question", category: "security", requirement_text: `Question ${i}.`, normalized_requirement: `q${i}`, source_label: a.label }).returning().get();
    // No governance flags stored: the AI checks failed, so the free check never ran on this version.
    db.insert(response_items).values({ rfp_id, requirement_id: q.requirement_id, response_text: a.text, status: a.status ?? "drafted", governance_flags: [] }).run();
  });
  return { db, rfp_id };
}

const item = (db: ReturnType<typeof openDb>, rfp_id: string) => submissionChecklist(db, rfp_id).find((i) => i.key === "certification_claims");

describe("The Send checklist reads every answer going out for a certification TSI does not hold (D-611)", () => {
  it("names an unapproved answer whose stored flags are empty, and never blocks", () => {
    const { db, rfp_id } = seed([
      { label: "1.1", text: "TSI is **HITRUST certified**." },
      { label: "1.2", text: "TSI aligns with ISO 27001." },
      // Not going out: no words yet.
      { label: "1.3", text: "TSI is ISO 27001 certified.", status: "not_started" },
    ]);
    expect(certificationClaimsOut(db, rfp_id)).toMatchObject({ company: "TSI", claims: [{ ref: "1.1" }] });
    expect(item(db, rfp_id)).toMatchObject({ ok: false, blocking: false, advisory: true });
    expect(item(db, rfp_id)!.detail).toMatch(/^1 answer says TSI holds a certification it does not hold: 1\.1 \(.*HITRUST.*\)\. Edit the claim out, or say "aligned to" the standard\. If TSI does hold it, record it in Facts\.$/);
  });

  it("is met when no answer going out claims one, and is not on the list with no answers", () => {
    const { db, rfp_id } = seed([{ label: "2.1", text: "TSI aligns with ISO 27001." }]);
    expect(item(db, rfp_id)).toMatchObject({ ok: true, blocking: false, advisory: true, detail: "No answer going out claims a certification TSI does not hold." });
    const empty = seed([]);
    expect(item(empty.db, empty.rfp_id)).toBeUndefined();
  });
});
