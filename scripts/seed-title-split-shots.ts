/**
 * D-427 shots only (not part of the app): after the UI fixture, two bold titles the read cut from their
 * questions on Saskatchewan, each pair citing one passage, at the top of the list. The second title's section
 * was sent to an expert, so Join leaves it alone. Nothing calls a model: the rows are written as the read writes them.
 */
import { eq, sql } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { document_passages, expert_documents, package_items, people, requirements } from "@/lib/domain/schema";

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const db = openDb(process.env.DATABASE_PATH!);
db.update(requirements).set({ ordinal: sql`${requirements.ordinal} + 4` }).where(eq(requirements.rfp_id, SGI)).run();
const file = db
  .insert(package_items)
  .values({ rfp_id: SGI, source_type: "manual_upload", original_filename: "Service questions.docx", normalized_display_name: "Service questions.docx", captured_by: "nikki.parker", storage_reference: "unused/service.docx", mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })
  .returning()
  .get().package_item_id;
const pairs = [
  ["Service Availability", "Is there a required timeframe and any pre-work? Please explain."],
  ["Service Dates", "What date can you start service, and what do you need from the City before then?"],
];
const ids = pairs.map(([title, rest], i) => {
  const passage_id = `shot-title-${i}`;
  const text = `${title}: ${rest}`;
  db.insert(document_passages).values({ passage_id, package_item_id: file, rfp_id: SGI, ordinal: i, shape: "paragraph", text, label: null, page: null, locator: `paragraph ${i + 1}`, anchor: [], style: { lead: `${title}:` }, char_count: text.length }).run();
  const base = { rfp_id: SGI, category: "scope", passage_ids: [passage_id], source_reference_ids: [] as string[] };
  const h = db.insert(requirements).values({ ...base, ordinal: i * 2, requirement_text: title, normalized_requirement: title, kind: "heading", heading_level: 1, mandatory_level: "informational" }).returning().get();
  db.insert(requirements).values({ ...base, ordinal: i * 2 + 1, requirement_text: rest, normalized_requirement: rest, kind: "question", mandatory_level: "mandatory" }).run();
  return h.requirement_id;
});
const lisa = db.insert(people).values({ name: "Lisa Reese" }).returning().get();
db.insert(expert_documents).values({ rfp_id: SGI, person_id: lisa.person_id, heading_requirement_id: ids[1], title: "Service Dates", mode: "items", created_by: "nikki.parker" }).run();
