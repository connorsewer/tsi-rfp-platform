import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { LOCATOR_TYPE, SOURCE_OBJECT_TYPE } from "@/lib/domain/enums";
import { ask_parts, content_items, document_chunks, package_items, proposed_changes, requirements, response_items, source_references } from "@/lib/domain/schema";
import type { UntrustedSource } from "@/lib/ask/untrusted";
import { hiddenRfp } from "@/lib/shell/missing";
import { clipAtWord } from "@/lib/text/clip";
import { rowName } from "@/lib/extract/row-name-db";

/**
 * The words an always-human card's wording was drawn from, read from the record when the card
 * is made and again when it is pressed, never from Ask's text. Ask names the record it read them in (`source`), or "message"
 * for the person's own message on the card's turn; an act whose record already holds its words (an addendum's quote, a
 * field's reading) gives them in its preview.
 */
export interface SourceQuote {
  words: string;
  /** What holds them, as the app names it: a file, a question, an entry, "your message" (it finishes "From …"). */
  label: string;
  /** Where in it: "page 3", "Library". */
  detail?: string;
  href?: string;
  /** Text from outside TSI, by where it came from: the card marks it as the page does. */
  outside?: UntrustedSource;
  /** The place a source reference names, so a record the press writes can cite it (2c review, item 4). */
  ref: { source_object_type: (typeof SOURCE_OBJECT_TYPE)[number]; source_object_id: string; locator_type: (typeof LOCATOR_TYPE)[number]; locator_value: string };
}

/** The person's own message on the card's turn: what they typed or pasted. */
export const MESSAGE = "message";

const tokens = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}$%]+/gu) ?? [];

/**
 * D-421: whether `words` are the person's own, as their message holds them: trimmed, or a typo fixed, never reworded.
 * Their words run in the message's order. Within the run, a message word is skipped only where a corrected word stands
 * in its place, so dropping "not" from "does not offer" is a rewording (Code review). A few words may be corrected.
 */
export function theirWords(words: string, message: string): boolean {
  const said = tokens(message);
  const used = tokens(words);
  if (!used.length) return false;
  const allowed = Math.max(1, Math.floor(used.length / 10));
  // Each place the first matched word could start, read forward in order; the best reading decides.
  for (let start = 0; start < said.length; start++) {
    let at = start;
    let missing = 0;
    // Corrected words inside the run: only these may stand in for a skipped message word.
    let corrected = 0;
    let skipped = 0;
    let begun = false;
    for (const w of used) {
      const i = said.indexOf(w, at);
      if (i === -1 || (begun && i - at > allowed)) {
        missing++;
        if (begun) corrected++;
        continue;
      }
      if (!begun && i !== start) {
        missing = Infinity;
        break;
      }
      if (begun) skipped += i - at;
      begun = true;
      at = i + 1;
    }
    if (begun && missing <= allowed && skipped <= corrected) return true;
  }
  return false;
}

const WORDS_CHARS = 600;
const clipped = (text: string | null | undefined) => (text?.trim() ? clipAtWord(text.replace(/\s+/g, " ").trim(), WORDS_CHARS) : null);

/**
 * The words `source` names, read as things stand: a line of an RFP's file, a source reference, a question (the buyer's words),
 * a library entry, an answer, or the person's message on `turn_id`. Null when it names nothing that holds words, or a record
 * of a practice RFP `actor_id` can't see (D-132: it reads as never there), whatever led Ask to it.
 */
export function resolveSource(db: Db, source: string, turn_id: string | undefined, actor_id: string): SourceQuote | null {
  const seen = (rfp_id: string | null | undefined) => !rfp_id || !hiddenRfp(db, rfp_id, actor_id);
  if (source === MESSAGE) {
    if (!turn_id) return null;
    const said = db
      .select({ part: ask_parts.part })
      .from(ask_parts)
      .where(and(eq(ask_parts.turn_id, turn_id), eq(ask_parts.role, "user")))
      .orderBy(ask_parts.ordinal)
      .all()
      .map((p) => p.part as { type?: unknown; text?: unknown })
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text as string)
      .join("\n");
    const words = clipped(said);
    return words ? { words, label: "your message", ref: { source_object_type: "other", source_object_id: turn_id, locator_type: "record_field", locator_value: "message" } } : null;
  }
  const id = source.toLowerCase();

  const line = db
    .select({ id: document_chunks.chunk_id, file: document_chunks.package_item_id, rfp_id: document_chunks.rfp_id, kind: document_chunks.locator_type, at: document_chunks.locator_value, text: document_chunks.text, name: package_items.normalized_display_name })
    .from(document_chunks)
    .innerJoin(package_items, eq(package_items.package_item_id, document_chunks.package_item_id))
    .where(eq(document_chunks.chunk_id, id))
    .get();
  if (line) {
    const words = seen(line.rfp_id) ? clipped(line.text) : null;
    return words
      ? { words, label: line.name, detail: `${line.kind} ${line.at}`, href: `/rfps/${line.rfp_id}/package`, outside: "buyer_file", ref: { source_object_type: "package_item", source_object_id: line.file, locator_type: line.kind, locator_value: line.at } }
      : null;
  }

  const ref = referenceOf(db, id, actor_id);
  if (ref !== undefined) return ref;

  const question = db.select({ id: requirements.requirement_id, rfp_id: requirements.rfp_id, label: requirements.source_label, ordinal: requirements.ordinal, text: requirements.requirement_text, refs: requirements.source_reference_ids }).from(requirements).where(eq(requirements.requirement_id, id)).get();
  if (question) {
    const words = seen(question.rfp_id) ? clipped(question.text) : null;
    const at = question.refs.length ? referenceOf(db, question.refs[0], actor_id) : null;
    return words && at ? { ...at, words, label: `Question ${rowName(db, { rfp_id: question.rfp_id, requirement_id: question.id, source_label: question.label, ordinal: question.ordinal })}`, href: `/rfps/${question.rfp_id}/drafting?requirement=${question.id}` } : null;
  }

  const entry = db.select({ id: content_items.content_item_id, title: content_items.title, type: content_items.content_type, body: content_items.content_text_or_reference }).from(content_items).where(eq(content_items.content_item_id, id)).get();
  if (entry) {
    const words = entry.type === "attachment" || entry.type === "source_document" ? null : clipped(entry.body);
    return words ? { words, label: entry.title, detail: "Library", href: `/content/${entry.id}`, ref: { source_object_type: "content_item", source_object_id: entry.id, locator_type: "whole_document", locator_value: "body" } } : null;
  }

  const answer = db.select({ id: response_items.response_item_id, rfp_id: response_items.rfp_id, requirement_id: response_items.requirement_id, version: response_items.version, text: response_items.response_text, label: requirements.source_label }).from(response_items).leftJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id)).where(eq(response_items.response_item_id, id)).get();
  if (answer) {
    const words = seen(answer.rfp_id) ? clipped(answer.text) : null;
    return words
      ? { words, label: answer.label ? `Answer to ${answer.label}` : "An answer", detail: `version ${answer.version}`, href: `/rfps/${answer.rfp_id}/drafting?requirement=${answer.requirement_id}`, ref: { source_object_type: "other", source_object_id: answer.id, locator_type: "record_field", locator_value: "response_text" } }
      : null;
  }
  return null;
}

/**
 * A source reference into one of an RFP's files, with the words it holds: the reader's passage for a field it read. Undefined
 * when no source reference has that id; null when one does but holds no words `actor_id` may read.
 */
export function referenceOf(db: Db, id: string, actor_id: string): SourceQuote | null | undefined {
  const r = db.select().from(source_references).where(eq(source_references.source_reference_id, id)).get();
  if (!r) return undefined;
  if (r.source_object_type !== "package_item") return null;
  const words = clipped(r.evidence_text);
  if (!words) return null;
  const file = db.select({ name: package_items.normalized_display_name, rfp_id: package_items.rfp_id }).from(package_items).where(inArray(package_items.package_item_id, [r.source_object_id])).get();
  if (file && hiddenRfp(db, file.rfp_id, actor_id)) return null;
  return {
    words,
    label: file?.name ?? "An RFP file",
    detail: `${r.locator_type.replace(/_/g, " ")} ${r.locator_value}`,
    ...(file ? { href: `/rfps/${file.rfp_id}/package` } : {}),
    outside: "buyer_file",
    ref: { source_object_type: r.source_object_type, source_object_id: r.source_object_id, locator_type: r.locator_type, locator_value: r.locator_value },
  };
}

/** Whether two quotes show the same words from the same place: a press refuses `moved_on` when the source's words changed. */
export const sameQuote = (a: SourceQuote | null | undefined, b: SourceQuote | null | undefined) =>
  !!a && !!b && a.words === b.words && a.ref.source_object_id === b.ref.source_object_id && a.ref.locator_value === b.ref.locator_value;

/** Words an act's own record copied from one of an RFP's files, at a place its chunks name (an addendum's answer). */
export function fileQuote(db: Db, file: { package_item_id: string; locator: string | null; words: string }): SourceQuote | null {
  const words = clipped(file.words);
  const item = db.select({ name: package_items.normalized_display_name, rfp_id: package_items.rfp_id }).from(package_items).where(eq(package_items.package_item_id, file.package_item_id)).get();
  if (!words || !item) return null;
  const at = file.locator
    ? db.select({ kind: document_chunks.locator_type }).from(document_chunks).where(and(eq(document_chunks.package_item_id, file.package_item_id), eq(document_chunks.locator_value, file.locator))).get()?.kind
    : undefined;
  return {
    words,
    label: item.name,
    ...(file.locator ? { detail: `${(at ?? "page").replace(/_/g, " ")} ${file.locator}` } : {}),
    href: `/rfps/${item.rfp_id}/package`,
    outside: "buyer_file",
    ref: { source_object_type: "package_item", source_object_id: file.package_item_id, locator_type: file.locator ? (at ?? "page") : "whole_document", locator_value: file.locator ?? "whole" },
  };
}

/** Words of TSI's library an act's own record holds (a proposed figure's answers), as the entry's page shows them. */
export function entryQuote(entry: { content_item_id: string; title: string; words: string }): SourceQuote | null {
  const words = clipped(entry.words);
  return words ? { words, label: entry.title, detail: "Library", href: `/content/${entry.content_item_id}`, ref: { source_object_type: "content_item", source_object_id: entry.content_item_id, locator_type: "whole_document", locator_value: "body" } } : null;
}

/** The words a pressed card showed beside its wording, as it stored them: what a record the press writes cites. */
export function cardQuotes(db: Db, card_id: string): SourceQuote[] {
  const preview = db.select({ preview: proposed_changes.preview }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, card_id)).get()?.preview;
  return Array.isArray(preview?.quotes) ? (preview.quotes as SourceQuote[]) : [];
}
