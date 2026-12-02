import { randomUUID } from "node:crypto";
import { settleGateWithRow } from "./row-gate";
import { guessWaits, personWorkedOn, setAsideSignetWork, type Actor } from "@/lib/draft/untouched";
import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { txDb } from "@/lib/domain/tx";
import { MANDATORY_LEVEL } from "@/lib/domain/enums";
import { document_passages, expert_documents, required_artifacts, requirement_gates, requirements, response_items, sme_questions } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { normalize } from "./requirements";
import { HEADING_LEVELS, REMOVED_STATUS, headingPaths, inDocumentOrder, placeForLabel, positionFor, type HeadingLevel } from "./outline";
import { changedDetails, detailColumns, detailsOf, REQUIREMENT_CATEGORIES, type RequirementDetails } from "./details";
import { label } from "@/lib/rfp/labels";
import { outRefusal, personName } from "@/lib/forms/form-place";
import { rowName, rowNamer } from "./row-name";
import { isTitlePair } from "./title-split";

/**
 * A person adds the question extraction missed, corrects
 * one it got wrong, or takes one out. Each is one event under the person's name.
 *
 * Removing is a soft remove the rest of the app already reads: the row turns into
 * boilerplate (every question list filters on kind "question") with status
 * "not_applicable", so drafting, owners, exports and gates leave it alone, and the row
 * stays so a re-run of extraction still sees its text and doesn't add it back. A question
 * with a draft, an expert question or a settled gate is refused, with a sentence saying why.
 *
 * A correction survives a re-run the same way: extraction only adds rows, never rewrites
 * one, and it reads the wording a person replaced (from `requirement.edited` events) as
 * already seen, so the model's original wording isn't added back as a new question.
 */

export const KINDS = ["question", "instruction", "lead_in", "boilerplate", "heading"] as const;
export type RequirementKind = (typeof KINDS)[number];
export type MandatoryLevel = (typeof MANDATORY_LEVEL)[number];

export { REMOVED_STATUS };

export interface EditResult {
  ok: boolean;
  message: string;
  requirement_id?: string;
  /** The change's correlation id, for a page's Undo (a split). */
  batch?: string;
}

export interface RequirementInput {
  text: string;
  /** "3.2.1" or "Tab B row 7"; blank for none. */
  label?: string | null;
  mandatory_level: string;
  kind: string;
  /** D-174: "1", "2" or "3" when kind is heading; ignored otherwise. */
  heading_level?: string | number | null;
}

/** The level to store: 1-3 for a heading, null for anything else; undefined when a heading's level is missing. */
export function levelFor(kind: string, level: RequirementInput["heading_level"]): HeadingLevel | null | undefined {
  if (kind !== "heading") return null;
  const n = Number(level);
  return (HEADING_LEVELS as readonly number[]).includes(n) ? (n as HeadingLevel) : undefined;
}

/** The most words a person may write into one row (Add, Edit). A join or a split has no such rule (D-577, D-538). */
export const ROW_MAX_CHARS = 8000;

/**
 * Whether `text` is more than a person may make one row hold. The reader keeps a buyer's long clause
 * whole, so a row can already hold more: words no longer than the row's own (`was`) are never refused.
 */
export const tooLong = (text: string, was = "") => {
  // A form sends each line break as \r\n, so line breaks count as one character on both sides.
  const size = (t: string) => t.replace(/\r\n/g, "\n").length;
  return size(text) > ROW_MAX_CHARS && size(text) > size(was);
};

/** `was`: the row's words now, when the input corrects a row. */
export function checkInput(input: RequirementInput, was?: string): string | null {
  const heading = input.kind === "heading";
  if (!input.text.trim()) return heading ? "Write the heading first." : "Write the question first.";
  if (tooLong(input.text.trim(), was)) return "That is too long for one question. Split it into parts.";
  if (heading && input.text.trim().length > 300) return "That is long for a heading. Keep it to the heading's own words.";
  if (!(MANDATORY_LEVEL as readonly string[]).includes(input.mandatory_level)) return "Choose its requirement level.";
  if (!(KINDS as readonly string[]).includes(input.kind)) return "Choose what type of item it is.";
  if (levelFor(input.kind, input.heading_level) === undefined) return "Choose the heading's level: 1 to 4.";
  return null;
}

/** "Heading 2", "Question" and so on, for a message. */
export const itemWord = (kind: string, level: number | null) => (kind === "heading" ? `Heading ${level ?? 1}` : kind === "question" ? "Question" : KIND_WORDS[kind as RequirementKind] ?? "Item");

const cleanLabel = (label: string | null | undefined) => label?.trim().slice(0, 80) || null;

function requirementFor(db: Db, rfp_id: string, requirement_id: string) {
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  return r && r.rfp_id === rfp_id && r.status !== REMOVED_STATUS ? r : null;
}

/**
 * A row a person adds. With `after`, just below that row (D-174: a heading the extraction missed,
 * between #69 and #70); with a number, where that number falls; otherwise at the end. An inserted row shares the ordinal of the row above
 * it and reads after it, so no other row's number changes.
 */
/** D-342: `question_print` false adds a question whose words are left out of the response (a place for text under a heading). */
export function addRequirement(db: Db, input: RequirementInput & { rfp_id: string; actor_id: string; after?: string | null; question_print?: boolean | null }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Adding a question needs a named person." };
  const bad = checkInput(input);
  if (bad) return { ok: false, message: bad };
  const text = input.text.trim();
  let ordinal: number;
  // The ordinal later rows moved down from, so Undo this turn can move them back.
  let shifted_from: number | null = null;
  let label = cleanLabel(input.label);
  const rows = input.after ? [] : inDocumentOrder(db, input.rfp_id);
  // With no row picked, the number places it.
  const at = input.after ? null : positionFor(rows, input.label);
  const heading = input.kind === "heading";
  const place = input.after ? { after: input.after } : at === null ? placeForLabel(rows, input.label) : heading || at === rows.length ? (at > 0 ? { after: rows[at - 1].requirement_id } : { first: true as const }) : null;
  if (at !== null) label = null;
  if (at !== null && !heading && at < rows.length) {
    // The RFP numbers nothing, so "#70" is a place in the list: the new question reads #70 and today's #70 reads #71.
    ordinal = rows[at].ordinal;
    shifted_from = ordinal;
    db.update(requirements)
      .set({ ordinal: sql`${requirements.ordinal} + 1` })
      .where(and(eq(requirements.rfp_id, input.rfp_id), gte(requirements.ordinal, ordinal)))
      .run();
  } else if (place && "after" in place) {
    const above = requirementFor(db, input.rfp_id, place.after);
    if (!above) return { ok: false, message: "The row to add it under is gone. Reload and try again." };
    ordinal = above.ordinal;
  } else if (place) {
    ordinal = rows[0].ordinal - 1;
  } else {
    ordinal = db
      .select({ ordinal: requirements.ordinal })
      .from(requirements)
      .where(eq(requirements.rfp_id, input.rfp_id))
      .all()
      .reduce((max, r) => Math.max(max, r.ordinal + 1), 0);
  }
  const heading_level = levelFor(input.kind, input.heading_level) ?? null;
  const row = db
    .insert(requirements)
    .values({
      rfp_id: input.rfp_id,
      ordinal,
      requirement_text: text,
      normalized_requirement: text,
      category: "general",
      kind: input.kind as RequirementKind,
      heading_level,
      mandatory_level: input.mandatory_level as MandatoryLevel,
      source_label: label,
      question_print: input.kind === "question" && input.question_print === false ? false : null,
      // A person wrote it, so it starts confirmed rather than waiting on review.
      status: "confirmed",
    })
    .returning()
    .get();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirement.added",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    new_state: row.kind,
    related_object_type: "requirement",
    related_object_id: row.requirement_id,
    metadata: { text, label: row.source_label, mandatory_level: row.mandatory_level, kind: row.kind, heading_level, after: input.after ?? null, shifted_from, row, ...(row.question_print === false ? { question_print: false } : {}) },
  });
  return { ok: true, message: row.source_label ? `${row.source_label} added.` : `${itemWord(row.kind, heading_level)} added.`, requirement_id: row.requirement_id };
}

/**
 * What still hangs off a question: drafts and expert questions. Plain words for a refusal. D-521: a draft or a waiting
 * best guess that is Signet's alone (`untouchedSignetWork`) does not hold the row; it is `signet`, and the edit that
 * removes, retypes or joins the row away sets it aside under its own correlation (`setAsideSignetWork`), for Undo.
 */
/** A person's edit, as the events of a set aside name it (D-521). */
const asActor = (actor_id: string, correlation_id: string, via: Actor["via"] = "button"): { principal: Actor; correlation_id: string } => ({ principal: { actor_id, correlation_id, via }, correlation_id });
/** How the person made the edit: a press, or a turn in Ask. The set aside records it (D-521). */
type Via = { via?: Actor["via"] };

export function requirementDependents(db: Db, requirement_id: string): { drafts: number; sme_questions: number; gate: string | null; signet: boolean } {
  const person = personWorkedOn(db, requirement_id);
  const all = db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).all().length;
  const drafts = person ? all : 0;
  const signet = !person && (all > 0 || guessWaits(db, requirement_id));
  const sme = db.select({ id: sme_questions.sme_question_id }).from(sme_questions).where(eq(sme_questions.requirement_id, requirement_id)).all().length;
  const gate = db
    .select({ d: requirement_gates.final_disposition })
    .from(requirement_gates)
    .where(and(eq(requirement_gates.requirement_id, requirement_id), ne(requirement_gates.final_disposition, "not_a_gate")))
    .get();
  return { drafts, sme_questions: sme, gate: gate?.d ?? null, signet };
}

/** "It has a draft answer and an expert question", or null when nothing needs it. */
export function hangsOff(d: ReturnType<typeof requirementDependents>): string | null {
  const parts: string[] = [];
  if (d.drafts) parts.push(d.drafts === 1 ? "a draft answer" : `${d.drafts} draft answers`);
  if (d.sme_questions) parts.push(d.sme_questions === 1 ? "an expert question" : `${d.sme_questions} expert questions`);
  return parts.length ? `It has ${parts.join(" and ")}` : null;
}

/** D-209: a correction may also set the row's details (`./details`); each one left out stays as it is. */
export function editRequirement(db: Db, input: RequirementInput & RequirementDetails & Via & { rfp_id: string; requirement_id: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Correcting a question needs a named person." };
  const r = requirementFor(db, input.rfp_id, input.requirement_id);
  if (!r) return { ok: false, message: "That question is gone. Reload and try again." };
  const bad = checkInput(input, r.requirement_text);
  if (bad) return { ok: false, message: bad };
  const details = detailColumns(input, r);
  if (!details.ok) return { ok: false, message: details.message };
  const moved = changedDetails(details.set, r);
  const detailNext = Object.fromEntries(moved.map((k) => [k, details.set[k]]));
  const detailBefore = Object.fromEntries(moved.map((k) => [k, detailsOf(r)[k]]));
  // Words and a number sent back as the row holds them stay exactly so, as a change to its details alone sends them (D-563).
  const text = input.text === r.requirement_text ? r.requirement_text : input.text.trim();
  const label = input.label === r.source_label ? r.source_label : cleanLabel(input.label);
  const fields = { requirement_text: text, source_label: label, mandatory_level: input.mandatory_level as MandatoryLevel, kind: input.kind as RequirementKind, heading_level: levelFor(input.kind, input.heading_level) ?? null };
  const unmarked = { requirement_text: r.requirement_text, source_label: r.source_label, mandatory_level: r.mandatory_level, kind: r.kind, heading_level: r.heading_level };
  const changedFields = (Object.keys(fields) as Array<keyof typeof fields>).filter((k) => fields[k] !== unmarked[k]);
  // D-587: a heading saved with nothing else changed confirms its level.
  const confirms = changedFields.length === 0 && moved.length === 0 && !input.drop_field;
  const mark = levelMark(r, fields, { ...input, chosen: true, confirms });
  const next = { ...fields, ...mark };
  const before = { ...unmarked, heading_level_by: r.heading_level_by, heading_level_at: r.heading_level_at };
  const changed: string[] = [...(Object.keys(next) as Array<keyof typeof next>).filter((k) => next[k] !== before[k] && k !== "heading_level_at"), ...moved];
  // Parsing step 2: the two reads differed on this row; a person saving it decides, even unchanged. Taking a cell off the row (D-563) is not a look at its kind, so it leaves that open.
  const second_read_kind = input.drop_field ? r.second_read_kind : null;
  if (r.second_read_kind && !second_read_kind) changed.push("second_read_kind");
  if (changed.length === 0) return { ok: false, message: "Nothing changed: it already reads that way." };
  const correlation_id = randomUUID();
  let aside = false;
  if (r.kind === "question" && next.kind !== "question") {
    const d = requirementDependents(db, r.requirement_id);
    const why = hangsOff(d);
    if (why) return { ok: false, message: `${why}, so it has to stay a question.` };
    aside = d.signet;
  }
  const normalized_requirement = next.requirement_text !== r.requirement_text ? text : r.normalized_requirement;
  // One transaction: Signet's work is never set aside on a row that did not change.
  db.transaction((tx) => {
    if (aside) setAsideSignetWork(txDb(tx), r.requirement_id, asActor(input.actor_id, correlation_id, input.via));
    tx.update(requirements).set({ ...next, ...detailNext, normalized_requirement, second_read_kind }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    recordEvent(tx, {
      rfp_id: input.rfp_id,
      event_type: "requirement.edited",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      // The earlier wording stays on the record, and a re-run of extraction reads it as already seen.
      metadata: {
        changed,
        before: { ...before, ...detailBefore, normalized_requirement: r.normalized_requirement, second_read_kind: r.second_read_kind },
        after: { ...next, ...detailNext, normalized_requirement, second_read_kind },
      },
    });
  });
  // D-587: a save that sets the level says so, since a save with nothing else changed did only that.
  const kept = mark.heading_level_by ? ` Heading ${next.heading_level} is now its level in the Word files.` : "";
  return { ok: true, message: `${label ?? itemWord(next.kind, next.heading_level)} saved.${kept}`, requirement_id: r.requirement_id, batch: correlation_id };
}

/**
 * D-587: the heading-level mark an edit writes. Only a level a person chose marks (`chosen`): the Edit form's
 * level, or Mark as with a level picked, by a press or by Ask on a person's turn. It marks a heading whose level
 * it sets or changes, or (`confirms`) one saved as it is. A task, a routine, an outside agent, a default level
 * (a heading a press makes starts at 1) and a kind settled from the two reads never mark. A row that stops being
 * a heading loses its mark; anything else keeps the mark it has.
 */
function levelMark(
  r: Pick<typeof requirements.$inferSelect, "kind" | "heading_level" | "heading_level_by">,
  next: { kind: RequirementKind; heading_level: number | null },
  by: { actor_id: string; via?: Actor["via"]; chosen: boolean; confirms: boolean },
): { heading_level_by?: string | null; heading_level_at?: string | null } {
  if (next.kind !== "heading") return r.heading_level_by ? { heading_level_by: null, heading_level_at: null } : {};
  const person = by.via === "button" || by.via === "ask";
  const sets = r.kind !== "heading" || r.heading_level !== next.heading_level || (by.confirms && r.heading_level_by !== by.actor_id);
  return by.chosen && person && sets ? { heading_level_by: by.actor_id, heading_level_at: new Date().toISOString() } : {};
}

export const KIND_WORDS: Record<RequirementKind, string> = { question: "Question to answer", instruction: "Instruction", lead_in: "Lead-in", boilerplate: "Boilerplate", heading: "Heading" };

/**
 * Several requirements' kind at once in one call, not one Edit each. Each change is its own `requirement.edited` event, as one Edit
 * would make, so a re-read keeps them. A question with a draft or an expert question stays a
 * question, and the message says how many.
 */
export function changeRequirementKinds(
  db: Db,
  input: Via & {
    rfp_id: string;
    requirement_ids: string[];
    kind: string;
    heading_level?: string | number | null;
    actor_id: string;
    /** A reading rule's run settles as Signet, under the run's id, so one Undo takes the run back. */
    as_signet?: { correlation_id: string };
    /** A person's press that marks several kinds at once (`changeRequirementKindsEach`) writes them all under one id, for one Undo. */
    batch?: string;
    /** D-587: the person picked this heading level (Mark as, or Ask on their turn), so it is the level the Word files use. */
    level_chosen?: boolean | null;
  },
): EditResult {
  if (!input.actor_id) return { ok: false, message: "Changing the kind needs a named person." };
  if (!(KINDS as readonly string[]).includes(input.kind)) return { ok: false, message: "Choose what kind of item they are." };
  const kind = input.kind as RequirementKind;
  const heading_level = levelFor(kind, input.heading_level);
  if (heading_level === undefined) return { ok: false, message: "Choose the heading's level: 1 to 4." };
  const ids = [...new Set(input.requirement_ids.filter(Boolean))];
  if (ids.length === 0) return { ok: false, message: "Choose at least one requirement." };
  const correlation_id = input.as_signet?.correlation_id ?? input.batch ?? randomUUID();
  let changed = 0;
  let held = 0;
  let gone = 0;
  for (const id of ids) {
    const r = requirementFor(db, input.rfp_id, id);
    if (!r) {
      gone++;
      continue;
    }
    // A row the two reads differed on is settled by a person marking it, even as what it already is.
    // D-587: so is a heading whose level no person has set yet.
    const mark = levelMark(r, { kind, heading_level }, { ...input, chosen: !!input.level_chosen && !input.as_signet, confirms: true });
    if (r.kind === kind && r.heading_level === heading_level && !r.second_read_kind && !("heading_level_by" in mark)) continue;
    let aside = false;
    if (r.kind === "question" && kind !== "question") {
      const d = requirementDependents(db, r.requirement_id);
      if (hangsOff(d)) {
        held++;
        continue;
      }
      aside = d.signet;
    }
    const before = { requirement_text: r.requirement_text, source_label: r.source_label, mandatory_level: r.mandatory_level, kind: r.kind, heading_level: r.heading_level, heading_level_by: r.heading_level_by, heading_level_at: r.heading_level_at };
    // One transaction per row: Signet's work is never set aside on a row that did not change.
    db.transaction((tx) => {
      if (aside) setAsideSignetWork(txDb(tx), r.requirement_id, asActor(input.actor_id, correlation_id, input.via));
      tx.update(requirements).set({ kind, heading_level, ...mark, second_read_kind: null }).where(eq(requirements.requirement_id, r.requirement_id)).run();
      recordEvent(tx, {
        rfp_id: input.rfp_id,
        event_type: "requirement.edited",
        actor_type: input.as_signet ? "system" : "user",
        actor_id: input.actor_id,
        correlation_id,
        related_object_type: "requirement",
        related_object_id: r.requirement_id,
        metadata: {
          changed: r.second_read_kind ? ["kind", "second_read_kind"] : ["kind"],
          before: { ...before, normalized_requirement: r.normalized_requirement, second_read_kind: r.second_read_kind },
          after: { ...before, kind, heading_level, ...mark, normalized_requirement: r.normalized_requirement, second_read_kind: null },
        },
      });
    });
    changed++;
  }
  const named = kind === "heading" ? `Heading ${heading_level}` : KIND_WORDS[kind];
  if (!changed && !held && !gone) return { ok: false, message: `Nothing changed: ${ids.length === 1 ? "it is" : "they are"} already marked ${named}.` };
  const removed = gone ? `${gone} ${gone === 1 ? "was" : "were"} removed by someone else.` : "";
  if (!changed) {
    const stays = held ? `${held === 1 ? "1 has" : `${held} have`} a draft or an expert question, so ${held === 1 ? "it stays a question" : "they stay questions"}.` : "";
    return { ok: false, message: `Nothing changed: ${[stays, removed].filter(Boolean).join(" ")}` };
  }
  const parts = [`${changed} marked ${named}.`];
  if (held) parts.push(`${held === 1 ? "1 stays a question: it has" : `${held} stay questions: they have`} a draft or an expert question.`);
  if (removed) parts.push(removed);
  return { ok: true, message: parts.join(" "), batch: correlation_id };
}

/**
 * Upload-to-draft P2: one press on Start's "not questions" card. Each row is marked as its own guess (an instruction guess
 * stays an instruction, so it stays on the check list; a boilerplate guess becomes boilerplate), all under one batch, so
 * one Undo takes the whole press back (`unmarkKinds`). A heading starts at level 1. The message joins each kind's own.
 */
export function changeRequirementKindsEach(db: Db, input: Via & { rfp_id: string; marks: ReadonlyArray<{ kind: string; requirement_ids: string[] }>; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Changing the kind needs a named person." };
  const marks = input.marks.filter((m) => m.requirement_ids.length);
  if (!marks.length) return { ok: false, message: "Choose at least one requirement." };
  const batch = randomUUID();
  // One transaction, so an error part way rolls back every kind. A kind that changes no row (each one a question with a
  // draft, say) is not an error: the other kinds still change, and its own words stay in the message, so the person sees it.
  const said = db.transaction((tx) =>
    marks.map((m) => changeRequirementKinds(txDb(tx), { rfp_id: input.rfp_id, requirement_ids: m.requirement_ids, kind: m.kind, heading_level: m.kind === "heading" ? 1 : null, actor_id: input.actor_id, via: input.via, batch })),
  );
  const message = said.map((r) => r.message).join(" ");
  return said.some((r) => r.ok) ? { ok: true, message, batch } : { ok: false, message };
}

/** D-306: the "How required" words, for messages. */
export const LEVEL_WORDS: Record<MandatoryLevel, string> = { mandatory: "Mandatory", scored: "Scored", requested: "Requested", informational: "Informational", unknown: "Unknown" };

/**
 * D-306. Several requirements' "How required" at once, as Mark as does for the kind. Each change is
 * its own `requirement.edited` event, so a re-read keeps it and Undo this turn reverses it. A heading
 * is not a requirement, so it keeps its own and the message says how many.
 */
export function changeRequirementLevels(db: Db, input: { rfp_id: string; requirement_ids: string[]; mandatory_level: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Changing the requirement level needs a named person." };
  if (!(MANDATORY_LEVEL as readonly string[]).includes(input.mandatory_level)) return { ok: false, message: "Choose their requirement level." };
  const level = input.mandatory_level as MandatoryLevel;
  const ids = [...new Set(input.requirement_ids.filter(Boolean))];
  if (ids.length === 0) return { ok: false, message: "Choose at least one requirement." };
  const correlation_id = randomUUID();
  let changed = 0;
  let headings = 0;
  let gone = 0;
  for (const id of ids) {
    const r = requirementFor(db, input.rfp_id, id);
    if (!r) {
      gone++;
      continue;
    }
    if (r.kind === "heading") {
      headings++;
      continue;
    }
    if (r.mandatory_level === level) continue;
    db.update(requirements).set({ mandatory_level: level }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    const before = { requirement_text: r.requirement_text, source_label: r.source_label, mandatory_level: r.mandatory_level, kind: r.kind, heading_level: r.heading_level };
    recordEvent(db, {
      rfp_id: input.rfp_id,
      event_type: "requirement.edited",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { changed: ["mandatory_level"], before, after: { ...before, mandatory_level: level } },
    });
    changed++;
  }
  const named = LEVEL_WORDS[level];
  const rows = (n: number) => (n === 1 ? "1 row" : `${n} rows`);
  const same = ids.length - changed - headings - gone;
  const already = same ? `${same === 1 ? "1 was" : `${same} were`} already ${named}.` : "";
  const skipped = headings ? `${headings === 1 ? "1 heading was" : `${headings} headings were`} not changed.` : "";
  const removed = gone ? `${gone} ${gone === 1 ? "was" : "were"} removed by someone else.` : "";
  if (!changed) return { ok: false, message: ["Nothing changed.", already, skipped, removed].filter(Boolean).join(" ") };
  return { ok: true, message: [`Set ${rows(changed)} to ${named}.`, already, skipped, removed].filter(Boolean).join(" ") };
}

/**
 * D-578. Several rows' category at once, from Mark as, so a long list of gates is sorted for the person who sends them.
 * The category is the one a gate on the row shows in the gates export, and the one its group comes from when nobody chose
 * an expert. Each change is its own `requirement.edited` event, so a re-read keeps it and Undo this turn reverses it.
 * A heading has no category to sort by, so it keeps its own and the message says how many.
 */
export function changeRequirementCategories(db: Db, input: { rfp_id: string; requirement_ids: string[]; category: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Changing the category needs a named person." };
  const category = input.category.trim();
  if (!(REQUIREMENT_CATEGORIES as readonly string[]).includes(category)) return { ok: false, message: "Choose a category from the list." };
  const ids = [...new Set(input.requirement_ids.filter(Boolean))];
  if (ids.length === 0) return { ok: false, message: "Choose at least one requirement." };
  const correlation_id = randomUUID();
  let changed = 0;
  let headings = 0;
  let gone = 0;
  // One change: every row or none.
  db.transaction(() => {
    for (const id of ids) {
      const r = requirementFor(db, input.rfp_id, id);
      if (!r) {
        gone++;
        continue;
      }
      if (r.kind === "heading") {
        headings++;
        continue;
      }
      if (r.category === category) continue;
      db.update(requirements).set({ category }).where(eq(requirements.requirement_id, r.requirement_id)).run();
      recordEvent(db, {
        rfp_id: input.rfp_id,
        event_type: "requirement.edited",
        actor_type: "user",
        actor_id: input.actor_id,
        correlation_id,
        related_object_type: "requirement",
        related_object_id: r.requirement_id,
        metadata: { changed: ["category"], before: { category: r.category }, after: { category } },
      });
      changed++;
    }
  });
  const named = label(category);
  const rows = (n: number) => (n === 1 ? "1 row" : `${n} rows`);
  const same = ids.length - changed - headings - gone;
  const already = same ? `${same === 1 ? "1 was" : `${same} were`} already ${named}.` : "";
  const skipped = headings ? `${headings === 1 ? "1 heading was" : `${headings} headings were`} not changed.` : "";
  const removed = gone ? `${gone} ${gone === 1 ? "was" : "were"} removed by someone else.` : "";
  if (!changed) return { ok: false, message: ["Nothing changed.", already, skipped, removed].filter(Boolean).join(" ") };
  return { ok: true, message: [`Set ${rows(changed)} to ${named}.`, already, skipped, removed].filter(Boolean).join(" ") };
}

/** D-545: what Remove or a join adds when a row it took off had a gate. */
const GATE_WENT = " Its gate is recorded as Not a gate.";
const GATES_WENT = " A gate on a row joined in is recorded as Not a gate.";

export function removeRequirement(db: Db, input: Via & { rfp_id: string; requirement_id: string; actor_id: string; reason?: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Removing a question needs a named person." };
  const r = requirementFor(db, input.rfp_id, input.requirement_id);
  if (!r) return { ok: false, message: "That question is already gone. Reload to see the list." };
  const d = requirementDependents(db, r.requirement_id);
  const why = hangsOff(d);
  if (why) return { ok: false, message: `${why} that ${d.drafts + d.sme_questions === 1 ? "depends" : "depend"} on it, so it cannot be removed.` };
  const correlation_id = randomUUID();
  // One transaction: Signet's work is never set aside on a row that stays.
  const gate = db.transaction((tx) => {
    if (d.signet) setAsideSignetWork(txDb(tx), r.requirement_id, asActor(input.actor_id, correlation_id, input.via));
    // D-545: its gate never holds it; the gate is recorded as Not a gate in the same act, and Undo puts it back.
    const gate = settleGateWithRow(txDb(tx), { requirement_id: r.requirement_id, actor_id: input.actor_id, correlation_id, notes: "The question was removed." });
    tx.update(requirements).set({ kind: "boilerplate", heading_level: null, status: REMOVED_STATUS }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    recordEvent(tx, {
      rfp_id: input.rfp_id,
      event_type: "requirement.removed",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      previous_state: r.kind,
      new_state: REMOVED_STATUS,
      reason: input.reason?.trim() || null,
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { text: r.requirement_text, label: r.source_label, kind: r.kind, heading_level: r.heading_level, status: r.status, ...(gate ? { gate_with_row: gate } : {}) },
    });
    return gate;
  });
  return { ok: true, message: `${rowName(db, r.requirement_id) ?? "That row"} removed.${gate ? GATE_WENT : ""}` };
}

/**
 * D-174. One question the extraction split in two: the row below's
 * words go on the end of this one and that row is removed, as Edit then Remove would do, under
 * one correlation id. `next_id` is the row the person sees below, so the join is exactly what
 * they confirmed. Refused for a heading, or when a draft or an expert question hangs (a gate is recorded as Not a gate, D-545)
 * off the row below.
 */
export function joinWithNext(db: Db, input: Via & { rfp_id: string; requirement_id: string; next_id: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Joining needs a named person." };
  const r = requirementFor(db, input.rfp_id, input.requirement_id);
  const next = input.next_id && input.next_id !== input.requirement_id ? requirementFor(db, input.rfp_id, input.next_id) : null;
  if (!r || !next) return { ok: false, message: "One of those rows is gone. Reload and try again." };
  const named = rowNamer(db, input.rfp_id);
  const name = (x: { requirement_id: string }) => named(x.requirement_id);
  // D-427: a heading cut from this question joins back as a picked pair does, into the question.
  // D-564, D-569: and a pair with a heading in it joins as a picked pair does.
  // D-569: and when the next row has the work, it is the row kept, as a picked pair does.
  const d = requirementDependents(db, next.requirement_id);
  if (isTitlePair(r, next) || r.kind === "heading" || next.kind === "heading" || hangsOff(d)) return joinRows(db, { rfp_id: input.rfp_id, requirement_ids: [r.requirement_id, next.requirement_id], actor_id: input.actor_id, via: input.via });
  // D-577: a join has no length rule: its words are the rows' own words, as the reader may keep a long clause whole.
  const text = joinedText(db, [r, next]);
  const correlation_id = randomUUID();
  const before = { requirement_text: r.requirement_text, source_label: r.source_label, mandatory_level: r.mandatory_level, kind: r.kind, heading_level: r.heading_level };
  const source_reference_ids = [...new Set([...r.source_reference_ids, ...next.source_reference_ids])];
  const passage_ids = [...new Set([...r.passage_ids, ...next.passage_ids])];
  const gate = db.transaction((tx) => {
    // D-521: the row joined in goes, and Signet's draft on it with it; Undo of the join puts both back.
    if (d.signet) setAsideSignetWork(txDb(tx), next.requirement_id, asActor(input.actor_id, correlation_id, input.via));
    // D-545: and its gate is recorded as Not a gate, which Undo of the join puts back.
    const gate = settleGateWithRow(txDb(tx), { requirement_id: next.requirement_id, actor_id: input.actor_id, correlation_id, notes: `Joined into ${name(r)}.` });
    tx.update(requirements)
      .set({ requirement_text: text, normalized_requirement: text, source_reference_ids, passage_ids })
      .where(eq(requirements.requirement_id, r.requirement_id))
      .run();
    tx.update(requirements).set({ kind: "boilerplate", heading_level: null, status: REMOVED_STATUS }).where(eq(requirements.requirement_id, next.requirement_id)).run();
    return gate;
  });
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirement.edited",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: {
      changed: ["requirement_text"],
      joined: next.requirement_id,
      before: { ...before, normalized_requirement: r.normalized_requirement, source_reference_ids: r.source_reference_ids, passage_ids: r.passage_ids },
      after: { ...before, requirement_text: text, normalized_requirement: text, source_reference_ids, passage_ids },
    },
  });
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirement.removed",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id,
    previous_state: next.kind,
    new_state: REMOVED_STATUS,
    reason: `Joined into ${name(r)}`,
    related_object_type: "requirement",
    related_object_id: next.requirement_id,
    metadata: { text: next.requirement_text, label: next.source_label, kind: next.kind, heading_level: next.heading_level, status: next.status, joined_into: r.requirement_id, ...(gate ? { gate_with_row: gate } : {}) },
  });
  return { ok: true, message: `${name(next)} joined into ${name(r)}.${gate ? GATE_WENT : ""}`, requirement_id: r.requirement_id };
}

/**
 * D-350. Joined rows' words as the file lays them out (Joana, State of Minnesota): a row that starts its own
 * passage in the file starts a new line, and a row the file prints with a bullet or a number keeps it in
 * front, since the joined row loses its own number. Rows cut from inside one passage, or typed by a person,
 * join with a space, as a sentence the read cut in two does.
 */
function joinedText(db: Db, rows: readonly Row[], kept: Row = rows[0]): string {
  const firsts = rows.map((r) => r.passage_ids[0]).filter((id): id is string => !!id);
  const printed = new Map(
    (firsts.length ? db.select({ id: document_passages.passage_id, text: document_passages.text, body_start: document_passages.body_start }).from(document_passages).where(inArray(document_passages.passage_id, firsts)).all() : []).map((p) => [
      p.id,
      p.text.slice(0, p.body_start).trim(),
    ]),
  );
  // The kept row's own number shows beside it in the list, so only its bullet goes in its words.
  const marker = (r: Row, top: boolean) => {
    const m = printed.get(r.passage_ids[0] ?? "") || (top ? "" : (r.source_label ?? ""));
    return !m || (top && r.source_label) || r.requirement_text.trimStart().startsWith(m) ? "" : `${m} `;
  };
  return rows.reduce((text, r, i) => {
    if (i === 0) return marker(r, r === kept) + r.requirement_text.trimEnd();
    const last = rows[i - 1].passage_ids.at(-1);
    // A row cut from inside the passage the row above ends in goes on with a space: the passage's marker is already above.
    if (last && r.passage_ids[0] === last) return `${text} ${r.requirement_text.trim()}`;
    const m = marker(r, r === kept);
    const own = !!m || (!!last && !!r.passage_ids[0]);
    return `${text}${own ? "\n" : " "}${m}${r.requirement_text.trim()}`;
  }, "");
}

/** The most rows one Join takes: a run picked on the page, not a whole file. */
export const JOIN_MOST = 50;

type Row = typeof requirements.$inferSelect;

/** What a join does: the row kept, the rows that go, the kept row's words after, and what moves to it. */
export interface JoinPlan {
  into: Row;
  joined: Row[];
  text: string;
  source_label?: string | null;
  parent_requirement_id?: string | null;
  /** D-564, D-569: rows tied to a row that goes (`parent_requirement_id`), and the row each is tied to instead. */
  children?: Map<string, string | null>;
  /** D-564: per heading that goes, the expert requests that name its section and the row they name after. */
  sections?: Map<string, { docs: string[]; to: string }>;
  /** D-569: the rows picked are not all next to each other, so some words move to the kept row's place. */
  apart?: boolean;
}

/**
 * D-282, D-569. What a Join of these rows would do, or why it can't. Any rows picked on the list, of any kind and
 * anywhere in the RFP, become one row; the rows between them stay where they are. The row kept is the first in list
 * order, or the one row with a person's work on it (a draft answer or an expert question), so no work is lost; it keeps
 * its place, kind and level and takes every picked row's words in list order. Only two rows with work on them, which
 * cannot both be kept, refuse.
 */
export function planJoin(db: Db, input: { rfp_id: string; requirement_ids: readonly string[] }): string | JoinPlan {
  const ids = [...new Set(input.requirement_ids)];
  if (ids.length < 2) return "Pick two or more rows to join.";
  if (ids.length > JOIN_MOST) return `Join up to ${JOIN_MOST} rows at a time.`;
  const order = inDocumentOrder(db, input.rfp_id);
  const at = ids.map((id) => order.findIndex((r) => r.requirement_id === id));
  if (at.some((i) => i < 0)) return "One of those rows is gone. Reload and try again.";
  at.sort((a, b) => a - b);
  const rows = at.map((i) => order[i]);
  const named = rowNamer(db, input.rfp_id);
  const name = (x: { requirement_id: string }) => named(x.requirement_id);
  // D-427: a heading cut from the question right below it (one passage) joins back into the question, which keeps
  // its id and its work. The words are both rows' words as they stand now, so a person's edit is never lost. A heading
  // with work, a sent section or other rows under it joins as any rows do (D-569), so nothing refuses.
  if (rows.length === 2 && at[1] - at[0] === 1 && isTitlePair(rows[0], rows[1])) {
    const [heading, question] = rows;
    const title = heading.requirement_text.trim();
    const text = `${title}${/[:.?!]$/.test(title) ? "" : ":"} ${question.requirement_text.trim()}`;
    const clean =
      !hangsOff(requirementDependents(db, heading.requirement_id)) &&
      !sectionSent(db, heading) &&
      !db.select({ id: requirements.requirement_id, status: requirements.status }).from(requirements).where(eq(requirements.parent_requirement_id, heading.requirement_id)).all().some((c) => c.id !== question.requirement_id && c.status !== REMOVED_STATUS);
    if (clean) {
      // A question a person moved under the heading goes back to the heading's own section.
      const parent = question.parent_requirement_id === heading.requirement_id ? { parent_requirement_id: heading.parent_requirement_id } : {};
      return { into: question, joined: [heading], text, source_label: question.source_label ?? heading.source_label, ...parent };
    }
    // The question still keeps the heading's words in front, unless the heading has the work.
    return planAnyJoin(db, order, rows, name, { keep: question, text });
  }
  return planAnyJoin(db, order, rows, name);
}

const sectionSent = (db: Db, heading: Row) =>
  !!db.select({ id: expert_documents.expert_document_id }).from(expert_documents).where(eq(expert_documents.heading_requirement_id, heading.requirement_id)).get();

/** D-564: the expert requests that name each heading, by heading. */
function sentSections(db: Db, headings: readonly Row[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const ids = headings.filter((h) => h.kind === "heading").map((h) => h.requirement_id);
  if (!ids.length) return out;
  for (const d of db.select({ id: expert_documents.expert_document_id, heading: expert_documents.heading_requirement_id }).from(expert_documents).where(inArray(expert_documents.heading_requirement_id, ids)).all())
    if (d.heading) out.set(d.heading, [...(out.get(d.heading) ?? []), d.id]);
  return out;
}

/**
 * D-564, D-569. The general join. The row kept is the one with work, else the row of the strongest kind (question,
 * instruction, other, heading), first in list order among equals. Into a heading, the words go on one line (a joined row's own number in front of its
 * words when the kept heading has another, so no number is lost); into any other row, as the file lays them out
 * (`joinedText`). Rows tied to a heading that goes, and an expert request on it, move to the heading that holds its
 * rows by position after the join, so a draft reads the right parent and the expert keeps the rows they were sent
 * (D-545); rows tied to another row that goes are tied to the kept row. The kept row, if tied to a row that goes, takes
 * that row's parent. `prefer` is the row kept, and its words, when no row has work.
 */
function planAnyJoin(db: Db, order: Row[], rows: Row[], name: (x: Row) => string, prefer?: { keep: Row; text: string }): string | JoinPlan {
  const worked = rows.filter((r) => hangsOff(requirementDependents(db, r.requirement_id)));
  if (worked.length > 1) return `${worked.map(name).join(" and ")} each have a draft answer or an expert question, and only one can keep it. Join the other rows into one of them.`;
  // With no work on any row, the row of the strongest kind is kept, so a question never quietly stops being one.
  const strength = (r: Row) => (r.kind === "question" ? 0 : r.kind === "instruction" ? 1 : r.kind === "heading" ? 3 : 2);
  const strongest = rows.reduce((best, r) => (strength(r) < strength(best) ? r : best), rows[0]);
  const into = worked[0] ?? prefer?.keep ?? strongest;
  const joined = rows.filter((r) => r !== into);
  const gone = new Set(joined.map((r) => r.requirement_id));
  const heading = into.kind === "heading";
  const source_label = into.source_label ?? (heading ? (joined.find((h) => h.source_label)?.source_label ?? null) : null);
  const words = (r: Row) => {
    const own = r.requirement_text.trim();
    return r !== into && r.source_label && r.source_label !== source_label && !own.startsWith(r.source_label) ? `${r.source_label} ${own}` : own;
  };
  const text = prefer && into === prefer.keep ? prefer.text : heading ? rows.map(words).join(" ") : joinedText(db, rows, into);
  // The kept row tied to a row that goes takes that row's own parent, past any others that go.
  const byId = new Map(rows.map((r) => [r.requirement_id, r]));
  let parent = into.parent_requirement_id;
  while (parent && gone.has(parent)) parent = byId.get(parent)?.parent_requirement_id ?? null;
  // Headings hold rows by position, so a row's heading after the join is read off the list without the rows that go.
  const paths = headingPaths(order);
  const after = headingPaths(order.filter((r) => !gone.has(r.requirement_id)));
  const headingOf = (id: string) => (after.get(id) ?? []).filter((x) => x.requirement_id !== id).at(-1)?.requirement_id ?? null;
  // The heading that holds a removed heading's rows after the join: read off its first row that stays, else its nearest heading above that stays.
  const holder = (h: string) => {
    const row = order.find((r) => r.requirement_id !== h && !gone.has(r.requirement_id) && (paths.get(r.requirement_id) ?? []).some((x) => x.requirement_id === h));
    return row ? headingOf(row.requirement_id) : ((paths.get(h) ?? []).filter((x) => x.requirement_id !== h && !gone.has(x.requirement_id)).at(-1)?.requirement_id ?? (heading ? into.requirement_id : null));
  };
  const kinds = new Map(rows.map((r) => [r.requirement_id, r.kind]));
  const children = new Map(
    db
      .select({ id: requirements.requirement_id, status: requirements.status, parent: requirements.parent_requirement_id })
      .from(requirements)
      .where(inArray(requirements.parent_requirement_id, [...gone]))
      .all()
      .filter((c) => c.status !== REMOVED_STATUS && !gone.has(c.id) && c.id !== into.requirement_id)
      .map((c) => [c.id, kinds.get(c.parent!) === "heading" ? headingOf(c.id) : into.requirement_id] as const),
  );
  const sections = new Map<string, { docs: string[]; to: string }>();
  for (const [h, docs] of sentSections(db, joined)) {
    // With no heading left to hold the section, the expert keeps the kept row when it is all the section holds; else they would lose rows.
    const only = order.every((r) => r === into || r.requirement_id === h || gone.has(r.requirement_id) || !(paths.get(r.requirement_id) ?? []).some((x) => x.requirement_id === h));
    const to = holder(h) ?? (only ? into.requirement_id : null);
    if (!to) return `The section under ${name(byId.get(h)!)} was sent to an expert, and no heading would hold it after the join. Join it into a heading instead.`;
    sections.set(h, { docs, to });
  }
  const at = rows.map((r) => order.indexOf(r));
  const apart = at.some((i, k) => k > 0 && i !== at[k - 1] + 1);
  return { into, joined, text, source_label, children, sections, apart, ...(parent !== into.parent_requirement_id ? { parent_requirement_id: parent } : {}) };
}

/**
 * D-282. A run of rows picked on the page, made one: the top row takes the others' words and
 * citations and they come off the list, as Join with next does a pair at a time (`joinWithNext`),
 * under one correlation id so the page's Undo takes the whole join back (`unjoinRows`).
 */
export function joinRows(db: Db, input: Via & { rfp_id: string; requirement_ids: readonly string[]; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Joining needs a named person." };
  const plan = planJoin(db, input);
  if (typeof plan === "string") return { ok: false, message: plan };
  const { into: r, joined, text } = plan;
  const source_label = plan.source_label === undefined ? r.source_label : plan.source_label;
  const named = rowNamer(db, input.rfp_id);
  const name = (x: { requirement_id: string }) => named(x.requirement_id);
  const correlation_id = randomUUID();
  const before = { requirement_text: r.requirement_text, source_label: r.source_label, mandatory_level: r.mandatory_level, kind: r.kind, heading_level: r.heading_level };
  // D-427: the parent changes only when the kept row hung under the heading that goes; Undo puts it back.
  const reparent = plan.parent_requirement_id === undefined ? {} : { parent_requirement_id: plan.parent_requirement_id };
  const parentBefore = plan.parent_requirement_id === undefined ? {} : { parent_requirement_id: r.parent_requirement_id };
  const source_reference_ids = [...new Set([r, ...joined].flatMap((x) => x.source_reference_ids))];
  const passage_ids = [...new Set([r, ...joined].flatMap((x) => x.passage_ids))];
  const gated = db.transaction((tx) => {
    tx.update(requirements).set({ requirement_text: text, normalized_requirement: text, source_reference_ids, passage_ids, source_label, ...reparent }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    for (const j of joined) {
      // D-521: a row joined in goes, and Signet's draft on it with it; Undo of the join puts both back.
      if (requirementDependents(txDb(tx), j.requirement_id).signet) setAsideSignetWork(txDb(tx), j.requirement_id, asActor(input.actor_id, correlation_id, input.via));
      tx.update(requirements).set({ kind: "boilerplate", heading_level: null, status: REMOVED_STATUS }).where(eq(requirements.requirement_id, j.requirement_id)).run();
    }
    // D-564: an expert request on a heading joined in names the kept heading; the heading's removal records which, for Undo.
    for (const { docs, to } of plan.sections?.values() ?? []) tx.update(expert_documents).set({ heading_requirement_id: to }).where(inArray(expert_documents.expert_document_id, docs)).run();
    // D-564: rows tied to a row joined in are tied to the kept heading, or the heading above; each is its own edit, which Undo of the join takes back.
    for (const [id, to] of plan.children ?? []) {
      const child = tx.select({ parent: requirements.parent_requirement_id }).from(requirements).where(eq(requirements.requirement_id, id)).get();
      tx.update(requirements).set({ parent_requirement_id: to }).where(eq(requirements.requirement_id, id)).run();
      recordEvent(tx, {
        rfp_id: input.rfp_id,
        event_type: "requirement.edited",
        actor_type: "user",
        actor_id: input.actor_id,
        correlation_id,
        related_object_type: "requirement",
        related_object_id: id,
        metadata: { changed: ["parent_requirement_id"], joined_with: r.requirement_id, before: { parent_requirement_id: child?.parent ?? null }, after: { parent_requirement_id: to } },
      });
    }
    // D-545: a joined row's gate is recorded as Not a gate, which Undo of the join puts back.
    const gates = new Map(joined.map((j) => [j.requirement_id, settleGateWithRow(txDb(tx), { requirement_id: j.requirement_id, actor_id: input.actor_id, correlation_id, notes: `Joined into ${name(r)}.` })] as const));
    recordEvent(tx, {
      rfp_id: input.rfp_id,
      event_type: "requirement.edited",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: {
        changed: ["requirement_text"],
        joined: joined.map((j) => j.requirement_id),
        before: { ...before, normalized_requirement: r.normalized_requirement, source_reference_ids: r.source_reference_ids, passage_ids: r.passage_ids, ...parentBefore },
        after: { ...before, requirement_text: text, normalized_requirement: text, source_reference_ids, passage_ids, source_label, ...reparent },
      },
    });
    for (const j of joined) {
      recordEvent(tx, {
        rfp_id: input.rfp_id,
        event_type: "requirement.removed",
        actor_type: "user",
        actor_id: input.actor_id,
        correlation_id,
        previous_state: j.kind,
        new_state: REMOVED_STATUS,
        reason: `Joined into ${name(r)}`,
        related_object_type: "requirement",
        related_object_id: j.requirement_id,
        metadata: {
          text: j.requirement_text,
          label: j.source_label,
          kind: j.kind,
          heading_level: j.heading_level,
          status: j.status,
          joined_into: r.requirement_id,
          ...(gates.get(j.requirement_id) ? { gate_with_row: gates.get(j.requirement_id) } : {}),
          ...(plan.sections?.get(j.requirement_id) ? { sections_moved: plan.sections.get(j.requirement_id)!.docs, sections_to: plan.sections.get(j.requirement_id)!.to } : {}),
        },
      });
    }
    return [...gates.values()].some(Boolean);
  });
  // D-564: a heading's number is often not its own label, so the heading is named by its words.
  // The sentence ends with its own full stop, so the words' last full stop is dropped.
  const clip = text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text.replace(/\.$/, "");
  // D-569: a heading that takes other kinds of rows is named by its own words, not every word joined in.
  const own = r.requirement_text.trim().replace(/\.$/, "");
  const ownClip = own.length > 60 ? `${own.slice(0, 59).trimEnd()}…` : own;
  const said =
    r.kind !== "heading" ? `${joined.length + 1} rows joined into ${name(r)}.` : joined.every((j) => j.kind === "heading") ? `${joined.length + 1} headings joined into one: ${clip}.` : `${joined.length + 1} rows joined into the heading ${ownClip}.`;
  const sent = plan.sections?.size ? (![...plan.sections.values()].every((x) => x.to === r.requirement_id) ? " The section sent to an expert is now the section of the heading above it." : r.kind === "heading" ? " The section sent to an expert is now this heading's section." : " The expert it was sent to keeps this row.") : "";
  return { ok: true, message: `${said}${sent}${gated ? GATES_WENT : ""}`, requirement_id: r.requirement_id, batch: correlation_id };
}

/**
 * A form or attachment the instructions name that extraction missed. Its name is the
 * record; a second one with the same name is refused.
 */
export function addRequiredArtifact(db: Db, input: { rfp_id: string; name: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Adding a form needs a named person." };
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) return { ok: false, message: "Name the form or attachment first." };
  if (name.length > 200) return { ok: false, message: "That name is too long. Keep it under 200 characters." };
  const existing = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, input.rfp_id)).all();
  const same = existing.find((a) => normalize(a.name) === normalize(name));
  if (same) return { ok: false, message: `${same.name} is already on the list.` };
  const row = db.insert(required_artifacts).values({ rfp_id: input.rfp_id, name }).returning().get();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.added",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    related_object_type: "required_artifact",
    related_object_id: row.required_artifact_id,
    metadata: { artifact: name, row },
  });
  return { ok: true, message: `${name} added.` };
}

/**
 * One the instructions don't ask for after all. A provided one is refused until it's
 * cleared, so a file someone attached doesn't drop off the submission unnoticed. The
 * name stays on the event, and a re-run of extraction reads it and doesn't add it back.
 */
export function removeRequiredArtifact(db: Db, input: { rfp_id: string; required_artifact_id: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Removing a form needs a named person." };
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, input.required_artifact_id)).get();
  if (!a || a.rfp_id !== input.rfp_id) return { ok: false, message: "That one is already gone. Reload to see the list." };
  if (a.provided) return { ok: false, message: `${a.name} is marked provided. Remove the file or the mark first, then take it off the list.` };
  // D-412: a form out with an expert is taken back first.
  const out = outRefusal(db, input.rfp_id, a.required_artifact_id, personName(db));
  if (out) return out;
  db.delete(required_artifacts).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.removed",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    // The whole row, so Undo this turn can put it back as it was, id and all.
    metadata: { artifact: a.name, ai_run_id: a.ai_run_id, source_reference_ids: a.source_reference_ids, row: a },
  });
  return { ok: true, message: `${a.name} taken off the list.` };
}

/** What a split asks for: where the second row starts, and each part's kind. */
export interface SplitInput {
  rfp_id: string;
  requirement_id: string;
  /** Where the second part starts, as a character offset into the row's words (the page), or */
  at?: number | null;
  /** the words it starts with, which must appear once in the row past its first word (Ask). */
  second_starts?: string | null;
  first_kind: string;
  first_level?: string | number | null;
  second_kind: string;
  second_level?: string | number | null;
}

export interface SplitPart {
  text: string;
  kind: RequirementKind;
  heading_level: HeadingLevel | null;
}

export interface SplitPlan {
  row: typeof requirements.$inferSelect;
  first: SplitPart;
  second: SplitPart;
  /** The part that stays on the row, with its drafts, owner, expert questions, comments and gate: the question, else the first. */
  keeps: "first" | "second";
  dependents: ReturnType<typeof requirementDependents>;
}

/** Where the second part starts in `text`, at the start of a word past the first, or a refusal. */
function splitPoint(text: string, input: Pick<SplitInput, "at" | "second_starts">): number | string {
  const wordStart = (i: number) => i > 0 && i < text.length && /\s/.test(text[i - 1]) && !/\s/.test(text[i]);
  if (typeof input.at === "number") return wordStart(input.at) ? input.at : "Choose the word the second row starts with.";
  const words = input.second_starts?.trim();
  if (!words) return "Say where the second row starts.";
  const hits: number[] = [];
  for (let i = text.indexOf(words); i >= 0; i = text.indexOf(words, i + 1)) if (wordStart(i)) hits.push(i);
  if (!hits.length) return `${JSON.stringify(words)} does not start a word in this row, past its first.`;
  if (hits.length > 1) return `${JSON.stringify(words)} appears ${hits.length} times in this row. Quote more of the words the second row starts with.`;
  return hits[0];
}

function part(text: string, kind: string, level: string | number | null | undefined): SplitPart | string {
  if (!KINDS.includes(kind as RequirementKind)) return "Choose a kind for each part.";
  const heading_level = levelFor(kind, level as RequirementInput["heading_level"]);
  if (heading_level === undefined) return "Choose a level for the heading.";
  // No length rule: a part is the row's own words, never more of them than the row holds.
  return { text, kind: kind as RequirementKind, heading_level: heading_level ?? null };
}

/**
 * D-262. The plan for splitting a row in two at a word, both parts in the row's own words, or the
 * sentence that refuses it. Shared by the act and its preview, so both say the same.
 */
export function planSplit(db: Db, input: SplitInput): SplitPlan | string {
  const r = requirementFor(db, input.rfp_id, input.requirement_id);
  if (!r) return "That row is gone. Reload and try again.";
  const at = splitPoint(r.requirement_text, input);
  if (typeof at === "string") return at;
  const first = part(r.requirement_text.slice(0, at).trim(), input.first_kind, input.first_level);
  const second = part(r.requirement_text.slice(at).trim(), input.second_kind, input.second_level);
  if (typeof first === "string") return first;
  if (typeof second === "string") return second;
  if (!first.text || !second.text) return "Both parts need words.";
  const keeps = first.kind !== "question" && second.kind === "question" ? "second" : "first";
  const dependents = requirementDependents(db, r.requirement_id);
  const kept = keeps === "first" ? first : second;
  if (r.kind === "question" && kept.kind !== "question") {
    // D-521: Signet's own draft holds here too: a split is undone as one act, and its kept row's draft goes with the row.
    const why = hangsOff(dependents) ?? (dependents.signet ? "It has a draft answer" : null);
    if (why) return `${why}, so one part has to stay a question.`;
  }
  return { row: r, first, second, keeps, dependents };
}

/**
 * D-262. One row the reader cut wrong ("5. Proposal Requirements Interested vendors must submit…")
 * becomes two, in its own words, the counterpart of Join. The row keeps the part that is a
 * question, so its drafts, owner, expert questions, comments and gate stay on the question;
 * the other part is a new row just above or below it. The buyer's number stays with the first
 * part. One correlation id holds the edit and the add, so Undo this turn takes both back.
 */
/** A part as a toast names it: "a Heading 2", "a question", "boilerplate". */
const partWord = (p: SplitPart) =>
  p.kind === "heading" ? `a Heading ${p.heading_level ?? 1}` : ({ question: "a question", instruction: "an instruction", lead_in: "a lead-in", boilerplate: "boilerplate" } as Record<string, string>)[p.kind] ?? "an item";

export function splitRow(db: Db, input: SplitInput & { actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Splitting needs a named person." };
  const plan = planSplit(db, input);
  if (typeof plan === "string") return { ok: false, message: plan };
  const { row: r, first, second, keeps } = plan;
  const kept = keeps === "first" ? first : second;
  const made = keeps === "first" ? second : first;
  const correlation_id = randomUUID();
  const fields = (p: SplitPart, label: string | null) => ({
    requirement_text: p.text,
    normalized_requirement: p.text,
    source_label: label,
    kind: p.kind,
    heading_level: p.heading_level,
    mandatory_level: (p.kind === "heading" || p.kind === "boilerplate" ? "informational" : r.mandatory_level) as MandatoryLevel,
  });
  // A heading's print setting (D-261) goes with its heading part, the first if both are; a part that isn't
  // a heading has none. The second read's kind no longer applies to either part. Undo puts both back.
  const printed = r.kind === "heading" ? r.heading_print : null;
  const headingPart = first.kind === "heading" ? "first" : second.kind === "heading" ? "second" : null;
  const keptNext = { ...fields(kept, keeps === "first" ? r.source_label : null), second_read_kind: null, heading_print: headingPart === keeps ? printed : null };
  const before = { requirement_text: r.requirement_text, normalized_requirement: r.normalized_requirement, source_label: r.source_label, kind: r.kind, heading_level: r.heading_level, mandatory_level: r.mandatory_level, second_read_kind: r.second_read_kind, heading_print: r.heading_print };
  const ordinal = r.ordinal;
  const rowid = sql`(select rowid from ${requirements} where ${requirements.requirement_id} = ${r.requirement_id})`;
  let added!: typeof requirements.$inferSelect;
  let shifted_from: number | null = null;
  // Named before the split, while the row still has its label.
  const name = rowName(db, r.requirement_id) ?? "That row";
  db.transaction((tx) => {
    // The new row takes the row's ordinal and, written last, reads after every row already at it. So
    // the rows after it move down one place (a row added below it earlier shares its ordinal), and,
    // when the new row goes above, the row itself does too.
    const later = tx
      .select({ id: requirements.requirement_id })
      .from(requirements)
      .where(and(eq(requirements.rfp_id, r.rfp_id), sql`(${requirements.ordinal} > ${ordinal} or (${requirements.ordinal} = ${ordinal} and rowid > ${rowid}))`))
      .all();
    if (keeps === "second" || later.length) {
      shifted_from = ordinal;
      tx.update(requirements)
        .set({ ordinal: sql`${requirements.ordinal} + 1` })
        .where(and(eq(requirements.rfp_id, r.rfp_id), sql`(${requirements.ordinal} > ${ordinal} or (${requirements.ordinal} = ${ordinal} and rowid ${keeps === "second" ? sql`>=` : sql`>`} ${rowid}))`))
        .run();
    }
    tx.update(requirements).set(keptNext).where(eq(requirements.requirement_id, r.requirement_id)).run();
    added = tx
      .insert(requirements)
      .values({
        rfp_id: r.rfp_id,
        ordinal,
        ...fields(made, keeps === "second" ? r.source_label : null),
        category: r.category,
        source_reference_ids: r.source_reference_ids,
        // Its words are part of the same passages, so the page beside the list lights them for both rows.
        passage_ids: r.passage_ids,
        parent_requirement_id: r.parent_requirement_id,
        heading_print: headingPart && headingPart !== keeps ? printed : null,
        // A person cut it from the row, so it starts confirmed, as a row a person adds does.
        status: "confirmed",
      })
      .returning()
      .get();
  });
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirement.edited",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: {
      changed: (Object.keys(keptNext) as Array<keyof typeof keptNext>).filter((k) => keptNext[k] !== before[k]),
      split_into: added.requirement_id,
      before,
      after: keptNext,
    },
  });
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirement.added",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id,
    new_state: added.kind,
    related_object_type: "requirement",
    related_object_id: added.requirement_id,
    metadata: { text: added.requirement_text, label: added.source_label, mandatory_level: added.mandatory_level, kind: added.kind, heading_level: added.heading_level, split_from: r.requirement_id, shifted_from, row: added },
  });
  return { ok: true, message: `${name} split in two: ${partWord(first)}, then ${partWord(second)}.`, requirement_id: r.requirement_id, batch: correlation_id };
}
