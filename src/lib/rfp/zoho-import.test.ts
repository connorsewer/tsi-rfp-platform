import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { accounts, bid_decisions, outcome_records, package_items, people, practice_rfps, rfp_opportunities, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import { funnel } from "@/lib/insights/leadership";
import { bidLoad } from "@/lib/insights/team";
import { winRate } from "@/lib/outcomes/outcomes";
import { openActs } from "@/lib/today/acts";
import { portfolioRows } from "./portfolio";
import { inView, lifecycleFacts } from "./portfolio-views";
import { closeRfp } from "./close";
import { settlePastDeadline } from "./past-deadline";
import { recordOutcome, recordReceipt } from "@/lib/export/submission";
import { deleteRfp, deletedCrmRecordsNamed, releaseDeletedCrmRecord } from "./delete";
import { assignRfpOwners } from "./owner";
import { updateRfpDetails, wallInput } from "./details";
import { applyZohoImport, matchRoster, personMatcher, placeZohoRecord, planZohoImport, readZohoExport, zohoInstant } from "./zoho-import";
import { trackedOnlyRfpIds } from "./crm-tracked";
import { teamViewer } from "@/lib/today/viewer";
import { actorId } from "@/lib/people/ids";

const NOW = new Date("2026-09-24T12:00:00Z");

const HEADERS = [
  "Record Status", "Zoho RFP Number", "RFP Record Owner", "Created Time", "Modified Time", "Record Id", "Client / Prospect Name", "Entity",
  "RFP Name", "RFP Number (Client ID)", "RFP Type", "Complexity", "Submission Method", "Account Type (New / Existing)", "Submission Date",
  "Disposition (Won / Lost)", "Status", "Due Date", "Questions Due Date", "TCV", "BU/Segment", "Reason for Pass", "RFx Release Date",
  "Proposal Lead", "RFP Analyst", "Time Zone", "Future / Anticipated RFP?",
];

type Row = Partial<Record<(typeof HEADERS)[number], string | number>>;

/** A fictional export: no TSI record, only the shape of Zoho's RFP module. */
const ROWS: Row[] = [
  { "Record Id": "900001", "Zoho RFP Number": "RFPS - 01", "RFP Name": "Harbor County Collections", "Client / Prospect Name": "Harbor County", Entity: "TSI", "BU/Segment": "ARM", Status: "Submitted", "Disposition (Won / Lost)": "Won", "Due Date": "2026-02-10T17:00:00-05:00", "Submission Date": "2026-02-09", TCV: 1200000, "Proposal Lead": "Pat Lead", "RFP Analyst": "Avery Analyst", "Submission Method": "Portal + Hard Copy", Complexity: "Medium", "Account Type (New / Existing)": "New", "RFP Type": "Sources Sought" },
  { "Record Id": "900002", "Zoho RFP Number": "RFPS - 02", "RFP Name": "Lakeview Health Billing", "Client / Prospect Name": "Lakeview Health", Entity: "VetVantage", "BU/Segment": "Healthcare", Status: "Submitted", "Disposition (Won / Lost)": "Lost", "Due Date": "2026-03-10T17:00:00-05:00", "Submission Date": "2026-03-10", TCV: 800000, "Proposal Lead": "Pat Lead", "RFP Analyst": "Avery Analyst" },
  { "Record Id": "900003", "Zoho RFP Number": "RFPS - 03", "RFP Name": "Pine State Contact Center", "Client / Prospect Name": "Pine State", Entity: "TSI", "BU/Segment": "BPO", Status: "Pass", "Disposition (Won / Lost)": "Pass", "Reason for Pass": "Financially Inviable", "Due Date": "2026-04-01T17:00:00-05:00" },
  { "Record Id": "900004", "Zoho RFP Number": "RFPS - 04", "RFP Name": "Ridge Utility Recovery", "Client / Prospect Name": "Ridge Utility", Entity: "TSI Canada", "BU/Segment": "ARM", Status: "Submitted", "Due Date": "2026-05-01T17:00:00-05:00", "Submission Date": "2026-05-01", TCV: 500000, "RFP Analyst": "Avery Analyst" },
  { "Record Id": "900005", "Zoho RFP Number": "RFPS - 05", "RFP Name": "Valley Transit Fines", "Client / Prospect Name": "Valley Transit", Entity: "TSI", "BU/Segment": "ARM", Status: "In Progress - Draft with Sales", "Due Date": "2026-10-02T15:00:00-05:00", "Time Zone": "Pacific", "Proposal Lead": "Pat Lead", "RFP Analyst": "Sam Writer" },
  { "Record Id": "900006", "Zoho RFP Number": "RFPS - 06", "RFP Name": "Coastal Water Billing", "Client / Prospect Name": "Coastal Water", Status: "Determining Whether to Respond" },
  { "Record Id": "900007", "Zoho RFP Number": "RFPS - 07", "RFP Name": "Old Mill Sewer", "Client / Prospect Name": "Old Mill", Status: "In Progress - Draft with Sales", "Disposition (Won / Lost)": "Pass" },
  { "Record Id": "900008", "Zoho RFP Number": "RFPS - 08", "RFP Name": "Mystery Record", Status: "Parked Forever" },
  { "Zoho RFP Number": "RFPS - 09", "RFP Name": "No id" },
];

async function exportFile(rows: Row[] = ROWS): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("RFPs");
  ws.addRow(HEADERS);
  for (const r of rows) ws.addRow(HEADERS.map((h) => r[h] ?? null));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function imported(rows: Row[] = ROWS) {
  const db = openDb(":memory:");
  db.insert(people).values({ name: "Avery Q. Analyst" }).run();
  const file = await readZohoExport(await exportFile(rows));
  return { db, file };
}

describe("Zoho import", () => {
  it("places each Zoho status and disposition at an app stage; the disposition wins", () => {
    expect(placeZohoRecord({ status: "Submitted", disposition: "Won" })).toMatchObject({ lifecycle_state: "won_closed", final_outcome: "won" });
    expect(placeZohoRecord({ status: "Submitted", disposition: null })).toMatchObject({ lifecycle_state: "awaiting_outcome", stage: "Submitted, awaiting outcome" });
    expect(placeZohoRecord({ status: "In Progress - Draft with Sales", disposition: "Pass" })).toMatchObject({ lifecycle_state: "no_pursue_closed", decision_state: "no_pursue" });
    expect(placeZohoRecord({ status: "In Progress - Final Review", disposition: null })).toMatchObject({ lifecycle_state: "final_qa", stage: "Review" });
    expect(placeZohoRecord({ status: "In Progress - Analyst Assigned", disposition: null })).toMatchObject({ lifecycle_state: "planning", stage: "Plan & assign" });
    expect(placeZohoRecord({ status: "Determining Whether to Respond", disposition: null })).toMatchObject({ lifecycle_state: "decision_pending", stage: "Triage" });
    expect(placeZohoRecord({ status: null, disposition: null })).toMatchObject({ stage: "Triage" });
    expect(placeZohoRecord({ status: "Pass", disposition: "Cancelled" })).toMatchObject({ lifecycle_state: "cancelled_closed", submission_state: "not_started" });
    expect(placeZohoRecord({ status: "Parked Forever", disposition: null })).toBeNull();
    expect(zohoInstant("2026-09-25T17:00:00-05:00")).toBe("2026-09-25T22:00:00.000Z");
    expect(zohoInstant("2026-02-09")).toBe("2026-02-09");
  });

  it("matches a CRM name to one person: two with that name match nobody unless only one signs in, and no third is added (D-614)", async () => {
    const valley = ROWS.find((r) => r["Record Id"] === "900005")!;
    const { db, file } = await imported([valley]);
    const [one, two] = db.insert(people).values([{ name: "Pat Lead" }, { name: "Pat Lead" }]).returning().all();
    db.insert(people).values({ name: "Sam Writer" }).run();
    expect(planZohoImport(db, file.rows, file.headers).new_people).toEqual([]);
    expect(applyZohoImport(db, file.rows, "dana", file.headers)).toMatchObject({ people_added: 0 });
    const rfp = () => db.select().from(rfp_opportunities).get()!;
    expect(rfp().rfp_lead_id).toBeNull();
    expect(db.select().from(people).where(eq(people.name, "Pat Lead")).all()).toHaveLength(2);
    // An old copy of the same person: the one who signs in is the one the CRM means.
    db.insert(accounts).values({ person_id: two.person_id, actor_id: "pat.lead", role: "writer" }).run();
    expect(personMatcher(matchRoster(db))("Pat Lead")).toBe(two.person_id);
    db.insert(accounts).values({ person_id: one.person_id, actor_id: "pat.lead2", role: "writer", turned_off_at: "2026-11-01T00:00:00.000Z" }).run();
    expect(personMatcher(matchRoster(db))("Pat Lead")).toBe(two.person_id);
    expect(personMatcher(matchRoster(db))("Pat Middle Lead")).toBe(two.person_id);
  });

  it("previews without writing: counts, stages, new people and why rows are skipped", async () => {
    const { db, file } = await imported();
    const plan = planZohoImport(db, file.rows, file.headers);
    expect(plan.counts).toEqual({ new: 7, update: 0, unchanged: 0, skip: 2 });
    expect(plan.by_stage).toEqual([
      { stage: "Triage", count: 1 },
      { stage: "Review", count: 1 },
      { stage: "Submitted, awaiting outcome", count: 1 },
      { stage: "Won", count: 1 },
      { stage: "Lost", count: 1 },
      { stage: "Passed", count: 2 },
    ]);
    // "Avery Analyst" is already in People as "Avery Q. Analyst".
    expect(plan.new_people).toEqual(["Pat Lead", "Sam Writer"]);
    expect(plan.rows.filter((r) => r.action === "skip").map((r) => r.note)).toEqual([expect.stringMatching(/Parked Forever/), "No Record Id or RFP name"]);
    expect(plan.kept_columns).toEqual(["Record Status"]);
    expect(db.select().from(rfp_opportunities).all()).toHaveLength(0);
  });

  it("imports RFPs, decisions and outcomes, and a second import changes nothing", async () => {
    const { db, file } = await imported();
    expect(applyZohoImport(db, file.rows, "nikki.parker", file.headers)).toEqual({ created: 7, updated: 0, unchanged: 0, skipped: 2, people_added: 2 });

    const harbor = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900001")).get()!;
    expect(harbor).toMatchObject({
      lifecycle_state: "won_closed",
      entity: "TSI",
      line_of_business: "ARM",
      account_type: "new_logo",
      complexity_candidate: "moderate",
      submission_method: ["portal", "hard_copy"],
      estimated_total_value_usd: 1_200_000,
      submission_deadline: "2026-02-10T22:00:00.000Z",
      rfx_type: "sources_sought",
    });
    const valley = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900005")).get()!;
    expect(valley).toMatchObject({ lifecycle_state: "owner_review", submission_timezone: "America/Los_Angeles" });
    const lakeview = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900002")).get()!;
    expect(lakeview).toMatchObject({ entity: "VETVANTAGE", line_of_business: "HCRCM" });

    expect(winRate(db)).toMatchObject({ won: 1, lost: 1, rate: 0.5 });
    const passed = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900003")).get()!;
    expect(db.select().from(bid_decisions).where(eq(bid_decisions.rfp_id, passed.rfp_id)).get()).toMatchObject({ decision: "no_pursue", rationale: "Reason for pass: Financially Inviable. Passed in the CRM." });
    expect(db.select().from(zoho_rfp_records).all()).toHaveLength(7);

    const again = planZohoImport(db, file.rows, file.headers);
    expect(again.counts).toEqual({ new: 0, update: 0, unchanged: 7, skip: 2 });
    expect(applyZohoImport(db, file.rows, "nikki.parker", file.headers)).toMatchObject({ created: 0, updated: 0, unchanged: 7 });
    expect(db.select().from(rfp_opportunities).all()).toHaveLength(7);
    expect(db.select().from(outcome_records).all()).toHaveLength(2);
    expect(db.select().from(bid_decisions).all()).toHaveLength(6);
  });

  it("rewrites a decision an import wrote before D-135 instead of adding a second one", async () => {
    const { db, file } = await imported();
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const passed = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900003")).get()!;
    db.update(bid_decisions).set({ next_action: "Recorded in Zoho" }).where(eq(bid_decisions.rfp_id, passed.rfp_id)).run();
    const newer = await readZohoExport(await exportFile(ROWS.map((r) => (r["Record Id"] === "900003" ? { ...r, "Reason for Pass": "Services Not Offered" } : r))));
    applyZohoImport(db, newer.rows, "nikki.parker", newer.headers);
    const rows = db.select().from(bid_decisions).where(eq(bid_decisions.rfp_id, passed.rfp_id)).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ next_action: "Recorded in the CRM", rationale: "Reason for pass: Services Not Offered. Passed in the CRM." });
  });

  it("follows a newer export, but never overwrites an RFP worked in the app", async () => {
    const { db, file } = await imported();
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const ridge = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900004")).get()!;
    const valley = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900005")).get()!;
    // Valley's package is now in the app, and someone blanked nothing but set a tier.
    db.insert(package_items).values({ rfp_id: valley.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).run();
    db.update(rfp_opportunities).set({ rfp_name: "Valley Transit (our name)", lifecycle_state: "drafting", solicitation_number: null }).where(eq(rfp_opportunities.rfp_id, valley.rfp_id)).run();

    const newer = ROWS.map((r) =>
      r["Record Id"] === "900004"
        ? { ...r, "Disposition (Won / Lost)": "Won" }
        : r["Record Id"] === "900005"
          ? { ...r, Status: "In Progress - Final Review", "RFP Number (Client ID)": "VT-26-9" }
          : r,
    );
    const next = await readZohoExport(await exportFile(newer));
    const plan = planZohoImport(db, next.rows, next.headers);
    expect(plan.counts).toMatchObject({ update: 2, unchanged: 5 });
    expect(plan.rows.find((r) => r.record_id === "900005")?.note).toMatch(/has work in the app/);
    applyZohoImport(db, next.rows, "nikki.parker", next.headers);

    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, ridge.rfp_id)).get()).toMatchObject({ lifecycle_state: "won_closed" });
    expect(winRate(db)).toMatchObject({ won: 2, lost: 1 });
    // App-owned: its stage and name stay, and only the blank solicitation number fills in.
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, valley.rfp_id)).get()).toMatchObject({
      rfp_name: "Valley Transit (our name)",
      lifecycle_state: "drafting",
      solicitation_number: "VT-26-9",
    });
  });

  it("keeps a name or date someone fixed on the header when Zoho changes it later", async () => {
    const { db, file } = await imported();
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const coastal = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900006")).get()!;
    const r = updateRfpDetails(db, {
      rfp_id: coastal.rfp_id,
      rfp_name: "Coastal Water: billing and collections",
      issuer_name: coastal.issuer_name ?? "Coastal Water",
      solicitation_number: "",
      line_of_business: "ARM",
      entity: "TSI",
      submission_deadline: "",
      submission_timezone: "",
      questions_deadline: wallInput(coastal.questions_deadline, coastal.submission_timezone),
      actor_id: "nikki.parker",
    });
    expect(r.ok).toBe(true);
    const newer = ROWS.map((row) => (row["Record Id"] === "900006" ? { ...row, "RFP Name": "Coastal Water Billing (rev)", Status: "In Progress - Draft with Sales" } : row));
    const next = await readZohoExport(await exportFile(newer));
    expect(planZohoImport(db, next.rows, next.headers).rows.find((row) => row.record_id === "900006")).toMatchObject({ action: "update", app_owned: true });
    applyZohoImport(db, next.rows, "nikki.parker", next.headers);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, coastal.rfp_id)).get()).toMatchObject({ rfp_name: "Coastal Water: billing and collections" });
  });

  it("keeps deal fields someone set on the header, and fills only the ones still blank", async () => {
    const { db, file } = await imported();
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const coastal = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900006")).get()!;
    const r = updateRfpDetails(db, {
      rfp_id: coastal.rfp_id,
      rfp_name: coastal.rfp_name,
      issuer_name: coastal.issuer_name,
      solicitation_number: "",
      line_of_business: "ARM",
      entity: "TSI",
      submission_deadline: "",
      submission_timezone: "",
      questions_deadline: wallInput(coastal.questions_deadline, coastal.submission_timezone),
      account_type: "renewal",
      estimated_total_value: "750,000",
      actor_id: "nikki.parker",
    });
    expect(r.ok).toBe(true);
    const newer = ROWS.map((row) =>
      row["Record Id"] === "900006" ? { ...row, "Account Type (New / Existing)": "New", TCV: 2_000_000, Complexity: "High", "Submission Method": "Email" } : row,
    );
    const next = await readZohoExport(await exportFile(newer));
    applyZohoImport(db, next.rows, "nikki.parker", next.headers);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, coastal.rfp_id)).get()).toMatchObject({
      account_type: "renewal",
      estimated_total_value_usd: 750_000,
      complexity_candidate: "high",
      submission_method: ["email"],
    });
  });

  it("keeps a receipt, an outcome, and the lead and writer a person set on an RFP with no files yet (D-605)", async () => {
    const valley = ROWS.find((r) => r["Record Id"] === "900005")!;
    const sync = async (row: Row) => {
      const f = await readZohoExport(await exportFile([row]));
      applyZohoImport(db, f.rows, "dana", f.headers);
    };
    const { db } = await imported([valley]);
    await sync(valley);
    const id = db.select().from(rfp_opportunities).get()!.rfp_id;
    const now = () => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get()!;
    // What the import wrote on a person's run is the CRM's, not the team's: the CRM still moves this one.
    await sync({ ...valley, Status: "In Progress - Final Review" });
    expect(now().lifecycle_state).not.toBe("not_started");
    const moved = now().lifecycle_state;
    await sync({ ...valley, Status: "Determining Whether to Respond" });
    expect(now().lifecycle_state).not.toBe(moved);

    const sam = db.insert(people).values({ name: "Sam Q. Writer" }).returning().get();
    db.insert(accounts).values({ person_id: sam.person_id, actor_id: "sam.writer", role: "writer" }).run();
    const kim = db.insert(people).values({ name: "Kim Q. Lead" }).returning().get();
    expect(assignRfpOwners(db, { rfp_id: id, owner: "", lead: kim.person_id, writer: sam.person_id, actor_id: "dana" }).ok).toBe(true);
    expect(recordReceipt(db, { rfp_id: id, submitted_by: "dana", submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [] }).ok).toBe(true);
    const sent = now();
    await sync({ ...valley, TCV: 99 });
    expect(sent).toMatchObject({ rfp_lead_id: kim.person_id, proposal_writer_ids: expect.arrayContaining([sam.person_id]) });
    expect(now()).toMatchObject({ lifecycle_state: sent.lifecycle_state, submission_state: sent.submission_state, rfp_lead_id: kim.person_id, proposal_writer_ids: sent.proposal_writer_ids });

    expect(recordOutcome(db, { rfp_id: id, deal_status: "Lost", final_outcome: "lost", confirmed_by: "dana", outcome_reason: "Price." }).ok).toBe(true);
    await sync({ ...valley, TCV: 100 });
    expect(now().lifecycle_state).toBe("lost_closed");
  });

  it("keeps an RFP closed by hand closed when Zoho still shows it live", async () => {
    const { db, file } = await imported();
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const coastal = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900006")).get()!;
    expect(closeRfp(db, { rfp_id: coastal.rfp_id, reason: "duplicate", note: "", actor_id: "nikki.parker" }).ok).toBe(true);
    const newer = ROWS.map((row) => (row["Record Id"] === "900006" ? { ...row, Status: "In Progress - Draft with Sales" } : row));
    const next = await readZohoExport(await exportFile(newer));
    applyZohoImport(db, next.rows, "nikki.parker", next.headers);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, coastal.rfp_id)).get()).toMatchObject({ lifecycle_state: "cancelled_closed" });
  });

  it("keeps a record the CRM marks as a future RFP out until it's live; one already here carries on (D-266)", async () => {
    const future = { ...ROWS[5], "Future / Anticipated RFP?": "Yes" };
    const live = { ...ROWS[4], "Future / Anticipated RFP?": "No - it's live" };
    const blank = { ...ROWS[0], "Future / Anticipated RFP?": "-None-" };
    const { db, file } = await imported([future, live, blank]);
    expect(file.headers).toContain("Future / Anticipated RFP?");
    const plan = planZohoImport(db, file.rows, file.headers);
    expect(plan.rows.map((r) => r.action)).toEqual(["skip", "new", "new"]);
    expect(plan.rows[0].note).toMatch(/future RFP in the CRM/);
    expect(plan.kept_columns).not.toContain("Future / Anticipated RFP?");
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900006")).get()).toBeUndefined();

    // Nor does a future record link to an RFP started here with the same name.
    const mine = db.insert(rfp_opportunities).values({ rfp_name: "Coastal Water Billing", issuer_name: "Coastal Water" }).returning().get();
    expect(planZohoImport(db, file.rows, file.headers).rows[0]).toMatchObject({ action: "skip", rfp_id: null });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, mine.rfp_id)).get()?.zoho_rfp_record_id).toBeNull();

    // An RFP already in the app whose record is later marked future stays where it is.
    const later = await readZohoExport(await exportFile([future, { ...live, "Future / Anticipated RFP?": "Yes" }, blank]));
    expect(planZohoImport(db, later.rows, later.headers).rows[1]).toMatchObject({ action: "update", rfp_id: expect.any(String) });
    applyZohoImport(db, later.rows, "nikki.parker", later.headers);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900005")).get()).toMatchObject({ lifecycle_state: "owner_review" });

    // Once the CRM says it's live, it comes in.
    db.delete(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, mine.rfp_id)).run();
    const issued = await readZohoExport(await exportFile([{ ...future, "Future / Anticipated RFP?": "No - it's live" }]));
    expect(applyZohoImport(db, issued.rows, "nikki.parker", issued.headers)).toMatchObject({ created: 1 });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900006")).get()).toMatchObject({ lifecycle_state: "decision_pending" });
  });

  it("brings in a record deleted here while the CRM marked it future, once the CRM says it's live (D-296)", async () => {
    const { db, file } = await imported([ROWS[5], ROWS[4]]);
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const del = (record: string) => {
      const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, record)).get()!;
      expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: "nikki.parker" }, null).ok).toBe(true);
    };
    del("900006");
    del("900005");
    const held = () => db.select().from(workflow_events).where(eq(workflow_events.event_type, "crm.future_held")).all();
    const read = async (flags: [string, string]) => readZohoExport(await exportFile([{ ...ROWS[5], "Future / Anticipated RFP?": flags[0] }, { ...ROWS[4], "Future / Anticipated RFP?": flags[1] }]));

    // Marked future after the delete: noted once, still out.
    const future = await read(["Yes", "-None-"]);
    const plan = planZohoImport(db, future.rows, future.headers);
    expect(plan.rows.map((r) => r.action)).toEqual(["skip", "skip"]);
    expect(plan.rows[0]).toMatchObject({ future: true, hold_future: true, note: expect.stringMatching(/deleted in the app.*once the CRM says it is live/) });
    expect(plan.rows[1].note).toBe("Its RFP was deleted in the app");
    expect(plan.future_holds).toBe(1);
    applyZohoImport(db, future.rows, "nikki.parker", future.headers);
    expect(held()).toHaveLength(1);
    expect(held()[0]).toMatchObject({ rfp_id: null, related_object_id: "900006" });
    expect(planZohoImport(db, future.rows, future.headers).future_holds).toBe(0);
    applyZohoImport(db, future.rows, "nikki.parker", future.headers);
    expect(held()).toHaveLength(1);

    // Live now: the one held comes in; one deleted for any other reason stays out.
    const live = await read(["No - it's live", "No - it's live"]);
    expect(applyZohoImport(db, live.rows, "nikki.parker", live.headers)).toMatchObject({ created: 1 });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900006")).get()).toMatchObject({ lifecycle_state: "decision_pending" });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900005")).get()).toBeUndefined();

    // Deleted again once live, it stays out.
    del("900006");
    expect(planZohoImport(db, live.rows, live.headers).rows[0]).toMatchObject({ action: "skip", note: "Its RFP was deleted in the app" });
  });

  it("lets a person add a record deleted here again, with the next sync (D-346)", async () => {
    const { db, file } = await imported([ROWS[5], ROWS[4]]);
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const del = (record: string) => {
      const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, record)).get()!;
      expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: "nikki.parker" }, null).ok).toBe(true);
    };
    del("900006");
    del("900005");
    const read = async (flags: [string, string]) => readZohoExport(await exportFile([{ ...ROWS[5], "Future / Anticipated RFP?": flags[0] }, { ...ROWS[4], "Future / Anticipated RFP?": flags[1] }]));

    // Never marked future (the MTA case): out, and offered to a person.
    const live = await read(["", "Yes"]);
    const plan = planZohoImport(db, live.rows, live.headers);
    expect(plan.rows[0]).toMatchObject({ action: "skip", note: "Its RFP was deleted in the app", deleted_here: true });
    // A future one already comes in on its own once live, so it is not offered.
    expect(plan.rows[1]).toMatchObject({ action: "skip", future: true });
    expect(plan.rows[1].deleted_here).toBeUndefined();

    // Ask has only the name a person says.
    const named = deletedCrmRecordsNamed(db, plan.rows[0].name.slice(0, 12).toUpperCase());
    expect(named.map((n) => n.crm_record_id)).toContain("900006");
    expect(deletedCrmRecordsNamed(db, "no such rfp")).toEqual([]);
    expect(releaseDeletedCrmRecord(db, { crm_record_id: "123", actor_id: "nikki.parker" })).toMatchObject({ ok: false });
    expect(releaseDeletedCrmRecord(db, { crm_record_id: "900006", actor_id: " " })).toMatchObject({ ok: false });
    const r = releaseDeletedCrmRecord(db, { crm_record_id: "900006", actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/The next sync brings it in as a new RFP/) });
    expect(releaseDeletedCrmRecord(db, { crm_record_id: "900006", actor_id: "nikki.parker" })).toMatchObject({ ok: false, message: expect.stringMatching(/already let in/) });
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "crm.deleted_released")).all();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ rfp_id: null, actor_id: "nikki.parker", related_object_type: "crm_record", related_object_id: "900006" });

    expect(deletedCrmRecordsNamed(db, plan.rows[0].name).map((n) => n.crm_record_id)).not.toContain("900006");
    // The next sync adds it as a new RFP; the other stays out.
    expect(planZohoImport(db, live.rows, live.headers).rows[0]).toMatchObject({ action: "new" });
    expect(applyZohoImport(db, live.rows, "nikki.parker", live.headers)).toMatchObject({ created: 1 });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900005")).get()).toBeUndefined();

    // A record let in again that the CRM marks future still waits until it is live.
    releaseDeletedCrmRecord(db, { crm_record_id: "900005", actor_id: "nikki.parker" });
    expect(planZohoImport(db, live.rows, live.headers).rows[1]).toMatchObject({ action: "skip", future: true });

    // Deleted again, it stays out again and is offered again.
    del("900006");
    expect(planZohoImport(db, live.rows, live.headers).rows[0]).toMatchObject({ action: "skip", deleted_here: true });
  });

  it("takes the deal owner from the CRM's Deal Owner, not whoever made the record, and keeps it current (D-301)", async () => {
    const withOwner = (deal: string | null, rest: Row = {}) => ({ ...ROWS[5], "RFP Record Owner": "Pat Lead", ...rest, ...(deal === null ? {} : { "Deal Owner": deal }) });
    const read = async (rows: Row[]) => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("RFPs");
      const headers = [...HEADERS, "Deal Owner"];
      ws.addRow(headers);
      for (const r of rows) ws.addRow(headers.map((h) => (r as Record<string, unknown>)[h] ?? null));
      return readZohoExport(Buffer.from(await wb.xlsx.writeBuffer()));
    };
    const db = openDb(":memory:");
    const ownerName = () => {
      const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900006")).get()!;
      return db.select().from(people).where(eq(people.person_id, rfp.opportunity_owner_id ?? "")).get()?.name ?? null;
    };

    // New: the Deal Owner, added to People, never the record owner.
    const first = await read([withOwner("Sam Seller, Avery Analyst")]);
    expect(first.rows[0].cells["Deal Owner"]).toBe("Sam Seller, Avery Analyst");
    applyZohoImport(db, first.rows, "nikki.parker", first.headers);
    expect(ownerName()).toBe("Sam Seller");
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900006")).get()!;

    // An RFP set up before this read the record owner: the next sync fixes it, worked here or not.
    db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).run();
    const pat = db.insert(people).values({ name: "Pat Lead" }).returning().get();
    db.update(rfp_opportunities).set({ opportunity_owner_id: pat.person_id }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    const plan = planZohoImport(db, first.rows, first.headers);
    expect(plan.rows[0]).toMatchObject({ action: "update", app_owned: true, deal_owner_change: { from: "Pat Lead", to: "Sam Seller" }, note: expect.stringContaining("Deal owner Pat Lead → Sam Seller") });
    applyZohoImport(db, first.rows, "nikki.parker", first.headers);
    expect(ownerName()).toBe("Sam Seller");
    expect(planZohoImport(db, first.rows, first.headers).rows[0].action).toBe("unchanged");

    // A person's choice here stands while the CRM's Deal Owner stays the same...
    expect(assignRfpOwners(db, { rfp_id: rfp.rfp_id, owner: pat.person_id, lead: "", writer: "", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(planZohoImport(db, first.rows, first.headers).rows[0].action).toBe("unchanged");
    applyZohoImport(db, first.rows, "nikki.parker", first.headers);
    expect(ownerName()).toBe("Pat Lead");

    // ...and gives way when the CRM's changes.
    const moved = await read([withOwner("Avery Q. Analyst")]);
    applyZohoImport(db, moved.rows, "nikki.parker", moved.headers);
    expect(ownerName()).toBe("Avery Q. Analyst");

    // A CRM that names no deal owner, or a system user, leaves the RFP's alone.
    for (const deal of [null, "ConsultJCDevTeam"]) {
      const none = await read([withOwner(deal, { Status: "In Progress - Draft with Sales" })]);
      applyZohoImport(db, none.rows, "nikki.parker", none.headers);
      expect(ownerName()).toBe("Avery Q. Analyst");
    }
  });

  it("keeps a person's deal owner choice when the stored row predates the Deal Owner cell (D-301)", async () => {
    const { db, file } = await imported([{ ...ROWS[5], "RFP Record Owner": "Pat Lead" }]);
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900006")).get()!;
    const kim = db.insert(people).values({ name: "Kim Chosen" }).returning().get();
    expect(assignRfpOwners(db, { rfp_id: rfp.rfp_id, owner: kim.person_id, lead: "", writer: "", actor_id: "nikki.parker" }).ok).toBe(true);
    // Rows stored before D-301 have no "Deal Owner" key at all.
    const stored = db.select().from(zoho_rfp_records).where(eq(zoho_rfp_records.zoho_record_id, "900006")).get()!;
    const { ["Deal Owner"]: _dropped, ...old } = stored.row as Record<string, string>;
    db.update(zoho_rfp_records).set({ row: old }).where(eq(zoho_rfp_records.zoho_record_id, "900006")).run();

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("RFPs");
    const headers = [...HEADERS, "Deal Owner"];
    ws.addRow(headers);
    const row: Record<string, unknown> = { ...ROWS[5], "RFP Record Owner": "Pat Lead", "Deal Owner": "Sam Seller" };
    ws.addRow(headers.map((h) => row[h] ?? null));
    const next = await readZohoExport(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(planZohoImport(db, next.rows, next.headers).rows[0].deal_owner_change).toBeNull();
    applyZohoImport(db, next.rows, "nikki.parker", next.headers);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.opportunity_owner_id).toBe(kim.person_id);
  });

  it("matches an RFP already in the app by solicitation number instead of adding a second", async () => {
    const { db, file } = await imported([{ ...ROWS[4], "RFP Number (Client ID)": "VT-26-9" }]);
    const mine = db.insert(rfp_opportunities).values({ rfp_name: "Transit fines RFP", issuer_name: "Valley Transit", solicitation_number: "vt 26 9" }).returning().get();
    const plan = planZohoImport(db, file.rows, file.headers);
    expect(plan.rows[0]).toMatchObject({ action: "update", rfp_id: mine.rfp_id, app_owned: false });
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    expect(db.select().from(rfp_opportunities).all()).toHaveLength(1);
    expect(db.select().from(rfp_opportunities).get()).toMatchObject({ zoho_rfp_record_id: "900005", lifecycle_state: "owner_review" });
  });

  it("never matches a practice RFP, even by solicitation number or name (D-132)", async () => {
    const { db, file } = await imported([{ ...ROWS[4], "RFP Number (Client ID)": "VT-26-9" }]);
    const practice = db.insert(rfp_opportunities).values({ rfp_name: "Valley Transit Fines", issuer_name: "Valley Transit", solicitation_number: "vt 26 9" }).returning().get();
    db.insert(practice_rfps).values({ rfp_id: practice.rfp_id, actor_id: "nikki.parker" }).run();
    const plan = planZohoImport(db, file.rows, file.headers);
    expect(plan.rows[0]).toMatchObject({ action: "new", rfp_id: null });
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, practice.rfp_id)).get()).toMatchObject({ zoho_rfp_record_id: null, lifecycle_state: practice.lifecycle_state });
    expect(db.select().from(rfp_opportunities).all()).toHaveLength(2);
  });

  it("never moves an RFP the team works on: Today asks a person instead (D-497, B17)", async () => {
    const sub = { "Record Id": "900201", "RFP Name": "Prairie Insurance - Collections Services", "RFP Number (Client ID)": "RFP-26-26", Status: "Submitted", "Due Date": "2026-10-14T14:00:00-05:00", "Submission Date": "2026-09-14" };
    const { db, file } = await imported([sub]);
    const mine = db.insert(rfp_opportunities).values({ rfp_name: "Prairie Insurance RFP 26-26 Collections Services", issuer_name: "Prairie Insurance", solicitation_number: "26-26", lifecycle_state: "drafting", next_action: "Draft the answers", opportunity_owner_id: "nikki.parker" }).returning().get();
    db.insert(package_items).values({ rfp_id: mine.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).run();
    const actsOn = () => openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === mine.rfp_id);
    const before = actsOn().map((a) => a.id);
    // "RFP-26-26" in Zoho is the package's "26-26".
    expect(planZohoImport(db, file.rows, file.headers).rows[0]).toMatchObject({ action: "update", rfp_id: mine.rfp_id, app_owned: true });
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    expect(db.select().from(rfp_opportunities).all()).toHaveLength(1);
    expect(db.select().from(rfp_opportunities).get()).toMatchObject({ lifecycle_state: "drafting", rfp_name: mine.rfp_name, next_action: "Draft the answers" });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "rfp.state_changed")).all()).toEqual([]);
    // One question on Today, and every act the RFP had stays: the CRM's word alone takes no work off a list.
    const asked = actsOn();
    expect(asked.filter((a) => a.kind === "confirm_sent")).toEqual([expect.objectContaining({ title: "The CRM says this went out", formKind: "past_deadline" })]);
    expect(asked.map((a) => a.id)).toEqual(expect.arrayContaining(before));
    // The CRM's own words are not passed on: Signet says it in its words.
    expect(asked.find((a) => a.kind === "confirm_sent")).toMatchObject({ objectLabel: expect.stringContaining("CRM: submitted"), evidenceSummary: expect.stringMatching(/^The CRM says it was submitted\./) });
    // A writer cannot say what happened (a super admin's act, D-088), and keeps every act the RFP had.
    const writer = openActs(db, { ids: [actorId("neil.carter")], keeper: false, role: "writer" }, NOW).filter((a) => a.rfpId === mine.rfp_id);
    expect(writer.filter((a) => a.kind === "confirm_sent")).toEqual([]);
    expect(winRate(db)).toMatchObject({ won: 0 });

    // A person says it went out: then it is sent.
    expect(settlePastDeadline(db, { rfp_id: mine.rfp_id, choice: "sent", note: "", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(db.select().from(rfp_opportunities).get()).toMatchObject({ lifecycle_state: "awaiting_outcome" });
    expect(actsOn().filter((a) => a.kind === "confirm_sent")).toEqual([]);

    // The CRM has the result: Signet does not record it, it asks.
    const won = await readZohoExport(await exportFile([{ ...sub, "Disposition (Won / Lost)": "Won" }]));
    applyZohoImport(db, won.rows, "nikki.parker", won.headers);
    expect(db.select().from(rfp_opportunities).get()).toMatchObject({ lifecycle_state: "awaiting_outcome" });
    expect(db.select().from(outcome_records).all()).toEqual([]);
    expect(actsOn().filter((a) => a.kind === "record_outcome")).toEqual([expect.objectContaining({ title: "The CRM says this was won", href: `/rfps/${mine.rfp_id}/submission/debrief#d-outcome` })]);

    // A person records it, with their name: then it is closed, and the question goes.
    expect(recordOutcome(db, { rfp_id: mine.rfp_id, deal_status: "Won", final_outcome: "won", confirmed_by: "nikki.parker", outcome_reason: "The CRM had it first." }).ok).toBe(true);
    expect(db.select().from(rfp_opportunities).get()).toMatchObject({ lifecycle_state: "won_closed" });
    expect(db.select().from(outcome_records).get()).toMatchObject({ confirmed_by: "nikki.parker" });
    // Never back: the CRM reverting to a live status leaves the result alone.
    const back = await readZohoExport(await exportFile([{ ...sub, Status: "In Progress - Final Review" }]));
    applyZohoImport(db, back.rows, "nikki.parker", back.headers);
    expect(db.select().from(rfp_opportunities).get()).toMatchObject({ lifecycle_state: "won_closed" });
  });

  it("asks once about an RFP the team works on when the CRM says TSI passed, and keeps it open (D-497, B17)", async () => {
    const pass = { "Record Id": "900203", "RFP Name": "Prairie Insurance - Collections Services", "RFP Number (Client ID)": "RFP-26-26", Status: "Pass", "Disposition (Won / Lost)": "Pass", "Due Date": "2026-10-14T14:00:00-05:00" };
    const { db, file } = await imported([pass]);
    const mine = db.insert(rfp_opportunities).values({ rfp_name: "Prairie Insurance RFP 26-26", issuer_name: "Prairie Insurance", solicitation_number: "26-26", lifecycle_state: "drafting" }).returning().get();
    db.insert(package_items).values({ rfp_id: mine.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).run();
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    expect(db.select().from(rfp_opportunities).get()).toMatchObject({ lifecycle_state: "drafting" });
    expect(db.select().from(bid_decisions).all()).toEqual([]);
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.kind === "confirm_sent")).toEqual([expect.objectContaining({ rfpId: mine.rfp_id, title: "The CRM says TSI passed" })]);
    // "We withdrew" before the deadline says so, not that the deadline passed.
    expect(settlePastDeadline(db, { rfp_id: mine.rfp_id, choice: "withdrawn", note: "", actor_id: "nikki.parker" }, NOW).ok).toBe(true);
    expect(db.select().from(workflow_events).where(eq(workflow_events.rfp_id, mine.rfp_id)).all().map((e) => e.reason).join(" ")).toContain("Before the deadline.");
  });

  it("leaves an RFP closed in the app closed when Zoho says it won", async () => {
    const { db, file } = await imported([{ ...ROWS[0], "RFP Number (Client ID)": "HC-1" }]);
    const mine = db.insert(rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", solicitation_number: "HC-1", lifecycle_state: "drafting" }).returning().get();
    db.insert(package_items).values({ rfp_id: mine.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).run();
    expect(closeRfp(db, { rfp_id: mine.rfp_id, reason: "withdrawn", note: "Pulled out", actor_id: "nikki.parker" }).ok).toBe(true);
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    expect(db.select().from(rfp_opportunities).get()).toMatchObject({ lifecycle_state: "withdrawn_closed" });
  });

  it("links a Zoho record to the worked RFP and closes the copy an earlier import added", async () => {
    const sub = { "Record Id": "900202", "RFP Name": "Prairie Insurance - Collections Services", "RFP Number (Client ID)": "RFP-26-26", Status: "Submitted", "Submission Date": "2026-09-14" };
    const { db, file } = await imported([sub]);
    // The CRM's record came in first; the team started its own RFP in the app later.
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const mine = db.insert(rfp_opportunities).values({ rfp_name: "Prairie RFP", issuer_name: "Prairie Insurance", lifecycle_state: "drafting" }).returning().get();
    db.insert(package_items).values({ rfp_id: mine.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).run();
    const copy = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900202")).get()!;
    expect(copy.rfp_id).not.toBe(mine.rfp_id);
    // The package's number is read later; the next import finds the worked RFP.
    db.update(rfp_opportunities).set({ solicitation_number: "26-26" }).where(eq(rfp_opportunities.rfp_id, mine.rfp_id)).run();
    expect(planZohoImport(db, file.rows, file.headers).rows[0]).toMatchObject({ action: "update", rfp_id: mine.rfp_id, duplicate_rfp_id: copy.rfp_id, app_owned: true });
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, mine.rfp_id)).get()).toMatchObject({ zoho_rfp_record_id: "900202", lifecycle_state: "drafting" });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, copy.rfp_id)).get()).toMatchObject({ zoho_rfp_record_id: null, lifecycle_state: "cancelled_closed" });
    expect(db.select().from(zoho_rfp_records).get()).toMatchObject({ rfp_id: mine.rfp_id });
  });

  it("never links a record to an RFP from another buyer that happens to share its number", async () => {
    // Both buyers used "RFP 26-26". Only the one from the same buyer is the same bid.
    const college = { "Record Id": "900301", "RFP Name": "Bayside College - Helpdesk Partner", "Client / Prospect Name": "Bayside Community College", "RFP Number (Client ID)": "RFP # 26-26", Status: "Pass", "Disposition (Won / Lost)": "Pass" };
    const insurer = { "Record Id": "900302", "RFP Name": "Prairie Insurance - Collections Services", "Client / Prospect Name": "Prairie Insurance", "RFP Number (Client ID)": "RFP-26-26", Status: "Submitted", "Submission Date": "2026-09-14" };
    const { db, file } = await imported([college, insurer]);
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    const mine = db.insert(rfp_opportunities).values({ rfp_name: "Prairie Insurance RFP 26-26 Collections Services", issuer_name: "Prairie Insurance", solicitation_number: "RFP 26-26", lifecycle_state: "drafting" }).returning().get();
    db.insert(package_items).values({ rfp_id: mine.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).run();

    const rows = planZohoImport(db, file.rows, file.headers).rows;
    const collegeCopy = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "900301")).get()!;
    expect(rows[0]).toMatchObject({ rfp_id: collegeCopy.rfp_id, app_owned: false });
    expect(rows[0].duplicate_rfp_id ?? null).toBeNull();
    expect(rows[1]).toMatchObject({ rfp_id: mine.rfp_id, duplicate_rfp_id: expect.any(String) });
    // The note names the worked RFP once.
    expect(rows[1].note?.match(/Prairie Insurance RFP 26-26/g)).toHaveLength(1);
  });

  it("keeps Zoho-only bids off Today and closed ones out of the live list; Insights reads them all", async () => {
    const { db, file } = await imported();
    applyZohoImport(db, file.rows, "nikki.parker", file.headers);
    expect(trackedOnlyRfpIds(db).size).toBe(7);
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.rfpId)).toEqual([]);

    const rows = portfolioRows(db, NOW);
    expect(rows.filter((r) => inView(r, "all", NOW)).map((r) => r.rfp_name).sort()).toEqual(["Coastal Water Billing", "Valley Transit Fines"]);
    expect(rows.filter((r) => inView(r, "awaiting-outcome", NOW)).map((r) => r.rfp_name)).toEqual(["Ridge Utility Recovery"]);
    expect(rows.filter((r) => inView(r, "closed", NOW))).toHaveLength(4);
    // A past deadline on a closed bid is history, not a deadline risk.
    expect(rows.filter((r) => inView(r, "due72", NOW))).toEqual([]);
    expect(rows.find((r) => r.rfp_name === "Harbor County Collections")?.priority).toBe(8);
    expect(lifecycleFacts(rows, true)).toBe("2 RFPs · 1 in Triage · 1 in Review · 1 awaiting outcome · 4 closed");

    const f = funnel(db, NOW);
    expect(f.steps.map((s) => [s.key, s.count])).toEqual([["received", 7], ["pursued", 4], ["submitted", 3], ["won", 1]]);
    expect(f.decided).toBe(2);
    expect(f.awaiting).toEqual({ count: 1, value_usd: 500_000, over_90_days: 1 });
    expect(f.pass_reasons).toEqual([{ reason: "Financially Inviable", count: 1 }, { reason: "No reason recorded", count: 1 }]);

    expect(bidLoad(db, NOW)).toEqual([
      { name: "Sam Writer", live: 1, due_soon: 1, submitted_12m: 0 },
      { name: "Avery Q. Analyst", live: 0, due_soon: 0, submitted_12m: 3 },
    ]);
  });
});

describe("personMatcher (D-614)", () => {
  it("finds a person by name whether or not they have a sign-in, and picks nobody when two people could fit", () => {
    const match = personMatcher([
      { person_id: "p-ana", name: "Ana Ruiz" },
      { person_id: "p-max", name: "Max A. Stone" },
      { person_id: "p-max2", name: "Max B. Stone" },
    ]);
    expect(match("ana ruiz")).toBe("p-ana");
    expect(match("Max A. Stone")).toBe("p-max");
    expect(match("Max Stone")).toBeNull();
    expect(match("Nobody Here")).toBeNull();
  });
});
