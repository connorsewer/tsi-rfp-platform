import { describe, expect, it, onTestFinished, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { pursueWaitsOnTriage, setSubmissionMethod, stageCard } from "./stage-checks";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Transit Adjudication", issuer_name: "City", lifecycle_state: "drafting" }).returning().get();
  return { db, rfp_id: rfp.rfp_id };
}

describe("saying how an RFP is submitted (Nikki, 8 Oct)", () => {
  it("asks first when the files never said, and an email answer turns the portal checks off", () => {
    const { db, rfp_id } = setup();
    const before = stageCard(db, rfp_id, "draft")!;
    expect(before.ask_method).toBe(true);
    expect(before.checks.some((c) => c.not_applicable)).toBe(false);

    expect(setSubmissionMethod(db, { rfp_id, method: "email", actor_id: "nikki.parker" })).toEqual({ ok: true, message: "Recorded. The portal checks do not apply." });
    // Draft's two checks are both portal ones, so the card goes away.
    expect(stageCard(db, rfp_id, "draft")).toBeNull();
    const review = stageCard(db, rfp_id, "review")!;
    expect(review.ask_method).toBe(false);
    expect(review.checks.filter((c) => !c.not_applicable).map((c) => c.key)).toEqual(["q_and_a_checked", "addenda_checked"]);
    expect(db.select().from(workflow_events).all().find((e) => e.event_type === "rfp.details_edited")).toMatchObject({ actor_id: "nikki.parker", metadata: { after: { submission_method: ["email"] } } });
  });

  it("refuses a method that is not one", () => {
    const { db, rfp_id } = setup();
    expect(setSubmissionMethod(db, { rfp_id, method: "pigeon", actor_id: "nikki.parker" }).ok).toBe(false);
  });
});

describe("whether a pursue waits on the Triage checks (D-520)", () => {
  it("never waits at the switch's default, and waits until the checks are on the record with it turned back", () => {
    const { db, rfp_id } = setup();
    expect(pursueWaitsOnTriage(db, rfp_id)).toBe(false);
    vi.stubEnv("TRIAGE_CHECKS_BLOCK", "on");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect(pursueWaitsOnTriage(db, rfp_id)).toBe(true);
  });
});
