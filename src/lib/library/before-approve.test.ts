import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { setFromList } from "@/lib/governance/certification-set";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { beforeApprove, beforeApproveFor } from "./before-approve";
import { bulkTrustDecision } from "./bulk";
import { textHash } from "./facts-check";
import { recordTrustDecisionCore } from "./trust-decision-record";

const ROW = setFromList("SOC 2 Type II; PCI DSS 4.0 Level 1");
const redFigure: S.GovernanceFlag = { kind: "number_check", verdict: "red", claim_text: "TSI has 10,000 employees.", detail: '"10,000" is not what the registry says for Company headcount: registry says 4,900 (Nikki).', probability: 0.95 };

function seed(body: string, metadata: Record<string, unknown> = {}) {
  const db = openDb(":memory:");
  const item = db
    .insert(S.content_items)
    .values({ title: "About TSI", content_type: "atomic_answer", content_text_or_reference: body, content_hash: "h", origin: "responsive_export", metadata })
    .returning()
    .get();
  return { db, id: item.content_item_id };
}

describe("beforeApproveFor", () => {
  it("runs the certification check on the current text, free", () => {
    const r = beforeApproveFor({ content_text_or_reference: "TSI is HITRUST certified.", metadata: {}, last_reviewed_at: null }, ROW);
    expect(r.flags.map((f) => f.verdict)).toEqual(["blocked"]);
    expect(r.blocking).toBe(true);
    expect(r.numbers).toBe("never");
  });

  it("uses the stored figure read only when it was read from this text", () => {
    const body = "TSI has 10,000 employees.";
    const read = { text_hash: textHash(body), at: "2026-09-24T00:00:00Z", flags: [redFigure], unregistered: 0, rules: 2 };
    const same = beforeApproveFor({ content_text_or_reference: body, metadata: { facts_check: read }, last_reviewed_at: null }, ROW);
    expect(same.numbers).toBe("read");
    expect(same.flags).toHaveLength(1);
    expect(same.blocking).toBe(true);
    const edited = beforeApproveFor({ content_text_or_reference: "TSI has 4,900 employees.", metadata: { facts_check: read }, last_reviewed_at: null }, ROW);
    expect(edited.numbers).toBe("older_text");
    expect(edited.flags).toHaveLength(0);
    expect(edited.blocking).toBe(false);
  });

  it("names the cleanup reads a review hasn't settled", () => {
    const r = beforeApproveFor({ content_text_or_reference: "See attached.", metadata: { refine: { quality: ["pointer_only"], conflicts_with: [{ id: "x", probability: 0.8 }] } }, last_reviewed_at: null }, ROW);
    expect(r.notes).toHaveLength(2);
    expect(r.blocking).toBe(false);
  });
});

describe("approving over flags asks for a note, never requires one", () => {
  it("approves on the item page with no note, recording \"No reason given.\" (D-632)", () => {
    const { db, id } = seed("We are HITRUST certified.");
    expect(beforeApprove(db, id)?.blocking).toBe(true);
    expect(recordTrustDecisionCore(db, { content_item_id: id, choice: "approve_conditions", actor_id: "nikki.parker", conditions: "This client only" })).toMatchObject({ ok: true });
    expect(db.select().from(S.verification_ledger).all().at(-1)?.note).toBe("No reason given.\nConditions: This client only");
  });

  it("does not ask for a note to reject or return", () => {
    const { db, id } = seed("We are HITRUST certified.");
    expect(recordTrustDecisionCore(db, { content_item_id: id, choice: "reference_only", actor_id: "nikki.parker" }).ok).toBe(true);
  });

  it("approves on the review page with no note, and holds the entry back in bulk", () => {
    const { db, id } = seed("We are HITRUST certified.");
    const single = bulkTrustDecision(db, { ids: [id], choice: "approve_trusted", actor_id: "nikki.parker", hold: false });
    expect(single.ok).toBe(true);
    db.update(S.content_items).set({ trust_status: "imported_unreviewed" }).where(eq(S.content_items.content_item_id, id)).run();
    const other = db.insert(S.content_items).values({ title: "MFA", content_type: "atomic_answer", content_text_or_reference: "We use MFA.", content_hash: "h2", origin: "responsive_export" }).returning().get();
    const bulk = bulkTrustDecision(db, { ids: [id, other.content_item_id], choice: "approve_trusted", note: "Checked against the facts list", actor_id: "nikki.parker" });
    expect(bulk.ok && bulk.changed).toBe(1);
    expect(bulk.ok && bulk.held.map((h) => h.id)).toEqual([id]);
    // The batch's note is about the batch, so a flagged entry still waits for its own page.
    expect(bulk.ok && bulk.held[0].why).toMatch(/certifications check|checks flag/);
  });
});
