import { eq } from "drizzle-orm";
import { REGISTRY } from "@/lib/actions/registry";
import { runAction, type ActionDef } from "@/lib/actions/define";
import { clearFixturePeople } from "@/test/people";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { routeToOwner } from "@/lib/review/sme";
import { openActs } from "@/lib/today/acts";
import { questionCover } from "@/lib/write/owners";
import { addPerson, addSubjectArea, coverFor, pickerRoster, directoryGaps, directoryView, leaversWithWork, markLeft, markRejoined, nameSubjectPerson, removeSubjectArea, renameSubjectArea, setAreaPerson, setAway, updatePerson, whoLeft } from "./directory";
import { teamViewer, viewerOf } from "@/lib/today/viewer";

const NOW = new Date("2026-09-23T15:00:00Z");
const NIKKI = "nikki.parker";

function person(db: Db, name: string, department: string | null = null, phone: string | null = null) {
  return db.insert(S.people).values({ name, department, phone }).returning().get();
}

function owns(db: Db, p: { person_id: string }, domain: string, role_type: "primary" | "backup" | "contributor", subdomain: string | null = null, extra: Partial<typeof S.domain_owners.$inferInsert> = {}) {
  return db.insert(S.domain_owners).values({ person_id: p.person_id, domain, subdomain, role_type, ...extra }).returning().get();
}

function seed() {
  const db = openDb(":memory:");
  const shivam = person(db, "Shivam Raykhere", "Finance / Pricing Team", "555-0101");
  const jo = person(db, "Jo Backup", "Finance / Pricing Team", "555-0102");
  owns(db, shivam, "pricing", "primary", "Pricing: rate cards");
  owns(db, jo, "pricing", "backup", "Pricing: rate cards");
  return { db, shivam, jo };
}

describe("coverFor", () => {
  it("names the owner and backup of a subject area, and hands questions to the backup while the owner is away", () => {
    const { db, shivam, jo } = seed();
    expect(coverFor(db, "pricing", { now: NOW })).toMatchObject({ subject: "Pricing: rate cards", owner: { name: shivam.name }, backup: { name: jo.name, phone: "555-0102" }, ask: { name: shivam.name }, why: "owner" });
    expect(setAway(db, { person_id: shivam.person_id, until: "2026-09-30", actor_id: NIKKI }, NOW).ok).toBe(true);
    expect(coverFor(db, "pricing", { now: NOW })).toMatchObject({ ask: { name: jo.name }, why: "owner_away" });
    expect(routeToOwner(db, "pricing", { now: NOW })).toMatchObject({ person_id: jo.person_id, routing: "backup" });
    // Away is inclusive of the last day, and over the day after.
    expect(coverFor(db, "pricing", { now: new Date("2026-09-30T20:00:00Z") }).why).toBe("owner_away");
    expect(coverFor(db, "pricing", { now: new Date("2026-10-01T09:00:00Z") }).why).toBe("owner");
  });

  it("prefers owners named for the RFP's line of business", () => {
    const { db } = seed();
    const ca = person(db, "Canada Pricing");
    owns(db, ca, "pricing", "primary", "Pricing: rate cards", { line_of_business: "TSI_CANADA" });
    expect(coverFor(db, "pricing", { lob: "TSI_CANADA" }).owner?.name).toBe("Canada Pricing");
    expect(coverFor(db, "pricing", { lob: "ARM" }).owner?.name).toBe("Shivam Raykhere");
  });

  it("records away and back as events, and refuses a day that has passed", () => {
    const { db, shivam } = seed();
    expect(setAway(db, { person_id: shivam.person_id, until: "2026-09-01", actor_id: NIKKI }, NOW).ok).toBe(false);
    setAway(db, { person_id: shivam.person_id, until: "2026-09-30", actor_id: NIKKI }, NOW);
    setAway(db, { person_id: shivam.person_id, until: null, actor_id: NIKKI }, NOW);
    const events = db.select().from(S.workflow_events).all();
    expect(events.map((e) => [e.event_type, e.new_state])).toEqual([["person.away_set", "2026-09-30"], ["person.away_set", null]]);
  });
});

describe("gaps and leavers", () => {
  it("counts a person as left only once every area they held has ended", () => {
    const ended = "2026-09-20T00:00:00Z";
    expect(
      whoLeft([
        { person_id: "gone", effective_to: ended },
        { person_id: "gone", effective_to: ended },
        { person_id: "moved", effective_to: ended },
        { person_id: "moved", effective_to: null },
        { person_id: "here", effective_to: null },
      ]),
    ).toEqual(["gone"]);
  });

  it("lists areas with no owner (a leaver's included) before areas with no backup", () => {
    const { db } = seed();
    const lee = person(db, "Lee Left");
    owns(db, lee, "legal", "primary", "Legal: contracts", { effective_to: "2026-09-20T00:00:00Z" });
    const neil = person(db, "Neil Carter");
    owns(db, neil, "information_security", "primary", "Security: SOC 2");
    expect(directoryGaps(db)).toEqual([
      { domain: "legal", subject: "Legal: contracts", line_of_business: null, need: "owner", owner: null, left: ["Lee Left"] },
      { domain: "information_security", subject: "Security: SOC 2", line_of_business: null, need: "backup", owner: "Neil Carter", left: [] },
    ]);
  });

  it("names an owner with an event, which closes the gap", () => {
    const { db, jo } = seed();
    const neil = person(db, "Neil Carter");
    owns(db, neil, "information_security", "primary", "Security: SOC 2");
    const r = nameSubjectPerson(db, { domain: "information_security", subject: "Security: SOC 2", line_of_business: null, role: "backup", person_id: jo.person_id, actor_id: NIKKI });
    expect(r).toEqual({ ok: true, message: "Jo Backup is now the backup for Security: SOC 2." });
    expect(directoryGaps(db)).toEqual([]);
    expect(nameSubjectPerson(db, { domain: "information_security", subject: "Security: SOC 2", line_of_business: null, role: "backup", person_id: jo.person_id, actor_id: NIKKI }).ok).toBe(false);
    expect(db.select().from(S.workflow_events).all().map((e) => e.event_type)).toEqual(["domain_owner.named"]);
  });

  it("finds a leaver's open questions and who takes them, and puts it all in one Today act", () => {
    const { db, shivam } = seed();
    const lee = person(db, "Lee Left");
    owns(db, lee, "pricing", "contributor", "Pricing: rate cards", { effective_to: "2026-09-20T00:00:00Z" });
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Live", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    const done = db.insert(S.rfp_opportunities).values({ rfp_name: "Done", issuer_name: "I", lifecycle_state: "won_closed" }).returning().get();
    const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Rates?", normalized_requirement: "rates", category: "pricing", kind: "question", ordinal: 0, proposed_domain_owner_id: lee.person_id }).returning().get();
    db.insert(S.requirements).values({ rfp_id: done.rfp_id, requirement_text: "Old", normalized_requirement: "old", category: "pricing", kind: "question", ordinal: 0, proposed_domain_owner_id: lee.person_id }).run();

    const [l] = leaversWithWork(db);
    expect(l).toMatchObject({ name: "Lee Left", questions: [{ requirement_id: q.requirement_id }], sme_questions: 0, successor: { person_id: shivam.person_id } });

    const acts = openActs(db, teamViewer(), NOW).filter((a) => a.kind === "directory_gaps");
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ title: "Fill 1 gap in the expert directory", objectLabel: "People · 1 person left", priority: "milestone_delay", formKind: "directory_gaps" });
    expect(openActs(db, viewerOf({ actor_id: "someone.else" }), NOW).some((a) => a.kind === "directory_gaps")).toBe(false);
  });
});

describe("a leaver's work moves whole, to their own area (D-614)", () => {
  it("counts the questions a writer took under their sign-in id with those named by their person id", () => {
    const { db } = seed();
    const lee = person(db, "Lee Left");
    db.insert(S.accounts).values({ person_id: lee.person_id, actor_id: "lee.left", email: "lee@example.com", role: "writer" } as typeof S.accounts.$inferInsert).run();
    owns(db, lee, "pricing", "contributor", "Pricing: rate cards", { effective_to: "2026-09-20T00:00:00Z" });
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Live", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    const ask = (i: number, owner: string) =>
      db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: `Q${i}`, normalized_requirement: `q${i}`, category: "pricing", kind: "question", ordinal: i, proposed_domain_owner_id: owner }).returning().get();
    const byPerson = ask(0, lee.person_id);
    const bySignIn = ask(1, "lee.left");
    const [l] = leaversWithWork(db);
    expect(l.questions.map((q) => q.requirement_id).sort()).toEqual([byPerson.requirement_id, bySignIn.requirement_id].sort());
  });

  it("hands the work to their own subject area's backup, never to another area's owner in the topic", () => {
    const { db, shivam } = seed();
    const lee = person(db, "Lee Left");
    const kit = person(db, "Kit Backup");
    owns(db, lee, "pricing", "primary", "Pricing: freight", { effective_to: "2026-09-20T00:00:00Z" });
    owns(db, kit, "pricing", "backup", "Pricing: freight");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Live", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Freight?", normalized_requirement: "freight", category: "pricing", kind: "question", ordinal: 0, proposed_domain_owner_id: lee.person_id }).run();
    const [l] = leaversWithWork(db);
    expect(l.successor?.person_id).toBe(kit.person_id);
    expect(l.successor?.person_id).not.toBe(shivam.person_id);
  });
});

describe("leaversWithWork with more than one leaver", () => {
  it("keeps each leaver's questions and open expert questions to themselves", () => {
    const { db } = seed();
    const lee = person(db, "Lee Left");
    const ada = person(db, "Ada Gone");
    owns(db, lee, "pricing", "contributor", "Pricing: rate cards", { effective_to: "2026-09-20T00:00:00Z" });
    owns(db, ada, "legal", "primary", "Legal: contracts", { effective_to: "2026-09-20T00:00:00Z" });
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Live", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    const ask = (i: number, owner: { person_id: string }) =>
      db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: `Q${i}`, normalized_requirement: `q${i}`, category: "pricing", kind: "question", ordinal: i, proposed_domain_owner_id: owner.person_id }).returning().get();
    const l1 = ask(0, lee);
    const l2 = ask(1, lee);
    const a1 = ask(2, ada);
    const expert = (person_id: string, status: "awaiting_response" | "answered") =>
      db.insert(S.sme_questions).values({ rfp_id: rfp.rfp_id, sme_person_id: person_id, domain: "legal", subject: "S", body: "B", status }).run();
    expert(ada.person_id, "awaiting_response");
    expert(ada.person_id, "awaiting_response");
    expert(ada.person_id, "answered");
    expert(lee.person_id, "answered");

    const byName = new Map(leaversWithWork(db).map((l) => [l.name, l]));
    expect(byName.get("Lee Left")!.questions.map((q) => q.requirement_id).sort()).toEqual([l1.requirement_id, l2.requirement_id].sort());
    expect(byName.get("Lee Left")!.sme_questions).toBe(0);
    expect(byName.get("Ada Gone")!.questions.map((q) => q.requirement_id)).toEqual([a1.requirement_id]);
    expect(byName.get("Ada Gone")!.sme_questions).toBe(2);
    expect([...byName.keys()]).toEqual(["Ada Gone", "Lee Left"]);
  });
});

describe("a leaver's expert rows (D-509)", () => {
  it("lists the rows a leaver is the chosen expert for on open RFPs, and not on closed ones", () => {
    const { db } = seed();
    const lee = person(db, "Lee Left");
    owns(db, lee, "pricing", "contributor", "Pricing: rate cards", { effective_to: "2026-09-20T00:00:00Z" });
    const open = db.insert(S.rfp_opportunities).values({ rfp_name: "Live", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    const closed = db.insert(S.rfp_opportunities).values({ rfp_name: "Done", issuer_name: "I", lifecycle_state: "won_closed" }).returning().get();
    const row = (rfp_id: string, i: number) =>
      db.insert(S.requirements).values({ rfp_id, requirement_text: `I${i}`, normalized_requirement: `i${i}`, category: "pricing", kind: "instruction", ordinal: i, expert_person_id: lee.person_id, expert_set_by: NIKKI }).returning().get();
    const mine = row(open.rfp_id, 0);
    row(closed.rfp_id, 1);
    const [l] = leaversWithWork(db);
    expect(l).toMatchObject({ name: "Lee Left", questions: [] });
    expect(l.expert_rows.map((r) => r.requirement_id)).toEqual([mine.requirement_id]);
  });

  it("gives the leaver's expert rows to the successor by name, and the gate stays", async () => {
    const { db, shivam } = seed();
    db.insert(S.accounts).values({ person_id: shivam.person_id, actor_id: "shivam.r", role: "writer" }).run();
    const lee = person(db, "Lee Left");
    owns(db, lee, "pricing", "contributor", "Pricing: rate cards", { effective_to: "2026-09-20T00:00:00Z" });
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Live", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    const row = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Hold a licence.", normalized_requirement: "x", category: "pricing", kind: "instruction", ordinal: 0, expert_person_id: lee.person_id, expert_set_by: NIKKI }).returning().get();
    db.insert(S.requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: row.requirement_id, gate_category: "pricing", system_classification: "unresolved", system_rationale: "x", confidence: 0 }).run();
    const principal = { person_id: "p-nikki", actor_id: NIKKI, role: "super_admin" as const, via: "button" as const, correlation_id: "b-1" };
    const r = await runAction(REGISTRY.people_move_leaver_work as unknown as ActionDef, principal, { person_id: lee.person_id }, { db });
    expect(r).toMatchObject({ ok: true });
    expect(db.select().from(S.requirements).where(eq(S.requirements.requirement_id, row.requirement_id)).get()).toMatchObject({ expert_person_id: shivam.person_id, expert_set_by: NIKKI });
    expect(db.select().from(S.requirement_gates).all()).toHaveLength(1);
  });
});

describe("the expert line in Write", () => {
  it("reads the question's subject area for the RFP", () => {
    const { db } = seed();
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Live", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    expect(questionCover(db, { rfp_id: rfp.rfp_id, category: "pricing", requirement_text: "Provide rates." }, NOW)).toMatchObject({ owner: { name: "Shivam Raykhere" }, backup: { name: "Jo Backup" } });
    expect(questionCover(db, { rfp_id: rfp.rfp_id, category: "geography", requirement_text: "Where are you?" }, NOW)).toBeNull();
  });
});

describe("People page acts", () => {
  const area = { domain: "pricing", subject: "Pricing: rate cards", line_of_business: null };

  it("adds and edits a person, refusing a duplicate and a bad email", () => {
    const { db } = seed();
    const r = addPerson(db, { name: "  Ana  Ruiz ", department: "Finance", email: "ana@tsi.example", actor_id: NIKKI });
    expect(r.ok).toBe(true);
    expect(addPerson(db, { name: "Ana Ruiz", actor_id: NIKKI }).ok).toBe(false);
    expect(updatePerson(db, { person_id: r.person_id!, name: "Ana Ruiz", email: "nope", actor_id: NIKKI }).ok).toBe(false);
    expect(updatePerson(db, { person_id: r.person_id!, name: "Ana Ruiz", title: "Pricing Lead", department: "Finance", email: "ana@tsi.example", actor_id: NIKKI }).ok).toBe(true);
    const ana = directoryView(db).people.find((p) => p.person_id === r.person_id)!;
    expect(ana).toMatchObject({ name: "Ana Ruiz", title: "Pricing Lead", owns: 0, left: false });
    const ev = db.select().from(S.workflow_events).all().map((e) => e.event_type);
    expect(ev).toEqual(["person.added", "person.updated"]);
  });

  it("refuses an email another account signs in with, and allows one only a People row has", () => {
    const { db } = seed();
    const ana = addPerson(db, { name: "Ana Ruiz", email: "ana@tsi.example", actor_id: NIKKI });
    const ben = addPerson(db, { name: "Ben Ito", email: "ben@tsi.example", actor_id: NIKKI });
    const cy = addPerson(db, { name: "Cy Lee", email: "cy@tsi.example", actor_id: NIKKI });
    db.insert(S.accounts).values([
      { person_id: ana.person_id!, actor_id: "a-ana", role: "writer" },
      { person_id: ben.person_id!, actor_id: "a-ben", role: "writer" },
    ]).run();
    expect(updatePerson(db, { person_id: ben.person_id!, name: "Ben Ito", email: " ANA@tsi.example", actor_id: NIKKI })).toMatchObject({ ok: false, message: expect.stringContaining("Someone else signs in with") });
    expect(updatePerson(db, { person_id: ben.person_id!, name: "Ben Ito", email: "cy@tsi.example", actor_id: NIKKI }).ok).toBe(true);
    expect(updatePerson(db, { person_id: cy.person_id!, name: "Cy Lee", email: "ana@tsi.example", actor_id: NIKKI }).ok).toBe(false);
  });

  it("changes the owner, keeping history, and moving the backup up leaves the backup open", () => {
    const { db, jo } = seed();
    expect(setAreaPerson(db, { ...area, role: "primary", person_id: jo.person_id, actor_id: NIKKI }).ok).toBe(true);
    const cover = coverFor(db, "pricing", { now: NOW });
    expect(cover.owner?.name).toBe(jo.name);
    expect(cover.backup).toBeNull();
    // Replaced is not left: nothing flags Shivam as a leaver.
    expect(directoryGaps(db)).toMatchObject([{ need: "backup", owner: jo.name, left: [] }]);
    expect(directoryView(db).people.find((p) => p.name === "Shivam Raykhere")).toMatchObject({ owns: 0, left: false });
  });

  it("sets and clears a backup, and won't make the owner their own backup", () => {
    const { db, shivam, jo } = seed();
    expect(setAreaPerson(db, { ...area, role: "backup", person_id: shivam.person_id, actor_id: NIKKI }).ok).toBe(false);
    expect(setAreaPerson(db, { ...area, role: "backup", person_id: null, actor_id: NIKKI }).ok).toBe(true);
    expect(coverFor(db, "pricing", { now: NOW }).backup).toBeNull();
    expect(setAreaPerson(db, { ...area, role: "backup", person_id: jo.person_id, actor_id: NIKKI }).ok).toBe(true);
    expect(coverFor(db, "pricing", { now: NOW }).backup?.name).toBe(jo.name);
    expect(setAreaPerson(db, { ...area, role: "primary", person_id: null, actor_id: NIKKI }).ok).toBe(false);
  });

  it("adds, renames and removes a subject area", () => {
    const { db, shivam, jo } = seed();
    const training = { domain: "training", subject: "Training: new hire", line_of_business: null };
    expect(addSubjectArea(db, { ...training, owner_id: shivam.person_id, backup_id: shivam.person_id, actor_id: NIKKI }).ok).toBe(false);
    expect(addSubjectArea(db, { ...training, owner_id: shivam.person_id, backup_id: jo.person_id, actor_id: NIKKI }).ok).toBe(true);
    expect(addSubjectArea(db, { ...training, subject: "training: NEW HIRE", owner_id: jo.person_id, backup_id: null, actor_id: NIKKI }).ok).toBe(false);
    expect(renameSubjectArea(db, { ...training, to: "Training: onboarding", actor_id: NIKKI }).ok).toBe(true);
    expect(coverFor(db, "training", { now: NOW })).toMatchObject({ subject: "Training: onboarding", owner: { name: shivam.name }, backup: { name: jo.name } });
    expect(removeSubjectArea(db, { ...training, subject: "Training: onboarding", actor_id: NIKKI }).ok).toBe(true);
    expect(coverFor(db, "training", { now: NOW }).why).toBe("none");
    expect(directoryView(db).areas.map((a) => a.subject)).toEqual(["Pricing: rate cards"]);
  });

  it("marks someone left and brings them back where their place is still free", () => {
    const { db, shivam, jo } = seed();
    expect(markLeft(db, { person_id: shivam.person_id, actor_id: NIKKI }, NOW).ok).toBe(true);
    expect(directoryView(db).people.find((p) => p.person_id === shivam.person_id)?.left).toBe(true);
    expect(directoryGaps(db)).toMatchObject([{ need: "owner", left: [shivam.name] }]);
    expect(markRejoined(db, { person_id: shivam.person_id, actor_id: NIKKI }).ok).toBe(true);
    expect(coverFor(db, "pricing", { now: NOW }).owner?.name).toBe(shivam.name);
    // Taken while they were gone: the new owner stays.
    markLeft(db, { person_id: shivam.person_id, actor_id: NIKKI }, NOW);
    setAreaPerson(db, { ...area, role: "primary", person_id: jo.person_id, actor_id: NIKKI });
    markRejoined(db, { person_id: shivam.person_id, actor_id: NIKKI });
    expect(coverFor(db, "pricing", { now: NOW }).owner?.name).toBe(jo.name);
  });

  it("refuses to mark someone left who covers no subject area, and changes nothing (D-614)", () => {
    const { db } = seed();
    const r = addPerson(db, { name: "Ana Ruiz", actor_id: NIKKI });
    const res = markLeft(db, { person_id: r.person_id!, actor_id: NIKKI }, NOW);
    expect(res).toMatchObject({ ok: false, message: "Ana Ruiz does not cover any subject area, so there is nothing to hand over." });
    expect(directoryView(db).people.find((p) => p.person_id === r.person_id)?.left).toBe(false);
  });
});

describe("pickerRoster", () => {
  it("lists everyone by name and marks who has a working writer or super admin sign-in", () => {
    const db = openDb(":memory:");
    clearFixturePeople(db);
    const [zed, amy, vic, off] = ["Zed Writer", "amy Admin", "Vic Viewer", "Otto Off", "Bo Bare"].map((n) => person(db, n));
    const account = (p: { person_id: string }, role: "super_admin" | "writer" | "viewer", turned_off_at: string | null = null) =>
      db.insert(S.accounts).values({ person_id: p.person_id, actor_id: p.person_id, role, turned_off_at }).run();
    account(zed, "writer");
    account(amy, "super_admin");
    account(vic, "viewer");
    account(off, "writer", "2026-10-01T00:00:00Z");
    expect(pickerRoster(db).map((p) => [p.name, p.writes])).toEqual([
      ["amy Admin", true],
      ["Bo Bare", false],
      ["Otto Off", false],
      ["Vic Viewer", false],
      ["Zed Writer", true],
    ]);
  });
});
