/**
 * Parsing step 4: Requirements for a file read from scanned pages. The UI fixture has none, so this adds one RFP beside
 * the others (never over them): a file of 40 pages whose pages 2 to 5 were read off their picture, page 6 kept the scan's
 * own text and page 7 couldn't be read, with a row from each and one typed row. The passages carry the engine's doubts
 * (`style.ocr`); there is no PDF behind them, which the page shows as "Opening…". Nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { document_passages, document_reads, package_items, requirement_reads, requirements, rfp_opportunities } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const rfp = db
  .insert(rfp_opportunities)
  .values({ rfp_name: "Lakeshore Water Authority - Billing Services (scanned copy)", issuer_name: "Lakeshore Water Authority", lifecycle_state: "planning", submission_deadline: new Date(Date.now() + 10 * 86_400_000).toISOString(), submission_timezone: "America/Chicago" })
  .returning()
  .get();
const name = "Lakeshore RFP scan.pdf";
const file = db
  .insert(package_items)
  .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, mime_type: "application/pdf", captured_by: "nikki.parker", storage_reference: `data/packages/${rfp.rfp_id}/none/${name}`, document_type: "solicitation" })
  .returning()
  .get().package_item_id;

const picture = (confidence: number, doubtful: Array<{ word: string; conf: number }>) => ({ ocr: { source: "picture" as const, confidence, doubtful, digit_tokens: 2 } });
const rows: Array<{ text: string; page: number; style: Record<string, unknown> }> = [
  { text: "Proposers shall quote $48,500 per month for the first year of service.", page: 2, style: picture(62, [{ word: "$48,500", conf: 58 }]) },
  { text: "Describe your approach to collections for delinquent water accounts.", page: 3, style: picture(94, []) },
  { text: "Provide three references from utilities of a similar size within the last five years.", page: 4, style: picture(81, [{ word: "utilities", conf: 66 }]) },
  { text: "Proof of insurance of at least $2,000,000 must accompany the response.", page: 6, style: { ocr: { source: "layer", confidence: null, doubtful: [], digit_tokens: 1 } } },
  // D-311: a word whose letter the reader lost, named under the file's line.
  { text: "A typed line on a page that was never a scan, signed by Ha\uFFFDield.", page: 8, style: {} },
];
rows.forEach((r, i) => {
  const passage_id = `${file}-p${i}`;
  db.insert(document_passages).values({ passage_id, package_item_id: file, rfp_id: rfp.rfp_id, ordinal: i, shape: "list_item", text: r.text, label: null, page: r.page, locator: `page ${r.page}`, anchor: [], style: r.style, char_count: r.text.length }).run();
  db.insert(requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: r.text, normalized_requirement: r.text.toLowerCase(), category: "experience", kind: "question", mandatory_level: "mandatory", source_reference_ids: [], passage_ids: [passage_id] })
    .run();
});
db.insert(requirement_reads).values({ rfp_id: rfp.rfp_id, package_item_id: file, correlation_id: "e2e-seed-scans", passage_count: rows.length, accounted: rows.length, complete: true }).run();
db.insert(document_reads).values({ package_item_id: file, rfp_id: rfp.rfp_id, status: "read", reader: "pdfjs-layout@1+tesseract-7", source_chars: 300, passage_chars: 300, passage_count: rows.length, page_count: 40, pages_read: 40 }).run();
recordEvent(db, {
  rfp_id: rfp.rfp_id,
  event_type: "package_item.scan_read",
  actor_type: "system",
  actor_id: "e2e.seed",
  correlation_id: "e2e-seed-scans-event",
  related_object_type: "package_item",
  related_object_id: file,
  metadata: { scans: { picture: [2, 3, 4], layer: [6], pending: [], not_read: [{ page: 7, why: "unreadable" }], confidence: 78, engine: "tesseract-7" } },
});
