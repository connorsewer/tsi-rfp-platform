import type { OutlineDeliverable, OutlineItem } from "./outline-read";

/**
 * D-567 stage 4. What Signet proposes from a stored outline read, as plain data the outline's own
 * steps apply. A person's outline wins: rows a standing link already places with an answer are never
 * proposed again, so Read again proposes only answers for rows nothing covers yet, with the sections
 * that hold them. A first read (nothing stored yet) proposes the whole read, less the rows already placed.
 *
 * The result is a tree with unique ids per deliverable, and siblings numbered 0, 1, 2 in the order
 * the read gave, so each item is one add at one position.
 */

export interface OutlineProposal {
  deliverables: OutlineDeliverable[];
  /** Items left out because another item of the deliverable already had their id. */
  repeated: number;
  /** Rows the read placed that a standing link already places: left as the person has them. */
  kept_as_is: number;
}

/** Items that place rows: an answer, or a grid the buyer's rows are filled in. */
const places = (i: OutlineItem) => i.kind === "answer" || i.kind === "grid";

/** `firstRead`: the outline is not stored yet. Links a person made before then never make it a Read again. */
export function proposeOutline(deliverables: OutlineDeliverable[], covered: ReadonlySet<string>, firstRead: boolean): OutlineProposal {
  let repeated = 0;
  const kept = new Set<string>();
  const out: OutlineDeliverable[] = [];

  for (const d of deliverables) {
    // One item per id: a repeat is left out, and its children stay under the first.
    const seen = new Set<string>();
    const items = d.items.filter((i) => {
      if (seen.has(i.id)) {
        repeated++;
        return false;
      }
      seen.add(i.id);
      return true;
    });

    const fresh = new Map<string, string[]>();
    for (const i of items) {
      const rows = i.covers.filter((id) => !covered.has(id));
      for (const id of i.covers) if (covered.has(id)) kept.add(id);
      fresh.set(i.id, rows);
    }

    // Read again: answers with a row nothing covers, and the items above them.
    let chosen = items;
    if (!firstRead) {
      const byId = new Map(items.map((i) => [i.id, i]));
      const want = new Set<string>();
      for (const i of items) {
        if (!places(i) || !fresh.get(i.id)!.length) continue;
        for (let p: OutlineItem | undefined = i; p && !want.has(p.id); p = p.parent === null ? undefined : byId.get(p.parent)) want.add(p.id);
      }
      chosen = items.filter((i) => want.has(i.id));
    }
    if (!chosen.length && !firstRead) continue;

    out.push({
      ...d,
      items: renumber(chosen.map((i) => ({ ...i, covers: fresh.get(i.id)! }))),
    });
  }
  return { deliverables: out, repeated, kept_as_is: kept.size };
}

/** Siblings numbered 0, 1, 2 by the read's order, ties kept in the read's own sequence. */
function renumber(items: OutlineItem[]): OutlineItem[] {
  const pos = new Map(items.map((i, n) => [i.id, n]));
  const groups = new Map<string | null, OutlineItem[]>();
  for (const i of items) groups.set(i.parent, [...(groups.get(i.parent) ?? []), i]);
  const order = new Map<string, number>();
  for (const sibs of groups.values()) [...sibs].sort((a, b) => a.order - b.order || pos.get(a.id)! - pos.get(b.id)!).forEach((i, n) => order.set(i.id, n));
  return items.map((i) => ({ ...i, order: order.get(i.id)! }));
}

