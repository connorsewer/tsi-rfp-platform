import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, isNull, max } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, exhibit_ties, exhibit_versions, required_artifacts, requirements, rfp_exhibits } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { reopenWhenUndone, startWhenDone } from "@/lib/export/final-qa-start";
import { providedByCopy } from "@/lib/library/artifacts";
import { DOCUMENT_ORIGIN, LIBRARY_FILE_DIR, type StoredFile } from "@/lib/retrieve/import/documents";
import { labelFixer } from "@/lib/rfp/source-label";
import { answersUsing, answersWords, placesTakenOut, putFigure, takeOutOfAnswers } from "./figure-work";
import { exhibitRow } from "./read";
import { storeVersion, type ExhibitVersionRow } from "./store";

/**
 * D-222. What a person does with the RFP's exhibits: add one (chosen on the page, copied from the
 * library, or from a file they attached in Ask), tie it to a requirement or untie it, give it a new
 * version or go back to an earlier one, take it off the RFP or put it back. Each is one event under the
 * person's name carrying what Undo needs to put it back. Nothing deletes a file or a row.
 */

export type ExhibitResult = { ok: true; message: string; exhibit_id?: string } | { ok: false; message: string };

const GONE = "That exhibit is not on this RFP any more. Reload and try again.";

/** What the record calls an exhibit: the name of its version in use. */
export function exhibitName(db: Db, exhibit: { version_id: string }): string {
  return db.select({ name: exhibit_versions.name }).from(exhibit_versions).where(eq(exhibit_versions.version_id, exhibit.version_id)).get()?.name ?? "the exhibit";
}

/** `fix`: the RFP's label repair, built once by a caller that names many rows (it reads every row's file). */
export function requirementOf(db: Db, rfp_id: string, requirement_id: string, fix: (label: string | null) => string | null = labelFixer(db, rfp_id)): { requirement_id: string; label: string } | undefined {
  const r = db
    .select({ id: requirements.requirement_id, rfp_id: requirements.rfp_id, label: requirements.source_label, ordinal: requirements.ordinal, kind: requirements.kind })
    .from(requirements)
    .where(eq(requirements.requirement_id, requirement_id))
    .get();
  if (!r || r.rfp_id !== rfp_id) return undefined;
  return { requirement_id: r.id, label: fix(r.label) ?? `#${r.ordinal + 1}` };
}

const liveTie = (db: Db, exhibit_id: string, requirement_id: string) =>
  db
    .select()
    .from(exhibit_ties)
    .where(and(eq(exhibit_ties.exhibit_id, exhibit_id), eq(exhibit_ties.requirement_id, requirement_id), isNull(exhibit_ties.untied_at)))
    .get();

/** Adds one file to the RFP as a new exhibit, tied to a requirement when one is named. */
export function addExhibit(
  db: Db,
  input: { rfp_id: string; actor_id: string; name: string; bytes: Buffer; how: ExhibitVersionRow["how"]; from_content_item_id?: string | null; requirement_id?: string | null },
  opts: { now?: Date; dir?: string; correlation_id?: string } = {},
): ExhibitResult {
  if (!input.actor_id) return { ok: false, message: "Adding an exhibit needs a named person." };
  const req = input.requirement_id ? requirementOf(db, input.rfp_id, input.requirement_id) : undefined;
  if (input.requirement_id && !req) return { ok: false, message: "That requirement is not on this RFP. Reload and try again." };
  const exhibit_id = randomUUID();
  const now = opts.now ?? new Date();
  const stored = storeVersion(db, { rfp_id: input.rfp_id, exhibit_id, n: 1, name: input.name, bytes: input.bytes, how: input.how, actor_id: input.actor_id }, { now, dir: opts.dir });
  if (!stored.ok) return stored;
  const v = stored.version;
  db.insert(rfp_exhibits)
    .values({ exhibit_id, rfp_id: input.rfp_id, version_id: v.version_id, from_content_item_id: input.from_content_item_id ?? null, added_by: input.actor_id, added_at: now.toISOString() })
    .run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "exhibit.added",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: opts.correlation_id ?? randomUUID(),
    new_state: "on_rfp",
    related_object_type: "exhibit",
    related_object_id: exhibit_id,
    metadata: { exhibit: v.name, how: input.how, version_id: v.version_id, from_content_item_id: input.from_content_item_id ?? null, size_bytes: v.size_bytes, sha256: v.sha256 },
  });
  if (req) {
    const tied = tieExhibit(db, { rfp_id: input.rfp_id, exhibit_id, requirement_id: req.requirement_id, actor_id: input.actor_id }, now);
    if (!tied.ok) return tied;
    return { ok: true, message: `${v.name} added and tied to ${req.label}.`, exhibit_id };
  }
  return { ok: true, message: `${v.name} added.`, exhibit_id };
}

/** The library document's stored file and its bytes, or why it can't be copied. */
export function libraryFile(db: Db, content_item_id: string, dir: string = LIBRARY_FILE_DIR): { ok: true; title: string; file: StoredFile; bytes: Buffer } | { ok: false; message: string } {
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
  const file = (item?.metadata as { file?: StoredFile } | null)?.file;
  if (!item || item.origin !== DOCUMENT_ORIGIN || !file) return { ok: false, message: "That file is not in the library any more. Reload and choose another." };
  if (!/^[a-f0-9]{64}(\.[a-z0-9]{1,8})?$/.test(file.stored)) return { ok: false, message: `${item.title}'s file cannot be read.` };
  try {
    return { ok: true, title: item.title, file, bytes: fs.readFileSync(path.join(dir, file.stored)) };
  } catch {
    return { ok: false, message: `${item.title}'s file is missing from the library's store.` };
  }
}

/** The library document already copied onto this RFP and still on it, if it is. */
export function fromLibraryOnRfp(db: Db, rfp_id: string, content_item_id: string) {
  return db
    .select()
    .from(rfp_exhibits)
    .where(and(eq(rfp_exhibits.rfp_id, rfp_id), eq(rfp_exhibits.from_content_item_id, content_item_id), isNull(rfp_exhibits.taken_off_at)))
    .get();
}

/** Copies library documents onto the RFP, each its own exhibit; the library's file stays where it is. One already on the RFP is left. */
export function addFromLibrary(db: Db, input: { rfp_id: string; actor_id: string; content_item_ids: string[]; requirement_id?: string | null }, opts: { now?: Date; dir?: string; libraryDir?: string } = {}): ExhibitResult {
  const ids = [...new Set(input.content_item_ids)];
  if (!ids.length) return { ok: false, message: "Choose a library document first." };
  const added: string[] = [];
  let first: string | undefined;
  for (const id of ids) {
    if (fromLibraryOnRfp(db, input.rfp_id, id)) continue;
    const lib = libraryFile(db, id, opts.libraryDir);
    if (!lib.ok) return added.length ? { ok: false, message: `${added.length} added, then: ${lib.message}` } : lib;
    const r = addExhibit(db, { rfp_id: input.rfp_id, actor_id: input.actor_id, name: lib.file.name, bytes: lib.bytes, how: "library", from_content_item_id: id, requirement_id: input.requirement_id }, opts);
    if (!r.ok) return added.length ? { ok: false, message: `${added.length} added, then: ${r.message}` } : r;
    first ??= r.exhibit_id;
    added.push(lib.title);
  }
  if (!added.length) return { ok: false, message: ids.length === 1 ? "Nothing changed: that document is already on this RFP." : "Nothing changed: those documents are already on this RFP." };
  return { ok: true, message: added.length === 1 ? `${added[0]} added from the library.` : `${added.length} exhibits added from the library.`, exhibit_id: first };
}

export function tieExhibit(db: Db, input: { rfp_id: string; exhibit_id: string; requirement_id: string; actor_id: string }, now: Date = new Date()): ExhibitResult {
  const e = exhibitRow(db, input.rfp_id, input.exhibit_id);
  if (!e || e.taken_off_at) return { ok: false, message: GONE };
  const req = requirementOf(db, input.rfp_id, input.requirement_id);
  if (!req) return { ok: false, message: "That requirement is not on this RFP. Reload and try again." };
  const name = exhibitName(db, e);
  if (liveTie(db, e.exhibit_id, req.requirement_id)) return { ok: false, message: `Nothing changed: ${name} is already tied to ${req.label}.` };
  const tie_id = randomUUID();
  const correlation_id = randomUUID();
  db.transaction((tx) => {
    tx.insert(exhibit_ties).values({ tie_id, exhibit_id: e.exhibit_id, requirement_id: req.requirement_id, rfp_id: input.rfp_id, tied_by: input.actor_id, tied_at: now.toISOString() }).run();
    recordEvent(tx, {
      rfp_id: input.rfp_id,
      event_type: "exhibit.tied",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      new_state: "tied",
      related_object_type: "exhibit",
      related_object_id: e.exhibit_id,
      metadata: { exhibit: name, tie_id, requirement_id: req.requirement_id, label: req.label },
    });
    // D-528: the tie that fills the last empty slot starts final QA, in this transaction.
    startWhenDone(tx, { rfp_id: input.rfp_id, actor_id: input.actor_id, correlation_id, by: { tie_id } });
  });
  return { ok: true, message: `${name} tied to ${req.label}.`, exhibit_id: e.exhibit_id };
}

export function untieExhibit(db: Db, input: { rfp_id: string; exhibit_id: string; requirement_id: string; actor_id: string }, now: Date = new Date()): ExhibitResult {
  const e = exhibitRow(db, input.rfp_id, input.exhibit_id);
  if (!e) return { ok: false, message: GONE };
  const req = requirementOf(db, input.rfp_id, input.requirement_id);
  const tie = liveTie(db, input.exhibit_id, input.requirement_id);
  const name = exhibitName(db, e);
  if (!req || !tie) return { ok: false, message: `Nothing changed: ${name} is not tied to ${req?.label ?? "that requirement"}.` };
  const correlation_id = randomUUID();
  db.transaction((tx) => {
    tx.update(exhibit_ties).set({ untied_by: input.actor_id, untied_at: now.toISOString() }).where(eq(exhibit_ties.tie_id, tie.tie_id)).run();
    recordEvent(tx, {
      rfp_id: input.rfp_id,
      event_type: "exhibit.untied",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      previous_state: "tied",
      new_state: "untied",
      related_object_type: "exhibit",
      related_object_id: e.exhibit_id,
      metadata: { exhibit: name, tie_id: tie.tie_id, requirement_id: req.requirement_id, label: req.label },
    });
    // D-528: untying the tie that started final QA moves the RFP back.
    reopenWhenUndone(tx, { rfp_id: input.rfp_id, actor_id: input.actor_id, correlation_id, by: { tie_id: tie.tie_id } });
  });
  return { ok: true, message: `${name} untied from ${req.label}.`, exhibit_id: e.exhibit_id };
}

/**
 * Takes an exhibit off the RFP: hidden from every list and the response, kept with its files and ties.
 * A graphic inside answers comes out of each one as its next version (D-233), after the take-off's
 * event, so Undo this turn takes those back first; the event keeps where each stood, for Put back.
 */
export function takeOffExhibit(db: Db, input: { rfp_id: string; exhibit_id: string; actor_id: string }, now: Date = new Date()): ExhibitResult {
  const e = exhibitRow(db, input.rfp_id, input.exhibit_id);
  if (!e) return { ok: false, message: GONE };
  const name = exhibitName(db, e);
  if (e.taken_off_at) return { ok: false, message: `Nothing changed: ${name} is already off this RFP.` };
  // D-401: an expert's copy put in for a form stays while the form is provided by it; taking it off would leave the form provided by nothing.
  const holds = db.select().from(required_artifacts).where(and(eq(required_artifacts.exhibit_id, e.exhibit_id), eq(required_artifacts.provided, true))).all().find((a) => providedByCopy(db, a));
  if (holds) return { ok: false, message: `${name} is in the bid as “${holds.name}”. Press Remove copy on that form in Requirements first.` };
  const answers = answersUsing(db, input.rfp_id, e.exhibit_id).map((a) => ({ requirement_id: a.requirement_id, after: a.after }));
  db.update(rfp_exhibits).set({ taken_off_by: input.actor_id, taken_off_at: now.toISOString() }).where(eq(rfp_exhibits.exhibit_id, e.exhibit_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "exhibit.taken_off",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    previous_state: "on_rfp",
    new_state: "taken_off",
    related_object_type: "exhibit",
    related_object_id: e.exhibit_id,
    metadata: { exhibit: name, ...(answers.length ? { answers } : {}) },
  });
  const out = answers.length ? takeOutOfAnswers(db, { rfp_id: input.rfp_id, exhibit_id: e.exhibit_id, actor_id: input.actor_id }) : null;
  return { ok: true, message: out?.labels.length ? `${name} taken off this RFP and out of ${answersWords(out.labels)}.` : `${name} taken off this RFP.`, exhibit_id: e.exhibit_id };
}

export function putBackExhibit(db: Db, input: { rfp_id: string; exhibit_id: string; actor_id: string }): ExhibitResult {
  const e = exhibitRow(db, input.rfp_id, input.exhibit_id);
  if (!e) return { ok: false, message: GONE };
  const name = exhibitName(db, e);
  if (!e.taken_off_at) return { ok: false, message: `Nothing changed: ${name} is on this RFP.` };
  db.update(rfp_exhibits).set({ taken_off_by: null, taken_off_at: null }).where(eq(rfp_exhibits.exhibit_id, e.exhibit_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "exhibit.put_back",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    previous_state: "taken_off",
    new_state: "on_rfp",
    related_object_type: "exhibit",
    related_object_id: e.exhibit_id,
    metadata: { exhibit: name },
  });
  // The answers its take-off took it out of get it back where it stood, unless one already shows it.
  const fix = labelFixer(db, input.rfp_id);
  const back = placesTakenOut(db, e.exhibit_id).flatMap((p) => {
    const r = putFigure(db, { rfp_id: input.rfp_id, requirement_id: p.requirement_id, exhibit_id: e.exhibit_id, after: p.after, actor_id: input.actor_id });
    return r.ok ? [requirementOf(db, input.rfp_id, p.requirement_id, fix)?.label ?? ""] : [];
  });
  return { ok: true, message: back.length ? `${name} is back on this RFP and in ${answersWords(back)}.` : `${name} is back on this RFP.`, exhibit_id: e.exhibit_id };
}

/** A new file for an exhibit: it takes the old one's place everywhere the exhibit is used; the old one stays a version. */
export function addVersion(
  db: Db,
  input: { rfp_id: string; exhibit_id: string; actor_id: string; name: string; bytes: Buffer; how: ExhibitVersionRow["how"] },
  opts: { now?: Date; dir?: string } = {},
): ExhibitResult {
  const e = exhibitRow(db, input.rfp_id, input.exhibit_id);
  if (!e || e.taken_off_at) return { ok: false, message: GONE };
  const was = exhibitName(db, e);
  const n = (db.select({ n: max(exhibit_versions.n) }).from(exhibit_versions).where(eq(exhibit_versions.exhibit_id, e.exhibit_id)).get()?.n ?? 0) + 1;
  const stored = storeVersion(db, { rfp_id: input.rfp_id, exhibit_id: e.exhibit_id, n, name: input.name, bytes: input.bytes, how: input.how, actor_id: input.actor_id }, opts);
  if (!stored.ok) return stored;
  db.update(rfp_exhibits).set({ version_id: stored.version.version_id }).where(eq(rfp_exhibits.exhibit_id, e.exhibit_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "exhibit.version_added",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    related_object_type: "exhibit",
    related_object_id: e.exhibit_id,
    metadata: { exhibit: stored.version.name, was, n, how: input.how, before: e.version_id, after: stored.version.version_id },
  });
  return { ok: true, message: `Version ${n} of ${stored.version.name} is in use.`, exhibit_id: e.exhibit_id };
}

/** Puts an earlier version back in use. The one in use stays a version. */
export function restoreVersion(db: Db, input: { rfp_id: string; exhibit_id: string; version_id: string; actor_id: string }): ExhibitResult {
  const e = exhibitRow(db, input.rfp_id, input.exhibit_id);
  if (!e || e.taken_off_at) return { ok: false, message: GONE };
  const v = db.select().from(exhibit_versions).where(eq(exhibit_versions.version_id, input.version_id)).get();
  if (!v || v.exhibit_id !== e.exhibit_id) return { ok: false, message: "That version is not this exhibit's. Reload and try again." };
  if (e.version_id === v.version_id) return { ok: false, message: `Nothing changed: version ${v.n} is in use.` };
  db.update(rfp_exhibits).set({ version_id: v.version_id }).where(eq(rfp_exhibits.exhibit_id, e.exhibit_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "exhibit.version_restored",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    related_object_type: "exhibit",
    related_object_id: e.exhibit_id,
    metadata: { exhibit: v.name, n: v.n, before: e.version_id, after: v.version_id },
  });
  return { ok: true, message: `Version ${v.n} of ${v.name} is in use.`, exhibit_id: e.exhibit_id };
}
