import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { convertToRfp, createIntakeEvent, reviewIntake } from "@/lib/intake/intake";
import { openActs } from "@/lib/today/acts";
import type { CrmAdapter, CrmModule } from "./adapter";
import { setCrmWriteOff } from "./write-switch";
import { canAddToCrm, createCrmRecord, crmCreateFields, crmRecordName, crmTimeZone, previewCrmCreate, rfpsToAddToCrm } from "./create";
import { teamViewer, viewerOf } from "@/lib/today/viewer";

const NIKKI = "nikki.parker";
let db: Db;
const KEYS = ["CRM_CLIENT_ID", "CRM_CLIENT_SECRET", "CRM_REFRESH_TOKEN"] as const;

function fakeCrm(opts: { failOn?: CrmModule; existing?: Array<{ id: string; name: string; detail: string }>; slow?: boolean } = {}) {
  const created: Array<{ module: CrmModule; fields: Record<string, unknown> }> = [];
  let next = 1000000;
  const adapter: CrmAdapter = {
    name: "zoho",
    configured: () => true,
    check: async () => ({ org: "Fictional Co", user: null }),
    readRfps: async () => ({ rows: [], headers: [] }),
    updateRfps: async (u) => u.map((x) => ({ id: x.id, ok: true })),
    findAccounts: async (w) => (/concordia/i.test(w) ? [{ id: "7171038000000500001", name: "Concordia University", detail: "Montreal, QC" }] : []),
    accountContacts: async () => [{ id: "7171038000000600001", name: "Marie Tremblay", detail: "achats@concordia.example.com" }],
    findContacts: async () => [],
    users: async () => [
      { id: "7171038000000000101", name: "Nikki Parker", email: "nikki@tsi.example.com" },
      { id: "7171038000000000102", name: "Lucien Shnayderman", email: "lucien@tsi.example.com" },
    ],
    findRfps: async (name) => (opts.existing ?? []).filter((r) => r.name === name),
    create: async (module, fields) => {
      if (opts.slow) await new Promise((r) => setTimeout(r, 20));
      if (opts.failOn === module) return { ok: false, message: "MANDATORY_NOT_FOUND on RFP_Contact" };
      created.push({ module, fields });
      return { ok: true, id: `7171038000${next++}` };
    },
  };
  return { adapter, created };
}

async function converted(name = "Collection services", issuer = "Université Concordia") {
  const lucien = db.insert(people).values({ name: "Lucien Shnayderman", email: "lucien@tsi.example.com" }).returning().get();
  const item = createIntakeEvent(db, {
    source_channel: "shared_mailbox",
    subject: "SERVICES DE COLLECTION DE CRÉANCES",
    sender: { name: "Marie Tremblay", email: "achats@concordia.example.com" },
    received_datetime: "2026-09-25T19:02:00.000Z",
    files: [{ original_filename: "Avis.pdf", buffer: Buffer.from("%PDF-1.4 notice") }],
  });
  reviewIntake(db, { intake_event_id: item.intake_event_id, review_outcome: "converted_to_rfp_opportunity", reviewed_by: NIKKI, reason: "Fits ARM." });
  const { rfp_id } = await convertToRfp(db, { intake_event_id: item.intake_event_id, converted_by: NIKKI, rfp_name: name, issuer_name: issuer, line_of_business: "ARM", entity: "TSI_CANADA", rfx_type: "rfp", solicitation_number: "CRW25298", submission_deadline: "2026-10-15" });
  db.update(rfp_opportunities).set({ rfp_lead_id: lucien.person_id, submission_deadline: "2026-10-15T18:00:00.000Z", submission_timezone: "America/Toronto", submission_method: ["portal", "email"] }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
  return rfp_id;
}

beforeEach(() => {
  process.env.INTAKE_STAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "crm-create-stage-"));
  process.env.PACKAGE_STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "crm-create-pkg-"));
  db = openDb(":memory:");
});
afterEach(() => {
  for (const k of KEYS) delete process.env[k];
  delete process.env.CRM_WRITE;
});

describe("adding an RFP converted from Intake to the CRM (D-180)", () => {
  it("names and fills the record from the RFP, in the CRM's own words", async () => {
    const rfp_id = await converted();
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    const fields = Object.fromEntries(crmCreateFields(rfp).map((f) => [f.api, f.value]));
    expect(fields).toMatchObject({
      RFP_Name: "Université Concordia - Collection services",
      RFP_Number_Client_ID: "CRW25298",
      Subsidiary: "TSI Canada",
      BU_Segment: "ARM",
      RFP_Type: "RFP",
      Submission_Method: "Email + Portal",
      Time_Zone: "Eastern",
      Due_Date: "2026-10-15T18:00:00+00:00",
    });
    expect(fields.Status_Determining_In_Progress).toBe("Determining Whether to Respond");
    expect(crmRecordName({ rfp_name: "SGI collections", issuer_name: "SGI" })).toBe("SGI collections");
    expect(crmTimeZone("America/Chicago")).toBe("Central");
    expect(crmTimeZone("Europe/London")).toBeNull();
  });

  // D-583: Zoho's RFP Type picklist has no CSP (checked 11-30), so a CSP goes to the CRM as Other, never a word its picklist lacks.
  it("sends a CSP to the CRM as Other", async () => {
    const rfp_id = await converted();
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    const fields = Object.fromEntries(crmCreateFields({ ...rfp, rfx_type: "csp" }).map((f) => [f.api, f.value]));
    expect(fields.RFP_Type).toBe("Other");
  });

  it("previews the account, contact and people without writing, then creates and ties the RFP", async () => {
    const rfp_id = await converted();
    const { adapter, created } = fakeCrm();
    const p = await previewCrmCreate(db, adapter, { rfp_id, me_email: "Nikki@tsi.example.com" });
    if (!p.ok) throw new Error(p.message);
    expect(created).toEqual([]);
    expect(p.value.accounts.map((a) => a.name)).toEqual(["Concordia University"]);
    expect(p.value.account_words).toBe("Université Concordia");
    expect(p.value.owner?.name).toBe("Nikki Parker");
    expect(p.value.lead?.name).toBe("Lucien Shnayderman");
    expect(p.value.sender).toEqual({ name: "Marie Tremblay", email: "achats@concordia.example.com" });

    const r = await createCrmRecord(db, adapter, { rfp_id, account: { id: "7171038000000500001" }, contact: { id: "7171038000000600001" }, owner_id: p.value.owner!.id, lead_id: p.value.lead!.id, actor_id: NIKKI });
    if (!r.ok) throw new Error(r.message);
    expect(created).toHaveLength(1);
    expect(created[0].module).toBe("RFPS_Details");
    expect(created[0].fields).toMatchObject({ Client_Prospect_Name: { id: "7171038000000500001" }, RFP_Contact: { id: "7171038000000600001" }, Owner: { id: "7171038000000000101" }, Proposal_Lead: { id: "7171038000000000102" } });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.zoho_rfp_record_id).toBe(r.value.record_id);
    const types = db.select({ t: workflow_events.event_type }).from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).all().map((e) => e.t);
    expect(types).toEqual(expect.arrayContaining(["crm.record_linked", "crm.record_created"]));
    // Done once: it leaves the list, and a second Create is refused.
    expect(rfpsToAddToCrm(db)).toEqual([]);
    expect((await createCrmRecord(db, adapter, { rfp_id, account: { id: "1" }, contact: { id: "2" }, owner_id: null, lead_id: null, actor_id: NIKKI })).ok).toBe(false);
  });

  it("adds a new account and contact first, and says what it added when the record fails", async () => {
    const rfp_id = await converted();
    const ok = fakeCrm();
    const r = await createCrmRecord(db, ok.adapter, { rfp_id, account: { new: "Université Concordia" }, contact: { new: { first_name: "Marie", last_name: "Tremblay", email: "achats@concordia.example.com" } }, owner_id: null, lead_id: null, actor_id: NIKKI });
    if (!r.ok) throw new Error(r.message);
    expect(ok.created.map((c) => c.module)).toEqual(["Accounts", "Contacts", "RFPS_Details"]);
    expect(ok.created[1].fields).toMatchObject({ Last_Name: "Tremblay", First_Name: "Marie", Account_Name: { id: r.value.account_id } });
    expect(ok.created[2].fields).toMatchObject({ Client_Prospect_Name: { id: r.value.account_id }, RFP_Contact: { id: r.value.contact_id } });
    expect(ok.created[2].fields).not.toHaveProperty("Owner");

    const rfp2 = await converted("Second bid", "Other Buyer");
    const bad = fakeCrm({ failOn: "RFPS_Details" });
    const failed = await createCrmRecord(db, bad.adapter, { rfp_id: rfp2, account: { new: "Other Buyer" }, contact: { id: "7171038000000600001" }, owner_id: null, lead_id: null, actor_id: NIKKI });
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.message).toContain("MANDATORY_NOT_FOUND");
    expect(failed.message).toContain('the account "Other Buyer"');
    expect(rfpsToAddToCrm(db).map((x) => x.rfp.rfp_id)).toContain(rfp2);
  });

  it("puts an act on Today for whoever converted it, only while the CRM is connected", async () => {
    const rfp_id = await converted();
    expect(openActs(db, teamViewer(), new Date()).some((a) => a.kind === "crm_create")).toBe(false);
    for (const k of KEYS) process.env[k] = "x";
    const act = openActs(db, teamViewer(), new Date()).find((a) => a.kind === "crm_create");
    expect(act).toMatchObject({ id: `crm_create:${rfp_id}`, href: `/rfps/${rfp_id}#crm-add`, formKind: "link" });
    expect(openActs(db, viewerOf({ actor_id: "someone.else" }), new Date()).some((a) => a.kind === "crm_create")).toBe(false);
  });

  it("creates nothing while writing to the CRM is off, in the app or on the server", async () => {
    const rfp_id = await converted();
    const { adapter, created } = fakeCrm();
    const input = { rfp_id, account: { id: "7171038000000500001" }, contact: { id: "7171038000000600001" }, owner_id: null, lead_id: null, actor_id: NIKKI };
    setCrmWriteOff(db, { off: true, actor_id: NIKKI });
    const off = await createCrmRecord(db, adapter, input);
    expect(off).toMatchObject({ ok: false, message: expect.stringContaining("Settings › CRM") });
    expect((await previewCrmCreate(db, adapter, { rfp_id, me_email: null })).ok).toBe(false);
    expect(canAddToCrm(db, rfp_id)).toBe(false);
    for (const k of KEYS) process.env[k] = "x";
    expect(openActs(db, teamViewer(), new Date()).some((a) => a.kind === "crm_create")).toBe(false);
    setCrmWriteOff(db, { off: false, actor_id: NIKKI });
    process.env.CRM_WRITE = "off";
    expect((await createCrmRecord(db, adapter, input)).ok).toBe(false);
    delete process.env.CRM_WRITE;
    expect(created).toEqual([]);
    expect(canAddToCrm(db, rfp_id)).toBe(true);
  });

  it("makes one record when Create is pressed twice at once", async () => {
    const rfp_id = await converted();
    const { adapter, created } = fakeCrm({ slow: true });
    const input = { rfp_id, account: { id: "7171038000000500001" }, contact: { id: "7171038000000600001" }, owner_id: null, lead_id: null, actor_id: NIKKI };
    const [a, b] = await Promise.all([createCrmRecord(db, adapter, input), createCrmRecord(db, adapter, input)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(created.filter((c) => c.module === "RFPS_Details")).toHaveLength(1);
  });

  it("ties the record an earlier Create left in the CRM instead of adding another", async () => {
    const rfp_id = await converted();
    const name = "Université Concordia - Collection services";
    const { adapter, created } = fakeCrm({ existing: [{ id: "7171038000000900001", name, detail: "7171038000000500001" }, { id: "7171038000000900002", name, detail: "elsewhere" }] });
    const r = await createCrmRecord(db, adapter, { rfp_id, account: { id: "7171038000000500001" }, contact: { id: "7171038000000600001" }, owner_id: null, lead_id: null, actor_id: NIKKI });
    if (!r.ok) throw new Error(r.message);
    expect(r.value).toMatchObject({ record_id: "7171038000000900001", existing: true });
    expect(created).toEqual([]);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.zoho_rfp_record_id).toBe("7171038000000900001");
  });
});
