import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { bulletRows } from "./bullets";

const RFP = "0b6b2f43-0000-4000-8000-000000000101";
const FILE = "0b6b2f43-0000-4000-8000-000000000102";

/** A response form as an RFP prints it: a bulleted section line, then its numbered questions. */
function form(lines: Array<[label: string | null, text: string, style: object]>) {
  const db = openDb(":memory:");
  db.insert(S.rfp_opportunities).values({ rfp_id: RFP, rfp_name: "Example Toll Authority", issuer_name: "Example Toll Authority", lifecycle_state: "drafting" }).run();
  db.insert(S.package_items).values({ package_item_id: FILE, rfp_id: RFP, source_type: "manual_upload", original_filename: "rfp.pdf", normalized_display_name: "rfp.pdf", captured_by: "t", storage_reference: "x", document_type: "solicitation" }).run();
  lines.forEach(([label, text, style], i) =>
    db.insert(S.document_passages).values({ passage_id: `p${i}`, package_item_id: FILE, rfp_id: RFP, ordinal: i, shape: "paragraph", text, label, body_start: 0, page: 91, locator: "page 91", anchor: [], style, char_count: text.length }).run(),
  );
  const rows = lines.map(([label], i) => ({ requirement_id: `r${i}`, kind: label ? "question" : "heading", passage_ids: [`p${i}`] }));
  return bulletRows(db, rows);
}

describe("bulletRows", () => {
  it("bullets every numbered question of a list that sits under a bulleted section line", () => {
    const out = form([
      [null, "• Section 2.3.2 Collections Procedures and Strategies", { bullet: true }],
      ["1", "1. Describe the methods and approaches used in your debt collection process.", {}],
      ["2", "2. Describe any additional processes.", {}],
      ["3", "3. Indicate whether your solution incorporates any Artificial Intelligence.", {}],
      [null, "• Section 2.5.1 Preferred Offeror Experience", { bullet: true }],
      ["1", "1. Briefly describe how your team meets the preferred Offeror experience.", {}],
    ]);
    expect([...out].sort()).toEqual(["r1", "r2", "r3", "r5"]);
  });

  it("keeps a numbered list after a plain line as it is, and a question the RFP bulleted itself bulleted", () => {
    const out = form([
      [null, "Technical Proposal", {}],
      ["1", "1. Describe your approach.", {}],
      ["2", "2. Describe your staffing.", {}],
      [null, "Other services", {}],
      ["a", "• Describe your reporting.", { bullet: true }],
    ]);
    expect([...out]).toEqual(["r4"]);
  });

  it("does not reach past an outline number: 2.3.1 is not a list item", () => {
    const out = form([
      [null, "• Note the dates below.", { bullet: true }],
      ["2.3.1", "2.3.1 Placement of Debts", {}],
      ["1", "1. Provide your approach.", {}],
    ]);
    expect([...out]).toEqual([]);
  });
});
