import { and, eq, gte, inArray, lt } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages } from "@/lib/domain/schema";

/** How far back a numbered item looks for the bulleted line its list sits under. */
const LOOK_BACK = 40;

/** "1", "12" or "b": a list's own number, not an outline number such as "2.3.1". */
const listNumber = (label: string | null) => !!label && /^(\d{1,2}|[a-z]|[A-Z])$/.test(label);

type Style = { bullet?: boolean; list?: { ordered: boolean } };
const bulleted = (s: Style) => !!s.bullet || (!!s.list && !s.list.ordered);

/**
 * The questions the RFP set as a bulleted item, by their first passage, so they take TSI Question Bullet:
 * a typed "•" or a Word bullet list, or a numbered item of a list that sits under a bulleted line
 * (Joana, Maryland 2026-11-25: "• Section 2.3.2 ..." then "1. Describe ...", "2. Describe ..."). Every
 * question of that list takes the bullet, so the form prints the same way throughout.
 */
export function bulletRows(db: Db, rows: Array<{ requirement_id: string; kind: string; passage_ids: string[] }>): Set<string> {
  const first = new Map(rows.filter((r) => r.kind === "question" && r.passage_ids.length).map((r) => [r.passage_ids[0], r.requirement_id] as const));
  const out = new Set<string>();
  const ids = [...first.keys()];
  const numbered: Array<{ passage_id: string; package_item_id: string; ordinal: number }> = [];
  for (let i = 0; i < ids.length; i += 500) {
    const passages = db
      .select({ passage_id: document_passages.passage_id, package_item_id: document_passages.package_item_id, ordinal: document_passages.ordinal, label: document_passages.label, style: document_passages.style })
      .from(document_passages)
      .where(inArray(document_passages.passage_id, ids.slice(i, i + 500)))
      .all();
    for (const p of passages) {
      if (bulleted(p.style)) out.add(first.get(p.passage_id)!);
      else if (listNumber(p.label)) numbered.push(p);
    }
  }
  for (const p of numbered) if (underBullet(db, p)) out.add(first.get(p.passage_id)!);
  return out;
}

/**
 * Whether a numbered item's list sits under a bulleted line: going back past the list's other
 * numbered items, the first other line is bulleted. Anything else in between (a heading, a plain
 * paragraph) ends the search, so a numbered list after a plain line keeps its look.
 */
function underBullet(db: Db, p: { package_item_id: string; ordinal: number }): boolean {
  const before = db
    .select({ label: document_passages.label, style: document_passages.style })
    .from(document_passages)
    .where(and(eq(document_passages.package_item_id, p.package_item_id), lt(document_passages.ordinal, p.ordinal), gte(document_passages.ordinal, p.ordinal - LOOK_BACK)))
    .orderBy(document_passages.ordinal)
    .all()
    .reverse();
  for (const b of before) {
    if (bulleted(b.style)) return true;
    if (!listNumber(b.label)) return false;
  }
  return false;
}
