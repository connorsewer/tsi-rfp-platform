import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { extractPdfText, MAX_PDF_BYTES } from "./pdf";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-guard-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A one-page PDF whose page content is `content`, deflated when `flate` is set. */
function writePdf(name: string, content: Buffer, flate = false): string {
  const stream = flate ? zlib.deflateSync(content, { level: 9 }) : content;
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
    Buffer.concat([Buffer.from(`<< /Length ${stream.length}${flate ? " /Filter /FlateDecode" : ""} >>\nstream\n`), stream, Buffer.from("\nendstream")]),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let at = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(at);
    const obj = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
    parts.push(obj);
    at += obj.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  parts.push(Buffer.from(xref));
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.concat(parts));
  return file;
}

describe("PDF reading guard", () => {
  it("reads a normal PDF's text page by page", async () => {
    const file = writePdf("ok.pdf", Buffer.from("BT /F1 12 Tf 72 720 Td (Describe your data retention policy.) Tj ET"), true);
    const r = await extractPdfText(file);
    expect(r.page_count).toBe(1);
    expect(r.capped).toBe(false);
    expect(r.chunks[0]).toMatchObject({ locator_value: "page 1", text: "Describe your data retention policy." });
  });

  it("refuses a small file that unpacks past the memory ceiling, and the process carries on", async () => {
    // 400 MB of spaces deflates to about 400 KB: the shape of a decompression bomb.
    const bomb = writePdf("bomb.pdf", Buffer.alloc(400 * 1024 * 1024, 0x20), true);
    expect(fs.statSync(bomb).size).toBeLessThan(2 * 1024 * 1024);
    await expect(extractPdfText(bomb, { memoryLimitMb: 96 })).rejects.toThrow(/unpacks to more than the app can read safely/);
    // The next file still reads.
    const ok = await extractPdfText(writePdf("after.pdf", Buffer.from("BT /F1 12 Tf 72 720 Td (Still reading.) Tj ET")));
    expect(ok.chunks[0].text).toBe("Still reading.");
  }, 60_000);

  it("refuses a PDF over the size ceiling before reading it", async () => {
    const file = path.join(dir, "huge.pdf");
    fs.writeFileSync(file, "");
    fs.truncateSync(file, MAX_PDF_BYTES + 1);
    await expect(extractPdfText(file)).rejects.toThrow(/reads PDFs up to 100 MB/);
  });

  it("says a file that isn't a PDF can't be read, without crashing", async () => {
    const file = path.join(dir, "not.pdf");
    fs.writeFileSync(file, "hello");
    await expect(extractPdfText(file)).rejects.toThrow();
  });
});
