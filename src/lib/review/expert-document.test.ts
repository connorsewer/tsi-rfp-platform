import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_desks, expert_documents, package_items, people, requirement_gates, requirements, review_requests, rfp_opportunities, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { inDocumentOrder } from "@/lib/extract/outline";
import { askOnGates } from "./gate-ask";
import { recordVerdict } from "./gate-verdicts";
import { sendTargets } from "./expert-document-targets";
import { planDocumentSend, sendDocument, wholeFileText } from "./expert-document";

// D-270: a file, or a heading's section of it, sent whole to one expert, on their one link, in the document's order.

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "UCLA", issuer_name: "UCLA" }).returning().get();
  const mike = db.insert(people).values({ name: "Mike Morris", department: "IT" }).returning().get();
  const joel = db.insert(people).values({ name: "Joel Lane", department: "Legal" }).returning().get();
  const file = (name: string) =>
    db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: `${name}.pdf`, normalized_display_name: `${name}.pdf`, storage_reference: `/tmp/${name}.pdf`, captured_by: "test" }).returning().get();
  const appendix = file("Appendix - Data Security");
  let n = 0;
  const row = (kind: string, label: string | null, text: string, extra: Partial<typeof requirements.$inferInsert> = {}, from = appendix.package_item_id) => {
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: from, locator_type: "page", locator_value: "1", captured_by: "test" }).returning().get();
    return db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "security", source_label: label, kind: kind as never, mandatory_level: kind === "heading" || kind === "boilerplate" ? "informational" : "mandatory", heading_level: kind === "heading" ? 1 : null, source_reference_ids: [ref.source_reference_id], ...extra })
      .returning()
      .get();
  };
  return { db, rfp, mike, joel, file, appendix, row };
}

describe("send a document to an expert (D-270)", () => {
  it("puts every question and gate of a file on the expert's one link, in the file's order", () => {
    const { db, rfp, mike, appendix, row } = seed();
    row("heading", "ARTICLE 1", "PURPOSE");
    row("boilerplate", "A", "In the course of providing the Services, Supplier may gain access to Institutional Information.");
    const plan1 = row("instruction", "C.1", "Supplier's information security plan must be supported by a third-party review or certification.");
    const q = row("question", "Ex 1.2", "Select all data types that apply.");
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!sent.ok) throw new Error(sent.message);
    expect(sent.result.sent).toBe(2);
    expect(sent.result.path).toMatch(/^\/r\//);
    expect(sent.result.document.title).toBe("Appendix - Data Security");
    expect(sent.result.document.mode).toBe("items");
    // The instruction took Mike as its expert (D-509), so it became his gate (D-209). The question is only asked:
    // its Writer stays empty for a person to set (D-302).
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, plan1.requirement_id)).get()?.expert_person_id).toBe(mike.person_id);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, q.requirement_id)).get()?.proposed_domain_owner_id).toBeNull();
    expect(db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, plan1.requirement_id)).get()?.final_disposition).toBe("unresolved");
    const qs = db.select().from(sme_questions).all();
    expect(qs.map((x) => [x.requirement_id, x.status, x.expert_document_id])).toEqual([
      [plan1.requirement_id, "awaiting_response", sent.result.document.expert_document_id],
      [q.requirement_id, "awaiting_response", sent.result.document.expert_document_id],
    ]);
    expect(qs[0].subject).toBe("C.1 Can TSI meet this?");
    // D-578: the gate says which headings it sits under.
    expect(qs[0].body.startsWith("Under: ARTICLE 1 PURPOSE\n\n")).toBe(true);
    expect(qs[1].subject).toBe("Ex 1.2: Select all data types that apply.");
    expect(qs[1].ai_run_id).toBeNull();
    expect(db.select().from(expert_desks).all()).toHaveLength(1);
    expect(db.select().from(review_requests).all()).toHaveLength(2);
  });

  it("asks a question whose Writer is someone else and leaves the Writer as it is (D-302)", () => {
    const { db, rfp, mike, joel, appendix, row } = seed();
    const q = row("question", "Ex 1.2", "Select all data types that apply.", { proposed_domain_owner_id: joel.person_id });
    const plan = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id });
    if (!plan.ok) throw new Error(plan.message);
    expect([plan.plan.items.map((i) => i.label), plan.plan.owned_elsewhere]).toEqual([["Ex 1.2"], []]);
    for (const others of ["add", "move"] as const) {
      db.delete(sme_questions).run();
      db.delete(expert_documents).run();
      const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker", others });
      if (!sent.ok) throw new Error(sent.message);
      expect(db.select().from(sme_questions).get()?.sme_person_id).toBe(mike.person_id);
      expect(db.select().from(requirements).where(eq(requirements.requirement_id, q.requirement_id)).get()?.proposed_domain_owner_id).toBe(joel.person_id);
    }
  });

  it("asks boilerplate a person made a gate, and leaves other boilerplate to read (D-284)", () => {
    const { db, rfp, mike, appendix, row } = seed();
    row("boilerplate", "A", "Supplier may gain access to Institutional Information.");
    const terms = row("boilerplate", "B", "Supplier shall indemnify UC against all claims arising from a Breach.");
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: terms.requirement_id, gate_category: "insurance", system_classification: "unresolved", system_rationale: "Marked by a person.", confidence: 0 }).run();
    const plan = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id });
    if (!plan.ok) throw new Error(plan.message);
    expect([plan.plan.mode, plan.plan.items.map((i) => [i.label, i.kind])]).toEqual(["items", [["B", "gate"]]]);
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!sent.ok) throw new Error(sent.message);
    const q = db.select().from(sme_questions).get()!;
    expect([q.requirement_id, q.subject]).toEqual([terms.requirement_id, "B Can TSI meet this?"]);
    const gate = db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, terms.requirement_id)).get()!;
    const drafted = db.select().from(workflow_events).where(eq(workflow_events.event_type, "sme_question.drafted")).get()!;
    expect(drafted.metadata).toMatchObject({ gate_id: gate.gate_id });
    // It stays boilerplate, with no owner (D-284).
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, terms.requirement_id)).get()).toMatchObject({ kind: "boilerplate", proposed_domain_owner_id: null });
  });

  it("sends a heading's section only", () => {
    const { db, rfp, mike, row } = seed();
    const art1 = row("heading", "ARTICLE 1", "PURPOSE");
    row("question", "1.A", "Describe your security program.");
    row("heading", "ARTICLE 2", "COSTS");
    row("instruction", "2.A", "Supplier must reimburse UC for reasonable costs related to Breaches.");
    const plan = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: art1.requirement_id }, person_id: mike.person_id });
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.plan.items.map((i) => i.label)).toEqual(["1.A"]);
    expect(plan.plan.title).toBe("Appendix - Data Security, ARTICLE 1 PURPOSE");
  });

  it("adds the expert to rows someone else owns by default, and the owner keeps them", () => {
    const { db, rfp, mike, joel, appendix, row } = seed();
    row("question", "1", "Describe your plan.");
    const r = row("instruction", "2", "Supplier must reimburse UC for costs.", { expert_person_id: joel.person_id, expert_set_by: "nikki.parker" });
    const plan = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id });
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.plan.owned_elsewhere.map((o) => [o.label, o.owner])).toEqual([["2", "Joel Lane"]]);
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!sent.ok) throw new Error(sent.message);
    expect([sent.result.sent, sent.result.left]).toEqual([2, []]);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, r.requirement_id)).get()?.expert_person_id).toBe(joel.person_id);
    expect(db.select().from(sme_questions).all().map((q) => q.sme_person_id)).toEqual([mike.person_id, mike.person_id]);
  });

  it("leaves rows someone else owns off when asked to", () => {
    const { db, rfp, mike, joel, appendix, row } = seed();
    row("question", "1", "Describe your plan.");
    row("instruction", "2", "Supplier must reimburse UC for costs.", { expert_person_id: joel.person_id, expert_set_by: "nikki.parker" });
    const left = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker", others: "leave" });
    if (!left.ok) throw new Error(left.message);
    expect(left.result.left).toEqual(["2"]);
    expect(db.select().from(sme_questions).all()).toHaveLength(1);
  });

  it("sends the same section to a second person who only confirms: one item, no owner changes", () => {
    const { db, rfp, mike, joel, appendix, row } = seed();
    const art8 = row("heading", "ARTICLE 8", "NOTIFICATION OF CORRESPONDENCE");
    const g = row("instruction", "8.A", "Supplier must notify UC of any correspondence about Institutional Information.");
    row("question", "8.B", "Describe how you would notify UC.");
    const toMike = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!toMike.ok) throw new Error(toMike.message);
    const toJoel = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: art8.requirement_id }, person_id: joel.person_id, actor_id: "nikki.parker", ask_kind: "confirm_only" });
    if (!toJoel.ok) throw new Error(toJoel.message);
    expect(toJoel.result.document.ask_kind).toBe("confirm_only");
    expect(toJoel.result.sent).toBe(1);
    const his = db.select().from(sme_questions).where(eq(sme_questions.sme_person_id, joel.person_id)).all();
    expect(his.map((q) => [q.requirement_id, q.subject])).toEqual([[art8.requirement_id, "Appendix - Data Security, ARTICLE 8 NOTIFICATION OF CORRESPONDENCE: can TSI meet everything in this section?"]]);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, g.requirement_id)).get()?.expert_person_id).toBe(mike.person_id);
    // Two people on Article 8, one row each; Mike's items stay his.
    expect(db.select().from(expert_documents).all()).toHaveLength(2);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_person_id, mike.person_id)).all()).toHaveLength(2);
  });

  it("refuses the same range to the same person while their review is open", () => {
    const { db, rfp, mike, appendix, row } = seed();
    row("question", "1", "Describe your plan.");
    const first = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!first.ok) throw new Error(first.message);
    const again = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id });
    expect(again).toMatchObject({ ok: false, message: "Appendix - Data Security is already on Mike Morris's link. Close that review first to send it again." });
  });

  it("sends a whole file to a second person on the same gate row", () => {
    const { db, rfp, mike, joel, file } = seed();
    const terms = file("Terms and Conditions");
    for (const p of [mike, joel]) {
      const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: terms.package_item_id }, person_id: p.person_id, actor_id: "nikki.parker" });
      if (!sent.ok) throw new Error(sent.message);
    }
    expect(db.select().from(requirements).all()).toHaveLength(1);
    expect(db.select().from(requirements).get()?.expert_person_id).toBe(mike.person_id);
    expect(new Set(db.select().from(sme_questions).all().map((q) => q.requirement_id)).size).toBe(1);
    expect(db.select().from(sme_questions).all()).toHaveLength(2);
  });

  it("moves rows someone else owns when asked", () => {
    const { db, rfp, mike, joel, appendix, row } = seed();
    const r = row("instruction", "2", "Supplier must reimburse UC for costs.", { expert_person_id: joel.person_id, expert_set_by: "nikki.parker" });
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker", others: "move" });
    if (!sent.ok) throw new Error(sent.message);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, r.requirement_id)).get()?.expert_person_id).toBe(mike.person_id);
    expect(sent.result.sent).toBe(1);
  });

  it("leaves decided gates and Not a gate rows off, and refuses when nothing is open", () => {
    const { db, rfp, mike, appendix, row } = seed();
    const a = row("instruction", "1", "Supplier must hold cyber insurance.");
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: a.requirement_id, gate_category: "security", system_classification: "unresolved", system_rationale: "x", confidence: 0.5, final_disposition: "pass", decided_by: "nikki.parker" }).run();
    const b = row("instruction", "2", "Supplier must notify UC within 72 hours.");
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: b.requirement_id, gate_category: "security", system_classification: "unresolved", system_rationale: "x", confidence: 0.5, final_disposition: "not_a_gate", decided_by: "nikki.parker" }).run();
    const plan = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id });
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.plan.decided).toEqual(["1"]);
    expect(plan.plan.items).toEqual([]);
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker" });
    expect(sent.ok).toBe(false);
  });

  it("joins a gate already out to the same person instead of asking twice, and Send gates to experts skips what a document sent", () => {
    const { db, rfp, mike, appendix, row } = seed();
    const a = row("instruction", "1", "Supplier must hold cyber insurance.", { expert_person_id: mike.person_id, expert_set_by: "nikki.parker" });
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: a.requirement_id, gate_category: "security", system_classification: "unresolved", system_rationale: "x", confidence: 0.5 }).run();
    const b = row("question", "2", "Describe your plan.");
    const first = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], sme_person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!first.ok) throw new Error(first.message);
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!sent.ok) throw new Error(sent.message);
    expect([sent.result.sent, sent.result.joined]).toEqual([1, 1]);
    // Their link stays the one they have: nothing replaced it.
    expect(sent.result.path).toBeNull();
    expect(db.select().from(expert_desks).all()).toHaveLength(1);
    expect(db.select().from(sme_questions).all().every((q) => q.expert_document_id === sent.result.document.expert_document_id)).toBe(true);
    const again = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], sme_person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!again.ok) throw new Error(again.message);
    expect(again.skipped).toEqual([{ label: "1", why: "already_asked" }]);
    expect(b).toBeTruthy();
  });

  it("sends a file not read for requirements as one gate row that holds the compliance matrix open", () => {
    const { db, rfp, mike, file } = seed();
    const terms = file("Terms and Conditions");
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: terms.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!sent.ok) throw new Error(sent.message);
    expect(sent.result.document.mode).toBe("whole_file");
    expect(sent.result.document.package_item_id).toBe(terms.package_item_id);
    const added = db.select().from(requirements).all();
    expect(added.map((r) => [r.requirement_text, r.kind, r.mandatory_level, r.expert_person_id])).toEqual([[wholeFileText("Terms and Conditions"), "instruction", "mandatory", mike.person_id]]);
    expect(db.select().from(requirement_gates).all()).toHaveLength(1);
    const q = db.select().from(sme_questions).get()!;
    expect(q.subject).toBe("Terms and Conditions: can TSI accept it as written?");
    const m = complianceMatrix(db, rfp.rfp_id);
    expect(m.blocking.map((r) => [r.requirement, r.note])).toEqual([[wholeFileText("Terms and Conditions"), "Gate not decided"]]);
    expect(db.select().from(expert_documents).all()).toHaveLength(1);
  });

  it("sends a section with nothing to answer or decide as one gate row under its heading (D-312)", () => {
    const { db, rfp, mike, joel, row } = seed();
    const s73 = row("heading", "7.3", "Data Security");
    row("boilerplate", "(a)", "Supplier will keep Institutional Information confidential.");
    row("boilerplate", "(b)", "Supplier will return all data at the end of the Agreement.");
    row("heading", "7.4", "Insurance");
    const plan = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: s73.requirement_id }, person_id: mike.person_id });
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.plan.adds_gate).toEqual({ text: wholeFileText("7.3 Data Security"), title: "7.3 Data Security" });
    expect(sendTargets(db, rfp.rfp_id).headings.map((h) => [h.name, h.section])).toEqual([["Data Security", "adds"], ["Insurance", null]]);
    // Sent as "only confirm", it still asks the one question.
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: s73.requirement_id }, person_id: mike.person_id, actor_id: "nikki.parker", ask_kind: "confirm_only" });
    if (!sent.ok) throw new Error(sent.message);
    expect([sent.result.document.mode, sent.result.document.ask_kind, sent.result.sent]).toEqual(["items", "answer_and_confirm", 1]);
    // It sits first under 7.3, so the section holds it and the matrix keeps it open.
    const added = inDocumentOrder(db, rfp.rfp_id)[1];
    expect([added.requirement_text, added.kind, added.mandatory_level, added.expert_person_id]).toEqual([wholeFileText("7.3 Data Security"), "instruction", "mandatory", mike.person_id]);
    expect(db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, added.requirement_id)).get()?.final_disposition).toBe("unresolved");
    const q = db.select().from(sme_questions).get()!;
    expect([q.requirement_id, q.subject]).toEqual([added.requirement_id, "7.3 Data Security: can TSI accept it as written?"]);
    const m = complianceMatrix(db, rfp.rfp_id);
    expect(m.blocking.map((r) => [r.requirement, r.note])).toEqual([[wholeFileText("7.3 Data Security"), "Gate not decided"]]);
    // A second expert on the same section is asked the same row, in the same words, even as "only confirm",
    // and no second row is added.
    expect(sendTargets(db, rfp.rfp_id).headings[0].section).toBe("has");
    const toJoel = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: s73.requirement_id }, person_id: joel.person_id, actor_id: "nikki.parker", ask_kind: "confirm_only" });
    if (!toJoel.ok) throw new Error(toJoel.message);
    expect(toJoel.result.document.ask_kind).toBe("answer_and_confirm");
    expect(db.select().from(requirements).all().filter((r) => r.kind === "instruction")).toHaveLength(1);
    const joelQ = db.select().from(sme_questions).all().find((x) => x.sme_person_id === joel.person_id)!;
    expect([joelQ.requirement_id, joelQ.subject]).toEqual([added.requirement_id, "7.3 Data Security: can TSI accept it as written?"]);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, added.requirement_id)).get()?.expert_person_id).toBe(mike.person_id);
  });

  it("asks one thing on one added gate row when only confirming a section with no gate, and the gate stands for its rows (D-353)", () => {
    const { db, rfp, mike, joel, row } = seed();
    const x = row("heading", null, "ATTACHMENT X – DATA SHARING AND BUSINESS ASSOCIATE AGREEMENT");
    const taken = row("instruction", "1", "Privacy and Security Safeguards. CONTRACTOR shall maintain safeguards.");
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: taken.requirement_id, gate_category: "privacy", system_classification: "pass_candidate", system_rationale: "test", confidence: 0.5, final_disposition: "not_a_gate" }).run();
    const audits = row("instruction", "2", "Investigation. CONTRACTOR shall investigate any Privacy Incident.");
    const report = row("instruction", "3", "Final report. CONTRACTOR will report on completion of its investigation.");
    const q = row("question", "4", "Name the person who receives breach reports.");
    row("heading", "Y", "Exhibit D: Other terms");
    const outside = row("instruction", "5", "Outside the attachment.");
    const before = sendTargets(db, rfp.rfp_id).headings.map((h) => [h.name, h.section, h.confirm_adds]);
    expect(before).toEqual([["ATTACHMENT X – DATA SHARING AND BUSINESS ASSOCIATE AGREEMENT", null, true], ["Exhibit D: Other terms", null, true]]);
    // Answer and confirm still goes row by row; only confirming adds the one row.
    const rowByRow = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: x.requirement_id }, person_id: mike.person_id });
    if (!rowByRow.ok) throw new Error(rowByRow.message);
    expect([rowByRow.plan.adds_gate, rowByRow.plan.covers_section, rowByRow.plan.items.length]).toEqual([null, false, 3]);
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: x.requirement_id }, person_id: mike.person_id, actor_id: "joana.ramos", ask_kind: "confirm_only" });
    if (!sent.ok) throw new Error(sent.message);
    expect([sent.result.document.ask_kind, sent.result.sent]).toEqual(["answer_and_confirm", 1]);
    const added = inDocumentOrder(db, rfp.rfp_id)[1];
    expect([added.requirement_text, added.mandatory_level, added.expert_person_id]).toEqual([wholeFileText("ATTACHMENT X – DATA SHARING AND BUSINESS ASSOCIATE AGREEMENT"), "mandatory", mike.person_id]);
    // No row in the section changed expert, and no second gate was made.
    expect([audits, report].map((r) => db.select().from(requirements).where(eq(requirements.requirement_id, r.requirement_id)).get()?.expert_person_id)).toEqual([null, null]);
    expect(db.select().from(requirement_gates).all().filter((g) => g.final_disposition === "unresolved")).toHaveLength(1);
    const asked = db.select().from(sme_questions).all();
    expect(asked.map((a) => [a.requirement_id, a.subject])).toEqual([[added.requirement_id, "ATTACHMENT X – DATA SHARING AND BUSINESS ASSOCIATE AGREEMENT: can TSI accept it as written?"]]);
    const note = (id: string) => complianceMatrix(db, rfp.rfp_id).rows.find((r) => r.id === id)!;
    const waits = `Waits on the section's gate, "Accept ATTACHMENT X – DATA SHARING AND BUSINESS ASSOCIATE AGREEMENT as written"`;
    expect([note(audits.requirement_id).note, note(report.requirement_id).note, note(outside.requirement_id).note]).toEqual([waits, waits, "Nobody has confirmed how the response meets it"]);
    expect(note(taken.requirement_id).state).toBe("met");
    // The section now has its gate row: a second expert only confirming is asked about the same row.
    expect(sendTargets(db, rfp.rfp_id).headings[0].confirm_adds).toBe(false);
    const toJoel = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: x.requirement_id }, person_id: joel.person_id, actor_id: "joana.ramos", ask_kind: "confirm_only" });
    if (!toJoel.ok) throw new Error(toJoel.message);
    expect(db.select().from(requirements).all().filter((r) => r.requirement_text === added.requirement_text)).toHaveLength(1);
    // Both experts say "We meet this": the gate passes, and the rows under it with no gate of their own are met.
    for (const p of [mike, joel]) {
      const question = db.select().from(sme_questions).all().find((a) => a.sme_person_id === p.person_id)!;
      recordVerdict(db, { question, verdict: "meets", person_id: p.person_id, now: new Date("2026-11-02T16:00:00Z") });
    }
    expect(db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, added.requirement_id)).get()?.final_disposition).toBe("pass");
    const m = complianceMatrix(db, rfp.rfp_id);
    expect(m.rows.filter((r) => [audits.requirement_id, report.requirement_id].includes(r.id)).map((r) => r.state)).toEqual(["met", "met"]);
    expect(note(audits.requirement_id).note).toMatch(/^Section's gate "Accept ATTACHMENT X .* as written": gate passed/);
    // A question still needs its answer; a row outside the section is not covered.
    expect(m.blocking.map((r) => r.id)).toEqual([q.requirement_id, outside.requirement_id]);
  });

  it("does not add a row when only confirming a section whose next heading it holds only by sitting beside it (D-353)", () => {
    const { db, rfp, mike, row } = seed();
    const outer = row("heading", null, "Exhibit C: Business Associate Agreement");
    row("heading", null, "Attachment X: Data Sharing Terms");
    row("instruction", "1", "CONTRACTOR shall report every Breach.");
    expect(sendTargets(db, rfp.rfp_id).headings.map((h) => h.confirm_adds)).toEqual([false, true]);
    const plan = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: outer.requirement_id }, person_id: mike.person_id, ask_kind: "confirm_only" });
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.plan.adds_gate).toBeNull();
  });

  it("covers only rows from the section's own file, and rows added by hand (D-353)", () => {
    const { db, rfp, mike, file, row } = seed();
    const h = row("heading", null, "Attachment X");
    const inside = row("instruction", "1", "CONTRACTOR shall report every Breach.");
    const next = file("Pricing");
    const other = row("instruction", "P.1", "Submit prices in the form given.", {}, next.package_item_id);
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: h.requirement_id }, person_id: mike.person_id, actor_id: "joana.ramos", ask_kind: "confirm_only" });
    if (!sent.ok) throw new Error(sent.message);
    const notes = new Map(complianceMatrix(db, rfp.rfp_id).rows.map((r) => [r.id, r.note] as const));
    expect(notes.get(inside.requirement_id)).toMatch(/^Waits on the section's gate/);
    expect(notes.get(other.requirement_id)).toBe("Nobody has confirmed how the response meets it");
  });

  it("does not add a row when only confirming a section that has a gate, open or passed (D-353)", () => {
    const { db, rfp, mike, row } = seed();
    const h = row("heading", "7.6", "Security");
    const g = row("instruction", "(a)", "Supplier will encrypt data at rest.");
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: g.requirement_id, gate_category: "security", system_classification: "pass_candidate", system_rationale: "test", confidence: 0.5, final_disposition: "unresolved" }).run();
    row("instruction", "(b)", "Supplier will log access.");
    expect(sendTargets(db, rfp.rfp_id).headings[0].confirm_adds).toBe(false);
    const plan = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: h.requirement_id }, person_id: mike.person_id, ask_kind: "confirm_only" });
    if (!plan.ok) throw new Error(plan.message);
    expect([plan.plan.adds_gate, plan.plan.covers_section]).toEqual([null, false]);
  });

  it("refuses a heading with nothing under it, and asks a whole file's row under the last heading as a gate (D-312)", () => {
    const { db, rfp, mike, file, row } = seed();
    const reserved = row("heading", "7.5", "Reserved");
    expect(planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: reserved.requirement_id }, person_id: mike.person_id })).toEqual({ ok: false, message: "Nothing is under that heading to send." });
    const terms = file("Terms");
    const whole = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: terms.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!whole.ok) throw new Error(whole.message);
    // The file's row went in last, so 7.5 holds it; it is not the section's own row.
    const plan = planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: reserved.requirement_id }, person_id: mike.person_id });
    if (!plan.ok) throw new Error(plan.message);
    expect([plan.plan.adds_gate, plan.plan.section_gates, plan.plan.one_ask]).toEqual([null, {}, false]);
  });

  it("refuses a person who isn't on People and a file on another RFP", () => {
    const { db, rfp, mike, appendix } = seed();
    expect(planDocumentSend(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: "nobody" }).ok).toBe(false);
    const other = db.insert(rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Other" }).returning().get();
    expect(planDocumentSend(db, { rfp_id: other.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id }).ok).toBe(false);
  });
});
