import { diffWords } from "diff";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, requirements, response_items } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { documentImport } from "./upload";
import { displayMarkers } from "./word-tags";

export type DiffPart = { kind: "same" | "add" | "del"; text: string };

export interface ChangeRow {
  change_id: string;
  target_type: "response_item" | "content_item";
  label: string;
  question: string;
  href: string;
  base_version: number;
  current_version: number;
  authors: string[];
  decision: "pending" | "accepted" | "rejected";
  decided: string | null;
  result_version: number | null;
  parts: DiffPart[];
  /** What the app holds now, when it moved on after the download. */
  current_text: string | null;
}

/** An upload and its changes, ready to read: word-level diffs from the exported version to the document's words. */
export function changesView(db: Db, document_import_id: string) {
  const found = documentImport(db, document_import_id);
  if (!found) return null;
  const { import: imp, changes } = found;
  const reqIds = changes.filter((c) => c.target_type === "response_item").map((c) => c.target_id);
  const itemIds = changes.filter((c) => c.target_type === "content_item").map((c) => c.target_id);
  const reqs = new Map((reqIds.length ? db.select().from(requirements).where(inArray(requirements.requirement_id, reqIds)).all() : []).map((r) => [r.requirement_id, r]));
  const items = new Map((itemIds.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, itemIds)).all() : []).map((c) => [c.content_item_id, c]));

  const rows: ChangeRow[] = changes.map((c) => {
    const base = c.base_text;
    const diff = diffWords(displayMarkers(base, base), displayMarkers(c.uploaded_text, base));
    const parts: DiffPart[] = diff.map((d) => ({ kind: d.added ? "add" : d.removed ? "del" : "same", text: d.value }));
    let label = "", question = "", href = "", current_text: string | null = null;
    if (c.target_type === "response_item") {
      const r = reqs.get(c.target_id);
      label = r?.source_label ?? "Answer";
      question = r?.requirement_text ?? "";
      href = r ? `/rfps/${r.rfp_id}/drafting?requirement=${r.requirement_id}` : "#";
      if (c.decision === "pending" && c.current_version > c.base_version) {
        const now = db.select().from(response_items).where(eq(response_items.requirement_id, c.target_id)).all().sort((a, b) => b.version - a.version)[0];
        current_text = now ? displayMarkers(now.response_text, base) : null;
      }
    } else {
      const it = items.get(c.target_id);
      label = "Entry";
      question = it?.title ?? "";
      href = `/content/${c.target_id}`;
      if (c.decision === "pending" && it && it.version > c.base_version) current_text = it.content_text_or_reference;
    }
    return {
      change_id: c.document_import_change_id,
      target_type: c.target_type,
      label,
      question,
      href,
      base_version: c.base_version,
      current_version: c.target_type === "content_item" ? (items.get(c.target_id)?.version ?? c.current_version) : c.current_version,
      authors: c.authors,
      decision: c.decision,
      decided: c.decided_by ? actorName(c.decided_by) : null,
      result_version: c.result_version,
      parts,
      current_text,
    };
  });
  return { import: { ...imp, uploaded_by_name: actorName(imp.uploaded_by) }, rows };
}

export type ChangesView = NonNullable<ReturnType<typeof changesView>>;
