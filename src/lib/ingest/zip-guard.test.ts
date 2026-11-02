import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { extractDocxText } from "./text/docx";
import { checkZip, XLSX_LIMITS, ZipTooLargeError, type ZipLimits } from "./zip-guard";

const MB = 1024 * 1024;
/**
 * The check is the same at any limit, so the bombs are measured against small ones. At the real
 * limits each test packs and unpacks 60 to 120 MB, which takes seconds and timed out on a busy machine.
 */
const SMALL: ZipLimits = { entryBytes: 1 * MB, totalBytes: 2 * MB, entries: 2_000 };
const zip = (files: Record<string, string | Buffer>) => {
  const z = new JSZip();
  for (const [name, body] of Object.entries(files)) z.file(name, body);
  return z.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
};

/** Rewrites every declared uncompressed size to 1 KB, the way a hostile archive lies. */
function lie(buf: Buffer): Buffer {
  const out = Buffer.from(buf);
  for (let i = 0; i < out.length - 4; i++) {
    if (out.readUInt32LE(i) === 0x02014b50) out.writeUInt32LE(1024, i + 24);
    if (out.readUInt32LE(i) === 0x04034b50) out.writeUInt32LE(1024, i + 22);
  }
  return out;
}

describe("checkZip (D-054)", () => {
  it("measures what each part unpacks to", async () => {
    const sizes = checkZip(await zip({ "a.xml": "x".repeat(5000), "b.xml": "y" }), XLSX_LIMITS);
    expect(sizes.get("a.xml")).toBe(5000);
    expect(sizes.get("b.xml")).toBe(1);
  });

  it("refuses a part that unpacks past the limit, even when the archive lies about its size", async () => {
    const bomb = await zip({ "xl/worksheets/sheet1.xml": Buffer.alloc(3 * MB) });
    expect(bomb.length).toBeLessThan(SMALL.entryBytes / 100);
    expect(() => checkZip(bomb, SMALL, "This spreadsheet")).toThrow(ZipTooLargeError);
    expect(() => checkZip(lie(bomb), SMALL, "This spreadsheet")).toThrow(/unpacks to more than this app reads/);
  });

  it("refuses an archive whose parts add up past the limit", async () => {
    const parts = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`p${i}.xml`, Buffer.alloc(0.8 * MB)]));
    const whole = lie(await zip(parts));
    expect(() => checkZip(whole, SMALL)).toThrow(ZipTooLargeError);
  });

  it("leaves a file that isn't a zip for its own parser to name", () => {
    expect(checkZip(Buffer.from("%PDF-1.7 not a zip at all"), XLSX_LIMITS).size).toBe(0);
  });
});

describe("extractDocxText on a large document (D-054)", () => {
  it("reads a document past mammoth's limit straight from its XML", async () => {
    const para = `<w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr><w:r><w:t>${"Collections ".repeat(170)}</w:t></w:r></w:p>`;
    const xml = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${para.repeat(17_000)}<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Fee</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12%</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
    expect(xml.length).toBeGreaterThan(32 * MB);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "docx-")), "big.docx");
    fs.writeFileSync(file, await zip({ "word/document.xml": xml }));
    const result = await extractDocxText(file);
    expect(result.method).toBe("raw_xml_fallback");
    expect(result.chunks).toHaveLength(17_001);
    expect(result.chunks.at(-1)).toMatchObject({ locator_type: "table", text: "Fee | 12%" });
    fs.rmSync(path.dirname(file), { recursive: true });
  }, 60_000);
});
