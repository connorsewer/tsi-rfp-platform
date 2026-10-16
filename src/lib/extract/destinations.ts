import { and, eq, inArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { ANSWER_DESTINATION, type AnswerDestination, type WorkflowEventType } from "@/lib/domain/enums";
import { DESTINATION_WORDS, isDestination, placeInSentence, type Shown } from "./destination-words";
import { package_items, requirements } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { actorName } from "@/lib/shell/people";
import { fileOfRows } from "./list-confirm";
import { headingPaths, inDocumentOrder, isHeading } from "./outline";

/**
 * D-243. Where each answer goes: our Word response, the buyer's spreadsheet (filled in place, or worked
 * in Word first and filled after), the buyer's form, or the buyer's portal. A person sets it on a
 * heading for the questions under it, or on one question. Until someone does, the app suggests one
 * from what it already knows about the row: its answer type, its answer cell, and the file it was read
 * from. The suggestion is worked out each time and never stored; a person's Confirm stores it.
 *
 * A question takes, in order: its own value, the nearest heading above it with one, its suggestion.
 * A File upload question takes a file (D-222), whatever its section says, so it is never set here.
 */

export { DESTINATION_WORDS, isDestination, placeInSentence, type Shown } from "./destination-words";

export interface Destination {
  value: Shown;
  /**
   * `own`: a person set it on this row. `section`: a person set it on a heading above. `suggested`: nobody
   * has yet; `reason` says why the app suggests it. `file`: a File upload question, which takes a file.
   */
  from: "own" | "section" | "suggested" | "file";
  /** What the app suggests for the row, whoever set it since. */
  suggested: Shown;
  reason: string;
  /** Who set it and when, on `own` and `section`. */
  by: string | null;
  at: string | null;
  /** The heading it comes from, on `section`. */
  heading: { id: string; text: string } | null;
}

type Row = typeof requirements.$inferSelect;
/** The rows that carry a destination: headings for their sections, and questions. */
const carries = (r: Pick<Row, "kind">) => r.kind === "heading" || r.kind === "question";
const takesFile = (r: Pick<Row, "kind" | "response_type">) => r.kind === "question" && r.response_type === "file_upload";

const FORM_FILES = ["submission_form", "pricing_form"];

/** A question's own suggestion, from its answer type, its answer cell and the file it was read from. */
function suggestOne(r: Row, file: { name: string | null; type: string } | undefined): { value: Shown; reason: string } {
  if (takesFile(r)) return { value: "upload", reason: "Its answer type is File upload." };
  if (r.response_type === "portal_text") return { value: "portal", reason: "Its answer type is Portal text." };
  if (r.answer_slot) return { value: "spreadsheet", reason: "It has an answer cell in the buyer's spreadsheet." };
  if (file && FORM_FILES.includes(file.type)) return { value: "buyer_form", reason: `It was read from ${file.name ?? "one of the buyer's forms"}, one of the buyer's forms.` };
  if (r.response_type === "form" || r.response_type === "pricing") return { value: "buyer_form", reason: `Its answer type is ${r.response_type === "form" ? "Form" : "Pricing"}.` };
  return { value: "word", reason: "It's answered in our response." };
}

/**
 * The rows of a heading's section: every row whose heading path runs through it. The path is the
 * outline's own (headingPaths), so a section ends wherever the response and resolve() say it does.
 */
function sectionOf(rows: Row[], paths: Map<string, Row[]>, h: Row): Row[] {
  return rows.filter((r) => r !== h && (paths.get(r.requirement_id) ?? []).includes(h));
}

interface Worked {
  rows: Row[];
  paths: Map<string, Row[]>;
  suggestion: Map<string, { value: Shown; reason: string }>;
}

function work(db: Db, rfp_id: string): Worked {
  const rows = inDocumentOrder(db, rfp_id);
  const paths = headingPaths(rows);
  const fileOf = fileOfRows(db, rfp_id, rows);
  const ids = [...new Set([...fileOf.values()].filter((f): f is string => !!f))];
  const files = new Map(
    ids.length
      ? db
          .select({ id: package_items.package_item_id, name: package_items.original_filename, type: package_items.document_type })
          .from(package_items)
          .where(inArray(package_items.package_item_id, ids))
          .all()
          .map((f) => [f.id, { name: f.name, type: f.type }] as const)
      : [],
  );
  const suggestion = new Map<string, { value: Shown; reason: string }>();
  rows.forEach((r) => {
    if (r.kind === "question") {
      const f = fileOf.get(r.requirement_id);
      suggestion.set(r.requirement_id, suggestOne(r, f ? files.get(f) : undefined));
    }
  });
  // A heading suggests what most of its questions do, a File upload question aside. A tie, or none, is Word.
  rows.forEach((r) => {
    if (!isHeading(r)) return;
    const asked = sectionOf(rows, paths, r).filter((q) => q.kind === "question" && !takesFile(q));
    const tally = new Map<Shown, number>();
    for (const q of asked) {
      const v = suggestion.get(q.requirement_id)!.value;
      tally.set(v, (tally.get(v) ?? 0) + 1);
    }
    const top = [...tally.entries()].sort((a, b) => b[1] - a[1]);
    if (!top.length) return suggestion.set(r.requirement_id, { value: "word", reason: "There are no questions under it yet." });
    const [value, n] = top.length > 1 && top[0][1] === top[1][1] ? (["word", tally.get("word") ?? 0] as const) : top[0];
    suggestion.set(r.requirement_id, { value, reason: n === asked.length ? `Every question under it goes there.` : `${n} of ${count(asked.length, "question")} under it go there.` });
  });
  return { rows, paths, suggestion };
}

function resolve(w: Worked, roster?: Map<string, string>): Map<string, Destination> {
  const paths = w.paths;
  const out = new Map<string, Destination>();
  for (const r of w.rows) {
    if (!carries(r)) continue;
    const s = w.suggestion.get(r.requirement_id)!;
    const base = { suggested: s.value, reason: s.reason, by: null, at: null, heading: null };
    if (takesFile(r)) {
      out.set(r.requirement_id, { ...base, value: "upload", from: "file" });
      continue;
    }
    if (r.destination) {
      out.set(r.requirement_id, { ...base, value: r.destination, from: "own", by: r.destination_by ? actorName(r.destination_by, roster) : null, at: r.destination_at });
      continue;
    }
    // The nearest heading above with a value; a heading's own path ends with itself, so it is skipped.
    const above = (paths.get(r.requirement_id) ?? []).filter((h) => h.requirement_id !== r.requirement_id);
    const h = [...above].reverse().find((x) => x.destination);
    if (h?.destination) {
      out.set(r.requirement_id, { ...base, value: h.destination, from: "section", by: h.destination_by ? actorName(h.destination_by, roster) : null, at: h.destination_at, heading: { id: h.requirement_id, text: h.requirement_text } });
      continue;
    }
    out.set(r.requirement_id, { ...base, value: s.value, from: "suggested" });
  }
  return out;
}

/** Where every heading and question on the RFP goes, by requirement id. Other rows aren't in it. */
export function destinations(db: Db, rfp_id: string, roster?: Map<string, string>): Map<string, Destination> {
  return resolve(work(db, rfp_id), roster);
}

/** Whether a question's answer goes in the buyer's spreadsheet, filled in place or after Word. */
export const fillsSheet = (d: Destination | undefined) => d?.value === "spreadsheet" || d?.value === "spreadsheet_via_word";

export interface DestinationResult {
  ok: boolean;
  message: string;
  /** How many rows a confirm stored. */
  set?: number;
  /** The rows a confirm stored, which the page's Undo hands back to their suggestion. */
  placed?: string[];
}

function write(db: Db, principal: Principal, r: Row, after: AnswerDestination | null, how: "confirmed" | "changed" | "cleared") {
  const at = new Date().toISOString();
  db.update(requirements)
    .set({ destination: after, destination_by: after ? principal.actor_id : null, destination_at: after ? at : null })
    .where(eq(requirements.requirement_id, r.requirement_id))
    .run();
  appendEvent(db, principal, {
    rfp_id: r.rfp_id,
    event_type: "requirement.destination_set",
    previous_state: r.destination,
    new_state: after,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { before: r.destination, before_by: r.destination_by, before_at: r.destination_at, after, how, heading: isHeading(r) },
  });
}

const rowOn = (db: Db, rfp_id: string, id: string) => {
  const r = db.select().from(requirements).where(and(eq(requirements.requirement_id, id), eq(requirements.rfp_id, rfp_id))).get();
  return r && r.status !== "not_applicable" ? r : undefined;
};

/** One heading's or question's destination, or none (`null`), which hands it back to its heading or the suggestion. */
export function setDestination(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; destination: string | null }): DestinationResult {
  const r = rowOn(db, input.rfp_id, input.requirement_id);
  if (!r) return { ok: false, message: "That requirement is no longer on the list. Reload and try again." };
  if (!carries(r)) return { ok: false, message: "Only a heading or a question has a place its answer goes." };
  if (takesFile(r)) return { ok: false, message: "It takes a file we upload. Change its answer type to send it somewhere else." };
  const after = input.destination || null;
  if (after !== null && !isDestination(after)) return { ok: false, message: `Pick where it goes: ${ANSWER_DESTINATION.map((d) => DESTINATION_WORDS[d]).join(", ")}.` };
  if (after === r.destination) return { ok: false, message: after ? `Nothing changed: it already goes in ${placeInSentence(after)}.` : "Nothing changed: nobody had set where it goes." };
  write(db, principal, r, after, after ? "changed" : "cleared");
  const under = isHeading(r) ? " for the questions under it that have no place of their own" : "";
  return { ok: true, message: after ? `It goes in ${placeInSentence(after)}${under}.` : "It goes back to its heading's place, or the suggestion." };
}

/**
 * A person's word that the suggestions stand: for the rows given (a heading takes its section with it),
 * or every row when none is given. Only rows nobody has placed are touched, and as few are stored as
 * keep each one where it was suggested: a heading's value, and a question's own only where it differs.
 */
export function confirmDestinations(db: Db, principal: Principal, input: { rfp_id: string; requirement_ids?: string[] | null }): DestinationResult {
  const w = work(db, input.rfp_id);
  const before = resolve(w);
  const index = new Map(w.rows.map((r, i) => [r.requirement_id, i] as const));
  let targets: Set<string>;
  if (input.requirement_ids?.length) {
    targets = new Set();
    for (const id of input.requirement_ids) {
      const i = index.get(id);
      if (i === undefined) return { ok: false, message: "A requirement picked is no longer on the list. Reload and try again." };
      targets.add(id);
      if (isHeading(w.rows[i])) sectionOf(w.rows, w.paths, w.rows[i]).forEach((r) => targets.add(r.requirement_id));
    }
  } else targets = new Set(w.rows.map((r) => r.requirement_id));
  const waiting = new Set([...targets].filter((id) => before.get(id)?.from === "suggested"));
  if (!waiting.size) return { ok: false, message: "Nothing to confirm: every place here was already set by a person." };

  // Walk the outline once, keeping the value each heading now gives, and store a row only where what
  // it would take from the nearest heading above with a value differs from its suggestion.
  const now = new Map<string, AnswerDestination | null>();
  const placed: string[] = [];
  for (const r of w.rows) {
    const above = (w.paths.get(r.requirement_id) ?? []).filter((h) => h !== r);
    const given = [...above].reverse().map((h) => now.get(h.requirement_id)).find((v) => v) ?? null;
    let value: AnswerDestination | null = r.destination;
    if (waiting.has(r.requirement_id)) {
      const s = w.suggestion.get(r.requirement_id)!.value as AnswerDestination;
      if (given !== s) {
        write(db, principal, r, s, "confirmed");
        value = s;
        placed.push(r.requirement_id);
      }
    }
    if (isHeading(r)) now.set(r.requirement_id, value);
  }
  const n = waiting.size;
  // The page's count leaves out Word suggestions, so a confirm of the whole RFP names no number to differ from it.
  const message = input.requirement_ids?.length ? `Confirmed where ${count(n, "answer goes", "answers go")}.` : "Confirmed every suggested place on the RFP.";
  return { ok: true, message, set: placed.length, placed };
}

/** How many headings and questions still go where the app suggests, nobody having confirmed it. */
export function waitingCount(map: Map<string, Destination>): number {
  return [...map.values()].filter((d) => d.from === "suggested").length;
}

/**
 * The count the page asks a person about: suggestions that send an answer somewhere other than our
 * Word response. A Word suggestion is where an answer goes anyway, so it isn't held up as a question.
 */
export function toConfirm(map: Map<string, Destination>): number {
  return [...map.values()].filter((d) => d.from === "suggested" && d.value !== "word").length;
}

/** A place Ask set goes back to what it was, while the row still has the one it was given. */
const reverseDestination: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { before?: AnswerDestination | null; before_by?: string | null; before_at?: string | null; after?: AnswerDestination | null };
  const r = e.related_object_id ? db.select().from(requirements).where(eq(requirements.requirement_id, e.related_object_id)).get() : undefined;
  if (!r || r.status === "not_applicable") return { ok: false, why: "That requirement is no longer on the list, so there is nothing to put back." };
  if ((r.destination ?? null) !== (m.after ?? null)) return { ok: false, why: "Where it goes has changed since, so it stays as it is now." };
  db.update(requirements)
    .set({ destination: m.before ?? null, destination_by: m.before_by ?? null, destination_at: m.before_at ?? null })
    .where(eq(requirements.requirement_id, r.requirement_id))
    .run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement.destination_set",
    previous_state: r.destination,
    new_state: m.before ?? null,
    reason: UNDID,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { before: r.destination, before_by: r.destination_by, before_at: r.destination_at, after: m.before ?? null, how: "undone", heading: isHeading(r), ...reverses(e, by) },
  });
  return { ok: true };
};

export const DESTINATION_REVERSERS = {
  "requirement.destination_set": reverseDestination,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;

/** Rows a person placed, for Read again: a row someone placed is a row someone worked on. */
export function placedRows(db: Db, rfp_id: string): string[] {
  return db
    .select({ id: requirements.requirement_id, d: requirements.destination })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r) => r.d)
    .map((r) => r.id);
}
