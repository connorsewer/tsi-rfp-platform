import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { routeToOwner } from "@/lib/review/sme";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { openActs } from "@/lib/today/acts";
import { questionCover } from "@/lib/write/owners";
import { coverFor, directoryGaps, leaversWithWork, nameSubjectPerson, setAway } from "./directory";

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

    const acts = openActs(db, DEMO_ACTOR_ID, NOW).filter((a) => a.kind === "directory_gaps");
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ title: "Fill 1 gap in the SME directory", objectLabel: "SME directory · 1 person left", priority: "milestone_delay", formKind: "directory_gaps" });
    expect(openActs(db, "someone.else", NOW).some((a) => a.kind === "directory_gaps")).toBe(false);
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
