import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument, rgb, StandardFonts, type PDFFont } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { notClean, redactPdf, type RedactBox, type RedactItem } from "./redact";

/**
 * D-494's day-one test: a synthetic PDF with what makes FAME hard (a phone number split across a
 * line, a client's name in a table cell, a signature picture, a scanned page) through the real
 * drawing and the real OCR engine. No client file is used; FAME and JMU are replayed outside the repo.
 */
// Canvas text in the fixtures uses a font shipped with pdf.js, so a machine with no fonts of its own draws the same pictures.
GlobalFonts.registerFromPath(path.join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf"), "Fixture Sans");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redact-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const SIZE = 12;
const DPI = 150;
const pt = (px: number) => (px * 72) / DPI;

/** A box around `text` drawn at (x, y) in `font`, in page points. */
const around = (font: PDFFont, page: number, text: string, x: number, y: number): RedactBox => ({ page, x0: x, y0: y - 3, x1: x + font.widthOfTextAtSize(text, SIZE), y1: y + SIZE - 1 });

let source: string;
let blurred: string;
let banner: string;
const items: RedactItem[] = [];

const BODY = ["TSI has served public agencies since 1997 and keeps every", "account in two secure data centers with quarterly access reviews."];

beforeAll(async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]);
  BODY.forEach((line, i) => p1.drawText(line, { x: 72, y: 720 - i * 16, size: SIZE, font }));

  // A phone number split across a line.
  const a = "Primary contact: Jordan Avery, direct line (207) 555-";
  const b = "0142, available on weekdays.";
  p1.drawText(a, { x: 72, y: 660, size: SIZE, font });
  p1.drawText(b, { x: 72, y: 644, size: SIZE, font });
  const lead = "Primary contact: Jordan Avery, direct line ";
  const ax = 72 + font.widthOfTextAtSize(lead, SIZE);
  items.push({ id: "phone", label: "Direct phone of TSI staff", words: "(207) 555-0142", boxes: [around(font, 1, "(207) 555-", ax, 660), around(font, 1, "0142", 72, 644)] });

  // A client's name in a table cell.
  p1.drawRectangle({ x: 72, y: 560, width: 468, height: 60, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  p1.drawLine({ start: { x: 72, y: 590 }, end: { x: 540, y: 590 }, thickness: 1 });
  p1.drawLine({ start: { x: 260, y: 560 }, end: { x: 260, y: 620 }, thickness: 1 });
  p1.drawText("Reference", { x: 80, y: 600, size: SIZE, font });
  p1.drawText("Years served", { x: 268, y: 600, size: SIZE, font });
  p1.drawText("Pinewood Regional Health", { x: 80, y: 570, size: SIZE, font });
  p1.drawText("Since 2019", { x: 268, y: 570, size: SIZE, font });
  items.push({ id: "client", label: "Client name", words: "Pinewood Regional Health", boxes: [around(font, 1, "Pinewood Regional Health", 80, 570)] });

  // A signature: a picture, with no words.
  const sig = createCanvas(320, 100);
  const s = sig.getContext("2d");
  s.fillStyle = "white";
  s.fillRect(0, 0, 320, 100);
  s.strokeStyle = "#102a6b";
  s.lineWidth = 5;
  s.beginPath();
  s.moveTo(10, 70);
  for (let x = 10; x < 310; x += 20) s.quadraticCurveTo(x + 5, 10, x + 10, 60 + (x % 30));
  s.stroke();
  const png = await doc.embedPng(sig.toBuffer("image/png"));
  p1.drawImage(png, { x: 72, y: 470, width: 160, height: 50 });
  items.push({ id: "signature", label: "Signature of the signer", boxes: [{ page: 1, x0: 72, y0: 470, x1: 232, y1: 520 }] });

  // A scanned page: a picture of text, with no text layer.
  const W = Math.round((612 * DPI) / 72);
  const H = Math.round((792 * DPI) / 72);
  const scan = createCanvas(W, H);
  const c = scan.getContext("2d");
  c.fillStyle = "#f6f4ee";
  c.fillRect(0, 0, W, H);
  c.fillStyle = "#151515";
  c.font = "30px \"Fixture Sans\"";
  c.fillText("We collect on behalf of public agencies in nine states.", 150, 300);
  const lead2 = "Client reference: ";
  const name = "Cedar Valley Utilities District";
  c.fillText(lead2 + name, 150, 360);
  const nx = 150 + c.measureText(lead2).width;
  const nw = c.measureText(name).width;
  doc.addPage([612, 792]).drawImage(await doc.embedJpg(scan.toBuffer("image/jpeg", 80)), { x: 0, y: 0, width: 612, height: 792 });
  items.push({ id: "scanned", label: "Client name on the scanned page", words: name, boxes: [{ page: 2, x0: pt(nx), y0: 792 - pt(372), x1: pt(nx + nw), y1: 792 - pt(334) }] });

  doc.setTitle("TSI response to the RFQ");
  source = path.join(dir, "full.pdf");
  fs.writeFileSync(source, await doc.save());

  // A page too blurred to read back.
  const bad = createCanvas(W, H);
  const g = bad.getContext("2d");
  g.fillStyle = "white";
  g.fillRect(0, 0, W, H);
  g.filter = "blur(7px)";
  g.fillStyle = "#333";
  g.font = "30px \"Fixture Sans\"";
  for (let i = 0; i < 20; i++) g.fillText("This paragraph cannot be read once it has been blurred this much.", 150, 300 + i * 50);
  const bdoc = await PDFDocument.create();
  bdoc.addPage([612, 792]).drawImage(await bdoc.embedJpg(bad.toBuffer("image/jpeg", 60)), { x: 0, y: 0, width: 612, height: 792 });
  blurred = path.join(dir, "blurred.pdf");
  fs.writeFileSync(blurred, await bdoc.save());

  // A client's name in white on a dark band (a table header bar), with no box over it.
  const hdoc = await PDFDocument.create();
  const hfont = await hdoc.embedFont(StandardFonts.HelveticaBold);
  const hp = hdoc.addPage([612, 792]);
  BODY.forEach((line, i) => hp.drawText(line, { x: 72, y: 720 - i * 16, size: SIZE, font: hfont }));
  hp.drawRectangle({ x: 72, y: 600, width: 468, height: 28, color: rgb(0.08, 0.16, 0.35) });
  hp.drawText("Harborview Medical Group", { x: 84, y: 609, size: SIZE, font: hfont, color: rgb(1, 1, 1) });
  banner = path.join(dir, "banner.pdf");
  fs.writeFileSync(banner, await hdoc.save());
}, 60_000);

async function textOf(file: string): Promise<string> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(fs.readFileSync(file)), isEvalSupported: false, verbosity: 0 } as unknown as Parameters<typeof getDocument>[0]);
  const doc = await task.promise;
  const parts: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) parts.push(((await (await doc.getPage(n)).getTextContent()).items as Array<{ str?: string }>).map((i) => i.str ?? "").join(" "));
  await task.destroy();
  return parts.join("\n");
}

describe("the public copy", () => {
  it("blacks out every item, keeps the rest readable, and holds nothing else", async () => {
    const out = path.join(dir, "public.pdf");
    const r = await redactPdf(source, out, items);
    expect(r).toEqual({ ok: true, path: out, pages: 2 });
    const text = await textOf(out);
    for (const gone of ["555", "0142", "Pinewood", "Cedar Valley"]) expect(text).not.toContain(gone);
    expect(text).toMatch(/public\s+agencies/);
    expect(text).toMatch(/available\s+on\s+weekdays/);
    // The table's cells are read too, on a second read of each place the first read passed over.
    expect(text).toMatch(/Since\s+2019/);
    expect(await notClean(new Uint8Array(fs.readFileSync(out)))).toEqual([]);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".making"))).toEqual([]);
  }, 180_000);

  it("refuses, and writes nothing, when a box is in the wrong place", async () => {
    const out = path.join(dir, "wrong.pdf");
    const wrong = items.map((i) => (i.id === "client" ? { ...i, boxes: [{ page: 1, x0: 300, y0: 300, x1: 400, y1: 312 }] } : i));
    const r = await redactPdf(source, out, wrong);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems).toContainEqual(expect.objectContaining({ kind: "readable", item_id: "client", page: 1 }));
    expect(fs.existsSync(out)).toBe(false);
  }, 180_000);

  it("refuses a box that cannot be checked, such as one off the page", async () => {
    const out = path.join(dir, "edge.pdf");
    const r = await redactPdf(source, out, [...items, { id: "edge", label: "Logo at the edge", boxes: [{ page: 1, x0: 640, y0: 100, x1: 700, y1: 102 }] }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems).toContainEqual(expect.objectContaining({ kind: "not_covered", item_id: "edge" }));
  }, 180_000);

  it("refuses white writing on a dark band that is not blacked out", async () => {
    const out = path.join(dir, "banner-public.pdf");
    const r = await redactPdf(banner, out, [{ id: "client", label: "Client name", words: "Harborview Medical Group", boxes: [{ page: 1, x0: 72, y0: 300, x1: 200, y1: 312 }] }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.some((p) => (p.kind === "readable" && p.item_id === "client") || p.kind === "unclear")).toBe(true);
    expect(fs.existsSync(out)).toBe(false);
  }, 180_000);

  it("refuses a page it cannot read back", async () => {
    const out = path.join(dir, "blurred-public.pdf");
    const r = await redactPdf(blurred, out, []);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.map((p) => p.kind)).toContain("unclear");
    expect(fs.existsSync(out)).toBe(false);
  }, 180_000);
});
