import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPdf, renderPdfPage, SCAN_PROFILE, UNREADABLE_PROFILE, type PageImage } from "./scan-fixtures";
import { ocrCachePath, ocrPdfPages, readOcrCache, writeOcrCache } from "./ocr";
import { pdfReader } from "./pdf";
import type { PassageRead } from "./types";

/**
 * Scanned-page reading through the real reader and the real engine, on scans built from pages of the FAU ITN
 * (the same PDF the text reader is checked on, so the text layer is the answer key). One engine start
 * per read: about a second a page.
 */
const FAU = path.join(process.cwd(), "evals/passages/fau-itn-0008/FAU 2027-ITN-0008-AK.pdf");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-read-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const BODY = "The Contractor shall provide the services described in this invitation to negotiate";
let page5: PageImage;
let blurred: PageImage;
const write = (name: string, pages: Parameters<typeof buildPdf>[0]) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, buildPdf(pages));
  return file;
};
const read = (file: string, ocr: "run" | "cached" | false = false, ocrCache?: string): Promise<PassageRead> => pdfReader({ scans: true, ocr, ocrCache }).read(file);
const tokens = (s: string) => s.toLowerCase().split(/\s+/).map((t) => t.replace(/[^a-z0-9]/g, "")).filter(Boolean);

beforeAll(async () => {
  page5 = await renderPdfPage(FAU, 5, { degrade: SCAN_PROFILE });
  blurred = await renderPdfPage(FAU, 5, { degrade: UNREADABLE_PROFILE });
}, 60_000);

describe("finding the scanned pages", () => {
  it("flags no page of a real PDF (zero false alarms on the FAU ITN)", async () => {
    const r = await read(FAU);
    expect(r.page_count).toBe(14);
    expect(r.scans).toMatchObject({ picture: [], layer: [], pending: [], not_read: [] });
  });

  it("holds a page that is only a picture as pending, with nothing invented for it", async () => {
    const r = await read(write("picture.pdf", [{ image: page5 }]));
    expect(r.scans!.pending).toEqual([1]);
    expect(r.passages).toEqual([]);
    expect(r.pages_without_text).toBe(1);
  });

  it("holds a page with a Bates stamp over a picture as pending, and keeps the stamp as it is", async () => {
    const r = await read(write("bates.pdf", [{ image: page5, text: { str: "EXHIBIT 7 - 000123", y: 40 } }]));
    expect(r.scans!.pending).toEqual([1]);
    expect(r.passages.map((p) => p.text)).toEqual(["EXHIBIT 7 - 000123"]);
  });

  it("keeps a scan's own hidden text layer as the words and marks it as a scan's, with no picture read", async () => {
    for (const text of [{ str: BODY, hidden: true }, { str: BODY, font: "GlyphLessFont" }]) {
      const r = await read(write("searchable.pdf", [{ image: page5, text }]));
      expect(r.scans).toMatchObject({ layer: [1], pending: [], picture: [] });
      expect(r.passages[0].text).toBe(BODY);
      expect(r.passages[0].style.ocr).toMatchObject({ source: "layer", confidence: null });
    }
  });

  it("calls an empty page blank, not a scan", async () => {
    const r = await read(write("blank.pdf", [{}, { text: { str: "Hello world, this is a real page of text for the reader." } }]));
    expect(r.scans).toMatchObject({ picture: [], layer: [], pending: [] });
  });
});

describe("reading a scanned page off its picture", () => {
  let scan: PassageRead;
  beforeAll(async () => {
    scan = await read(write("scan.pdf", [{ image: page5 }]), "run");
  }, 120_000);

  it("gets the words, with the engine's sureness on every passage and the doubtful words named", () => {
    expect(scan.scans).toMatchObject({ picture: [1], pending: [], not_read: [], engine: "tesseract-7.0.0-eng-best" });
    expect(scan.reader).toBe("pdfjs-layout@2+tesseract-7.0.0-eng-best");
    expect(scan.scans!.confidence).toBeGreaterThan(85);
    for (const p of scan.passages) {
      expect(p.style.ocr, p.text).toMatchObject({ source: "picture" });
      expect(p.style.ocr!.confidence).toBeGreaterThan(50);
    }
    expect(scan.passages.reduce((n, p) => n + p.chars, 0)).toBe(scan.source_chars);
  });

  it("reads most of the buyer's words and counts every token with a digit", async () => {
    const key = await read(FAU);
    const truth = tokens(key.passages.filter((p) => p.page === 5).map((p) => p.text).join(" "));
    const got = new Map<string, number>();
    for (const t of tokens(scan.passages.map((p) => p.text).join(" "))) got.set(t, (got.get(t) ?? 0) + 1);
    let hit = 0;
    for (const t of truth) {
      if ((got.get(t) ?? 0) <= 0) continue;
      hit++;
      got.set(t, got.get(t)! - 1);
    }
    expect(hit / truth.length).toBeGreaterThan(0.9);
    expect(scan.passages.reduce((n, p) => n + p.style.ocr!.digit_tokens, 0)).toBeGreaterThan(0);
  });

  it("reads the same words again from the cache without the engine, and keeps their passage text", async () => {
    const cache = path.join(dir, "cache", "scan.json");
    const file = path.join(dir, "scan.pdf");
    const ran = await ocrPdfPages(file, [1]);
    writeOcrCache(cache, file, ran.pages);
    expect([...readOcrCache(cache, file).keys()]).toEqual([1]);
    const again = await read(file, "cached", cache);
    expect(again.scans).toMatchObject({ picture: [1], pending: [] });
    expect(again.passages.map((p) => p.text)).toEqual(scan.passages.map((p) => p.text));
    // Without the cache the same read leaves the page pending: it never runs the engine on its own.
    expect((await read(file, "cached", path.join(dir, "cache", "none.json"))).scans!.pending).toEqual([1]);
    // A cache from a different file under the same name is never used.
    fs.writeFileSync(path.join(dir, "other.pdf"), buildPdf([{ image: page5 }, { image: page5 }]));
    expect(readOcrCache(cache, path.join(dir, "other.pdf")).size).toBe(0);
  }, 120_000);

  it("names a page too blurred to read instead of keeping its words", async () => {
    const r = await read(write("blurred.pdf", [{ image: blurred }]), "run");
    expect(r.scans!.not_read).toEqual([{ page: 1, why: "unreadable" }]);
    expect(r.scans!.picture).toEqual([]);
    expect(r.passages).toEqual([]);
  }, 120_000);

  it("never reaches for the network: the engine starts and reads with fetch and sockets taken away", async () => {
    const guard = path.join(dir, "no-network.cjs");
    fs.writeFileSync(
      guard,
      [
        "const boom = () => { throw new Error('network used'); };",
        "globalThis.fetch = boom;",
        "for (const m of ['http', 'https']) { const x = require(m); x.request = boom; x.get = boom; }",
        "require('net').connect = boom; require('net').createConnection = boom; require('dns').lookup = boom;",
      ].join("\n"),
    );
    const r = await ocrPdfPages(path.join(dir, "scan.pdf"), [1], { env: { ...process.env, NODE_OPTIONS: `--require ${guard}` } });
    expect(r.message).toBeNull();
    expect(r.pages[0].words.length).toBeGreaterThan(100);
  }, 120_000);
});

describe("the engine's limits", () => {
  it("ends a page that takes too long and names what wasn't read, keeping the pages already done", async () => {
    const file = write("two.pdf", [{ image: page5 }, { image: page5 }]);
    const r = await ocrPdfPages(file, [1, 2], { pageTimeoutMs: 1_500 });
    expect(r.message).toMatch(/took more than a minute/);
    expect(r.not_read.length).toBeGreaterThan(0);
    expect(r.not_read.every((n) => n.why === "timeout")).toBe(true);
  }, 120_000);

  it("reads only the first pages of a long scan and names the rest", async () => {
    const file = write("two-again.pdf", [{ image: page5 }, { image: page5 }]);
    const r = await ocrPdfPages(file, [1, 2], { maxPages: 1 });
    expect(r.pages.map((p) => p.page)).toEqual([1]);
    expect(r.not_read).toEqual([{ page: 2, why: "page_limit" }]);
  }, 120_000);

  it("ends the engine when its memory passes the limit", async () => {
    const file = write("memory.pdf", [{ image: page5 }]);
    const r = await ocrPdfPages(file, [1], { memoryLimitMb: 1 });
    expect(r.message).toMatch(/more memory than the app allows/);
    expect(r.not_read).toEqual([{ page: 1, why: "memory" }]);
  }, 60_000);

  it("keeps the cache path inside data/ocr", () => {
    expect(ocrCachePath("rfp-1", "item-1", "/d")).toBe("/d/ocr/rfp-1/item-1.json");
  });
});
