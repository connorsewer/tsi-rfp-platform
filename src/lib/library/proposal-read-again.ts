import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { enqueue } from "@/lib/chain/queue";
import { chargedToStarter } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { ai_runs, jobs, shipped_answers, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { count } from "@/lib/format/count";
import { proposalFormatOf } from "@/lib/retrieve/import/proposal-formats";
import { sha256Hex } from "@/lib/text/hash";
import { newBatchId } from "./bulk";
import { decidedIds } from "./inbox";
import { undoneDecisionIds } from "./inbox-undo";
import {
  addedFile,
  addSubmittedProposal,
  importRead,
  PROPOSAL_AI_READ,
  proposalFileProblem,
  proposalFacts,
  readsWithAi,
  readSubmittedProposal,
  rulesRead,
  type AddedFile,
  type AddProposalInput,
  type ProposalAdded,
  type ProposalQueued,
  type ProposalRead,
  type ReaderNote,
} from "./proposal-upload";

/**
 * D-626 (with D-624). A proposal already added is read again, never refused: after a reader fix, the same file gives
 * its answers as today's reader finds them. The read goes through the first add's own steps (`importRead`), so new
 * answers join its bid and answers it found before are kept. An answer of this file that the new read no longer makes
 * and that still waits undecided in From RFPs leaves it (`content.candidate_replaced`); one a person decided stays as
 * they left it. Each new or changed answer to decide is recorded (`content.candidate_offered`), all under one batch id,
 * so the batch's Undo brings the replaced answers back and hides the new ones nobody has decided yet.
 * Neither event is a person's rejection: each says why (`read_again_replaced`, `read_again_undone`).
 */

/** The answers From RFPs offers from a sent proposal: a new answer, or a rewording sent after its entry was last true. */
const TO_DECIDE = new Set(["new", "newer"]);

const hashOf = (p: { question: string; answer: string }) => sha256Hex(`${p.question}\n${p.answer}`);

export interface ReadAgainDone {
  ok: true;
  read_again: true;
  /** Null when nothing changed, so nothing was written. */
  batch_id: string | null;
  message: string;
  bid_key: string;
  offered: number;
  replaced: number;
  /** Answers this file no longer makes that a person already decided: left as they are. */
  kept: number;
}

/** "Turo Inc., sent Oct 22": the bid as the person knows it. The day as given, never moved by a clock. */
export const bidLabel = (f: Pick<AddedFile, "buyer" | "sent_on">) =>
  `${f.buyer}, sent ${new Date(`${f.sent_on}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;

/** What reading again did, in the words the dialog, Ask and Activity share. */
export function readAgainLine(f: Pick<AddedFile, "buyer" | "sent_on">, r: Pick<ReadAgainDone, "offered" | "replaced" | "kept" | "batch_id">): string {
  if (!r.batch_id) return "Read again. Nothing changed.";
  const parts = [
    r.offered ? `${count(r.offered, "new or changed answer")} to decide` : "no new answers to decide",
    r.replaced ? `${count(r.replaced, "earlier answer")} replaced` : "",
    r.kept ? `${count(r.kept, "earlier answer stays", "earlier answers stay")}, since someone decided ${r.kept === 1 ? "it" : "them"}` : "",
  ].filter(Boolean);
  return `Read again. ${bidLabel(f)}: ${parts.join(", ")}.`;
}

/**
 * The pieces the bid's other kept files make, read again with the rules reader, so an answer this file shares with
 * another file of the same bid is never replaced while that file still makes it. A file that is gone makes nothing.
 * A file the AI reader read cannot be read the same way for free, so `unsure` is set and nothing is replaced.
 */
async function piecesOfOtherFiles(db: Db, bid_key: string, checksum: string): Promise<{ hashes: Set<string>; unsure: boolean }> {
  const files = db
    .select({ r: sql<string>`json_extract(${workflow_events.metadata}, '$.reader')`, c: sql<string>`json_extract(${workflow_events.metadata}, '$.checksum')`, p: sql<string>`json_extract(${workflow_events.metadata}, '$.file_path')`, f: sql<string>`json_extract(${workflow_events.metadata}, '$.file')` })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.shipped_imported"), sql`json_extract(${workflow_events.metadata}, '$.bid_key') = ${bid_key}`))
    .all()
    .filter((x) => x.c && x.c !== checksum && x.p);
  if (files.some((x) => x.r === "ai")) return { hashes: new Set(), unsure: true };
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const x of files) {
    if (seen.has(x.c)) continue;
    seen.add(x.c);
    const file = path.resolve(process.cwd(), x.p);
    const format = proposalFormatOf(x.f ?? x.p);
    if (!format || !existsSync(file)) continue;
    const read = await rulesRead(file, format);
    if (!("error" in read)) for (const p of read.pieces) out.add(hashOf(p));
  }
  return { hashes: out, unsure: false };
}

/** Per candidate, the event a read again hid it with, while no Undo or later read took that back. */
function hiddenByReader(db: Db, candidates: readonly string[]): Map<string, string> {
  if (!candidates.length) return new Map();
  const undone = undoneDecisionIds(db);
  const rows = db
    .select({ id: workflow_events.event_id, c: sql<string>`json_extract(${workflow_events.metadata}, '$.candidate')` })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.candidate_replaced"), inArray(sql<string>`json_extract(${workflow_events.metadata}, '$.candidate')`, [...candidates])))
    .all();
  return new Map(rows.filter((r) => !undone.has(r.id)).map((r) => [r.c, r.id]));
}

/** Thrown inside the transaction when the read changed nothing, so nothing it wrote stays. */
class NothingChanged extends Error {}
/** Thrown at the end of a dry run, so the transaction writes nothing. */
class DryRun extends Error {}

/**
 * Applies a new read of a file already added: the import, the answers it replaced and the answers it offers, in one
 * transaction under one batch. When nothing changed, nothing is written, not even the import's own event.
 */
export async function applyReadAgain(
  db: Db,
  i: { added: AddedFile; read: ProposalRead; checksum: string; actor_id: string; via: "ask" | null; reader?: ReaderNote; batch_id?: string; /** Works it all out and writes nothing (the script's dry run). */ dry?: boolean },
): Promise<ReadAgainDone> {
  const { added } = i;
  const { hashes: others, unsure } = await piecesOfOtherFiles(db, added.bid_key, i.checksum);
  const facts = proposalFacts(db, { buyer: added.buyer, sent_on: added.sent_on, rfp_id: added.rfp_id }, i.read);
  // The first add checked these; a file filed under them before is read under them again.
  const kept_facts = "error" in facts ? { buyer: added.buyer, sent_on: added.sent_on, bid_key: added.bid_key, rfp: null } : { ...facts, bid_key: added.bid_key };
  const batch_id = i.batch_id ?? newBatchId();
  const fresh = new Set(i.read.pieces.map(hashOf));
  const tally = { offered: 0, replaced: 0, kept: 0 };
  try {
    // Immediate: the write lock is taken before the first read, so a write the live site commits meanwhile is waited
    // for (busy_timeout), never a stale snapshot that fails with "database is locked" (SQLITE_BUSY_SNAPSHOT).
    db.transaction((tx) => {
      const t = txDb(tx);
      const before = new Map(
        t.select({ id: shipped_answers.shipped_answer_id, hash: shipped_answers.piece_hash, match: shipped_answers.match, file: shipped_answers.source_file }).from(shipped_answers).where(eq(shipped_answers.bid_key, added.bid_key)).all().map((r) => [r.id, r]),
      );
      const decided = decidedIds(t);
      const report = importRead(t, {
        read: i.read,
        facts: kept_facts,
        kept: path.resolve(process.cwd(), added.file_path),
        checksum: i.checksum,
        file_name: added.file,
        actor_id: i.actor_id,
        via: i.via,
        approved_before_sent: false,
        reader: i.reader,
        read_again: batch_id,
      }).report;
      const after = t.select().from(shipped_answers).where(eq(shipped_answers.bid_key, added.bid_key)).all();
      const id = (r: (typeof after)[number]) => `shipped_answer:${r.shipped_answer_id}`;
      // An answer an earlier read again hid is the reader's, never a person's decision: a new read may offer it again.
      const hidden = hiddenByReader(t, after.map(id));
      const personDecided = (r: (typeof after)[number]) => decided.has(id(r)) && !hidden.has(id(r));
      // A new answer to decide, one this read moved into From RFPs (a figure that changed now reads as newer, D-620),
      // or one an earlier read hid that this read makes again.
      const offered = after.filter(
        (r) => fresh.has(r.piece_hash ?? "") && TO_DECIDE.has(r.match ?? "") && !personDecided(r) && (hidden.has(id(r)) || !TO_DECIDE.has(before.get(r.shipped_answer_id)?.match ?? "")),
      );
      // This file's earlier answers that today's read no longer makes, and no other file of the bid makes either.
      const gone = after.filter((r) => r.source_file === added.file && !fresh.has(r.piece_hash ?? "") && !others.has(r.piece_hash ?? "") && !hidden.has(id(r)) && (TO_DECIDE.has(r.match ?? "") || personDecided(r)));
      const replaced = unsure ? [] : gone.filter((r) => !personDecided(r));
      tally.offered = offered.length;
      tally.replaced = replaced.length;
      tally.kept = gone.length - replaced.length;
      if (!report.added && !offered.length && !replaced.length) throw new NothingChanged();
      if (i.dry) throw new DryRun();
      const on = (r: (typeof after)[number], event_type: "content.candidate_replaced" | "content.candidate_offered", why: string, reason: string | null) =>
        recordEvent(t, {
          correlation_id: batch_id,
          rfp_id: null,
          event_type,
          actor_type: "user",
          actor_id: i.actor_id,
          reason,
          related_object_type: "shipped_answer",
          related_object_id: r.shipped_answer_id,
          metadata: { candidate: `shipped_answer:${r.shipped_answer_id}`, rfp_id: r.rfp_id, bid_key: added.bid_key, file: added.file, from_rfps: batch_id, why, ...(i.via ? { via: i.via } : {}) },
        });
      for (const r of replaced) on(r, "content.candidate_replaced", "read_again_replaced", "Replaced when the proposal was read again.");
      for (const r of offered) {
        // Shown again: the earlier hiding is taken back first, so the batch's Undo can hide it once more.
        const was = hidden.get(id(r));
        if (was)
          recordEvent(t, {
            correlation_id: batch_id,
            rfp_id: null,
            event_type: "content.candidate_reopened",
            actor_type: "user",
            actor_id: i.actor_id,
            reason: "The proposal was read again and has this answer.",
            related_object_type: "shipped_answer",
            related_object_id: r.shipped_answer_id,
            metadata: { candidate: id(r), reverses: was, reverses_type: "content.candidate_replaced", undoes_turn: batch_id, rfp_id: r.rfp_id },
          });
        on(r, "content.candidate_offered", "read_again", null);
      }
    }, { behavior: "immediate" });
  } catch (err) {
    if (err instanceof DryRun) return { ok: true, read_again: true, batch_id: "dry-run", message: readAgainLine(added, { ...tally, batch_id: "dry-run" }), bid_key: added.bid_key, ...tally };
    if (!(err instanceof NothingChanged)) throw err;
    return { ok: true, read_again: true, batch_id: null, message: readAgainLine(added, { ...tally, batch_id: null }), bid_key: added.bid_key, ...tally };
  }
  return { ok: true, read_again: true, batch_id, message: readAgainLine(added, { ...tally, batch_id }), bid_key: added.bid_key, ...tally };
}

/** What the first AI read of a file cost, the closest guess at what reading it again with AI costs. */
export function firstReadUsd(db: Db, added: Pick<AddedFile, "ai_run_ids">): number | null {
  if (!added.ai_run_ids.length) return null;
  const rows = db.select({ usd: ai_runs.cost_usd }).from(ai_runs).where(inArray(ai_runs.ai_run_id, added.ai_run_ids)).all();
  return rows.reduce((n, r) => n + (r.usd ?? 0), 0);
}

/** What the dialog shows when the chosen file was added before: when, and what reading it again costs with AI. */
export interface AddedBeforeNote {
  bid: string;
  added_on: string;
  /** Set when it is read again with AI: about what the first AI read cost. */
  ai_usd: number | null;
  reading: boolean;
}

/** Whether these bytes were added before, for the dialog's "Read again" (D-626). */
export function addedBeforeNote(db: Db, checksum: string, actor_id: string): AddedBeforeNote | null {
  const reading = readingNow(db, checksum);
  const added = addedFile(db, checksum);
  if (!added) return reading ? { bid: "", added_on: "", ai_usd: null, reading: true } : null;
  const ai = readsWithAi(db, actor_id, added.file);
  return {
    bid: bidLabel(added),
    added_on: new Date(added.added_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
    ai_usd: ai ? (firstReadUsd(db, added) ?? null) : null,
    reading,
  };
}

/** Whether the AI reader has this file queued or is reading it now. */
function readingNow(db: Db, checksum: string): boolean {
  return !!db
    .select({ id: jobs.job_id })
    .from(jobs)
    .where(and(eq(jobs.kind, PROPOSAL_AI_READ), inArray(jobs.status, ["queued", "running"]), sql`json_extract(${jobs.payload}, '$.checksum') = ${checksum}`))
    .get();
}

export type ProposalFileAdded = ProposalAdded | ProposalQueued | ReadAgainDone | { ok: false; message: string };

/**
 * The Library's Add a submitted proposal, from the page and from Ask: a new file is added, and a file added before is
 * read again with the reader the person's switch picks today, as a first add would be. Nothing refuses it (D-545).
 */
export async function addProposalFile(db: Db, input: AddProposalInput, now: Date = new Date()): Promise<ProposalFileAdded> {
  const problem = proposalFileProblem(input.file_name, input.buffer.length);
  if (problem) return { ok: false, message: problem };
  const checksum = createHash("sha256").update(input.buffer).digest("hex");
  const added = addedFile(db, checksum);
  if (!added) return addSubmittedProposal(db, input, now);
  if (readingNow(db, checksum)) return { ok: false, message: `Still being read as the proposal to ${bidLabel(added)}. Its answers join From RFPs when it is done.` };
  if (readsWithAi(db, input.actor_id, added.file)) {
    const batch_id = newBatchId();
    enqueue(
      db,
      {
        kind: PROPOSAL_AI_READ,
        rfp_id: null,
        correlation_id: `proposal-ai-read-${randomUUID()}`,
        progress_message: `Reading the proposal to ${added.buyer} again with AI`,
        payload: {
          file_name: added.file,
          file_path: added.file_path,
          checksum,
          buyer: added.buyer,
          sent_on: added.sent_on,
          actor_id: input.actor_id,
          read_again: { batch_id },
          ...(input.via ? { proposal_via: input.via } : {}),
          ...chargedToStarter(input.actor_id),
        },
      },
      input.gateway ? { gateway: input.gateway } : undefined,
    );
    return { ok: true, queued: true, message: `Signet is reading the proposal to ${bidLabel(added)} again with AI. Its new answers appear in From RFPs in a few minutes.` };
  }
  const read = await readSubmittedProposal(input.buffer, added.file || input.file_name);
  if ("error" in read) return { ok: false, message: read.error };
  return applyReadAgain(db, { added, read, checksum, actor_id: input.actor_id, via: input.via ?? null });
}

export interface ReadAgainRow {
  bid: string;
  file: string;
  /** What reading it again did, or would do on a dry run. */
  line: string;
  batch_id: string | null;
  /** Set when the file was not read: an AI read (with its first cost), or a file that is gone. */
  skipped?: string;
}

/**
 * D-624. Every proposal first added on or after `since`, read again with the rules reader. A file the AI reader read
 * is named with what its first read cost and left for a person to read again from the dialog, so the script never
 * pays a model. The dry run writes nothing: no event, no kept file.
 */
export async function readAgainSince(db: Db, since: string, opts: { apply: boolean; actor_id: string }): Promise<ReadAgainRow[]> {
  const checksums = new Set(
    db
      .select({ c: sql<string>`json_extract(${workflow_events.metadata}, '$.checksum')` })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, "content.shipped_imported"), sql`json_extract(${workflow_events.metadata}, '$.checksum') is not null`))
      .all()
      .map((r) => r.c),
  );
  const rows: ReadAgainRow[] = [];
  for (const checksum of checksums) {
    const added = addedFile(db, checksum);
    if (!added || added.added_at.slice(0, 10) < since) continue;
    const row = { bid: bidLabel(added), file: added.file, line: "", batch_id: null };
    const format = proposalFormatOf(added.file || added.file_path);
    const file = path.resolve(process.cwd(), added.file_path);
    if (added.reader === "ai") {
      const usd = firstReadUsd(db, added);
      rows.push({ ...row, skipped: `read by AI${usd != null ? ` (its first read cost about $${usd.toFixed(2)})` : ""}; read it again from Add a submitted proposal` });
      continue;
    }
    if (!format || !existsSync(file)) {
      rows.push({ ...row, skipped: "the kept file is missing" });
      continue;
    }
    const read = await rulesRead(file, format);
    if ("error" in read) {
      rows.push({ ...row, skipped: read.error });
      continue;
    }
    const r = await whenFree(() => applyReadAgain(db, { added, read, checksum, actor_id: opts.actor_id, via: null, dry: !opts.apply }));
    rows.push({ ...row, line: r.message, batch_id: opts.apply ? r.batch_id : null });
  }
  return rows;
}

/** The script runs beside the live site: a write that holds the file past busy_timeout is waited out, a few times. */
async function whenFree<T>(run: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (err) {
      const busy = (err as { code?: unknown }).code;
      if (i >= tries || (busy !== "SQLITE_BUSY" && busy !== "SQLITE_BUSY_SNAPSHOT")) throw err;
      await new Promise((ok) => setTimeout(ok, 2000 * i));
    }
  }
}
