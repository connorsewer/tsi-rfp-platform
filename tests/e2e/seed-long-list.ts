/**
 * A Requirements list far past the size where the table draws only the rows on screen: one RFP beside the others with
 * 3,000 questions numbered 1.1 to 150.20. Nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";

const LONG_LIST = { name: "Harbor Point Bridge Authority - Long list", rows: 3000 };

const db = openDb(process.env.DATABASE_PATH!);
db.transaction((tx) => {
  const rfp_id = tx
    .insert(rfp_opportunities)
    .values({ rfp_name: LONG_LIST.name, issuer_name: "Harbor Point Bridge Authority", lifecycle_state: "drafting", submission_deadline: new Date(Date.now() + 30 * 86_400_000).toISOString(), submission_timezone: "America/New_York" })
    .returning()
    .get().rfp_id;
  for (let ordinal = 0; ordinal < LONG_LIST.rows; ordinal++) {
    const label = `${Math.floor(ordinal / 20) + 1}.${(ordinal % 20) + 1}`;
    const text = `Describe how the Contractor handles toll account item ${ordinal + 1}.`;
    tx.insert(requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", mandatory_level: "mandatory", source_label: label, source_reference_ids: [] }).run();
  }
});
