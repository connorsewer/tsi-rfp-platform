import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alreadyReversed } from "@/lib/actions/reverse";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { expert_documents, expert_file_reads, people, required_artifacts, rfp_exhibits, sme_questions, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { EXHIBIT_REVERSERS } from "@/lib/exhibits/undo";
import { addExhibit } from "@/lib/exhibits/work";
import { recordEvent } from "@/lib/export/paths";
import { REQUIREMENT_REVERSERS } from "@/lib/extract/requirement-undo";
import { providedState, type ProvidedState } from "@/lib/library/artifacts";
import { normWords } from "./expert-files";
import { askKind } from "./ask-kinds";

/**
 * D-401. "Use this copy": a writer puts the file an expert sent back (most often the buyer's form,
 * completed and signed) into the bid for one form, in one act under the writer's name. The file is
 * copied onto the RFP as an exhibit, so the expert's file stays as they sent it; the form row points
 * at that exhibit (`required_artifacts.exhibit_id`); and the form is marked provided. Undo takes all
 * three back, or none. A person always chooses the form: Signet only puts the closest name first and
 * never reads the file to decide.
 * D-412: a copy sent back on a form's own send is for that form, which the person chose when they sent it.
 */

type Refused = { ok: false; message: string };
type FileRow = typeof expert_file_reads.$inferSelect;
type Form = typeof required_artifacts.$inferSelect;

const quoted = (s: string) => `“${s}”`;
const meta = (e: { metadata: unknown }) => (e.metadata ?? {}) as Record<string, unknown>;

/** The file's bytes, while it still sits under the RFP's own expert-files folder; null otherwise. */
export function expertFileBytes(row: Pick<FileRow, "rfp_id" | "file_path">, root: string = process.cwd()): Buffer | null {
  try {
    const file = fs.realpathSync(path.resolve(root, row.file_path));
    const folder = fs.realpathSync(path.resolve(root, "data", "uploads", row.rfp_id, "expert-files"));
    return file.startsWith(folder + path.sep) ? fs.readFileSync(file) : null;
  } catch {
    return null;
  }
}

/** A sent file on this RFP, as a writer can use it: not taken out, and sent by its expert or recorded by a writer. */
function sentFile(db: Db, rfp_id: string, expert_file_read_id: string): FileRow | undefined {
  const row = db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, expert_file_read_id)).get();
  return row && row.rfp_id === rfp_id && row.status !== "removed" && row.sent_at ? row : undefined;
}

/** The forms and exhibits on the list a copy can go in for: every row that is not a requirement and not merged into another. */
function formsOn(db: Db, rfp_id: string): Form[] {
  return db
    .select()
    .from(required_artifacts)
    .where(eq(required_artifacts.rfp_id, rfp_id))
    .all()
    .filter((a) => !a.merged_into && a.kind !== "requirement");
}

const words = (s: string) => new Set(normWords(s).replace(/\.[a-z0-9]{1,5}$/, "").split(/[^a-z0-9]+/).filter((w) => w.length > 1));

/** The section titles the file went back with: what the writer sent the expert, which names the form far more often than the file does. */
function sentWith(db: Db, row: FileRow): string[] {
  const ids = (row.results ?? []).map((r) => r.sme_question_id);
  if (!ids.length) return [];
  const docs = db
    .select({ title: expert_documents.title })
    .from(sme_questions)
    .innerJoin(expert_documents, eq(expert_documents.expert_document_id, sme_questions.expert_document_id))
    .where(inArray(sme_questions.sme_question_id, ids))
    .all();
  return docs.map((d) => d.title);
}

/** D-412: the form a file came back for, when it came back on that form's own send; null for any other file. */
export function formOfFile(db: Db, row: Pick<FileRow, "results">): string | null {
  const ids = (row.results ?? []).map((r) => r.sme_question_id);
  if (!ids.length) return null;
  const sent = db
    .select({ form: expert_documents.required_artifact_id, kind: expert_documents.ask_kind })
    .from(sme_questions)
    .innerJoin(expert_documents, eq(expert_documents.expert_document_id, sme_questions.expert_document_id))
    .where(inArray(sme_questions.sme_question_id, ids))
    .all()
    .find((d) => askKind(d.kind).form && d.form);
  return sent?.form ?? null;
}

export interface CopyChoice {
  required_artifact_id: string;
  name: string;
  provided: boolean;
  best: boolean;
}

/**
 * The forms a person may choose for this file, the closest name first. Closest is the most words shared
 * with the section it was sent with and the file's own name; a tie keeps the list's order. Only a match
 * that shares a word is marked best.
 */
export function copyChoices(db: Db, rfp_id: string, expert_file_read_id: string): CopyChoice[] {
  const row = sentFile(db, rfp_id, expert_file_read_id);
  if (!row) return [];
  // D-412: a copy sent back on a form's own send is for that form, so there is nothing to choose.
  const own = formOfFile(db, row);
  if (own) {
    const form = formsOn(db, rfp_id).find((a) => a.required_artifact_id === own);
    return form ? [{ required_artifact_id: form.required_artifact_id, name: form.name, provided: form.provided, best: true }] : [];
  }
  const hints = [...sentWith(db, row), row.file_name].map(words);
  const score = (name: string) => {
    const w = words(name);
    return Math.max(0, ...hints.map((h) => [...w].filter((x) => h.has(x)).length));
  };
  const scored = formsOn(db, rfp_id).map((a, i) => ({ a, i, s: score(a.name) }));
  scored.sort((x, y) => y.s - x.s || x.i - y.i);
  return scored.map(({ a, s }, i) => ({ required_artifact_id: a.required_artifact_id, name: a.name, provided: a.provided, best: i === 0 && s > 0 }));
}

export interface CopyInBid {
  required_artifact_id: string;
  name: string;
  exhibit_id: string;
  /** The act's correlation id, which its Undo takes. */
  batch: string;
}

/** The latest "Use this copy" for each form whose row still holds it: the copy's exhibit still in for it and still on the RFP. */
function copiesIn(db: Db, rfp_id: string): Array<{ form: Form; event: WorkflowEventRow }> {
  const forms = formsOn(db, rfp_id).filter((a) => a.provided && a.exhibit_id);
  if (!forms.length) return [];
  const on = new Set(
    db
      .select({ id: rfp_exhibits.exhibit_id, off: rfp_exhibits.taken_off_at })
      .from(rfp_exhibits)
      .where(eq(rfp_exhibits.rfp_id, rfp_id))
      .all()
      .filter((x) => !x.off)
      .map((x) => x.id),
  );
  const events = db
    .select()
    .from(workflow_events)
    .where(
      and(
        eq(workflow_events.rfp_id, rfp_id),
        eq(workflow_events.event_type, "required_artifact.provided"),
        inArray(
          workflow_events.related_object_id,
          forms.map((a) => a.required_artifact_id),
        ),
        sql`json_extract(${workflow_events.metadata}, '$.source') = 'expert_file'`,
      ),
    )
    .orderBy(desc(workflow_events.sequence))
    .all() as WorkflowEventRow[];
  return forms.flatMap((form) => {
    const event = events.find((e) => e.related_object_id === form.required_artifact_id && meta(e).exhibit_id === form.exhibit_id);
    return event && on.has(form.exhibit_id!) ? [{ form, event }] : [];
  });
}

/** Where this file's copy is in the bid now, or null. */
export function copyInBid(db: Db, rfp_id: string, expert_file_read_id: string): CopyInBid | null {
  const found = copiesIn(db, rfp_id).find(({ event }) => meta(event).expert_file_read_id === expert_file_read_id);
  return found ? { required_artifact_id: found.form.required_artifact_id, name: found.form.name, exhibit_id: found.form.exhibit_id!, batch: found.event.correlation_id } : null;
}

/** The expert files whose copy is in the bid now, read once for a list that asks about many files (copyInBid's test). */
export function copiesInBid(db: Db, rfp_id: string): Set<string> {
  return new Set(copiesIn(db, rfp_id).flatMap(({ event }) => {
    const id = meta(event).expert_file_read_id;
    return typeof id === "string" ? [id] : [];
  }));
}

export interface FormCopy {
  /** The expert's name, or null when the file names no expert. */
  expert: string | null;
  file_name: string;
  exhibit_id: string;
  /** Whether the expert sent it on their link, rather than a writer recording a file the expert emailed. */
  on_link: boolean;
}

/** What each form row says about the expert's copy in for it, by required_artifact_id. */
export function formCopies(db: Db, rfp_id: string): Map<string, FormCopy> {
  const found = copiesIn(db, rfp_id);
  const out = new Map<string, FormCopy>();
  for (const { form, event } of found) {
    const m = meta(event);
    const person = typeof m.expert === "string" ? db.select({ name: people.name }).from(people).where(eq(people.person_id, m.expert)).get() : undefined;
    const via = typeof m.expert_file_read_id === "string" ? db.select({ via: expert_file_reads.uploaded_via }).from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, m.expert_file_read_id)).get()?.via : undefined;
    out.set(form.required_artifact_id, { expert: person?.name ?? null, file_name: typeof m.file === "string" ? m.file : "the expert's file", exhibit_id: form.exhibit_id!, on_link: via === "expert_link" });
  }
  return out;
}

/** Why this copy cannot go in for this form now, or the file and form it goes in with. Use and its card's preview both ask here. */
export function copyCheck(db: Db, input: { rfp_id: string; expert_file_read_id: string; required_artifact_id: string }): Refused | { ok: true; file: FileRow; form: Form } {
  const file = sentFile(db, input.rfp_id, input.expert_file_read_id);
  if (!file) return { ok: false, message: "That file is not one an expert sent on this RFP any more. Reload and try again." };
  const form = formsOn(db, input.rfp_id).find((a) => a.required_artifact_id === input.required_artifact_id);
  if (!form) return { ok: false, message: "That form is not on the list any more. Reload and try again." };
  const own = formOfFile(db, file);
  if (own && own !== form.required_artifact_id) {
    const name = formsOn(db, input.rfp_id).find((a) => a.required_artifact_id === own)?.name ?? "the form it was sent for";
    return { ok: false, message: `${quoted(file.file_name)} came back for ${quoted(name)}. It goes in for that form only.` };
  }
  const inBid = copyInBid(db, input.rfp_id, input.expert_file_read_id);
  if (inBid) return { ok: false, message: `Nothing changed: ${quoted(file.file_name)} is already in the bid as ${quoted(inBid.name)}.` };
  if (form.provided) return { ok: false, message: `${quoted(form.name)} is already marked provided. Remove that on Requirements first if this copy takes its place.` };
  return { ok: true, file, form };
}

export type CopyResult = { ok: true; message: string; exhibit_id: string; batch: string } | Refused;

/** Puts the expert's file in the bid for the form the person chose: exhibit, the form's link to it, and provided, as one act. */
export function putExpertCopy(
  db: Db,
  input: { rfp_id: string; expert_file_read_id: string; required_artifact_id: string; actor_id: string },
  opts: { now?: Date; dir?: string; root?: string } = {},
): CopyResult {
  if (!input.actor_id) return { ok: false, message: "Putting a file in the bid needs a named person." };
  const check = copyCheck(db, input);
  if (!check.ok) return check;
  const { file, form } = check;
  const bytes = expertFileBytes(file, opts.root);
  if (!bytes) return { ok: false, message: `${quoted(file.file_name)} is missing from Signet's store. Ask the expert to send it again.` };
  const now = opts.now ?? new Date();
  const batch = randomUUID();
  // The exhibit and the form's mark go in together or not at all.
  // The exhibit's file is written to disk inside the transaction; a rollback leaves that file with no row. Files are never deleted
  // (D-222), so it is unused bytes only, never a copy wrongly in the bid.
  class Refuse extends Error {}
  try {
    return db.transaction((tx) => {
      const t = txDb(tx);
      const added = addExhibit(t, { rfp_id: input.rfp_id, actor_id: input.actor_id, name: file.file_name, bytes, how: "expert_file" }, { now, dir: opts.dir, correlation_id: batch });
      if (!added.ok || !added.exhibit_id) throw new Refuse(added.message);
      const exhibit_id = added.exhibit_id;
      const before = providedState(form);
      const after: ProvidedState = { provided: true, content_item_id: null, provided_by: input.actor_id, provided_at: now.toISOString(), exhibit_id };
      t.update(required_artifacts).set(after).where(eq(required_artifacts.required_artifact_id, form.required_artifact_id)).run();
      recordEvent(t, {
        rfp_id: input.rfp_id,
        event_type: "required_artifact.provided",
        actor_type: "user",
        actor_id: input.actor_id,
        correlation_id: batch,
        previous_state: "not_provided",
        new_state: "provided",
        related_object_type: "required_artifact",
        related_object_id: form.required_artifact_id,
        metadata: { artifact: form.name, source: "expert_file", expert_file_read_id: file.expert_file_read_id, file: file.file_name, exhibit_id, expert: file.sme_person_id, before, after },
      });
      return { ok: true as const, message: `${quoted(file.file_name)} is in the bid as ${quoted(form.name)}.`, exhibit_id, batch };
    });
  } catch (err) {
    if (err instanceof Refuse) return { ok: false, message: err.message };
    throw err;
  }
}

/** The reason an Undo of "Use this copy" carries, which Activity shows beside it. */
export const UNUSED = "Undo put the expert's copy back out of the bid.";

/**
 * The act taken back from its own Undo: the form's provided mark first, then the exhibit comes off the
 * RFP (its file is kept), by the same reversers Undo this turn uses, both or neither. Each refuses, in a
 * sentence, once someone has changed the form or the exhibit since.
 */
export function undoExpertCopy(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string } {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.batch)))
    .orderBy(desc(workflow_events.sequence))
    .all() as WorkflowEventRow[];
  const provided = events.find((e) => e.event_type === "required_artifact.provided" && meta(e).source === "expert_file");
  const added = events.find((e) => e.event_type === "exhibit.added" && meta(e).how === "expert_file");
  if (!provided || !added) return { ok: false, message: "There is no copy to take back." };
  if (alreadyReversed(db, input.rfp_id, provided.event_id)) return { ok: false, message: "That copy is already out of the bid." };
  const by = { principal, undoes_turn: input.batch, reason: UNUSED };
  // A reverse that stays throws, so the transaction takes back the one that ran before it.
  class Stays extends Error {}
  try {
    db.transaction((tx) => {
      const first = REQUIREMENT_REVERSERS["required_artifact.provided"](txDb(tx), provided, by);
      if (!first.ok) throw new Stays(first.why);
      const second = EXHIBIT_REVERSERS["exhibit.added"](txDb(tx), added, by);
      if (!second.ok) throw new Stays(second.why);
    });
  } catch (err) {
    if (err instanceof Stays) return { ok: false, message: err.message };
    throw err;
  }
  return { ok: true, message: `${quoted(String(meta(provided).file ?? "The expert's file"))} is out of the bid, and ${quoted(String(meta(provided).artifact ?? "the form"))} is not marked provided.` };
}
