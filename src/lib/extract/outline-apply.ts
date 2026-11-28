import { and, eq, isNull, ne } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { requirement_links, requirements } from "@/lib/domain/schema";
import { onMatrix } from "@/lib/export/matrix";
import type { FixedPartType } from "@/lib/response/kinds";
import { outline, type Outline, type OutlineItem as StoredItem } from "@/lib/response/outline";
import { applyOutlineOps, type OutlineOp, type OutlineResult, type Ref } from "@/lib/response/outline-ops";
import { proposeOutline } from "./outline-proposal";
import type { OutlineDeliverable, OutlineItem } from "./outline-read";

/**
 * D-567 stage 4. Signet's outline proposal written into the RFP's outline as one change, all or
 * none, that one Undo takes back. It builds on the outline as it stands:
 * - an answer reuses the item that already holds its question's draft, and a section or fixed part
 *   reuses one of the same words in the same document, or a fixed part one of the same type when a
 *   document holds only one of that type (a title page, a matrix), so nothing is set out twice;
 * - an item a person or Ask set out (`by: "person"`) is never moved, retyped or uncovered: Signet
 *   only adds rows to it;
 * - once the outline is stored, what is in it stays where it is, and new items go after the items
 *   already beside them;
 * - an item read from the rows and not matched stays where it is.
 * Covers hold only rows the matrix takes: questions and instructions still on the list.
 */

export const OUTLINE_ACTOR = "extract.outline";

/** What the outline needs to know about each RFP row a cover names. */
export interface RowFacts {
  kind: string;
  ordinal: number;
}

export interface OutlinePlan {
  ops: OutlineOp[];
  /** Items matched to ones already in the outline, and items added. */
  reused: number;
  added: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();

/** The same words, a printed label before them aside ("B Tab B Technical Response" is "Tab B Technical Response"). */
export function sameWords(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  return !!x && !!y && (x === y || x.endsWith(` ${y}`) || y.endsWith(` ${x}`));
}

/** Fixed part types a document can hold more than one of: these match only by their words. */
const MANY = new Set<FixedPartType>(["other", "form", "exhibit", "attachment", "lead_in", "page_break"]);

/** A position past the end: `applyOutlineOps` puts the item after its siblings. */
const AFTER = 1_000_000;

const takes = (rows: ReadonlyMap<string, RowFacts>) => (id: string) => {
  const r = rows.get(id);
  return !!r && onMatrix({ kind: r.kind as never });
};

export function outlineOpsFor(proposal: OutlineDeliverable[], current: Outline, rows: ReadonlyMap<string, RowFacts>, packageItem: (fileName: string) => string | null): OutlinePlan {
  const ops: OutlineOp[] = [];
  let reused = 0;
  let added = 0;
  const onRows = takes(rows);
  const answerFor = new Map(current.deliverables.flatMap((d) => d.items).filter((i) => i.kind === "answer" && i.requirement_id).map((i) => [i.requirement_id!, i]));
  const usedItems = new Set<string>();
  const usedQuestions = new Set<string>();
  const usedDeliverables = new Set<string>();
  let n = 0;

  for (const d of proposal) {
    // The document: one of the same kind and name, else the narrative read from the rows, else a new one.
    const free = current.deliverables.filter((x) => !usedDeliverables.has(x.id) && x.kind === d.kind);
    const existing = free.find((x) => sameWords(x.name, d.name)) ?? (d.kind === "narrative_word" ? free[0] : undefined);
    let dref: Ref;
    if (existing) {
      usedDeliverables.add(existing.id);
      dref = { id: existing.id };
    } else {
      const key = `d${n++}`;
      ops.push({ op: "add_deliverable", key, kind: d.kind, name: d.name, source_package_item_id: d.file === null ? null : packageItem(d.file) });
      dref = { key };
    }
    const here = existing?.items ?? [];
    const hasChildren = new Set(d.items.map((i) => i.parent).filter((p): p is string => p !== null));
    const children = new Map<string | null, OutlineItem[]>();
    for (const i of d.items) children.set(i.parent, [...(children.get(i.parent) ?? []), i]);
    const placedAs = new Map<string, { ref: Ref; stored: StoredItem | null }>();

    const walk = (parent: string | null) => {
      const up = parent === null ? null : placedAs.get(parent)!;
      [...(children.get(parent) ?? [])]
        .sort((a, b) => a.order - b.order)
        .forEach((i, index) => {
          // Only a section holds items, and a fixed part says what it holds.
          const kind = hasChildren.has(i.id) ? "section" : i.kind;
          const fixed_type: FixedPartType | null = kind === "fixed_part" ? (i.fixed_type ?? "other") : null;
          // An answer keeps its draft on its first question not already holding another answer's.
          let covers = kind === "answer" || kind === "grid" ? [...new Set(i.covers)].filter(onRows) : [];
          const question =
            kind === "answer" ? covers.filter((id) => rows.get(id)!.kind === "question" && !usedQuestions.has(id)).sort((a, b) => rows.get(a)!.ordinal - rows.get(b)!.ordinal)[0] : undefined;
          if (kind === "answer") covers = covers.filter((id) => id === question || !usedQuestions.has(id));
          if (question) usedQuestions.add(question);

          const found =
            kind === "answer" && question
              ? answerFor.get(question)
              : here.find((x) => !usedItems.has(x.id) && x.kind === kind && sameWords(x.words, i.words)) ??
                (kind === "fixed_part" && fixed_type && !MANY.has(fixed_type) ? here.find((x) => !usedItems.has(x.id) && x.kind === kind && x.fixed_type === fixed_type) : undefined);
          const match = found && !usedItems.has(found.id) ? found : undefined;
          const parentRef = up ? up.ref : null;
          // In a stored outline, new items go after the ones already beside them.
          const position = current.stored && (up === null ? !!existing : !!up.stored) ? AFTER : index;

          if (match) {
            usedItems.add(match.id);
            reused++;
            placedAs.set(i.id, { ref: { id: match.id }, stored: match });
            if (!current.stored && match.by !== "person") ops.push({ op: "move", item: { id: match.id }, parent: parentRef, position, deliverable: dref });
            const more = covers.filter((id) => id !== match.requirement_id && !match.covers.includes(id));
            if (more.length && (match.kind === "answer" || match.kind === "grid")) ops.push({ op: "cover", item: { id: match.id }, requirement_ids: more });
            return walk(i.id);
          }
          const key = `i${n++}`;
          added++;
          placedAs.set(i.id, { ref: { key }, stored: null });
          const rest = covers.filter((id) => id !== question);
          ops.push({
            op: "add",
            key,
            deliverable: dref,
            parent: parentRef,
            position,
            kind,
            words: i.words,
            print_words: i.print_words,
            ...(fixed_type ? { fixed_type } : {}),
            ...(question ? { requirement_id: question } : {}),
            ...(rest.length ? { covers: rest } : {}),
          });
          walk(i.id);
        });
    };
    walk(null);
  }
  return { ops, reused, added };
}

/** Rows already placed: rows a link sends to an answer, and rows an answer or grid someone set out holds. */
function placedRows(db: Db, current: Outline): Set<string> {
  const placed = new Set(
    db
      .select({ id: requirement_links.requirement_id })
      .from(requirement_links)
      .where(and(eq(requirement_links.rfp_id, current.rfp_id), isNull(requirement_links.removed_at)))
      .all()
      .map((l) => l.id),
  );
  for (const d of current.deliverables)
    for (const i of d.items) {
      if (i.by === "rows") continue;
      if (i.kind === "answer" && i.requirement_id) placed.add(i.requirement_id);
      if (i.kind === "grid") for (const c of i.covers) placed.add(c);
    }
  return placed;
}

/** Writes Signet's proposal from a stored outline read into the RFP's outline, as one change. */
export function proposeFromRead(
  db: Db,
  principal: Principal,
  rfp_id: string,
  read: OutlineDeliverable[],
  packageItem: (fileName: string) => string | null,
): OutlineResult & { reused: number; added: number } {
  const rows = new Map(
    db
      .select({ id: requirements.requirement_id, kind: requirements.kind, ordinal: requirements.ordinal })
      .from(requirements)
      .where(and(eq(requirements.rfp_id, rfp_id), ne(requirements.status, "not_applicable")))
      .all()
      .map((r) => [r.id, { kind: r.kind, ordinal: r.ordinal }] as const),
  );
  const onRows = takes(rows);
  const current = outline(db, rfp_id);
  // A heading in covers is never a row to place, so it never makes an answer look new.
  const proposal = proposeOutline(
    read.map((d) => ({ ...d, items: d.items.map((i) => ({ ...i, covers: i.covers.filter(onRows) })) })),
    placedRows(db, current),
    !current.stored,
  );
  const plan = outlineOpsFor(proposal.deliverables, current, rows, packageItem);
  if (!plan.ops.length) return { ok: false, message: "Nothing changed: the outline already holds what the RFP asks for.", ids: {}, reused: plan.reused, added: 0 };
  const result = applyOutlineOps(db, { ...principal, actor_id: OUTLINE_ACTOR }, { rfp_id, ops: plan.ops });
  return { ...result, reused: plan.reused, added: plan.added };
}
