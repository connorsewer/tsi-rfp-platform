import { and, eq, inArray, isNull } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, withoutReversed, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { FILE_REMOVED, onPackage } from "@/lib/domain/package-files";
import { buyer_questions, expert_documents, jobs, package_items, required_artifacts, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { requirementDependents } from "@/lib/extract/edit";
import { describeRows, takeOffRows, type DroppedRow } from "@/lib/extract/not-in-new-version";
import { rowsOnlyFromFiles } from "@/lib/extract/sources";
import { AWAITING_STATES, isClosed } from "@/lib/rfp/lifecycle";

/**
 * D-652: Undo of adding files. The files one Add files act brought in come off the package, all of them or none:
 * each gets `removed_at`, which every reader honors through `onPackage`, so the file is gone from Files, from every read
 * and from what Ask can open, while a citation to it still opens it. Nothing is deleted, so Undo puts it all back.
 *
 * With the files go the rows that came only from them, as Remove from the list takes rows off. A row with a gate, a
 * person's draft or an expert question stays on the list and is named; it never stops the others. A file the new one
 * replaced is read again, since "replaced" is read from the files on the package. Jobs that name a file are stopped,
 * and what people did with a file since (an addendum check, a buyer answer, a form placed in it, a document sent to an
 * expert) stays and is named.
 */

const CAPTURED = "package_item.captured";
const REMOVED = "package_item.removed";
const RESTORED = "package_item.restored";

/** The reason the events of removing carry, which Activity shows beside them. */
export const FILES_REMOVED = "Undo of adding the files took this off.";
/** The reason the events of the toast's Undo carry. */
export const FILES_RESTORED = "Undo on Files and checks put this back.";

type FileRow = typeof package_items.$inferSelect;

export interface RemovePlan {
  files: FileRow[];
  /** Rows that come off the list with the files. */
  rows: DroppedRow[];
  /** Rows from the files that stay on the list, and why. */
  kept: Array<{ label: string; why: string }>;
  /** What people did with the files since, which stays. */
  stays: string[];
}

const nameOf = (f: Pick<FileRow, "original_filename" | "normalized_display_name">) => `“${f.original_filename ?? f.normalized_display_name}”`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The files one Add files act captured, as they are now. */
function filesOfBatch(db: Db, rfp_id: string, batch: string): FileRow[] {
  const ids = db
    .select({ id: workflow_events.related_object_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.correlation_id, batch), eq(workflow_events.event_type, CAPTURED)))
    .all()
    .map((e) => e.id)
    .filter((id): id is string => !!id);
  return ids.length ? db.select().from(package_items).where(and(onPackage(rfp_id), inArray(package_items.package_item_id, ids))).all() : [];
}

/** What Undo of adding files would do now, or why it can't. Reads and never writes. */
export function removeFilesPreview(db: Db, input: { rfp_id: string; batch: string }): { ok: true; plan: RemovePlan } | { ok: false; message: string } {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP is gone. Reload the page." };
  if (isClosed(rfp.state)) return { ok: false, message: "The RFP is closed now, so nothing on it changes." };
  const files = filesOfBatch(db, input.rfp_id, input.batch);
  if (!files.length) return { ok: false, message: "These files are not on the RFP now, so there is nothing to remove." };
  const ids = new Set(files.map((f) => f.package_item_id));

  // A sent RFP's list stays as it is, as Remove from the list leaves it; the files still come off.
  const listSent = AWAITING_STATES.has(rfp.state);
  const only = listSent ? [] : rowsOnlyFromFiles(db, input.rfp_id, ids);
  const rows: DroppedRow[] = [];
  const kept: RemovePlan["kept"] = [];
  for (const r of describeRows(db, input.rfp_id, only)) {
    const d = requirementDependents(db, r.id);
    const why = r.gate ? "it has a gate" : d.drafts ? "a person worked on its answer" : d.sme_questions ? "it has an expert question" : null;
    if (why) kept.push({ label: r.label, why });
    else rows.push(r);
  }

  const stays: string[] = listSent && rowsOnlyFromFiles(db, input.rfp_id, ids).length ? ["The RFP is sent, so its list of questions stays as it is."] : [];
  const checked = withoutReversed(
    db
      .select()
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.event_type, "package_item.addendum_checked"), inArray(workflow_events.related_object_id, [...ids])))
      .all(),
  );
  for (const f of files.filter((f) => checked.some((e) => e.related_object_id === f.package_item_id))) stays.push(`The addendum check of ${nameOf(f)} stays: dates it moved and answers it sent back are not changed.`);
  const answers = db.select({ id: buyer_questions.buyer_question_id }).from(buyer_questions).where(inArray(buyer_questions.answer_package_item_id, [...ids])).all().length;
  if (answers) stays.push(`${count(answers, "buyer answer")} recorded from these files ${answers === 1 ? "stays" : "stay"} on Q&A.`);
  const sent = db.select({ id: expert_documents.expert_document_id }).from(expert_documents).where(inArray(expert_documents.package_item_id, [...ids])).all().length;
  if (sent) stays.push(`${count(sent, "document")} sent to an expert from these files ${sent === 1 ? "stays" : "stay"} with the expert.`);
  const placed = db
    .select({ place: required_artifacts.form_place })
    .from(required_artifacts)
    .where(eq(required_artifacts.rfp_id, input.rfp_id))
    .all()
    .filter((a) => a.place && ids.has(a.place.package_item_id)).length;
  if (placed) stays.push(`${count(placed, "form")} placed in these files ${placed === 1 ? "keeps its" : "keep their"} place.`);
  return { ok: true, plan: { files, rows, kept, stays } };
}

/** Sets a file off the package, or back on it, and records which. */
function setOnPackage(db: Db, principal: Pick<Principal, "actor_id" | "correlation_id" | "via">, file: FileRow, on: boolean, extra: { reason: string; metadata?: Record<string, unknown> }): void {
  db.update(package_items)
    .set(on ? { removed_at: null, removed_by: null } : { removed_at: new Date().toISOString(), removed_by: principal.actor_id })
    .where(eq(package_items.package_item_id, file.package_item_id))
    .run();
  appendEvent(db, principal, {
    rfp_id: file.rfp_id,
    event_type: on ? RESTORED : REMOVED,
    previous_state: on ? "removed" : "on_package",
    new_state: on ? "on_package" : "removed",
    reason: extra.reason,
    related_object_type: "package_item",
    related_object_id: file.package_item_id,
    metadata: { original_filename: file.original_filename ?? file.normalized_display_name, supersedes_package_item_id: file.supersedes_package_item_id, ...extra.metadata },
  });
}

/**
 * Undo of adding files: every file the act captured comes off the package in one transaction, with the rows only they
 * gave, under the principal's correlation id, so the toast's Undo (`restoreFiles`) and Ask's Undo take all of it back.
 */
export function removeFiles(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string; batch?: string } {
  const p = removeFilesPreview(db, input);
  if (!p.ok) return p;
  const { files, rows, kept, stays } = p.plan;
  const ids = files.map((f) => f.package_item_id);
  db.transaction((t) => {
    const tx = txDb(t);
    for (const f of files) setOnPackage(tx, principal, f, false, { reason: FILES_REMOVED, metadata: { added_in: input.batch } });
    takeOffRows(tx, principal, input.rfp_id, rows, FILES_REMOVED);
    // A job that names one of the files stops: a queued one is never claimed, a running one writes nothing for it.
    for (const j of tx.select().from(jobs).where(and(eq(jobs.rfp_id, input.rfp_id), inArray(jobs.status, ["queued", "running"]), isNull(jobs.finished_at))).all()) {
      if (typeof j.payload.package_item_id !== "string" || !ids.includes(j.payload.package_item_id)) continue;
      tx.update(jobs).set({ status: "cancelled", progress_message: FILE_REMOVED, ...(j.status === "queued" ? { finished_at: new Date().toISOString() } : {}) }).where(eq(jobs.job_id, j.job_id)).run();
    }
  });
  const replaced = files.filter((f) => f.supersedes_package_item_id);
  const parts = [
    `Removed ${count(files.length, "file")}${rows.length ? ` and ${count(rows.length, "question")} that came only from ${files.length === 1 ? "it" : "them"}` : ""}.`,
    replaced.length ? `Signet reads the earlier ${replaced.length === 1 ? "copy" : "copies"} again.` : "",
    keptWords(kept),
    ...stays,
  ];
  return { ok: true, message: parts.filter(Boolean).join(" "), batch: principal.correlation_id };
}

/** The questions that stay, in one sentence: up to three by name with why, more as a count. Files and checks offers Remove from the list for them. */
function keptWords(kept: RemovePlan["kept"]): string {
  if (!kept.length) return "";
  const one = kept.length === 1;
  const byWhy = new Map<string, string[]>();
  for (const k of kept) byWhy.set(k.why, [...(byWhy.get(k.why) ?? []), k.label]);
  const names = kept.length <= 3 ? [...byWhy].map(([why, labels]) => `${labels.join(", ")} (${why})`).join(", ") : `${kept.length} questions with someone's work on them`;
  return `${names} ${one ? "stays" : "stay"} on the list. To take ${one ? "it" : "them"} off, use Remove from the list on Files and checks.`;
}

/**
 * The reverse of taking a file off the package, and of putting it back: Undo of either, while the file is still as that
 * act left it. A file comes back only while no file on the package replaces the same earlier copy, so two files never
 * replace one.
 */
const reverseOnPackage: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { original_filename?: string };
  const name = `“${m.original_filename ?? "That file"}”`;
  const file = e.related_object_id ? db.select().from(package_items).where(eq(package_items.package_item_id, e.related_object_id)).get() : undefined;
  if (!file) return { ok: false, why: `${name} is no longer in the files, so there is nothing to put back.` };
  const back = e.event_type === REMOVED;
  if (back !== !!file.removed_at) return { ok: false, why: `${name} has changed since, so it stays as it is now.` };
  if (back && file.supersedes_package_item_id) {
    const holder = db
      .select()
      .from(package_items)
      .where(and(onPackage(file.rfp_id), eq(package_items.supersedes_package_item_id, file.supersedes_package_item_id)))
      .get();
    if (holder) return { ok: false, why: `${nameOf(holder)} now replaces the same earlier file, so ${name} stays off the RFP.` };
  }
  setOnPackage(db, by.principal, file, back, { reason: by.reason ?? UNDID, metadata: reverses(e, by) });
  return { ok: true };
};

export const REMOVE_FILES_REVERSERS = {
  [REMOVED]: reverseOnPackage,
  [RESTORED]: reverseOnPackage,
} satisfies Record<string, Reverser>;

/** Which events of one act are its own, for the toast's Undo: the files and the rows, never anything later. */
export const removalEvents = (e: Pick<WorkflowEventRow, "event_type">) => e.event_type === REMOVED || e.event_type === RESTORED || e.event_type === "requirement.removed" || e.event_type === "requirement.added";
