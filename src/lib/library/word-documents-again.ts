import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { APPROVED_TRUST } from "@/lib/domain/trust-sets";
import { ensureFts } from "@/lib/retrieve/fts";
import { DOCUMENT_ORIGIN, LIBRARY_FILE_DIR, documentRow, extractDocumentText, type StoredFile } from "@/lib/retrieve/import/documents";
import type { DocumentFacts } from "@/lib/retrieve/import/document-classify";
import { statements, writeRow } from "@/lib/retrieve/import/index";

/** D-638: Word documents read again with today's reader. A person's edited words stay; new text on an approved entry goes back to review. */
export interface WordAgainLine {
  id: string;
  title: string;
  outcome: "changed" | "same" | "edited" | "no file";
  back_to_review: boolean;
}

class DryRun extends Error {}

export async function readWordDocumentsAgain(db: Db, opts: { apply: boolean; storeDir?: string; correlation_id?: string }): Promise<WordAgainLine[]> {
  const storeDir = opts.storeDir ?? LIBRARY_FILE_DIR;
  const rows = db.select().from(content_items).where(eq(content_items.origin, DOCUMENT_ORIGIN)).all();
  const words = rows.filter((r) => {
    const file = (r.metadata as { file?: StoredFile }).file;
    return !!file && /\.docx$/i.test(file.stored);
  });
  const read = new Map<string, Awaited<ReturnType<typeof extractDocumentText>> | null>();
  for (const r of words) {
    const file = path.join(storeDir, path.basename((r.metadata as { file: StoredFile }).file.stored));
    read.set(r.content_item_id, fs.existsSync(file) ? await extractDocumentText(file) : null);
  }
  const lines: WordAgainLine[] = [];
  ensureFts(db);
  const st = statements(db);
  const correlation_id = opts.correlation_id ?? "d638-word-documents-again";
  try {
    db.transaction(() => {
      for (const r of words) {
        const text = read.get(r.content_item_id);
        const line = { id: r.content_item_id, title: r.title, back_to_review: false };
        if (!text || text.status !== "text") {
          lines.push({ ...line, outcome: "no file" });
          continue;
        }
        const m = r.metadata as Record<string, unknown> & { file: StoredFile };
        const fresh = documentRow(factsOf(r.title, m), m.file, text, new Date());
        if (fresh.body === r.content_text_or_reference) {
          lines.push({ ...line, outcome: "same" });
          continue;
        }
        if (m.edited_in_app) {
          lines.push({ ...line, outcome: "edited" });
          continue;
        }
        writeRow(
          db,
          st,
          {
            ...fresh,
            title: r.title,
            trust_status: r.trust_status,
            line_of_business_tags: r.line_of_business_tags,
            domain_tags: r.domain_tags,
            origin_ref: r.origin_ref ?? fresh.origin_ref,
            usage_count: r.usage_count,
            last_used_at: r.last_used_at,
            last_reviewed_at: r.last_reviewed_at,
            next_review_due_at: r.next_review_due_at,
            metadata: m,
          },
          r.content_item_id,
          correlation_id,
        );
        lines.push({ ...line, outcome: "changed", back_to_review: (APPROVED_TRUST as readonly string[]).includes(r.trust_status) });
      }
      if (!opts.apply) throw new DryRun();
    });
  } catch (err) {
    if (!(err instanceof DryRun)) throw err;
  }
  return lines;
}

function factsOf(title: string, m: Record<string, unknown>): DocumentFacts {
  return { ...(m as unknown as DocumentFacts), title };
}
