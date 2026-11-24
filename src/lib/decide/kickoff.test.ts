import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { debriefs, extracted_fields, outcome_records, people, policy_values, requirements, rfp_opportunities, tasks, workflow_events } from "@/lib/domain/schema";
import { assignTaskOwner, setTaskStatus, foundField, kickoffAnswers, kickoffPrefill, recordKickoffAnswers } from "./kickoff";
import { DEFAULT_KICKOFF_QUESTIONS as KICKOFF_QUESTIONS, kickoffQuestions, setKickoffQuestions } from "./kickoff-questions";
import { recordEvent } from "@/lib/domain/events";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Transit 2026", issuer_name: "City of Springfield", lifecycle_state: "tier_assigned", submission_deadline: "2026-11-20T17:00:00.000Z" })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id };
}

describe("kick-off answers (D-066)", () => {
  it("records the latest answers in question order and reads them back", () => {
    const { db, rfp_id } = setup();
    expect(kickoffAnswers(db, rfp_id)).toBeNull();
    expect(recordKickoffAnswers(db, { rfp_id, actor_id: "nikki.parker", answers: ["", ""] })).toEqual({ ok: false, error: "Answer at least one question." });
    recordKickoffAnswers(db, { rfp_id, actor_id: "nikki.parker", answers: ["First pass"] });
    recordKickoffAnswers(db, { rfp_id, actor_id: "nikki.parker", answers: ["Transit **operations**", "New business"] });
    const read = kickoffAnswers(db, rfp_id)!;
    expect(read.answers).toHaveLength(KICKOFF_QUESTIONS.length);
    expect(read.answers.slice(0, 3)).toEqual(["Transit **operations**", "New business", ""]);
    expect(read.recorded_by).toBe("nikki.parker");
  });

  it("suggests from extraction, the requirements and the last bid to the same client", () => {
    const { db, rfp_id } = setup();
    const prior = db
      .insert(rfp_opportunities)
      .values({ rfp_name: "Transit 2023", issuer_name: "The City of Springfield", lifecycle_state: "lost_closed", submission_deadline: "2023-05-01T17:00:00.000Z" })
      .returning()
      .get();
    db.insert(outcome_records).values({ rfp_id: prior.rfp_id, final_outcome: "lost", confirmed_at: "2023-07-01T00:00:00.000Z" }).run();
    db.insert(debriefs).values({ rfp_id: prior.rfp_id, awarded_to: "Acme Transit", recorded_by: "nikki.parker" }).run();
    db.insert(extracted_fields).values({ rfp_id, field_name: "service_scope", extracted_value: "x", normalized_value: '["transit operations","fleet maintenance"]', confidence: 0.8, status: "found" }).run();
    db.insert(requirements)
      .values([
        { rfp_id, requirement_text: "Provide three client references.", normalized_requirement: "x", category: "general", source_label: "4.2" },
        { rfp_id, requirement_text: "Sign the Non-Disclosure Agreement in Appendix C.", normalized_requirement: "x", category: "legal", source_label: "7.1" },
      ])
      .run();

    const s = kickoffPrefill(db, rfp_id);
    expect(s[0]).toEqual({ text: "Transit operations, fleet maintenance", from: "From extraction" });
    expect(s[1]!.text).toBe("We bid Transit 2023 (2023, lost). Not the incumbent.");
    expect(s[5]).toEqual({ text: "Acme Transit won the 2023 bid.", from: "From the 2023 debrief" });
    expect(s[10]!.text).toBe("Yes. 1 requirement asks for references (4.2).");
    expect(s[11]!.text).toContain("(7.1)");
    expect(s[2]).toBeNull();
  });

  it("reads a person's value over the model's, and a JSON list as words", () => {
    const { db, rfp_id } = setup();
    db.insert(extracted_fields).values({ rfp_id, field_name: "submission_method", extracted_value: "Euna", normalized_value: '["Euna Procurement"]', confidence: 0.9, status: "found" }).run();
    expect(foundField(db, rfp_id, "submission_method")).toBe("Euna Procurement");
    expect(foundField(db, rfp_id, "questions_deadline")).toBeNull();
  });
});

describe("kick-off questions a super admin changes (D-113)", () => {
  const ids = (db: ReturnType<typeof openDb>) => kickoffQuestions(db).map((q) => q.id);

  it("starts from the template, keeps a saved list, and records one event per change", () => {
    const { db } = setup();
    expect(kickoffQuestions(db)).toEqual(KICKOFF_QUESTIONS);
    const list = kickoffQuestions(db);
    const r = setKickoffQuestions(db, {
      actor_id: "nikki.parker",
      questions: [{ id: null, text: "  Who signs  the contract? " }, ...list.slice(1).map((q) => (q.id === "nda" ? { ...q, text: "Is a non-disclosure agreement required?" } : q))],
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.summary).toBe("1 question added, 1 renamed and 1 removed.");
    const after = kickoffQuestions(db);
    expect(after).toHaveLength(13);
    expect(after[0].text).toBe("Who signs the contract?");
    expect(after[0].id).toMatch(/^q_[0-9a-f]{8}$/);
    expect(after.find((q) => q.id === "nda")!.text).toBe("Is a non-disclosure agreement required?");
    expect(ids(db)).not.toContain("services");

    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "kickoff.questions_changed")).all();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ actor_id: "nikki.parker", rfp_id: null });
    expect(ev[0].metadata).toMatchObject({ removed: [{ id: "services" }], renamed: [{ id: "nda", to: "Is a non-disclosure agreement required?" }], reordered: false });

    // Saving the same list records nothing.
    expect(setKickoffQuestions(db, { actor_id: "nikki.parker", questions: after })).toMatchObject({ ok: true, changed: false });
    // A removed question's id can't come back by id; typed back in, a template question takes its old id.
    expect(setKickoffQuestions(db, { actor_id: "nikki.parker", questions: [...KICKOFF_QUESTIONS] }).ok).toBe(false);
    const back = setKickoffQuestions(db, {
      actor_id: "nikki.parker",
      questions: KICKOFF_QUESTIONS.map((q) => (q.id === "services" ? { id: null, text: q.text } : q)),
    });
    expect(back.ok).toBe(true);
    // The template again: the saved row goes and the list reads as the template's.
    expect(kickoffQuestions(db)).toEqual(KICKOFF_QUESTIONS);
    expect(db.select().from(policy_values).all()).toHaveLength(0);
  });

  it("refuses an empty list, duplicates, overlong questions and ids it does not know", () => {
    const { db } = setup();
    const list = kickoffQuestions(db);
    expect(setKickoffQuestions(db, { actor_id: "nikki.parker", questions: [{ id: "services", text: " " }] }).ok).toBe(false);
    expect(setKickoffQuestions(db, { actor_id: "nikki.parker", questions: [...list, { id: null, text: "what is our solution?" }] }).ok).toBe(false);
    expect(setKickoffQuestions(db, { actor_id: "nikki.parker", questions: [{ id: null, text: "x".repeat(301) }] }).ok).toBe(false);
    expect(setKickoffQuestions(db, { actor_id: "nikki.parker", questions: [{ id: "made_up", text: "A question" }] }).ok).toBe(false);
    expect(setKickoffQuestions(db, { actor_id: "", questions: list }).ok).toBe(false);
  });

  it("keeps every recorded answer on its own question through a rename, a reorder, an add and a removal", () => {
    const { db, rfp_id } = setup();
    // An answer saved before D-113, by position in the template's list.
    recordEvent(db, { rfp_id, correlation_id: "old", event_type: "kickoff.answers_recorded", actor_type: "user", actor_id: "nikki.parker", related_object_type: "rfp_opportunity", related_object_id: rfp_id, metadata: { answers: ["Transit operations", "New business", "", "", "", "Acme"], answered: 3 } });
    expect(kickoffAnswers(db, rfp_id)!.answers.slice(0, 6)).toEqual(["Transit operations", "New business", "", "", "", "Acme"]);

    // Competitors moves to the top and is renamed, incumbent comes off, a new question goes last.
    const list = kickoffQuestions(db);
    const competitors = list.find((q) => q.id === "competitors")!;
    const r = setKickoffQuestions(db, {
      actor_id: "nikki.parker",
      questions: [{ id: competitors.id, text: "Who else is bidding?" }, ...list.filter((q) => q.id !== "competitors" && q.id !== "incumbent"), { id: null, text: "Who signs the contract?" }],
    });
    if (!r.ok) throw new Error(r.error);

    const read = kickoffAnswers(db, rfp_id)!;
    const byQuestion = Object.fromEntries(kickoffQuestions(db).map((q, i) => [q.text, read.answers[i]]));
    expect(byQuestion["Who else is bidding?"]).toBe("Acme");
    expect(byQuestion["Describe the services we are bidding on."]).toBe("Transit operations");
    expect(byQuestion["Who signs the contract?"]).toBe("");
    expect(read.retired).toEqual([{ id: "incumbent", question: "Are we an incumbent or is this new business?", answer: "New business" }]);

    // A new save by id keeps the removed question's answer on the record, in its own words.
    const now = kickoffQuestions(db);
    const signs = now.find((q) => q.text === "Who signs the contract?")!;
    expect(recordKickoffAnswers(db, { rfp_id, actor_id: "nikki.parker", answers: { [competitors.id]: "Acme and Beta", [signs.id]: "The CFO" }, asked: now })).toEqual({ ok: true, answered: 2 });
    const again = kickoffAnswers(db, rfp_id)!;
    expect(again.answers[0]).toBe("Acme and Beta");
    expect(again.answers[now.indexOf(signs)]).toBe("The CFO");
    expect(again.retired.map((i) => i.answer)).toEqual(["New business"]);

    // A question removed while the form was open keeps what was typed for it, in the words it was asked.
    const open = kickoffQuestions(db);
    setKickoffQuestions(db, { actor_id: "nikki.parker", questions: open.filter((q) => q.id !== signs.id) });
    recordKickoffAnswers(db, { rfp_id, actor_id: "nikki.parker", answers: { [competitors.id]: "Acme and Beta", [signs.id]: "The CFO, then legal" }, asked: open });
    expect(kickoffAnswers(db, rfp_id)!.retired).toEqual(
      expect.arrayContaining([
        { id: signs.id, question: "Who signs the contract?", answer: "The CFO, then legal" },
        { id: "incumbent", question: "Are we an incumbent or is this new business?", answer: "New business" },
      ]),
    );
  });

  it("suggests only for template questions still asked, and follows a rename", () => {
    const { db, rfp_id } = setup();
    db.insert(requirements).values({ rfp_id, requirement_text: "Sign the Non-Disclosure Agreement in Appendix C.", normalized_requirement: "x", category: "legal", source_label: "7.1" }).run();
    const list = kickoffQuestions(db);
    setKickoffQuestions(db, { actor_id: "nikki.parker", questions: [{ id: "nda", text: "NDA?" }, ...list.filter((q) => q.id !== "nda" && q.id !== "references")] });
    const s = kickoffPrefill(db, rfp_id);
    expect(s).toHaveLength(12);
    expect(s[0]!.text).toContain("(7.1)");
  });
});

describe("assignTaskOwner (D-066)", () => {
  it("names a person from the roster, records the change, and clears back to the role", () => {
    const { db, rfp_id } = setup();
    const person = db.insert(people).values({ name: "Shivam Raykhere" }).returning().get();
    const task = db.insert(tasks).values({ rfp_id, task_type: "pricing", title: "Build the price sheet", owner_role: "sme_pricing", start_at: "2026-11-01T16:00:00.000Z", due_at: "2026-11-10T16:00:00.000Z" }).returning().get();

    expect(assignTaskOwner(db, { rfp_id, task_id: task.task_id, owner_id: "someone.else", actor_id: "nikki.parker" })).toEqual({ ok: false, error: "That person is not in the roster." });
    expect(assignTaskOwner(db, { rfp_id, task_id: task.task_id, owner_id: person.person_id, actor_id: "nikki.parker" })).toEqual({ ok: true, changed: true });
    expect(assignTaskOwner(db, { rfp_id, task_id: task.task_id, owner_id: person.person_id, actor_id: "nikki.parker" })).toEqual({ ok: true, changed: false });
    expect(db.select().from(tasks).where(eq(tasks.task_id, task.task_id)).get()!.owner_id).toBe(person.person_id);
    assignTaskOwner(db, { rfp_id, task_id: task.task_id, owner_id: null, actor_id: "nikki.parker" });
    expect(db.select().from(tasks).where(eq(tasks.task_id, task.task_id)).get()!.owner_id).toBeNull();
    const evs = db.select().from(workflow_events).where(eq(workflow_events.event_type, "task.owner_assigned")).all();
    expect(evs).toHaveLength(2);
    expect(evs[0].metadata).toMatchObject({ owner_role: "sme_pricing", owner_id: person.person_id });
  });
});

describe("setTaskStatus", () => {
  it("moves a task along, stamps done, clears it when reopened, and records each change", () => {
    const { db, rfp_id } = setup();
    const task = db.insert(tasks).values({ rfp_id, task_type: "pricing", title: "Build the price sheet", start_at: "2026-11-01T16:00:00.000Z", due_at: "2026-11-10T16:00:00.000Z" }).returning().get();
    const read = () => db.select().from(tasks).where(eq(tasks.task_id, task.task_id)).get()!;

    expect(setTaskStatus(db, { rfp_id, task_id: task.task_id, status: "finished", actor_id: "nikki.parker" })).toEqual({ ok: false, error: "That is not a task status." });
    expect(setTaskStatus(db, { rfp_id: "other", task_id: task.task_id, status: "complete", actor_id: "nikki.parker" })).toEqual({ ok: false, error: "That task is not on this plan." });
    expect(setTaskStatus(db, { rfp_id, task_id: task.task_id, status: "not_started", actor_id: "nikki.parker" })).toEqual({ ok: true, changed: false });

    expect(setTaskStatus(db, { rfp_id, task_id: task.task_id, status: "complete", actor_id: "nikki.parker" })).toEqual({ ok: true, changed: true });
    expect(read().status).toBe("complete");
    expect(read().completed_at).not.toBeNull();

    setTaskStatus(db, { rfp_id, task_id: task.task_id, status: "in_progress", actor_id: "nikki.parker" });
    expect(read().completed_at).toBeNull();

    const evs = db.select().from(workflow_events).where(eq(workflow_events.event_type, "task.status_changed")).all();
    expect(evs.map((e) => e.new_state)).toEqual(["complete", "in_progress"]);
    expect(evs[0].metadata).toMatchObject({ previous_status: "not_started", title: "Build the price sheet" });
  });
});
