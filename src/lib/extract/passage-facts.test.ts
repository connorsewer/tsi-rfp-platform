import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { document_passages, package_items, rfp_opportunities } from "@/lib/domain/schema";
import { goneOf, passageFacts } from "./passage-facts";

describe("passage facts for the Requirements list", () => {
  it("finds a row's passages on its RFP or elsewhere, keeps each scan's facts, and names rows whose passages are all gone", () => {
    const db = openDb(":memory:");
    const rfp = (name: string) => db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: name }).returning().get().rfp_id;
    const file = (rfp_id: string) =>
      db.insert(package_items).values({ rfp_id, source_type: "portal_download", original_filename: "a.pdf", normalized_display_name: "a", captured_by: "former.writer", storage_reference: "a.pdf", mime_type: "application/pdf" }).returning().get().package_item_id;
    const [mine, other] = [rfp("Mine"), rfp("Other")];
    const ocr = { source: "picture" as const, confidence: 72, doubtful: [{ word: "Tolls", conf: 51 }], digit_tokens: 3 };
    const passage = (rfp_id: string, id: string, scanned: boolean) =>
      db.insert(document_passages).values({ passage_id: id, package_item_id: file(rfp_id), rfp_id, ordinal: 0, shape: "paragraph", text: "Words.", locator: "p1", anchor: [], style: scanned ? { font: "Arial", ocr } : { font: "Arial" }, char_count: 6 }).run();
    passage(mine, "p-plain", false);
    passage(mine, "p-scan", true);
    passage(other, "p-elsewhere", true);
    const rows = [
      { requirement_id: "plain", passage_ids: ["p-plain"] },
      { requirement_id: "scan", passage_ids: ["p-scan", "p-cut"] },
      { requirement_id: "elsewhere", passage_ids: ["p-elsewhere"] },
      { requirement_id: "cut", passage_ids: ["p-cut"] },
      { requirement_id: "added", passage_ids: [] },
    ];
    const facts = passageFacts(db, mine, rows);
    expect([...facts.found].sort()).toEqual(["p-elsewhere", "p-plain", "p-scan"]);
    expect(facts.ocr.get("p-scan")).toEqual(ocr);
    expect(facts.ocr.get("p-elsewhere")).toEqual(ocr);
    expect(facts.ocr.has("p-plain")).toBe(false);
    expect([...goneOf(rows, facts.found)]).toEqual(["cut"]);
  });
});
