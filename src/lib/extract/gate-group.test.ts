import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { package_items, people, requirement_gates, requirements, rfp_opportunities, source_references, workflow_events } from "@/lib/domain/schema";
import { sendDocument } from "@/lib/review/expert-document";
import { documentPage, saveDocumentAnswer } from "@/lib/review/expert-document-view";
import { askedByGate, choiceSplit, settleGates, verdictState } from "@/lib/review/gate-verdicts";
import { expertLinkByToken } from "@/lib/review/expert-page";
import { choiceWords } from "./choice-words";
import { buildGatesExport } from "./gates-export";
import { makeOneGate, oneGateSentence, planOneGate, separateGates } from "./gate-group";
import { markGate } from "./gate-mark";
import { removeRequirement } from "./edit";
import { requirementsView } from "./requirements-view";

// D-402: a person makes a "Select one" group one gate; the expert names which choice is true.

const NOW = new Date("2026-11-06T02:00:00.000Z");

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Minnesota DCT", issuer_name: "Minnesota", lifecycle_state: "drafting", opportunity_owner_id: "nikki.parker" }).returning().get();
  const kelsey = db.insert(people).values({ name: "Kelsey Hart", department: "HR" }).returning().get();
  const sam = db.insert(people).values({ name: "Sam Ortiz", department: "HR" }).returning().get();
  const file = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: "Attachment D.pdf", normalized_display_name: "Attachment D.pdf", storage_reference: "/tmp/d.pdf", captured_by: "test" })
    .returning()
    .get();
  let n = 0;
  const row = (kind: string, label: string | null, text: string) => {
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: file.package_item_id, locator_type: "page", locator_value: "1", captured_by: "test" }).returning().get();
    return db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "staffing", source_label: label, kind: kind as never, mandatory_level: kind === "heading" ? "informational" : "mandatory", heading_level: kind === "heading" ? 1 : null, source_reference_ids: [ref.source_reference_id] })
      .returning()
      .get();
  };
  const head = row("heading", "D", "Workforce Certificate. Select one:");
  const a = row("instruction", "#247", "Workforce Certificate under the name:");
  const b = row("instruction", "#249", "Equal Pay Certificate under the name:");
  const c = row("instruction", "#251", "We are exempt. We have not had more than 40 full-time employees in Minnesota in the last 12 months.");
  const d = row("instruction", "#253", "We have applied for a Workforce Certificate on this date:");
  row("heading", "E", "Affidavit");
  const e = row("instruction", "#260", "Sign the affidavit.");
  for (const r of [a, b, c, d, e]) {
    const m = markGate(db, { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, actor_id: "nikki.parker" });
    if (!m.ok) throw new Error(m.message);
  }
  const gate = (r: { requirement_id: string }) => db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, r.requirement_id)).get()!;
  const ids = [d, b, a, c].map((r) => r.requirement_id);
  const make = () => makeOneGate(db, { rfp_id: rfp.rfp_id, requirement_ids: ids, actor_id: "nikki.parker" });
  const confirm = (person_id: string) => {
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: head.requirement_id }, person_id, actor_id: "nikki.parker", now: NOW, ask_kind: "confirm_only" });
    if (!sent.ok) throw new Error(sent.message);
    const token = sent.result.path!.replace(/^\/r\//, "");
    const id = sent.result.document.expert_document_id;
    const page = documentPage(db, { rfp_id: rfp.rfp_id, person_id: expertLinkByToken(db, token)!.person_id }, token, id)!;
    if (!page.confirm) throw new Error("no confirm item");
    const item = { item: page.confirm };
    const say = (verdict: "meets" | "cannot", gate_choices?: Record<string, string>, answer = "") =>
      saveDocumentAnswer(db, { token, expert_document_id: id, sme_question_id: item.item.sme_question_id, answer, verdict, gate_choices, now: NOW });
    return { say };
  };
  return { db, rfp, kelsey, sam, a, b, c, d, e, gate, make, confirm };
}

describe("Make one gate (D-402)", () => {
  it("keeps the first row's gate with every choice, and records the others Not a gate with the reason, as one act", () => {
    const { db, rfp, a, b, c, d, gate, make } = seed();
    const planned = planOneGate(db, { rfp_id: rfp.rfp_id, requirement_ids: [d.requirement_id, a.requirement_id, b.requirement_id, c.requirement_id] });
    if (!planned.ok) throw new Error(planned.message);
    expect(oneGateSentence(planned.plan)).toBe("The first row, #247 Workforce Certificate under the name, stays the gate, and the other 3 become choices in it.");
    const r = make();
    expect(r).toMatchObject({ ok: true, message: "One gate on #247, with 4 choices." });
    expect(gate(a)).toMatchObject({ final_disposition: "unresolved", choice_requirement_ids: [a, b, c, d].map((x) => x.requirement_id) });
    for (const x of [b, c, d]) expect(gate(x)).toMatchObject({ final_disposition: "not_a_gate", decided_by: "nikki.parker", decision_notes: "A choice in the gate on #247" });
    const events = db.select().from(workflow_events).where(eq(workflow_events.correlation_id, r.ok ? r.batch : "")).all();
    expect(events.map((e) => e.event_type).sort()).toEqual(["requirement_gate.choices_set", "requirement_gate.disposition_recorded", "requirement_gate.disposition_recorded", "requirement_gate.disposition_recorded"]);
  });

  it("refuses one row, rows under different headings, rows that are not gates, and a group already made", () => {
    const { db, rfp, a, b, e, make } = seed();
    const one = (ids: string[]) => makeOneGate(db, { rfp_id: rfp.rfp_id, requirement_ids: ids, actor_id: "nikki.parker" });
    expect(one([a.requirement_id])).toEqual({ ok: false, message: "Select at least two gates to make one gate." });
    expect(one([a.requirement_id, e.requirement_id])).toEqual({ ok: false, message: "#247 and #260 are under different headings. Select the choices under one heading." });
    expect(make().ok).toBe(true);
    expect(one([a.requirement_id, b.requirement_id])).toEqual({ ok: false, message: "#249 is not a gate. Select only gates." });
  });

  it("refuses a gate out with an expert, in words that say what to do", () => {
    const { db, rfp, a, b, kelsey, confirm } = seed();
    confirm(kelsey.person_id);
    expect(makeOneGate(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id, b.requirement_id], actor_id: "nikki.parker" })).toEqual({
      ok: false,
      message: "The gate on #247 is out with Kelsey Hart. Make one gate before you send the gates to an expert.",
    });
  });

  it("makes the gates again, as they were, until an expert is asked about the one gate", () => {
    const { db, rfp, a, b, c, d, kelsey, gate, make, confirm } = seed();
    expect(make().ok).toBe(true);
    expect(separateGates(db, { rfp_id: rfp.rfp_id, gate_id: gate(a).gate_id, actor_id: "nikki.parker" })).toEqual({ ok: true, message: "#247 and its 3 choices are 4 gates again." });
    for (const x of [a, b, c, d]) expect(gate(x)).toMatchObject({ final_disposition: "unresolved", decided_by: null, choice_requirement_ids: null });
    expect(make().ok).toBe(true);
    const k = confirm(kelsey.person_id);
    expect(separateGates(db, { rfp_id: rfp.rfp_id, gate_id: gate(a).gate_id, actor_id: "nikki.parker" })).toEqual({
      ok: false,
      message: "This gate is out with Kelsey Hart, who is asked about one gate. Wait for the answer, then record a gate decision.",
    });
    expect(k.say("meets", { [a.requirement_id]: b.requirement_id }).ok).toBe(true);
    expect(separateGates(db, { rfp_id: rfp.rfp_id, gate_id: gate(a).gate_id, actor_id: "nikki.parker" }).message).toBe("Someone has decided this gate. Record a different decision instead.");
  });
});

describe("the expert names the choice (D-402)", () => {
  it("asks for a choice with We meet this, and passes the one gate with the choice named", () => {
    const { db, rfp, a, b, c, d, kelsey, gate, make, confirm } = seed();
    expect(make().ok).toBe(true);
    const k = confirm(kelsey.person_id);
    expect(k.say("meets")).toEqual({ ok: false, message: "Choose which one is true for TSI first." });
    expect(k.say("meets", { [a.requirement_id]: "not-a-choice" })).toEqual({ ok: false, message: "Choose which one is true for TSI first." });
    expect(gate(a).final_disposition).toBe("unresolved");
    expect(k.say("meets", { [a.requirement_id]: b.requirement_id })).toEqual({ ok: true, message: "Saved." });
    expect(gate(a)).toMatchObject({ final_disposition: "pass", decision_notes: "Every expert asked said TSI meets it: Kelsey Hart, with Equal Pay Certificate under the name." });
    // The three choice rows stay Not a gate; only the one gate was asked.
    for (const x of [b, c, d]) expect(gate(x).final_disposition).toBe("not_a_gate");
    expect([...askedByGate(db, rfp.rfp_id).keys()]).toEqual([gate(a).gate_id]);
  });

  it("needs no choice for We cannot meet this as written", () => {
    const { a, kelsey, gate, make, confirm } = seed();
    expect(make().ok).toBe(true);
    expect(confirm(kelsey.person_id).say("cannot", undefined, "We hold none of these yet.").ok).toBe(true);
    expect(gate(a).final_disposition).toBe("unresolved");
  });

  it("does not pass when two experts name different choices, and says both", () => {
    const { db, rfp, a, b, c, kelsey, sam, gate, make, confirm } = seed();
    expect(make().ok).toBe(true);
    const k = confirm(kelsey.person_id);
    const s = confirm(sam.person_id);
    expect(k.say("meets", { [a.requirement_id]: b.requirement_id }).ok).toBe(true);
    expect(s.say("meets", { [a.requirement_id]: c.requirement_id }).ok).toBe(true);
    expect(gate(a).final_disposition).toBe("unresolved");
    const asked = askedByGate(db, rfp.rfp_id).get(gate(a).gate_id);
    expect(verdictState(asked, gate(a).choice_requirement_ids)).toBe("waiting");
    expect(choiceSplit(asked)).toEqual([
      { choice: b.requirement_id, names: ["Kelsey Hart"] },
      { choice: c.requirement_id, names: ["Sam Ortiz"] },
    ]);
  });
});

describe("after the rows change (D-402 review)", () => {
  it("Undo finds the choice rows after the kept row is relabelled, and counts only what it restores", () => {
    const { db, rfp, a, b, c, d, gate, make } = seed();
    expect(make().ok).toBe(true);
    db.update(requirements).set({ source_label: "#247a" }).where(eq(requirements.requirement_id, a.requirement_id)).run();
    db.update(requirement_gates).set({ decided_by: "sam.ortiz" }).where(eq(requirement_gates.requirement_id, d.requirement_id)).run();
    expect(separateGates(db, { rfp_id: rfp.rfp_id, gate_id: gate(a).gate_id, actor_id: "nikki.parker" }).message).toBe("#247a and its 2 choices are 3 gates again.");
    for (const x of [b, c]) expect(gate(x).final_disposition).toBe("unresolved");
    expect(gate(d).final_disposition).toBe("not_a_gate");
  });

  it("a removed choice row is no longer a choice, on the list or on the expert link", () => {
    const { db, rfp, a, b, c, d, kelsey, make, confirm } = seed();
    expect(make().ok).toBe(true);
    expect(removeRequirement(db, { rfp_id: rfp.rfp_id, requirement_id: d.requirement_id, actor_id: "nikki.parker" }).ok).toBe(true);
    const row = requirementsView(db, rfp.rfp_id).rows.find((r) => r.id === a.requirement_id)!;
    expect(row.gate!.choices!.map((x) => x.name)).toEqual(["#247", "#249", "#251"]);
    const k = confirm(kelsey.person_id);
    expect(k.say("meets", { [a.requirement_id]: d.requirement_id })).toEqual({ ok: false, message: "Choose which one is true for TSI first." });
    expect(k.say("meets", { [a.requirement_id]: c.requirement_id }).ok).toBe(true);
    void b;
  });

  it("records the pass again when the expert names a different choice, and reopens when two now differ", () => {
    const { db, a, b, c, kelsey, sam, gate, make, confirm } = seed();
    expect(make().ok).toBe(true);
    const k = confirm(kelsey.person_id);
    const s = confirm(sam.person_id);
    expect(k.say("meets", { [a.requirement_id]: b.requirement_id }).ok).toBe(true);
    expect(s.say("meets", { [a.requirement_id]: b.requirement_id }).ok).toBe(true);
    expect(gate(a).decision_notes).toBe("Every expert asked said TSI meets it: Kelsey Hart and Sam Ortiz, with Equal Pay Certificate under the name.");
    expect(k.say("meets", { [a.requirement_id]: c.requirement_id }).ok).toBe(true);
    expect(gate(a).final_disposition).toBe("unresolved");
    expect(s.say("meets", { [a.requirement_id]: c.requirement_id }).ok).toBe(true);
    expect(gate(a)).toMatchObject({ final_disposition: "pass", decision_notes: "Every expert asked said TSI meets it: Kelsey Hart and Sam Ortiz, with We are exempt. We have not had more than 40 full-time employees in Minnesota in…." });
    const reasons = db.select().from(workflow_events).where(eq(workflow_events.related_object_id, gate(a).gate_id)).all().map((e) => e.reason);
    expect(reasons).toContain("The experts now name different choices.");
  });

  it("records a sole expert's pass again with the new choice", () => {
    const { a, b, c, kelsey, gate, make, confirm } = seed();
    expect(make().ok).toBe(true);
    const k = confirm(kelsey.person_id);
    expect(k.say("meets", { [a.requirement_id]: b.requirement_id }).ok).toBe(true);
    expect(k.say("meets", { [a.requirement_id]: c.requirement_id }).ok).toBe(true);
    expect(gate(a)).toMatchObject({ final_disposition: "pass", decision_notes: "Every expert asked said TSI meets it: Kelsey Hart, with We are exempt. We have not had more than 40 full-time employees in Minnesota in…." });
  });

  it("keeps the experts' pass when someone edits the chosen row's words", () => {
    const { db, a, b, kelsey, gate, make, confirm } = seed();
    expect(make().ok).toBe(true);
    const k = confirm(kelsey.person_id);
    expect(k.say("meets", { [a.requirement_id]: b.requirement_id }).ok).toBe(true);
    const was = gate(a);
    db.update(requirements).set({ requirement_text: "Equal Pay Certificate, held under the name:" }).where(eq(requirements.requirement_id, b.requirement_id)).run();
    settleGates(db, a.rfp_id, [was.gate_id], "kelsey");
    expect(gate(a)).toMatchObject({ final_disposition: "pass", decided_at: was.decided_at, decision_notes: was.decision_notes });
  });
});

describe("Download gates (D-402)", () => {
  it("lists the one gate with its choices, and leaves the choice rows out", async () => {
    const { db, rfp, make } = seed();
    expect(make().ok).toBe(true);
    const out = await buildGatesExport(db, rfp.rfp_id, { group: null, open: false, file: null }, "text", "Nikki Parker", "nikki.parker");
    expect(out.count).toBe(2);
    expect(out.text).toContain("Workforce Certificate under the name:\nSelect one. Say which one is true for TSI:\n1) #247 Workforce Certificate under the name:\n2) #249 Equal Pay Certificate under the name:\n3) #251 We are exempt.");
    expect(out.text).not.toMatch(/^\d+\. #249/m);
    const xlsx = await buildGatesExport(db, rfp.rfp_id, { group: null, open: false, file: null }, "xlsx", "Nikki Parker", "nikki.parker");
    expect(xlsx.count).toBe(2);
  });
});

describe("choice words", () => {
  it("stops at the first colon and at about 80 characters", () => {
    expect(choiceWords("Equal Pay Certificate under the name:")).toBe("Equal Pay Certificate under the name");
    expect(choiceWords("We are exempt. We have not had more than 40 full-time employees in Minnesota in the last 12 months.")).toBe("We are exempt. We have not had more than 40 full-time employees in Minnesota in…");
  });
});
