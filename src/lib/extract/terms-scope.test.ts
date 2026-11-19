import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { package_items, requirement_gates, requirements, rfp_opportunities, source_references, workflow_events } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "./outline";
import { removedRows } from "./removed-rows";
import { putBackRow } from "./requirement-undo";
import { correctPackageItem } from "@/lib/ingest/corrections";
import { applyTermsScope, putBackTermsScope } from "./terms-scope";

const joana = { actor_id: "joana", correlation_id: "put-back-1", via: "button" } as Principal;

/**
 * The day-one test from the plan: a terms file with 3 clauses, 1 gate, 1 duty and 1 question. After the rule, the gate,
 * the duty and the question are listed, the 3 clauses are set aside and each can be put back. A clause in the RFP itself stays.
 */
function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Back office support", issuer_name: "A utility", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const file = (name: string, document_type: string) =>
    db
      .insert(package_items)
      .values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "nikki.parker", storage_reference: `unused/${name}`, document_type, version_status: "current", requirements_source: true })
      .returning()
      .get().package_item_id;
  const terms = file("Terms and conditions.pdf", "terms");
  const rfp = file("RFP.pdf", "solicitation");
  let ordinal = 0;
  const row = (from: string, kind: "boilerplate" | "question" | "instruction", text: string, second_read_kind: "instruction" | null = null) => {
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: from, locator_type: "page", locator_value: "1", captured_by: "extract" }).returning().get().source_reference_id;
    return db
      .insert(requirements)
      .values({ rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "general", kind, mandatory_level: "informational", source_reference_ids: [ref], second_read_kind })
      .returning()
      .get().requirement_id;
  };
  const law = row(terms, "boilerplate", "This Agreement is governed by the laws of the Commonwealth.");
  const term = row(terms, "boilerplate", '"Work" means the services in Exhibit A.');
  const notice = row(terms, "boilerplate", "Notices go to the addresses on the first page.");
  const gate = row(terms, "boilerplate", "Bidder holds a collection agency licence in the state.");
  db.insert(requirement_gates).values({ rfp_id, requirement_id: gate, gate_category: "licensing", system_classification: "pass_candidate", system_rationale: "Read.", confidence: 0.9 }).run();
  const duty = row(terms, "boilerplate", "The Contractor shall carry $5M cyber insurance.", "instruction");
  const question = row(terms, "question", "Describe your insurance coverage.");
  const inRfp = row(rfp, "boilerplate", "The Company was founded in 1881.");
  return { db, rfp_id, terms, law, term, notice, gate, duty, question, inRfp };
}

const statusOf = (db: ReturnType<typeof openDb>, id: string) => db.select({ s: requirements.status, k: requirements.kind }).from(requirements).where(eq(requirements.requirement_id, id)).get()!;

describe("applyTermsScope: a terms file lists only what TSI must act on (R1)", () => {
  it("sets aside the clauses and keeps the gate, the duty, the question and the RFP's own rows", () => {
    const s = setup();
    expect(applyTermsScope(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" })).toEqual({ set_aside: 3 });
    for (const id of [s.law, s.term, s.notice]) expect(statusOf(s.db, id).s).toBe(REMOVED_STATUS);
    for (const id of [s.gate, s.duty, s.question, s.inRfp]) expect(statusOf(s.db, id).s).not.toBe(REMOVED_STATUS);
    const events = s.db.select().from(workflow_events).where(eq(workflow_events.correlation_id, "read-1")).all();
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.event_type === "requirement.removed" && (e.metadata as { reason: string }).reason === "terms_scope")).toBe(true);
  });

  it("lists Signet's set-asides under Left off the list, and each can be put back as it was", () => {
    const s = setup();
    applyTermsScope(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" });
    const listed = removedRows(s.db, s.rfp_id);
    expect(listed.map((r) => r.id)).toEqual([s.law, s.term, s.notice]);
    expect(listed[0]).toMatchObject({ by: "Signet", reason: "Contract text, set aside by Signet" });
    expect(putBackRow(s.db, joana, { rfp_id: s.rfp_id, requirement_id: s.term }).ok).toBe(true);
    expect(statusOf(s.db, s.term)).toEqual({ s: "unreviewed", k: "boilerplate" });
  });

  it("runs again without setting aside a row a person put back", () => {
    const s = setup();
    applyTermsScope(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" });
    putBackRow(s.db, joana, { rfp_id: s.rfp_id, requirement_id: s.law });
    expect(applyTermsScope(s.db, { rfp_id: s.rfp_id, correlation_id: "read-2" })).toEqual({ set_aside: 0 });
    expect(statusOf(s.db, s.law).s).not.toBe(REMOVED_STATUS);
  });

  it("puts back every set-aside row of a file in one act", () => {
    const s = setup();
    applyTermsScope(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" });
    expect(putBackTermsScope(s.db, joana, { rfp_id: s.rfp_id, package_item_id: s.terms })).toEqual({ put_back: 3 });
    expect(removedRows(s.db, s.rfp_id)).toEqual([]);
  });

  it("follows the file's type: away from terms brings the rows back, back to terms sets them aside again", () => {
    const s = setup();
    applyTermsScope(s.db, { rfp_id: s.rfp_id, correlation_id: "read-1" });
    const retype = (document_type: string) =>
      correctPackageItem(s.db, { rfp_id: s.rfp_id, package_item_id: s.terms, actor_id: "nikki.parker", document_type, version_status: "current", required_for_response: true });
    expect(retype("solicitation").ok).toBe(true);
    for (const id of [s.law, s.term, s.notice]) expect(statusOf(s.db, id).s).not.toBe(REMOVED_STATUS);
    expect(retype("terms").ok).toBe(true);
    for (const id of [s.law, s.term, s.notice]) expect(statusOf(s.db, id).s).toBe(REMOVED_STATUS);
  });
});
