import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { afterAll, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { packageZip } from "@/lib/export/package-zip";
import { buildProposal } from "@/lib/export/proposal/build";
import { recordEvent } from "@/lib/export/paths";
import { packageChecksum, submissionChecklist } from "@/lib/export/submission";
import { chooseArtifactExhibit } from "@/lib/library/artifacts";
import { setExhibitPlace } from "./exhibit-place";
import { appendixLines, buyerLabel, separateFileName, separateFiles, whereItGoes } from "./separate-files";
import { addExhibit } from "./work";

// D-419: exhibit files land in a folder this test owns.
const temp = vi.hoisted(() => ({ exhibits: "" }));
vi.mock("./store", async (importOriginal) => {
  const real = await importOriginal<typeof import("./store")>();
  return { ...real, storeVersion: (db: Db, input: Parameters<typeof real.storeVersion>[1], opts: Parameters<typeof real.storeVersion>[2] = {}) => real.storeVersion(db, input, { ...opts, dir: temp.exhibits }) };
});
temp.exhibits = fs.mkdtempSync(path.join(os.tmpdir(), "separate-files-"));
const exportsMade: string[] = [];
afterAll(() => {
  fs.rmSync(temp.exhibits, { recursive: true, force: true });
  for (const dir of exportsMade) fs.rmSync(dir, { recursive: true, force: true });
});

const PDF = Buffer.from("%PDF-1.4\n%fake\n");
const NEIL = { person_id: "p-neil", actor_id: "neil.walsh", role: "writer", via: "button", correlation_id: "c-1" } as const;

function setup(lifecycle_state: "drafting" | "planning" = "drafting") {
  const db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Oakland RFP", issuer_name: "Oakland", lifecycle_state }).returning().get().rfp_id;
  exportsMade.push(path.join(process.cwd(), "data", "exports", rfp_id));
  const file = db.insert(S.package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "Solicitation.pdf", normalized_display_name: "Solicitation.pdf", captured_by: "t", storage_reference: "none" }).returning().get();
  let n = 0;
  const q = (label: string, extra: Partial<typeof S.requirements.$inferInsert> = {}) =>
    db.insert(S.requirements).values({ rfp_id, ordinal: n++, requirement_text: `Question ${label}.`, normalized_requirement: label, category: "other", kind: "question", source_label: label, ...extra }).returning().get();
  /** A buyer's exhibit, asked for on a page of the solicitation. */
  const item = (name: string, page: number, extra: Partial<typeof S.required_artifacts.$inferInsert> = {}) => {
    const ref = db.insert(S.source_references).values({ source_object_type: "package_item", source_object_id: file.package_item_id, locator_type: "page", locator_value: `page ${page}`, captured_by: "t" }).returning().get();
    return db.insert(S.required_artifacts).values({ rfp_id, name, kind: "document", timing: "with_bid", source_reference_ids: [ref.source_reference_id], ...extra }).returning().get();
  };
  const exhibit = (name: string, requirement_id?: string) => {
    const r = addExhibit(db, { rfp_id, actor_id: "neil.walsh", name, bytes: PDF, how: "upload", requirement_id });
    if (!r.ok) throw new Error(r.message);
    return r.exhibit_id!;
  };
  const choose = (a: { required_artifact_id: string }, exhibit_id: string) =>
    db.update(S.required_artifacts).set({ exhibit_id, provided: true, provided_by: "neil.walsh" }).where(eq(S.required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  return { db, rfp_id, q, item, exhibit, choose };
}

describe("one name per file, in the buyer's words (D-419)", () => {
  it("keeps the buyer's own label, and reads no label into ordinary words", () => {
    expect(buyerLabel("Attachment C: Cost proposal form")).toEqual({ label: "Attachment C", rest: "Cost proposal form" });
    expect(buyerLabel("Exhibit 4 Insurance certificate")).toEqual({ label: "Exhibit 4", rest: "Insurance certificate" });
    expect(buyerLabel("ATTACHMENT D – References")).toEqual({ label: "Attachment D", rest: "References" });
    expect(buyerLabel("Appendix B-1 - Org chart")).toEqual({ label: "Appendix B-1", rest: "Org chart" });
    expect(buyerLabel("Exhibit A")).toEqual({ label: "Exhibit A", rest: "" });
    expect(buyerLabel("Work plan")).toBeNull();
    expect(buyerLabel("Schedule of rates")).toBeNull();
    expect(buyerLabel("Attachment a signed letter")).toBeNull();
  });

  it("names a file label, then the name, with its type once and nothing a file system refuses", () => {
    expect(separateFileName("Appendix A", "Work plan", "pdf")).toBe("Appendix A - Work plan.pdf");
    expect(separateFileName("Attachment C", "Cost / price: form.PDF", ".PDF")).toBe("Attachment C - Cost price form.pdf");
    expect(separateFileName("Exhibit A", "", ".pdf")).toBe("Exhibit A.pdf");
  });

  it("orders the buyer's exhibits as the RFP asks for them, and skips every letter the buyer used under any word", () => {
    const s = setup();
    s.item("2025 audited financials", 9);
    s.item("Work plan", 4);
    s.item("Attachment C: Cost proposal form", 41);
    s.item("Organization chart", 12);
    expect(appendixLines(s.db, s.rfp_id).map((l) => l.title)).toEqual(["Appendix A: Work plan", "Appendix B: 2025 audited financials", "Appendix D: Organization chart", "Attachment C: Cost proposal form"]);
  });

  it("follows with TSI's own tied exhibits as further letters, so our numbers never sit beside the buyer's", () => {
    const s = setup();
    const sample = s.q("4.1");
    s.item("Exhibit 1 Insurance certificate", 3);
    s.exhibit("Sample report.pdf", sample.requirement_id);
    const lines = appendixLines(s.db, s.rfp_id);
    expect(lines.map((l) => [l.title, l.file_name])).toEqual([
      ["Exhibit 1: Insurance certificate", null],
      ["Appendix A: Sample report", "Appendix A - Sample report.pdf"],
    ]);
    expect(lines[1].requirement_ids).toEqual([sample.requirement_id]);
  });
});

describe("the file each one sends (D-419)", () => {
  it("sends one file once under the first name, gives a repeated name (2), and says where each goes", () => {
    const s = setup();
    const portal = s.q("4.2", { response_type: "portal_text" });
    const a = s.item("W-9", 2);
    const b = s.item("Taxpayer form", 3);
    const c = s.item("Attachment C: Cost proposal form", 5);
    const d = s.item("Attachment C: Cost proposal form", 6);
    const w9 = s.exhibit("w9.pdf");
    s.choose(a, w9);
    s.choose(b, w9);
    const cost = s.exhibit("cost.pdf", portal.requirement_id);
    s.choose(c, cost);
    s.choose(d, s.exhibit("cost 2.pdf"));
    const lines = appendixLines(s.db, s.rfp_id);
    expect(lines.map((l) => [l.title, l.file_name, l.same_file_as])).toEqual([
      ["Appendix A: W-9", "Appendix A - W-9.pdf", null],
      ["Appendix B: Taxpayer form", "Appendix A - W-9.pdf", "Appendix A: W-9"],
      ["Attachment C: Cost proposal form", "Attachment C - Cost proposal form.pdf", null],
      ["Attachment C: Cost proposal form", "Attachment C - Cost proposal form (2).pdf", null],
    ]);
    expect(separateFiles(lines).map((l) => l.file_name)).toEqual(["Appendix A - W-9.pdf", "Attachment C - Cost proposal form.pdf", "Attachment C - Cost proposal form (2).pdf"]);
    expect(whereItGoes(lines[0])).toBe("In the .zip");
    expect(whereItGoes(lines[2])).toBe("Buyer's portal, 4.2");
  });

  it("puts each separate file in the .zip and the authorization by that name, and one inside the Word file in neither", async () => {
    const s = setup();
    const plan = s.item("Work plan", 4);
    const chart = s.item("Organization chart", 6);
    s.choose(plan, s.exhibit("plan.pdf"));
    s.choose(chart, s.exhibit("chart.pdf"));
    expect(setExhibitPlace(s.db, NEIL, { rfp_id: s.rfp_id, required_artifact_id: chart.required_artifact_id, goes_in: "appendix" }).ok).toBe(true);
    const zip = await JSZip.loadAsync(await packageZip(s.db, s.rfp_id, "neil.walsh"));
    expect(Object.keys(zip.files).filter((f) => !f.endsWith(".docx"))).toEqual(["Appendix A - Work plan.pdf"]);
    expect(packageChecksum(s.db, s.rfp_id).names.filter((f) => !f.endsWith(".docx"))).toEqual(["Appendix A - Work plan.pdf"]);
  });
});

describe("the Word file in the .zip (D-419)", () => {
  it("is the branded proposal at every stage (D-545)", async () => {
    const early = setup("planning");
    expect(Object.keys((await JSZip.loadAsync(await packageZip(early.db, early.rfp_id, "neil.walsh"))).files)).toEqual([expect.stringMatching(/ - proposal\.docx$/)]);
    const open = setup();
    const names = Object.keys((await JSZip.loadAsync(await packageZip(open.db, open.rfp_id, "neil.walsh"))).files);
    expect(names).toEqual([expect.stringMatching(/ - proposal\.docx$/)]);
    expect(names.some((n) => n.endsWith("-responses.docx"))).toBe(false);
  });
});

describe("Choose its file (D-419)", () => {
  it("sends the file a person chose under the buyer's name, and says nothing changed when it already does", async () => {
    const s = setup();
    const cost = s.item("Attachment C: Cost proposal form", 5);
    const file = s.exhibit("Our pricing v3.pdf");
    const said = chooseArtifactExhibit(s.db, { rfp_id: s.rfp_id, required_artifact_id: cost.required_artifact_id, exhibit_id: file, actor_id: "neil.walsh" });
    expect(said).toEqual({ ok: true, message: "Our pricing v3.pdf goes out for Attachment C: Cost proposal form." });
    const zip = await JSZip.loadAsync(await packageZip(s.db, s.rfp_id, "neil.walsh"));
    expect(Object.keys(zip.files).filter((f) => !f.endsWith(".docx"))).toEqual(["Attachment C - Cost proposal form.pdf"]);
    expect(chooseArtifactExhibit(s.db, { rfp_id: s.rfp_id, required_artifact_id: cost.required_artifact_id, exhibit_id: file, actor_id: "neil.walsh" }).message).toMatch(/^Nothing changed/);
  });

  it("says the package changed since it was authorized once a file changes, so a named person authorizes it again", () => {
    const s = setup();
    const cost = s.item("Attachment C: Cost proposal form", 5);
    s.db.insert(S.submission_authorizations).values({ rfp_id: s.rfp_id, package_version: "1", package_checksum: packageChecksum(s.db, s.rfp_id).checksum, submission_method: "portal", authorized_by: "Nikki" }).run();
    const item = () => submissionChecklist(s.db, s.rfp_id).find((i) => i.key === "authorization")!;
    expect(item().ok).toBe(true);
    chooseArtifactExhibit(s.db, { rfp_id: s.rfp_id, required_artifact_id: cost.required_artifact_id, exhibit_id: s.exhibit("pricing.pdf"), actor_id: "neil.walsh" });
    expect(item()).toMatchObject({ ok: false, detail: expect.stringMatching(/^Package changed since authorized\. Nikki authorized it on .+; a named person authorizes it again\.$/) });
  });

  it("refuses a file not on the RFP's Exhibits, a form, and an exhibit an expert's copy provides", () => {
    const s = setup();
    const cost = s.item("Attachment C: Cost proposal form", 5);
    const form = s.item("Bid bond", 6, { kind: "form" });
    const file = s.exhibit("pricing.pdf");
    const choose = (required_artifact_id: string, exhibit_id: string) => chooseArtifactExhibit(s.db, { rfp_id: s.rfp_id, required_artifact_id, exhibit_id, actor_id: "neil.walsh" });
    expect(choose(cost.required_artifact_id, "not-an-exhibit")).toMatchObject({ ok: false, message: expect.stringContaining("not on this RFP's Exhibits") });
    expect(choose(form.required_artifact_id, file)).toMatchObject({ ok: false, message: expect.stringContaining("is not an exhibit") });
    s.choose(cost, file);
    recordEvent(s.db, { rfp_id: s.rfp_id, event_type: "required_artifact.provided", actor_type: "user", actor_id: "neil.walsh", correlation_id: "c-copy", related_object_type: "required_artifact", related_object_id: cost.required_artifact_id, metadata: { source: "expert_file" } });
    expect(choose(cost.required_artifact_id, s.exhibit("other.pdf"))).toMatchObject({ ok: false, message: expect.stringContaining("Press Remove copy on it first") });
  });
});

describe("the proposal lists every appendix (D-419)", () => {
  it("lists each one in order, says which file went, never says a missing file went, and keeps one inside on its own page", async () => {
    const s = setup();
    const plan = s.item("Work plan", 4);
    s.item("2025 audited financials", 9);
    const chart = s.item("Organization chart", 12);
    s.choose(plan, s.exhibit("plan.pdf"));
    setExhibitPlace(s.db, NEIL, { rfp_id: s.rfp_id, required_artifact_id: chart.required_artifact_id, goes_in: "appendix" });
    const built = await buildProposal(s.db, s.rfp_id);
    const xml = await (await JSZip.loadAsync(built.buffer)).file("word/document.xml")!.async("string");
    const text = xml.replace(/<[^>]+>/g, "");
    const at = (w: string) => text.indexOf(w);
    expect(at("Appendix A: Work plan")).toBeGreaterThan(-1);
    expect(text).toContain("Sent as a separate file: Appendix A - Work plan.pdf");
    expect(text).toContain("To be sent as a separate file.");
    expect(text).not.toContain("Sent as a separate file: Appendix B");
    expect(text).toContain("In this document, after this list.");
    expect(at("Appendix A: Work plan")).toBeLessThan(at("Appendix B: 2025 audited financials"));
    // The one inside the Word file is listed, then has its own page with the space for its content.
    expect(text.lastIndexOf("Appendix C: Organization chart")).toBeGreaterThan(at("In this document, after this list."));
    expect(text).toContain("[Appendix content or a pointer to an attached file.]");
    expect(built.appendices).toBe(3);
  });
});
