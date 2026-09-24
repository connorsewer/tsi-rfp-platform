import { NextResponse, type NextRequest } from "next/server";
import { content_items, people } from "@/lib/domain/schema";
import { getDb } from "@/lib/domain/db";
import { csvCell } from "@/lib/export/csv";
import { filterRows, parseLibraryParams, sortRows } from "@/lib/library/facets";
import { loadLibraryRows } from "@/lib/library/load";
import { librarySnippets, searchLibrary } from "@/lib/library/search";
import { actorName } from "@/lib/shell/people";
import { lobText, originLabel, topicLabel, trustLabel, typeLabel } from "@/components/library/labels";
import { plainText } from "@/lib/text/rich";

export const dynamic = "force-dynamic";

/**
 * Library CSV (content-home.md): the set the page shows for the same URL params
 * (search, facets, queue, sort), with the answer text. Open to anyone who can see
 * the library (Connor, 2026-09-22). `csvCell` guards against formula injection.
 */
export function GET(request: NextRequest) {
  const db = getDb();
  const { filters, sort, q } = parseLibraryParams(request.nextUrl.searchParams);
  const now = new Date();
  let rows = loadLibraryRows(db);
  let snippets = new Map<string, string>();
  if (q) {
    // L-09: every match, not the top 200, so the file holds what the page counts.
    const hits = searchLibrary(db, q, { snippets: 0 });
    const rank = new Map(hits.map((h) => [h.id, h.rank]));
    rows = rows.filter((r) => rank.has(r.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  }
  rows = filterRows(rows, filters, now);
  if (sort || !q) rows = sortRows(rows, sort ?? "used");
  if (q) snippets = new Map(Object.entries(librarySnippets(db, q, rows.map((r) => r.id), { marks: false })));

  const full = new Map(
    db
      .select({ id: content_items.content_item_id, title: content_items.title, body: content_items.content_text_or_reference, ref: content_items.origin_ref })
      .from(content_items)
      .all()
      .map((r) => [r.id, r]),
  );

  // Owners are people ids (the SME map); the CSV carries their names (audit L-11).
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));

  const header = ["Title", "Answer", "Trust", "Topic", "Line of business", "Used", "Last used", "Last reviewed", "Owner", "Origin", "Origin reference", "Type", "Length", "Id", ...(q ? ["Why it matched"] : [])];
  const lines = [header.map(csvCell).join(",")];
  for (const r of rows) {
    const f = full.get(r.id);
    lines.push(
      [
        f?.title ?? r.title,
        plainText(f?.body ?? ""),
        trustLabel(r.trust),
        r.topic.map(topicLabel).join("; ") || "No topic",
        lobText(r.lob),
        r.used ?? "",
        r.lastUsed ?? "",
        r.lastReviewed ?? "",
        r.owner ? actorName(r.owner, roster) : "",
        originLabel(r.origin),
        f?.ref ?? "",
        typeLabel(r.type),
        r.length,
        r.id,
        ...(q ? [snippets.get(r.id) ?? ""] : []),
      ]
        .map(csvCell)
        .join(","),
    );
  }

  const stamp = now.toISOString().slice(0, 10);
  // BOM so Excel reads UTF-8 (curly quotes, accents in answers).
  return new NextResponse(`﻿${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="tsi-library-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
