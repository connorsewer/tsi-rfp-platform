import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { filtersFrom, orgActivity, orgActivityExport, PAGE, queryOf, toCsv, type OrgActivityFilters } from "./org-activity";

const ZONE = "America/Chicago";
const none: OrgActivityFilters = { actor: null, family: null, rfp: null, from: null, to: null, before: null };

function seeded() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor County", issuer_name: "Harbor" }).returning().get();
  db.insert(S.people).values({ person_id: "nikki.parker", name: "Nikki Parker" }).run();
  const at = (iso: string, e: Partial<Parameters<typeof recordEvent>[1]>) =>
    recordEvent(db, { correlation_id: "c", event_type: "rfp.created", actor_type: "user", actor_id: "nikki.parker", event_at: iso, ...e } as Parameters<typeof recordEvent>[1]);
  at("2026-10-01T15:00:00.000Z", { rfp_id: rfp.rfp_id, reason: "=HYPERLINK(\"x\")" });
  at("2026-10-02T04:30:00.000Z", { event_type: "account.signed_in" }); // 1 October, 11:30 p.m. in Chicago
  at("2026-10-03T15:00:00.000Z", { event_type: "backup.ran", actor_type: "system", actor_id: "backup" });
  return { db, rfp };
}

describe("the record across every RFP (G-10b)", () => {
  it("shows every event newest first, with names and the RFP each is about", () => {
    const { db, rfp } = seeded();
    const v = orgActivity(db, none, ZONE);
    expect(v.matching).toBe(3);
    expect(v.rows.map((r) => r.event_type)).toEqual(["backup.ran", "account.signed_in", "rfp.created"]);
    expect(v.rows[2]).toMatchObject({ who: "Nikki Parker", rfp_id: rfp.rfp_id, rfp_name: "Harbor County", label: "RFP created" });
    expect(v.rows[0].who).toBe("backup");
    expect(v.options.families.map((f) => f.id).sort()).toEqual(["account", "backup", "rfp"]);
    expect(v.options.actors.map((a) => a.name)).toEqual(["backup", "Nikki Parker"]);
  });

  it("filters by person, kind of event, RFP or none, and the team's days", () => {
    const { db, rfp } = seeded();
    const types = (f: Partial<typeof none>) => orgActivity(db, { ...none, ...f }, ZONE).rows.map((r) => r.event_type);
    expect(types({ actor: "backup" })).toEqual(["backup.ran"]);
    expect(types({ family: "account" })).toEqual(["account.signed_in"]);
    expect(types({ rfp: rfp.rfp_id })).toEqual(["rfp.created"]);
    expect(types({ rfp: "none" })).toEqual(["backup.ran", "account.signed_in"]);
    // The late sign-in is 1 October on the team's clock, though 2 October in UTC.
    expect(types({ from: "2026-10-01", to: "2026-10-01" })).toEqual(["account.signed_in", "rfp.created"]);
    expect(types({ from: "2026-10-02" })).toEqual(["backup.ran"]);
  });

  it("pages two hundred at a time, older ones behind a link", () => {
    const db = openDb(":memory:");
    for (let i = 0; i < PAGE + 5; i++) recordEvent(db, { correlation_id: `c${i}`, event_type: "rfp.created", actor_type: "system", actor_id: "test" });
    const first = orgActivity(db, none, ZONE);
    expect(first.rows).toHaveLength(PAGE);
    expect(first.more).toBe(true);
    const next = orgActivity(db, { ...none, before: first.rows.at(-1)!.sequence }, ZONE);
    expect(next.rows).toHaveLength(5);
    expect(next.more).toBe(false);
  });

  it("drops a malformed filter rather than trusting it, and keeps the rest in links", () => {
    const f = filtersFrom(new URLSearchParams("actor=any&family=rfp&rfp=x%27%20or%201&from=yesterday&to=2026-10-09&before=-3"));
    expect(f).toEqual({ ...none, family: "rfp", to: "2026-10-09" });
    expect(queryOf(f)).toBe("?family=rfp&to=2026-10-09");
  });

  it("exports the filtered set oldest first, a formula in a reason defused", () => {
    const { db } = seeded();
    const { rows, capped } = orgActivityExport(db, { ...none, actor: "nikki.parker" }, ZONE);
    expect(capped).toBe(false);
    expect(rows.map((r) => r.event_type)).toEqual(["rfp.created", "account.signed_in"]);
    const csv = toCsv(rows).split("\n");
    expect(csv[0]).toMatch(/^sequence,event_at,event_type,label,/);
    expect(csv[1]).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
