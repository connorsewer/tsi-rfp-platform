import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { rfp_opportunities } from "@/lib/domain/schema";
import { fromWordLine } from "@/lib/comments/word";
import { count } from "@/lib/format/count";
import type { UploadResult } from "./upload";
import { TOO_DIFFERENT, type ExcelBackResult } from "./excel-back";
import { appWords, readWordExtras } from "./word-extras";
import { proposalWords } from "./proposal/build";
import { wholeDocument } from "@/lib/write/document-link";

/**
 * What an edited Word copy's upload says once it's in, on the page and on Ask's card alike (D-218):
 * how many answers or entries changed, and where the changes wait for a person.
 */

type Uploaded = Extract<UploadResult, { ok: true }>;

export interface CopyOutcome {
  message: string;
  /** Where the proposed changes are reviewed, when the file had any. */
  href?: string;
}

const rfpSummary = (r: Pick<Uploaded, "changed" | "lines_changed" | "unchanged" | "unknown" | "pictures">) =>
  [
    r.changed - r.lines_changed ? `${r.changed - r.lines_changed} ${r.changed - r.lines_changed === 1 ? "answer changed" : "answers changed"}` : "No answer changed",
    // D-277: the summary's and the letter's lines wait on the same page.
    r.lines_changed ? `${count(r.lines_changed, "proposal line")} changed` : null,
    // D-233: a picture that differs from an answer's graphic waits beside the words.
    r.pictures ? `${count(r.pictures, "picture")} to decide` : null,
    r.unchanged ? `${r.unchanged} unchanged` : null,
    r.unknown ? `${r.unknown} not from this RFP, skipped` : null,
  ]
    .filter(Boolean)
    .join(", ");

/** D-236: the boxes whose picture stayed behind in the file, said on the page and on Ask's card alike. */
const leftBehind = (n: number, one: string, many?: string) =>
  n ? `${count(n, one, many)} in the file had a picture the app did not keep. Keep the Word file for ${n === 1 ? "it" : "those"}.` : null;
/** D-460: answers whose box held an EMF or other picture, a Word chart or SmartArt, which an answer cannot show. */
export const cannotShow = (n: number) =>
  n ? (n === 1 ? "1 answer has a picture or chart Signet cannot show. Save it as a PNG and add it with Picture." : `${n} answers have a picture or chart Signet cannot show. Save each one as a PNG and add it with Picture.`) : null;

/** D-653: paragraphs that came in as Body text because their Word style is not one Signet keeps. */
export const notKept = (n: number) =>
  n ? (n === 1 ? "1 paragraph was in a Word style that Signet does not keep. It came in as Body text." : `${n} paragraphs were in a Word style that Signet does not keep. They came in as Body text.`) : null;

/**
 * The words outside the boxes the app wrote itself, for an RFP's copy. D-277: a branded proposal's
 * copy (it carries the proposal's lines) adds the proposal's own cover, letter and pages, so only what
 * a person changed or typed there reads as theirs.
 */
export async function rfpKnownWords(db: Db, rfp: Parameters<typeof appWords>[1], buffer: Buffer): Promise<(text: string) => boolean> {
  const app = appWords(db, rfp);
  const xml = await JSZip.loadAsync(buffer)
    .then((z) => z.file("word/document.xml")?.async("string"))
    .catch(() => undefined);
  if (!xml?.includes('w:val="tsi:p:')) return app;
  const own = await proposalWords(db, rfp.rfp_id).catch(() => null);
  return own ? (text) => app(text) || own(text) : app;
}

/** An RFP's edited working copy: its changes, the words typed outside the boxes, and the comments that came back (D-204). */
export async function rfpCopyOutcome(db: Db, rfp_id: string, buffer: Buffer, result: Uploaded): Promise<CopyOutcome> {
  // Writer view W3: words typed outside the boxes are read on the review page.
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const extras = rfp ? await readWordExtras(buffer, await rfpKnownWords(db, rfp, buffer)).catch(() => null) : null;
  const loose = extras?.loose.length ? `${count(extras.loose.length, "paragraph")} outside the answer boxes to read` : null;
  // D-414: comments on the cover and letter are read on Changes from Word, not on the Document.
  const onLetter = extras?.comments.filter((c) => c.letter).length ?? 0;
  const letter = onLetter ? `${count(onLetter, "comment")} on the cover and letter to read` : null;
  const comments = fromWordLine(result.comments);
  return {
    message: [[rfpSummary(result), loose, letter, comments ? `${comments}; they are on the Document` : null].filter(Boolean).join(". ") + ".", leftBehind(result.pictures_left, "answer"), cannotShow(result.pictures_unshown), notKept(result.restyled)].filter(Boolean).join(" "),
    href: result.changed || result.pictures || loose || letter ? `/rfps/${rfp_id}/export/changes/${result.document_import_id}` : comments ? wholeDocument(rfp_id) : undefined,
  };
}

/** The library's edited copy: its entries' changes, each waiting for a person. */
export function libraryCopyOutcome(r: Uploaded): CopyOutcome {
  const line = [r.changed ? `${r.changed} ${r.changed === 1 ? "entry changed" : "entries changed"}` : "No entry changed", r.unchanged ? `${r.unchanged} unchanged` : null, r.unknown ? `${r.unknown} not recognised, skipped` : null].filter(Boolean).join(", ");
  return { message: [`${line}.`, leftBehind(r.pictures_left, "entry", "entries"), notKept(r.restyled)].filter(Boolean).join(" "), href: r.changed ? `/content/changes/${r.document_import_id}` : undefined };
}

type ExcelBack = Extract<ExcelBackResult, { ok: true }>;

/**
 * D-505. What an Excel working copy's bringing back says, on the page and on Ask's card alike:
 * "41 answers found: 4 changed, 2 not brought back, 35 unchanged. 3 other cells to read."
 * Everything listed and not proposed is read on the same review page as the changes.
 */
export function excelCopyOutcome(rfp_id: string, r: ExcelBack): CopyOutcome {
  const { before, notBack, other } = excelGroups(r.excel);
  const counts = [
    r.changed ? `${r.changed} changed` : before.length ? null : "none changed",
    before.length ? `${before.length} brought back before` : null,
    notBack.length ? `${notBack.length} not brought back` : null,
    r.unchanged ? `${r.unchanged} unchanged` : null,
  ]
    .filter(Boolean)
    .join(", ");
  // D-593: marks changed in the file wait on the same page for a person to use them.
  const marks = r.excel.marks?.length ?? 0;
  const message = [r.excel.too_different ? TOO_DIFFERENT : null, `${count(r.found, "answer")} found: ${counts}.`, marks ? `${count(marks, "mark")} in the file ${marks === 1 ? "differs" : "differ"} from Signet's.` : null, other.length ? `${count(other.length, "other cell")} to read.` : null].filter(Boolean).join(" ");
  return { message, href: r.changed || before.length || notBack.length || other.length || marks ? `/rfps/${rfp_id}/export/changes/${r.document_import_id}` : undefined };
}

/**
 * The three lists an Excel copy's review page shows, counted the same way as the line above them: edits
 * an earlier bring-back already proposed, answers that did not come back (emptied, not words, or their
 * row not found), and the other cells to read (typing outside the answers, a short Yes or No that
 * disagrees, comments).
 */
export function excelGroups(e: ExcelBack["excel"]) {
  const answer = new Set(["cleared", "not_text", "unmatched"]);
  const before = e.items.filter((i) => i.kind === "brought_before");
  const rest = e.items.filter((i) => i.kind !== "brought_before");
  return { before, notBack: rest.filter((i) => answer.has(i.kind)), other: rest.filter((i) => !answer.has(i.kind)) };
}
