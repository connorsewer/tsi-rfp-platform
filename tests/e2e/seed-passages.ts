/**
 * Parsing step 3 (D-196): Requirements beside the RFP's own pages needs a PDF with passages and rows
 * made from them, which the UI fixture's RFPs don't have. Nikki's FAU ITN (the extraction eval's
 * file) goes on the worst-case seed's FAU RFP: its passages read by the app's own reader, and the
 * rows the step 2 read made from them (fau-rows.json), ten of them with the two reads differing.
 * Nothing calls a model.
 */
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { document_passages, package_items, requirement_reads, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { readPassages } from "@/lib/ingest/passages/store";

interface Row {
  passages: number[];
  starts: string;
  kind: string;
  heading_level: number | null;
  label: string | null;
  text: string;
  mandatory: string;
  response: string;
  category: string;
  second_read_kind: string | null;
}

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fau-rows.json"), "utf8")) as { source: string; passages: number; rows: Row[] };

async function seed() {
  const db = openDb(process.env.DATABASE_PATH!);
  const rfp = db.select().from(rfp_opportunities).all().find((r) => r.rfp_name.startsWith("FAU College of Medicine"));
  if (!rfp) throw new Error("seed-passages: the worst-case seed's FAU RFP is missing");
  const name = path.basename(fixture.source);
  const package_item_id = crypto.randomUUID();
  const dest = path.join("data", "packages", rfp.rfp_id, package_item_id, name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(fixture.source, dest);
  db.insert(package_items)
    .values({ package_item_id, rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, mime_type: "application/pdf", captured_by: "nikki.parker", storage_reference: dest, document_type: "solicitation", size_bytes: fs.statSync(dest).size })
    .run();
  await readPassages(db, package_item_id);

  const passages = db.select().from(document_passages).where(eq(document_passages.package_item_id, package_item_id)).orderBy(document_passages.ordinal).all();
  if (passages.length !== fixture.passages) throw new Error(`seed-passages: the reader made ${passages.length} passages of ${name}, fau-rows.json was made from ${fixture.passages}`);
  const used = new Set<string>();
  fixture.rows.forEach((r, ordinal) => {
    if (!passages[r.passages[0]].text.startsWith(r.starts)) throw new Error(`seed-passages: passage ${r.passages[0]} no longer starts "${r.starts}"`);
    const ids = r.passages.map((o) => passages[o].passage_id);
    ids.forEach((id) => used.add(id));
    const row = {
      rfp_id: rfp.rfp_id,
      ordinal,
      requirement_text: r.text,
      normalized_requirement: r.text.toLowerCase(),
      category: r.category,
      kind: r.kind,
      heading_level: r.heading_level,
      mandatory_level: r.mandatory,
      response_type: r.response,
      source_label: r.label,
      source_reference_ids: [],
      passage_ids: ids,
      second_read_kind: r.second_read_kind,
    } as typeof requirements.$inferInsert;
    db.insert(requirements).values(row).run();
  });
  const furniture = passages.filter((p) => p.shape !== "furniture" && !used.has(p.passage_id)).map((p) => p.passage_id);
  db.insert(requirement_reads)
    .values({ rfp_id: rfp.rfp_id, package_item_id, correlation_id: "e2e-seed-passages", passage_count: passages.length, accounted: passages.length, furniture_ids: furniture, disagreements: fixture.rows.filter((r) => r.second_read_kind).length, complete: true })
    .run();
}

// Not awaited at the top: the seed runs as CommonJS. Node stays up until the read is done, and a failure fails the seed.
seed().catch((e) => {
  console.error(e);
  process.exit(1);
});
