import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages, requirements } from "@/lib/domain/schema";
import { textOpenRows } from "@/lib/extract/text-check";
import { bandLine } from "@/lib/ingest/passages/scan-bands";

/**
 * D-197: words read off a scanned page can be misread, numbers most of all, and they aren't the buyer's
 * until a person checks them against the page. Wherever Ask reads such words it gets this mark beside
 * them, in the glossary's words: "read from a scan", how clearly, and whether a person has checked them.
 */

type Read = { source: "picture" | "layer"; confidence: number | null };

/** How the words were read: off the picture, with how clearly, or the scan's own hidden text, which says nothing about itself. */
const how = (r: Read) => (r.source === "picture" && r.confidence != null ? `Read from a scan, ${bandLine(r.confidence)}` : "Read from a scan's own hidden text");

/** A requirement's mark: how its words were read, and whether a person has checked them against the page. */
export const rowScanMark = (r: Read & { open: boolean }): string =>
  `${how(r)}; ${r.open ? "no one has checked its words against the page yet" : "a person checked its words against the page"}`;

/** The page a page chunk holds ("page 3"; a fixture's "3"), or null for a paragraph, table or row. */
export const chunkPage = (kind: string, at: string): number | null => {
  const n = kind === "page" ? /(\d+)$/.exec(at) : null;
  return n ? Number(n[1]) : null;
};

/**
 * Each scanned page of a file, marked as its passages were read: off the picture with how clearly (the mean
 * over that page's passages, by their length), or the scan's own text. A page of real text has no mark.
 */
export function scannedPages(db: Db, package_item_id: string): Map<number, string> {
  const picture = new Map<number, { weight: number; sum: number }>();
  const layer = new Set<number>();
  const passages = db
    .select({ page: document_passages.page, page_end: document_passages.page_end, style: document_passages.style, chars: document_passages.char_count })
    .from(document_passages)
    .where(eq(document_passages.package_item_id, package_item_id))
    .all();
  for (const p of passages) {
    const ocr = p.style.ocr;
    if (!ocr || p.page == null) continue;
    for (let n = p.page; n <= Math.max(p.page, p.page_end ?? p.page); n++) {
      if (ocr.source !== "picture" || ocr.confidence == null) {
        layer.add(n);
        continue;
      }
      const s = picture.get(n) ?? { weight: 0, sum: 0 };
      const w = Math.max(1, p.chars);
      picture.set(n, { weight: s.weight + w, sum: s.sum + ocr.confidence * w });
    }
  }
  const out = new Map<number, string>();
  for (const n of layer) out.set(n, how({ source: "layer", confidence: null }));
  for (const [n, s] of picture) out.set(n, how({ source: "picture", confidence: s.sum / s.weight }));
  return out;
}

/** A search result's mark: only a row still waiting on its check is marked, since a checked row's words are the page's. */
export const UNCHECKED_SCAN = "Read from a scan; no one has checked its words against the page yet";

/** The requirements among `ids` whose words were read from a scan and wait on a person's check against the page. */
export function uncheckedScans(db: Db, ids: readonly string[]): Set<string> {
  const out = new Set<string>();
  if (!ids.length) return out;
  const rfps = new Set(db.select({ rfp_id: requirements.rfp_id }).from(requirements).where(inArray(requirements.requirement_id, [...ids])).all().map((r) => r.rfp_id));
  for (const rfp_id of rfps) for (const id of textOpenRows(db, rfp_id).keys()) if (ids.includes(id)) out.add(id);
  return out;
}
