import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Entity, LineOfBusiness } from "@/lib/domain/enums";
import { dayInZone, teamZone } from "@/lib/time/zone";
import { checkZip, DOCX_LIMITS } from "@/lib/ingest/zip-guard";
import { bodyChildren, docxLinks, docxNumbering, ListCounter, paragraphText, tableAnswerText, xmlEvents, type BodyChild, type Numbering } from "./library-doc";

/**
 * The library intake gate, step 2 (library-intake/standard.md): a shipped proposal split into
 * pieces. TSI's Word template styles each buyer question `TSIQuestion*`; the answer runs until the next
 * question, a plain numbered item followed by "TSI Response" (D-623), or the next section heading (`Heading1`),
 * less any headings at its end. A file with no question styles is read by its section headings instead,
 * so narrative sections (executive summary, approach) still come through, marked "section".
 * No model calls. A piece is what TSI sent, not Library content: the gate's later steps decide that.
 */

export type ProposalPieceKind = "question" | "section";

export interface ProposalPiece {
  kind: ProposalPieceKind;
  /** The buyer's question as TSI restated it, or the section heading. */
  question: string;
  /** The section the piece sits in ("SECTION 2 – GENERAL INFORMATION"), or "". */
  section: string;
  /** What TSI sent: paragraphs, lists and table rows, as the Library reads answers. */
  answer: string;
  /** Position in the file, from 1, so a reader can find it again. */
  ordinal: number;
}

const QUESTION_STYLE = /^TSIQuestion/;
/** Section breaks. The TSI template's own headings (TSIHeading1..3) sit inside answers. */
const SECTION_STYLE = /^(?:Heading1|TSITableofContentsHeader)$/;
const HEADING_STYLE = /^(?:Heading[1-3]|TSIHeading[1-3])$/;
/** Front matter and contents never carry an answer. */
const SKIP_STYLE = /^(?:TOC\d|TOCHeading|TSICover|TSIHeader|TSIFooter|TSIContact)/;
/** An eyebrow labels front matter, but a writer can put one in an answer too (D-653): it is kept only there. */
const EYEBROW_STYLE = /^(?:TSIEyebrow|DebtNextEyebrow)/;
const CONTENTS_HEADING = /^\s*(?:table of )?contents\s*$/i;

const NUMBERED_ITEM = /^\d+(?:\.\d+)+\.?\s+\S/;
const SUB_PART = /^(?:[a-z]\.\s|[ivx]{1,4}\.\s|\([a-z]{1,4}\)|[a-z]\)|if (?:yes|no)\b|[•▪◦\-–]\s)/i;
const LEAD_IN = /(?::|\bfollowing)\s*$/i;

/** D-644: a line with no answer above it is part of the question when it is "a.", "ii.", "(a)", "If yes", a bullet, or under a lead-in. */
function partOf(question: string, next: string): boolean {
  return SUB_PART.test(next) || LEAD_IN.test(question.split("\n")[0].trim());
}
const TSI_RESPONSE = /^TSI(?:'s)? Response\b/i;

interface Line {
  text: string;
  heading: boolean;
}

function split(question: string, lines: readonly Line[]): Array<{ question: string; lines: Line[] }> {
  const out: Array<{ question: string; lines: Line[] }> = [{ question, lines: [] }];
  lines.forEach((line, i) => {
    const next = lines[i + 1];
    if (!line.heading && NUMBERED_ITEM.test(line.text) && next && TSI_RESPONSE.test(next.text)) out.push({ question: line.text, lines: [] });
    else out[out.length - 1].lines.push(line);
  });
  for (const o of out) while (o.lines.length && o.lines[o.lines.length - 1].heading) o.lines.pop();
  return out;
}

/** Pieces from a body-child stream. `byQuestion` false reads sections instead of questions. */
async function* proposalPieces(children: AsyncIterable<BodyChild>, byQuestion: boolean): AsyncGenerator<ProposalPiece> {
  let section = "";
  let open: { question: string; section: string; lines: Line[]; images: string[] } | null = null;
  let ordinal = 0;
  const flush = (): ProposalPiece[] => {
    if (!open) return [];
    const opened: ProposalPieceKind = byQuestion ? "question" : "section";
    const at = open.section;
    const pieces = split(open.question, open.lines)
      .map((o, i) => ({ kind: i === 0 ? opened : ("question" as const), question: o.question, answer: o.lines.map((l) => (l.heading ? `\n${l.text}` : l.text)).join("\n").trim() }))
      .filter((o) => o.answer)
      .map((o) => ({ kind: o.kind, question: o.question, section: at, answer: o.answer, ordinal: ++ordinal }));
    open = null;
    return pieces;
  };

  for await (const child of children) {
    if (child.kind === "tbl") {
      if (open) open.lines.push({ text: tableAnswerText(child, open.images), heading: false });
      continue;
    }
    const text = child.text.trim();
    if (SKIP_STYLE.test(child.style) || (EYEBROW_STYLE.test(child.style) && !(byQuestion && open))) continue;
    if (SECTION_STYLE.test(child.style) || (!byQuestion && HEADING_STYLE.test(child.style))) {
      if (!text) continue;
      yield* flush();
      if (SECTION_STYLE.test(child.style)) section = CONTENTS_HEADING.test(text) ? "" : text;
      if (!byQuestion && !CONTENTS_HEADING.test(text)) open = { question: text, section, lines: [], images: [] };
      continue;
    }
    if (byQuestion && QUESTION_STYLE.test(child.style)) {
      if (!text) continue;
      if (open && !open.lines.length && partOf(open.question, text)) {
        open.question = `${open.question}\n${text}`;
        continue;
      }
      yield* flush();
      open = { question: text, section, lines: [], images: [] };
      continue;
    }
    if (!open) continue;
    const line = paragraphText(child, open.images);
    if (line) open.lines.push({ text: line, heading: HEADING_STYLE.test(child.style) });
  }
  yield* flush();
}

/** Whether a document.xml uses the template's question styles at all. */
function hasQuestionStyles(documentXml: string): boolean {
  return /<w:pStyle w:val="TSIQuestion/.test(documentXml);
}

/** Pieces from a raw `word/document.xml`, with the file's list definitions and link targets when given. */
export async function parseProposalXml(xml: string, numbering?: Numbering, links?: ReadonlyMap<string, string>): Promise<ProposalPiece[]> {
  async function* one() {
    yield xml;
  }
  const lists = numbering ? new ListCounter(numbering) : undefined;
  const out: ProposalPiece[] = [];
  for await (const piece of proposalPieces(bodyChildren(xmlEvents(one()), lists, links), hasQuestionStyles(xml))) out.push(piece);
  return out;
}

export async function readProposalDoc(docxPath: string): Promise<ProposalPiece[]> {
  checkZip(docxPath, DOCX_LIMITS, "This Word file");
  const r = spawnSync("unzip", ["-p", docxPath, "word/document.xml"], { encoding: "utf8", maxBuffer: 400 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`Could not read ${docxPath}: ${(r.stderr || "").trim().slice(0, 300) || "no detail"}`);
  return parseProposalXml(r.stdout, docxNumbering(docxPath), docxLinks(docxPath));
}

/** When the file was last saved, from its own properties (YYYY-MM-DD), or null. */
export function docxSavedOn(docxPath: string): string | null {
  const r = spawnSync("unzip", ["-p", docxPath, "docProps/core.xml"], { encoding: "utf8" });
  const stamp = /<dcterms:modified[^>]*>([^<]+)</.exec(r.stdout ?? "")?.[1];
  return stamp ? savedDay(stamp) : null;
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * The day a file was saved, on the team's clock (D-164), from the moment it records ("2026-10-20T01:20:00Z" is
 * the 19th in Central). A moment with no offset is UTC, as Word and Excel write it; a date with no time is
 * taken as written. A day that is not on the calendar ("2026-02-31") is no day.
 */
export function savedDay(stamp: string, zone: string = teamZone()): string | null {
  const m = STAMP.exec(stamp.trim());
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  const noon = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(noon.getTime()) || noon.toISOString().slice(0, 10) !== day) return null;
  if (m[4] === undefined) return day;
  const offset = !m[7] || m[7] === "Z" ? "Z" : `${m[7].slice(0, 3)}:${m[7].slice(-2)}`;
  const at = new Date(`${day}T${m[4]}:${m[5]}:${m[6] ?? "00"}${offset}`);
  return Number.isNaN(at.getTime()) ? null : dayInZone(at, zone);
}

export interface ProposalBid {
  /** The folder the bid's files sit in, relative to the download: "Healthcare 1/Denver Health". */
  bid_key: string;
  buyer: string;
  /** The download's top folder: "Healthcare 1", "Government", "TSI Canada". */
  sector: string;
  entity: Entity;
  /** Only when the folder or file says so; otherwise null rather than a guess. */
  line_of_business: LineOfBusiness | null;
}

/** Folders that sit inside a bid rather than name one. */
const INNER_FOLDER = /^(?:final|z - raw files|raw files?|redacted|unredacted|printer|files to printer|final for portal|folder|original.*|usb)$/i;

/**
 * The bid a file belongs to, from its path inside the download. The download is laid out
 * `<Sector>/<Buyer>/Final/<file>`, and TSI Canada one level deeper (`TSI Canada/<Sector>/<Buyer>/...`).
 * The brand comes from the file name, since VetVantage, UAS and DebtNext responses sit in the same folders.
 */
export function bidOf(relPath: string): ProposalBid {
  const parts = relPath.split(/[\\/]/).filter(Boolean);
  const file = parts.pop() ?? "";
  // A zip of "Healthcare 1" unpacks to "Healthcare 1/Healthcare 1/..."
  if (parts.length > 1 && parts[0] === parts[1]) parts.shift();
  const sector = parts[0] ?? "";
  const canada = /^tsi canada$/i.test(sector);
  const folders = parts.slice(canada ? 2 : 1).filter((p) => !INNER_FOLDER.test(p) && !/raw/i.test(p));
  const buyer = folders[0] ?? (canada ? (parts[1] ?? sector) : sector);
  const bid_key = [...parts.slice(0, canada ? 2 : 1), buyer].join("/");
  return { bid_key, buyer, sector, ...brandOf(`${file} ${relPath}`, sector) };
}

/**
 * The brand a response is for, from its file name (and the download's top folder, when there is one),
 * and the line of business that brand or folder settles. Otherwise null rather than a guess.
 */
export function brandOf(name: string, sector = ""): { entity: Entity; line_of_business: LineOfBusiness | null } {
  const entity: Entity = /vetvantage/i.test(name) ? "VETVANTAGE" : /\bUAS\b/.test(name) || /^uas$/i.test(sector) ? "UAS" : /debtnext/i.test(name) ? "DEBTNEXT" : /^tsi canada$/i.test(sector) ? "TSI_CANADA" : "TSI";
  const line_of_business: LineOfBusiness | null =
    entity === "VETVANTAGE" ? "VETVANTAGE" : entity === "DEBTNEXT" ? "DEBTNEXT" : entity === "TSI_CANADA" ? "TSI_CANADA" : entity === "UAS" ? "LOAN_SERVICING" : /^healthcare/i.test(sector) ? "HCRCM" : null;
  return { entity, line_of_business };
}

/** A file that is TSI's own response, by its name. Pricing, forms and the buyer's documents are not. */
export function isResponseFile(file: string): boolean {
  const n = path.basename(file).toLowerCase();
  if (n.startsWith("~$")) return false;
  if (/pric|cost|fee schedule|rate sheet|bid form|bid sheet/.test(n)) return false;
  return /(tsi|uas|vetvantage|transworld|debtnext).*(response|offer|proposal)|response to|technical (offer|proposal|capability)|questionnaire|response template|vendor response|executive summary/.test(n);
}

export interface FolderPiece extends ProposalPiece {
  bid_key: string;
  buyer: string;
  sector: string;
  entity: Entity;
  line_of_business: LineOfBusiness | null;
  /** The bid's date: the latest save among its Word responses (inferred, not a confirmed submission date). */
  shipped_on: string;
  /** Path inside the download. */
  file: string;
}

export interface FolderReport {
  word_responses: number;
  exact_duplicates: number;
  bids: number;
  older_versions_dropped: number;
  undated_bids: string[];
  unreadable: string[];
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "__MACOSX" || name.startsWith(".")) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const questionKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Every piece of every Word response in a download. When a bid has several versions of one
 * response (V1, Final, "compressed"), each question keeps the answer from the file saved last.
 */
export async function readProposalFolder(root: string, onFile?: (rel: string) => void): Promise<{ pieces: FolderPiece[]; report: FolderReport }> {
  const files = walk(root).filter((f) => /\.docx$/i.test(f) && isResponseFile(f));
  const seen = new Set<string>();
  const report: FolderReport = { word_responses: files.length, exact_duplicates: 0, bids: 0, older_versions_dropped: 0, undated_bids: [], unreadable: [] };
  const byBid = new Map<string, Array<FolderPiece & { saved: string }>>();
  const bidDate = new Map<string, string>();
  for (const f of files) {
    const hash = createHash("sha1").update(readFileSync(f)).digest("hex");
    if (seen.has(hash)) {
      report.exact_duplicates++;
      continue;
    }
    seen.add(hash);
    const rel = path.relative(root, f);
    onFile?.(rel);
    const bid = bidOf(rel);
    const saved = docxSavedOn(f) ?? "";
    if (saved > (bidDate.get(bid.bid_key) ?? "")) bidDate.set(bid.bid_key, saved);
    let pieces: ProposalPiece[];
    try {
      pieces = await readProposalDoc(f);
    } catch (e) {
      report.unreadable.push(`${rel}: ${(e as Error).message.slice(0, 120)}`);
      continue;
    }
    const rows = byBid.get(bid.bid_key) ?? [];
    for (const p of pieces) rows.push({ ...p, ...bid, shipped_on: "", file: rel, saved });
    byBid.set(bid.bid_key, rows);
  }
  const pieces: FolderPiece[] = [];
  for (const [bid_key, rows] of byBid) {
    const shipped_on = bidDate.get(bid_key) ?? "";
    if (!shipped_on) report.undated_bids.push(bid_key);
    const best = new Map<string, FolderPiece & { saved: string }>();
    for (const r of rows) {
      const k = `${r.kind}|${questionKey(r.question)}`;
      const prev = best.get(k);
      if (prev) report.older_versions_dropped++;
      if (!prev || r.saved > prev.saved) best.set(k, r);
    }
    for (const { saved: _saved, ...r } of best.values()) pieces.push({ ...r, shipped_on });
  }
  report.bids = byBid.size;
  return { pieces, report };
}
