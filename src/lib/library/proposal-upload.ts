import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { LineOfBusiness } from "@/lib/domain/enums";
import { rfp_opportunities, shipped_answers, workflow_events } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { ZipTooLargeError } from "@/lib/ingest/zip-guard";
import { proposalFormatOf, type ProposalFormatKind } from "@/lib/retrieve/import/proposal-formats";
import { brandOf, type ProposalPiece } from "@/lib/retrieve/import/proposals";
import { dayInZone, teamZone } from "@/lib/time/zone";
import { approvedSentLines, approveSentProposal, approvingOnUploadIsOn, type ApprovedSentReport } from "./approved-sent";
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

/**
 * Bids added from the app are filed under this folder name, which no download has, so the Inbox can
 * offer their new answers without offering every unmatched piece of the past-year import.
 */
export const ADDED_BID_PREFIX = "Added in Signet/";

export const isAddedBid = (bid_key: string): boolean => bid_key.startsWith(ADDED_BID_PREFIX);

/** One bid per buyer and day, so its response and its executive summary count as one bid, and adding a file again finds its pieces. */
export const addedBidKey = (buyer: string, sent_on: string) => `${ADDED_BID_PREFIX}${buyer.trim().replace(/\s+/g, " ")} ${sent_on}`;

/** Pricing stays with the bid and out of the Library and every model's context (standard.md, step 3), so it isn't kept at all. */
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
    const split = await format.split(file);
    const pieces = split.pieces.filter((p) => !PRICING.test(`${p.section} ${p.question}`));
    if (!pieces.length) return { error: format.none };
    return { format: format.kind, pieces, left_out: split.left_out, pricing: split.pieces.length - pieces.length, saved_on: format.savedOn(file) };
  } catch (err) {
    if (err instanceof ZipTooLargeError) return { error: err.message };
    return { error: format.unreadable };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface ProposalFacts {
  buyer: string;
  sent_on: string;
  bid_key: string;
  /** The RFP the CRM or Signet has for this bid, when one is found by buyer and date. */
  rfp: { rfp_id: string; rfp_name: string } | null;
}

/** The buyer and date as they will be kept, and the bid they match, or why they can't be. */
export function proposalFacts(db: Db, input: { buyer: string; sent_on?: string | null }, read: ProposalRead, now: Date = new Date()): ProposalFacts | { error: string } {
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

/** Where an added proposal's file is kept, by its content hash: files are never deleted, and one file is kept once. */
export const PROPOSAL_DIR = path.join("data", "uploads", "proposals");

/** The bid a file with these bytes was already added as, whatever buyer or day it was filed under then. */
function addedBefore(db: Db, checksum: string): { buyer: string; sent_on: string } | null {
  const row = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.shipped_imported"), sql`json_extract(${workflow_events.metadata}, '$.checksum') = ${checksum}`))
    .get();
  const m = row?.metadata as { buyer?: string; sent_on?: string } | undefined;
  return m?.buyer && m.sent_on ? { buyer: m.buyer, sent_on: m.sent_on } : null;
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
}

/**
 * Adds a submitted proposal's pieces. Additive and safe to repeat: a piece is keyed by its bid,
 * question and answer, so adding the same file again finds its pieces and adds nothing.
 */
export async function addSubmittedProposal(
  db: Db,
  input: { file_name: string; buffer: Buffer; buyer: string; sent_on?: string | null; actor_id: string; via?: "ask" | null; storeDir?: string; approved_before_sent?: boolean },
  now: Date = new Date(),
): Promise<ProposalAdded | { ok: false; message: string }> {
  const problem = proposalFileProblem(input.file_name, input.buffer.length);
  if (problem) return { ok: false, message: problem };
  // The approval names the day it went, so it is the person's, never the file's last save.
  if (input.approved_before_sent && !input.sent_on?.trim()) return { ok: false, message: "Give the date it was sent. The approval names that date." };
  // It is a bulk approval, so it follows the bulk switch: off means nothing is added, so the file can come again.
  if (input.approved_before_sent && !approvingOnUploadIsOn()) return { ok: false, message: "Approving many entries at once is off. Add the proposal without the box, then approve each entry on its page." };
  const read = await readSubmittedProposal(input.buffer, input.file_name);
  if ("error" in read) return { ok: false, message: read.error };
  const facts = proposalFacts(db, input, read, now);
  if ("error" in facts) return { ok: false, message: facts.error };
  // The same bytes under another spelling of the buyer, or another day, would count as a second bid.
  const checksum = createHash("sha256").update(input.buffer).digest("hex");
  const before = addedBefore(db, checksum);
  if (before) return { ok: false, message: `This file was already added as the proposal to ${before.buyer}, sent ${before.sent_on}. Nothing was added again.` };
  const dir = input.storeDir ?? path.join(process.cwd(), PROPOSAL_DIR);
  mkdirSync(dir, { recursive: true });
  const kept = path.join(dir, `${checksum}${path.extname(input.file_name).toLowerCase()}`);
  if (!existsSync(kept)) writeFileSync(kept, input.buffer);

  const brand = brandOf(input.file_name);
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
    file: input.file_name,
    ordinal: p.ordinal,
  }));
  const report = importShipped(db, pieces, {
    actor_type: "user",
    actor_id: input.actor_id,
    metadata: {
      bid_key: facts.bid_key,
      buyer: facts.buyer,
      sent_on: facts.sent_on,
      file: input.file_name,
      file_path: path.relative(process.cwd(), kept),
      checksum,
      format: read.format,
      pricing_left_out: read.pricing,
      ...(input.approved_before_sent ? { approved_before_sent: true } : {}),
      ...(input.via ? { via: input.via } : {}),
    },
  });
  const found = foundLine(read);
  // One line: what the reader found, then what the library made of it.
  if (!input.approved_before_sent) return { ok: true, message: `${found} ${proposalLine(facts, report)}`, found, bid_key: facts.bid_key, report };
  // Only this file's pieces: an earlier file sent to the same buyer on the same day keeps its own state.
  const mine = new Set(pieces.map((p) => `${p.question}\u0000${p.answer}`));
  const piece_ids = db
    .select({ id: shipped_answers.shipped_answer_id, question: shipped_answers.question, answer: shipped_answers.answer_text })
    .from(shipped_answers)
    .where(eq(shipped_answers.bid_key, facts.bid_key))
    .all()
    .filter((r) => mine.has(`${r.question}\u0000${r.answer}`))
    .map((r) => r.id);
  const approved = approveSentProposal(db, { bid_key: facts.bid_key, buyer: facts.buyer, sent_on: facts.sent_on, actor_id: input.actor_id, piece_ids, via: input.via ?? "app" });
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
