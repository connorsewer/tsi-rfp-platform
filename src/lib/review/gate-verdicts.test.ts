import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { package_items, people, requirement_gates, requirements, rfp_opportunities, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { decideGate } from "@/lib/extract/gates";
import { requirementsView } from "@/lib/extract/requirements-view";
import { openActs } from "@/lib/today/acts";
import { sendDocument } from "./expert-document";
import { closeDocument, documentPage, saveDocumentAnswer } from "./expert-document-view";
import { askedByGate, settleRfp, verdictState, type AskedExpert } from "./gate-verdicts";
import { askOnGates } from "./gate-ask";
import { deskEntries } from "./expert-desk";
import { expertLinkByToken } from "./expert-page";
import { recordExpertAnswer } from "./review-links";
import { readView } from "@/lib/ask/views";
import { requirementsPageView } from "@/lib/ask/views/requirements";
import { teamViewer } from "@/lib/today/viewer";

// D-271: each expert asked about a gate says for themselves whether TSI meets it; the gate clears only when all of them do.

const NOW = new Date("2026-10-24T15:00:00.000Z");

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "UCLA Health RFP", issuer_name: "UCLA", lifecycle_state: "drafting", opportunity_owner_id: "nikki.parker" }).returning().get();
  const mike = db.insert(people).values({ name: "Mike Morris", department: "IT" }).returning().get();
  const lisa = db.insert(people).values({ name: "Lisa Reese", department: "Compliance" }).returning().get();
  const appendix = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: "Appendix - Data Security.pdf", normalized_display_name: "Appendix - Data Security.pdf", storage_reference: "/tmp/a.pdf", captured_by: "test" })
    .returning()
    .get();
  let n = 0;
  const row = (kind: string, label: string, text: string) => {
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: appendix.package_item_id, locator_type: "page", locator_value: "1", captured_by: "test" }).returning().get();
    return db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "security", source_label: label, kind: kind as never, mandatory_level: kind === "heading" ? "informational" : "mandatory", heading_level: kind === "heading" ? 1 : null, source_reference_ids: [ref.source_reference_id] })
      .returning()
      .get();
  };
  row("heading", "ARTICLE 1", "PURPOSE");
  const c1 = row("instruction", "C.1", "Supplier's security plan must be supported by a third-party certification.");
  const art8 = row("heading", "ARTICLE 8", "NOTIFICATION");
  const a8 = row("instruction", "8.A", "Supplier must notify UC within 72 hours.");
  const q8 = row("question", "8.B", "Describe how you would log such correspondence.");
  const open = (sent: ReturnType<typeof sendDocument>) => {
    if (!sent.ok) throw new Error(sent.message);
    const token = sent.result.path!.replace(/^\/r\//, "");
    const id = sent.result.document.expert_document_id;
    const page = () => documentPage(db, { rfp_id: rfp.rfp_id, person_id: expertLinkByToken(db, token)!.person_id }, token, id)!;
    const item = (label: string) => {
      const r = page().sections.flatMap((s) => s.rows).find((x) => x.type === "item" && x.label === label);
      if (!r || r.type !== "item") throw new Error(`no item ${label}`);
      return r.item;
    };
    const say = (sme_question_id: string, answer: string, verdict?: "meets" | "cannot") => saveDocumentAnswer(db, { token, expert_document_id: id, sme_question_id, answer, verdict, now: NOW });
    return { token, id, page, item, say };
  };
  const toMike = () => open(sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: mike.person_id, actor_id: "nikki.parker", now: NOW }));
  const toLisa = () => open(sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: art8.requirement_id }, person_id: lisa.person_id, actor_id: "nikki.parker", now: NOW, ask_kind: "confirm_only" }));
  const toLisaWhole = () => open(sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id: lisa.person_id, actor_id: "nikki.parker", now: NOW, ask_kind: "confirm_only" }));
  const gate = (r: { requirement_id: string }) => db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, r.requirement_id)).get()!;
  return { db, rfp, mike, lisa, c1, a8, q8, toMike, toLisa, toLisaWhole, gate };
}

describe("each expert's verdict on a gate (D-271)", () => {
  it("records a pass when the one expert asked says TSI meets it, under their name", () => {
    const { db, mike, c1, toMike, gate } = seed();
    const m = toMike();
    const item = m.item("C.1");
    expect(item.kind).toBe("gate");
    // Words alone never decide.
    expect(m.say(item.sme_question_id, "We hold SOC 2 Type II.")).toEqual({ ok: true, message: "Saved." });
    expect(gate(c1).final_disposition).toBe("unresolved");
    expect(m.page().answered).toBe(0);
    expect(m.say(item.sme_question_id, "We hold SOC 2 Type II.", "meets")).toEqual({ ok: true, message: "Saved." });
    expect(gate(c1)).toMatchObject({ final_disposition: "pass", decided_by: mike.person_id, decision_notes: "Every expert asked said TSI meets it: Mike Morris." });
    const recorded = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement_gate.disposition_recorded")).all().at(-1)!;
    expect(recorded.metadata).toMatchObject({ source: "experts" });
    expect(m.page().answered).toBe(1);
  });

  it("waits for every expert asked, counts an 'only confirm' on each gate in its section, and opens again on a 'cannot'", () => {
    const { db, a8, toMike, toLisa, gate } = seed();
    const m = toMike();
    const l = toLisa();
    expect(askedByGate(db, a8.rfp_id).get(gate(a8).gate_id)?.map((a) => [a.name, a.via])).toEqual([
      ["Mike Morris", "row"],
      ["Lisa Reese", "section"],
    ]);
    m.say(m.item("8.A").sme_question_id, "", "meets");
    expect(gate(a8).final_disposition).toBe("unresolved");
    const confirm = l.page().confirm!;
    expect(l.say(confirm.sme_question_id, "", "meets")).toMatchObject({ ok: true });
    expect(gate(a8)).toMatchObject({ final_disposition: "pass", decision_notes: "Every expert asked said TSI meets it: Mike Morris and Lisa Reese." });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, confirm.sme_question_id)).get()?.answer_text).toBe("We meet this.");
    // Lisa changes her mind: the experts' pass opens again, and the gate says why.
    expect(l.say(confirm.sme_question_id, "", "cannot")).toEqual({ ok: false, message: "Say in a line why TSI cannot meet it as written." });
    expect(l.say(confirm.sme_question_id, "72 hours is too short for our counsel's review.", "cannot")).toMatchObject({ ok: true });
    expect(gate(a8)).toMatchObject({ final_disposition: "unresolved", decided_by: null });
    expect(verdictState(askedByGate(db, a8.rfp_id).get(gate(a8).gate_id))).toBe("cannot");
    const reopened = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement_gate.disposition_recorded")).all().at(-1)!;
    expect([reopened.new_state, reopened.reason]).toEqual(["unresolved", "Lisa Reese now says TSI cannot meet it as written."]);
    // It comes back to Nikki on Today, until she records a disposition.
    const cant = () => openActs(db, teamViewer(), NOW).filter((a) => a.id.startsWith("gate_cannot:"));
    expect(cant().map((a) => [a.title, a.objectLabel, a.mine])).toEqual([["Lisa Reese cannot meet 8.A as written", "UCLA Health RFP · 8.A", true]]);
    decideGate(db, { gate_id: gate(a8).gate_id, final_disposition: "exception_approved", decided_by: "nikki.parker", notes: "Legal agreed to 72 hours with UC." });
    expect(cant()).toEqual([]);
  });

  it("names every expert asked as who decided an experts' pass on Requirements, and the person on the gate form otherwise (D-448)", () => {
    const { db, rfp, c1, a8, toMike, toLisa, gate } = seed();
    const m = toMike();
    const l = toLisa();
    m.say(m.item("8.A").sme_question_id, "", "meets");
    l.say(l.page().confirm!.sme_question_id, "", "meets");
    decideGate(db, { gate_id: gate(c1).gate_id, final_disposition: "exception_approved", decided_by: "nikki.parker", notes: "Legal agreed." });
    const view = requirementsView(db, rfp.rfp_id);
    const g = (id: string) => view.rows.find((r) => r.id === id)!.gate!;
    // Stored under Lisa, whose "meets" cleared it, but it reads as both of theirs.
    expect(gate(a8).decided_by).not.toBe(gate(c1).decided_by);
    expect(g(a8.requirement_id)).toMatchObject({ disposition: "pass", decided_by: "Mike Morris and Lisa Reese", by_experts: true, deciders: [{ name: "Mike Morris", department: false }, { name: "Lisa Reese", department: false }] });
    expect(g(c1.requirement_id)).toMatchObject({ disposition: "exception_approved", by_experts: false, deciders: [{ department: false }] });
    expect(g(c1.requirement_id).deciders[0].name).toBe(g(c1.requirement_id).decided_by);
  });

  it("names only the experts who said meets, even when someone asked since has not said and the gate was not settled again (D-447, D-448)", () => {
    const { db, rfp, a8, toMike, toLisa, gate } = seed();
    const m = toMike();
    const l = toLisa();
    m.say(m.item("8.A").sme_question_id, "", "meets");
    l.say(l.page().confirm!.sme_question_id, "", "meets");
    const dana = db.insert(people).values({ name: "Dana Reyes", department: "Legal" }).returning().get();
    // Asked straight into the table, so nothing settles the gate again: it still reads as the experts' pass.
    db.insert(sme_questions).values({ rfp_id: rfp.rfp_id, requirement_id: a8.requirement_id, domain: "legal", sme_person_id: dana.person_id, subject: "8.A", body: "Can TSI meet 8.A?", status: "awaiting_response", dispatch_approved_at: NOW.toISOString(), dispatch_approved_by: "nikki.parker", due_at: NOW.toISOString() }).run();
    expect(askedByGate(db, rfp.rfp_id).get(gate(a8).gate_id)?.map((a) => a.name)).toContain("Dana Reyes");
    expect(gate(a8).final_disposition).toBe("pass");
    const g = requirementsView(db, rfp.rfp_id).rows.find((r) => r.id === a8.requirement_id)!.gate!;
    expect(g).toMatchObject({ decided_by: "Mike Morris and Lisa Reese", by_experts: true });
    expect(g.deciders.map((d) => d.name)).toEqual(["Mike Morris", "Lisa Reese"]);
  });

  it("never touches a gate a person decided on the gate form, and asks no verdict on a question", () => {
    const { db, a8, toMike, gate } = seed();
    const m = toMike();
    decideGate(db, { gate_id: gate(a8).gate_id, final_disposition: "exception_approved", decided_by: "nikki.parker", notes: "Legal agreed to 72 hours." });
    expect(m.say(m.item("8.B").sme_question_id, "We log it in ServiceNow.", "meets")).toEqual({ ok: false, message: "This one asks for an answer, not whether TSI meets it." });
    expect(m.say(m.item("8.A").sme_question_id, "", "meets")).toMatchObject({ ok: true });
    expect(gate(a8)).toMatchObject({ final_disposition: "exception_approved", decided_by: "nikki.parker" });
  });

  it("takes the verdict on a single gate question too, beside a whole document someone else confirms", () => {
    const { db, rfp, mike, lisa, c1, q8, toLisaWhole, gate } = seed();
    // C.1 was marked a gate on Requirements before the document went to Lisa and C.1 to Mike on its own
    // (D-399: Lisa's one answer counts only on the gates the document held when it was sent).
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: c1.requirement_id, gate_category: "security", system_classification: "unresolved", system_rationale: "Marked.", confidence: 1, source_reference_ids: [], final_disposition: "unresolved" }).run();
    const l = toLisaWhole();
    const sent = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [c1.requirement_id], actor_id: "nikki.parker", sme_person_id: mike.person_id, now: NOW });
    if (!sent.ok) throw new Error(sent.message);
    const token = sent.sent[0].path!.replace(/^\/r\//, "");
    const [entry] = deskEntries(db, { rfp_id: rfp.rfp_id, person_id: expertLinkByToken(db, token)!.person_id }, token, NOW);
    expect(askedByGate(db, rfp.rfp_id).get(gate(c1).gate_id)?.map((a) => [a.name, a.via])).toEqual([["Lisa Reese", "section"], ["Mike Morris", "row"]]);
    expect(recordExpertAnswer(db, { token: entry.token, answer_text: "", verdict: "cannot", now: NOW })).toEqual({ ok: false, message: "Say in a line why TSI cannot meet it as written." });
    expect(recordExpertAnswer(db, { token: entry.token, answer_text: "", verdict: "meets", now: NOW })).toMatchObject({ ok: true });
    expect(gate(c1).final_disposition).toBe("unresolved");
    expect(l.say(l.page().confirm!.sme_question_id, "All of it.", "meets")).toMatchObject({ ok: true });
    expect(gate(c1)).toMatchObject({ final_disposition: "pass", decided_by: lisa.person_id, decision_notes: "Every expert asked said TSI meets it: Lisa Reese and Mike Morris." });
    // A question row asked on its own takes no verdict.
    const asked = db.select().from(sme_questions).where(eq(sme_questions.requirement_id, q8.requirement_id)).all();
    expect(asked.every((q) => q.verdict === null)).toBe(true);
  });

  it("opens an experts' pass when someone new is asked, and passes it again when their review is closed unanswered", () => {
    const { db, rfp, a8, toMike, toLisa, gate } = seed();
    const m = toMike();
    m.say(m.item("8.A").sme_question_id, "", "meets");
    expect(gate(a8).final_disposition).toBe("pass");
    const l = toLisa();
    expect(gate(a8)).toMatchObject({ final_disposition: "unresolved", decided_by: null });
    const reopened = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement_gate.disposition_recorded")).all().at(-1)!;
    expect(reopened.reason).toBe("Someone else was asked and has not said yet.");
    expect(closeDocument(db, { rfp_id: rfp.rfp_id, expert_document_id: l.id, actor_id: "nikki.parker", now: NOW })).toMatchObject({ ok: true, withdrawn: 1 });
    expect(gate(a8)).toMatchObject({ final_disposition: "pass", decision_notes: "Every expert asked said TSI meets it: Mike Morris." });
  });
});

// D-455: "This is not ours" leaves the sign-off and never passes a gate; a pass needs a "meets" said after it.
describe("an expert says a gate is not theirs (D-455)", () => {
  const at = (min: number) => new Date(NOW.getTime() + min * 60_000);

  it("needs who should answer, and a gate only they were asked about waits; it never passes", () => {
    const { db, a8, toMike, gate } = seed();
    const m = toMike();
    const say = (answer: string) => saveDocumentAnswer(db, { token: m.token, expert_document_id: m.id, sme_question_id: m.item("8.A").sme_question_id, answer, verdict: "not_ours", now: at(1) });
    expect(say("")).toEqual({ ok: false, message: "Say who should answer: a name or a team." });
    expect(say("Compliance, Lisa")).toMatchObject({ ok: true });
    expect(verdictState(askedByGate(db, a8.rfp_id).get(gate(a8).gate_id))).toBe("redirected");
    expect(gate(a8)).toMatchObject({ final_disposition: "unresolved", decided_by: null });
  });

  it("an experts' pass opens again when the one who said meets now says it is not theirs", () => {
    const { db, rfp, c1, toMike, gate } = seed();
    const m = toMike();
    const q = m.item("C.1").sme_question_id;
    expect(saveDocumentAnswer(db, { token: m.token, expert_document_id: m.id, sme_question_id: q, answer: "", verdict: "meets", now: at(1) })).toMatchObject({ ok: true });
    expect(gate(c1).final_disposition).toBe("pass");
    expect(saveDocumentAnswer(db, { token: m.token, expert_document_id: m.id, sme_question_id: q, answer: "Compliance, Lisa", verdict: "not_ours", now: at(2) })).toMatchObject({ ok: true });
    expect(gate(c1)).toMatchObject({ final_disposition: "unresolved", decided_by: null });
    const reopened = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement_gate.disposition_recorded")).all().at(-1)!;
    expect([reopened.new_state, reopened.reason]).toEqual(["unresolved", "Mike Morris now says it is not theirs."]);
    settleRfp(db, rfp.rfp_id, "nikki.parker");
    expect(gate(c1)).toMatchObject({ final_disposition: "unresolved", decided_by: null });
  });

  it("two said meets and the gate passed; one now says not ours: it opens again, and does not pass on the other alone", () => {
    const { db, rfp, a8, toMike, toLisa, gate } = seed();
    const m = toMike();
    const l = toLisa();
    const confirm = l.page().confirm!.sme_question_id;
    saveDocumentAnswer(db, { token: m.token, expert_document_id: m.id, sme_question_id: m.item("8.A").sme_question_id, answer: "", verdict: "meets", now: at(1) });
    saveDocumentAnswer(db, { token: l.token, expert_document_id: l.id, sme_question_id: confirm, answer: "", verdict: "meets", now: at(2) });
    expect(gate(a8)).toMatchObject({ final_disposition: "pass", decision_notes: "Every expert asked said TSI meets it: Mike Morris and Lisa Reese." });
    expect(saveDocumentAnswer(db, { token: l.token, expert_document_id: l.id, sme_question_id: confirm, answer: "Legal, Dana", verdict: "not_ours", now: at(3) })).toMatchObject({ ok: true });
    expect(gate(a8)).toMatchObject({ final_disposition: "unresolved", decided_by: null });
    const reopened = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement_gate.disposition_recorded")).all().at(-1)!;
    expect(reopened.reason).toBe("Lisa Reese now says it is not theirs.");
    settleRfp(db, rfp.rfp_id, "nikki.parker");
    expect(gate(a8).final_disposition).toBe("unresolved");
  });

  it("names who said not ours even when it has the same time as the last meets", () => {
    const { db, a8, toMike, toLisa, gate } = seed();
    const m = toMike();
    const l = toLisa();
    const confirm = l.page().confirm!.sme_question_id;
    saveDocumentAnswer(db, { token: m.token, expert_document_id: m.id, sme_question_id: m.item("8.A").sme_question_id, answer: "", verdict: "meets", now: at(1) });
    saveDocumentAnswer(db, { token: l.token, expert_document_id: l.id, sme_question_id: confirm, answer: "", verdict: "meets", now: at(2) });
    expect(gate(a8).final_disposition).toBe("pass");
    saveDocumentAnswer(db, { token: l.token, expert_document_id: l.id, sme_question_id: confirm, answer: "Legal, Dana", verdict: "not_ours", now: at(1) });
    expect(gate(a8).final_disposition).toBe("unresolved");
    const reopened = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement_gate.disposition_recorded")).all().at(-1)!;
    expect(reopened.reason).toBe("Lisa Reese now says it is not theirs.");
  });

  it("A meets, then B says not ours: no settle passes it; a later meets from C does", async () => {
    const { db, rfp, c1, toMike, toLisaWhole, gate } = seed();
    const m = toMike();
    const l = toLisaWhole();
    expect(saveDocumentAnswer(db, { token: m.token, expert_document_id: m.id, sme_question_id: m.item("C.1").sme_question_id, answer: "", verdict: "meets", now: at(1) })).toMatchObject({ ok: true });
    expect(saveDocumentAnswer(db, { token: l.token, expert_document_id: l.id, sme_question_id: l.page().confirm!.sme_question_id, answer: "Finance, Mark", verdict: "not_ours", now: at(2) })).toMatchObject({ ok: true });
    expect(gate(c1).final_disposition).toBe("unresolved");
    // Any later act re-reads every gate on the RFP: it still does not pass.
    settleRfp(db, rfp.rfp_id, "nikki.parker");
    expect(gate(c1)).toMatchObject({ final_disposition: "unresolved", decided_by: null });
    expect(openActs(db, teamViewer(), NOW).some((a) => a.id === `gate_not_ours:${rfp.rfp_id}`)).toBe(true);
    // Ask reads it the way the row says it: who said not ours, and who they named.
    const view = await readView(db, { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "ask", correlation_id: "ask.t1" }, `/rfps/${rfp.rfp_id}/requirements?filter=gates&req=${c1.requirement_id}`, [requirementsPageView]);
    if (!view.ok) throw new Error(view.message);
    expect(view.data).toMatchObject({ open: { gate: { not_ours: [{ name: "Lisa Reese", named: { source: "expert_reply", text: "Finance, Mark" } }] } } });
    // Casey, asked next, says TSI meets it: now it passes, named for those who said so.
    const casey = db.insert(people).values({ name: "Casey Lyons", department: "Finance" }).returning().get();
    const sent = askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [c1.requirement_id], actor_id: "nikki.parker", sme_person_id: casey.person_id, now: at(3) });
    if (!sent.ok) throw new Error(sent.message);
    const token = sent.sent[0].path!.replace(/^\/r\//, "");
    const [entry] = deskEntries(db, { rfp_id: rfp.rfp_id, person_id: casey.person_id }, token, at(3));
    expect(recordExpertAnswer(db, { token: entry.token, answer_text: "", verdict: "meets", now: at(4) })).toMatchObject({ ok: true });
    expect(gate(c1)).toMatchObject({ final_disposition: "pass", decided_by: casey.person_id, decision_notes: "Every expert asked said TSI meets it: Mike Morris and Casey Lyons." });
    expect(openActs(db, teamViewer(), NOW).some((a) => a.id === `gate_not_ours:${rfp.rfp_id}`)).toBe(false);
  });

  it("a not ours before the last meets does not hold the gate back", () => {
    const e = (verdict: AskedExpert["verdict"], min: number): AskedExpert => ({ sme_question_id: `${verdict}${min}`, person_id: `p${min}`, name: `P${min}`, verdict, verdict_at: at(min).toISOString(), note: null, choice: null, via: "row", due_at: null, answered_at: null });
    expect(verdictState([e("not_ours", 1), e("meets", 2)])).toBe("meets");
    expect(verdictState([e("meets", 1), e("not_ours", 2)])).toBe("redirected");
    expect(verdictState([e("not_ours", 1), e(null, 2)])).toBe("waiting");
    expect(verdictState([e("not_ours", 1), e("cannot", 2)])).toBe("cannot");
    // D-402: on a one-choice gate the others must still name the same choice; "not ours" never names one.
    const c = (choice: string, min: number): AskedExpert => ({ ...e("meets", min), choice });
    expect(verdictState([c("a", 1), e("not_ours", 2)], ["a", "b"])).toBe("redirected");
    expect(verdictState([e("not_ours", 1), c("a", 2)], ["a", "b"])).toBe("meets");
    expect(verdictState([c("a", 1), e("not_ours", 2), c("b", 3)], ["a", "b"])).toBe("waiting");
  });

  it("reads every gate with no 'not ours' exactly as before, so no gate on a live bid moves on deploy", () => {
    const before = (asked: AskedExpert[]) => (!asked.length ? null : asked.some((a) => a.verdict === "cannot") ? "cannot" : asked.every((a) => a.verdict === "meets") ? "meets" : "waiting");
    const values: AskedExpert["verdict"][] = [null, "meets", "cannot"];
    const e = (verdict: AskedExpert["verdict"], i: number): AskedExpert => ({ sme_question_id: `q${i}`, person_id: `p${i}`, name: `P${i}`, verdict, verdict_at: verdict ? at(i).toISOString() : null, note: null, choice: null, via: "row", due_at: null, answered_at: null });
    for (let n = 0; n <= 3; n++) {
      const combos: AskedExpert["verdict"][][] = n === 0 ? [[]] : [];
      const walk = (acc: AskedExpert["verdict"][]) => (acc.length === n ? combos.push(acc) : values.forEach((v) => walk([...acc, v])));
      if (n) walk([]);
      for (const c of combos) {
        const asked = c.map(e);
        expect(verdictState(asked)).toBe(before(asked));
      }
    }
  });
});
