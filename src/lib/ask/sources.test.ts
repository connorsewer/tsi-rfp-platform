import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { citedIds, sourcesFor } from "./sources";

// WO-ask step 1 item 8: a chip's sources come from the records, for the person reading, and a
// record that's gone says so.

describe("what Ask's citations stand for", () => {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", lifecycle_state: "drafting" }).returning().get();
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 1, source_label: "4.01", requirement_text: "Describe   your call\nrecording.", normalized_requirement: "4.01", category: "security" }).returning().get();
  const answer = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "Every call is recorded.", status: "drafted" }).returning().get();
  const entry = db.insert(S.content_items).values({ title: "Call recording", content_type: "atomic_answer", content_text_or_reference: "Calls are kept for 90 days.", content_hash: "h", origin: "library_doc" }).returning().get();
  db.insert(S.facts_registry).values({ fact_id: "4d1c0a52-0000-4000-8000-000000000001", label: "Employees", value_text: "10,000+", value_number: 10000, unit: "employees", source: "registry", governance: "verified" }).run();
  const file = db.insert(S.package_items).values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", normalized_display_name: "Addendum 1.pdf", captured_by: "nikki.parker", storage_reference: "x", downloaded_or_captured_at: "2026-09-21T00:00:00.000Z" }).returning().get();
  const person = db.insert(S.people).values({ name: "Patty Peterson", title: "UAS lead" }).returning().get();
  const line = db.insert(S.document_chunks).values({ package_item_id: file.package_item_id, rfp_id: rfp.rfp_id, ordinal: 1, locator_type: "page", locator_value: "2", text: "Questions now   close on October 9.", char_count: 33 }).returning().get();
  // Audit B4: a question opens the buyer's words where its file says them. An email's reference doesn't open in Evidence, so the file's does.
  const mail = db.insert(S.source_references).values({ source_object_type: "email", source_object_id: "m-1", locator_type: "page", locator_value: "1", captured_by: "nikki.parker" }).returning().get();
  const said = db.insert(S.source_references).values({ source_object_type: "package_item", source_object_id: file.package_item_id, locator_type: "page", locator_value: "2", evidence_text: "Describe your call recording.", captured_by: "nikki.parker" }).returning().get();
  db.update(S.requirements).set({ source_reference_ids: [mail.source_reference_id, said.source_reference_id] }).run();

  it("names each record, links it, and quotes it as plain text", () => {
    const gone = "00000000-0000-4000-8000-00000000dead";
    const ids = [rfp.rfp_id, q.requirement_id, answer.response_item_id, entry.content_item_id, "4d1c0a52-0000-4000-8000-000000000001", file.package_item_id, line.chunk_id, person.person_id, `/rfps/${rfp.rfp_id}/plan`, "/content/inbox", "/nowhere", gone];
    expect(sourcesFor(db, ids)).toEqual({
      [rfp.rfp_id]: { kind: "rfp", label: "Harbor", detail: "Harbor County", href: `/rfps/${rfp.rfp_id}`, on: "The RFP" },
      [q.requirement_id]: {
        kind: "question",
        label: "Question 4.01",
        detail: "Harbor",
        href: `/rfps/${rfp.rfp_id}/drafting?requirement=${q.requirement_id}`,
        on: "Answers",
        ev: `ref:${said.source_reference_id}`,
        quote: "Describe your call recording.",
        row: q.requirement_id,
      },
      [answer.response_item_id]: { kind: "answer", label: "Answer to 4.01", detail: "Harbor · version 1", href: `/rfps/${rfp.rfp_id}/drafting?requirement=${q.requirement_id}`, on: "Answers", quote: "Every call is recorded.", row: q.requirement_id },
      [entry.content_item_id]: { kind: "entry", label: "Call recording", detail: "Library", ev: `item:${entry.content_item_id}`, quote: "Calls are kept for 90 days.", row: entry.content_item_id },
      "4d1c0a52-0000-4000-8000-000000000001": { kind: "fact", label: "Employees", detail: "Facts registry", ev: "fact:4d1c0a52-0000-4000-8000-000000000001", quote: "10,000+", row: "4d1c0a52-0000-4000-8000-000000000001" },
      [file.package_item_id]: { kind: "file", label: "Addendum 1.pdf", detail: "Harbor", href: `/rfps/${rfp.rfp_id}/package`, on: "Files and checks", row: file.package_item_id },
      [line.chunk_id]: { kind: "file", label: "Addendum 1.pdf", detail: "Harbor · page 2", href: `/rfps/${rfp.rfp_id}/package`, on: "Files and checks", ev: `chunk:${file.package_item_id}:2`, quote: "Questions now close on October 9.", row: file.package_item_id },
      [person.person_id]: { kind: "person", label: "Patty Peterson", detail: "UAS lead" },
      [`/rfps/${rfp.rfp_id}/plan`]: { kind: "page", label: "Plan & assign", detail: "Harbor", href: `/rfps/${rfp.rfp_id}/plan` },
      "/content/inbox": { kind: "page", label: expect.not.stringMatching(/entry/i), href: "/content/inbox" },
      "/nowhere": { kind: "missing", label: "Not available to you" },
      [gone]: { kind: "missing", label: "Not available to you" },
    });
  });

  it("takes only the ids an answer's checked citations kept", () => {
    const turns = [
      { parts: [{ part: { type: "text", text: "x" } }, { part: { type: "data-cite", data: { ids: ["a", "b"], dropped: ["z"] } } }] },
      { parts: [{ part: { type: "data-cite", data: { ids: ["b", "c"], dropped: [] } } }, { part: { type: "data-context", data: { ids: ["no"] } } }] },
    ];
    expect(citedIds(turns)).toEqual(["a", "b", "c"]);
  });
});
