import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { accounts, content_items, department_members, departments, fact_requests, fact_stewardship, facts_registry, people, workflow_events } from "@/lib/domain/schema";
import { checkLibraryFacts } from "@/lib/library/facts-check";
import { contentHash } from "@/lib/retrieve/import";
import { decideFactRequest, FACT_HOME_ACTIONS, openFactRequests, requestPreview } from "./fact-home";
import { proposalOf } from "./propose";
import { closedQuestions, loadQuestions, planQuestions, type QuestionInput } from "./questions";
import { questionsLine, shownDepartment } from "./question-departments";
import { answerUndoPreview, REQUEST_REVERSERS, undoFactAnswer } from "./request-undo";
import { deletedFactIds } from "./delete";

// D-513. Facts read in sent bids, asked once of the department that keeps each.
let n = 0;
const lisa = (): Principal => ({ person_id: "p-lisa", actor_id: "lisa.reese", role: "writer", via: "button", correlation_id: `q-${++n}` });
const loader = { actor_id: "connor", correlation_id: "load-1", via: "button" as const };

const q = (label: string, value_text: string, over: Partial<QuestionInput> = {}): QuestionInput => ({ department_key: "compliance", label, value_text, bids: 3, differ: false, why: null, seen: [`${value_text} (1 bids, last 2026-09-11)`], also: [], ...over });

function seed(): Db {
  const db = openDb(":memory:");
  db.insert(people).values({ person_id: "p-lisa", name: "Lisa Reese" }).run();
  db.insert(accounts).values({ person_id: "p-lisa", actor_id: "lisa.reese", role: "writer" }).run();
  const compliance = db.select().from(departments).where(eq(departments.key, "compliance")).get()!;
  db.insert(department_members).values({ department_id: compliance.department_id, person_id: "p-lisa", added_by: "connor" }).run();
  return db;
}

function load(db: Db, rows: QuestionInput[]) {
  const p = planQuestions(db, rows);
  if (!p.ok) throw new Error(p.message);
  loadQuestions(db, loader, p.plan);
  return p.plan;
}

const open = (db: Db) => openFactRequests(db).filter((r) => r.question);
const lastEvent = (db: Db, type: string) => db.select().from(workflow_events).where(eq(workflow_events.event_type, type as never)).all().at(-1) as WorkflowEventRow;

describe("loading questions (D-513)", () => {
  it("plans without writing, folds the same name across departments, and says who is in each department", () => {
    const db = seed();
    const p = planQuestions(db, [q("Accepted payment methods", "checks, ACH", { department_key: "finance", bids: 8 }), q("Accepted payment methods", "ACH", { department_key: "it", bids: 2 }), q("Compliance laws followed", "FDCPA, TCPA", { bids: 7, differ: true, why: "The newest leaves out GLBA." })]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.plan.load.map((x) => [x.label, x.department_key, x.bids])).toEqual([
      ["Accepted payment methods", "finance", 8],
      ["Compliance laws followed", "compliance", 7],
    ]);
    expect(p.plan.load[0]!.also).toEqual(["Accepted payment methods (it)"]);
    expect(p.plan.departments).toEqual([
      { key: "finance", name: "Finance", questions: 1, members: [] },
      { key: "compliance", name: "Compliance and legal", questions: 1, members: ["Lisa Reese"] },
    ]);
    expect(db.select().from(fact_requests).all()).toEqual([]);
  });

  it("stops on a department that is not there", () => {
    expect(planQuestions(seed(), [q("X", "y", { department_key: "legal" })])).toEqual({ ok: false, message: "No active department with the key legal. Add it on People first." });
  });

  it("loads each as an open question for its department, and a second load adds nothing, a dismissed one included", () => {
    const db = seed();
    load(db, [q("Compliance laws followed", "FDCPA, TCPA", { differ: true, why: "The newest leaves out GLBA." }), q("Complaint response time", "Within 2 business days")]);
    const rows = open(db);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ label: "Compliance laws followed", asked: "FDCPA, TCPA", proposed: null, question: { department: "Compliance and legal", bids: 3, differ: true, why: "The newest leaves out GLBA.", flag: null } });
    expect(rows[0]!.fact_id.startsWith("new-")).toBe(true);
    expect(proposalOf(db, rows[0]!.fact_id)).toMatchObject({ kind: "question", label: "Compliance laws followed" });

    expect(decideFactRequest(db, { request_id: rows[1]!.request_id, decision: "dismiss", actor_id: "lisa.reese" })).toMatchObject({ ok: true, message: "Closed the question on Complaint response time. Nothing was added." });
    const again = planQuestions(db, [q("Compliance laws followed", "x"), q("Complaint response time", "x"), q("Founding year", "1990")]);
    expect(again.ok && again.plan.skipped).toEqual([
      { label: "Compliance laws followed", why: "open" },
      { label: "Complaint response time", why: "dismissed_before" },
    ]);
    expect(again.ok && again.plan.load.map((x) => x.label)).toEqual(["Founding year"]);
  });

  it("keeps a flagged value as the suggestion and marks it", () => {
    const db = seed();
    const plan = load(db, [q("HITRUST status", "TSI is HITRUST certified")]);
    expect(plan.load[0]!.flag).toContain("HITRUST");
    expect(open(db)[0]).toMatchObject({ asked: "TSI is HITRUST certified", question: { flag: expect.stringContaining("HITRUST") } });
  });
});

describe("answering a question (D-513)", () => {
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("ASK_ACTS", "on");
  });

  it("adds the fact with the value given, kept by who answered and checked today, in one event", async () => {
    const db = seed();
    load(db, [q("Compliance laws followed", "FDCPA, TCPA")]);
    const [r] = open(db);
    expect(requestPreview(db, { request_id: r!.request_id, decision: "apply", value_text: "FDCPA, TCPA, GLBA" })).toMatchObject({ says: "Add Compliance laws followed as a fact, with the value on this card, kept by you and checked today", shows: { value: "FDCPA, TCPA, GLBA", department: "Compliance and legal", seen_in_bids: 3 } });
    const done = await runAction(FACT_HOME_ACTIONS.fact_request_decide, lisa(), { request_id: r!.request_id, decision: "apply", value_text: "FDCPA, TCPA, GLBA" }, { db });
    expect(done).toMatchObject({ ok: true, message: "Added Compliance laws followed: FDCPA, TCPA, GLBA. You keep it, checked today." });
    const fact = db.select().from(facts_registry).where(eq(facts_registry.label, "Compliance laws followed")).get()!;
    expect(fact).toMatchObject({ value_text: "FDCPA, TCPA, GLBA", source: "app", note: "Answered by Lisa Reese; seen in 3 sent bids" });
    expect(db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, fact.fact_id)).get()).toMatchObject({ owner_id: "p-lisa", confirmed_by: "lisa.reese", review_every_days: 365 });
    expect(db.select().from(fact_requests).get()).toMatchObject({ status: "applied", decided_by: "lisa.reese" });
    expect(lastEvent(db, "fact.request_decided").metadata).toMatchObject({ decision: "apply", value_text: "FDCPA, TCPA, GLBA", origin: "question", added_fact_id: fact.fact_id, flag: null });
    expect(open(db)).toEqual([]);
  });

  it("never takes the gate path: the name stays the name, and the value is never a holder's words", () => {
    const db = seed();
    load(db, [q("Complaint response time", "Within 2 business days")]);
    decideFactRequest(db, { request_id: open(db)[0]!.request_id, decision: "apply", actor_id: "lisa.reese" });
    expect(db.select().from(facts_registry).all().map((f) => [f.label, f.value_text]).find(([l]) => l === "Complaint response time")).toEqual(["Complaint response time", "Within 2 business days"]);
    expect(db.select().from(facts_registry).all().some((f) => /^Held by/.test(f.value_text))).toBe(false);
  });

  it("flags a certification claim at answer time, adds nothing on the first press, adds it once the person vouches, and records the flag", () => {
    const db = seed();
    load(db, [q("ISO status", "ISO 27001 aligned")]);
    const id = open(db)[0]!.request_id;
    const first = decideFactRequest(db, { request_id: id, decision: "apply", value_text: "ISO 27001 certified", actor_id: "lisa.reese" });
    expect(first).toMatchObject({ ok: false, flagged: expect.stringContaining("ISO 27001") });
    expect(db.select().from(facts_registry).where(eq(facts_registry.label, "ISO status")).get()).toBeUndefined();
    expect(open(db)).toHaveLength(1);
    const r = decideFactRequest(db, { request_id: id, decision: "apply", value_text: "ISO 27001 certified", vouched: true, actor_id: "lisa.reese" });
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("The certification check flagged it") });
    expect(lastEvent(db, "fact.request_decided").metadata).toMatchObject({ flag: expect.stringContaining("ISO 27001") });
  });

  it("adds a flagged value pressed on Ask's card once the person sets vouched there", async () => {
    const db = seed();
    load(db, [q("ISO status", "ISO 27001 aligned")]);
    const id = open(db)[0]!.request_id;
    expect(FACT_HOME_ACTIONS.fact_request_decide.editable).toContain("vouched");
    // A card is pressed by the person, so it runs as their button press with the card's fields as they left them.
    const card = lisa();
    const first = await runAction(FACT_HOME_ACTIONS.fact_request_decide, card, { request_id: id, decision: "apply", value_text: "ISO 27001 certified" }, { db });
    expect(first).toMatchObject({ ok: false, flagged: expect.any(String) });
    expect(await runAction(FACT_HOME_ACTIONS.fact_request_decide, card, { request_id: id, decision: "apply", value_text: "ISO 27001 certified", vouched: true }, { db })).toMatchObject({ ok: true });
    expect(db.select().from(facts_registry).where(eq(facts_registry.label, "ISO status")).get()).toMatchObject({ value_text: "ISO 27001 certified" });
  });

  it("a refused add leaves the request open, on the question path and the gate path alike", () => {
    const db = seed();
    db.insert(facts_registry).values({ fact_id: "x", label: "Compliance laws followed", value_text: "FDCPA", source: "registry", governance: "verified" }).run();
    db.insert(fact_requests).values({ request_id: "q1", fact_id: "new-q1", value_text: "FDCPA", requested_by: "connor", origin: "question", label: "Compliance laws followed" }).run();
    expect(decideFactRequest(db, { request_id: "q1", decision: "apply", actor_id: "lisa.reese" })).toMatchObject({ ok: false, message: expect.stringContaining("already has") });
    expect(db.select().from(fact_requests).where(eq(fact_requests.request_id, "q1")).get()).toMatchObject({ status: "open" });
    // A gate proposal whose statement names a fact already there.
    db.insert(fact_requests).values({ request_id: "g1", fact_id: "new-g1", value_text: "Compliance laws followed.", requested_by: "connor" }).run();
    db.insert(workflow_events).values({ correlation_id: "c", event_type: "fact.new_proposed", actor_type: "user", actor_id: "connor", related_object_type: "fact", related_object_id: "new-g1", metadata: { request_id: "g1", holder: "tsi" } }).run();
    expect(decideFactRequest(db, { request_id: "g1", decision: "apply", actor_id: "lisa.reese" })).toMatchObject({ ok: false });
    expect(db.select().from(fact_requests).where(eq(fact_requests.request_id, "g1")).get()).toMatchObject({ status: "open" });
  });

  it("takes a value of the person's own only on a question", () => {
    const db = seed();
    db.insert(facts_registry).values({ fact_id: "app-sites", label: "Sites", value_text: "20", source: "app", governance: "verified" }).run();
    db.insert(fact_requests).values({ request_id: "c1", fact_id: "app-sites", value_text: "22", requested_by: "connor" }).run();
    expect(decideFactRequest(db, { request_id: "c1", decision: "apply", value_text: "23", actor_id: "lisa.reese" })).toEqual({ ok: false, message: "Only a question from sent bids takes a value of your own." });
  });
});

describe("Undo of an answer (D-513)", () => {
  const by = { principal: lisa(), undoes_turn: "t-1" };

  it("removes the fact a question added and opens the question again; a second load still skips it as open", () => {
    const db = seed();
    load(db, [q("Complaint response time", "Within 2 business days")]);
    decideFactRequest(db, { request_id: open(db)[0]!.request_id, decision: "apply", actor_id: "lisa.reese" });
    expect(REQUEST_REVERSERS["fact.request_decided"](db, lastEvent(db, "fact.request_decided"), by)).toEqual({ ok: true });
    expect(db.select().from(facts_registry).where(eq(facts_registry.label, "Complaint response time")).get()).toBeUndefined();
    expect(open(db)).toHaveLength(1);
    expect(deletedFactIds(db).size).toBe(1);
    const again = planQuestions(db, [q("Complaint response time", "x")]);
    expect(again.ok && again.plan.skipped).toEqual([{ label: "Complaint response time", why: "open" }]);
  });

  it("removes the fact while a Library answer states it, and opens the question again (D-574)", async () => {
    const db = seed();
    load(db, [q("Company headcount", "4,900")]);
    decideFactRequest(db, { request_id: open(db)[0]!.request_id, decision: "apply", actor_id: "lisa.reese" });
    const body = "TSI has 4,900 employees.";
    db.insert(content_items).values({ title: body, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(body, body), origin: "responsive_export" }).run();
    await checkLibraryFacts(db, null);
    const fact_id = db.select().from(facts_registry).where(eq(facts_registry.label, "Company headcount")).get()!.fact_id;
    const batch = lastEvent(db, "fact.request_decided").correlation_id!;
    expect(answerUndoPreview(db, { batch })).toMatchObject({ says: "Open the question on Company headcount again, and remove the fact Company headcount it added. 1 Library answer states it. Its figure will read as not in the registry", shows: { stated_in_answers: 1 } });
    expect(REQUEST_REVERSERS["fact.request_decided"](db, lastEvent(db, "fact.request_decided"), by)).toEqual({ ok: true });
    expect(db.select().from(facts_registry).where(eq(facts_registry.fact_id, fact_id)).get()).toBeUndefined();
    expect(db.select().from(fact_requests).get()).toMatchObject({ status: "open" });
  });

  it("opens a dismissed question again, and leaves one answered again since", () => {
    const db = seed();
    load(db, [q("Complaint response time", "Within 2 business days")]);
    const id = open(db)[0]!.request_id;
    decideFactRequest(db, { request_id: id, decision: "dismiss", actor_id: "lisa.reese" });
    const e = lastEvent(db, "fact.request_decided");
    expect(REQUEST_REVERSERS["fact.request_decided"](db, e, by)).toEqual({ ok: true });
    expect(open(db)).toHaveLength(1);
    decideFactRequest(db, { request_id: id, decision: "dismiss", actor_id: "connor" });
    expect(REQUEST_REVERSERS["fact.request_decided"](db, e, by)).toEqual({ ok: false, why: "That request has been answered again since, so it stays as it is." });
  });
});

describe("closed questions and the department shown (D-513)", () => {
  it("lists a closed question with who closed it, and its Undo opens it again", () => {
    const db = seed();
    load(db, [q("Complaint response time", "Within 2 business days"), q("Insurance limit", "$5M")]);
    const [a] = open(db);
    decideFactRequest(db, { request_id: a!.request_id, decision: "dismiss", actor_id: "lisa.reese", correlation_id: "close-1" });
    const closed = closedQuestions(db);
    expect(closed).toEqual([expect.objectContaining({ label: a!.label, department: "Compliance and legal", closed_by: "Lisa Reese", batch: "close-1" })]);
    expect(undoFactAnswer(db, lisa(), { batch: closed[0]!.batch! })).toEqual({ ok: true, message: "Undone. The question is open again." });
    expect(closedQuestions(db)).toEqual([]);
    expect(open(db)).toHaveLength(2);
  });

  it("opens on the person's own department, keeps a chosen one while it has questions, and the head line says the same", () => {
    const qs = [
      { question: { department_id: "d-hr", department: "HR" } },
      { question: { department_id: "d-c", department: "Compliance" } },
      { question: { department_id: "d-c", department: "Compliance" } },
    ];
    expect(shownDepartment(qs, ["d-x", "d-c"], null)).toBe("d-c");
    expect(shownDepartment(qs, ["d-c"], "all")).toBeNull();
    expect(shownDepartment(qs, [], "d-hr")).toBe("d-hr");
    expect(shownDepartment(qs, [], "d-gone")).toBeNull();
    expect(questionsLine(qs, "d-c")).toBe("3 questions from sent bids · 2 in Compliance");
    expect(questionsLine(qs, null)).toBe("3 questions from sent bids");
  });
});
