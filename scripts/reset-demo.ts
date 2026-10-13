/**
 * `npx tsx scripts/reset-demo.ts [--empty]`
 *
 * Rehearsal tool, not part of the app. Puts the demo database back to the
 * start of the plan §4 script: the three demo RFPs are removed with everything
 * derived from them, then reloaded from Nikki's files (text extracted, nothing
 * attested, nothing decided), and the intake queue is re-seeded with the
 * Saskatchewan notice already converted to the reloaded RFP.
 *
 * `--empty` skips the reload so the demo can start with "Load demo packages"
 * in Settings.
 *
 * Kept: content_items, people, domain_owners, facts_registry, settings,
 * verification_ledger, and every `ai_runs` row (the spend ledger and the
 * business case's measured tokens). Approved content with no ledger row is
 * demoted to review_needed (A7), and folders under data/intake and
 * data/packages that no row points at are removed (A21). AGENTS.md rule 7 (append-only events) is a
 * rule for the app; this script deletes demo rows on purpose and says so.
 */
process.loadEnvFile?.(".env");
import fs from "node:fs";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { declaredChange, noteDemoRemoval } from "@/lib/domain/event-chain";
import { recordEvent } from "@/lib/domain/events";
import { intake_events, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { loadDemoPackage, type DemoPackageName } from "@/lib/ingest/demo-load";
import { seedIntakeQueue } from "@/lib/intake/seed";
import { demoteUnledgeredTrust } from "@/lib/retrieve/trust";

const DEMO_NAMES = ["saskatchewan", "unity", "denver"] as const satisfies readonly DemoPackageName[];
const DEMO_RFP_NAMES = [
  "Saskatchewan Government Insurance RFP 26-26 Collections Services",
  "Unity Health Primary & Secondary Bad Debt RFP",
  "Denver Health RFP No. 1190 AR Outsourcing",
];

/** Every table with an rfp_id column except rfp_opportunities itself and ai_runs (kept). */
const RFP_TABLES = [
  "answer_outcome_marks", "bid_decisions", "debriefs", "document_chunks", "draft_gate_exempt", "document_passages", "document_reads", "document_imports", "extracted_fields", "jobs", "outcome_records", "package_items", "portal_checklists",
  "pre_decision_work_authorizations", "project_milestones", "required_artifacts", "requirement_confirmations", "requirement_gates", "requirement_reads", "requirements",
  "response_items", "retrieval_snapshots", "review_requests", "sme_questions", "submission_authorizations", "submission_receipts",
  "support_tier_assignments", "tasks", "triage_decision_packages", "workflow_events",
];

/** Package files live under data/packages regardless of DATABASE_PATH, so a run against a copied db must leave them alone. */
const LIVE_DB = !process.env.DATABASE_PATH || path.resolve(process.env.DATABASE_PATH) === path.resolve("./data/rfp.sqlite");

function wipe(db: Db, rfpIds: string[]): void {
  if (rfpIds.length === 0) return;
  const list = sql.join(rfpIds.map((id) => sql`${id}`), sql`, `);
  // Every table that references these rows is wiped below, in no particular order.
  db.run(sql`pragma foreign_keys = off`);
  db.run(sql`delete from source_references where source_object_type = 'package_item' and source_object_id in (select package_item_id from package_items where rfp_id in (${list}))`);
  db.run(sql`delete from source_references where captured_by = 'draft.draftResponse' and source_reference_id in (select value from response_items, json_each(response_items.source_reference_ids) where response_items.rfp_id in (${list}))`);
  // An upload's proposed changes hang off the upload, which is the row with the rfp_id.
  db.run(sql`delete from document_import_changes where document_import_id in (select document_import_id from document_imports where rfp_id in (${list}))`);
  // G-10a: events go only through the guard, and what goes is listed so the chain still verifies.
  noteDemoRemoval(db, sql`rfp_id in (${list})`);
  declaredChange(db, "demo_reset", () => {
    for (const table of RFP_TABLES) db.run(sql`delete from ${sql.identifier(table)} where rfp_id in (${list})`);
  });
  // intake_events.converted_rfp_id points at these rows (the Saskatchewan notice is linked below).
  db.update(intake_events).set({ converted_rfp_id: null }).where(inArray(intake_events.converted_rfp_id, rfpIds)).run();
  db.delete(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, rfpIds)).run();
  db.run(sql`pragma foreign_keys = on`);
  if (LIVE_DB)
    for (const id of rfpIds) for (const dir of ["packages", "exports", "uploads"]) fs.rmSync(path.join("data", dir, id), { recursive: true, force: true });
  else console.log("[reset] DATABASE_PATH is not the live db: package files on disk were left alone");
}

/** Earlier resets and deleted intake events leave folders behind (A21). Live db only, like wipe(). */
function removeOrphanFolders(db: Db): void {
  if (!LIVE_DB) return;
  const referenced = {
    intake: new Set(db.select({ id: intake_events.intake_event_id }).from(intake_events).all().map((r) => r.id)),
    packages: new Set(db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).all().map((r) => r.id)),
  };
  for (const [dir, ids] of Object.entries(referenced)) {
    const root = path.join("data", dir);
    if (!fs.existsSync(root)) continue;
    const orphans = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !ids.has(d.name));
    for (const d of orphans) fs.rmSync(path.join(root, d.name), { recursive: true, force: true });
    console.log(`[reset] removed ${orphans.length} orphaned folders under data/${dir}`);
  }
}

async function main() {
  const empty = process.argv.includes("--empty");
  const db = openDb();

  const demoRfps = db.select().from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_name, DEMO_RFP_NAMES)).all();
  console.log(`[reset] removing ${demoRfps.length} demo RFPs and everything derived from them`);
  wipe(db, demoRfps.map((r) => r.rfp_id));

  const demoIntake = db.select().from(intake_events).where(eq(intake_events.source_name, "Demo data")).all();
  const intakeIds = demoIntake.map((r) => r.intake_event_id);
  if (intakeIds.length > 0) {
    noteDemoRemoval(db, sql`intake_event_id in (${sql.join(intakeIds.map((id) => sql`${id}`), sql`, `)})`);
    declaredChange(db, "demo_reset", () => db.delete(workflow_events).where(inArray(workflow_events.intake_event_id, intakeIds)).run());
    db.delete(intake_events).where(inArray(intake_events.intake_event_id, intakeIds)).run();
  }
  console.log(`[reset] removed ${intakeIds.length} seeded intake events`);

  const demoted = demoteUnledgeredTrust(db);
  console.log(`[reset] ${demoted.length} approved content items had no ledger row: moved to review needed`);

  const seeded = seedIntakeQueue(db, { actor_id: "demo.reset" });
  console.log(`[reset] intake queue seeded: ${seeded.length} events`);
  removeOrphanFolders(db);

  if (empty) {
    console.log("[reset] --empty: no packages loaded. Use Settings > Load demo packages during the demo.");
    return;
  }

  for (const name of DEMO_NAMES) {
    const t0 = Date.now();
    const result = await loadDemoPackage(db, name, { correlation_id: `demo-reset-${Date.now()}`, actor_id: "demo.reset" });
    console.log(`[reset] loaded ${name}: ${result.package_item_ids.length} files in ${((Date.now() - t0) / 1000).toFixed(1)} s (${result.rfp_id})`);
  }

  // The Saskatchewan notice in the queue is the one that became the demo RFP.
  const sask = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_name, DEMO_RFP_NAMES[0])).get();
  const notice = seeded.find((r) => r.subject_line?.startsWith("RFP 26-26"));
  if (sask && notice) {
    const now = new Date().toISOString();
    db.update(intake_events)
      .set({
        state: "converted_to_rfp",
        classification: "potential_fit",
        recommended_action: "download_package",
        recommended_line_of_business: sask.line_of_business,
        review_outcome: "converted_to_rfp_opportunity",
        reviewed_by: "nikki.parker",
        reviewed_at: now,
        converted_rfp_id: sask.rfp_id,
        updated_at: now,
      })
      .where(eq(intake_events.intake_event_id, notice.intake_event_id))
      .run();
    db.update(rfp_opportunities).set({ intake_event_id: notice.intake_event_id }).where(eq(rfp_opportunities.rfp_id, sask.rfp_id)).run();
    recordEvent(db, {
      correlation_id: `intake-${notice.intake_event_id}`,
      intake_event_id: notice.intake_event_id,
      rfp_id: sask.rfp_id,
      event_type: "intake_event.converted",
      previous_state: "received",
      new_state: "converted_to_rfp",
      actor_type: "user",
      actor_id: "nikki.parker",
      reason: `Converted to ${sask.rfp_name}.`,
      related_object_type: "rfp_opportunity",
      related_object_id: sask.rfp_id,
      metadata: { demo_reset: true },
    });
    console.log(`[reset] Saskatchewan notice linked to RFP ${sask.rfp_id}`);
  }

  const rows = db.select({ name: rfp_opportunities.rfp_name, state: rfp_opportunities.lifecycle_state, pkg: rfp_opportunities.package_completeness_state }).from(rfp_opportunities).all();
  for (const r of rows) console.log(`  - ${r.state.padEnd(20)} ${r.pkg.padEnd(18)} ${r.name}`);
  console.log("[reset] done. Restart nothing: the dev server reads the same file.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
