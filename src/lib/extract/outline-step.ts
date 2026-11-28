import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Principal } from "@/lib/actions/principal";
import { plainError } from "@/lib/ai-gateway/plain-error";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { document_passages, package_items } from "@/lib/domain/schema";
import { OUTLINE_ACTOR, proposeFromRead } from "./outline-apply";
import { readOutline, type OutlineDeliverable, type OutlineReadResult } from "./outline-read";
import { inDocumentOrder } from "./outline";

/**
 * D-567 stage 4, at ingestion. The outline read (AI-TASK-048) runs on every passage of the package
 * while the other reads run, and its proposal is written once the rows are settled. It never stops
 * a read: a read that fails, or takes longer than its limit, is recorded and the outline stays as it is.
 */

export const OUTLINE_READ_EVENT = "outline.read";
/** Longer than any read of a large package so far; past it the rest of the job goes on without it. */
export const OUTLINE_READ_MS = 150_000;

const fileName = (f: { original_filename: string | null; normalized_display_name: string }) => f.original_filename ?? f.normalized_display_name;

/** Starts the read of every passage of every file but a superseded one. Never rejects. */
export function startOutlineRead(db: Db, gateway: Pick<AiGateway, "generate">, rfp_id: string, correlation_id: string, limit_ms = OUTLINE_READ_MS): Promise<OutlineReadResult> {
  try {
    const files = db.select().from(package_items).where(and(eq(package_items.rfp_id, rfp_id), ne(package_items.version_status, "superseded"))).orderBy(sql`rowid`).all();
    const name = new Map(files.map((f) => [f.package_item_id, fileName(f)]));
    const passages = db
      .select({ id: document_passages.passage_id, file: document_passages.package_item_id, page: document_passages.page, text: document_passages.text })
      .from(document_passages)
      .where(eq(document_passages.rfp_id, rfp_id))
      .orderBy(asc(document_passages.ordinal))
      .all()
      .filter((p) => name.has(p.file));
    if (!passages.length) return Promise.resolve({ status: "not_read", ai_run_id: null, why: "the files have no passages to read" });
    // Passages in file order, each file in its own reading order.
    const order = new Map(files.map((f, i) => [f.package_item_id, i]));
    passages.sort((a, b) => order.get(a.file)! - order.get(b.file)!);
    const pkg = {
      files: files.map((f) => ({ name: fileName(f), type: f.document_type })),
      passages: passages.map((p) => ({ id: p.id, file: name.get(p.file)!, ...(p.page !== null ? { page: p.page } : {}), text: p.text })),
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<OutlineReadResult>((resolve) => {
      timer = setTimeout(() => resolve({ status: "not_read", ai_run_id: null, why: "the read took longer than its limit" }), limit_ms);
      // The limit alone never keeps the server or a test run alive.
      timer.unref?.();
    });
    const read = readOutline(gateway, pkg, { rfp_id, correlation_id }).catch((e): OutlineReadResult => ({ status: "not_read", ai_run_id: null, why: plainError(e) }));
    return Promise.race([read, late]).finally(() => clearTimeout(timer));
  } catch (e) {
    return Promise.resolve({ status: "not_read", ai_run_id: null, why: plainError(e) });
  }
}

export interface OutlineStepResult {
  status: "written" | "unchanged" | "not_read" | "failed";
  message: string;
  ai_run_id: string | null;
  added: number;
  reused: number;
}

/**
 * Writes a finished read into the outline as Signet: the passages each answer covers become the rows
 * read from them, as the rows stand now. Never throws.
 */
export function writeOutlineRead(db: Db, rfp_id: string, correlation_id: string, read: OutlineReadResult): OutlineStepResult {
  const done = (r: OutlineStepResult, extra: Record<string, unknown> = {}) => {
    try {
      recordEvent(db, {
        rfp_id,
        correlation_id,
        event_type: OUTLINE_READ_EVENT,
        actor_id: OUTLINE_ACTOR,
        related_object_type: "rfp",
        related_object_id: rfp_id,
        reason: r.message,
        metadata: { status: r.status, ai_run_id: r.ai_run_id, added: r.added, reused: r.reused, ...extra },
      });
    } catch {
      // The record is not worth stopping the read for.
    }
    return r;
  };
  if (read.status === "not_read") return done({ status: "not_read", message: `The response outline was not read: ${read.why}.`, ai_run_id: read.ai_run_id, added: 0, reused: 0 });
  try {
    const rowsOf = new Map<string, string[]>();
    for (const r of inDocumentOrder(db, rfp_id)) for (const p of r.passage_ids) rowsOf.set(p, [...(rowsOf.get(p) ?? []), r.requirement_id]);
    const deliverables: OutlineDeliverable[] = read.deliverables.map((d) => ({ ...d, items: d.items.map((i) => ({ ...i, covers: [...new Set(i.covers.flatMap((p) => rowsOf.get(p) ?? []))] })) }));
    const items = new Map(db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all().map((f) => [fileName(f), f.package_item_id]));
    const principal: Principal = { person_id: OUTLINE_ACTOR, actor_id: OUTLINE_ACTOR, role: "super_admin", via: "task", correlation_id };
    const r = proposeFromRead(db, principal, rfp_id, deliverables, (f) => items.get(f) ?? null);
    const status = r.ok ? "written" : r.added === 0 && r.message.startsWith("Nothing changed") ? "unchanged" : "failed";
    return done({ status, message: r.message, ai_run_id: read.ai_run_id, added: r.added, reused: r.reused }, { refused: read.refused });
  } catch (e) {
    return done({ status: "failed", message: `The response outline was read but not written: ${plainError(e)}.`, ai_run_id: read.ai_run_id, added: 0, reused: 0 });
  }
}
