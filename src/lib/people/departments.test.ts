import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { erasePerson } from "./erase";
import { activeDepartments, departmentsByPerson, departmentsView, departmentWords } from "./departments";

// D-408. Departments experts are asked in: five seeded by the migration, members a writer changes, the departments a super admin's.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin", via: "button", correlation_id: "b-1" };
const SARAH: Principal = { person_id: "p-sarah", actor_id: "sarah.sanchez", role: "writer", via: "button", correlation_id: "b-2" };
const VIC: Principal = { person_id: "p-vic", actor_id: "vic.one", role: "viewer", via: "button", correlation_id: "b-3" };
const def = (name: keyof typeof REGISTRY) => REGISTRY[name] as unknown as ActionDef;
const run = (name: keyof typeof REGISTRY, who: Principal, input: unknown, db: ReturnType<typeof openDb>) => runAction(def(name), who, input, { db });

function setup() {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-nikki", name: "Nikki Parker" },
      { person_id: "p-sarah", name: "Sarah Sanchez Anderson" },
      { person_id: "p-sandy", name: "Sandy Ortiz", department: "Finance & Accounting" },
      { person_id: "p-angela", name: "Angela Ruiz" },
    ])
    .run();
  const id = (name: string) => activeDepartments(db).find((d) => d.name === name)!.department_id;
  return { db, id };
}

describe("departments (D-408)", () => {
  it("starts with the five departments the migration seeds, in order, with stable keys", () => {
    const { db } = setup();
    expect(activeDepartments(db).map((d) => [d.key, d.name])).toEqual([
      ["finance", "Finance"],
      ["hr", "HR"],
      ["compliance", "Compliance and legal"],
      ["it", "IT"],
      ["other", "Other"],
    ]);
  });

  it("lets a writer add and remove members, refuses a viewer, and needs the line of business chosen", async () => {
    const { db, id } = setup();
    const finance = id("Finance");
    expect(await run("department_member_add", VIC, { department_id: finance, person_id: "p-sandy", lob: "all" }, db)).toMatchObject({ ok: false });
    expect(await run("department_member_add", SARAH, { department_id: finance, person_id: "p-sandy", lob: "" }, db)).toMatchObject({ ok: false, message: expect.stringContaining("Choose which line of business") });
    expect(await run("department_member_add", SARAH, { department_id: finance, person_id: "p-sandy", lob: "all" }, db)).toMatchObject({ ok: true, message: "Sandy Ortiz is in Finance (every line of business)." });
    expect(await run("department_member_add", SARAH, { department_id: finance, person_id: "p-angela", lob: "TSI_CANADA" }, db)).toMatchObject({ ok: true, message: "Angela Ruiz is in Finance (Only TSI Canada)." });
    expect(await run("department_member_add", SARAH, { department_id: finance, person_id: "p-sandy", lob: "all" }, db)).toMatchObject({ ok: false, message: "Sandy Ortiz is already in Finance." });
    await run("department_member_add", SARAH, { department_id: id("HR"), person_id: "p-sandy", lob: "all" }, db);
    const view = departmentsView(db);
    expect(view.find((d) => d.name === "Finance")!.members.map((m) => [m.name, m.only_for_lob])).toEqual([
      ["Angela Ruiz", "TSI_CANADA"],
      ["Sandy Ortiz", null],
    ]);
    expect(departmentsByPerson(view).get("p-sandy")).toEqual(["Finance", "HR"]);
    expect(departmentsByPerson(view).get("p-angela")).toEqual(["Finance (Only TSI Canada)"]);

    expect(await run("department_member_remove", SARAH, { department_id: finance, person_id: "p-sandy" }, db)).toMatchObject({ ok: true, message: "Sandy Ortiz is no longer in Finance." });
    // Ended, never deleted: the row stays with who removed it.
    const rows = db.select().from(S.department_members).where(eq(S.department_members.person_id, "p-sandy")).all();
    expect(rows.find((r) => r.department_id === finance)).toMatchObject({ removed_by: "sarah.sanchez", added_by: "sarah.sanchez" });
    const events = db.select().from(S.workflow_events).all().filter((e) => e.event_type.startsWith("department."));
    expect(events.map((e) => [e.event_type, e.actor_id])).toEqual([
      ["department.member_added", "sarah.sanchez"],
      ["department.member_added", "sarah.sanchez"],
      ["department.member_added", "sarah.sanchez"],
      ["department.member_removed", "sarah.sanchez"],
    ]);
    // The free-text department from the expert list is left alone.
    expect(db.select().from(S.people).where(eq(S.people.person_id, "p-sandy")).get()?.department).toBe("Finance & Accounting");
  });

  it("keeps adding, renaming and archiving a department to a super admin", async () => {
    const { db, id } = setup();
    expect(await run("department_create", SARAH, { name: "Procurement" }, db)).toMatchObject({ ok: false });
    expect(await run("department_create", NIKKI, { name: "finance" }, db)).toMatchObject({ ok: false, message: "finance is already a department." });
    expect(await run("department_create", NIKKI, { name: " Procurement " }, db)).toMatchObject({ ok: true, message: "Procurement is added." });
    expect(activeDepartments(db).at(-1)).toMatchObject({ name: "Procurement", key: null });

    expect(await run("department_rename", SARAH, { department_id: id("Other"), to: "Vendors" }, db)).toMatchObject({ ok: false });
    expect(await run("department_rename", NIKKI, { department_id: id("Other"), to: "Other" }, db)).toMatchObject({ ok: false, message: expect.stringContaining("Nothing would change") });
    expect(await run("department_rename", NIKKI, { department_id: id("Compliance and legal"), to: "Legal and compliance" }, db)).toMatchObject({ ok: true });
    // A rename keeps the key, so Download gates names the group the new way.
    expect(departmentWords(db).compliance).toBe("Legal and compliance");

    // A department gates go to stays; the one a super admin added can be archived.
    expect(await run("department_archive", NIKKI, { department_id: id("HR") }, db)).toMatchObject({ ok: false, message: expect.stringContaining("Rename it instead") });
    const proc = id("Procurement");
    await run("department_member_add", SARAH, { department_id: proc, person_id: "p-sandy", lob: "all" }, db);
    expect(await run("department_archive", SARAH, { department_id: proc }, db)).toMatchObject({ ok: false });
    expect(await run("department_archive", NIKKI, { department_id: proc }, db)).toMatchObject({ ok: true, message: "Procurement is archived." });
    expect(activeDepartments(db).map((d) => d.name)).not.toContain("Procurement");
    expect(db.select().from(S.department_members).where(eq(S.department_members.department_id, proc)).get()).toMatchObject({ removed_by: "nikki.parker" });
  });

  it("puts Ask's member change on a card where only the person picks the line of business (D-435)", async () => {
    const { db, id } = setup();
    const ask = { ...SARAH, via: "ask" as const };
    const base = { department_id: id("Finance"), person_id: "p-sandy" };
    // Ask cannot fill the line, not even with every line: a call that names it makes no card.
    expect(await mintCard(db, def("department_member_add"), ask, { ...base, lob: "all" })).toMatchObject({ ok: false });
    const card = await mintCard(db, def("department_member_add"), ask, base);
    expect(card).toMatchObject({ ok: true, says: "Add Sandy Ortiz to Finance" });
    if (!card.ok) return;
    const view = (await cardViews(db, SARAH, [ask.correlation_id]))[card.card_id];
    expect(view.person).toEqual([expect.objectContaining({ name: "lob", label: "Line of business, required", kind: "choice", required: true, suggested: null })]);
    expect(view.person?.[0].options[0]).toEqual({ value: "all", label: "Every line of business" });
    // A press with nothing picked, or a line the card did not offer, records nothing.
    expect(await press(db, SARAH, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: false, message: "Nothing was recorded: no line of business is chosen. Choose a line of business, then press Add someone to a department again." });
    expect(await press(db, SARAH, { card_id: card.card_id, decision: "accepted", edits: { lob: "MARS" } })).toMatchObject({ ok: false });
    expect(db.select().from(S.department_members).all()).toHaveLength(0);
    expect(await press(db, SARAH, { card_id: card.card_id, decision: "accepted", edits: { lob: "TSI_CANADA" } })).toMatchObject({ ok: true, message: "Sandy Ortiz is in Finance (Only TSI Canada)." });
    expect(db.select().from(S.department_members).get()).toMatchObject({ only_for_lob: "TSI_CANADA" });
  });

  it("names Download gates' groups by department and waits to erase someone still in one", async () => {
    const { db, id } = setup();
    expect(departmentWords(db)).toEqual({ finance: "Finance", compliance: "Compliance and legal", hr: "HR", it: "IT", other: "Other" });
    await run("department_member_add", SARAH, { department_id: id("Finance"), person_id: "p-angela", lob: "all" }, db);
    const r = erasePerson(db, { person_id: "p-angela", actor_id: "nikki.parker", confirm: "Angela Ruiz" }, new Date(), null, null);
    expect(r).toMatchObject({ ok: false, blockers: [expect.objectContaining({ text: "1 department they are in. Remove them from it first." })] });
  });
});
