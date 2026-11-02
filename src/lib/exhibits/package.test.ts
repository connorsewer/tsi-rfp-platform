import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { afterAll, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { exportApprovedDocx } from "@/lib/export/docx";
import { packageZip } from "@/lib/export/package-zip";
import { packageChecksum, submissionChecklist } from "@/lib/export/submission";
import { packageExhibits, packageName, packageWords, seeExhibits } from "./package";
import { addExhibit, tieExhibit } from "./work";

// D-238: the exhibits go out with the response. Exhibit files land in a folder this test owns.
const temp = vi.hoisted(() => ({ exhibits: "" }));
vi.mock("./store", async (importOriginal) => {
  const real = await importOriginal<typeof import("./store")>();
  return { ...real, storeVersion: (db: Db, input: Parameters<typeof real.storeVersion>[1], opts: Parameters<typeof real.storeVersion>[2] = {}) => real.storeVersion(db, input, { ...opts, dir: temp.exhibits }) };
});
temp.exhibits = fs.mkdtempSync(path.join(os.tmpdir(), "exhibits-package-"));
const exports: string[] = [];
afterAll(() => {
  fs.rmSync(temp.exhibits, { recursive: true, force: true });
  for (const dir of exports) fs.rmSync(dir, { recursive: true, force: true });
});

const PDF = Buffer.from("%PDF-1.4\n%fake\n");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AARAAI/gH/xp559wAAAABJRU5ErkJggg==", "base64");

/** An RFP with three approved answers: a policy PDF tied to the first two, an org chart picture to the third, a loose file. */
function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "FAU RFP", issuer_name: "FAU", lifecycle_state: "drafting" }).returning().get().rfp_id;
  exports.push(path.join(process.cwd(), "data", "exports", rfp_id));
  const q = (ordinal: number, label: string, text: string) => {
    const r = db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "other", kind: "question", source_label: label, status: "drafted" }).returning().get();
    db.insert(S.response_items).values({ rfp_id, requirement_id: r.requirement_id, version: 1, response_text: `Answer to ${label}.`, status: "approved" }).run();
    return r;
  };
  const security = q(0, "3.1", "Describe your security program.");
  const access = q(1, "3.2", "Describe access control.");
  const team = q(2, "3.3", "Describe your team.");
  const add = (name: string, bytes: Buffer, requirement_id?: string) => {
    const r = addExhibit(db, { rfp_id, actor_id: "joanna.neal", name, bytes, how: "upload", requirement_id });
    if (!r.ok) throw new Error(r.message);
    return r.exhibit_id!;
  };
  const policy = add("Security policy.pdf", PDF, security.requirement_id);
  expect(tieExhibit(db, { rfp_id, exhibit_id: policy, requirement_id: access.requirement_id, actor_id: "joanna.neal" }).ok).toBe(true);
  const chart = add("Org chart.png", PNG, team.requirement_id);
  const loose = add("Brochure.pdf", PDF);
  return { db, rfp_id, security, access, team, policy, chart, loose };
}

async function documentXml(file: string): Promise<string> {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  return zip.file("word/document.xml")!.async("string");
}

describe("the exhibits that go out (D-238)", () => {
  it("names a file by its number, with its type once and nothing a file system refuses", () => {
    expect(packageName(2, "Financials 2025.pdf", "pdf")).toBe("Exhibit 2 - Financials 2025.pdf");
    expect(packageName(3, "Q1/Q2: results", ".XLSX")).toBe("Exhibit 3 - Q1 Q2 results.xlsx");
    expect(packageName(1, "   ", "pdf")).toBe("Exhibit 1 - file.pdf");
  });

  it("says which exhibits an answer refers to", () => {
    expect(seeExhibits([])).toBeNull();
    expect(seeExhibits([2])).toBe("See Exhibit 2.");
    expect(seeExhibits([3, 2, 2])).toBe("See Exhibits 2 and 3.");
    expect(seeExhibits([4, 1, 2])).toBe("See Exhibits 1, 2 and 4.");
  });

  it("is only the tied exhibits, by number, with the questions each is for", () => {
    const s = setup();
    expect(packageExhibits(s.db, s.rfp_id).map((e) => [e.number, e.file_name, e.kind, e.for])).toEqual([
      [1, "Exhibit 1 - Security policy.pdf", "pdf", ["3.1", "3.2"]],
      [2, "Exhibit 2 - Org chart.png", "image", ["3.3"]],
    ]);
    expect(packageWords(packageExhibits(s.db, s.rfp_id))).toBe(
      "2 exhibits tied to questions. Each answer says \u201cSee Exhibit N.\u201d Pictures go in the Word document; other files go in the .zip, named like \u201cExhibit 1 - name.pdf\u201d.",
    );
  });

  it("puts “See Exhibit N.” after each tied answer and an Exhibits section in the Word document", async () => {
    const s = setup();
    const xml = await documentXml(await exportApprovedDocx(s.db, s.rfp_id, "joanna.neal"));
    expect(xml.match(/See Exhibit 1\./g)).toHaveLength(2);
    expect(xml).toContain("See Exhibit 2.");
    expect(xml).toContain("Exhibit 1: Security policy.pdf");
    expect(xml).toContain("In the .zip beside this document as “Exhibit 1 - Security policy.pdf”.");
    expect(xml).toContain("Exhibit 2: Org chart.png");
    expect(xml).toContain("Tied to 3.1, 3.2.");
    expect(xml).not.toContain("Brochure");
    expect(xml.indexOf("Exhibit 2: Org chart.png")).toBeLessThan(xml.indexOf("Not yet approved"));
    // The answers' own words are as they were.
    const words = s.db.select().from(S.response_items).where(eq(S.response_items.rfp_id, s.rfp_id)).all().map((r) => r.response_text);
    expect(words.some((w) => w.includes("See Exhibit"))).toBe(false);
  });

  it("downloads as one zip, and an authorization covers the exhibit files by name", async () => {
    const s = setup();
    const zip = await JSZip.loadAsync(await packageZip(s.db, s.rfp_id, "joanna.neal"));
    const names = Object.keys(zip.files).sort();
    expect(names).toEqual([expect.stringMatching(/-responses\.docx$/), "Exhibit 1 - Security policy.pdf"]);
    expect(await zip.file("Exhibit 1 - Security policy.pdf")!.async("nodebuffer")).toEqual(PDF);

    const before = packageChecksum(s.db, s.rfp_id);
    expect(before.names).toEqual([expect.stringMatching(/-responses\.docx$/), "Exhibit 1 - Security policy.pdf"]);
    // The Authorize card lists each with its export time; an exhibit has none, since no export makes it.
    expect(before.contents.map((c) => c.exported_at === null)).toEqual([false, true]);
    const item = submissionChecklist(s.db, s.rfp_id).find((i) => i.key === "package_files")!;
    expect(item.ok).toBe(true);
    expect(item.detail).toContain("Exhibit 1 - Security policy.pdf");
  });

  it("leaves out an exhibit whose file can't be read, so nothing is promised that isn't there", () => {
    const s = setup();
    const policy = packageExhibits(s.db, s.rfp_id)[0];
    fs.writeFileSync(policy.stored_path, "cut short");
    expect(packageExhibits(s.db, s.rfp_id).map((e) => e.name)).toEqual(["Org chart.png"]);
    expect(packageChecksum(s.db, s.rfp_id).names).not.toContain(policy.file_name);
  });

  it("doesn't count exhibits alone as the package exported", () => {
    const s = setup();
    const item = submissionChecklist(s.db, s.rfp_id).find((i) => i.key === "package_files")!;
    expect(item.ok).toBe(false);
  });
});
