import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { releaseRows } from "@/lib/response/outline-ops";
import { onPackage } from "@/lib/domain/package-files";
import { checkedRows } from "./checked";
import { isPersonActor } from "@/lib/domain/actor-kind";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Via } from "@/lib/domain/enums";
import { untouchedSignetWork } from "@/lib/draft/untouched";
import { buyer_questions, package_items, proposed_changes, requirement_gates, requirement_reads, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { GUESS_SET_ASIDE_BY } from "@/lib/draft/guess-hold";
import { withdrawVersion } from "@/lib/draft/draft-undo";
import { extractText } from "@/lib/ingest/extract-text";
import { recordEvent } from "@/lib/export/paths";
import { isClosed } from "@/lib/rfp/lifecycle";
import { count } from "@/lib/format/count";
import { decomposeRequirements, sameKey } from "./requirements";
import { assessGates } from "./gates";
import { scanReadWaiting } from "@/lib/ingest/passages/ocr-job";
import { readNote } from "./run";
import { readPlaces } from "./destinations";
import { heldRows, movedRows } from "./row-holds";
import { startOutlineRead, writeOutlineRead } from "./outline-step";
import { applyReadingRules } from "./reading-rules";
import { rowsFromFile, rowsFromUnreadFiles } from "./sources";
import { RowsLeaseLost, stillHoldsRows } from "@/lib/chain/rows-lease";

/**
 * Read an RFP's requirements again with the current reader.
 *
 * Extraction only ever adds rows, so this is the one way to replace them. It replaces only what
 * nobody has touched: a row a person added, changed or moved, one with an owner, a draft, an expert
 * question, a decided gate or an outcome mark stays as it is, and the reader doesn't add its
 * wording again. The new rows are written before the old ones go, so a failed read leaves the
 * list as it was.
 */

export interface RereadResult {
  /** What the read left to do: passages not read yet, rows the two reads disagree on ("" when none). */
  note?: string;
  replaced: number;
  kept: number;
  written: number;
  questions: number;
  /** Kept rows that came only from a file no longer read for requirements: someone worked on them. */
  from_unread: number;
}

/** The reason a draft a re-read dropped carries, which Activity shows beside it. */
export const REREAD_DROPPED = "Read again did not find this question, so Signet's draft went with it.";

/** Why the requirements can't be read again now, or null. */
export function rereadRefusal(db: Db, rfp_id: string, file?: string, opts: { anyway?: boolean } = {}): string | null {
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "No such RFP.";
  if (isClosed(rfp.s)) return "This RFP is closed, so its package is not read again.";
  // Scanned pages not read yet (parsing step 4): a read now would write rows from the passages as they stand. One file's read waits for that file's pages only.
  // D-545: a person can read now anyway; the scanned pages' rows are read when they finish (readScansThatWaited).
  const scanning = opts.anyway ? null : scanReadWaiting(db, rfp_id, file);
  if (scanning) return scanning;
  if (!db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).limit(1).get()) return "Nothing has been read yet. Read the files on Files first.";
  return null;
}

/** D-383. The rows a person moved with Move under… (D-313); a move taken back with Undo doesn't count. */
export function movedRequirementIds(db: Db, rfp_id: string): Set<string> {
  return new Set(movedRows(db, rfp_id));
}

/** The rows a re-read leaves alone: anything a person or later work depends on (D-603, row-holds.ts). */
export function touchedRequirementIds(db: Db, rfp_id: string): Set<string> {
  return heldRows(db, rfp_id);
}

/**
 * `file`: Read this file. Only that file is read, and only the untouched rows that came only from it
 * are replaced; every other row, from other files or worked on, stays as it is.
 */
export async function rereadRequirements(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string, actor_id: string, opts: { file?: string; via?: Via; onProgress?: (done: number, total: number) => void; anyway?: boolean } = {}): Promise<RereadResult> {
  const refusal = rereadRefusal(db, rfp_id, opts.file, { anyway: opts.anyway });
  if (refusal) throw new Error(refusal);

  // The files' text first, so the reader sees what the current text readers make of them.
  const files = db
    .select({ id: package_items.package_item_id })
    .from(package_items)
    .where(and(onPackage(rfp_id), isNotNull(package_items.text_extracted_at), ...(opts.file ? [eq(package_items.package_item_id, opts.file)] : [])))
    .all();
  for (const f of files) await extractText(db, f.id, { correlation_id, actor_type: "system" });
  // The text read may have put scanned pages in line (their words weren't kept): the rows wait for them, never read from the passages as they stand.
  const scanning = opts.anyway ? null : scanReadWaiting(db, rfp_id, opts.file);
  if (scanning) throw new Error(scanning);
  // D-567: the response outline is read again from the passages while the rows are read. Never rejects.
  const outlineRead = startOutlineRead(db, gateway, rfp_id, correlation_id);

  const touched = touchedRequirementIds(db, rfp_id);
  const moved = movedRequirementIds(db, rfp_id);
  // Every row, removed ones too, in the order the RFP read before.
  const old = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal), sql`rowid`).all();
  const before = old.map((r) => r.requirement_id);
  const ofFile = opts.file ? new Set(rowsFromFile(db, rfp_id, opts.file)) : null;
  // D-427: a row that shares its passage with a row a person touched stays too, so a heading and the question cut
  // from one passage stay or go together (the person's Split, or the read's title row).
  const touchedPassages = new Set(old.filter((r) => touched.has(r.requirement_id)).flatMap((r) => r.passage_ids));
  const replacing = new Set(old.filter((r) => !touched.has(r.requirement_id) && !r.passage_ids.some((p) => touchedPassages.has(p)) && (!ofFile || ofFile.has(r.requirement_id))).map((r) => r.requirement_id));

  let written: number;
  let seenAgain: Map<string, number>;
  let note: string;
  let unread: ReadonlySet<string>;
  try {
    const read = await decomposeRequirements(db, gateway, rfp_id, correlation_id, { replacing, onProgress: opts.onProgress, ...(opts.file ? { package_item_ids: [opts.file] } : {}) });
    written = read.requirements_written;
    seenAgain = read.seen_again ?? new Map();
    // One file's read that finds nothing where it found rows before has failed; its rows stay as they were.
    if (opts.file && replacing.size > 0 && written === 0 && seenAgain.size === 0) throw new Error(read.reason ?? "The read found no requirements in this file, so the rows from it stay as they were.");
    note = readNote(read);
    unread = new Set(read.unread);
  } catch (err) {
    if (err instanceof RowsLeaseLost) throw err;
    // Take back what this read wrote, so the old list stands whole.
    const had = new Set(before);
    const fresh = db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => r.id).filter((id) => !had.has(id));
    if (fresh.length) db.delete(requirements).where(inArray(requirements.requirement_id, fresh)).run();
    // And its read: a read that didn't stand mustn't set aside the confirm given on the one before (D-196).
    db.delete(requirement_reads).where(eq(requirement_reads.correlation_id, correlation_id)).run();
    throw err;
  }

  stillHoldsRows(db);
  // D-633: a row holding a passage this read left unread stays as it was: nothing new was read in its place.
  const replaced = old.filter((r) => replacing.has(r.requirement_id) && !r.passage_ids.some((p) => unread.has(p)));
  const gone = replaced.map((r) => r.requirement_id);
  // A kept row's passages stay its own: a new row the read cut from part of them would say its words twice.
  const keptPassages = new Set(old.filter((r) => replacing.has(r.requirement_id) && !gone.includes(r.requirement_id)).flatMap((r) => r.passage_ids));
  const had = new Set(before);
  const twice = keptPassages.size ? db.select({ id: requirements.requirement_id, passage_ids: requirements.passage_ids }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().filter((r) => !had.has(r.id) && r.passage_ids.some((p) => keptPassages.has(p))).map((r) => r.id) : [];
  if (twice.length) db.delete(requirements).where(inArray(requirements.requirement_id, twice)).run();
  const work = carryUntouched(db, rfp_id, correlation_id, { actor_id, correlation_id, via: opts.via ?? "task" }, replaced, new Set(before));
  if (gone.length) {
    // A suggested question for the buyer keeps its words; it just stops pointing at the old row.
    db.update(buyer_questions).set({ requirement_id: null }).where(inArray(buyer_questions.requirement_id, gone)).run();
    db.delete(requirement_gates).where(inArray(requirement_gates.requirement_id, gone)).run();
    releaseRows(db, gone);
    db.delete(requirements).where(inArray(requirements.requirement_id, gone)).run();
  }

  // Read again keeps hand edits where they stood. Every row takes its place in the
  // new reading; a kept row the reader didn't meet again, or one a person moved (D-383),
  // follows the row it followed before.
  const fresh = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  const order = keptRowOrder(old, fresh, seenAgain, new Set(gone), moved);
  const rows = fresh.sort((a, b) => order.get(a.requirement_id)! - order.get(b.requirement_id)!);
  const left = new Set(rows.map((r) => r.requirement_id));
  rows.forEach((r, i) => {
    const parent = r.parent_requirement_id && left.has(r.parent_requirement_id) ? r.parent_requirement_id : null;
    if (r.ordinal !== i || parent !== r.parent_requirement_id) db.update(requirements).set({ ordinal: i, parent_requirement_id: parent }).where(eq(requirements.requirement_id, r.requirement_id)).run();
  });

  await assessGates(db, gateway, rfp_id, correlation_id);
  stillHoldsRows(db);
  // D-248: the rows are new, so read again where the RFP's instructions say their answers go. Never throws.
  await readPlaces(db, gateway, rfp_id, correlation_id, { type: isPersonActor(db, actor_id) ? "user" : "system", id: actor_id });
  stillHoldsRows(db);
  // The new rows get the same reading rules a first read gives them (R1, R2a).
  applyReadingRules(db, { rfp_id, correlation_id });
  // Read again proposes only answers for rows nothing places yet (proposeFromRead). Never throws.
  writeOutlineRead(db, rfp_id, correlation_id, await outlineRead);

  const questions = rows.filter((r) => r.kind === "question").length;
  const from_unread = [...rowsFromUnreadFiles(db, rfp_id).values()].reduce((n, c) => n + c, 0);
  const result = { replaced: gone.length, kept: before.length - gone.length, written, questions, from_unread, ...(work.carried || work.dropped ? work : {}), ...(note ? { note } : {}) };
  recordEvent(db, {
    rfp_id,
    event_type: "requirements.reread",
    actor_id,
    correlation_id,
    related_object_type: "rfp",
    related_object_id: rfp_id,
    metadata: { ...result, ...(opts.file ? { package_item_id: opts.file } : {}) },
  });
  return result;
}

type Row = { requirement_id: string; ordinal: number; requirement_text: string; normalized_requirement: string | null };

const sameWords = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
const passagesKey = (ids: readonly string[] | null) => (ids?.length ? [...ids].sort().join("|") : "");

/**
 * D-521. Signet's untouched drafts and waiting best guesses on the rows a re-read replaces move to the new row the reader
 * wrote for the same question: the same passages first, then the row holding its first passage, then the same words (`sameKey`). Nothing is left behind and
 * nothing is paid for twice (D-506). When the new row's words differ, a `requirement.edited`
 * (`carried_from`) records them, so the answer is marked as written on words its question no longer has. A replaced row the reader did
 * not meet again loses its untouched draft, and its waiting guess is set aside, as the question is gone.
 */
function carryUntouched(db: Db, rfp_id: string, correlation_id: string, principal: { actor_id: string; correlation_id: string; via: Via }, replaced: readonly (typeof requirements.$inferSelect)[], had: ReadonlySet<string>): { carried: number; dropped: number } {
  const signet = untouchedSignetWork(db, rfp_id);
  const leaving = replaced.filter((r) => signet.has(r.requirement_id));
  if (!leaving.length) return { carried: 0, dropped: 0 };
  const fresh = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().filter((r) => !had.has(r.requirement_id) && r.kind === "question");
  const byPassages = new Map<string, (typeof fresh)[number]>();
  const byPassage = new Map<string, (typeof fresh)[number]>();
  const byWords = new Map<string, (typeof fresh)[number]>();
  for (const r of fresh) {
    const p = passagesKey(r.passage_ids);
    if (p && !byPassages.has(p)) byPassages.set(p, r);
    for (const id of r.passage_ids ?? []) if (!byPassage.has(id)) byPassage.set(id, r);
    const w = sameKey(r.requirement_text);
    if (w && !byWords.has(w)) byWords.set(w, r);
  }
  const taken = new Set<string>();
  let carried = 0;
  let dropped = 0;
  for (const r of leaving) {
    const free = (n: (typeof fresh)[number] | undefined) => (n && !taken.has(n.requirement_id) ? n : undefined);
    // The same passages, then a new row that holds the old row's first passage (the reader joined or cut it), then the same words.
    const first = r.passage_ids?.[0];
    const to = free(byPassages.get(passagesKey(r.passage_ids))) ?? free(first ? byPassage.get(first) : undefined) ?? free(byWords.get(sameKey(r.requirement_text)));
    const guesses = and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, "best_guess"), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.target_id, r.requirement_id), eq(proposed_changes.decision, "pending"));
    if (!to) {
      // Withdrawn and kept on the event, as Undo this turn withdraws (Code, 14 Nov): the version's own sources go with it, and it is never a take back.
      for (const v of db.select().from(response_items).where(eq(response_items.requirement_id, r.requirement_id)).orderBy(desc(response_items.version)).all())
        withdrawVersion(db, v, { principal, reason: REREAD_DROPPED, status_before: null, link: { dropped_by_reread: correlation_id } });
      db.update(proposed_changes).set({ decision: "rejected", decided_by: GUESS_SET_ASIDE_BY, decided_at: new Date().toISOString() }).where(guesses).run();
      dropped++;
      continue;
    }
    taken.add(to.requirement_id);
    db.update(response_items).set({ requirement_id: to.requirement_id }).where(eq(response_items.requirement_id, r.requirement_id)).run();
    // The new row stands where the old one did, so Requirements counts it as Answers does.
    db.update(requirements).set({ status: r.status }).where(eq(requirements.requirement_id, to.requirement_id)).run();
    db.update(proposed_changes).set({ target_id: to.requirement_id }).where(guesses).run();
    carried++;
    if (!sameWords(r.requirement_text, to.requirement_text)) {
      recordEvent(db, {
        rfp_id,
        event_type: "requirement.edited",
        actor_type: "system",
        actor_id: "extract.reread",
        correlation_id,
        related_object_type: "requirement",
        related_object_id: to.requirement_id,
        metadata: { changed: ["requirement_text"], carried_from: r.requirement_id, before: { requirement_text: r.requirement_text }, after: { requirement_text: to.requirement_text } },
      });
    }
  }
  return { carried, dropped };
}

/**
 * Where each row stands after a re-read, as a sort key. A new row is where the reader wrote it; a
 * kept row the reader met again is where it met it, unless a person moved it; any other kept row
 * (one a person added or moved, or whose wording the reader no longer produces) goes just after the
 * nearest row above it that has a place, matching a replaced row to the new row with the same words.
 */
function keptRowOrder(old: Row[], now: Row[], seenAgain: ReadonlyMap<string, number>, gone: ReadonlySet<string>, moved: ReadonlySet<string>): Map<string, number> {
  const startOfNew = Math.min(...now.filter((r) => !old.some((o) => o.requirement_id === r.requirement_id)).map((r) => r.ordinal), Infinity);
  const place = new Map<string, number>();
  for (const r of now) if (r.ordinal >= startOfNew) place.set(r.requirement_id, r.ordinal);
  // D-383: where the file has a moved row is where the person moved it from, so it is not its place.
  for (const [id, at] of seenAgain) if (at >= 0 && !moved.has(id)) place.set(id, at);
  const newByWords = new Map<string, number>();
  for (const r of now) if (r.ordinal >= startOfNew) for (const k of [sameKey(r.requirement_text), r.normalized_requirement ? sameKey(r.normalized_requirement) : ""]) if (k && !newByWords.has(k)) newByWords.set(k, r.ordinal);
  const replacedAt = (r: Row) => newByWords.get(sameKey(r.requirement_text)) ?? (r.normalized_requirement ? newByWords.get(sameKey(r.normalized_requirement)) : undefined);

  let anchor = -1;
  let step = 0;
  for (const r of old) {
    const at = place.get(r.requirement_id) ?? (gone.has(r.requirement_id) ? replacedAt(r) : undefined);
    if (at !== undefined) {
      anchor = at;
      step = 0;
    } else if (!gone.has(r.requirement_id)) {
      // Fractions keep several unplaced rows in their old order, between whole-numbered slots.
      place.set(r.requirement_id, anchor + (++step) / 1_000);
    }
  }
  return place;
}

/** What the job line says when the read is done. */
export function rereadSentence(r: RereadResult): string {
  const kept = r.kept ? ` ${count(r.kept, "requirement")} people had worked on stayed as they were.` : "";
  const unread = r.from_unread
    ? ` ${r.from_unread === r.kept ? (r.kept === 1 ? "It comes" : "They come") : `${r.from_unread} of them come${r.from_unread === 1 ? "s" : ""}`} from files no longer read for requirements; Files lists them.`
    : "";
  const left = r.note ? ` ${r.note.replace(/^; /, "").replace(/^./, (c) => c.toUpperCase())}.` : "";
  return `Read again: ${count(r.written, "requirement")}, ${count(r.questions, "question")} to answer.${kept}${unread}${left}`;
}
