import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { afterAll, describe, expect, it, vi } from "vitest";
import { currentResponse } from "@/lib/domain/latest-version";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { exportApprovedDocx } from "@/lib/export/docx";
import { importEditedDocument, readTaggedDocx } from "@/lib/export/upload";
import { answersWorkingCopy } from "@/lib/export/word";
import { figureAlt } from "./figure-files";
import { figureIds, figureLine } from "./figures";
import { putFigure } from "./figure-work";
import { versionsOf } from "./read";
import { addExhibit } from "./work";
import { decideWordPicture, picturesOf } from "./word-pictures";

// D-233: a graphic goes out in the Word copy as a picture named by its alt text, and a picture
// changed, added or taken out in Word comes back as a row a person decides. Exhibit files land in a
// folder this test owns.
const temp = vi.hoisted(() => ({ exhibits: "" }));
vi.mock("./store", async (importOriginal) => {
  const real = await importOriginal<typeof import("./store")>();
  return { ...real, storeVersion: (db: Db, input: Parameters<typeof real.storeVersion>[1], opts: Parameters<typeof real.storeVersion>[2] = {}) => real.storeVersion(db, input, { ...opts, dir: temp.exhibits }) };
});
temp.exhibits = fs.mkdtempSync(path.join(os.tmpdir(), "word-pictures-"));
const uploads: string[] = [];
afterAll(() => {
  fs.rmSync(temp.exhibits, { recursive: true, force: true });
  for (const dir of uploads) fs.rmSync(dir, { recursive: true, force: true });
});

const RED = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AARAAI/gH/xp559wAAAABJRU5ErkJggg==", "base64");
/** Another 2×1 PNG, blue: a picture Word changed. */
const BLUE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGNgYPgPRAAD/gH/1YM6PAAAAABJRU5ErkJggg==", "base64");

function seed() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", lifecycle_state: "drafting" }).returning().get().rfp_id;
  uploads.push(path.join(process.cwd(), "data", "uploads", rfp_id));
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Describe your team.", normalized_requirement: "team", category: "other", source_label: "4.01", status: "drafted" }).returning().get();
  db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "Our team is local.\n\nIt answers within a day.", status: "drafted" }).run();
  const added = addExhibit(db, { rfp_id, actor_id: "joanna.neal", name: "Org chart.png", bytes: RED, how: "upload" });
  if (!added.ok) throw new Error(added.message);
  const chart = added.exhibit_id!;
  expect(putFigure(db, { rfp_id, requirement_id: q.requirement_id, exhibit_id: chart, after: 1, actor_id: "joanna.neal" })).toMatchObject({ ok: true });
  return { db, rfp_id, q, chart };
}

const text = (s: ReturnType<typeof seed>) => currentResponse(s.db, s.q.requirement_id)!.response_text;

/** Plays the part of Word on the copy's package. */
async function inWord(buffer: Buffer, edit: (zip: JSZip, xml: string) => Promise<string> | string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("word/document.xml")!.async("string");
  zip.file("word/document.xml", await edit(zip, xml));
  return zip.generateAsync({ type: "nodebuffer" });
}

/** The package's pictures that are the graphic's own file (a header can carry a logo too). */
async function mediaOf(buffer: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(buffer);
  const out: string[] = [];
  for (const f of Object.values(zip.files)) if (!f.dir && f.name.startsWith("word/media/") && (await f.async("nodebuffer")).equals(RED)) out.push(f.name);
  return out;
}
/** The run that draws the graphic: the cover can carry a logo of its own. */
const drawingOf = (xml: string, exhibit_id: string) => {
  const at = xml.indexOf(figureAlt(exhibit_id));
  const start = xml.lastIndexOf("<w:r>", at);
  const end = xml.indexOf("</w:r>", at) + "</w:r>".length;
  expect(at).toBeGreaterThan(0);
  return xml.slice(start, end);
};

describe("a graphic in the Word copy", () => {
  it("goes out as a picture whose alt text names its exhibit, and reads back unchanged", async () => {
    const s = seed();
    const { buffer } = await answersWorkingCopy(s.db, s.rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    expect(xml).toContain(figureAlt(s.chart));
    expect(await mediaOf(buffer)).toHaveLength(1);
    const { items } = await readTaggedDocx(buffer);
    expect(items[0].text).toBe("Our team is local.\n\nIt answers within a day.");
    expect(items[0].pictures).toHaveLength(1);
    expect(await importEditedDocument(s.db, { rfp_id: s.rfp_id, file_name: "copy.docx", buffer, actor_id: "nikki.parker" })).toMatchObject({ ok: true, unchanged: 1, changed: 0, pictures: 0 });
  });

  it("is in the approved answers' file", async () => {
    const s = seed();
    s.db.update(S.response_items).set({ status: "approved" }).where(eq(S.response_items.requirement_id, s.q.requirement_id)).run();
    const file = await exportApprovedDocx(s.db, s.rfp_id, "joanna.neal");
    uploads.push(file);
    expect(await mediaOf(fs.readFileSync(file))).toHaveLength(1);
  });

  it("changed in Word, raises a new version to accept, which every place shows", async () => {
    const s = seed();
    const { buffer } = await answersWorkingCopy(s.db, s.rfp_id);
    const [media] = await mediaOf(buffer);
    const file = await inWord(buffer, (zip, xml) => {
      zip.file(media, BLUE);
      return xml;
    });
    const r = await importEditedDocument(s.db, { rfp_id: s.rfp_id, file_name: "copy.docx", buffer: file, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, pictures: 1 });
    const [row] = picturesOf(s.db, (r as { document_import_id: string }).document_import_id);
    expect(row).toMatchObject({ kind: "new_version", exhibit_id: s.chart, decision: "pending" });
    expect(await decideWordPicture(s.db, { picture_id: row.picture_id, rfp_id: s.rfp_id, decision: "accepted", actor_id: "joanna.neal" })).toMatchObject({ ok: true });
    expect(versionsOf(s.db, s.chart).map((v) => v.how)).toContain("word_import");
    expect(figureIds(text(s))).toEqual([s.chart]);
    // Decided once: the same row can't be decided again.
    expect(await decideWordPicture(s.db, { picture_id: row.picture_id, rfp_id: s.rfp_id, decision: "rejected", actor_id: "joanna.neal" })).toMatchObject({ ok: false });
  });

  it("taken out in Word, raises a row that takes it out of the answer only when accepted", async () => {
    const s = seed();
    const { buffer } = await answersWorkingCopy(s.db, s.rfp_id);
    const file = await inWord(buffer, (_zip, xml) => {
      return xml.replace(drawingOf(xml, s.chart), "");
    });
    const r = await importEditedDocument(s.db, { rfp_id: s.rfp_id, file_name: "copy.docx", buffer: file, actor_id: "nikki.parker" });
    const [row] = picturesOf(s.db, (r as { document_import_id: string }).document_import_id);
    expect(row).toMatchObject({ kind: "taken_out", exhibit_id: s.chart });
    expect(await decideWordPicture(s.db, { picture_id: row.picture_id, rfp_id: s.rfp_id, decision: "rejected", actor_id: "joanna.neal" })).toMatchObject({ ok: true });
    expect(text(s)).toContain(figureLine(s.chart));
  });

  it("new in Word, becomes an exhibit in the answer where it stood once accepted", async () => {
    const s = seed();
    const { buffer } = await answersWorkingCopy(s.db, s.rfp_id);
    const file = await inWord(buffer, async (zip, xml) => {
      const drawing = drawingOf(xml, s.chart);
      const rid = /r:embed="([^"]+)"/.exec(drawing)![1];
      const rels = await zip.file("word/_rels/document.xml.rels")!.async("string");
      zip.file("word/_rels/document.xml.rels", rels.replace("</Relationships>", `<Relationship Id="rIdNew" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/new.png"/></Relationships>`));
      zip.file("word/media/new.png", BLUE);
      const added = drawing.replace(`r:embed="${rid}"`, `r:embed="rIdNew"`).replaceAll(figureAlt(s.chart), "Map").replace(/name="[^"]*"/g, 'name="Map"');
      // The new picture goes at the end of the answer's box, after its last paragraph.
      const end = xml.indexOf("It answers within a day.");
      const close = xml.indexOf("</w:p>", end) + "</w:p>".length;
      return `${xml.slice(0, close)}<w:p>${added}</w:p>${xml.slice(close)}`;
    });
    const r = await importEditedDocument(s.db, { rfp_id: s.rfp_id, file_name: "copy.docx", buffer: file, actor_id: "nikki.parker" });
    const rows = picturesOf(s.db, (r as { document_import_id: string }).document_import_id);
    expect(rows).toMatchObject([{ kind: "new_graphic", decision: "pending" }]);
    // Two presses at once (Accept all and the row's Accept): one adds the picture, the other is refused.
    const both = await Promise.all([1, 2].map(() => decideWordPicture(s.db, { picture_id: rows[0].picture_id, rfp_id: s.rfp_id, decision: "accepted", actor_id: "joanna.neal" })));
    expect(both.map((b) => b.ok).sort()).toEqual([false, true]);
    const ids = figureIds(text(s));
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(s.chart);
    expect(text(s).endsWith(figureLine(ids[1]))).toBe(true);
  });
});
