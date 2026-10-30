/**
 * D-349 shots only (not part of the app): after the UI fixture, a file on Saskatchewan whose read left
 * its cover page lines and a footer off the list as page numbers or headers, as Joana's State of
 * Minnesota RFP was. Nothing calls a model: the read is written as rows.
 */
import { openDb } from "@/lib/domain/db";
import { document_passages, package_items, requirement_reads } from "@/lib/domain/schema";

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const db = openDb(process.env.DATABASE_PATH!);
const file = db
  .insert(package_items)
  .values({ rfp_id: SGI, source_type: "manual_upload", original_filename: "Cover and instructions.pdf", normalized_display_name: "Cover and instructions.pdf", captured_by: "nikki.parker", storage_reference: "unused/cover.pdf", mime_type: "application/pdf" })
  .returning()
  .get().package_item_id;
const lines = ["State of Minnesota", "Direct Care and Treatment", "REQUEST FOR PROPOSAL", "Revenue Cycle Management Performance Consultant SWIFT Event # 2000018796", "Rev. April 2025 Page 1 of 7", "Rev. April 2025 Page 2 of 7"];
const ids = lines.map((text, i) => {
  const passage_id = `shot-cover-${i}`;
  const page = i < 4 ? 1 : i - 3;
  db.insert(document_passages).values({ passage_id, package_item_id: file, rfp_id: SGI, ordinal: i, shape: "paragraph", text, label: null, page, locator: `page ${page}`, anchor: [], style: {}, char_count: text.length }).run();
  return passage_id;
});
db.insert(requirement_reads).values({ rfp_id: SGI, package_item_id: file, correlation_id: "shot-cover", passage_count: lines.length, accounted: lines.length, furniture_ids: ids, complete: true }).run();
