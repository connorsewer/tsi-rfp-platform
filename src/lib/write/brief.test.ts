import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { themeLines, writerBrief } from "./brief";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "WR Berkley RFP", issuer_name: "W. R. Berkley Corporation", line_of_business: "ARM", submission_deadline: "2026-10-19T19:00:00Z", drafting_notes: "ARM only. Customer-facing voice." })
    .returning()
    .get();
  return { db, rfp };
}

describe("the writer's brief", () => {
  it("reads one theme per line, without the list marks", () => {
    expect(themeLines("- One view of every placement\n\n2. Live in 90 days\n• Security without overclaiming")).toEqual(["One view of every placement", "Live in 90 days", "Security without overclaiming"]);
  });

  it("says who the bid is for, when it's due and the notes every answer follows", () => {
    const { db, rfp } = setup();
    const b = writerBrief(db, rfp.rfp_id)!;
    expect(b).toMatchObject({ buyer: "W. R. Berkley Corporation", notes: "ARM only. Customer-facing voice.", themes: [], themes_from: null, notes_href: `/rfps/${rfp.rfp_id}/drafting?notes=open` });
    expect(b.bid_as).toBeTruthy();
    expect(b.due).toMatch(/Oct 19/);
    expect(writerBrief(db, "nope")).toBeNull();
  });

  it("names the bid owner from People, not by their id", () => {
    const { db, rfp } = setup();
    const owner = db.insert(S.people).values({ name: "Joel Petersen" }).returning().get();
    db.update(S.rfp_opportunities).set({ opportunity_owner_id: owner.person_id }).run();
    expect(writerBrief(db, rfp.rfp_id)?.owner).toBe("Joel Petersen");
  });

  it("shows the plan's drafted themes until a person saves the kick-off answer", () => {
    const { db, rfp } = setup();
    db.insert(S.workflow_events)
      .values({ correlation_id: "t", rfp_id: rfp.rfp_id, event_type: "project_plan.generated", actor_type: "system", actor_id: "t", related_object_type: "rfp", related_object_id: rfp.rfp_id, metadata: { win_themes: [{ theme: "Live in 90 days", drawn_from: "the 2023 debrief" }] } })
      .run();
    expect(writerBrief(db, rfp.rfp_id)).toMatchObject({ themes: ["Live in 90 days"], themes_from: "drafted" });
  });
});
