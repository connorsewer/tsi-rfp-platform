/**
 * `npx tsx src/lib/intake/selfcheck.ts`
 * Seeds the intake queue, classifies one event through the real gateway (and says
 * so when the provider refuses), finds the duplicate, converts one event to an
 * RFP, then prints the command-center rows and the Saskatchewan handoff card.
 */
process.loadEnvFile?.(".env"); // AGENTS.md: keys live only in .env; a standalone tsx script must load it itself.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { gateway } from "@/lib/ai-gateway/index";
import { handoffCard, prioritize, priorityLevel, riskLevel } from "@/lib/shell/prioritize";
import { classifyIntake, convertToRfp, findDuplicateCandidates, reviewIntake, rfpSignalCounts } from "./intake";
import { seedIntakeQueue } from "./seed";

const ACTOR = "nikki.parker";

async function main() {
  // Work on a throwaway copy: this check converts an intake event into a second
  // "Saskatchewan" RFP, which must never land in the demo database.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "intake-selfcheck-"));
  const source = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  const copy = path.join(scratch, "rfp.sqlite");
  fs.copyFileSync(source, copy);
  for (const suffix of ["-wal", "-shm"]) if (fs.existsSync(source + suffix)) fs.copyFileSync(source + suffix, copy + suffix);
  process.env.INTAKE_STAGE_DIR = path.join(scratch, "intake");
  console.log(`[selfcheck] working on a copy at ${copy}; the demo database is untouched`);
  const db = openDb(copy);

  const seeded = seedIntakeQueue(db, { actor_id: "intake.selfcheck" });
  console.log(`[selfcheck] intake queue: ${seeded.length} demo events`);
  for (const row of seeded) console.log(`  - ${row.received_datetime.slice(0, 16)}  ${row.state.padEnd(10)}  ${row.subject_line}`);

  const saskatchewan = seeded.find((r) => r.subject_line?.startsWith("RFP 26-26"));
  const resend = seeded.find((r) => r.subject_line?.startsWith("RE: RFP 26-26"));
  if (!saskatchewan || !resend) throw new Error("selfcheck: the seeded queue is missing the Saskatchewan pair");

  // 1. Classification through the real gateway. A refused provider is a state, not a failure.
  const classified = await classifyIntake(db, gateway, saskatchewan.intake_event_id, `selfcheck-${Date.now()}`);
  if (classified.status === "unavailable") {
    console.log(`[selfcheck] classification skipped: ${classified.message}`);
    console.log("[selfcheck] the row stayed 'received' and unclassified; the review form is still the way through");
  } else if (classified.status === "cannot_complete_safely") {
    console.log(`[selfcheck] model declined: ${classified.message} -> marked needs_owner_review`);
  } else {
    console.log(
      `[selfcheck] classified ${classified.row.classification} / ${classified.row.recommended_action} at ${classified.row.recommendation_confidence?.toFixed(2)} confidence, human review required: ${classified.row.human_review_required}`,
    );
  }

  // 2. Deterministic duplicate detection on the resend.
  const duplicates = findDuplicateCandidates(db, resend.intake_event_id);
  console.log(`[selfcheck] duplicate candidates for the resend: ${duplicates.map((d) => d.reason).join(", ") || "none"}`);

  // 3. Review, then convert. Conversion is refused without the review.
  try {
    await convertToRfp(db, {
      intake_event_id: saskatchewan.intake_event_id,
      converted_by: ACTOR,
      rfp_name: "Saskatchewan Government Insurance RFP 26-26 Collections Services",
      issuer_name: "Saskatchewan Government Insurance",
      line_of_business: "TSI_CANADA",
    });
    console.log("[selfcheck] PROBLEM: conversion without a review was allowed");
  } catch (error) {
    console.log(`[selfcheck] conversion without a review refused: ${(error as Error).message}`);
  }

  reviewIntake(db, {
    intake_event_id: saskatchewan.intake_event_id,
    review_outcome: "converted_to_rfp_opportunity",
    reviewed_by: ACTOR,
    reason: "Canadian collections work, inside our capability and the timeline.",
  });
  const converted = await convertToRfp(db, {
    intake_event_id: saskatchewan.intake_event_id,
    converted_by: ACTOR,
    rfp_name: "Saskatchewan Government Insurance RFP 26-26 Collections Services",
    issuer_name: "Saskatchewan Government Insurance",
    line_of_business: "TSI_CANADA",
  });
  console.log(`[selfcheck] converted to rfp ${converted.rfp_id} with ${converted.package_item_ids.length} package items`);

  // A deadline inside 72 hours, so the risk level and the order have something to show.
  db.update(rfp_opportunities)
    .set({
      submission_deadline: new Date(Date.now() + 40 * 3_600_000).toISOString(),
      submission_timezone: "America/Regina",
      next_action: "Confirm the extracted deadline with the buyer",
      next_action_due_at: new Date(Date.now() + 6 * 3_600_000).toISOString(),
      lifecycle_state: "analysis_in_progress",
    })
    .where(eq(rfp_opportunities.rfp_id, converted.rfp_id))
    .run();

  // 4. The command-center rows.
  const counts = rfpSignalCounts(db);
  const names = new Map(db.select().from(people).all().map((p) => [p.person_id, p.name] as const));
  const rows = db
    .select()
    .from(rfp_opportunities)
    .all()
    .map((r) => ({
      ...r,
      ...(counts.get(r.rfp_id) ?? { open_gate_count: 0, at_risk_milestone_count: 0, awaiting_sme_count: 0 }),
      owner_name: r.opportunity_owner_id ? names.get(r.opportunity_owner_id) ?? r.opportunity_owner_id : null,
      lead_name: r.rfp_lead_id ? names.get(r.rfp_lead_id) ?? r.rfp_lead_id : null,
    }));

  console.log(`[selfcheck] command center, ${rows.length} rows in priority order:`);
  for (const row of prioritize(rows)) {
    console.log(
      `  L${priorityLevel(row)} ${(riskLevel(row) ?? "none").toUpperCase().padEnd(5)} ${row.lifecycle_state.padEnd(22)} gates:${row.open_gate_count} milestones:${row.at_risk_milestone_count} sme:${row.awaiting_sme_count}  ${row.rfp_name}`,
    );
  }

  const sask = rows.find((r) => r.rfp_id === converted.rfp_id);
  if (sask) {
    console.log("\n[selfcheck] handoff card for Saskatchewan:");
    console.log(handoffCard(sask).text.split("\n").map((line) => `  ${line}`).join("\n"));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
