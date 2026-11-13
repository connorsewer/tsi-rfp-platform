import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { beforeRun, judge, notClean, REDACT_LIMITS, type DrawnFile, type DrawnPage, type RedactItem } from "./redact";

const box = { page: 1, x0: 10, y0: 10, x1: 50, y1: 20 };
const phone: RedactItem = { id: "a", label: "Direct phone", words: "(207) 555-0142", boxes: [box] };
const signature: RedactItem = { id: "b", label: "Signature", boxes: [{ ...box, y0: 30, y1: 60 }] };

const page = (over: Partial<DrawnPage> = {}): DrawnPage => {
  const words = over.words ?? [{ text: "TSI", conf: 92 }, { text: "serves", conf: 93 }, { text: "public", conf: 95 }, { text: "agencies.", conf: 91 }];
  const layer = words.map((w) => w.text).join(" ");
  return { page: 1, confidence: 92, words, layer, text: layer, unread: 0, expected: 0, read: 0, boxes: [{ item: "a", dark: 1 }, { item: "b", dark: 0.995 }], ...over };
};
const file = (...pages: DrawnPage[]): DrawnFile => ({ pageCount: pages.length, pages });
const kinds = (items: RedactItem[], f: DrawnFile) => judge(items, f).map((p) => p.kind);

describe("beforeRun", () => {
  it("refuses words too short to check, and an item with no box", () => {
    const problems = beforeRun([{ id: "x", label: "Initials", words: "JA", boxes: [box] }, { id: "y", label: "Logo", boxes: [] }]);
    expect(problems.map((p) => p.kind)).toEqual(["too_short", "no_page"]);
    expect(problems[0].message).not.toContain("JA");
  });
  it("passes text and pictures that can be checked", () => {
    expect(beforeRun([phone, signature])).toEqual([]);
  });
});

describe("judge", () => {
  it("passes a clean copy", () => {
    expect(judge([phone, signature], file(page()))).toEqual([]);
  });
  it("refuses words still readable in the read-back, the layer or the file's text", () => {
    expect(kinds([phone], file(page({ words: [{ text: "207-555-0142", conf: 90 }] })))).toContain("readable");
    expect(kinds([phone], file(page({ text: "call 207 555 0142" })))).toEqual(expect.arrayContaining(["readable", "not_clean"]));
  });
  it("refuses a box that is not solid", () => {
    expect(kinds([phone, signature], file(page({ boxes: [{ item: "a", dark: 1 }, { item: "b", dark: 0.9 }] })))).toEqual(["not_covered"]);
  });
  it("refuses a page read back without enough sureness, or with writing it could not read", () => {
    expect(kinds([], file(page({ confidence: REDACT_LIMITS.confidenceFloor - 1 })))).toEqual(["unclear"]);
    expect(kinds([], file(page({ words: [], unread: 2 })))).toEqual(["unclear"]);
    expect(kinds([], file(page({ unread: 1 })))).toEqual(["unclear"]);
    expect(kinds([], file(page({ words: [], confidence: 0 })))).toEqual([]);
  });
  it("refuses a page that read back far less of its own text than it holds (drawn without its font)", () => {
    expect(kinds([], file(page({ expected: 400, read: 20 })))).toEqual(["unclear"]);
    expect(kinds([], file(page({ expected: 400, read: 300 })))).toEqual([]);
    expect(kinds([], file(page({ expected: 30, read: 0 })))).toEqual([]);
  });
  it("refuses a box on a page the file does not have", () => {
    expect(kinds([{ ...signature, boxes: [{ ...box, page: 3 }] }], file(page()))).toContain("no_page");
  });
  it("never quotes the blacked-out words in a message", () => {
    for (const p of judge([phone], file(page({ words: [{ text: "(207) 555-0142", conf: 90 }] })))) expect(p.message).not.toContain("555");
  });
});

describe("notClean", () => {
  it("finds document properties, links and forms", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    doc.setTitle("TSI response");
    doc.getForm().createTextField("name").addToPage(doc.getPage(0));
    const found = await notClean(await doc.save());
    expect(found).toEqual(expect.arrayContaining(["document properties", "the file's AcroForm"]));
    expect(found.some((f) => f.includes("Annots"))).toBe(true);
  });
  it("finds anything on a picture besides the picture itself", async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const page = doc.addPage([612, 792]);
    const png = await doc.embedPng(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
    page.drawImage(png, { x: 0, y: 0, width: 10, height: 10 });
    const bytes = await doc.save({ useObjectStreams: false });
    const again = await PDFDocument.load(bytes, { updateMetadata: false });
    const x = again.context.lookup(png.ref) as PDFRawStream;
    x.dict.set(PDFName.of("Metadata"), again.context.obj({}));
    const found = await notClean(await again.save({ useObjectStreams: false }));
    expect(found.some((f) => f.endsWith("Metadata"))).toBe(true);
  });
  it("passes a page that holds only a picture", async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.addPage([612, 792]);
    expect(await notClean(await doc.save({ useObjectStreams: false }))).toEqual([]);
  });
});
