import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { enqueue } from "@/lib/chain/queue";
import { chargedToStarter } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import type { LineOfBusiness } from "@/lib/domain/enums";
import { jobs, rfp_opportunities, shipped_answers, workflow_events } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { noPriceFigure } from "@/lib/ingest/proposal-reader/hold-back";
import { ZipTooLargeError } from "@/lib/ingest/zip-guard";
import { proposalFormatOf, type ProposalFormat, type ProposalFormatKind } from "@/lib/retrieve/import/proposal-formats";
import { brandOf, type ProposalPiece } from "@/lib/retrieve/import/proposals";
import { dayInZone, teamZone } from "@/lib/time/zone";
import { aiReaderFor } from "./ai-reader-switch";
import { approvedSentLines, approveSentProposal, approvingOnUploadIsOn, type ApprovedSentReport } from "./approved-sent";
import { liveReceipts } from "@/lib/export/receipts";
import { offerFinal } from "./final-pairs";
import { importShipped, matchBid, type ShippedImportReport, type ShippedPiece } from "./shipped";
import { UPLOAD_MAX_BYTES, UPLOAD_MAX_MB } from "./upload-types";

/**
 * D-254. A proposal TSI sent outside Signet, added from the Library's Add menu: the intake gate
 * (library-intake/standard.md) run on one response (Word, Excel or PDF, D-533), by the person who adds it. It runs the
 * past-year import's own steps (D-152): split by the template's question styles, keep what TSI sent
 * in `shipped_answers`, match each piece to the Library. A piece that repeats an entry counts toward
 * that entry's bids sent ("Sent in 6 bids"); a rewording sent after the entry was last true, and an answer the Library has none
 * like, wait in From RFPs for a person (the Inbox, D-028). Nothing here changes an entry.
 */

import { ADDED_BID_PREFIX, addedBidKey } from "./added-bid";

export { ADDED_BID_PREFIX, addedBidKey, isAddedBid } from "./added-bid";

/** Price figures stay with the bid and out of the Library and every model's context (standard.md, step 3). */
const PRICING = /\bpric(?:e|es|ing)\b|\bfee schedule\b|\bcost proposal\b|\brate sheet\b/i;

export const BUYER_MAX = 200;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface ProposalRead {
  format: ProposalFormatKind;
  pieces: ProposalPiece[];
  /** What the reader left out on purpose, in its own words (D-533). */
  left_out: string[];
  /** Pieces under a pricing question or section, left out. */
  pricing: number;
  /** When the file was last saved, from its own properties, or null. */
  saved_on: string | null;
  /** A workbook's sheets the rules reader took answers from, pricing sheets too: the AI reader leaves them to it (D-552). */
  sheets_read: string[];
}

/** Why a file can't be added as a proposal, before it is read, or null. */
export function proposalFileProblem(name: string, size: number): string | null {
  if (!proposalFormatOf(name)) return "Add the response TSI sent as a Word (.docx), Excel (.xlsx) or PDF file. Save an older .doc or .xls file as .docx or .xlsx first.";
  if (size > UPLOAD_MAX_BYTES) return `That file is over ${UPLOAD_MAX_MB} MB. The library takes files up to ${UPLOAD_MAX_MB} MB.`;
  return null;
}

/** The proposal split into pieces by its type's reader (D-533). No model calls. */
export async function readSubmittedProposal(buffer: Buffer, file_name: string): Promise<ProposalRead | { error: string }> {
  const format = proposalFormatOf(file_name);
  if (!format) return { error: proposalFileProblem(file_name, buffer.length) ?? "That file type cannot be added." };
  // The readers work on a file; the bytes sit in a private folder only while they read.
  const dir = mkdtempSync(path.join(tmpdir(), "proposal-"));
  const file = path.join(dir, `response${format.ext}`);
  try {
    writeFileSync(file, buffer);
    const read = await rulesRead(file, format);
    if ("error" in read) return read;
    return read.pieces.length ? read : { error: format.none };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The rules reader on a file that is already on disk, with what it found, even when that is nothing. No model calls. */
export async function rulesRead(file: string, format: ProposalFormat): Promise<ProposalRead | { error: string }> {
  try {
    const split = await format.split(file);
    const pieces = withoutPricing(split.pieces);
    const sheets_read = format.kind === "workbook" ? [...new Set(split.pieces.map((p) => p.section))] : [];
    return { format: format.kind, pieces, left_out: split.left_out, pricing: split.pieces.length - pieces.length, saved_on: format.savedOn(file), sheets_read };
  } catch (err) {
    if (err instanceof ZipTooLargeError) return { error: err.message };
    return { error: format.unreadable };
  }
}

/** The question's own item number ("6.1"), which is not a figure. */
const ITEM_NUMBER = /^\s*\d+(?:\.\d+)*\.?\s/;

/**
 * A piece under a pricing question or section is never kept when it has a figure, whichever reader found it.
 * Text that only explains how TSI charges, with no figure, is kept (Connor, Nov 18: "figures stay out").
 */
export const withoutPricing = (pieces: ProposalPiece[]): ProposalPiece[] => pieces.filter((p) => !PRICING.test(`${p.section} ${p.question}`) || (noPriceFigure(p.question.replace(ITEM_NUMBER, "")) && noPriceFigure(p.answer)));

/** When the file was last saved, from its own properties, without reading it. */
export function savedOnOf(buffer: Buffer, file_name: string): string | null {
  const format = proposalFormatOf(file_name);
  if (!format) return null;
  const dir = mkdtempSync(path.join(tmpdir(), "proposal-"));
  const file = path.join(dir, `response${format.ext}`);
  try {
    writeFileSync(file, buffer);
    return format.savedOn(file);
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** D-552: whether this person's file goes to the AI reader. Word keeps its own reader, which reads its styles. */
export const readsWithAi = (db: Db, actor_id: string, file_name: string): boolean => proposalFormatOf(file_name)?.kind !== "word" && !!proposalFormatOf(file_name) && aiReaderFor(db, actor_id);

export interface ProposalFacts {
  buyer: string;
  sent_on: string;
  bid_key: string;
  /** The RFP the CRM or Signet has for this bid, when one is found by buyer and date, or the RFP the final was added from. */
  rfp: { rfp_id: string; rfp_name: string } | null;
  /** Zoom-out step 5: the person added it from its RFP, so the bid is that RFP's and nothing is guessed. */
  pinned?: true;
}

/**
 * The buyer and date as they will be kept, and the bid they match, or why they can't be. A final added from its RFP
 * (`rfp_id`, zoom-out step 5) is that RFP's bid: the buyer is its issuer and the day is its receipt's, else its due day.
 */
export function proposalFacts(db: Db, input: { buyer: string; sent_on?: string | null; rfp_id?: string | null }, read: Pick<ProposalRead, "saved_on">, now: Date = new Date()): ProposalFacts | { error: string } {
  if (input.rfp_id) return pinnedFacts(db, input.rfp_id, input.sent_on);
  const buyer = input.buyer.trim().replace(/\s+/g, " ");
  if (!buyer) return { error: "Say which buyer it went to." };
  if (buyer.length > BUYER_MAX) return { error: `Keep the buyer's name under ${BUYER_MAX} characters.` };
  const sent_on = input.sent_on?.trim() || read.saved_on;
  if (!sent_on) return { error: "Say when it was sent. The file does not record when it was saved." };
  if (!DAY.test(sent_on) || Number.isNaN(Date.parse(sent_on))) return { error: "Give the date it was sent as a day, like 2026-10-14." };
  if (sent_on > dayInZone(now, teamZone())) return { error: "The date it was sent cannot be in the future." };
  const rfp_id = matchBid(db, buyer, sent_on);
  const rfp = rfp_id ? (db.select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get() ?? null) : null;
  return { buyer, sent_on, bid_key: addedBidKey(buyer, sent_on), rfp };
}

function pinnedFacts(db: Db, rfp_id: string, sent_on?: string | null): ProposalFacts | { error: string } {
  const rfp = db.select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, buyer: rfp_opportunities.issuer_name, due: rfp_opportunities.submission_deadline }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return { error: "That RFP does not exist." };
  const buyer = rfp.buyer.trim().replace(/\s+/g, " ") || rfp.rfp_name;
  const day = sent_on?.trim() || liveReceipts(db, { rfp_id })[0]?.submitted_at?.slice(0, 10) || rfp.due?.slice(0, 10);
  if (!day) return { error: "Say when it was submitted. The RFP has no receipt or due date." };
  return { buyer, sent_on: day, bid_key: addedBidKey(buyer, day), rfp: { rfp_id: rfp.rfp_id, rfp_name: rfp.rfp_name }, pinned: true };
}

/** Where an added proposal's file is kept, by its content hash: files are never deleted, and one file is kept once. */
export const PROPOSAL_DIR = path.join("data", "uploads", "proposals");

/** A file already added as a proposal, as its first import recorded it (D-626 reads it again from here). */
export interface AddedFile {
  /** The RFP it was added from (zoom-out step 5), so reading it again keeps the bid. */
  rfp_id: string | null;
  buyer: string;
  sent_on: string;
  bid_key: string;
  /** The file's name when it was added: its pieces carry it as their source file. */
  file: string;
  /** The kept file, relative to the app's folder. */
  file_path: string;
  added_at: string;
  reader: "rules" | "ai";
  ai_run_ids: string[];
}

/** The first import of a file with these bytes, or null. */
export function addedFile(db: Db, checksum: string): AddedFile | null {
  const row = db
    .select({ metadata: workflow_events.metadata, at: workflow_events.event_at })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.shipped_imported"), sql`json_extract(${workflow_events.metadata}, '$.checksum') = ${checksum}`))
    .orderBy(asc(workflow_events.sequence))
    .get();
  const m = (row?.metadata ?? {}) as { rfp_id?: string; buyer?: string; sent_on?: string; bid_key?: string; file?: string; file_path?: string; reader?: string; ai_run_ids?: unknown };
  if (!row || !m.buyer || !m.sent_on) return null;
  return {
    rfp_id: m.rfp_id ?? null,
    buyer: m.buyer,
    sent_on: m.sent_on,
    bid_key: m.bid_key ?? addedBidKey(m.buyer, m.sent_on),
    file: m.file ?? "",
    file_path: m.file_path ?? "",
    added_at: row.at,
    reader: m.reader === "ai" ? "ai" : "rules",
    ai_run_ids: Array.isArray(m.ai_run_ids) ? m.ai_run_ids.filter((x): x is string => typeof x === "string") : [],
  };
}

/** The bid a file with these bytes was already added as, or is being read for now, whatever buyer or day it was filed under then. */
export function addedBefore(db: Db, checksum: string, opts: { imports_only?: boolean } = {}): { buyer: string; sent_on: string; reading: boolean } | null {
  const added = addedFile(db, checksum);
  if (added) return { buyer: added.buyer, sent_on: added.sent_on, reading: false };
  if (opts.imports_only) return null;
  // D-552: a file the AI reader has queued or is reading has no import yet, and would be read twice.
  const job = db
    .select({ payload: jobs.payload })
    .from(jobs)
    .where(and(eq(jobs.kind, PROPOSAL_AI_READ), inArray(jobs.status, ["queued", "running"]), sql`json_extract(${jobs.payload}, '$.checksum') = ${checksum}`))
    .get();
  const p = job?.payload as { buyer?: string; sent_on?: string } | undefined;
  return p?.buyer && p.sent_on ? { buyer: p.buyer, sent_on: p.sent_on, reading: true } : null;
}

/** The background read of a PDF or Excel proposal by the AI reader (D-552). */
export const PROPOSAL_AI_READ = "proposal_ai_read";

/** Keeps the file by its content hash, once. Files are never deleted. */
export function keepProposalFile(buffer: Buffer, file_name: string, checksum: string, storeDir?: string): string {
  const dir = storeDir ?? path.join(process.cwd(), PROPOSAL_DIR);
  mkdirSync(dir, { recursive: true });
  const kept = path.join(dir, `${checksum}${path.extname(file_name).toLowerCase()}`);
  if (!existsSync(kept)) writeFileSync(kept, buffer);
  return kept;
}

export interface ProposalAdded {
  ok: true;
  message: string;
  bid_key: string;
  /** D-533: what the reader found and left out (`foundLine`). */
  found: string;
  report: ShippedImportReport;
  /** D-380: what the approval did, when the person said TSI approved it before it was sent. */
  approved?: ApprovedSentReport;
  /** D-380: the result as a short list under `message`. */
  lines?: string[];
  /** Zoom-out step 5: the batch a final's Undo takes back (`offerFinal`). */
  batch_id?: string | null;
}

/** D-552: the file is kept and the AI reader reads it in the background; its answers arrive in From RFPs. */
export interface ProposalQueued {
  ok: true;
  queued: true;
  message: string;
  approved?: undefined;
  lines?: undefined;
}

export type AddProposalInput = {
  file_name: string;
  buffer: Buffer;
  buyer: string;
  /** Zoom-out step 5: the final is added from this RFP (the buyer and day come from it). */
  rfp_id?: string | null;
  sent_on?: string | null;
  actor_id: string;
  via?: "ask" | null;
  storeDir?: string;
  approved_before_sent?: boolean;
  /** A test's stand-in for the model, for the background read. */
  gateway?: AiGateway;
};

export const QUEUED_LINE = "Signet is reading it with AI. Its answers appear in From RFPs in a few minutes.";

/**
 * Adds a submitted proposal's pieces. Additive and safe to repeat: a piece is keyed by its bid,
 * question and answer, so adding the same file again finds its pieces and adds nothing.
 * With the AI reader on for the person (D-552), a PDF or Excel file is kept and read in the
 * background instead, and the same steps run when the read ends.
 */
export async function addSubmittedProposal(db: Db, input: AddProposalInput, now: Date = new Date()): Promise<ProposalAdded | ProposalQueued | { ok: false; message: string }> {
  const problem = proposalFileProblem(input.file_name, input.buffer.length);
  if (problem) return { ok: false, message: problem };
  // The approval names the day it went, so it is the person's, never the file's last save.
  if (input.approved_before_sent && !input.sent_on?.trim()) return { ok: false, message: "Give the date it was sent. The approval names that date." };
  // It is a bulk approval, so it follows the bulk switch: off means nothing is added, so the file can come again.
  if (input.approved_before_sent && !approvingOnUploadIsOn()) return { ok: false, message: "Approving many entries at once is off. Add the proposal without the box, then approve each entry on its page." };
  // The same bytes under another spelling of the buyer, or another day, would count as a second bid. Checked before any read.
  const checksum = createHash("sha256").update(input.buffer).digest("hex");
  const before = addedBefore(db, checksum);
  if (before) return alreadyAdded(before);

  if (readsWithAi(db, input.actor_id, input.file_name)) {
    const facts = proposalFacts(db, input, { saved_on: input.sent_on?.trim() ? null : savedOnOf(input.buffer, input.file_name) }, now);
    if ("error" in facts) return { ok: false, message: facts.error };
    const kept = keepProposalFile(input.buffer, input.file_name, checksum, input.storeDir);
    enqueue(db, {
      kind: PROPOSAL_AI_READ,
      rfp_id: null,
      correlation_id: `proposal-ai-read-${randomUUID()}`,
      progress_message: `Reading the proposal to ${facts.buyer} with AI`,
      payload: {
        file_name: input.file_name,
        file_path: path.relative(process.cwd(), kept),
        checksum,
        buyer: facts.buyer,
        sent_on: facts.sent_on,
        ...(facts.pinned ? { rfp_id: facts.rfp!.rfp_id } : {}),
        actor_id: input.actor_id,
        ...(input.approved_before_sent ? { approved_before_sent: true } : {}),
        ...(input.via ? { proposal_via: input.via } : {}),
        ...chargedToStarter(input.actor_id),
      },
    }, input.gateway ? { gateway: input.gateway } : undefined);
    return { ok: true, queued: true, message: QUEUED_LINE };
  }

  const read = await readSubmittedProposal(input.buffer, input.file_name);
  if ("error" in read) return { ok: false, message: read.error };
  const facts = proposalFacts(db, input, read, now);
  if ("error" in facts) return { ok: false, message: facts.error };
  // Checked again after the read, with nothing awaited before the import: a second press of the same file during the read finds this one.
  const meanwhile = addedBefore(db, checksum);
  if (meanwhile) return alreadyAdded(meanwhile);
  const kept = keepProposalFile(input.buffer, input.file_name, checksum, input.storeDir);
  return importRead(db, { read, facts, kept, checksum, file_name: input.file_name, actor_id: input.actor_id, via: input.via ?? null, approved_before_sent: !!input.approved_before_sent });
}

const alreadyAdded = (b: { buyer: string; sent_on: string; reading: boolean }): { ok: false; message: string } => ({
  ok: false,
  message: b.reading
    ? `This file is being read as the proposal to ${b.buyer}, sent ${b.sent_on}. Its answers appear in From RFPs when the read ends.`
    : `This file was already added as the proposal to ${b.buyer}, sent ${b.sent_on}. Nothing was added again.`,
});

/** How a proposal was read, kept on its import event (D-552). */
export interface ReaderNote {
  reader: "rules" | "ai";
  /** Why the AI read gave way to the rules reader, in plain words. */
  fallback?: string;
  ai_run_ids?: string[];
}

/** The steps after the read, whichever reader read it: the pieces are kept with their bid, matched, and approved when the person said so (D-380). */
export function importRead(
  db: Db,
  i: { read: ProposalRead; facts: ProposalFacts; kept: string; checksum: string; file_name: string; actor_id: string; via: "ask" | null; approved_before_sent: boolean; reader?: ReaderNote; /** D-626: the batch of a read again, kept on the import so Activity names it. */ read_again?: string },
): ProposalAdded {
  const { read, facts } = i;
  const brand = brandOf(i.file_name);
  const lob: LineOfBusiness | null =
    brand.line_of_business ?? (facts.rfp ? (db.select({ lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, facts.rfp.rfp_id)).get()?.lob ?? null) : null);
  const pieces: ShippedPiece[] = read.pieces.map((p) => ({
    bid_key: facts.bid_key,
    buyer: facts.buyer,
    entity: brand.entity,
    line_of_business: lob,
    shipped_on: facts.sent_on,
    kind: p.kind,
    question: p.question,
    section: p.section,
    answer: p.answer,
    file: i.file_name,
    ordinal: p.ordinal,
    ...(facts.pinned ? { rfp_id: facts.rfp!.rfp_id } : {}),
  }));
  const report = importShipped(db, pieces, {
    actor_type: "user",
    actor_id: i.actor_id,
    metadata: {
      bid_key: facts.bid_key,
      buyer: facts.buyer,
      sent_on: facts.sent_on,
      file: i.file_name,
      file_path: path.relative(process.cwd(), i.kept),
      checksum: i.checksum,
      ...(facts.pinned ? { rfp_id: facts.rfp!.rfp_id } : {}),
      format: read.format,
      pricing_left_out: read.pricing,
      ...(i.reader ? { reader: i.reader.reader, ...(i.reader.fallback ? { fallback: i.reader.fallback } : {}), ...(i.reader.ai_run_ids?.length ? { ai_run_ids: i.reader.ai_run_ids } : {}) } : {}),
      ...(i.approved_before_sent ? { approved_before_sent: true } : {}),
      ...(i.read_again ? { read_again: i.read_again } : {}),
      ...(i.via ? { via: i.via } : {}),
    },
  });
  const found = foundLine(read);
  // Zoom-out step 5: a final added from its RFP says what changed in Word, with one Undo for the answers it offered.
  if (facts.pinned && !i.read_again && !i.approved_before_sent) {
    const final = offerFinal(db, { rfp_id: facts.rfp!.rfp_id, bid_key: facts.bid_key, file: i.file_name, actor_id: i.actor_id, via: i.via });
    return { ok: true, message: `${found} ${final.line}`, found, bid_key: facts.bid_key, report, batch_id: final.batch_id };
  }
  // One line: what the reader found, then what the library made of it.
  if (!i.approved_before_sent) return { ok: true, message: `${found} ${proposalLine(facts, report)}`, found, bid_key: facts.bid_key, report };
  // Only this file's pieces: an earlier file sent to the same buyer on the same day keeps its own state.
  const mine = new Set(pieces.map((p) => `${p.question}\u0000${p.answer}`));
  const piece_ids = db
    .select({ id: shipped_answers.shipped_answer_id, question: shipped_answers.question, answer: shipped_answers.answer_text })
    .from(shipped_answers)
    .where(eq(shipped_answers.bid_key, facts.bid_key))
    .all()
    .filter((r) => mine.has(`${r.question}\u0000${r.answer}`))
    .map((r) => r.id);
  const approved = approveSentProposal(db, { bid_key: facts.bid_key, buyer: facts.buyer, sent_on: facts.sent_on, actor_id: i.actor_id, piece_ids, via: i.via ?? "app" });
  const { head, lines } = approvedSentLines(report.pieces, facts.buyer, facts.sent_on, approved);
  return { ok: true, message: head, found, lines, bid_key: facts.bid_key, report, approved };
}

/**
 * D-533: what the reader found and what it left out, so a person who cannot see inside the file can
 * judge the split ("Found 41 questions with answers on 3 sheets. Left out: 2 pricing answers.").
 * Nothing left out says nothing about it.
 */
export function foundLine(read: Pick<ProposalRead, "format" | "pieces" | "left_out" | "pricing">): string {
  const n = read.pieces.length;
  const what = read.pieces.every((p) => p.kind === "question") ? count(n, "question with its answer", "questions with answers") : count(n, "section");
  // A workbook's pieces carry their sheet as the section; a PDF has no styles, so it says how it split.
  const where = read.format === "workbook" ? ` on ${count(new Set(read.pieces.map((p) => p.section)).size, "sheet")}` : read.format === "pdf" ? ", split by their headings" : "";
  const out = [...read.left_out, ...(read.pricing ? [count(read.pricing, "pricing answer")] : [])];
  const head = `Found ${what}${where}.`;
  return out.length ? `${head} Left out: ${out.join("; ")}.` : head;
}

/** What adding it did, after `foundLine` says what was read, in one line a toast or an Ask card can carry. */
export function proposalLine(facts: Pick<ProposalFacts, "buyer">, r: ShippedImportReport): string {
  if (r.added === 0) return `This proposal to ${facts.buyer} was already added. Nothing new was found in it.`;
  const say = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : null);
  const parts = [
    say(r.by_match.same, "repeats a library entry and counts toward its bids sent", "repeat library entries and count toward their bids sent"),
    say(r.by_match.newer, "rewords an entry since it was last updated", "reword entries since they were last updated"),
    say(r.by_match.older, "is an older wording of an entry", "are older wordings of entries"),
    say(r.by_match.new, "is new to the library", "are new to the library"),
  ].filter(Boolean);
  const waits = r.by_match.newer + r.by_match.new ? " New and reworded answers wait in From RFPs for a person to decide." : "";
  return `Of the answers found, ${parts.join(", ")}.${waits}`;
}

export interface AddedProposal {
  file: string;
  sent_on: string;
  /** "Oct 23, 2026": the day as it was given, never moved by a clock. */
  sent_label: string;
  answers: number;
  added_by: string | null;
  added_at: string | null;
}

/**
 * The submitted proposals added from the Library that matched this RFP, newest first. A bid worked
 * outside Signet has no authorization or receipt, so this is what Submit › Checklist shows of what went.
 */
export function addedProposalsFor(db: Db, rfp_id: string): AddedProposal[] {
  const bids = db
    .select({ bid_key: shipped_answers.bid_key, file: shipped_answers.source_file, sent_on: shipped_answers.shipped_on, answers: sql<number>`count(*)` })
    .from(shipped_answers)
    .where(and(eq(shipped_answers.rfp_id, rfp_id), sql`substr(${shipped_answers.bid_key}, 1, ${ADDED_BID_PREFIX.length}) = ${ADDED_BID_PREFIX}`))
    .groupBy(shipped_answers.bid_key, shipped_answers.source_file, shipped_answers.shipped_on)
    .orderBy(desc(shipped_answers.shipped_on))
    .all();
  return bids.map((b) => {
    const event = db
      .select({ actor_id: workflow_events.actor_id, at: workflow_events.event_at })
      .from(workflow_events)
      .where(
        and(
          eq(workflow_events.event_type, "content.shipped_imported"),
          sql`json_extract(${workflow_events.metadata}, '$.bid_key') = ${b.bid_key}`,
          sql`json_extract(${workflow_events.metadata}, '$.file') = ${b.file}`,
        ),
      )
      .orderBy(asc(workflow_events.sequence))
      .get();
    return {
      file: b.file,
      sent_on: b.sent_on,
      sent_label: new Date(`${b.sent_on}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }),
      answers: Number(b.answers),
      added_by: event?.actor_id ?? null,
      added_at: event?.at ?? null,
    };
  });
}
