import fs from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { content_items, exhibit_versions, rfp_exhibits } from "@/lib/domain/schema";
import { ensureFts, indexContentItem, metadataTagText, tagText } from "@/lib/retrieve/fts";
import { LIBRARY_FILE_DIR } from "@/lib/retrieve/import/documents";
import { DISPLAY_DIR, displayBytes, hasDisplayCopy, makeDisplayCopy } from "./display";
import { readPicture } from "./picture-read";
import { answerImageShas, readOf } from "./reads";

/**
 * D-234. The pictures already on the volume, from before display copies and reads existed: the
 * library answers' pictures (D-045) and the exhibits' PNG and JPEG versions. Additive only: it writes
 * display copies, `picture_reads` rows and the search index of the answers whose pictures it read; it
 * changes no library entry, exhibit or file. Run by a person (`scripts/backfill-pictures.ts`).
 */

export interface Picture {
  sha256: string;
  file: string;
  mime: string;
  name: string;
  /** The library answers that carry it (their search index is rebuilt once it is read). */
  items: string[];
  rfp_id: string | null;
}

const LIBRARY_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };

/** Every PNG and JPEG on the volume that the library or an exhibit uses, once per sha256. */
export function picturesOnVolume(db: Db, opts: { libraryDir?: string } = {}): Picture[] {
  const out = new Map<string, Picture>();
  const items = db
    .select({ id: content_items.content_item_id, title: content_items.title, metadata: content_items.metadata })
    .from(content_items)
    .where(sql`json_extract(${content_items.metadata}, '$.images') IS NOT NULL`)
    .all();
  for (const item of items) {
    const images = ((item.metadata as { images?: unknown }).images ?? []) as ({ stored?: unknown } | null)[];
    for (const sha of answerImageShas(item.metadata)) {
      const stored = images.map((i) => i?.stored).find((s): s is string => typeof s === "string" && s.startsWith(sha))!;
      const mime = LIBRARY_MIME[path.extname(stored).toLowerCase()];
      if (!mime) continue;
      const have = out.get(sha);
      if (have) {
        if (!have.items.includes(item.id)) have.items.push(item.id);
        continue;
      }
      out.set(sha, { sha256: sha, file: path.join(opts.libraryDir ?? LIBRARY_FILE_DIR, stored), mime, name: item.title, items: [item.id], rfp_id: null });
    }
  }
  const rfpOf = new Map(db.select({ exhibit_id: rfp_exhibits.exhibit_id, rfp_id: rfp_exhibits.rfp_id }).from(rfp_exhibits).all().map((e) => [e.exhibit_id, e.rfp_id]));
  for (const v of db.select().from(exhibit_versions).all()) {
    if (!hasDisplayCopy(v.mime) || out.has(v.sha256)) continue;
    const rfp_id = rfpOf.get(v.exhibit_id) ?? null;
    out.set(v.sha256, { sha256: v.sha256, file: v.stored_path, mime: v.mime, name: v.name, items: [], rfp_id });
  }
  return [...out.values()];
}

export interface BackfillPlan {
  pictures: number;
  missing: number;
  copies_to_make: number;
  to_read: number;
}

/** What a run would do, without doing it. */
export function planBackfill(db: Db, pictures: Picture[], opts: { displayDir?: string } = {}): BackfillPlan {
  let missing = 0;
  let copies = 0;
  let reads = 0;
  for (const p of pictures) {
    if (!fs.existsSync(p.file)) {
      missing++;
      continue;
    }
    if (!displayBytes(p.sha256, opts.displayDir ?? DISPLAY_DIR)) copies++;
    if (!readOf(db, p.sha256)) reads++;
  }
  return { pictures: pictures.length, missing, copies_to_make: copies, to_read: reads };
}

export interface BackfillResult {
  copies: number;
  read: number;
  failed: number;
  skipped: number;
  /** Set when the run stopped at its cap or a spend limit. */
  stopped: string | null;
}

/**
 * Makes the missing display copies and, with `read`, reads the pictures not read yet, one at a time,
 * charged to the system, stopping at `limit` reads or once `maxUsd` is spent. A failed read is kept
 * and not tried again; rerun to continue after a stop.
 */
export async function runBackfill(
  db: Db,
  pictures: Picture[],
  opts: { gateway?: Pick<AiGateway, "generate">; read: boolean; limit?: number; maxUsd: number; displayDir?: string; onProgress?: (line: string) => void },
): Promise<BackfillResult> {
  const r: BackfillResult = { copies: 0, read: 0, failed: 0, skipped: 0, stopped: null };
  let spent = 0;
  let tried = 0;
  for (const p of pictures) {
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(p.file);
    } catch {
      r.skipped++;
      continue;
    }
    const dir = opts.displayDir ?? DISPLAY_DIR;
    if (!displayBytes(p.sha256, dir)) {
      if (await makeDisplayCopy(bytes, p.sha256, p.mime, dir)) r.copies++;
      else {
        r.skipped++;
        continue;
      }
    }
    if (!opts.read || !opts.gateway || readOf(db, p.sha256)) continue;
    if (opts.limit !== undefined && tried >= opts.limit) {
      r.stopped = `Stopped at ${opts.limit} reads.`;
      break;
    }
    if (spent >= opts.maxUsd) {
      r.stopped = `Stopped at $${opts.maxUsd.toFixed(2)}.`;
      break;
    }
    tried++;
    const out = await readPicture(db, opts.gateway, { sha256: p.sha256, bytes, mime: p.mime, name: p.name, rfp_id: p.rfp_id, spend_owner: "system", displayDir: dir });
    spent += costOf(db, out.read?.ai_run_id);
    if (out.status === "read") {
      r.read++;
      for (const id of p.items) reindex(db, id);
    } else if (out.read) r.failed++;
    else {
      // A spend limit refused it: nothing more will go through now.
      r.stopped = out.message ?? "A spend limit stopped the run.";
      break;
    }
    opts.onProgress?.(`${tried}. ${p.name}: ${out.status === "read" ? out.read?.description : out.message}`);
  }
  return r;
}

function costOf(db: Db, ai_run_id: string | null | undefined): number {
  if (!ai_run_id) return 0;
  const row = db.all<{ cost_usd: number | null }>(sql`SELECT cost_usd FROM ai_runs WHERE ai_run_id = ${ai_run_id}`)[0];
  return row?.cost_usd ?? 0;
}

/** The answer's search entry again, now with its pictures' words. */
function reindex(db: Db, content_item_id: string): void {
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
  if (!item) return;
  ensureFts(db);
  indexContentItem(db, {
    content_item_id,
    title: item.title,
    body: item.content_text_or_reference,
    tags: tagText(metadataTagText(item.metadata), item.line_of_business_tags, item.domain_tags),
  });
}
