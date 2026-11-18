/**
 * Shots only (not part of the app). Run on the UI fixture after its seed. Saskatchewan gets one
 * spreadsheet question with three fields, one row each, and a copy of one field's row that a read
 * listed twice for the same answer cell, as PECO's questionnaire was read. Nothing calls a model.
 *
 *   DATABASE_PATH=<fixture db> npx tsx scripts/seed-form-fields-shots.ts
 */
import path from "node:path";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";

const target = process.env.DATABASE_PATH;
if (!target || path.resolve(target) === path.resolve("./data/rfp.sqlite") || process.env.RAILWAY_ENVIRONMENT) {
  console.error("Set DATABASE_PATH to a scratch fixture file. The live database is never seeded.");
  process.exit(1);
}
const db = openDb(target);
const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.includes("Saskatchewan"))!;
const item = db.select().from(package_items).where(eq(package_items.rfp_id, rfp.rfp_id)).all().find((f) => f.document_type === "questionnaire")!;
const ask = "1\t* Please identify one individual to be the lead decision-maker for your company's RFP response, as well as to provide any clarifications that may be required.";
const fields: Array<[string, string, string]> = [
  ["#25", "H7", "RFP Primary Contact Person-Contact Information"],
  ["#26", "H8", "Position Title-Contact Information"],
  ["#27", "H9", "Phone Number-Contact Information"],
  ["#62", "H8", "Position Title-Contact Information"],
];
fields.forEach(([label, cell, field], i) => {
  const text = `${ask}\t${field}`;
  db.insert(requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 900 + i, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", source_label: label, response_type: "narrative", answer_slot: { sheet: "1.Bidder Contact Information", cell, checksum: item.checksum ?? "form-fields-shots" } })
    .run();
});
console.log(`Seeded ${fields.length} rows on ${rfp.rfp_name}.`);
