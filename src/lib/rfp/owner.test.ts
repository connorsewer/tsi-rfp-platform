import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { updateRfpDetails, wallInput } from "./details";
import type { ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { assignRfpOwners } from "./owner";

function seed() {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-avery", name: "Avery Writer" },
      { person_id: "p-sam", name: "Sam Sales" },
      { person_id: "p-off", name: "Pat Gone" },
      { person_id: "p-crm", name: "Casey Crm" },
    ])
    .run();
  db.insert(S.accounts)
    .values([
      { person_id: "p-avery", actor_id: "avery.writer", role: "writer" },
      { person_id: "p-sam", actor_id: "sam.sales", role: "viewer" },
      { person_id: "p-off", actor_id: "pat.gone", role: "writer", turned_off_at: "2026-11-01T00:00:00.000Z" },
    ])
    .run();
  // The CRM named a writer who has no sign-in; that stays until a person changes it.
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "County collections", issuer_name: "County", line_of_business: "ARM", entity: "TSI", proposal_writer_ids: ["p-crm"], submission_deadline: "2026-12-20T19:00:00.000Z", submission_timezone: "America/Chicago" })
    .returning()
    .get();
  const row = () => db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).get()!;
  return { db, rfp, row };
}

const choice = (rfp_id: string, writer: string) => ({ rfp_id, owner: "", lead: "", writer, actor_id: "avery.writer" });

describe("an RFP's writer is on the writing team (D-614)", () => {
  it("refuses a writer with no writer sign-in, or one turned off, and takes one on the team", () => {
    const { db, rfp, row } = seed();
    expect(assignRfpOwners(db, choice(rfp.rfp_id, "p-sam"))).toEqual({ ok: false, message: "Sam Sales is not on the writing team, so they cannot be the writer. Choose someone who writes in Signet." });
    expect(assignRfpOwners(db, choice(rfp.rfp_id, "p-off"))).toMatchObject({ ok: false, message: expect.stringContaining("Pat Gone is not on the writing team") });
    expect(row().proposal_writer_ids).toEqual(["p-crm"]);
    expect(assignRfpOwners(db, choice(rfp.rfp_id, "p-avery"))).toMatchObject({ ok: true });
    expect(row().proposal_writer_ids).toEqual(["p-avery", "p-crm"]);
  });

  it("never stops a change that leaves the writer as it is, or clears it", () => {
    const { db, rfp, row } = seed();
    expect(assignRfpOwners(db, { ...choice(rfp.rfp_id, ""), lead: "p-sam" })).toMatchObject({ ok: true });
    expect(assignRfpOwners(db, choice(rfp.rfp_id, "none"))).toMatchObject({ ok: true });
    expect(row().proposal_writer_ids).toEqual([]);
  });

  it("keeps a writer the RFP already has when the form sends all three, even one with no writer sign-in (D-545)", () => {
    const { db, rfp, row } = seed();
    expect(assignRfpOwners(db, { ...choice(rfp.rfp_id, "p-crm"), owner: "p-sam" })).toMatchObject({ ok: true });
    expect(row()).toMatchObject({ opportunity_owner_id: "p-sam", proposal_writer_ids: ["p-crm"] });
  });

  it("says no on Ask's card before anything runs", async () => {
    const { db, rfp } = seed();
    const act = REGISTRY.rfp_assign_owner as unknown as ActionDef;
    const principal: Principal = { person_id: "p-avery", actor_id: "avery.writer", role: "writer", via: "ask", correlation_id: "t-1" };
    expect(await act.preview!({ rfp_id: rfp.rfp_id, owner_id: null, lead_id: null, writer_id: "p-sam" }, { db, principal })).toMatchObject({
      ok: false,
      code: "not_allowed",
      message: expect.stringContaining("Sam Sales is not on the writing team"),
    });
    expect(await act.preview!({ rfp_id: rfp.rfp_id, owner_id: "p-sam", lead_id: null, writer_id: "p-crm" }, { db, principal })).toMatchObject({ says: expect.stringContaining("make Sam Sales the owner") });
  });

  it("refuses the same on the details form, and keeps a writer the RFP already has", () => {
    const { db, rfp, row } = seed();
    const base = { rfp_id: rfp.rfp_id, rfp_name: rfp.rfp_name, issuer_name: "County", solicitation_number: "", line_of_business: "ARM", entity: "TSI", submission_deadline: wallInput(rfp.submission_deadline, rfp.submission_timezone), submission_timezone: "America/Chicago", questions_deadline: "", actor_id: "avery.writer" };
    expect(updateRfpDetails(db, { ...base, proposal_writer_ids: ["p-crm", "p-sam"] })).toMatchObject({ ok: false, message: expect.stringContaining("Sam Sales is not on the writing team") });
    expect(updateRfpDetails(db, { ...base, proposal_writer_ids: ["p-avery", "p-crm"] })).toMatchObject({ ok: true });
    expect(row().proposal_writer_ids).toEqual(["p-avery", "p-crm"]);
  });
});
