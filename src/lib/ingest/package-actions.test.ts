import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { actWay } from "@/lib/ask/acts";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";

// WO-ask step 2, slice C: Files and checks, the bid decision and the status line's stopped step, defined once.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const ASK: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.t1" };
const BUTTON: Principal = { ...ASK, via: "button", correlation_id: "b-1" };
type Name = keyof typeof REGISTRY;
const def = (name: Name) => REGISTRY[name] as unknown as ActionDef;
const preview = (db: Db, name: Name, input: Record<string, unknown>) => def(name).preview!(input, { db, principal: ASK });
const run = (db: Db, name: Name, input: Record<string, unknown>, who: Principal = ASK) => runAction(def(name), who, input, { db });

function setup(state = "triage_pending") {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: state as typeof S.rfp_opportunities.$inferInsert.lifecycle_state, opportunity_owner_id: "nikki.parker", rfp_lead_id: "nikki.parker" })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id };
}

function files(db: Db, rfp_id: string, missing: string[] = ["Pricing form", "Price sheet", "Signed bond"]) {
  db.insert(S.package_items)
    .values({ package_item_id: "pi-1", rfp_id, source_type: "portal_download", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", document_type: "solicitation", version_status: "current", storage_reference: "x" })
    .run();
  recordEvent(db, { rfp_id, event_type: "package.inventory_recorded", actor_type: "system", actor_id: "ingest.inventory", correlation_id: "inv", metadata: { suspected_missing: missing } });
}

describe("how slice C's acts reach Ask", () => {
  it("runs the edits Undo reverses, cards the runs and the multi-part writes, and gives no tool to a person's word", () => {
    const way = (n: Name) => actWay(def(n));
    for (const n of ["package_set_method", "package_missing_handle", "package_missing_reopen", "package_file_correct"] as const) expect(way(n), n).toBe("runs");
    for (const n of ["package_inventory", "addendum_check", "decision_package_run", "tier_recommend", "chain_step_retry", "chain_step_dismiss"] as const) expect(way(n), n).toBe("card");
    for (const n of ["package_attest", "stage_checks_confirm", "bid_decision_record", "bid_decision_revise", "pre_decision_authorize"] as const) expect(way(n), n).toBeNull();
  });
});

describe("Files and checks", () => {
  it("names a missing item by the reader's words or the page's fixed line, and refuses a line two items share", async () => {
    const { db, rfp_id } = setup();
    files(db, rfp_id, ["Pricing form", "Signed bond"]);
    expect(await preview(db, "package_missing_handle", { rfp_id, item: "No pricing form came with the RFP." })).toMatchObject({ says: "Mark No pricing form came with the RFP. handled" });
    expect(await preview(db, "package_missing_handle", { rfp_id, item: "signed  BOND" })).toMatchObject({ says: 'Mark "Signed bond" handled', from: "buyer_file" });
    const two = setup();
    files(two.db, two.rfp_id);
    expect(await preview(two.db, "package_missing_handle", { rfp_id: two.rfp_id, item: "No pricing form came with the RFP." })).toMatchObject({ ok: false, message: expect.stringContaining("More than one item") });
    expect(await run(two.db, "package_missing_handle", { rfp_id: two.rfp_id, item: "Price sheet", note: "Asked the buyer." })).toMatchObject({ ok: true });
    expect(await preview(two.db, "package_missing_handle", { rfp_id: two.rfp_id, item: "Price sheet" })).toMatchObject({ ok: false, message: "That item is already handled." });
  });

  it("corrects only what the input names, and says each change", async () => {
    const { db, rfp_id } = setup();
    files(db, rfp_id);
    expect(await preview(db, "package_file_correct", { rfp_id, package_item_id: "pi-1", required_for_response: true })).toMatchObject({ says: 'Correct "RFP.pdf": Required to yes' });
    expect(await preview(db, "package_file_correct", { rfp_id, package_item_id: "pi-1", document_type: "brochure" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await preview(db, "package_file_correct", { rfp_id, package_item_id: "nope" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await run(db, "package_file_correct", { rfp_id, package_item_id: "pi-1", version_status: "addendum" })).toMatchObject({ ok: true });
    expect(db.select().from(S.package_items).where(eq(S.package_items.package_item_id, "pi-1")).get()).toMatchObject({ version_status: "addendum", document_type: "solicitation", required_for_response: false });
  });

  it("refuses the method it already has", async () => {
    const { db, rfp_id } = setup();
    expect(await run(db, "package_set_method", { rfp_id, method: "portal" })).toMatchObject({ ok: true });
    expect(await preview(db, "package_set_method", { rfp_id, method: "portal" })).toMatchObject({ ok: false, message: "Nothing was changed: how the RFP is submitted already reads that way. Say what should be different." });
  });

  it("puts the files' read on a card only when there are files and no read is running", async () => {
    const { db, rfp_id } = setup();
    expect(await preview(db, "package_inventory", { rfp_id })).toMatchObject({ ok: false, code: "invalid_input" });
    files(db, rfp_id);
    expect(await preview(db, "package_inventory", { rfp_id })).toMatchObject({ says: "Read the RFP's 1 file and type each one" });
    db.insert(S.jobs).values({ kind: "inventory", rfp_id, correlation_id: "c", status: "running", heartbeat_at: new Date().toISOString() }).run();
    expect(await preview(db, "package_inventory", { rfp_id })).toMatchObject({ ok: false, message: "Nothing was started: the inventory is already running. Its result shows on the RFP when it's back." });
  });

  it("refuses an addendum that isn't in the files", async () => {
    const { db, rfp_id } = setup();
    files(db, rfp_id);
    expect(await preview(db, "addendum_check", { rfp_id, package_item_id: "nope", apply_dates: [], send_back: [], add: [], reopen: [] })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("records the Triage attestation from the button, as the person pressing", async () => {
    const { db, rfp_id } = setup();
    const r = await run(db, "package_attest", { rfp_id, portal_name: "Bonfire", portal_url: null, downloadable_files_checked: true, known_gaps: [], access_blockers: [], note: "", submission_method: null }, BUTTON);
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("Triage checks recorded.") });
    expect(db.select().from(S.portal_checklists).get()).toMatchObject({ attested_by: "joanna.neal", portal_name: "Bonfire" });
  });

  it("refuses every act on a closed RFP", async () => {
    const { db, rfp_id } = setup("lost_closed");
    files(db, rfp_id);
    expect(await run(db, "package_missing_handle", { rfp_id, item: "Signed bond" })).toMatchObject({ ok: false, code: "rfp_closed" });
    expect(await run(db, "chain_step_dismiss", { rfp_id })).toMatchObject({ ok: false, code: "rfp_closed" });
  });
});

describe("the bid decision", () => {
  it("puts the decision package and the tier on cards, refused while their run goes", async () => {
    const { db, rfp_id } = setup();
    expect(await preview(db, "decision_package_run", { rfp_id })).toMatchObject({ says: "Write the decision package from the RFP's requirements, gates and library read" });
    db.insert(S.jobs).values({ kind: "tier_recommendation", rfp_id, correlation_id: "c", status: "running", heartbeat_at: new Date().toISOString() }).run();
    expect(await preview(db, "tier_recommend", { rfp_id })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("keeps the revision a super admin's", async () => {
    const { db, rfp_id } = setup("decision_pending");
    const input = { rfp_id, decision: "pursue", decision_source: "standard_owner_decision", rationale: "Fits.", next_action: "Plan it.", conditions: [], decision_package_id: null, override_reason: "", evidence_reference_ids: [], decision_owner_id: "" };
    expect(await run(db, "bid_decision_revise", input, BUTTON)).toMatchObject({ ok: false, code: "not_allowed" });
  });
});

describe("the status line's stopped step", () => {
  it("retries or dismisses only the step stopped on the line", async () => {
    const { db, rfp_id } = setup();
    expect(await preview(db, "chain_step_dismiss", { rfp_id })).toMatchObject({ ok: false, message: "Nothing was changed: no step is stopped on this RFP's status line. The status line shows what is running now." });
    const job = db.insert(S.jobs).values({ kind: "inventory", rfp_id, correlation_id: "c", status: "failed", error: "The file couldn't be read.", finished_at: new Date().toISOString() }).returning().get();
    expect(await preview(db, "chain_step_retry", { rfp_id })).toMatchObject({ says: "Run the inventory again", shows: { stopped: "The file couldn't be read." } });
    expect(await preview(db, "chain_step_dismiss", { rfp_id, job_id: "another" })).toMatchObject({ ok: false });
    expect(await run(db, "chain_step_dismiss", { rfp_id, job_id: job.job_id }, BUTTON)).toMatchObject({ ok: true });
    expect(await preview(db, "chain_step_retry", { rfp_id })).toMatchObject({ ok: false });
  });
});
