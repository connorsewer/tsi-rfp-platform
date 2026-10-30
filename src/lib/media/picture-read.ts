import { randomUUID } from "node:crypto";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { SpendCeilingError } from "@/lib/ai-gateway/contracts";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { pictureReaderTask } from "@/lib/ai-gateway/tasks/picture-reader";
import type { Db } from "@/lib/domain/db";
import { picture_reads } from "@/lib/domain/schema";
import { makeDisplayCopy } from "./display";
import { readOf, type PictureRead } from "./reads";

export { pictureReadOn, readOf, readsOf, describedAs, readText, type PictureRead } from "./reads";

/**
 * D-234. The AI reads each picture once (AI-TASK-038), on its display copy, and the read is kept by
 * the picture's sha256: the same bytes in another answer or another RFP cost nothing. A read counts
 * against the allowance like any AI call, charged to whoever added the picture (or the system, for
 * the backfill). A read that fails keeps its sentence and isn't tried again on its own.
 */

export type ReadOutcome = { status: "read" | "already" | "failed" | "skipped"; read: PictureRead | null; message?: string };

/**
 * Reads one picture unless it has been read (or tried) before. `skipped`: not a PNG or JPEG, or it
 * doesn't decode, so there's nothing to look at. A spend limit refuses the read without keeping a row,
 * so it can be read once there is room.
 */
export async function readPicture(
  db: Db,
  gateway: Pick<AiGateway, "generate">,
  p: { sha256: string; bytes: Buffer; mime: string; name: string; rfp_id: string | null; spend_owner?: string; displayDir?: string },
): Promise<ReadOutcome> {
  const had = readOf(db, p.sha256);
  if (had) return { status: "already", read: had };
  const display = await makeDisplayCopy(p.bytes, p.sha256, p.mime, p.displayDir);
  if (!display) return { status: "skipped", read: null, message: "Only PNG and JPEG pictures are read." };
  const now = new Date().toISOString();
  try {
    const run = await gateway.generate(
      pictureReaderTask,
      { name: p.name, image: { data: display, mediaType: "image/webp" } },
      { rfp_id: p.rfp_id, correlation_id: randomUUID(), ...(p.spend_owner ? { spend_owner: p.spend_owner } : {}) },
    );
    const out = run.output;
    const ok = out.status === "ok" && out.result;
    const row: PictureRead = ok
      ? { sha256: p.sha256, status: "read", description: out.result!.description.trim() || null, words: out.result!.words.trim() || null, ai_run_id: run.ai_run_id, message: null, read_at: now }
      : { sha256: p.sha256, status: "failed", description: null, words: null, ai_run_id: run.ai_run_id, message: out.failure?.summary ?? "The AI could not read the picture.", read_at: now };
    db.insert(picture_reads).values(row).onConflictDoNothing().run();
    return { status: ok ? "read" : "failed", read: readOf(db, p.sha256), message: row.message ?? undefined };
  } catch (err) {
    const message = plainError(err);
    if (err instanceof SpendCeilingError) return { status: "failed", read: null, message };
    const ai_run_id = (err as { ai_run_id?: unknown }).ai_run_id;
    db.insert(picture_reads)
      .values({ sha256: p.sha256, status: "failed", description: null, words: null, ai_run_id: typeof ai_run_id === "string" ? ai_run_id : null, message, read_at: now })
      .onConflictDoNothing()
      .run();
    return { status: "failed", read: readOf(db, p.sha256), message };
  }
}
