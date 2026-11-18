/**
 * D-428. FIXTURE_SEED_EXTRA for the weekly walk: the browser checks' own seed (tests/e2e/seed.ts), plus an
 * RFP with 4,100 questions for the flows that read or export a very long list. The review-link seed records
 * where the AI runs and jobs end (tests/walk/teardown.ts); this adds neither.
 */
import "../e2e/seed-worst-case";
import "../e2e/seed-passages";
import "../e2e/seed-scans";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import "../e2e/seed-review-link";

export const LONG_RFP = "Walk: Statewide Receivables Questionnaire";
const db = openDb(process.env.DATABASE_PATH!);
const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: LONG_RFP, issuer_name: "Walk County", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 20 * 86_400_000).toISOString(), submission_timezone: "America/Chicago" })
  .returning()
  .get();
db.transaction((tx) => {
  for (let i = 0; i < 4_100; i++) {
    const text = `Question ${i + 1}: describe how you handle receivable type ${i + 1}, including reports, timing and contacts.`;
    tx.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "experience", kind: "question", mandatory_level: "mandatory", source_label: `Q${i + 1}`, source_reference_ids: [] }).run();
  }
});
