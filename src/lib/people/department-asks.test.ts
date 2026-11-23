import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { removable } from "@/lib/extract/gate-mark";
import { buildGatesExport, parseChoice } from "@/lib/extract/gates-export";
import { wordCopyOf } from "@/lib/ask/word-link";
import { askOnGates } from "@/lib/review/gate-ask";
import { askedByGate, recordVerdict, settleRfp } from "@/lib/review/gate-verdicts";
import { activeDepartments, archiveProblem, createDepartment } from "./departments";
import { changeAskDue, departmentReminders, moveAsk, openItems, planDepartmentSend, recordReminderCopy, reminderText, sendFile, sendToDepartment, takeBackAsk } from "./department-asks";

// D-409. Gates sent to a department as a whole: one item per gate, one party in the roll-up, never passing on silence.

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Minnesota", issuer_name: "State of Minnesota", line_of_business: "TSI_CANADA", proposal_writer_ids: ["p-joana"] }).returning().get();
  db.insert(S.people).values([{ person_id: "p-sarah", name: "Sarah Sanchez Anderson" }, { person_id: "p-joana", name: "Joana Budish" }, { person_id: "p-dana", name: "Dana Reyes" }]).run();
  let n = 0;
  const row = (label: string, category = "pricing_and_payment", decided = false) => {
    const r = db
      .insert(S.requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: `Row ${label} must be met.`, normalized_requirement: label, category, source_label: label, kind: "instruction" })
      .returning()
      .get();
    db.insert(S.requirement_gates)
      .values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, gate_category: category, system_classification: "unresolved", system_rationale: "Suggested.", confidence: 0.6, ...(decided ? { final_disposition: "pass", decided_by: "someone", decided_at: "2026-11-01T00:00:00Z" } : {}) })
      .run();
    return r;
  };
  const dept = (name: string) => activeDepartments(db).find((d) => d.name === name)!.department_id;
  const gateOf = (requirement_id: string) => db.select().from(S.requirement_gates).where(eq(S.requirement_gates.requirement_id, requirement_id)).get()!;
  return { db, rfp, row, dept, gateOf };
}

const settle = (db: Db, rfp_id: string, actor_id: string) => settleRfp(db, rfp_id, actor_id);

describe("send to a department (D-409)", () => {
  it("sends only open gates, one item each, and refuses a second send to the same department", () => {
    const { db, rfp, row, dept } = seed();
    const a = row("12");
    const b = row("14");
    const done = row("19", "pricing_and_payment", true);
    const r = sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id, b.requirement_id, done.requirement_id], department_id: dept("Finance"), actor_id: "p-sarah", due: null }, settle);
    expect(r).toMatchObject({ ok: true, sent: ["12", "14"], message: "Gates 12 and 14 are with Finance. Gate 19 is already decided." });
    expect(db.select().from(S.department_asks).all()).toHaveLength(2);
    const again = sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: dept("Finance"), actor_id: "p-sarah" }, settle);
    expect(again).toMatchObject({ ok: false, message: "Gate 12 is already with Finance." });
    // The same gate can also be with another department.
    expect(sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: dept("Compliance and legal"), actor_id: "p-sarah" }, settle)).toMatchObject({ ok: true });
    const events = db.select().from(S.workflow_events).all().filter((e) => e.event_type === "department.asked");
    expect(events.map((e) => e.actor_id)).toEqual(["p-sarah", "p-sarah", "p-sarah"]);
    // The database holds one open item per gate and department.
    expect(() => db.insert(S.department_asks).values({ send_id: "x", department_id: dept("Finance"), rfp_id: rfp.rfp_id, requirement_id: a.requirement_id, sent_by: "p-sarah" }).run()).toThrow();
  });

  it("sends only to the suggested department when asked to, as Ask does", () => {
    const { db, rfp, row, dept } = seed();
    const a = row("12");
    const plan = planDepartmentSend(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: dept("HR"), suggested_only: true });
    expect(plan).toMatchObject({ ok: true, items: [], skipped: [{ label: "12", why: "not_suggested" }] });
    expect(planDepartmentSend(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: dept("Finance"), suggested_only: true })).toMatchObject({ ok: true, items: [{ label: "12" }] });
  });

  it("is one party in the roll-up: the experts' word does not pass a gate while the department is waiting, and take back settles it", () => {
    const { db, rfp, row, dept, gateOf } = seed();
    const a = row("12");
    expect(askOnGates(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], sme_person_id: "p-dana", actor_id: "p-sarah" }).ok).toBe(true);
    sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: dept("Finance"), actor_id: "p-sarah" }, settle);
    const q = db.select().from(S.sme_questions).get()!;
    recordVerdict(db, { question: q, verdict: "meets", person_id: "p-dana", now: new Date() });
    expect(gateOf(a.requirement_id).final_disposition).toBe("unresolved");
    const parties = askedByGate(db, rfp.rfp_id).get(gateOf(a.requirement_id).gate_id)!;
    expect(parties.map((p) => [p.name, p.verdict, !!p.department_id])).toEqual([
      ["Dana Reyes", "meets", false],
      ["Finance", null, true],
    ]);
    const item = db.select().from(S.department_asks).get()!;
    expect(takeBackAsk(db, { department_ask_id: item.department_ask_id, actor_id: "p-sarah" }, settle)).toMatchObject({ ok: true, message: "It is no longer with Finance." });
    expect(gateOf(a.requirement_id).final_disposition).toBe("pass");
  });

  it("leaves out a decided gate, an experts' pass included", () => {
    const { db, rfp, row, dept } = seed();
    const done = row("19", "pricing_and_payment", true);
    expect(sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [done.requirement_id], department_id: dept("Finance"), actor_id: "p-sarah" }, settle)).toMatchObject({ ok: false, message: "Gate 19 is already decided." });
  });

  it("moves an item with its sender and date, refuses a department that has it, and changes the reply-by date", () => {
    const { db, rfp, row, dept } = seed();
    const a = row("12");
    // Reply-by dates must be in the future, so they count from today and do not expire with the calendar.
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: dept("Finance"), actor_id: "p-sarah", due: inDays(7) }, settle);
    sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: dept("HR"), actor_id: "p-sarah" }, settle);
    const fin = db.select().from(S.department_asks).where(eq(S.department_asks.department_id, dept("Finance"))).get()!;
    expect(moveAsk(db, { department_ask_id: fin.department_ask_id, to_department_id: dept("HR"), actor_id: "p-joana" }, settle)).toMatchObject({ ok: false, message: "The gate is already with HR." });
    expect(moveAsk(db, { department_ask_id: fin.department_ask_id, to_department_id: dept("Other"), actor_id: "p-joana" }, settle)).toMatchObject({ ok: true, message: "It is with Other now." });
    const moved = db.select().from(S.department_asks).where(eq(S.department_asks.department_id, dept("Other"))).get()!;
    expect(moved).toMatchObject({ state: "open", sent_by: "p-sarah", due_at: fin.due_at, send_id: fin.send_id });
    expect(db.select().from(S.department_asks).where(eq(S.department_asks.department_ask_id, fin.department_ask_id)).get()).toMatchObject({ state: "moved", moved_to: moved.department_ask_id, closed_by: "p-joana" });
    expect(changeAskDue(db, { department_ask_id: moved.department_ask_id, due: inDays(14), actor_id: "p-joana" })).toMatchObject({ ok: true });
    expect(changeAskDue(db, { department_ask_id: moved.department_ask_id, due: inDays(14), actor_id: "p-joana" })).toMatchObject({ ok: false });
    // The move opens the new row's own history, and Finance's download of that send no longer lists the gate.
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.correlation_id, `department-ask-${moved.department_ask_id}`)).all().map((e) => e.event_type)).toEqual(["department.ask_moved", "department.ask_due_changed"]);
    expect(sendFile(db, { rfp_id: rfp.rfp_id, send_id: fin.send_id, department_id: dept("Finance"), format: "xlsx" })).toMatchObject({ ok: false });
    // A sent RFP keeps its items as they are, whatever page is still open.
    db.update(S.rfp_opportunities).set({ lifecycle_state: "submitted" }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(takeBackAsk(db, { department_ask_id: moved.department_ask_id, actor_id: "p-joana" }, settle)).toMatchObject({ ok: false, message: expect.stringContaining("stay as they are") });
    // Nor does it take a new send, which would freeze while the gate waits on it.
    expect(planDepartmentSend(db, { rfp_id: rfp.rfp_id, requirement_ids: [row("14").requirement_id], department_id: dept("Finance") })).toMatchObject({ ok: false, message: expect.stringContaining("nothing new goes") });
  });

  it("closes an item when a person decides its gate, read each time, never stored", () => {
    const { db, rfp, row, dept, gateOf } = seed();
    const a = row("12");
    sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: dept("Finance"), actor_id: "p-sarah" }, settle);
    expect(openItems(db, { viewer: "p-sarah", department_id: dept("Finance") })).toHaveLength(1);
    db.update(S.requirement_gates).set({ final_disposition: "fail", decided_by: "p-nikki", decided_at: "2026-11-06T00:00:00Z" }).where(eq(S.requirement_gates.gate_id, gateOf(a.requirement_id).gate_id)).run();
    expect(openItems(db, { viewer: "p-sarah", department_id: dept("Finance") })).toHaveLength(0);
    const item = db.select().from(S.department_asks).get()!;
    expect(item.state).toBe("open");
    expect(takeBackAsk(db, { department_ask_id: item.department_ask_id, actor_id: "p-sarah" }, settle)).toMatchObject({ ok: false, message: "The gate is already decided, so the item is closed." });
  });

  it("keeps a gate with a department, and refuses to archive a department with open items", () => {
    const { db, rfp, row } = seed();
    const made = createDepartment(db, { name: "Procurement", actor_id: "nikki.parker" });
    if (!made.ok) throw new Error(made.message);
    const proc = { department_id: made.department_id };
    const a = row("12");
    sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: proc.department_id!, actor_id: "p-sarah" }, settle);
    expect(archiveProblem(db, proc.department_id!)).toBe("Move or take back its open item first.");
    // A person-made gate with a department item stays.
    const g = db.select().from(S.requirement_gates).get()!;
    recordEvent(db, { event_type: "requirement_gate.added", actor_type: "user", actor_id: "p-sarah", correlation_id: "c", related_object_type: "requirement_gate", related_object_id: g.gate_id, rfp_id: rfp.rfp_id });
    expect(removable(db, { ...g, ai_run_id: null })).toBe("It is with Procurement, so it stays. Take it back from Procurement first.");
  });

  it("reminds the sender of late items, one line per department, and rests a day after a copy", () => {
    const { db, rfp, row, dept } = seed();
    const a = row("12");
    const b = row("14");
    sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id, b.requirement_id], department_id: dept("Finance"), actor_id: "p-sarah" }, settle);
    // Both reply-by dates passed yesterday.
    db.update(S.department_asks).set({ due_at: new Date(Date.now() - 86_400_000).toISOString() }).run();
    const r = departmentReminders(db, { viewer: "p-sarah" });
    expect(r.map((x) => [x.name, x.remind, x.items.length, x.copied_at])).toEqual([["Finance", "p-sarah", 2, null]]);
    const text = reminderText("Finance", r[0].items);
    expect(text).toContain("Hello Finance team,");
    // The short RFP name and the gate, the date in one sentence, and the zone said once.
    expect(text).toMatch(/^- Minnesota, gate 12: Row 12 must be met\. Late\. Was due \w{3}, \w{3} \d{1,2}\.$/m);
    expect(text.match(/11:59 PM Eastern time/g)).toHaveLength(1);
    expect(text).not.toMatch(/n't|'re|'s /);
    recordReminderCopy(db, { department_id: dept("Finance"), actor_id: "p-sarah", remind: "p-sarah", items: 2 });
    expect(departmentReminders(db, { viewer: "p-sarah" })[0].copied_at).toBeTruthy();
    // Another person's copy does not rest Sarah's line.
    expect(departmentReminders(db, { viewer: "p-joana" }).find((x) => x.remind === "p-sarah")?.copied_at).toBeTruthy();
  });

  it("gives Download gates exactly one send's gates, named for the department it went to", async () => {
    const { db, rfp, row, dept } = seed();
    const a = row("12", "insurance");
    row("14");
    const r = sendToDepartment(db, { rfp_id: rfp.rfp_id, requirement_ids: [a.requirement_id], department_id: dept("Finance"), actor_id: "p-sarah" }, settle);
    if (!r.ok || !r.send_id) throw new Error("not sent");
    const choice = parseChoice(new URLSearchParams({ send: r.send_id, department: dept("Finance") }));
    expect(choice?.send).toEqual({ send_id: r.send_id, department_id: dept("Finance") });
    expect(parseChoice(new URLSearchParams({ send: r.send_id }))).toBeNull();
    const built = await buildGatesExport(db, rfp.rfp_id, choice!, "text", "Sarah Sanchez Anderson", "p-sarah");
    expect(built.count).toBe(1);
    expect(built.text).toContain("Finance gates (1)");
    // A send on another RFP is not found.
    await expect(buildGatesExport(db, rfp.rfp_id, { ...choice!, send: { send_id: "nope", department_id: dept("Finance") } }, "text", "S", "p-sarah")).rejects.toThrow();
    // Ask's link for the same send: the format the person said, only to the export route, and never for another send.
    const file = sendFile(db, { rfp_id: rfp.rfp_id, send_id: r.send_id, department_id: dept("Finance"), format: "xlsx" });
    expect(file).toEqual({ ok: true, file: { href: `/rfps/${rfp.rfp_id}/requirements/gates-export?send=${r.send_id}&department=${dept("Finance")}&format=xlsx`, label: "Gates sent to Finance, in Excel", holds: expect.stringMatching(/^The 1 gate sent to Finance,/) } });
    expect(wordCopyOf({ ok: true, gates_file: file.ok ? file.file : null })?.href).toBe(file.ok ? file.file.href : "");
    expect(sendFile(db, { rfp_id: rfp.rfp_id, send_id: r.send_id, department_id: dept("HR"), format: "docx" })).toMatchObject({ ok: false });
  });
});
