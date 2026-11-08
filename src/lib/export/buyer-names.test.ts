import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterAll, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { SIGNET_NAME } from "@/lib/extract/row-name";
import { rowNamesFor } from "@/lib/extract/row-name-db";
import { packageExhibits } from "@/lib/exhibits/package";
import { addExhibit } from "@/lib/exhibits/work";
import { exportApprovedDocx } from "./docx";
import { printedMatrix } from "./matrix";
import { complianceMatrix } from "./compliance-matrix";
import { packageZip } from "./package-zip";
import { buildProposal } from "./proposal/build";

/**
 * D-433. Signet names a row the buyer did not number ("3 · Q1") on its own pages only. Nothing the
 * buyer receives may carry one: the Word response, the proposal, the printed matrix, the exhibits'
 * "Tied to" lines and the package. The import guard below catches a direct import; this test catches
 * a name passed along through a value (Code review, 8 Nov: the exhibit ties).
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

/** Heading 3, two unnumbered questions and an unnumbered instruction after it, then 3.2; all approved, matrix on, an exhibit tied to an unnumbered question. */
function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Corvallis", issuer_name: "City of Corvallis", lifecycle_state: "final_qa", matrix_on: true }).returning().get().rfp_id;
  exports.push(path.join(process.cwd(), "data", "exports", rfp_id));
  let ordinal = 0;
  const row = (kind: "heading" | "question" | "instruction", label: string | null, text: string) => {
    const r = db
      .insert(S.requirements)
      .values({ rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "other", kind, heading_level: kind === "heading" ? 1 : null, source_label: label, mandatory_level: kind === "heading" ? "unknown" : "mandatory", status: "confirmed" })
      .returning()
      .get();
    if (kind === "question") db.insert(S.response_items).values({ rfp_id, requirement_id: r.requirement_id, version: 1, response_text: `TSI answers: ${text}`, status: "approved" }).run();
    return r;
  };
  row("heading", "3", "Scope of Work");
  const first = row("question", null, "Is there a required timeframe for service availability?");
  row("question", null, "What are the service dates?");
  row("instruction", null, "The vendor must keep records for seven years.");
  row("question", "3.2", "Describe your reporting.");
  const added = addExhibit(db, { rfp_id, actor_id: "joanna.neal", name: "Service plan.pdf", bytes: PDF, how: "upload", requirement_id: first.requirement_id });
  if (!added.ok) throw new Error(added.message);
  // Added from the question, so it is tied to it: the "Tied to" line names that question.
  expect(packageExhibits(db, rfp_id).map((e) => e.requirement_ids)).toEqual([[first.requirement_id]]);
  return { db, rfp_id, first };
}

/** Every text part of a Word or zip file, tags taken out, so a name split across runs still reads whole. */
async function textOf(bytes: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const parts: string[] = [];
  for (const f of Object.values(zip.files)) {
    if (f.dir) continue;
    if (/\.(xml|rels|txt|csv)$/.test(f.name)) parts.push((await f.async("string")).replace(/<[^>]+>/g, ""));
    else if (/\.docx$/.test(f.name)) parts.push(await textOf(await f.async("nodebuffer")));
    parts.push(f.name);
  }
  return parts.join("\n");
}

describe("nothing the buyer receives carries a Signet name (D-433)", () => {
  it("the fixture's rows do have Signet names on Signet's pages", () => {
    const { db, rfp_id, first } = setup();
    expect(rowNamesFor(db, rfp_id).get(first.requirement_id)).toBe("3 · Q1");
  });

  it("the Word response, the proposal, the printed matrix, the exhibits and the package", async () => {
    const { db, rfp_id } = setup();
    const outputs: Array<[string, string]> = [
      ["Word response", await textOf(fs.readFileSync(await exportApprovedDocx(db, rfp_id, "nikki.parker")))],
      ["proposal", await textOf((await buildProposal(db, rfp_id)).buffer)],
      ["printed matrix", JSON.stringify(printedMatrix(db, rfp_id))],
      ["compliance matrix", JSON.stringify(complianceMatrix(db, rfp_id).rows)],
      ["exhibit ties", JSON.stringify(packageExhibits(db, rfp_id).map((e) => e.for))],
      ["package", await textOf(await packageZip(db, rfp_id, "nikki.parker"))],
    ];
    for (const [what, text] of outputs) expect({ what, found: SIGNET_NAME.exec(text)?.[0] ?? null }).toEqual({ what, found: null });
  });
});

describe("src/lib/export/ never imports Signet names (D-433)", () => {
  it("no file under src/lib/export/ imports row-name or row-name-db", () => {
    const root = path.join(process.cwd(), "src/lib/export");
    const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const bad = files.filter((f) => /from\s+["'](@\/lib\/extract\/|\.\.\/extract\/|\.\/)?row-name(-db)?["']/.test(fs.readFileSync(path.join(root, f), "utf8")) || /requirements-view["']/.test(fs.readFileSync(path.join(root, f), "utf8")));
    expect(bad).toEqual([]);
  });
});
