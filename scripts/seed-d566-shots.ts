/**
 * D-566 shots only (not part of the app). Run on the UI fixture after its seed. Saskatchewan gets one
 * approved answer and a Word working copy downloaded, with no receipt, so From RFPs shows its top line
 * and the Receipt shows the Word note. Nothing calls a model.
 *
 *   DATABASE_PATH=<fixture db> npx tsx scripts/seed-d566-shots.ts
 */
import path from "node:path";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";

const target = process.env.DATABASE_PATH;
if (!target || path.resolve(target) === path.resolve("./data/rfp.sqlite") || process.env.RAILWAY_ENVIRONMENT) {
  console.error("Set DATABASE_PATH to a scratch fixture file. The live database is never seeded.");
  process.exit(1);
}
const db = openDb(target);
const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.includes("Saskatchewan"))!;
const approved = db.select().from(response_items).where(eq(response_items.rfp_id, rfp.rfp_id)).all().filter((r) => r.status === "approved");
if (!approved.length) {
  const q = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all().find((r) => r.kind === "question")!;
  db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "TSI keeps every account record encrypted at rest and in transit.", status: "approved", owner_approved_by: "nikki.parker", owner_approved_at: new Date().toISOString() }).run();
}
recordEvent(db, { rfp_id: rfp.rfp_id, event_type: "export.word_downloaded", actor_type: "user", actor_id: "joana.writer", correlation_id: `export-${rfp.rfp_id}`, metadata: { copy: "working", file_name: "Saskatchewan working copy.docx", answers: 4, key: "d566-shots" } });
console.log(`Seeded D-566 shots on ${rfp.rfp_name}.`);
