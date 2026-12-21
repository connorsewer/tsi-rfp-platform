import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
import { contextInput, runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { actWay } from "@/lib/ask/acts";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { PACKAGE_REVERSERS } from "./package-undo";

// Files and checks, the bid decision and the status line's stopped step, defined once.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const ASK: Principal = { person_id: "p-joana", actor_id: "joana.neal", role: "writer", via: "ask", correlation_id: "ask.joana.t1" };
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
    // Each goes on Ask's always-human card, every word of it the person's.
    for (const n of ["package_attest", "stage_checks_confirm", "bid_decision_record", "bid_decision_revise", "pre_decision_authorize"] as const) expect(way(n), n).toBe("confirm");
  });
});

describe("Files and checks", () => {
  it("names a missing item by the reader's words or the page's fixed line, and two items behind one line are one", async () => {
    const { db, rfp_id } = setup();
    files(db, rfp_id, ["Pricing form", "Signed bond"]);
    expect(await preview(db, "package_missing_handle", { rfp_id, item: "No pricing form came with the RFP." })).toMatchObject({ says: "Mark No pricing form came with the RFP. handled" });
    expect(await preview(db, "package_missing_handle", { rfp_id, item: "signed  BOND" })).toMatchObject({ says: 'Mark "Signed bond" handled', from: "buyer_file" });
    const two = setup();
    files(two.db, two.rfp_id);
    expect(await preview(two.db, "package_missing_handle", { rfp_id: two.rfp_id, item: "No pricing form came with the RFP." })).toMatchObject({ says: "Mark No pricing form came with the RFP. handled" });
    expect(await run(two.db, "package_missing_handle", { rfp_id: two.rfp_id, item: "Price sheet", note: "Asked the buyer." })).toMatchObject({ ok: true });
    expect(await preview(two.db, "package_missing_handle", { rfp_id: two.rfp_id, item: "Pricing form" })).toMatchObject({ ok: false, message: "That item is already handled." });
    // Its pair puts a handled item back, and refuses one still on the list.
    expect(await preview(two.db, "package_missing_reopen", { rfp_id: two.rfp_id, item: "Pricing form" })).toMatchObject({ says: "Put No pricing form came with the RFP. back on the Suspected missing list" });
    expect(await preview(db, "package_missing_reopen", { rfp_id, item: "Signed bond" })).toMatchObject({ ok: false, message: "That item is still on the Suspected missing list." });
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

  // D-283: Keep without reading is set only as a file is added; a file corrected out of it is read then.
  it("never makes a file kept without reading, and reads one corrected out of it", async () => {
    const { db, rfp_id } = setup();
    files(db, rfp_id);
    expect(await preview(db, "package_file_correct", { rfp_id, package_item_id: "pi-1", document_type: "keep_unread" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await run(db, "package_file_correct", { rfp_id, package_item_id: "pi-1", document_type: "keep_unread" })).toMatchObject({ ok: false });
    expect((def("package_file_correct").input as unknown as { shape: Record<string, { description?: string }> }).shape.document_type.description).not.toContain("keep_unread");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kept-"));
    const storage_reference = path.join(dir, "BAA.txt");
    fs.writeFileSync(storage_reference, "Business associate agreement.\nThe vendor protects health information.");
    db.insert(S.package_items)
      .values({ package_item_id: "pi-kept", rfp_id, source_type: "manual_upload", original_filename: "BAA.txt", normalized_display_name: "BAA.txt", mime_type: "text/plain", captured_by: "nikki.parker", document_type: "keep_unread", version_status: "reference", storage_reference })
      .run();
    const said = await run(db, "package_file_correct", { rfp_id, package_item_id: "pi-kept", document_type: "contract" });
    expect(said).toMatchObject({ ok: true });
    expect((said as { message: string }).message).toContain("Signet read it.");
    const kept = db.select().from(S.package_items).where(eq(S.package_items.package_item_id, "pi-kept")).get()!;
    expect(kept).toMatchObject({ document_type: "contract" });
    expect(kept.text_extracted_at).not.toBeNull();
    expect(db.select().from(S.document_chunks).where(eq(S.document_chunks.package_item_id, "pi-kept")).all().length).toBeGreaterThan(0);

    // Read since, it can't go back to kept without reading.
    const e = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "package_item.corrected")).all().find((x) => x.related_object_id === "pi-kept")!;
    expect(PACKAGE_REVERSERS["package_item.corrected"](db, e, { principal: ASK, undoes_turn: "t1" })).toEqual({ ok: false, why: "Signet has read “BAA.txt” since, so it cannot go back to kept without reading." });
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
    expect(await preview(db, "package_inventory", { rfp_id })).toMatchObject({ ok: false, message: "Nothing was started: the inventory is already running. Its result shows on the RFP when it is back." });
  });

  it("refuses an addendum that is not in the files", async () => {
    const { db, rfp_id } = setup();
    files(db, rfp_id);
    expect(await preview(db, "addendum_check", { rfp_id, package_item_id: "nope", apply_dates: [], send_back: [], add: [], reopen: [] })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("records the Triage attestation from the button, as the person pressing", async () => {
    const { db, rfp_id } = setup();
    const r = await run(db, "package_attest", { rfp_id, portal_name: "Bonfire", portal_url: null, downloadable_files_checked: true, known_gaps: [], access_blockers: [], note: "", submission_method: null }, BUTTON);
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("Triage checks recorded.") });
    expect(db.select().from(S.portal_checklists).get()).toMatchObject({ attested_by: "joana.neal", portal_name: "Bonfire" });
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
    const job = db.insert(S.jobs).values({ kind: "inventory", rfp_id, correlation_id: "c", status: "failed", error: "The file could not be read.", finished_at: new Date().toISOString() }).returning().get();
    expect(await preview(db, "chain_step_retry", { rfp_id })).toMatchObject({ says: "Run the inventory again", shows: { stopped: "The file could not be read." } });
    expect(await preview(db, "chain_step_dismiss", { rfp_id })).toMatchObject({ says: "Take the inventory off the status line", shows: { stopped: "The file could not be read." } });
    expect(await preview(db, "chain_step_dismiss", { rfp_id, job_id: "another" })).toMatchObject({ ok: false });
    expect(await run(db, "chain_step_dismiss", { rfp_id, job_id: job.job_id }, BUTTON)).toMatchObject({ ok: true });
    expect(await preview(db, "chain_step_retry", { rfp_id })).toMatchObject({ ok: false });
  });
});

describe("a stage's check on Ask's always-human card (WO-ask step 3)", () => {
  /** An RFP in drafting whose checklist has the Triage checks and Q&A on the record, by Nikki. */
  function checked(methods: string[] = []) {
    const s = setup("drafting");
    s.db.update(S.rfp_opportunities).set({ submission_method: methods as (typeof S.rfp_opportunities.$inferInsert)["submission_method"] }).run();
    s.db.insert(S.portal_checklists).values({ rfp_id: s.rfp_id, portal_name: "Bonfire", downloadable_files_checked: true, q_and_a_checked: true, attested_by: "nikki.parker", attested_at: "2026-09-01T00:00:00.000Z" }).run();
    return s;
  }
  const check = (rfp_id: string, stage: string, key: string) => ({ rfp_id, stage, key });

  it("names the check by its label and refuses a key that is not the stage's, one on the record, or one that does not apply", async () => {
    const { db, rfp_id } = checked();
    expect(Object.keys((contextInput(def("stage_checks_confirm")) as unknown as { shape: object }).shape)).toEqual(["rfp_id", "stage", "key"]);
    expect(await preview(db, "stage_checks_confirm", check(rfp_id, "review", "addenda_checked"))).toMatchObject({
      says: 'Confirm the Review check "Addenda reviewed" on WR Berkley RFP, under your name',
      versions: { [`stage_checks:${rfp_id}`]: expect.any(String) },
    });
    expect(await preview(db, "stage_checks_confirm", check(rfp_id, "review", "q_and_a_checked"))).toMatchObject({ ok: false, message: "Q&A reviewed is already on the record, confirmed by Nikki Parker." });
    expect(await preview(db, "stage_checks_confirm", check(rfp_id, "review", "upload_sections_checked"))).toMatchObject({ ok: false, message: "That check is one of the Draft checks, not the Review ones." });
    expect(await preview(db, "stage_checks_confirm", check(rfp_id, "draft", "portal_named"))).toMatchObject({ ok: false, message: "The Triage checks are recorded with the attestation on Triage › Files and checks." });
    expect(await preview(db, "stage_checks_confirm", check(rfp_id, "submit", "pricing_checked"))).toMatchObject({ ok: false, message: expect.stringMatching(/^There is no Submit check by that key\. Its checks are submission_instructions_checked \(Submission instructions reviewed\), package_complete/) });
    const email = checked(["email"]);
    expect(await preview(email.db, "stage_checks_confirm", check(email.rfp_id, "review", "character_limits_checked"))).toMatchObject({ ok: false, message: "Character limits checked does not apply: this RFP is not submitted through a portal." });
  });

  it("records the check with the person's own note, or none, as theirs via Ask, and refuses a card's fixed field", async () => {
    const { db, rfp_id } = checked();
    expect(await mintCard(db, def("stage_checks_confirm"), ASK, { ...check(rfp_id, "review", "addenda_checked"), note: "None posted." })).toMatchObject({ ok: false, message: expect.stringMatching(/^note is the person's to fill on the card/) });
    const addenda = await mintCard(db, def("stage_checks_confirm"), ASK, check(rfp_id, "review", "addenda_checked"));
    const limits = await mintCard(db, def("stage_checks_confirm"), ASK, check(rfp_id, "review", "character_limits_checked"));
    if (!addenda.ok || !limits.ok) throw new Error("No card.");
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, addenda.card_id)).get()!.action_input).toEqual(check(rfp_id, "review", "addenda_checked"));
    expect((await cardViews(db, ASK, [ASK.correlation_id]))[addenda.card_id].person).toEqual([{ name: "note", label: "What you found", kind: "line", required: false, reasons: [], options: [], suggested: null, agrees: [], when: null }]);

    const attested = () => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "portal_checklist.attested")).orderBy(S.workflow_events.sequence).all();
    expect(await press(db, BUTTON, { card_id: addenda.card_id, decision: "accepted", edits: { note: "x", key: "hidden_tabs_or_sections_checked" } })).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    expect(attested()).toEqual([]);
    expect(await press(db, BUTTON, { card_id: addenda.card_id, decision: "accepted", edits: { note: "No addenda posted yet." } })).toMatchObject({ ok: true, message: "Addenda reviewed recorded." });
    expect(attested()[0]).toMatchObject({ actor_id: "joana.neal", metadata: { stage: "review", confirmed: ["addenda_checked"], notes: { addenda_checked: "No addenda posted yet." }, via: "ask", turn_id: ASK.correlation_id, rationale_from: "typed" } });
    expect(await preview(db, "stage_checks_confirm", check(rfp_id, "review", "addenda_checked"))).toMatchObject({ ok: false, message: "Addenda reviewed is already on the record, confirmed by Joana Neal." });
    // The note is optional: a press without one records the check alone, with no reason to say where it came from.
    expect(await press(db, BUTTON, { card_id: limits.card_id, decision: "accepted" })).toMatchObject({ ok: true, message: "Character limits checked recorded." });
    expect(attested()[1].metadata).toMatchObject({ confirmed: ["character_limits_checked"], notes: {}, via: "ask" });
    expect(attested()[1].metadata).not.toHaveProperty("rationale_from");
  });
});

describe("the Triage attestation on Ask's always-human card (WO-ask step 3, 2b)", () => {
  /** Joana at her own card: the press route gives each press its own correlation id. */
  const maker: Principal = { ...ASK, via: "button", correlation_id: "press-1" };
  const attest = def("package_attest");
  const minted = async (db: Db, rfp_id: string) => {
    const r = await mintCard(db, attest, ASK, { rfp_id });
    if (!r.ok) throw new Error(r.message);
    return r.card_id;
  };
  const checklists = (db: Db) => db.select().from(S.portal_checklists).all();

  it("is drawn from the RFP alone once it has files, first or again, with the method the files name only suggested", async () => {
    const { db, rfp_id } = setup();
    expect(await preview(db, "package_attest", { rfp_id })).toMatchObject({ ok: false, code: "invalid_input", message: "Add the RFP's files first, then confirm the Triage checks on Files and checks." });
    files(db, rfp_id);
    const drawn = await preview(db, "package_attest", { rfp_id });
    expect(drawn).toMatchObject({ says: "Record the Triage checks on WR Berkley RFP under your name", offers: { submission_method: { suggested: null } } });
    expect(Object.keys("versions" in drawn ? drawn.versions : {}).sort()).toEqual([`package_items:${rfp_id}`, `portal_checklists:${rfp_id}`, `submission_method:${rfp_id}`]);
    // The files say email: the page states it and asks no portal, and the person may change it.
    db.update(S.rfp_opportunities).set({ submission_method: ["email"] }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    expect(await preview(db, "package_attest", { rfp_id })).toMatchObject({ offers: { submission_method: { suggested: "email" }, portal_name: { asked: false }, portal_url: { asked: false } } });
    await run(db, "package_attest", { rfp_id, portal_name: null, portal_url: null, downloadable_files_checked: true, known_gaps: [], access_blockers: [], note: "", submission_method: null }, BUTTON);
    expect(await preview(db, "package_attest", { rfp_id })).toMatchObject({ says: "Record the Triage checks on WR Berkley RFP again, beside the earlier record, under your name" });
  });

  it("is made with every field empty, the page's own fields and words, and refuses one Ask fills in", async () => {
    const { db, rfp_id } = setup();
    files(db, rfp_id);
    for (const held of [{ portal_name: "Bonfire" }, { downloadable_files_checked: true }, { submission_method: "portal" }]) {
      expect(await mintCard(db, attest, ASK, { rfp_id, ...held })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/is the person's to fill on the card/) });
    }
    const id = await minted(db, rfp_id);
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()?.action_input).toEqual({ rfp_id });
    const view = (await cardViews(db, ASK, [ASK.correlation_id]))[id];
    expect(view.person?.map((f) => [f.name, f.label, f.kind, f.required, f.suggested])).toEqual([
      ["submission_method", "How it is submitted", "choice", false, null],
      ["portal_name", "Portal name", "line", false, null],
      ["portal_url", "Portal link", "line", false, null],
      ["downloadable_files_checked", "Downloadable files reviewed", "check", false, null],
      ["note", "What you found", "line", false, null],
      ["known_gaps", "Known gaps, one per line", "lines", false, null],
      ["access_blockers", "Access blockers, one per line", "lines", false, null],
    ]);
    expect(view.person?.[0].options.map((o) => o.label)).toEqual(["Email", "Portal", "Hard copy", "USB", "Mixed"]);
  });

  it("records the person's attestation as theirs via Ask, and refuses a method the form does not offer", async () => {
    const { db, rfp_id } = setup();
    files(db, rfp_id);
    const id = await minted(db, rfp_id);
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { submission_method: "fax" } })).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    expect(checklists(db)).toEqual([]);
    const edits = { portal_name: "Bonfire", portal_url: "https://wrb.bonfirehub.com", downloadable_files_checked: true, note: "Twelve files, all here.", known_gaps: ["Price sheet"], access_blockers: [] };
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits })).toMatchObject({ ok: true, message: expect.stringContaining("Triage checks recorded.") });
    expect(checklists(db)).toEqual([expect.objectContaining({ attested_by: "joana.neal", portal_name: "Bonfire", portal_url: "https://wrb.bonfirehub.com", downloadable_files_checked: true, known_gaps: ["Price sheet"] })]);
    const attested = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "portal_checklist.attested")).get()!;
    expect(attested).toMatchObject({ actor_id: "joana.neal", metadata: expect.objectContaining({ via: "ask", turn_id: ASK.correlation_id, rationale_from: "typed" }) });
  });

  it("sends no portal where the page asks none, and keeps the RFP's method when the person picks none", async () => {
    const { db, rfp_id } = setup();
    files(db, rfp_id);
    db.update(S.rfp_opportunities).set({ submission_method: ["email"] }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    const id = await minted(db, rfp_id);
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { portal_name: "Bonfire", downloadable_files_checked: true } })).toMatchObject({ ok: true });
    expect(checklists(db)).toEqual([expect.objectContaining({ portal_name: null, portal_url: null, downloadable_files_checked: true })]);
    expect(db.select().from(S.rfp_opportunities).get()?.submission_method).toEqual(["email"]);
  });
});
