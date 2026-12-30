import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import { appendEvent } from "@/lib/actions/events";
import type { AiGateway, UntrustedText } from "@/lib/ai-gateway/contracts";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { destinationReaderTask } from "@/lib/ai-gateway/tasks/destination-reader";
import { emit } from "@/lib/decide/context";
import type { Principal } from "@/lib/actions/principal";
import { alreadyReversed, reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { keptAtRevision } from "@/lib/domain/revisions";
import { ANSWER_DESTINATION, type AnswerDestination, type WorkflowEventType } from "@/lib/domain/enums";
import { DESTINATION_WORDS, isDestination, placeInSentence, type Shown } from "./destination-words";
import { package_items, requirements, workflow_events } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { typeByRule } from "@/lib/domain/actor-kind";
import { actorName } from "@/lib/shell/people";
import { isSpreadsheet } from "./context";
import { fileOfRows, type RowsRead } from "./list-confirm";
import { headingPaths, inDocumentOrder, isHeading } from "./outline";
import { RowsLeaseLost, stillHoldsRows } from "@/lib/chain/rows-lease";

/**
 * D-243. Where each answer goes: our Word response, the buyer's spreadsheet (filled in place, or worked
 * in Word first and filled after), the buyer's form, or the buyer's portal. A person sets it on a
 * heading for the questions under it, or on one question. Until someone does, the app suggests one
 * from what it already knows about the row: its answer type, its answer cell, and the file it was read
 * from. The suggestion is worked out each time and never stored; a person's Confirm stores it. Item 4 S2: a firm
 * suggestion (see `Suggestion`) is stored by Signet after reading (placeFirm), with Undo, so export follows it.
 *
 * A question takes, in order: its own value, the nearest heading above it with one, its suggestion.
 * A File upload question takes a file (D-222), whatever its section says, so it is never set here.
 *
 * D-248: where the RFP's own instructions say where answers go, the suggestion is what they say, with
 * their words as the reason (readPlaces). It is still a suggestion: a person's place wins.
 */

export { DESTINATION_WORDS, FORM_LINE, isDestination, placeInSentence, type Shown } from "./destination-words";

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
  /** D-248: the suggestion is what the RFP's instructions say, and `reason` quotes them. */
  said: boolean;
  /** Who set it and when, on `own` and `section`. */
  by: string | null;
  at: string | null;
  /** The heading it comes from, on `section`. */
  heading: { id: string; text: string } | null;
  /** Item 4 S2: the row is a heading. The to-confirm count is of answers, so a heading is not in it. */
  isHeading?: boolean;
  /** Item 4 S2: Signet set it (placeFirm), on `own` or `section`. */
  bySignet?: boolean;
  /** D-587: a File upload question read from the buyer's spreadsheet. Its words stay in that sheet and the file goes up, so it is not in our Word. */
  inSheet?: boolean;
  /** D-587: a person put that question in our Word too (its own place is Word), so the Word files print it. `by` and `at` say who and when. */
  inWord?: boolean;
  /**
   * D-610: a question a person sent to the buyer's spreadsheet that has no cell there. The spreadsheet cannot take
   * its answer, so the Word files keep it, and the answer is in one file, never in neither.
   */
  noCell?: boolean;
}

type Row = typeof requirements.$inferSelect;
/** The rows that carry a destination: headings for their sections, and questions. */
const carries = (r: Pick<Row, "kind">) => r.kind === "heading" || r.kind === "question";
const takesFile = (r: Pick<Row, "kind" | "response_type">) => r.kind === "question" && r.response_type === "file_upload";

/**
 * D-587: the one place a person may give a File upload question. Its file goes up whatever is set, so the only
 * choice is whether our Word prints its words too: Word, or nothing set (null) to leave that to where it was read.
 * Pure, so the act and its preview refuse the same values with the same words.
 */
export function fileRowRefusal(after: string | null): string | null {
  return after === null || after === "word" ? null : "It takes a separate file. Change its answer type to send it somewhere else.";
}

const FORM_FILES = ["submission_form", "pricing_form"];

/** A question's own suggestion, from its answer type, its answer cell and the file it was read from. */
function suggestOne(r: Row, file: { name: string | null; type: string } | undefined): Suggestion {
  if (takesFile(r)) return { value: "upload", reason: "Its answer type is File upload.", basis: "file_upload" };
  if (r.response_type === "portal_text") return { value: "portal", reason: "Its answer type is Portal text.", basis: "portal_type" };
  if (r.answer_slot) return { value: "spreadsheet", reason: "It has an answer cell in the buyer's spreadsheet.", basis: "answer_cell" };
  if (file && FORM_FILES.includes(file.type)) return { value: "buyer_form", reason: `It was read from ${file.name ?? "one of the buyer's forms"}, one of the buyer's forms.`, basis: "form_file" };
  if (r.response_type === "form" || r.response_type === "pricing") return { value: "buyer_form", reason: `Its answer type is ${r.response_type === "form" ? "Form" : "Pricing"}.`, basis: "form_type" };
  return { value: "word", reason: "It is answered in our response.", basis: "default" };
}

type PlaceRead = NonNullable<Row["place_read"]>;
/** What the RFP says. Where the row's own facts point somewhere other than Word and other than what it says, the two disagree. */
const saidSo = (p: PlaceRead, own?: Suggestion): Suggestion => ({
  value: p.value as Shown,
  reason: `The RFP says "${p.quote}".`,
  said: true,
  basis: !own || own.value === "word" || own.value === p.value ? "rfp_words" : "rfp_words_disagree",
});

/**
 * Every heading's section, by the heading's id: each row whose heading path runs through it, in list order. The path is
 * the outline's own (headingPaths), so a section ends wherever the response and resolve() say it does. One walk over the
 * rows, not one per heading: a read of about 12,000 rows has about 2,000 headings.
 */
export function sectionsOf(rows: readonly Row[], paths: ReadonlyMap<string, Row[]>): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const r of rows)
    for (const h of new Set(paths.get(r.requirement_id) ?? [])) {
      if (h === r) continue;
      const section = out.get(h.requirement_id);
      if (section) section.push(r);
      else out.set(h.requirement_id, [r]);
    }
  return out;
}

interface Worked {
  rows: Row[];
  paths: ReadonlyMap<string, Row[]>;
  /** Each heading's section, by its id (sectionsOf). */
  sections: Map<string, Row[]>;
  suggestion: Map<string, Suggestion>;
  /** D-587: the rows read from the buyer's spreadsheet: an answer cell there, or a workbook file. */
  inSheet: Set<string>;
}

/** What a suggestion rests on. `firmSuggestion` says which of these Signet sets by itself (item 4 S2). */
export type SuggestionBasis =
  | "rfp_words" // D-248: the RFP's instructions say where it goes.
  | "rfp_words_disagree" // the RFP's words, against the row's own facts that point to another place than Word.
  | "answer_cell" // it has an answer cell in the buyer's spreadsheet.
  | "file_upload" // its answer type is File upload.
  | "portal_type" // its answer type is Portal text.
  | "form_file" // its source file's type (package_items.document_type) is a submission or pricing form: the form holds its answer.
  | "form_type" // its answer type is Form or Pricing, which the reader gave, with nothing else behind it.
  | "heading_all" // a heading: every question under it goes there.
  | "heading_some" // a heading: most, not all, of its questions go there.
  | "default"; // nothing points anywhere: our Word response.

/**
 * Item 4 S2. Firm means a fact about the row, never a guess, because a wrong place takes an answer out of Word unseen.
 * Pure: one place for the rule. A heading is never firm, as Signet stores only on questions.
 */
export function firmSuggestion(basis: SuggestionBasis): boolean {
  return basis === "rfp_words" || basis === "answer_cell" || basis === "file_upload" || basis === "portal_type" || basis === "form_file";
}

type Suggestion = { value: Shown; reason: string; said?: boolean; basis: SuggestionBasis };

function work(db: Db, rfp_id: string, read?: RowsRead): Worked {
  const rows = read?.rows ?? inDocumentOrder(db, rfp_id);
  const paths = read?.paths ?? headingPaths(rows);
  const sections = sectionsOf(rows, paths);
  const fileOf = read?.fileOf ?? fileOfRows(db, rfp_id, rows);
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
  const suggestion = new Map<string, Suggestion>();
  const inSheet = new Set(
    rows
      .filter((r) => {
        const f = fileOf.get(r.requirement_id);
        return !!r.answer_slot || (!!f && isSpreadsheet(files.get(f)?.name));
      })
      .map((r) => r.requirement_id),
  );
  rows.forEach((r) => {
    if (r.kind === "question") {
      const f = fileOf.get(r.requirement_id);
      const own = suggestOne(r, f ? files.get(f) : undefined);
      // What the RFP says, on the row or the nearest heading above it that it names, beats the app's own guess.
      const said = takesFile(r) ? null : (r.place_read ?? [...(paths.get(r.requirement_id) ?? [])].reverse().find((h) => h.place_read)?.place_read ?? null);
      suggestion.set(r.requirement_id, said ? saidSo(said, own) : own);
    }
  });
  // A heading suggests what most of its questions do, a File upload question aside. A tie, or none, is Word.
  rows.forEach((r) => {
    if (!isHeading(r)) return;
    if (r.place_read) return suggestion.set(r.requirement_id, saidSo(r.place_read));
    const asked = (sections.get(r.requirement_id) ?? []).filter((q) => q.kind === "question" && !takesFile(q));
    const tally = new Map<Shown, number>();
    for (const q of asked) {
      const v = suggestion.get(q.requirement_id)!.value;
      tally.set(v, (tally.get(v) ?? 0) + 1);
    }
    const top = [...tally.entries()].sort((a, b) => b[1] - a[1]);
    if (!top.length) return suggestion.set(r.requirement_id, { value: "word", reason: "There are no questions under it yet.", basis: "default" });
    const [value, n] = top.length > 1 && top[0][1] === top[1][1] ? (["word", tally.get("word") ?? 0] as const) : top[0];
    const every = n === asked.length;
    suggestion.set(r.requirement_id, { value, reason: every ? `Every question under it goes there.` : `${n} of ${count(asked.length, "question")} under it go there.`, basis: every ? "heading_all" : "heading_some" });
  });
  return { rows, paths, sections, suggestion, inSheet };
}

/** D-610: a question sent to the spreadsheet with no answer cell there. A heading has no cell of its own, so it never is one. */
const withoutCell = (r: Row, value: string) => (r.kind === "question" && (value === "spreadsheet" || value === "spreadsheet_via_word") && !r.answer_slot ? { noCell: true as const } : {});

function resolve(w: Worked, roster?: Map<string, string>): Map<string, Destination> {
  const paths = w.paths;
  const out = new Map<string, Destination>();
  for (const r of w.rows) {
    if (!carries(r)) continue;
    const s = w.suggestion.get(r.requirement_id)!;
    const base = { suggested: s.value, reason: s.reason, said: !!s.said, by: null, at: null, heading: null, ...(isHeading(r) && { isHeading: true }) };
    if (takesFile(r)) {
      const inWord = r.destination === "word" && { inWord: true, by: r.destination_by ? actorName(r.destination_by, roster) : null, at: r.destination_at };
      out.set(r.requirement_id, { ...base, value: "upload", from: "file", ...(w.inSheet.has(r.requirement_id) && { inSheet: true }), ...inWord });
      continue;
    }
    if (r.destination) {
      out.set(r.requirement_id, { ...base, value: r.destination, from: "own", by: r.destination_by ? actorName(r.destination_by, roster) : null, at: r.destination_at, ...(r.destination_by === PLACE_SET_ACTOR && { bySignet: true }), ...withoutCell(r, r.destination) });
      continue;
    }
    // The nearest heading above with a value; a heading's own path ends with itself, so it is skipped.
    const above = (paths.get(r.requirement_id) ?? []).filter((h) => h.requirement_id !== r.requirement_id);
    const h = [...above].reverse().find((x) => x.destination);
    if (h?.destination) {
      out.set(r.requirement_id, { ...base, value: h.destination, from: "section", by: h.destination_by ? actorName(h.destination_by, roster) : null, at: h.destination_at, heading: { id: h.requirement_id, text: h.requirement_text }, ...(h.destination_by === PLACE_SET_ACTOR && { bySignet: true }), ...withoutCell(r, h.destination) });
      continue;
    }
    out.set(r.requirement_id, { ...base, value: s.value, from: "suggested" });
  }
  return out;
}

/** Where every heading and question on the RFP goes, by requirement id. Other rows aren't in it. */
export function destinations(db: Db, rfp_id: string, roster?: Map<string, string>, read?: RowsRead): Map<string, Destination> {
  if (roster || read) return resolve(work(db, rfp_id, read), roster);
  return new Map(keptAtRevision(db, "destinations", rfp_id, "", () => resolve(work(db, rfp_id))));
}

/** Whether a question's answer goes in the buyer's spreadsheet, filled in place or after Word. */
export const fillsSheet = (d: Destination | undefined) => d?.value === "spreadsheet" || d?.value === "spreadsheet_via_word";

/**
 * D-250: whether the Word documents for the buyer leave a question out, its answer going somewhere else.
 * Only where a person (on the row or its heading) set a place other than Word, never on a suggestion alone,
 * the rule the spreadsheet fill already follows. A File upload question stays in, as before, unless the
 * buyer's spreadsheet holds its words (D-587): then the sheet asks it and the file answers it. That is a fact of
 * the file it was read from, and a person who puts it in Word (`inWord`) still decides. A question sent to the
 * spreadsheet with no cell there stays in (D-610): the spreadsheet cannot take it.
 */
export const leavesWord = (d: Destination | undefined) => !!d && !d.noCell && (((d.from === "own" || d.from === "section") && d.value !== "word") || (d.from === "file" && !!d.inSheet && !d.inWord));

/**
 * D-426: a question a person sent to the buyer's form. Its answer leaves Word, but the Word files for the buyer
 * still print its question under its heading, with FORM_LINE in place of the answer, so the section stays
 * (Nikki, Oakland 9.0, 2026-11-06). The buyer's spreadsheet and portal stay out, as D-250 has it.
 */
export const pointsToForm = (d: Destination | undefined) => leavesWord(d) && d!.value === "buyer_form";

export interface DestinationResult {
  ok: boolean;
  message: string;
  /** How many rows a confirm stored. */
  set?: number;
  /** The rows a confirm stored, which the page's Undo hands back to their suggestion. */
  placed?: string[];
  /** D-532: the act's correlation id, which the page's Undo hands back to take the whole press back. */
  batch?: string;
}

function write(db: Db, principal: Pick<Principal, "actor_id" | "correlation_id" | "via">, r: Row, after: AnswerDestination | null, how: "confirmed" | "changed" | "cleared" | "undone") {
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
  const after = input.destination || null;
  const fileRefused = takesFile(r) ? fileRowRefusal(after) : null;
  if (fileRefused) return { ok: false, message: fileRefused };
  if (after !== null && !isDestination(after)) return { ok: false, message: `Choose where it goes: ${ANSWER_DESTINATION.map((d) => DESTINATION_WORDS[d]).join(", ")}.` };
  if (after === r.destination) return { ok: false, message: after ? `Nothing changed: it already goes in ${placeInSentence(after)}.` : "Nothing changed: nobody had set where it goes." };
  write(db, principal, r, after, after ? "changed" : "cleared");
  if (takesFile(r)) return { ok: true, message: after ? "Our Word response includes it too. Its file still goes up." : "It goes back to where it was read: a question from the buyer\u2019s spreadsheet stays out of our Word response." };
  const under = isHeading(r) ? " for the questions under it that have no place of their own" : "";
  return { ok: true, message: after ? `It goes in ${placeInSentence(after)}${under}.` : "It goes back to its heading's place, or the suggestion." };
}

/** D-532: how many of the picked rows a press would change, and why the rest stay. */
interface RowsPlan {
  change: Row[];
  already: number;
  file: number;
  noPlace: number;
  gone: number;
}

/** The picked rows sorted by what a press with `after` does to them. Pure, so the preview and the act agree. */
export function planRows(db: Db, rfp_id: string, ids: readonly string[], after: AnswerDestination | null): RowsPlan {
  const plan: RowsPlan = { change: [], already: 0, file: 0, noPlace: 0, gone: 0 };
  for (const id of new Set(ids)) {
    const r = rowOn(db, rfp_id, id);
    if (!r) plan.gone++;
    else if (!carries(r)) plan.noPlace++;
    else if (takesFile(r)) plan.file++;
    else if ((r.destination ?? null) === after) plan.already++;
    else plan.change.push(r);
  }
  return plan;
}

/** Why the picked rows a press leaves alone stay, in sentences after the first. */
function staysWords(p: RowsPlan, after: AnswerDestination | null): string[] {
  const n = (k: number, one: string, many: string) => (k === 1 ? `1 ${one}` : `${k} ${many}`);
  return [
    p.already ? `${n(p.already, after ? "already went there" : "had no place of its own", after ? "already went there" : "had no place of their own")}.` : "",
    p.file ? `${n(p.file, "takes a file, so it stays", "take a file, so they stay")}.` : "",
    p.noPlace ? `${n(p.noPlace, "is not a heading or a question, so it has no place", "are not headings or questions, so they have no place")}.` : "",
    p.gone ? `${n(p.gone, "was removed by someone else", "were removed by someone else")}.` : "",
  ].filter(Boolean);
}

const placeOf = (destination: string | null): AnswerDestination | null | "bad" => {
  const after = destination || null;
  return after !== null && !isDestination(after) ? "bad" : after;
};
const CHOOSE = `Choose where they go: ${ANSWER_DESTINATION.map((d) => DESTINATION_WORDS[d]).join(", ")}.`;

/**
 * D-532. Where the answers of the rows picked on Requirements go, in one press: each picked heading and
 * question takes the place as its own (a heading's covers the questions under it with none of their own),
 * or with none goes back to its heading's place or the suggestion. A File upload question and a row that
 * is not a heading or a question stay. One event per row under the press's correlation id, so the page's
 * Undo takes the press back whole and Ask's Undo this turn reverses each row (DESTINATION_REVERSERS).
 */
export function setDestinations(db: Db, principal: Principal, input: { rfp_id: string; requirement_ids: readonly string[]; destination: string | null }): DestinationResult {
  if (!input.requirement_ids.length) return { ok: false, message: "Select at least one heading or question." };
  const after = placeOf(input.destination);
  if (after === "bad") return { ok: false, message: CHOOSE };
  const plan = planRows(db, input.rfp_id, input.requirement_ids, after);
  const stays = staysWords(plan, after);
  if (!plan.change.length) return { ok: false, message: ["Nothing changed.", ...stays].join(" ") };
  db.transaction(() => {
    for (const r of plan.change) write(db, principal, r, after, after ? "changed" : "cleared");
  });
  const n = plan.change.length;
  const rows = n === 1 ? "1 row goes" : `${n} rows go`;
  const said = after ? `${rows} in ${placeInSentence(after)}.` : `${rows} back to ${n === 1 ? "its" : "their"} heading's place, or the suggestion.`;
  return { ok: true, message: [said, ...stays].join(" "), set: n, batch: principal.correlation_id };
}

/** The act a page press of Goes in runs; its correlation ids start with it (server.ts). */
const ROWS_ACT = "destination_set_rows";

/** The reason a place taken back on the page carries, which Activity shows beside it. */
export const UNPLACED = "Undo on Requirements put this place back.";

/**
 * D-532: the page's Undo of a Goes in on the picked rows. Each row goes back to the place and person it had,
 * through the reverser Undo this turn uses, while it still holds the place the press gave it; a row someone
 * placed since keeps that place, and the others still come back.
 */
export function undoSetDestinations(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): DestinationResult {
  // Only a Goes in press of its own: another act's correlation id is never this toast's to take back.
  if (!input.batch.startsWith(`${ROWS_ACT}-`)) return { ok: false, message: "That is not a Goes in press. Undo it where it was made." };
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.batch), eq(workflow_events.event_type, "requirement.destination_set")))
    .orderBy(sql`${workflow_events.sequence} desc`)
    .all()
    .filter((e) => !alreadyReversed(db, input.rfp_id, e.event_id));
  if (!events.length) return { ok: false, message: "Those places are already back as they were." };
  // Each row on its own: one changed since stays, and the rest still come back (the reverser writes nothing when it refuses).
  let back = 0;
  let why = "";
  db.transaction(() => {
    for (const e of events) {
      const r = reverseDestination(db, e, { principal, undoes_turn: input.batch, reason: UNPLACED });
      if (r.ok) back++;
      else why ||= r.why;
    }
  });
  if (!back) return { ok: false, message: why || "Those places were changed since, so they stay as they are now." };
  const kept = events.length - back;
  return { ok: true, message: kept ? `Back to where they were, except ${count(kept, "place")} changed since.` : "Back to where they were." };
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
      if (isHeading(w.rows[i])) (w.sections.get(id) ?? []).forEach((r) => targets.add(r.requirement_id));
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
  const message = input.requirement_ids?.length ? `Confirmed where ${count(n, "answer goes", "answers go")}.` : "Confirmed where every answer goes.";
  return { ok: true, message, set: placed.length, placed };
}

/** Who the firm-place events name: Signet, as a reading rule. */
export const PLACE_SET_ACTOR = "extract.placeSet";

/**
 * Item 4 S2. After reading, Signet sets where a question's answer goes when its suggestion is firm (`firmSuggestion`),
 * so export follows it (D-250 follows only a set place) and nobody is asked to confirm it. The same write as a person's
 * Confirm, as Signet, under the read's correlation id: one `requirement.destination_set` per question, undone by its
 * reverser. A Word suggestion is never stored, as with Confirm. No model call. Returns how many questions it set.
 */
export function placeFirm(db: Db, input: { rfp_id: string; correlation_id: string }): { placed: number } {
  const w = work(db, input.rfp_id);
  const now = resolve(w);
  // Only a question on the list that nobody is unsure of: a split row's place waits until it is settled.
  const rows = w.rows.filter((r) => r.kind === "question" && !r.second_read_kind && !takesFile(r) && now.get(r.requirement_id)?.from === "suggested");
  if (!rows.length) return { placed: 0 };
  // A person's choice stands both ways: a row with a person's place event (a confirm, change, clear or Undo), or one
  // Signet placed before, is left as it is, so a person's Undo of Signet's place is not done again on a later read.
  const decided = new Set(
    db
      .select({ id: workflow_events.related_object_id, actor_id: workflow_events.actor_id, actor_type: typeByRule() })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.event_type, "requirement.destination_set"), inArray(workflow_events.related_object_id, rows.map((r) => r.requirement_id))))
      .all()
      .filter((e) => e.actor_type !== "system" || e.actor_id === PLACE_SET_ACTOR)
      .map((e) => e.id),
  );
  const signet = { actor_id: PLACE_SET_ACTOR, correlation_id: input.correlation_id, via: "task" as const };
  let placed = 0;
  db.transaction(() => {
    for (const r of rows) {
      const s = w.suggestion.get(r.requirement_id)!;
      if (decided.has(r.requirement_id) || s.value === "word" || !firmSuggestion(s.basis)) continue;
      // Stored on the question itself, never on its heading: a question added under the heading later has no firm reason of its own.
      write(db, signet, r, s.value as AnswerDestination, "confirmed");
      placed++;
    }
  });
  return { placed };
}

/**
 * D-250: the page's Undo of a Confirm all, in one press. Each row the confirm stored goes back to what it was, but only
 * while its last change is still that confirm: a row someone placed since keeps the place they gave it.
 */
export function undoConfirm(db: Db, principal: Principal, input: { rfp_id: string; requirement_ids: string[] }): DestinationResult {
  const ids = [...new Set(input.requirement_ids)];
  if (!ids.length) return { ok: false, message: "Nothing to undo." };
  let back = 0;
  let kept = 0;
  db.transaction(() => {
    for (const id of ids) {
      const r = rowOn(db, input.rfp_id, id);
      if (!r) continue;
      const last = db
        .select()
        .from(workflow_events)
        .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.event_type, "requirement.destination_set"), eq(workflow_events.related_object_id, id)))
        .orderBy(sql`${workflow_events.sequence} desc`)
        .get();
      const m = (last?.metadata ?? {}) as { how?: string; after?: AnswerDestination | null; before?: AnswerDestination | null };
      if (m.how !== "confirmed" || (m.after ?? null) !== (r.destination ?? null)) {
        kept++;
        continue;
      }
      write(db, principal, r, m.before ?? null, "undone");
      back++;
    }
  });
  if (!back) return { ok: false, message: "Each of those places was changed since, so they stay as they are now." };
  return { ok: true, message: kept ? `Back to the suggestions, except ${count(kept, "place")} changed since.` : "Back to the suggestions." };
}

/** How many headings and questions still go where the app suggests, nobody having confirmed it. */
export function waitingCount(map: Map<string, Destination>): number {
  return [...map.values()].filter((d) => d.from === "suggested").length;
}

/** Suggestions nobody has confirmed that are the RFP's own words (D-248). */
export function saidCount(map: Map<string, Destination>): number {
  return [...map.values()].filter((d) => d.from === "suggested" && d.said).length;
}

/**
 * The count the page asks a person about: questions whose suggestion sends the answer somewhere other than our
 * Word response. A Word suggestion is where an answer goes anyway, so it isn't held up as a question. A heading is
 * not an answer, so it is not counted (item 4 S2): its questions are, one by one.
 */
export function toConfirm(map: Map<string, Destination>): number {
  return [...map.values()].filter((d) => d.from === "suggested" && d.value !== "word" && !d.isHeading).length;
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
    reason: by.reason ?? UNDID,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { before: r.destination, before_by: r.destination_by, before_at: r.destination_at, after: m.before ?? null, how: "undone", heading: isHeading(r), ...reverses(e, by) },
  });
  return { ok: true };
};

/** Rows a person placed, for Read again: a row someone placed is a row someone worked on. */
export function placedRows(db: Db, rfp_id: string): string[] {
  const set = db
    .select({ id: requirements.requirement_id, d: requirements.destination })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r) => r.d)
    .map((r) => r.id);
  // Item 4 S2: a row whose place a person changed, cleared or undid is theirs too, so Read again keeps it and Signet
  // does not place it again.
  const person = db
    .select({ id: workflow_events.related_object_id, actor_type: typeByRule() })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.destination_set")))
    .all()
    .filter((e) => e.actor_type !== "system" && e.id)
    .map((e) => e.id!);
  return [...new Set([...set, ...person])];
}

const READ_ACTOR = "extract.readPlaces";
const READ_EVENT = "requirements.places_read";
const PLACES: ReadonlySet<string> = new Set(["word", "spreadsheet", "buyer_form", "portal"]);
/** Spaces and line breaks as one space, and curly quotes as straight, so a copied quote is found as written. */
const flat = (t: string) => t.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\s+/g, " ").trim();

export interface PlacesReadResult {
  status: "ok" | "skipped" | "failed";
  /** Headings and questions the RFP's instructions gave a place to. */
  placed: number;
  /** Whether any row's suggestion from the instructions differs from the last read's, so Undo has something to put back. */
  changed?: boolean;
  message: string;
  ai_run_id: string | null;
}

/**
 * D-248. One fast read of the RFP's instruction rows against its outline (AI-TASK-039): where an
 * instruction says the answers to some sections or questions go, those rows take that place as their
 * suggestion, with the instruction's words as the reason. A place is kept only when its quote is in the
 * instruction row word for word, and only for headings and questions that are on the list. Each read
 * replaces the last. Never throws: a failed read is recorded and the earlier suggestions stand.
 */
export async function readPlaces(db: Db, gateway: Pick<AiGateway, "generate">, rfp_id: string, correlation_id: string, by: { type: "system" | "user"; id: string } | Principal = { type: "system", id: READ_ACTOR }): Promise<PlacesReadResult> {
  // inDocumentOrder leaves out removed rows (REMOVED_STATUS), as the preview does.
  const rows = inDocumentOrder(db, rfp_id);
  const outline = rows.filter(carries);
  const said = rows.filter((r) => r.kind === "instruction");
  if (!outline.length || !said.length) {
    clearReads(db, rfp_id);
    return { status: "skipped", placed: 0, message: said.length ? "There are no headings or questions to place yet." : "The RFP has no instructions to read.", ai_run_id: null };
  }
  const R = new Map<string, Row>(outline.map((r, i) => [`R${i + 1}`, r]));
  const I = new Map<string, Row>(said.map((r, i) => [`I${i + 1}`, r]));
  const line = (ref: string, r: Row) =>
    `[${ref}] ${[r.source_label, r.kind === "heading" ? `heading, level ${r.heading_level ?? 1}` : "question"].filter(Boolean).join(" · ")} · ${r.requirement_text.replace(/\s+/g, " ").slice(0, 240)}`;
  const outlineText: UntrustedText = { source_object_type: "requirement", source_object_id: "outline", text: [...R].map(([ref, r]) => line(ref, r)).join("\n") };
  const instructions: UntrustedText[] = [...I].map(([ref, r]) => ({ source_object_type: "requirement", source_object_id: ref, text: `[${ref}] ${r.requirement_text}` }));
  const files = db
    .select({ name: package_items.original_filename, type: package_items.document_type })
    .from(package_items)
    .where(onPackage(rfp_id))
    .all()
    .map((f) => ({ name: f.name ?? "Unnamed file", type: f.type }));

  let ai_run_id: string | null = null;
  try {
    const run = await gateway.generate(destinationReaderTask, { rows: outlineText, instructions, files }, { rfp_id, correlation_id });
    ai_run_id = run.ai_run_id;
    if (run.output.status !== "ok" || !run.output.result) throw new Error(`The AI declined to read them${run.output.failure?.summary ? ` (${run.output.failure.summary.trim().replace(/\.$/, "")})` : ""}.`);
    // A row two instructions send to different places is left to the app's own suggestion.
    const found = new Map<string, PlaceRead | null>();
    let dropped = 0;
    for (const p of run.output.result.places) {
      const from = I.get(p.instruction.trim());
      const quote = flat(p.quote);
      if (!from || !PLACES.has(p.goes) || quote.length < 4 || !flat(from.requirement_text).includes(quote)) {
        dropped++;
        continue;
      }
      for (const ref of p.rows) {
        const r = R.get(ref.trim());
        if (!r) continue;
        const prior = found.get(r.requirement_id);
        const place: PlaceRead = { value: p.goes, quote, from_requirement_id: from.requirement_id, ai_run_id: run.ai_run_id };
        found.set(r.requirement_id, prior === undefined ? place : prior && prior.value === p.goes ? prior : null);
      }
    }
    const kept = [...found].filter((e): e is [string, PlaceRead] => e[1] !== null);
    // What the last read left, so Undo can put it back (restoreRead).
    const before = db
      .select({ id: requirements.requirement_id, place_read: requirements.place_read })
      .from(requirements)
      .where(and(eq(requirements.rfp_id, rfp_id), isNotNull(requirements.place_read)))
      .all();
    db.transaction((tx) => {
      stillHoldsRows(tx);
      clearReads(tx, rfp_id);
      for (const [id, place] of kept) tx.update(requirements).set({ place_read: place }).where(eq(requirements.requirement_id, id)).run();
    });
    record(db, rfp_id, correlation_id, by, { placed: kept.length, dropped, ai_run_id, before });
    const message = kept.length ? `The RFP's instructions say where ${count(kept.length, "heading or question goes", "headings and questions go")}.` : "The RFP's instructions do not say where any answers go.";
    const sig = (rows: Array<[string, PlaceRead | null]>) => JSON.stringify(rows.map(([id, p]) => `${id}:${p?.value}:${p?.quote}`).sort());
    const changed = sig(before.map((r) => [r.id, r.place_read])) !== sig(kept);
    return { status: "ok", placed: kept.length, changed, message, ai_run_id };
  } catch (err) {
    if (err instanceof RowsLeaseLost) throw err;
    const reason = plainError(err);
    record(db, rfp_id, correlation_id, by, { placed: 0, dropped: 0, ai_run_id, failed: reason });
    return { status: "failed", placed: 0, message: `The instructions were not read. ${reason}`, ai_run_id };
  }
}

function clearReads(db: Pick<Db, "update">, rfp_id: string) {
  db.update(requirements).set({ place_read: null }).where(and(eq(requirements.rfp_id, rfp_id), isNotNull(requirements.place_read))).run();
}

type ReadMeta = { placed: number; dropped: number; ai_run_id: string | null; failed?: string; before?: Array<{ id: string; place_read: PlaceRead | null }> };

function record(db: Db, rfp_id: string, correlation_id: string, by: { type: "system" | "user"; id: string } | Principal, m: ReadMeta) {
  const event = {
    rfp_id,
    event_type: READ_EVENT,
    reason: m.failed ? `Not read: ${m.failed}` : `${m.placed} placed${m.dropped ? `, ${m.dropped} not kept` : ""}`,
    related_object_type: "rfp",
    related_object_id: rfp_id,
    metadata: { placed: m.placed, dropped: m.dropped, ai_run_id: m.ai_run_id, ...(m.failed ? { failed: m.failed } : { before: m.before ?? [] }) },
  } as const;
  // A person's read is their event, under their turn, so Undo this turn can find it.
  if ("actor_id" in by) appendEvent(db, by, event);
  else emit(db, { ...event, correlation_id, actor_type: by.type, actor_id: by.id });
}

/** The reads of the RFP's instructions on record, oldest first, with the takes-back among them. */
const readEvents = (db: Db, rfp_id: string) =>
  db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, READ_EVENT))).orderBy(sql`rowid`).all();

/** The read whose suggestions stand now: the latest that read anything and hasn't been taken back. */
function readInForce(db: Db, rfp_id: string): string | null {
  const stack: string[] = [];
  for (const e of readEvents(db, rfp_id)) {
    const m = (e.metadata ?? {}) as ReadMeta & { reverses?: string };
    if (m.reverses) {
      const i = stack.lastIndexOf(m.reverses);
      if (i >= 0) stack.splice(i, 1);
    } else if (!m.failed && m.ai_run_id) stack.push(e.event_id);
  }
  return stack.at(-1) ?? null;
}

/**
 * Takes one read back: the suggestions it left go, and the ones the read before left come back. Only
 * while it is the read in force, so a later read or Read again is never undone under it.
 */
function restoreRead(db: Db, rfp_id: string, e: { event_id: string; metadata: unknown }): { ok: true } | { ok: false; why: string } {
  const m = (e.metadata ?? {}) as ReadMeta;
  if (m.failed || !m.ai_run_id) return { ok: true };
  if (readInForce(db, rfp_id) !== e.event_id) return { ok: false, why: "The instructions were read again since, so those suggestions stay." };
  db.transaction((tx) => {
    clearReads(tx, rfp_id);
    for (const r of m.before ?? []) tx.update(requirements).set({ place_read: r.place_read }).where(eq(requirements.requirement_id, r.id)).run();
  });
  return { ok: true };
}

/** The page's Undo on a read's toast: the read named by its run, while nothing has replaced it. */
export function undoPlacesRead(db: Db, principal: Principal, input: { rfp_id: string; ai_run_id: string }): DestinationResult {
  const e = readEvents(db, input.rfp_id).find((x) => (x.metadata as ReadMeta | null)?.ai_run_id === input.ai_run_id && !(x.metadata as { reverses?: string }).reverses);
  if (!e) return { ok: false, message: "That read is no longer on record. Reload and try again." };
  const r = restoreRead(db, input.rfp_id, e);
  if (!r.ok) return { ok: false, message: r.why };
  appendEvent(db, principal, { rfp_id: input.rfp_id, event_type: READ_EVENT, reason: "Undone from the page.", related_object_type: "rfp", related_object_id: input.rfp_id, metadata: { reverses: e.event_id, reverses_type: READ_EVENT, how: "undone" } });
  return { ok: true, message: "The suggestions are back as they were." };
}

/** Undo this turn in Ask: the same take-back, from the read's own event. */
const reversePlacesRead: Reverser = (db, e, by) => {
  if (!e.rfp_id) return { ok: false, why: "That read names no RFP, so there is nothing to put back." };
  const r = restoreRead(db, e.rfp_id, e);
  if (!r.ok) return r;
  appendEvent(db, by.principal, { rfp_id: e.rfp_id, event_type: READ_EVENT, reason: UNDID, related_object_type: "rfp", related_object_id: e.rfp_id, metadata: { how: "undone", ...reverses(e, by) } });
  return { ok: true };
};
reversePlacesRead.takes = (e) => !(e.metadata as { reverses?: string } | null)?.reverses;

export const DESTINATION_REVERSERS = {
  "requirement.destination_set": reverseDestination,
  "requirements.places_read": reversePlacesRead,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;
