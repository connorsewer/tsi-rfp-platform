import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { actorKinds, kindOf } from "@/lib/domain/actor-kind";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { deliverables, document_passages, outline_items, requirement_links, requirements } from "@/lib/domain/schema";
import { destinations, FORM_LINE, leavesWord, pointsToForm } from "@/lib/extract/destinations";
import { headingPrints, printOf } from "@/lib/extract/heading-print";
import { joinedRows } from "@/lib/extract/joined";
import { headingPaths, headingsToWrite, inDocumentOrder, isHeading, levelOf, printedHeading, printedOutline } from "@/lib/extract/outline";
import { printedMatrix } from "@/lib/export/matrix";
import type { AnswerSource } from "@/lib/export/proposal/build";
import type { BodyItem } from "@/lib/export/proposal/fill";
import { formatTag, textForMode } from "@/lib/export/word-tags";
import { isApprovedStatus } from "@/lib/review/approved";
import { labelFixer, printedLabels } from "@/lib/rfp/source-label";
import { printable } from "@/lib/text/printable";
import { questionWords } from "@/lib/write/checkbox-options";
import { leadIns, leadInToWrite } from "@/lib/write/lead-in";
import type { DeliverableKind, FixedPartType, OutlineItemKind } from "./kinds";

/**
 * D-573. A response outline: the deliverables the buyer asks TSI to send, each a tree of sections,
 * answers, fixed parts and grids. An RFP with no outline stored has one read from its rows, the
 * narrative Word body as it prints today (`rowOutline`), so the outline and the Word file never
 * disagree before anyone sets one out. `printOutline` prints a narrative the way the Word file does.
 */

/** Who set an item out: a person, Signet (its proposal, stage 4), or nobody yet: it is read from the RFP's rows. */
export type OutlineBy = "person" | "signet" | "rows";

export interface OutlineItem {
  id: string;
  parent_id: string | null;
  /** Its place among its siblings, from 0. */
  position: number;
  kind: OutlineItemKind;
  words: string;
  label: string | null;
  /** On an answer: whether the question's words print above it. */
  print_words: boolean;
  fixed_type: FixedPartType | null;
  /** The RFP row it stands for: an answer's question, which holds its draft; a section's heading; a form line's question; a lead-in's row. */
  requirement_id: string | null;
  level: number | null;
  inside: number | null;
  bullet: boolean;
  joined: boolean;
  /** The RFP rows it covers, as stated: its row's compliance matrix links, or, with no row, its own list. */
  covers: string[];
  by: OutlineBy;
}

export interface OutlineDeliverable {
  id: string;
  kind: DeliverableKind;
  name: string;
  source_package_item_id: string | null;
  /** Its items in tree order: each parent before its children, siblings by position. */
  items: OutlineItem[];
}

export interface Outline {
  rfp_id: string;
  /** False: nothing stored yet, and the outline is read from the RFP's rows. */
  stored: boolean;
  deliverables: OutlineDeliverable[];
}

/** The actor id an outline read from the rows is stored under when someone first changes it. */
export const ROWS_ACTOR = "response.rows";

/** The name of the narrative read from the rows. */
export const NARRATIVE_NAME = "Response";

/** The ids of an outline read from the rows: the same on every read, so a change can name an item before anything is stored. */
export const rowIds = {
  deliverable: (rfp_id: string) => `n:${rfp_id}`,
  section: (requirement_id: string) => `h:${requirement_id}`,
  answer: (requirement_id: string) => `a:${requirement_id}`,
  form: (requirement_id: string) => `f:${requirement_id}`,
  lead_in: (requirement_id: string) => `l:${requirement_id}`,
  matrix: (rfp_id: string) => `m:${rfp_id}`,
};

type Item = Omit<OutlineItem, "covers" | "by">;

const item = (v: Partial<Item> & Pick<Item, "id" | "parent_id" | "kind">): Item => ({
  position: 0,
  words: "",
  label: null,
  print_words: true,
  fixed_type: null,
  requirement_id: null,
  level: null,
  inside: null,
  bullet: false,
  joined: false,
  ...v,
});

/**
 * The narrative as the RFP's rows set it out today: the walk the Word body has always made, as an
 * outline. Headings and marked lead-ins (D-221) each once, above the questions under them; a heading
 * that does not print is left out (D-261); a question sent somewhere other than Word is not in it,
 * nor a heading with nothing left under it (D-250); a question sent to the buyer's form keeps its
 * place as a form line (D-426); the compliance matrix after everything under the heading the team
 * chose, or at the end (D-298).
 */
export function rowOutline(db: Db, rfp_id: string, matrix = printedMatrix(db, rfp_id)): Item[] {
  const rows = inDocumentOrder(db, rfp_id);
  const fix = labelFixer(db, rfp_id);
  const printed = printedLabels(db, rfp_id);
  const { paths, levels, inside } = printedOutline(rows, printOf(headingPrints(db, rfp_id, { rows })));
  const bullets = bulletRows(db, rows);
  const joined = joinedRows(db, rfp_id);
  const leads = leadIns(rows, fix);
  const places = destinations(db, rfp_id);
  const written = new Set<string>();
  const leadsWritten = new Set<string>();
  const out: Item[] = [];
  const counts = new Map<string | null, number>();
  const push = (v: Item) => {
    const n = counts.get(v.parent_id) ?? 0;
    counts.set(v.parent_id, n + 1);
    out.push({ ...v, position: n });
  };
  // The section an item sits in: the nearest heading on its path that is in the outline.
  const sectionOf = (path: readonly { requirement_id: string }[]) => {
    const h = [...path].reverse().find((p) => written.has(p.requirement_id));
    return h ? rowIds.section(h.requirement_id) : null;
  };
  const under = matrix ? headingPaths(rows) : null;
  let inChosen = false;
  let placed = false;
  let matrixLevel = 1;
  let chosenAbove: readonly { requirement_id: string }[] = [];
  const placeMatrix = () => {
    placed = true;
    // Beside the chosen heading: in the nearest heading above it that is in the outline by now.
    if (matrix?.rows.length) push(item({ id: rowIds.matrix(rfp_id), parent_id: sectionOf(chosenAbove), kind: "fixed_part", fixed_type: "matrix", words: "Compliance matrix", level: matrixLevel }));
  };
  for (const q of rows) {
    if (matrix && !placed && isHeading(q)) {
      if (q.requirement_id === matrix.after_requirement_id) {
        inChosen = true;
        matrixLevel = levels.get(q.requirement_id) ?? levelOf(q);
        chosenAbove = (under?.get(q.requirement_id) ?? []).slice(0, -1);
      } else if (inChosen && !under?.get(q.requirement_id)?.some((h) => h.requirement_id === matrix.after_requirement_id)) placeMatrix();
    }
    if (isHeading(q) || q.kind !== "question") continue;
    const form = pointsToForm(places.get(q.requirement_id));
    if (!form && leavesWord(places.get(q.requirement_id))) continue;
    const path = paths.get(q.requirement_id) ?? [];
    for (const h of headingsToWrite(path, written)) {
      const parent_id = sectionOf(path.slice(0, path.indexOf(h)));
      push(item({ id: rowIds.section(h.requirement_id), parent_id, kind: "section", requirement_id: h.requirement_id, words: printedHeading(h, printed), level: levels.get(h.requirement_id) ?? levelOf(h), inside: inside.get(h.requirement_id) ?? null }));
    }
    const parent_id = sectionOf(path);
    const lead = leadInToWrite(leads, q.requirement_id, leadsWritten);
    if (lead) push(item({ id: rowIds.lead_in(lead.requirement_id), parent_id, kind: "fixed_part", fixed_type: "lead_in", requirement_id: lead.requirement_id, label: lead.label, words: printable(lead.text) }));
    const look = { label: printed(q), words: questionWords(q), requirement_id: q.requirement_id, bullet: bullets.has(q.requirement_id), joined: joined.has(q.requirement_id), print_words: q.question_print !== false };
    if (form) push(item({ id: rowIds.form(q.requirement_id), parent_id, kind: "fixed_part", fixed_type: "form", ...look }));
    else push(item({ id: rowIds.answer(q.requirement_id), parent_id, kind: "answer", ...look }));
  }
  if (matrix && !placed) placeMatrix();
  return out;
}

/** The questions the RFP set as a bulleted item (a typed "•" or a Word bullet list), by their first passage. */
function bulletRows(db: Db, rows: Array<{ requirement_id: string; kind: string; passage_ids: string[] }>): Set<string> {
  const first = new Map(rows.filter((r) => r.kind === "question" && r.passage_ids.length).map((r) => [r.passage_ids[0], r.requirement_id] as const));
  const out = new Set<string>();
  const ids = [...first.keys()];
  for (let i = 0; i < ids.length; i += 500) {
    for (const p of db.select({ passage_id: document_passages.passage_id, style: document_passages.style }).from(document_passages).where(inArray(document_passages.passage_id, ids.slice(i, i + 500))).all()) {
      if (p.style.bullet || (p.style.list && !p.style.list.ordered)) out.add(first.get(p.passage_id)!);
    }
  }
  return out;
}

/** The items in tree order: each parent before its children, siblings by position. */
export function inTreeOrder<T extends { id: string; parent_id: string | null; position: number }>(items: readonly T[]): T[] {
  const ids = new Set(items.map((i) => i.id));
  const children = new Map<string | null, T[]>();
  for (const i of items) {
    // An item whose parent is not in the list sits at the top, so nothing is ever lost from the outline.
    const p = i.parent_id && ids.has(i.parent_id) ? i.parent_id : null;
    children.set(p, [...(children.get(p) ?? []), i]);
  }
  const out: T[] = [];
  const seen = new Set<string>();
  const visit = (p: string | null) => {
    for (const c of [...(children.get(p) ?? [])].sort((a, b) => a.position - b.position)) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
      visit(c.id);
    }
  };
  visit(null);
  return out;
}

/** Whether anything is stored for the RFP: a deliverable not taken off. */
export function outlineStored(db: Db, rfp_id: string): boolean {
  return !!db.select({ id: deliverables.deliverable_id }).from(deliverables).where(and(eq(deliverables.rfp_id, rfp_id), isNull(deliverables.removed_at))).limit(1).get();
}

/** The standing compliance matrix links to each row, by the row that answers. */
function linksTo(db: Db, rfp_id: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of db
    .select({ to: requirement_links.answered_by_requirement_id, id: requirement_links.requirement_id })
    .from(requirement_links)
    .where(and(eq(requirement_links.rfp_id, rfp_id), isNull(requirement_links.removed_at)))
    .all())
    out.set(l.to, [...(out.get(l.to) ?? []), l.id]);
  return out;
}

/** The RFP's outline: what is stored, or, with nothing stored, the narrative read from its rows. */
export function outline(db: Db, rfp_id: string): Outline {
  const links = linksTo(db, rfp_id);
  const coversOf = (i: { requirement_id: string | null; covers?: string[] }) => (i.requirement_id ? (links.get(i.requirement_id) ?? []) : (i.covers ?? []));
  if (!outlineStored(db, rfp_id)) {
    const items = rowOutline(db, rfp_id).map((i) => ({ ...i, covers: coversOf(i), by: "rows" as const }));
    return { rfp_id, stored: false, deliverables: [{ id: rowIds.deliverable(rfp_id), kind: "narrative_word", name: NARRATIVE_NAME, source_package_item_id: null, items }] };
  }
  const persons = actorKinds(db);
  const byOf = (actor: string): OutlineBy => (actor === ROWS_ACTOR ? "rows" : kindOf(actor, persons) === "person" ? "person" : "signet");
  const ds = db.select().from(deliverables).where(and(eq(deliverables.rfp_id, rfp_id), isNull(deliverables.removed_at))).orderBy(asc(deliverables.position), asc(deliverables.created_at)).all();
  const all = db.select().from(outline_items).where(and(eq(outline_items.rfp_id, rfp_id), isNull(outline_items.removed_at))).all();
  return {
    rfp_id,
    stored: true,
    deliverables: ds.map((d) => ({
      id: d.deliverable_id,
      kind: d.kind,
      name: d.name,
      source_package_item_id: d.source_package_item_id,
      items: inTreeOrder(
        all
          .filter((i) => i.deliverable_id === d.deliverable_id)
          .map((i) => ({
            id: i.item_id,
            parent_id: i.parent_item_id,
            position: i.position,
            kind: i.kind,
            words: i.words,
            label: i.label,
            print_words: i.print_words,
            fixed_type: i.fixed_type,
            requirement_id: i.requirement_id,
            level: i.level,
            inside: i.inside,
            bullet: i.bullet,
            joined: i.joined,
            covers: coversOf(i),
            by: byOf(i.updated_by),
          })),
      ),
    })),
  };
}

/**
 * A narrative's Word body, from its outline: each item in tree order. A section prints only with
 * something printed under it, at its level, or one below its parent's. An answer prints with its
 * question's words unless they are left out (D-342), and the answer box holds the RFP's latest
 * answer, or its approved one. An answer with no question row, a grid and the parts the template
 * prints itself (the cover letter, the title page) are not in the body.
 */
export function printOutline(db: Db, rfp_id: string, items: readonly Pick<OutlineItem, keyof Item>[], answers: AnswerSource, matrix = printedMatrix(db, rfp_id)): BodyItem[] {
  const ordered = inTreeOrder(items);
  const ids = [...new Set(ordered.flatMap((i) => (i.kind === "answer" && i.requirement_id ? [i.requirement_id] : [])))];
  const rows = new Map<string, typeof requirements.$inferSelect>();
  for (let i = 0; i < ids.length; i += 500) for (const r of db.select().from(requirements).where(inArray(requirements.requirement_id, ids.slice(i, i + 500))).all()) rows.set(r.requirement_id, r);
  const latest = latestResponses(db, rfp_id);
  const fix = labelFixer(db, rfp_id);
  const byId = new Map(ordered.map((i) => [i.id, i] as const));
  const levelOfItem = (i: Pick<OutlineItem, "level" | "parent_id">): number => {
    if (i.level !== null) return i.level;
    const p = i.parent_id ? byId.get(i.parent_id) : undefined;
    return p ? levelOfItem(p) + 1 : 1;
  };

  const own = (i: (typeof ordered)[number]): BodyItem | null => {
    if (i.kind === "section") return { kind: "heading", ...(i.requirement_id ? { id: i.requirement_id } : {}), level: levelOfItem(i), text: i.words, ...(i.inside !== null ? { inside: i.inside } : {}) };
    const look = { ...(i.bullet ? { bullet: true } : {}), ...(i.joined ? { joined: true } : {}), ...(!i.print_words ? { answer_only: true } : {}) };
    if (i.kind === "answer") {
      const q = i.requirement_id ? rows.get(i.requirement_id) : undefined;
      if (!q) return null;
      const found = latest.get(q.requirement_id);
      const answer = found && (answers === "latest" || isApprovedStatus(found.status)) ? found : undefined;
      const label = fix(q.source_label);
      return {
        kind: "question",
        id: q.requirement_id,
        label: i.label,
        text: i.words,
        ...look,
        answer: {
          tag: formatTag({ target_type: "response_item", target_id: q.requirement_id, version: answer?.version ?? 0, mode: "s" }),
          alias: `Answer ${label ?? `#${q.ordinal + 1}`}`,
          text: answer ? textForMode(answer.response_text, "s") : "",
        },
      };
    }
    if (i.kind !== "fixed_part") return null;
    if (i.fixed_type === "lead_in") return { kind: "lead_in", label: i.label, text: i.words };
    if (i.fixed_type === "form") return { kind: "form", ...(i.requirement_id ? { id: i.requirement_id } : {}), label: i.label, text: i.words, line: FORM_LINE, ...look };
    // With every row left out there is nothing to show the buyer: no heading over an empty table.
    if (i.fixed_type === "matrix") return matrix?.rows.length ? { kind: "matrix", level: levelOfItem(i), rows: matrix.rows } : null;
    return null;
  };

  // A section prints only when something under it prints: its heading goes out just before the first such item.
  const parentOf = (i: (typeof ordered)[number]) => (i.parent_id ? byId.get(i.parent_id) : undefined);
  const body: BodyItem[] = [];
  const headed = new Set<string>();
  for (const i of ordered) {
    if (i.kind === "section") continue;
    const b = own(i);
    if (!b) continue;
    const above: (typeof ordered)[number][] = [];
    for (let p = parentOf(i); p && !headed.has(p.id); p = parentOf(p)) above.unshift(p);
    for (const p of above) {
      headed.add(p.id);
      if (p.kind === "section") body.push(own(p)!);
    }
    body.push(b);
  }
  return body;
}

/** The narrative Word body as it prints today: the outline read from the rows, printed. */
export function rowBody(db: Db, rfp_id: string, answers: AnswerSource): BodyItem[] {
  const matrix = printedMatrix(db, rfp_id);
  return printOutline(db, rfp_id, rowOutline(db, rfp_id, matrix), answers, matrix);
}
