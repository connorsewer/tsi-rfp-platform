import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { bid_decisions, outcome_records, people, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { ZohoRow } from "@/lib/rfp/zoho-import";
import type { CrmAdapter, CrmUpdate } from "./adapter";
import { autoCrmSync, resetCrmSyncState, runCrmSync } from "./sync";
import { applyCrmWriteBack, crmStatusOf, crmWriteStarted, planCrmWriteBack } from "./write-back";
import { zohoAdapter } from "./zoho";
import { crmOwnedWrites, crmWriteSwitch, setCrmOwnedWrites, setCrmWriteOff } from "./write-switch";
import { recordEvent } from "@/lib/domain/events";
import { REMOVED_STATUS } from "@/lib/extract/outline";

const HEADERS = ["Record Id", "RFP Name", "Client / Prospect Name", "Status", "Disposition (Won / Lost)", "Due Date"];

/** A CRM held in memory: fictional records, as the reader hands them over. */
function fakeCrm(cells: Array<Record<string, string>>) {
  const records = cells.map((c) => ({ ...c }));
  const sent: CrmUpdate[][] = [];
  const labelOf: Record<string, string> = { Proposal_Lead: "Proposal Lead", RFP_Analyst: "RFP Analyst", Complexity_Level_of_Effort: "Complexity", First_Draft_Ready_Date: "First Draft Ready Date", Reason_for_Pass: "Reason for Pass", Status_Determining_In_Progress: "Status", Disposition_Won_Lost: "Disposition (Won / Lost)", Due_Date: "Due Date", Submission_Date: "Submission Date" };
  const adapter: CrmAdapter = {
    name: "zoho",
    configured: () => true,
    check: async () => ({ org: "Fictional Co", user: null }),
    readRfps: async () => ({ rows: records.map((c, i): ZohoRow => ({ cells: { ...c }, line: i + 1 })), headers: HEADERS }),
    updateRfps: async (updates) => {
      sent.push([...updates]);
      for (const u of updates) {
        const r = records.find((x) => x["Record Id"] === u.id);
        // A user lookup reads back as the user's name, as the CRM's export shows it.
        if (r) for (const [api, v] of Object.entries(u.fields)) r[labelOf[api] ?? api] = typeof v === "string" ? v : (USERS.find((x) => x.id === v.id)?.name ?? v.id);
      }
      return updates.map((u) => ({ id: u.id, ok: true }));
    },
  };
  return { adapter, records, sent };
}

const USERS = [
  { id: "u-1", name: "Nikki Parker", email: "nikki.parker@example.com" },
  { id: "u-2", name: "Joana Reyes", email: "joana.reyes@example.com" },
];

const LIVE = { "Record Id": "900002", "RFP Name": "Valley Transit Fines", "Client / Prospect Name": "Valley Transit", Status: "Determining Whether to Respond", "Due Date": "2026-10-02T15:00:00-05:00" };
const WON = { "Record Id": "900001", "RFP Name": "Harbor County Collections", "Client / Prospect Name": "Harbor County", Status: "Submitted", "Disposition (Won / Lost)": "Won", "Due Date": "2026-02-10T17:00:00-05:00" };

/** Someone works the RFP in the app, which makes its stage and dates the app's. */
const work = (db: ReturnType<typeof openDb>, rfp_id: string) =>
  recordEvent(db, { correlation_id: rfp_id, rfp_id, event_type: "rfp.details_edited", actor_type: "user", actor_id: "nikki.parker" });

const rfpOf = (db: ReturnType<typeof openDb>, record: string) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, record)).get()!;

describe("CRM write-back (D-139)", () => {
  beforeEach(() => resetCrmSyncState());

  it("plans nothing for a CRM-only RFP where a person only named a writer: the sync keeps it, the write-back stays out (D-605)", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([LIVE]);
    await runCrmSync(db, crm.adapter, "dana");
    const rfp = rfpOf(db, "900002");
    // The app's stage differs from the CRM's, so a write-back that counted this RFP would have a status to send.
    db.update(rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    recordEvent(db, { correlation_id: rfp.rfp_id, rfp_id: rfp.rfp_id, event_type: "rfp.owner_assigned", actor_id: "dana", related_object_type: "rfp_opportunity", related_object_id: rfp.rfp_id });
    const rows = (await crm.adapter.readRfps()).rows;
    expect(planCrmWriteBack(db, rows, { users: USERS, owned: true }).rows.filter((r) => r.record_id === "900002")).toEqual([]);
  });

  it("maps every app stage to a CRM status, and leaves a cancelled bid's alone", () => {
    expect(crmStatusOf("decision_pending")).toBe("Determining Whether to Respond");
    expect(crmStatusOf("drafting")).toBe("In Progress - Analyst Assigned");
    expect(crmStatusOf("owner_review")).toBe("In Progress - Draft with Sales");
    expect(crmStatusOf("final_qa")).toBe("In Progress - Final Review");
    expect(crmStatusOf("awaiting_outcome")).toBe("Submitted");
    expect(crmStatusOf("no_pursue_closed")).toBe("Pass");
    expect(crmStatusOf("cancelled_closed")).toBeNull();
  });

  it("previews the app's stage and dates, writes them only when a person says so, then keeps them in step", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([LIVE, WON]);
    await runCrmSync(db, crm.adapter, "connor");
    const quiet = await crm.adapter.readRfps();
    expect(planCrmWriteBack(db, quiet.rows).counts).toEqual({ records: 0, fields: 0, held: 0, waiting: 0 });

    // The team moves the bid on in the app and the buyer moves the due date.
    const rfp = rfpOf(db, "900002");
    work(db, rfp.rfp_id);
    db.update(rfp_opportunities).set({ lifecycle_state: "drafting", submission_deadline: "2026-10-05T20:00:00.000Z", submission_timezone: "America/Chicago" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();

    const plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(plan.counts).toEqual({ records: 1, fields: 2, held: 0, waiting: 0 });
    expect(plan.rows[0].changes).toEqual([
      expect.objectContaining({ label: "Status", from: "Determining Whether to Respond", to: "In Progress - Analyst Assigned" }),
      expect.objectContaining({ label: "Due Date", value: "2026-10-05T20:00:00+00:00", to: expect.stringMatching(/Oct 5,.*3:00 PM Central time/) }),
    ]);
    // Nothing goes to the CRM from a preview, or from the timer before a person has written.
    expect(crm.sent).toHaveLength(0);
    await autoCrmSync(db, crm.adapter, { write: true });
    expect(crm.sent).toHaveLength(0);

    const r = await applyCrmWriteBack(db, crm.adapter, plan, "connor");
    expect(r).toMatchObject({ records: 1, fields: 2, failed: [] });
    expect(crm.sent[0]).toEqual([{ id: "900002", fields: { Status_Determining_In_Progress: "In Progress - Analyst Assigned", Due_Date: "2026-10-05T20:00:00+00:00" } }]);
    expect(crmWriteStarted(db)).toBe(true);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "crm.fields_written")).get()).toMatchObject({ rfp_id: rfp.rfp_id, actor_type: "user" });

    // Now the timer writes what changes, as the integration.
    db.update(rfp_opportunities).set({ lifecycle_state: "final_qa" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    const run = await autoCrmSync(db, crm.adapter, { write: true });
    expect(run?.message).toMatch(/1 field on 1 record written/);
    expect(crm.sent[1]).toEqual([{ id: "900002", fields: { Status_Determining_In_Progress: "In Progress - Final Review" } }]);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "crm.fields_written")).all().at(-1)).toMatchObject({ actor_type: "integration", actor_id: "crm.sync" });
  });

  it("leaves a CRM due date with only a day alone: the app stores it as that day's moment, not a new time", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([{ ...LIVE, "Due Date": "2026-10-02" }]);
    await runCrmSync(db, crm.adapter, "connor");
    const rfp = rfpOf(db, "900002");
    expect(rfp.submission_deadline).toBe("2026-10-02T16:00:00.000Z");
    work(db, rfp.rfp_id);
    const plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(plan.rows.flatMap((r) => r.changes).filter((c) => c.label === "Due Date")).toEqual([]);
    // A real time set in the app still goes, as before.
    db.update(rfp_opportunities).set({ submission_deadline: "2026-10-02T19:00:00.000Z" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    const moved = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(moved.rows.flatMap((r) => r.changes).filter((c) => c.label === "Due Date")).toEqual([expect.objectContaining({ value: "2026-10-02T19:00:00+00:00" })]);
  });

  it("holds a field the CRM's Blueprint turns down instead of sending it every sync, until the CRM's value moves (D-308)", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([LIVE]);
    const write = crm.adapter.updateRfps;
    // Like Lansing: the record sits in a Blueprint step, so its Status can't be set from outside.
    crm.adapter.updateRfps = async (updates) => {
      if (updates.some((u) => "Status_Determining_In_Progress" in u.fields)) {
        crm.sent.push([...updates]);
        return updates.map((u) => ({ id: u.id, ok: false, message: "RECORD_IN_BLUEPRINT on Status_Determining_In_Progress", code: "RECORD_IN_BLUEPRINT", field: "Status_Determining_In_Progress" }));
      }
      return write(updates);
    };
    await runCrmSync(db, crm.adapter, "connor");
    const rfp = rfpOf(db, "900002");
    work(db, rfp.rfp_id);
    db.update(rfp_opportunities).set({ lifecycle_state: "final_qa", submission_deadline: "2026-10-05T20:00:00.000Z" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();

    const r = await applyCrmWriteBack(db, crm.adapter, planCrmWriteBack(db, (await crm.adapter.readRfps()).rows), "connor");
    expect(r).toMatchObject({ records: 0, failed: [], blueprint: [{ name: "Valley Transit Fines", fields: ["Status"] }] });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "crm.write_refused")).get()).toMatchObject({ rfp_id: rfp.rfp_id, metadata: expect.objectContaining({ crm: { Status_Determining_In_Progress: "Determining Whether to Respond" } }) });

    // The next write holds Status for a person and still sends the record's other fields.
    const next = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(next.rows[0].held).toEqual([expect.objectContaining({ label: "Status", reason: expect.stringContaining("Blueprint step does not allow this change") })]);
    expect(await applyCrmWriteBack(db, crm.adapter, next, "connor")).toMatchObject({ records: 1, failed: [], blueprint: [] });
    expect(crm.sent.at(-1)).toEqual([{ id: "900002", fields: { Due_Date: "2026-10-05T20:00:00+00:00" } }]);
    // The timer sends nothing more, and reports no error.
    const sent = crm.sent.length;
    expect(await autoCrmSync(db, crm.adapter, { write: true })).toMatchObject({ ok: true });
    expect(crm.sent).toHaveLength(sent);

    // Once someone moves the record on in the CRM, Signet tries again.
    crm.records[0].Status = "In Progress - Analyst Assigned";
    crm.adapter.updateRfps = write;
    const again = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(again.rows[0].changes).toEqual([expect.objectContaining({ label: "Status", to: "In Progress - Final Review" })]);
  });

  it("adds up Blueprint holds across syncs, holds Status when the CRM names no field, and ends a hold once the field is written (D-308)", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([LIVE]);
    const write = crm.adapter.updateRfps;
    let refuse: (u: CrmUpdate) => string | undefined | null = () => null;
    crm.adapter.updateRfps = async (updates) => {
      const no = updates.map((u) => [u, refuse(u)] as const).filter(([, f]) => f !== null);
      if (!no.length) return write(updates);
      crm.sent.push([...updates]);
      return no.map(([u, field]) => ({ id: u.id, ok: false, message: "RECORD_IN_BLUEPRINT", code: "RECORD_IN_BLUEPRINT", field: field ?? undefined }));
    };
    await runCrmSync(db, crm.adapter, "connor");
    const rfp = rfpOf(db, "900002");
    work(db, rfp.rfp_id);
    db.update(rfp_opportunities).set({ lifecycle_state: "final_qa", submission_deadline: "2026-10-05T20:00:00.000Z" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    const plan = async () => planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    const heldLabels = async () => (await plan()).rows[0].held.filter((h) => h.reason.includes("Blueprint")).map((h) => h.label);

    // No field named: only Status is held, so Due Date goes next time.
    refuse = () => undefined;
    expect(await applyCrmWriteBack(db, crm.adapter, await plan(), "connor")).toMatchObject({ blueprint: [{ fields: ["Status"] }] });
    expect(await heldLabels()).toEqual(["Status"]);

    // A second refusal, of Due Date, keeps the Status hold too.
    refuse = (u) => ("Due_Date" in u.fields ? "Due_Date" : null);
    await applyCrmWriteBack(db, crm.adapter, await plan(), "connor");
    expect(await heldLabels()).toEqual(["Status", "Due Date"]);

    // The CRM's Status moves; Signet writes it, and that write ends its hold for good.
    refuse = () => null;
    crm.records[0].Status = "In Progress - Analyst Assigned";
    expect(await applyCrmWriteBack(db, crm.adapter, await plan(), "connor")).toMatchObject({ records: 1, failed: [] });
    crm.records[0].Status = "Determining Whether to Respond";
    expect(await heldLabels()).toEqual(["Due Date"]);
  });

  it("stops writing while a super admin has it switched off in the app, and starts again when it's on", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([LIVE]);
    await runCrmSync(db, crm.adapter, "connor");
    const rfp = rfpOf(db, "900002");
    work(db, rfp.rfp_id);
    db.update(rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    await applyCrmWriteBack(db, crm.adapter, planCrmWriteBack(db, (await crm.adapter.readRfps()).rows), "connor");
    expect(crm.sent).toHaveLength(1);

    expect(setCrmWriteOff(db, { off: true, actor_id: "connor.laughlin" })).toMatchObject({ ok: true });
    expect(crmWriteSwitch(db, {})).toMatchObject({ off: true, env_off: false, changed_by: "connor.laughlin" });
    expect(crmWriteSwitch(db, { CRM_WRITE: "off" }).env_off).toBe(true);
    db.update(rfp_opportunities).set({ lifecycle_state: "final_qa" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    await autoCrmSync(db, crm.adapter);
    expect(crm.sent).toHaveLength(1);

    setCrmWriteOff(db, { off: false, actor_id: "connor.laughlin" });
    await autoCrmSync(db, crm.adapter, { write: true });
    expect(crm.sent).toHaveLength(2);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "crm.write_switched")).all().map((e) => e.new_state)).toEqual(["off", "on"]);
  });

  it("never moves the CRM's status back, and holds a field someone changed in the CRM since the app wrote it", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([LIVE]);
    await runCrmSync(db, crm.adapter, "connor");
    const rfp = rfpOf(db, "900002");
    work(db, rfp.rfp_id);
    db.update(rfp_opportunities).set({ submission_deadline: "2026-10-05T20:00:00.000Z" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    await applyCrmWriteBack(db, crm.adapter, planCrmWriteBack(db, (await crm.adapter.readRfps()).rows), "connor");

    // Someone moves the date in the CRM and the status ahead of the app.
    crm.records[0]["Due Date"] = "2026-10-09T15:00:00-05:00";
    crm.records[0].Status = "In Progress - Final Review";
    const plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(plan.counts).toMatchObject({ fields: 0, held: 1 });
    expect(plan.rows[0].held[0]).toMatchObject({ label: "Due Date", reason: expect.stringMatching(/Changed in the CRM/) });
  });

  it("leaves the dates of a bid the CRM shows as submitted alone, and tells it the bid awaits a response", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([{ ...LIVE, Status: "Submitted", "Submission Date": "2026-09-14", "Due Date": "2026-09-14T14:00:00-05:00" }]);
    await runCrmSync(db, crm.adapter, "connor");
    const rfp = rfpOf(db, "900002");
    work(db, rfp.rfp_id);
    // A date moved in the app after the bid went out, say for a demo.
    db.update(rfp_opportunities).set({ submission_deadline: "2026-10-22T20:00:00.000Z" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    const plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(plan.rows[0].changes).toEqual([expect.objectContaining({ label: "Disposition", to: "Awaiting Response from Client/Prospect" })]);
  });

  it("writes a person's outcome, but holds one the CRM records differently", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([{ ...LIVE, Status: "Submitted" }, WON]);
    await runCrmSync(db, crm.adapter, "connor");
    // The imported Won stays as the CRM has it: nothing to write.
    expect(planCrmWriteBack(db, (await crm.adapter.readRfps()).rows).rows.find((r) => r.record_id === "900001")).toBeUndefined();

    const live = rfpOf(db, "900002");
    expect(live.lifecycle_state).toBe("awaiting_outcome");
    // A bid only the CRM knows is left as the CRM has it.
    expect(planCrmWriteBack(db, (await crm.adapter.readRfps()).rows).rows).toEqual([]);
    // Submitted from the app with no outcome yet: the CRM hears it's awaiting a response.
    work(db, live.rfp_id);
    let plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(plan.rows[0].changes).toEqual([expect.objectContaining({ label: "Disposition", to: "Awaiting Response from Client/Prospect" })]);

    db.insert(outcome_records).values({ rfp_id: live.rfp_id, final_outcome: "lost", reconciliation_status: "aligned", confirmed_by: "nikki.parker", confirmed_at: "2026-11-01" }).run();
    const won = rfpOf(db, "900001");
    db.insert(outcome_records).values({ rfp_id: won.rfp_id, final_outcome: "lost", reconciliation_status: "mismatch", confirmed_by: "nikki.parker", confirmed_at: "2026-03-01" }).run();
    plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    const byId = new Map(plan.rows.map((r) => [r.record_id, r]));
    expect(byId.get("900002")?.changes).toEqual([expect.objectContaining({ label: "Disposition", to: "Lost" })]);
    expect(byId.get("900001")?.changes).toEqual([]);
    expect(byId.get("900001")?.held).toEqual([expect.objectContaining({ from: "Won", to: "Lost", reason: expect.stringMatching(/different outcome/) })]);
  });

  it("holds a record whose two copies of the link disagree, and writes nothing to it (D-161)", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([LIVE]);
    await runCrmSync(db, crm.adapter, "connor");
    const rfp = rfpOf(db, "900002");
    work(db, rfp.rfp_id);
    db.update(rfp_opportunities).set({ lifecycle_state: "drafting", zoho_rfp_record_id: "900777" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    const plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(plan.counts).toEqual({ records: 0, fields: 0, held: 1, waiting: 0 });
    expect(plan.rows[0].held[0]).toMatchObject({ label: "CRM link", from: "The RFP names record 900777", to: "record 900002" });
    await applyCrmWriteBack(db, crm.adapter, plan, "connor");
    expect(crm.sent.flat()).toEqual([]);
  });

  it("lists Signet's own fields as waiting until a super admin turns them on, then writes them and keeps them (D-249)", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([LIVE]);
    await runCrmSync(db, crm.adapter, "connor");
    const rfp = rfpOf(db, "900002");
    work(db, rfp.rfp_id);
    const [nikki, joana, neil] = db
      .insert(people)
      .values([
        { name: "Nikki Parker", email: "Nikki.Parker@example.com" },
        { name: "Joana Reyes", email: "joana.reyes@example.com" },
        { name: "Neil Ortiz", email: "neil.ortiz@example.com" },
      ])
      .returning()
      .all();
    db.update(rfp_opportunities).set({ rfp_lead_id: nikki.person_id, proposal_writer_ids: [joana.person_id], support_tier: "white_glove", submission_timezone: "America/Chicago" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    // Two questions; the second gets its first draft on Oct 7 in Chicago (late on the 7th, the 8th in UTC).
    const q = (text: string) => db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: text, normalized_requirement: text, category: "general" }).returning().get();
    const [a, b] = [q("Describe your team."), q("Describe your reporting.")];
    // A removed question never gets a draft and doesn't hold the date back.
    db.update(requirements).set({ status: REMOVED_STATUS }).where(eq(requirements.requirement_id, q("Describe your fleet.").requirement_id)).run();
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: a.requirement_id, response_text: "TSI...", created_at: "2026-10-05T15:00:00.000Z" }).run();
    const read = async () => planCrmWriteBack(db, (await crm.adapter.readRfps()).rows, { users: USERS });
    expect((await read()).rows[0].waiting.map((c) => c.label)).toEqual(["Proposal Lead", "RFP Analyst", "Complexity"]);
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: b.requirement_id, response_text: "TSI...", created_at: "2026-10-08T03:00:00.000Z" }).run();

    // Off: listed as waiting, and nothing of it is written.
    let plan = await read();
    expect(plan.owned_on).toBe(false);
    expect(plan.rows[0].waiting).toEqual([
      expect.objectContaining({ label: "Proposal Lead", to: "Nikki Parker", value: "u-1", user: true }),
      expect.objectContaining({ label: "RFP Analyst", to: "Joana Reyes", value: "u-2", user: true }),
      expect.objectContaining({ label: "Complexity", to: "High" }),
      expect.objectContaining({ label: "First Draft Ready Date", to: "Oct 7, 2026", value: "2026-10-07" }),
    ]);
    expect(plan.rows[0].changes.map((c) => c.api)).not.toContain("Proposal_Lead");
    await applyCrmWriteBack(db, crm.adapter, plan, "connor");
    expect(JSON.stringify(crm.sent)).not.toMatch(/Proposal_Lead|Complexity|First_Draft/);

    // On: written, a lookup as its id.
    expect(setCrmOwnedWrites(db, { on: true, actor_id: "connor.laughlin" })).toMatchObject({ ok: true });
    expect(crmOwnedWrites(db)).toMatchObject({ on: true, changed_by: "connor.laughlin" });
    plan = await read();
    expect(plan.counts.waiting).toBe(0);
    await applyCrmWriteBack(db, crm.adapter, plan, "connor");
    expect(crm.sent.at(-1)?.[0].fields).toMatchObject({ Proposal_Lead: { id: "u-1" }, RFP_Analyst: { id: "u-2" }, Complexity_Level_of_Effort: "High", First_Draft_Ready_Date: "2026-10-07" });
    // Written and read back: nothing more to write.
    expect((await read()).rows.flatMap((r) => r.changes)).toEqual([]);

    // Someone changes the analyst in the CRM: held, not overwritten. A writer not in the CRM waits with a note.
    crm.records[0]["RFP Analyst"] = "Somebody Else";
    expect((await read()).rows[0].held).toEqual([expect.objectContaining({ label: "RFP Analyst", from: "Somebody Else", to: "Joana Reyes", reason: expect.stringMatching(/Changed in the CRM/) })]);
    db.update(rfp_opportunities).set({ rfp_lead_id: neil.person_id }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect((await read()).rows[0].waiting).toEqual([expect.objectContaining({ label: "Proposal Lead", to: "Neil Ortiz", note: expect.stringMatching(/No CRM user has Neil Ortiz's email/) })]);
  });

  it("holds a value of Signet's own that the CRM already has differently, and writes a pass's reason (D-249)", async () => {
    const db = openDb(":memory:");
    const crm = fakeCrm([{ ...LIVE, Complexity: "Low" }]);
    await runCrmSync(db, crm.adapter, "connor");
    const rfp = rfpOf(db, "900002");
    work(db, rfp.rfp_id);
    setCrmOwnedWrites(db, { on: true, actor_id: "connor.laughlin" });
    db.update(rfp_opportunities).set({ support_tier: "standard", lifecycle_state: "no_pursue_closed" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    db.insert(bid_decisions)
      .values({ rfp_id: rfp.rfp_id, decision: "no_pursue", decision_source: "standard_owner_decision", decision_owner_id: "nikki.parker", rationale: "Reason for pass: Services Not Offered. No HCRCM coding team.", system_recommendation: "no_pursue", next_action: "Close the RFP" })
      .run();
    const plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows, { users: USERS });
    expect(plan.rows[0].held).toEqual([expect.objectContaining({ label: "Complexity", from: "Low", to: "Medium", reason: expect.stringMatching(/own value/) })]);
    expect(plan.rows[0].changes).toEqual(expect.arrayContaining([expect.objectContaining({ label: "Reason for Pass", to: "Services Not Offered" })]));
  });

  it("the Zoho adapter sends one update per hundred records and reads each record's answer", async () => {
    const bodies: unknown[] = [];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/oauth/v2/token") return json({ access_token: "tok", api_domain: "https://api.test", expires_in: 3600 });
      expect(init?.method).toBe("PUT");
      expect(url.pathname).toBe("/crm/v8/RFPS_Details");
      const body = JSON.parse(String(init?.body)) as { data: Array<{ id: string }> };
      bodies.push(body);
      // Zoho turns a whole batch down record by record with a 400.
      const bad = body.data.some((d) => d.id === "bad");
      return json({ data: body.data.map((d) => (d.id === "bad" ? { code: "INVALID_DATA", details: { api_name: "Due_Date" }, status: "error" } : { code: "SUCCESS", details: { id: d.id }, status: "success" })) }, bad ? 400 : 200);
    }) as typeof fetch;
    const a = zohoAdapter({ env: { CRM_CLIENT_ID: "id", CRM_CLIENT_SECRET: "secret", CRM_REFRESH_TOKEN: "refresh" }, fetch: f });
    const updates = Array.from({ length: 101 }, (_, i) => ({ id: i === 100 ? "bad" : String(i), fields: { Status_Determining_In_Progress: "Submitted" } }));
    const answers = await a.updateRfps(updates);
    expect(bodies).toHaveLength(2);
    expect((bodies[0] as { data: unknown[] }).data[0]).toEqual({ id: "0", Status_Determining_In_Progress: "Submitted" });
    expect(answers.filter((x) => x.ok)).toHaveLength(100);
    expect(answers.at(-1)).toEqual({ id: "bad", ok: false, message: "INVALID_DATA on Due_Date", code: "INVALID_DATA", field: "Due_Date" });
  });
});
