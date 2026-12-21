import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, workflow_events } from "@/lib/domain/schema";
import { rawClient } from "@/lib/retrieve/fts";
import { txDb } from "@/lib/domain/tx";
import { recordEvent } from "@/lib/domain/events";
import { clearHeldMatches } from "./held-matches";

/**
 * D-145. A super admin erases a library entry that is junk: an import artefact, a test, a copy
 * nobody should ever draft from. Retiring (trust "archived") keeps it searchable in the Library
 * and out of drafting; deleting removes it and what hangs off it (its versions, meaning vectors,
 * trust ledger, fact links, search index row, open review links and pending Word changes, and the
 * copies folded into it), so no search, retrieval, agent or Insights count can reach it again.
 *
 * What stays: RFP answers that cited it keep their words; their frozen source sets name an entry
 * that no longer exists, which the evidence panel shows as gone and a revision drafts without.
 * A required form it was attached to goes back to needing a file. One `content.deleted` event per
 * entry says who, when and what title, and carries the entry's origin so a re-import of the same
 * export leaves it out.
 */

export const DELETE_WORD = "delete";

export interface ContentDeletePreview {
  content_item_id: string;
  title: string;
  /** Folded copies of this entry that go with it. */
  folded: Array<{ content_item_id: string; title: string }>;
  goes: Array<{ label: string; count: number }>;
  /** Answers in RFPs that cite it; they keep their words. */
  cited_by: number;
}

const ONE: Record<string, string> = {
  "earlier versions": "earlier version",
  "trust decisions": "trust decision",
  "open review links": "open review link",
  "required forms it was attached to (they will need a file again)": "required form it was attached to (it will need a file again)",
};

function foldedInto(db: Db, id: string) {
  return db.all<{ content_item_id: string; title: string }>(sql`select content_item_id, title from content_items where json_extract(metadata, '$.refine.duplicate_of') = ${id}`);
}

export function contentDeletePreview(db: Db, content_item_id: string): ContentDeletePreview | null {
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
  if (!item) return null;
  const folded = foldedInto(db, content_item_id);
  const ids = [content_item_id, ...folded.map((f) => f.content_item_id)];
  const list = sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  );
  const n = (q: ReturnType<typeof sql>) => db.all<{ n: number }>(q)[0]?.n ?? 0;
  const goes = [
    { label: folded.length === 1 ? "folded copy" : "folded copies", count: folded.length },
    {
      label: "earlier versions",
      count: n(sql`select count(*) as n from content_item_versions where content_item_id in (${list})`),
    },
    {
      label: "trust decisions",
      count: n(sql`select count(*) as n from verification_ledger where content_item_id in (${list})`),
    },
    {
      label: "open review links",
      count: n(sql`select count(*) as n from review_requests where target_type = 'content_item' and status = 'open' and target_id in (${list})`),
    },
    {
      label: "required forms it was attached to (they will need a file again)",
      count: n(sql`select count(*) as n from required_artifacts where content_item_id in (${list})`),
    },
  ]
    .filter((g) => g.count > 0)
    .map((g) => (g.count === 1 ? { ...g, label: ONE[g.label] ?? g.label } : g));
  const cited_by = n(sql`select count(distinct r.response_item_id) as n from response_items r, json_each(r.source_content_item_ids) j where j.value in (${list})`);
  return { content_item_id, title: item.title, folded, goes, cited_by };
}

export type DeleteResult = { ok: true; message: string; deleted: string[] } | { ok: false; message: string };

/** Everything but the entries' own rows, and the rows. No event: callers record one. G-11b erases a person's resumes and bios with it. */
export function erase(db: Db, ids: string[]): Array<{ stored: string }> {
  if (!ids.length) return [];
  const list = sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  );
  const files = db
    .select({ metadata: content_items.metadata })
    .from(content_items)
    .where(inArray(content_items.content_item_id, ids))
    .all()
    .flatMap(({ metadata }) => {
      const m = metadata as { file?: { stored?: unknown }; images?: unknown };
      const images = Array.isArray(m.images) ? m.images : [];
      return [m.file?.stored, ...images.map((i) => (typeof i === "string" ? i : (i as { stored?: unknown } | null)?.stored))].filter((s): s is string => typeof s === "string" && s.length > 0);
    });
  db.transaction((tx) => {
    const t = txDb(tx);
    for (const table of ["content_item_versions", "verification_ledger", "content_embeddings", "fact_links", "library_company_reads"]) t.run(sql`delete from ${sql.identifier(table)} where content_item_id in (${list})`);
    t.run(sql`delete from review_requests where target_type = 'content_item' and target_id in (${list})`);
    for (const table of ["proposed_changes", "document_import_changes"]) t.run(sql`delete from ${sql.identifier(table)} where target_type = 'content_item' and target_id in (${list})`);
    t.run(sql`update required_artifacts set content_item_id = null, provided = 0, provided_by = null, provided_at = null where content_item_id in (${list})`);
    // D-152: what TSI sent stays; it just stops counting for an entry that is gone.
    t.run(sql`update shipped_answers set content_item_id = null, match = null, match_score = null where content_item_id in (${list})`);
    t.run(sql`delete from content_items where content_item_id in (${list})`);
    // The Inbox's stored matches hold entries' words.
    clearHeldMatches(db);
  });
  const client = rawClient(db);
  const fts = client.prepare(`select 1 from sqlite_master where name = 'content_fts'`).get();
  if (fts) {
    const del = client.prepare(`DELETE FROM content_fts WHERE content_item_id = ?`);
    for (const id of ids) del.run(id);
  }
  // A stored file is named by its hash, so another entry may hold the same one: remove only what nothing else names.
  const orphans = [...new Set(files)].filter((f) => !db.all(sql`select 1 from content_items where instr(metadata, ${f}) > 0 limit 1`).length);
  return orphans.map((stored) => ({ stored }));
}

/** Removes stored files nothing names any more; run after the transaction that erased their entries commits. */
export function removeFiles(files: Array<{ stored: string }>, libraryDir: string | null) {
  if (!libraryDir) return;
  const root = path.resolve(libraryDir);
  for (const { stored } of files) {
    const p = path.resolve(root, path.basename(stored));
    if (p.startsWith(root + path.sep)) fs.rmSync(p, { force: true });
  }
}

export function deleteContentItem(
  db: Db,
  input: { content_item_id: string; confirm: string; actor_id: string },
  /** Where library files live. Null leaves files alone (tests, copies of the database). */
  libraryDir: string | null = path.join(process.cwd(), "data", "library"),
): DeleteResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const preview = contentDeletePreview(db, input.content_item_id);
  if (!preview) return { ok: false, message: "No such library entry." };
  if (input.confirm.trim().toLowerCase() !== DELETE_WORD) return { ok: false, message: `Type "${DELETE_WORD}" to confirm.` };
  const ids = [preview.content_item_id, ...preview.folded.map((f) => f.content_item_id)];
  const rows = db.select().from(content_items).where(inArray(content_items.content_item_id, ids)).all();
  const files = erase(db, ids);
  for (const r of rows) {
    recordEvent(db, {
      correlation_id: `content-delete-${preview.content_item_id}`,
      event_type: "content.deleted",
      previous_state: r.trust_status,
      actor_type: "user",
      actor_id: input.actor_id,
      reason: r.content_item_id === preview.content_item_id ? `Deleted "${r.title}".` : `Deleted with "${preview.title}", which it was folded into.`,
      related_object_type: "content_item",
      related_object_id: r.content_item_id,
      metadata: {
        title: r.title,
        origin: r.origin,
        origin_ref: r.origin_ref,
        content_hash: r.content_hash,
        ...(r.content_item_id === preview.content_item_id ? {} : { folded_into: preview.content_item_id }),
      },
    });
  }
  removeFiles(files, libraryDir);
  const also = preview.folded.length ? ` and ${preview.folded.length} folded ${preview.folded.length === 1 ? "copy" : "copies"}` : "";
  return {
    ok: true,
    message: `Deleted "${preview.title}"${also}.`,
    deleted: ids,
  };
}

/**
 * After a library import: an entry a person deleted comes back from the same export row, so it is
 * erased again, matched by origin and origin id. Entries made in the app have no export row to return from.
 */
/** How an erased entry's export row is remembered without naming anyone. */
export const refDigest = (origin_ref: string) => createHash("sha256").update(origin_ref).digest("hex");

export function reapplyLibraryDeletes(db: Db): number {
  const gone = db.all<{ origin: string | null; origin_ref: string | null }>(
    sql`select json_extract(metadata, '$.origin') as origin, json_extract(metadata, '$.origin_ref') as origin_ref
        from ${workflow_events} where ${workflow_events.event_type} = 'content.deleted'`,
  );
  const ids = new Set<string>();
  for (const g of gone) {
    if (!g.origin || !g.origin_ref) continue;
    for (const r of db.all<{ id: string }>(sql`select content_item_id as id from content_items where origin = ${g.origin} and origin_ref = ${g.origin_ref}`)) ids.add(r.id);
  }
  // An erased person's resumes and bios, listed by a digest of their export row so the record never names them.
  const erased = db
    .all<{ list: string | null }>(sql`select json_extract(metadata, '$.library_deletes') as list from ${workflow_events} where ${workflow_events.event_type} = 'person.erased'`)
    .flatMap((r) => (r.list ? (JSON.parse(r.list) as Array<{ origin: string; ref_sha256: string }>) : []));
  for (const origin of new Set(erased.map((e) => e.origin))) {
    const digests = new Set(erased.filter((e) => e.origin === origin).map((e) => e.ref_sha256));
    for (const r of db.all<{ id: string; ref: string | null }>(sql`select content_item_id as id, origin_ref as ref from content_items where origin = ${origin} and origin_ref is not null`))
      if (r.ref && digests.has(refDigest(r.ref))) ids.add(r.id);
  }
  erase(db, [...ids]);
  return ids.size;
}
