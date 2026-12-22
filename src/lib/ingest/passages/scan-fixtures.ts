import fs from "node:fs";
import { createCanvas } from "@napi-rs/canvas";

/**
 * Scanned PDFs made on purpose, for the tests and the eval of scanned-page reading: a page of a real PDF
 * drawn to a picture (the way a scanner would give it, optionally skewed, blurred and compressed),
 * and a PDF assembled from such pictures with no text layer, or with a text layer laid over it.
 * Deterministic: the same page and settings always give the same bytes.
 */

export interface DegradeProfile {
  /** Degrees of skew. */
  skew?: number;
  /** Blur in pixels. */
  blur?: number;
  /** JPEG quality 1 to 100. */
  quality?: number;
  /** Fades the ink: 0 to 1, 0 is untouched. */
  fade?: number;
}

/** The scan-like profile the OCR spike used: slight skew, a little blur, hard JPEG. */
export const SCAN_PROFILE: DegradeProfile = { skew: 0.8, blur: 0.8, quality: 55 };
/** A page too blurred to read, for the "couldn't be read" case. */
export const UNREADABLE_PROFILE: DegradeProfile = { skew: 1.5, blur: 6, quality: 30, fade: 0.55 };

export interface PageImage {
  jpeg: Buffer;
  width: number;
  height: number;
}

/** What a PDF page looks like drawn at `dpi`, passed through `degrade`, as a JPEG. */
export async function renderPdfPage(pdfPath: string, pageNumber: number, opts: { dpi?: number; degrade?: DegradeProfile } = {}): Promise<PageImage> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)), isEvalSupported: false, verbosity: 0 } as unknown as Parameters<typeof getDocument>[0]);
  const doc = await task.promise;
  try {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: (opts.dpi ?? 150) / 72 });
    const w = Math.ceil(viewport.width);
    const h = Math.ceil(viewport.height);
    const clean = createCanvas(w, h);
    const ctx = clean.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, w, h);
    // pdf.js draws to @napi-rs/canvas's context in Node; its types name the browser's.
    await page.render({ canvasContext: ctx as never, viewport, canvas: clean as never }).promise;
    const d = opts.degrade;
    if (!d) return { jpeg: clean.toBuffer("image/jpeg", 90), width: w, height: h };
    const out = createCanvas(w, h);
    const o = out.getContext("2d");
    o.fillStyle = "white";
    o.fillRect(0, 0, w, h);
    if (d.blur) o.filter = `blur(${d.blur}px)`;
    o.translate(w / 2, h / 2);
    o.rotate(((d.skew ?? 0) * Math.PI) / 180);
    o.drawImage(clean, -w / 2, -h / 2);
    if (d.fade) {
      o.setTransform(1, 0, 0, 1, 0, 0);
      o.filter = "none";
      o.fillStyle = `rgba(255,255,255,${d.fade})`;
      o.fillRect(0, 0, w, h);
    }
    return { jpeg: out.toBuffer("image/jpeg", d.quality ?? 70), width: w, height: h };
  } finally {
    await task.destroy();
  }
}

export interface FixturePage {
  /** The picture of the page; omit for a page with only text. */
  image?: PageImage;
  /** Where the picture sits, [x, y, width, height] in points; the whole page when left out (a scan). A small box is a logo. */
  box?: [number, number, number, number];
  /** Text drawn on the page: `hidden` lays it invisibly over the picture (an OCR layer); `font` names the font it is drawn in. */
  text?: { str: string; hidden?: boolean; font?: string; x?: number; y?: number };
  /** Lines, boxes and more text, as the PDF's own operators; `/F1` is the font of `text`. */
  draw?: string;
}

const PAGE_W = 612;
const PAGE_H = 792;

/** A PDF of Letter pages, each with its picture (stretched to the page) and optional text, built by hand. */
export function buildPdf(pages: FixturePage[]): Buffer {
  const objects: Buffer[] = [];
  const add = (body: Buffer | string): number => {
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"));
    return objects.length; // object numbers start at 1
  };
  const catalog = add("");
  const tree = add("");
  const kids: number[] = [];
  for (const p of pages) {
    const resources: string[] = [];
    let content = "";
    if (p.image) {
      const img = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${p.image.width} /Height ${p.image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.image.jpeg.length} >>\nstream\n`, "latin1"), p.image.jpeg, Buffer.from("\nendstream", "latin1")]));
      resources.push(`/XObject << /Im0 ${img} 0 R >>`);
      const [x, y, w, h] = p.box ?? [0, 0, PAGE_W, PAGE_H];
      content += `q ${w} 0 0 ${h} ${x} ${y} cm /Im0 Do Q\n`;
    }
    if (p.text) {
      const font = add(`<< /Type /Font /Subtype /Type1 /BaseFont /${p.text.font ?? "Helvetica"} >>`);
      resources.push(`/Font << /F1 ${font} 0 R >>`);
      const esc = p.text.str.replace(/[\\()]/g, (c) => `\\${c}`);
      content += `BT ${p.text.hidden ? "3 Tr" : "0 Tr"} /F1 ${p.text.hidden ? 10 : 12} Tf ${p.text.x ?? 72} ${p.text.y ?? 700} Td (${esc}) Tj ET\n`;
    }
    if (p.draw) content += `${p.draw}\n`;
    const stream = Buffer.from(content, "latin1");
    const contents = add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, "latin1"), stream, Buffer.from("\nendstream", "latin1")]));
    const page = add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contents} 0 R /Resources << ${resources.join(" ")} >> >>`);
    kids.push(page);
  }
  objects[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${tree} 0 R >>`, "latin1");
  objects[tree - 1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`, "latin1");

  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets: number[] = [];
  let at = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(at);
    const obj = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
    parts.push(obj);
    at += obj.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  parts.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(parts);
}
