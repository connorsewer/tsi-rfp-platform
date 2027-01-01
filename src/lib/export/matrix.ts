import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { MATRIX_COMPLY, WorkflowEventType } from "@/lib/domain/enums";
import { requirement_gates, requirement_links, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { withoutTrailingColon } from "@/lib/extract/heading-words";
import { labelFixer } from "@/lib/rfp/source-label";
import { rowsAsWords } from "@/lib/text/rich";
import { latestNotes } from "./matrix-notes";
import { buyerRef, rowNamer, type BuyerRef } from "@/lib/extract/row-name";

/**
 * D-298. The compliance matrix a buyer reads: whether the response carries one, which rows print,
 * what Comply says on each, and the questions (or a heading such as "Exhibit D") that answer a row.
 * Every value here is a person's word. Signet may suggest a link or a Comply value elsewhere; it
 * never sets one.
 */

export type Comply = (typeof MATRIX_COMPLY)[number];
type Said = { ok: boolean; message: string };
type Requirement = typeof requirements.$inferSelect;

const PRINTED_LEVELS = new Set(["mandatory", "scored", "requested"]);

/** The row prints unless a person said otherwise: mandatory, scored and requested questions and instructions. */
export function printsByDefault(r: Pick<Requirement, "kind" | "mandatory_level">): boolean {
  return (r.kind === "question" || r.kind === "instruction") && PRINTED_LEVELS.has(r.mandatory_level);
}

export function printsRow(r: Pick<Requirement, "kind" | "mandatory_level" | "matrix_print">): boolean {
  return r.matrix_print ?? printsByDefault(r);
}

/** A row the matrix can carry at all: a question or an instruction. */
export function onMatrix(r: Pick<Requirement, "kind">): boolean {
  return r.kind === "question" || r.kind === "instruction";
}

export interface MatrixSettings {
  on: boolean;
  /** The heading the matrix prints after; null at the end of the response. */
  after: { requirement_id: string; label: string } | null;
  by: string | null;
  at: string | null;
}

export function matrixSettings(db: Db, rfp_id: string): MatrixSettings {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return { on: false, after: null, by: null, at: null };
  const heading = rfp.matrix_after_requirement_id ? db.select().from(requirements).where(eq(requirements.requirement_id, rfp.matrix_after_requirement_id)).get() : undefined;
  return {
    on: rfp.matrix_on,
    after: heading ? { requirement_id: heading.requirement_id, label: heading.requirement_text } : null,
    by: rfp.matrix_by,
    at: rfp.matrix_at,
  };
}

/** The headings the matrix can be placed after, in the RFP's order. */
export function matrixPlaces(db: Db, rfp_id: string): { requirement_id: string; label: string; level: number }[] {
  return db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "heading")))
    .orderBy(asc(requirements.ordinal))
    .all()
    .map((h) => ({ requirement_id: h.requirement_id, label: h.requirement_text, level: h.heading_level ?? 1 }));
}

/** A person turns the matrix on or off, and says where it goes. Turning it off keeps every tick, Comply and link. */
export function switchMatrix(db: Db, principal: Principal, input: { rfp_id: string; on: boolean; after_requirement_id?: string | null }): Said {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP is gone. Reload and try again." };
  const after = input.after_requirement_id === undefined ? rfp.matrix_after_requirement_id : input.after_requirement_id;
  if (after) {
    const h = db.select().from(requirements).where(eq(requirements.requirement_id, after)).get();
    if (!h || h.rfp_id !== input.rfp_id || h.kind !== "heading") return { ok: false, message: "Choose a heading from this RFP for the matrix to follow." };
  }
  if (rfp.matrix_on === input.on && rfp.matrix_after_requirement_id === after) return { ok: true, message: input.on ? "The matrix is already on." : "The matrix is already off." };
  const at = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(rfp_opportunities).set({ matrix_on: input.on, matrix_after_requirement_id: after ?? null, matrix_by: principal.actor_id, matrix_at: at }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
    appendEvent(tx, principal, {
      rfp_id: input.rfp_id,
      event_type: "rfp.matrix_switched",
      previous_state: rfp.matrix_on ? "on" : "off",
      new_state: input.on ? "on" : "off",
      related_object_type: "rfp",
      related_object_id: input.rfp_id,
      metadata: { on: input.on, was_on: rfp.matrix_on, after_requirement_id: after ?? null, was_after: rfp.matrix_after_requirement_id, was_by: rfp.matrix_by, was_at: rfp.matrix_at },
    });
  });
  return { ok: true, message: input.on ? "The response carries a compliance matrix." : "The response no longer carries a compliance matrix." };
}

function matrixRow(db: Db, rfp_id: string, requirement_id: string): Requirement | { refusal: string } {
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  if (!r || r.rfp_id !== rfp_id) return { refusal: "That requirement is gone. Reload and try again." };
  if (!onMatrix(r)) return { refusal: "Only questions and instructions are rows on the compliance matrix." };
  return r;
}

const refOf = (db: Db, rfp_id: string) => {
  const named = rowNamer(db, rfp_id);
  return (r: Requirement) => named(r);
};

/** A person ticks a row in or out of the printed matrix. */
export function setMatrixPrint(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; print: boolean }): Said {
  const r = matrixRow(db, input.rfp_id, input.requirement_id);
  if ("refusal" in r) return { ok: false, message: r.refusal };
  const was = printsRow(r);
  const ref = refOf(db, input.rfp_id)(r);
  if (was === input.print && r.matrix_print !== null) return { ok: true, message: `${ref} is already ${input.print ? "included in" : "left out of"} the matrix.` };
  db.transaction((tx) => {
    tx.update(requirements).set({ matrix_print: input.print }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    appendEvent(tx, principal, {
      rfp_id: input.rfp_id,
      event_type: "requirement.matrix_print_set",
      previous_state: r.matrix_print === null ? "default" : String(r.matrix_print),
      new_state: String(input.print),
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { label: r.source_label, before: r.matrix_print, after: input.print },
    });
  });
  return { ok: true, message: input.print ? `${ref} is included in the matrix.` : `${ref} is left out of the matrix.` };
}

/**
 * Why Comply can't say Yes yet, or null. D-271: a gate passes only when every expert asked says "We
 * meet this", so a row whose gate is undecided can't print Yes, and a failed gate is an exception.
 */
export function complyHold(db: Db, requirement_id: string): { yes: string | null; failed: boolean } {
  const g = db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, requirement_id)).get();
  if (!g) return { yes: null, failed: false };
  if (g.final_disposition === "unresolved") return { yes: "Its gate is not decided yet, so Comply cannot say Yes.", failed: false };
  if (g.final_disposition === "fail") return { yes: "Its gate was decided as not met, so Comply is an exception, with notes that say how.", failed: true };
  return { yes: null, failed: false };
}

/** A person sets what Comply says, or clears it. */
export function setMatrixComply(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; comply: Comply | null }): Said {
  const r = matrixRow(db, input.rfp_id, input.requirement_id);
  if ("refusal" in r) return { ok: false, message: r.refusal };
  const ref = refOf(db, input.rfp_id)(r);
  if (input.comply === "yes") {
    const hold = complyHold(db, r.requirement_id).yes;
    if (hold) return { ok: false, message: `${ref}: ${hold}` };
  }
  if (r.matrix_comply === input.comply) return { ok: true, message: `${ref} already says ${complyWords(input.comply)}.` };
  db.transaction((tx) => {
    tx.update(requirements).set({ matrix_comply: input.comply }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    appendEvent(tx, principal, {
      rfp_id: input.rfp_id,
      event_type: "requirement.matrix_comply_set",
      previous_state: r.matrix_comply,
      new_state: input.comply,
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { label: r.source_label, before: r.matrix_comply, after: input.comply },
    });
  });
  return { ok: true, message: `${ref} says ${complyWords(input.comply)}.` };
}

export function complyWords(c: Comply | null): string {
  return c === "yes" ? "Yes" : c === "exception" ? "Yes, with exception" : "nothing in Comply";
}

export interface MatrixLink {
  link_id: string;
  requirement_id: string;
  answered_by: string;
  /** "Business Requirements row 12" or "Exhibit D: Implementation": how the place reads in Signet; `buyer_ref`, to the buyer (D-660). */
  ref: string;
  buyer_ref: BuyerRef;
  kind: "question" | "heading";
  confirmed_by: string;
  confirmed_at: string;
}

/** The standing links per matrix row, in the order they were made. */
export function matrixLinks(db: Db, rfp_id: string): Map<string, MatrixLink[]> {
  const rows = db
    .select()
    .from(requirement_links)
    .where(and(eq(requirement_links.rfp_id, rfp_id), isNull(requirement_links.removed_at)))
    .orderBy(asc(requirement_links.confirmed_at))
    .all();
  const out = new Map<string, MatrixLink[]>();
  if (!rows.length) return out;
  const reqs = new Map(db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => [r.requirement_id, r] as const));
  const ref = refOf(db, rfp_id);
  const fix = labelFixer(db, rfp_id);
  for (const l of rows) {
    const to = reqs.get(l.answered_by_requirement_id);
    if (!to) continue;
    const list = out.get(l.requirement_id) ?? [];
    list.push({
      link_id: l.link_id,
      requirement_id: l.requirement_id,
      answered_by: to.requirement_id,
      ref: to.kind === "heading" ? to.requirement_text : ref(to),
      // D-416: a heading prints without the RFP's trailing colon, here as in the response.
      buyer_ref: to.kind === "heading" ? (withoutTrailingColon(to.requirement_text) as BuyerRef) : buyerRef(to, fix),
      kind: to.kind === "heading" ? "heading" : "question",
      confirmed_by: l.confirmed_by,
      confirmed_at: l.confirmed_at,
    });
    out.set(l.requirement_id, list);
  }
  return out;
}

/** A person says a question, or a heading such as "Exhibit D", answers a matrix row. */
export function linkMatrixRow(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; answered_by: string }): Said {
  const r = matrixRow(db, input.rfp_id, input.requirement_id);
  if ("refusal" in r) return { ok: false, message: r.refusal };
  const to = db.select().from(requirements).where(eq(requirements.requirement_id, input.answered_by)).get();
  if (!to || to.rfp_id !== input.rfp_id) return { ok: false, message: "That question is gone. Reload and try again." };
  if (to.requirement_id === r.requirement_id) return { ok: false, message: "A row cannot answer itself. Choose the question or section that answers it." };
  if (to.kind !== "question" && to.kind !== "heading") return { ok: false, message: "Link a question, or a heading such as an exhibit, that answers this row." };
  const ref = refOf(db, input.rfp_id);
  const toRef = to.kind === "heading" ? to.requirement_text : ref(to);
  const standing = matrixLinks(db, input.rfp_id).get(r.requirement_id) ?? [];
  if (standing.some((l) => l.answered_by === to.requirement_id)) return { ok: true, message: `${ref(r)} is already answered by ${toRef}.` };
  db.transaction((tx) => {
    const link_id = randomUUID();
    tx.insert(requirement_links).values({ link_id, rfp_id: input.rfp_id, requirement_id: r.requirement_id, answered_by_requirement_id: to.requirement_id, confirmed_by: principal.actor_id, confirmed_at: new Date().toISOString() }).run();
    appendEvent(tx, principal, {
      rfp_id: input.rfp_id,
      event_type: "requirement.matrix_link_confirmed",
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { link_id, answered_by: to.requirement_id, label: r.source_label, answered_by_label: toRef },
    });
  });
  return { ok: true, message: `${ref(r)} is answered by ${toRef}.` };
}

/** A person takes a link off. The row keeps it in its history. */
export function unlinkMatrixRow(db: Db, principal: Principal, input: { rfp_id: string; link_id: string }): Said {
  const l = db.select().from(requirement_links).where(eq(requirement_links.link_id, input.link_id)).get();
  if (!l || l.rfp_id !== input.rfp_id) return { ok: false, message: "That link is gone. Reload and try again." };
  if (l.removed_at) return { ok: true, message: "That link was already taken off." };
  const reqs = db.select().from(requirements).where(eq(requirements.rfp_id, input.rfp_id)).all();
  const byId = new Map(reqs.map((r) => [r.requirement_id, r] as const));
  const ref = refOf(db, input.rfp_id);
  const row = byId.get(l.requirement_id);
  const to = byId.get(l.answered_by_requirement_id);
  const toRef = to ? (to.kind === "heading" ? to.requirement_text : ref(to)) : "that question";
  db.transaction((tx) => {
    tx.update(requirement_links).set({ removed_by: principal.actor_id, removed_at: new Date().toISOString() }).where(eq(requirement_links.link_id, l.link_id)).run();
    appendEvent(tx, principal, {
      rfp_id: input.rfp_id,
      event_type: "requirement.matrix_link_removed",
      related_object_type: "requirement",
      related_object_id: l.requirement_id,
      metadata: { link_id: l.link_id, answered_by: l.answered_by_requirement_id, label: row?.source_label ?? null, answered_by_label: toRef },
    });
  });
  return { ok: true, message: `${row ? ref(row) : "The row"} is no longer linked to ${toRef}.` };
}

export interface BuyerMatrixRow {
  id: string;
  ref: string;
  buyer_ref: BuyerRef;
  /** False when the RFP gave the row no number and `ref` is Signet's own "#N", which the buyer's RFP doesn't have. */
  labelled: boolean;
  /** The nearest heading above the row, as the RFP reads it. */
  section: { requirement_id: string; label: string } | null;
  requirement: string;
  kind: "question" | "instruction";
  print: boolean;
  /** True when the row prints by default and nobody ticked it. */
  print_default: boolean;
  comply: Comply | null;
  /** Why Comply can't say Yes (its gate is undecided or not met), as a sentence for the row's panel, or null. */
  comply_hold: string | null;
  /** A Yes set before its gate went undecided or failed: it no longer holds, and the matrix can't carry it as is. */
  comply_stale: boolean;
  links: MatrixLink[];
  note: { version: number; status: "drafted" | "approved"; text: string; approved_by: string | null } | null;
  /** Where the row is answered: a question it is (or is linked to), its notes, or nowhere yet. */
  place: "question" | "linked" | "notes" | "none";
}

export interface BuyerMatrix {
  settings: MatrixSettings;
  rows: BuyerMatrixRow[];
  /** Printing rows answered nowhere yet: no link, no question of their own, no notes. */
  nowhere: number;
  /** Printing rows whose notes wait for approval or are missing although nothing else answers them, or beside an exception. */
  notes_open: number;
  /** Printing rows whose Yes no longer holds: their gate is undecided or not met (D-271). */
  stale_yes: number;
}

/** D-298: every row the compliance matrix can carry, with what prints and where each is answered. */
export function buyerMatrix(db: Db, rfp_id: string): BuyerMatrix {
  const all = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all();
  const ref = refOf(db, rfp_id);
  const fix = labelFixer(db, rfp_id);
  const links = matrixLinks(db, rfp_id);
  const notes = latestNotes(db, rfp_id);
  const gates = new Map(db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all().map((g) => [g.requirement_id, g] as const));
  let section: BuyerMatrixRow["section"] = null;
  const rows: BuyerMatrixRow[] = [];
  for (const r of all) {
    if (r.kind === "heading") {
      section = { requirement_id: r.requirement_id, label: [r.source_label && !/^H\d$/.test(r.source_label) ? r.source_label : null, r.requirement_text].filter(Boolean).join(" ") };
      continue;
    }
    if (!onMatrix(r)) continue;
    const n = notes.get(r.requirement_id);
    const l = links.get(r.requirement_id) ?? [];
    const g = gates.get(r.requirement_id);
    const hold = g?.final_disposition === "unresolved" ? "Its gate is not decided yet, so Comply cannot say Yes until it is." : g?.final_disposition === "fail" ? "Its gate was decided as not met, so Comply is an exception, with notes that say how." : null;
    const place: BuyerMatrixRow["place"] = r.kind === "question" ? "question" : l.length ? "linked" : n ? "notes" : "none";
    rows.push({
      id: r.requirement_id,
      ref: ref(r),
      buyer_ref: buyerRef(r, fix),
      labelled: fix(r.source_label) != null,
      section,
      requirement: rowsAsWords(r.requirement_text),
      kind: r.kind as "question" | "instruction",
      print: printsRow(r),
      print_default: r.matrix_print === null,
      comply: r.matrix_comply,
      comply_hold: hold,
      comply_stale: r.matrix_comply === "yes" && hold !== null,
      links: l,
      note: n ? { version: n.version, status: n.status, text: n.note_text, approved_by: n.approved_by } : null,
      place,
    });
  }
  const printing = rows.filter((r) => r.print);
  return {
    settings: matrixSettings(db, rfp_id),
    rows,
    nowhere: printing.filter((r) => r.place === "none").length,
    notes_open: printing.filter((r) => ((r.kind === "instruction" && !r.links.length) || r.comply === "exception") && r.note?.status !== "approved").length,
    stale_yes: printing.filter((r) => r.comply_stale).length,
  };
}

/** Undo this turn: each reverse runs only while the record still holds what the event left. */
const reverseSwitch: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { on?: boolean; was_on?: boolean; after_requirement_id?: string | null; was_after?: string | null; was_by?: string | null; was_at?: string | null };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, e.rfp_id!)).get();
  if (!rfp) return { ok: false, why: "That RFP is gone, so there is nothing to put back." };
  if (rfp.matrix_on !== m.on || (rfp.matrix_after_requirement_id ?? null) !== (m.after_requirement_id ?? null)) return { ok: false, why: "The matrix has been changed since, so it stays as it is now." };
  // Who set it last goes back too: the setting reads as never changed.
  db.update(rfp_opportunities).set({ matrix_on: m.was_on ?? false, matrix_after_requirement_id: m.was_after ?? null, matrix_by: m.was_by ?? null, matrix_at: m.was_at ?? null }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: rfp.rfp_id,
    event_type: "rfp.matrix_switched",
    previous_state: m.on ? "on" : "off",
    new_state: m.was_on ? "on" : "off",
    reason: by.reason ?? UNDID,
    related_object_type: "rfp",
    related_object_id: rfp.rfp_id,
    metadata: { on: m.was_on ?? false, was_on: m.on ?? false, after_requirement_id: m.was_after ?? null, was_after: m.after_requirement_id ?? null, was_by: rfp.matrix_by, was_at: rfp.matrix_at, ...reverses(e, by) },
  });
  return { ok: true };
};

// Comply and a confirmed link are a person's word on a card (confirm acts), which Undo this turn never takes back.
const reversePrint: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { before?: boolean | null; after?: boolean | null };
  const r = e.related_object_id ? db.select().from(requirements).where(eq(requirements.requirement_id, e.related_object_id)).get() : undefined;
  if (!r) return { ok: false, why: "That row is gone, so there is nothing to put back." };
  if ((r.matrix_print ?? null) !== (m.after ?? null)) return { ok: false, why: "What is included has changed since, so it stays as it is now." };
  const before = m.before ?? null;
  db.update(requirements).set({ matrix_print: before }).where(eq(requirements.requirement_id, r.requirement_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: r.rfp_id,
    event_type: "requirement.matrix_print_set",
    previous_state: r.matrix_print === null ? "default" : String(r.matrix_print),
    new_state: before === null ? "default" : String(before),
    reason: by.reason ?? UNDID,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { label: r.source_label, before: r.matrix_print, after: before, ...reverses(e, by) },
  });
  return { ok: true };
};

/** A link Ask took off stands again, while nobody has linked or unlinked it since. */
const reverseUnlink: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { link_id?: string; label?: string | null; answered_by_label?: string };
  const l = m.link_id ? db.select().from(requirement_links).where(eq(requirement_links.link_id, m.link_id)).get() : undefined;
  if (!l) return { ok: false, why: "That link is gone, so there is nothing to put back." };
  if (!l.removed_at) return { ok: false, why: "That link has changed since, so it stays as it is now." };
  db.update(requirement_links).set({ removed_by: null, removed_at: null }).where(eq(requirement_links.link_id, l.link_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: l.rfp_id,
    event_type: "requirement.matrix_link_confirmed",
    reason: by.reason ?? UNDID,
    related_object_type: "requirement",
    related_object_id: l.requirement_id,
    metadata: { link_id: l.link_id, answered_by: l.answered_by_requirement_id, label: m.label ?? null, answered_by_label: m.answered_by_label ?? null, ...reverses(e, by) },
  });
  return { ok: true };
};

export const MATRIX_REVERSERS = {
  "rfp.matrix_switched": reverseSwitch,
  "requirement.matrix_print_set": reversePrint,
  "requirement.matrix_link_removed": reverseUnlink,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;

/**
 * Signet's suggested links: the answer places D-121's read found for an instruction ("Answer 3.2", or two joined by "and"),
 * as the questions they name, leaving out links already made. Dashed until a person links one.
 */
export function linkSuggestions(db: Db, rfp_id: string, suggested: Record<string, { where: string }>): Map<string, { answered_by: string; ref: string }[]> {
  const out = new Map<string, { answered_by: string; ref: string }[]>();
  const entries = Object.entries(suggested);
  if (!entries.length) return out;
  const ref = refOf(db, rfp_id);
  const questions = db.select().from(requirements).where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"))).all();
  const byLabel = new Map(questions.map((q) => [ref(q).toLowerCase(), q] as const));
  const links = matrixLinks(db, rfp_id);
  for (const [id, p] of entries) {
    const standing = new Set((links.get(id) ?? []).map((l) => l.answered_by));
    const named = p.where
      .split(/\s+and\s+/i)
      .map((w) => /^answer\s+(.+)$/i.exec(w.trim())?.[1]?.toLowerCase())
      .flatMap((label) => {
        const q = label ? byLabel.get(label) : undefined;
        return q && !standing.has(q.requirement_id) ? [{ answered_by: q.requirement_id, ref: ref(q) }] : [];
      });
    if (named.length) out.set(id, named);
  }
  return out;
}

/** One row of the matrix as the buyer reads it in the response's Word file. */
export interface PrintedMatrixRow {
  id: string;
  /** The RFP's own number for the row ("1.3"). */
  section: string;
  requirement: string;
  /** "Yes" or "Yes, with exception"; empty while Comply isn't set, or is a Yes its gate no longer holds. */
  comply: string | null;
  /** What answers the row, as the buyer reads it (D-660), and its page. `page_only`: a question with no number, whose words Requirement already prints. */
  where: { ref: BuyerRef; target_id: string; page_only?: true }[];
  /** The latest notes, approved or not (D-565): on a row nothing else answers, or beside an exception. */
  notes: string | null;
}

/** Whether any row prints on the matrix, without building the matrix (printedMatrix rows > 0). */
export function matrixPrintsAny(db: Db, rfp_id: string): boolean {
  return db
    .select({ kind: requirements.kind, mandatory_level: requirements.mandatory_level, matrix_print: requirements.matrix_print })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), inArray(requirements.kind, ["question", "instruction"])))
    .all()
    .some(printsRow);
}

/**
 * D-298, part C. What the Word file prints for the compliance matrix, or null while the matrix is off.
 * Only included rows; the latest notes, approved or not (D-565), and a Comply a person set that still holds. Never an
 * unset or stale Comply, a hold line, or any gap or partial word: those stay on the matrix page, and
 * Submit's printed_matrix item blocks Submit until they're settled.
 */
export function printedMatrix(db: Db, rfp_id: string): { after_requirement_id: string | null; rows: PrintedMatrixRow[] } | null {
  const m = buyerMatrix(db, rfp_id);
  if (!m.settings.on) return null;
  return {
    after_requirement_id: m.settings.after?.requirement_id ?? null,
    rows: m.rows
      .filter((r) => r.print)
      .map((r) => ({
        id: r.id,
        section: r.labelled ? r.ref : "",
        requirement: r.requirement,
        comply: r.comply && !r.comply_stale ? complyWords(r.comply) : null,
        where: r.kind === "question" ? [{ ref: r.buyer_ref, target_id: r.id, ...(!r.labelled && { page_only: true as const }) }] : r.links.map((l) => ({ ref: l.buyer_ref, target_id: l.answered_by })),
        // D-565: the latest notes print, approved or not; approval stays a record on the matrix.
        notes: r.note && (r.place === "notes" || r.comply === "exception") ? r.note.text : null,
      })),
  };
}
