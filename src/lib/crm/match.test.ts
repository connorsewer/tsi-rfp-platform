import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { package_items, people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { ZohoRow } from "@/lib/rfp/zoho-import";
import { openActs } from "@/lib/today/acts";
import type { CrmAdapter } from "./adapter";
import { decideMatch, looksLikeSameBid, openMatchSuggestions } from "./match";
import { autoCrmSync, resetCrmSyncState, runCrmSync } from "./sync";
import { applyCrmWriteBack, planCrmWriteBack } from "./write-back";
import { recordEvent } from "@/lib/domain/events";
import { teamViewer } from "@/lib/today/viewer";

const HEADERS = ["Record Id", "RFP Name", "Client / Prospect Name", "Status", "Due Date", "RFP Analyst", "RFP Record Owner"];

/** A CRM held in memory, with fictional records shaped like the West Virginia one (D-148). */
function fakeCrm(cells: Array<Record<string, string>>) {
  const records = cells.map((c) => ({ ...c }));
  const sent: unknown[] = [];
  const adapter: CrmAdapter = {
    name: "zoho",
    configured: () => true,
    check: async () => ({ org: "Fictional Co", user: null }),
    readRfps: async () => ({ rows: records.map((c, i): ZohoRow => ({ cells: { ...c }, line: i + 1 })), headers: HEADERS }),
    updateRfps: async (updates) => {
      sent.push(...updates);
      return updates.map((u) => ({ id: u.id, ok: true }));
    },
  };
  return { adapter, records, sent };
}

const TYPED_IN_CRM = {
  "Record Id": "700216",
  "RFP Name": "Mountain State Department of Health Facilities - Claims Coding, Billing and Collection Services",
  "Client / Prospect Name": "Mountain State Department of Health Facilities",
  Status: "In Progress - Analyst Assigned",
  // The buyer extended the deadline; someone typed the new date into the CRM.
  "Due Date": "2026-10-08T10:30:00-05:00",
  "RFP Analyst": "Jo Writer",
};
const OTHER_BID = { "Record Id": "700300", "RFP Name": "Commonwealth of Hills DGS - Debt Collection", "Client / Prospect Name": "Commonwealth of Hills", Status: "Determining Whether to Respond" };

/** The RFP someone converted from Intake: its own name, the old deadline, files, no CRM link. */
function startedHere(db: Db) {
  const rfp = db
    .insert(rfp_opportunities)
    .values({
      rfp_name: "Comprehensive Inpatient & Outpatient Claims Coding Services, Billing Services & Collection Services",
      issuer_name: "Mountain State Office of Shared Administration Purchasing Division",
      lifecycle_state: "package_ready",
      submission_deadline: "2026-10-02T03:59:00.000Z",
    })
    .returning()
    .get();
  recordEvent(db, { correlation_id: rfp.rfp_id, rfp_id: rfp.rfp_id, event_type: "rfp.created", actor_type: "user", actor_id: "nikki.parker" });
  db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "x" }).run();
  return rfp;
}

const rfpCount = (db: Db) => db.select().from(rfp_opportunities).all().length;

describe("Same RFP? (D-148)", () => {
  beforeEach(() => resetCrmSyncState());

  it("reads the same buyer plus a close deadline or a like name as the same bid, and one shared place name as not enough", () => {
    const here = { rfp_name: "Claims Coding Services", issuer_name: "West Virginia Office of Shared Administration", submission_deadline: "2026-10-01T00:00:00Z" };
    expect(looksLikeSameBid(here, { rfp_name: "Health Facilities Billing", issuer_name: "West Virginia Department of Health Facilities", submission_deadline: "2026-10-08T00:00:00Z" })).toBe(true);
    expect(looksLikeSameBid(here, { rfp_name: "DGS Debt Collection", issuer_name: "Commonwealth of Virginia", submission_deadline: "2026-10-03T00:00:00Z" })).toBe(false);
    expect(looksLikeSameBid(here, { rfp_name: "Claims Coding and Billing", issuer_name: "Commonwealth of Virginia", submission_deadline: null })).toBe(true);
    expect(looksLikeSameBid(here, { rfp_name: "Claims Coding Services", issuer_name: "Harbor County", submission_deadline: "2026-10-01T00:00:00Z" })).toBe(false);
  });

  it("doesn't tie two collections bids together on the words every collections bid uses", () => {
    const here = { rfp_name: "Tertiary Debt Collection Services for Student Accounts", issuer_name: "City University of New York", submission_deadline: "2026-10-20T00:00:00Z" };
    expect(looksLikeSameBid(here, { rfp_name: "SUNY - Tertiary Debt Collection Services", issuer_name: "State University of New York", submission_deadline: "2026-12-01T00:00:00Z" })).toBe(false);
    expect(looksLikeSameBid(here, { rfp_name: "NYC Department of Finance - Tertiary Debt Collection Services", issuer_name: "New York City Department of Finance", submission_deadline: null })).toBe(false);
    expect(looksLikeSameBid(here, { rfp_name: "CUNY Student Accounts Tertiary Collections", issuer_name: "City University of New York", submission_deadline: null })).toBe(true);
  });

  it("asks one question per RFP, the likeliest record first, and gives it a due date near the top of Today", async () => {
    const db = openDb(":memory:");
    const mine = startedHere(db);
    const crm = fakeCrm([
      { ...TYPED_IN_CRM, "Record Id": "700400", "RFP Name": "Mountain State - Claims Coding Services", "Due Date": "" },
      TYPED_IN_CRM,
    ]);
    await runCrmSync(db, crm.adapter, "connor");
    // Both look alike and both are held, but only the likelier one is asked about.
    expect(openMatchSuggestions(db)).toEqual([expect.objectContaining({ zoho_record_id: "700216" })]);
    const act = openActs(db, teamViewer(), new Date("2026-09-30T12:00:00Z")).find((a) => a.kind === "crm_match")!;
    expect(act).toMatchObject({ priority: "package_blocker" });
    expect(act.dueAt).not.toBeNull();
    expect(act.group).not.toBe("anytime");
    // "Different" brings up the next one.
    decideMatch(db, { zoho_record_id: "700216", rfp_id: mine.rfp_id, same: false, actor_id: "nikki.parker" });
    expect(openMatchSuggestions(db)).toEqual([expect.objectContaining({ zoho_record_id: "700400" })]);
  });

  it("spells out a state code and accepts a buyer named in common words when the name and date agree too", () => {
    const crm = { rfp_name: "Claims Coding, Billing and Collection Services", issuer_name: "West Virginia Department of Health Facilities", submission_deadline: "2026-10-08T15:30:00Z" };
    expect(looksLikeSameBid({ rfp_name: "Claims Coding and Collection", issuer_name: "WV Department of Health Facilities", submission_deadline: null }, crm)).toBe(true);
    const plain = { rfp_name: "Inpatient Claims Coding and Billing Services", issuer_name: "Department of Health Facilities", submission_deadline: "2026-10-02T03:59:00Z" };
    expect(looksLikeSameBid(plain, crm)).toBe(true);
    // Common words alone, without a like name and a close date, are not enough.
    expect(looksLikeSameBid({ ...plain, rfp_name: "Janitorial Services" }, crm)).toBe(false);
    expect(looksLikeSameBid({ ...plain, submission_deadline: "2026-12-01T00:00:00Z" }, crm)).toBe(false);
    // "IN" and "OR" in ordinary words stay words.
    expect(looksLikeSameBid({ rfp_name: "Claims Coding", issuer_name: "Office in the City", submission_deadline: null }, { rfp_name: "Claims Coding", issuer_name: "Indiana City", submission_deadline: null })).toBe(false);
  });

  it("holds a CRM record back instead of adding a copy, asks once in Today, and ties them together on yes", async () => {
    const db = openDb(":memory:");
    db.insert(people).values({ name: "Jo Writer" }).run();
    const mine = startedHere(db);
    const crm = fakeCrm([TYPED_IN_CRM, OTHER_BID]);

    const first = await runCrmSync(db, crm.adapter, "connor");
    // The other buyer's bid comes in; the look-alike waits.
    expect(first.created).toBe(1);
    expect(rfpCount(db)).toBe(2);
    expect(openMatchSuggestions(db)).toEqual([expect.objectContaining({ zoho_record_id: "700216", rfp_id: mine.rfp_id, copy_rfp_id: null })]);
    const act = openActs(db, teamViewer()).find((a) => a.kind === "crm_match");
    expect(act).toMatchObject({ id: "crm_match:700216", rfpId: mine.rfp_id, formKind: "crm_match" });

    // The timer doesn't ask again.
    await autoCrmSync(db, crm.adapter, { write: false });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "crm.match_suggested")).all()).toHaveLength(1);

    expect(decideMatch(db, { zoho_record_id: "700216", rfp_id: mine.rfp_id, same: true, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(openMatchSuggestions(db)).toEqual([]);
    await runCrmSync(db, crm.adapter, "connor");
    expect(rfpCount(db)).toBe(2);
    const linked = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, mine.rfp_id)).get()!;
    // The app's work keeps its name and date; the CRM fills what was blank: the writer.
    expect(linked).toMatchObject({ zoho_rfp_record_id: "700216", rfp_name: mine.rfp_name, submission_deadline: "2026-10-02T03:59:00.000Z" });
    expect(linked.proposal_writer_ids).toHaveLength(1);

    // Write-back holds the CRM's extended date for a person instead of writing the old one over it.
    const plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    const row = plan.rows.find((r) => r.record_id === "700216")!;
    expect(row.changes.map((c) => c.label)).not.toContain("Due Date");
    expect(row.held).toEqual([expect.objectContaining({ label: "Due Date", reason: expect.stringMatching(/had its own date/) })]);

    // Once a person sets the date here, the app's value is newer and goes as usual.
    db.update(rfp_opportunities).set({ submission_deadline: "2026-10-15T15:30:00.000Z" }).where(eq(rfp_opportunities.rfp_id, mine.rfp_id)).run();
    const later = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows).rows.find((r) => r.record_id === "700216")!;
    expect(later.changes.map((c) => c.label)).toContain("Due Date");
    await applyCrmWriteBack(db, crm.adapter, { rows: [later], counts: { records: 1, fields: later.changes.length, held: 0, waiting: 0 }, owned_on: false }, "connor");
    expect(crm.sent).toEqual([expect.objectContaining({ id: "700216" })]);
  });

  it("lets the record in as its own RFP on no, and never asks about that pair again", async () => {
    const db = openDb(":memory:");
    const mine = startedHere(db);
    const crm = fakeCrm([TYPED_IN_CRM]);
    await runCrmSync(db, crm.adapter, "connor");
    expect(rfpCount(db)).toBe(1);
    expect(decideMatch(db, { zoho_record_id: "700216", rfp_id: mine.rfp_id, same: false, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    await runCrmSync(db, crm.adapter, "connor");
    expect(rfpCount(db)).toBe(2);
    expect(openMatchSuggestions(db)).toEqual([]);
    expect(decideMatch(db, { zoho_record_id: "700216", rfp_id: mine.rfp_id, same: true, actor_id: "nikki.parker" }).ok).toBe(false);
  });

  it("asks about a copy an earlier sync already added, and closes it as a duplicate on yes", async () => {
    const db = openDb(":memory:");
    db.insert(people).values({ name: "Jo Writer" }).run();
    const crm = fakeCrm([TYPED_IN_CRM]);
    // The CRM's record came in before anyone started the RFP here, so the sync added it.
    await runCrmSync(db, crm.adapter, "connor");
    const copy = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.zoho_rfp_record_id, "700216")).get()!;
    const mine = startedHere(db);

    await runCrmSync(db, crm.adapter, "connor");
    expect(openMatchSuggestions(db)).toEqual([expect.objectContaining({ rfp_id: mine.rfp_id, copy_rfp_id: copy.rfp_id })]);

    const r = decideMatch(db, { zoho_record_id: "700216", rfp_id: mine.rfp_id, same: true, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/closed as a duplicate/) });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, copy.rfp_id)).get()).toMatchObject({ lifecycle_state: "cancelled_closed", zoho_rfp_record_id: null });
    const kept = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, mine.rfp_id)).get()!;
    expect(kept).toMatchObject({ zoho_rfp_record_id: "700216", submission_deadline: "2026-10-02T03:59:00.000Z" });
    expect(kept.proposal_writer_ids).toHaveLength(1);
    const link = db.select().from(workflow_events).where(eq(workflow_events.event_type, "crm.record_linked")).get();
    expect(link?.metadata).toMatchObject({ zoho_record_id: "700216", disagreed: { Due_Date: "2026-10-02T03:59:00.000Z" } });
    const plan = planCrmWriteBack(db, (await crm.adapter.readRfps()).rows);
    expect(plan.rows[0].held).toEqual([expect.objectContaining({ label: "Due Date" })]);
  });
});
