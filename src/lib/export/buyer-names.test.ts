import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterAll, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { rowNames } from "@/lib/extract/row-name";
import { packageExhibits } from "@/lib/exhibits/package";
import { addExhibit } from "@/lib/exhibits/work";
import { askBuyer, buyerQa, questionsToSend } from "@/lib/rfp/buyer-questions";
import { exportBuyerDocx } from "./docx";
import { printedMatrix } from "./matrix";
import { packageZip } from "./package-zip";
import { buildProposal } from "./proposal/build";
import { matrixTable } from "./proposal/fill";

/**
 * D-660. A row the RFP does not number has a name Signet made ("#3"). The buyer never reads one, in any file or
 * text TSI sends. `BuyerRef` stops it at the compiler; this catches a name passed on as a plain string.
 */

const temp = vi.hoisted(() => ({ exhibits: "" }));
vi.mock("@/lib/exhibits/store", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/exhibits/store")>();
  return { ...real, storeVersion: (db: Db, input: Parameters<typeof real.storeVersion>[1], opts: Parameters<typeof real.storeVersion>[2] = {}) => real.storeVersion(db, input, { ...opts, dir: temp.exhibits }) };
});
temp.exhibits = fs.mkdtempSync(path.join(os.tmpdir(), "buyer-names-"));
const exports: string[] = [];
afterAll(() => {
  fs.rmSync(temp.exhibits, { recursive: true, force: true });
  for (const dir of exports) fs.rmSync(dir, { recursive: true, force: true });
});

const PDF = Buffer.from("%PDF-1.4\n%fake\n");

/** An unnumbered question before any number, heading 3, two unnumbered questions, an unnumbered instruction, lead-in and boilerplate after it, then 3.2; all approved, matrix on, an exhibit tied to an unnumbered question. */
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "writer.one", name: "Pat Writer" }).run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Corvallis", issuer_name: "City of Corvallis", lifecycle_state: "final_qa", matrix_on: true }).returning().get().rfp_id;
  exports.push(path.join(process.cwd(), "data", "exports", rfp_id));
  let ordinal = 0;
  const row = (kind: "heading" | "question" | "instruction" | "lead_in" | "boilerplate", label: string | null, text: string) => {
    const r = db
      .insert(S.requirements)
      .values({ rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "other", kind, heading_level: kind === "heading" ? 1 : null, source_label: label, mandatory_level: kind === "heading" ? "unknown" : "mandatory", status: "confirmed" })
      .returning()
      .get();
    if (kind === "question") db.insert(S.response_items).values({ rfp_id, requirement_id: r.requirement_id, version: 1, response_text: `TSI answers: ${text}`, status: "approved" }).run();
    return r;
  };
  const bare = row("question", null, "Describe your company.");
  row("heading", "3", "Scope of Work");
  const first = row("question", null, "Is there a required timeframe for service availability?");
  row("question", null, "What are the service dates?");
  row("instruction", null, "The vendor must keep records for seven years.");
  row("lead_in", null, "Answer the following about your service plan.");
  row("boilerplate", null, "All responses become public record.");
  row("question", "3.2", "Describe your reporting.");
  const added = addExhibit(db, { rfp_id, actor_id: "writer.one", name: "Service plan.pdf", bytes: PDF, how: "upload", requirement_id: first.requirement_id });
  if (!added.ok) throw new Error(added.message);
  // Added from the question, so it is tied to it: the "Tied to" line names that question.
  expect(packageExhibits(db, rfp_id).map((e) => e.requirement_ids)).toEqual([[first.requirement_id]]);
  // Buyer questions about the bare row and an unnumbered row under a heading, for the list a writer copies to the buyer.
  for (const requirement_id of [bare.requirement_id, first.requirement_id]) {
    const asked = askBuyer(db, { rfp_id, requirement_id, text: "Can you say more about this?", actor_id: "writer.one" });
    if (!asked.ok) throw new Error(asked.message);
  }
  return { db, rfp_id, first, bare };
}

/** A name Signet made. The fixture's own words hold none. */
const ANY_SIGNET_NAME = /#\d+\b/;

/** Every text part of a Word or zip file, tags taken out, so a name split across runs still reads whole, and the titles Word shows on its boxes. */
async function textOf(bytes: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const parts: string[] = [];
  for (const f of Object.values(zip.files)) {
    if (f.dir) continue;
    if (/\.(xml|rels|txt|csv)$/.test(f.name)) {
      const xml = await f.async("string");
      parts.push(xml.replace(/<[^>]+>/g, ""), ...[...xml.matchAll(/<w:alias w:val="([^"]*)"/g)].map((m) => m[1]));
    }
    else if (/\.docx$/.test(f.name)) parts.push(await textOf(await f.async("nodebuffer")));
    parts.push(f.name);
  }
  return parts.join("\n");
}

describe("nothing the buyer receives carries a Signet name (D-660)", () => {
  it("the fixture's rows do have Signet names on Signet's pages", () => {
    const { db, rfp_id, first, bare } = setup();
    expect(rowNames(db, rfp_id).get(bare.requirement_id)).toBe("#1");
    expect(rowNames(db, rfp_id).get(first.requirement_id)).toBe("#3");
  });

  it("the Word response, the proposal, the printed matrix, the exhibits, the package and the questions copied for the buyer", async () => {
    const { db, rfp_id } = setup();
    const outputs: Array<[string, string]> = [
      ["Word response", await textOf(fs.readFileSync(await exportBuyerDocx(db, rfp_id, "writer.one")))],
      ["proposal", await textOf((await buildProposal(db, rfp_id)).buffer)],
      ["printed matrix", JSON.stringify(printedMatrix(db, rfp_id))],
      ["exhibit ties", JSON.stringify(packageExhibits(db, rfp_id).map((e) => e.for))],
      ["package", await textOf(await packageZip(db, rfp_id, "writer.one"))],
      ["questions copied for the buyer", questionsToSend(buyerQa(db, rfp_id).drafts, "Corvallis")],
    ];
    expect(outputs.map(([what, text]) => [what, ANY_SIGNET_NAME.exec(text)?.[0] ?? null])).toEqual(outputs.map(([what]) => [what, null]));
  });

  it("names a row with no number by its own words, and in its own matrix row by its page alone", () => {
    const { db, rfp_id } = setup();
    expect(packageExhibits(db, rfp_id)[0].for).toEqual(["“Is there a required timeframe for service availability?”"]);
    expect(questionsToSend(buyerQa(db, rfp_id).drafts)).toContain("1. Regarding “Describe your company.”: Can you say more about this?");
    const row = printedMatrix(db, rfp_id)!.rows[0];
    const where = (anchored: string[]) => matrixTable([row], new Set(anchored)).replace(/<[^>]+>/g, "|");
    expect(where([row.id])).toContain("|Page\u00a0|");
    expect(where([row.id])).not.toContain("“");
    expect(where([])).toContain("|“Describe your company.”|");
  });
});
