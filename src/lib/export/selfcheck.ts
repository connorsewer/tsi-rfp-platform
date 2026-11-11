/**
 * Self-check: `npx tsx src/lib/export/selfcheck.ts`
 *
 * Runs the whole export and submission path on the Saskatchewan RFP: approve two
 * drafts if nothing is approved yet, write the Word document, fill the blanked
 * Appendix E and read every written cell back out of the saved file, print the
 * CRM preview and the submission checklist, then authorize with a condition,
 * record a receipt and record an aligned outcome.
 *
 * No model call and no network. It writes to the database, so run it against a
 * copy (`DATABASE_PATH`) or reset afterwards with `npm run demo:reset`.
 *
 * Env: DATABASE_PATH overrides the sqlite file; RFP_ID overrides the RFP.
 */
import path from "node:path";
import { eq, like } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { package_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { approveResponse } from "@/lib/review/states";
import { exportApprovedDocx } from "./docx";
import { fillQuestionnaire } from "./xlsx-fill";
import { crmCsv, crmPreview } from "./crm";
import { authorizeSubmission, recordOutcome, recordReceipt, submissionChecklist } from "./submission";
import { signOffFinalQa, startFinalQa } from "./final-qa";
import { finalQaStatus } from "@/lib/rfp/final-qa-status";
import { shortPath } from "./paths";
import { isApprovedStatus } from "@/lib/review/approved";

const rule = (title: string) => console.log(`\n${"=".repeat(78)}\n${title}`);
const say = (ok: boolean, text: string) => console.log(`  ${ok ? "ok     " : "refused"} ${text}`);
const ACTOR = "selfcheck";

async function main() {
  const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const rfp = process.env.RFP_ID
    ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, process.env.RFP_ID)).get()
    : db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "Saskatchewan%")).get();
  if (!rfp) throw new Error("No Saskatchewan RFP in this database. Run the ingest and draft self-checks first.");
  console.log(`RFP ${rfp.rfp_name}\n  ${rfp.rfp_id} · ${rfp.lifecycle_state}`);

  rule("Approve two drafts");
  const drafts = db.select().from(response_items).where(eq(response_items.rfp_id, rfp.rfp_id)).all();
  const approved = drafts.filter((d) => isApprovedStatus(d.status));
  if (approved.length > 0) {
    say(true, `${approved.length} answer(s) were already approved; nothing to do.`);
  } else {
    for (const draft of drafts.slice(0, 2)) {
      const result = approveResponse(db, { response_item_id: draft.response_item_id, actor_id: ACTOR, note: "Approved by the export self-check." });
      say(result.ok, result.ok ? `${draft.response_item_id.slice(0, 8)} is approved.` : result.error);
    }
  }

  rule("Word document");
  const docx = await exportApprovedDocx(db, rfp.rfp_id, `${ACTOR}.docx`);
  say(true, shortPath(docx));

  rule("Questionnaire fill");
  const questionnaire = db
    .select()
    .from(package_items)
    .where(like(package_items.original_filename, "RFP-26-26 Appendix E%"))
    .get();
  if (!questionnaire) {
    say(false, "No package item whose filename starts with RFP-26-26 Appendix E. Run the ingest self-check first.");
  } else {
    const fill = await fillQuestionnaire(db, rfp.rfp_id, questionnaire.package_item_id, `${ACTOR}.xlsx`);
    say(true, `${shortPath(fill.path)} (original ${path.basename(questionnaire.storage_reference)} untouched)`);
    console.log(`  ${fill.written.length} cell(s) written, then read back out of the saved file:`);
    for (const cell of fill.written) {
      console.log(`    ${cell.sheet}!${cell.cell}  ${cell.characters} chars  ${cell.source_label ?? "—"}`);
      console.log(`      read back: ${cell.read_back.replace(/\s+/g, " ").slice(0, 120)}…`);
    }
    console.log(`  ${fill.unslotted.length} approved answer(s) with no slot:`);
    for (const u of fill.unslotted) console.log(`    ${u.source_label ?? u.requirement_id.slice(0, 8)} — ${u.reason}`);
  }

  rule("CRM preview");
  const preview = crmPreview(db, rfp.rfp_id);
  console.log(`  ${preview.note}`);
  for (const row of preview.rows) {
    console.log(`    ${row.field.padEnd(9)} ${String(row.app_value).slice(0, 44).padEnd(46)} ${row.crm_module}/${row.crm_field} · ${row.conflict_policy}`);
  }
  say(true, shortPath(crmCsv(db, rfp.rfp_id, `${ACTOR}.crm`)));

  rule("Final QA");
  const qa = finalQaStatus(db, rfp.rfp_id);
  if (qa.state === "ready") {
    const started = startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: ACTOR });
    say(started.ok, started.ok ? "final QA started, RFP is at final_qa" : started.error);
  }
  if (finalQaStatus(db, rfp.rfp_id).state === "in_qa") {
    const signed = signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: ACTOR, note: "Self-check: every approved answer read against the questionnaire." });
    say(signed.ok, signed.ok ? "final QA signed off" : signed.error);
  }
  if (qa.state === "not_ready") say(false, `${qa.reason} The authorization below needs a condition for it.`);

  rule("Submission checklist");
  for (const item of submissionChecklist(db, rfp.rfp_id)) {
    console.log(`  ${item.ok ? "yes" : "no "} ${item.blocking ? "[blocking]" : "          "} ${item.label} — ${item.detail}`);
  }

  rule("Authorization");
  const withoutCondition = authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: ACTOR, submission_method: "portal", package_version: "v1", conditions: [] });
  say(withoutCondition.ok, withoutCondition.ok ? "authorized with no condition" : withoutCondition.error);
  const authorized = authorizeSubmission(db, {
    rfp_id: rfp.rfp_id,
    authorized_by: ACTOR,
    submission_method: "portal",
    package_version: "v1",
    conditions: ["Demo run. The remaining questions are out of scope for the self-check, and no package leaves this laptop."],
  });
  say(authorized.ok, authorized.ok ? `checksum ${authorized.value.package_checksum.slice(0, 16)}… over the latest Word export, questionnaire fill and exhibit files` : authorized.error);

  rule("Receipt");
  const receipt = recordReceipt(db, {
    rfp_id: rfp.rfp_id,
    submitted_by: ACTOR,
    submission_method: "portal",
    confirmation_type: "portal_screen",
    confirmation_identifier: "SGI-RFP-26-26-SELFCHECK",
    evidence_references: ["data/exports/<rfp_id>/portal-confirmation.png"],
  });
  say(receipt.ok, receipt.ok ? `${receipt.value.confirmation_type} · ${receipt.value.delivery_status} · RFP now awaiting outcome` : receipt.error);

  rule("Outcome");
  const outcome = recordOutcome(db, { rfp_id: rfp.rfp_id, deal_status: "Closed Won", rfp_disposition: "won", confirmed_by: ACTOR, outcome_reason: "Self-check, aligned on purpose." });
  say(outcome.ok, outcome.ok ? `${outcome.value.reconciliation_status} · ${outcome.value.final_outcome}` : outcome.error);

  const finalState = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!;
  console.log(`\n  RFP is now ${finalState.lifecycle_state} · submission ${finalState.submission_state}`);
  console.log(`  ${db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all().length} requirements on this RFP.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
