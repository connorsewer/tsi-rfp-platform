import JSZip from "jszip";
import { headingStyle, leadStyle, parseBlocks, parseInline, type ListBlock, type TableBlock } from "@/lib/text/rich";
import { rowSlots } from "@/lib/text/table-spans";
import { PLACEHOLDER, formatFieldTag } from "../word-tags";
import { figureAlt, shownSize, type FigureFile } from "@/lib/exhibits/figure-files";
import {
  blanked,
  esc,
  hasField,
  hasSectionBreak,
  joinBody,
  protoFrom,
  protoParagraph,
  replaceInParagraph,
  restyled,
  styleProto,
  splitBody,
  styleOf,
  textOf,
  withStyle,
  xmlChars,
  type Block,
  type Proto,
  type Run,
} from "./ooxml";
import type { PrintedMatrixRow } from "../matrix";
import { asClause } from "./clause";
import { continuesLetter, opensLetter } from "./letter";
import { TEMPLATES, type Cover, type Lockup, type TemplateId } from "./templates";
import { CLIENT_TOKEN, WORD_FIELD_LABEL, wordsHash, type WordField } from "./word-fields";

/**
 * D-177. Fills one of Nikki's proposal templates with an RFP's response. Pure: template bytes and
 * the words in, a .docx out. What it does, part by part:
 *
 * - Cover: keeps the cover she picked (the light editorial one unless told otherwise) and drops
 *   the other; on the TSI template the light cover's logo can be a sub-brand lockup.
 * - Every [bracketed] placeholder it has a value for is filled, in the body and in the headers;
 *   one it has no value for is left exactly as written and reported back, so nothing is guessed.
 * - Letter: the template's own signer, or another for the same brand (name and title lines).
 * - Table of contents: the field is kept and marked to rebuild when Word opens the file.
 * - Executive summary: the summary and lead sentence, when written; the page goes when a person said no (D-265).
 * - Proposal response: in place of the template's "Proposal response" heading, which goes (D-265), the
 *   RFP's headings at their own levels (its Heading 1 is Word's Heading 1), starting a page,
 *   each with the RFP's number; each question in TSI Question (TSI Question Bullet where the RFP
 *   bulleted it), each answer in TSI Body Text and the TSI bullet styles, inside
 *   a tagged control so an edited copy can come back (word-tags.ts).
 * - Appendices: one per exhibit, or the section left out when there are none.
 * - The grey instruction lines go once their part is filled; proof points and the closing page stay.
 * - D-277: with `rfp_id`, the lines a person writes (the summary, its lead sentence, the letter's
 *   "Dear …" and clauses, the closing page's) each sit in a tagged control too (word-fields.ts).
 */

export interface ProposalFields {
  response_title: string;
  client: string;
  rfp_number: string;
  rfp_title: string;
  /** As it should read: "October 19, 2026". */
  submitted_on: string;
  buyer_name: string;
  buyer_title: string;
  buyer_org: string;
  buyer_address: string;
  buyer_city: string;
  /** What follows "Dear": "Ms. Rivera". */
  salutation: string;
  /** Finishes "The pages that follow lay out how TSI will …". */
  outcome: string;
  /** Finishes "[Client] is working to …". */
  goal: string;
  /**
   * D-414. The letter's body, in paragraphs: it takes the place of the template's two opening
   * paragraphs, and with it `outcome` and `goal`. Blank keeps those paragraphs and their clauses.
   */
  letter_body: string;
  contact_name: string;
  contact_title: string;
  contact_email: string;
  contact_phone: string;
  lead: string;
  /** The executive summary, in the app's light marks (rich.ts). */
  summary: string;
  closing_line: string;
  closing_headline: string;
  signer_name: string;
  signer_title: string;
}

export type BodyItem =
  /**
   * Word's Heading 1 for the RFP's level 1, and so on down (Nikki, 2026-10-16). The text has the RFP's number.
   * D-261: `inside`, the TSI Heading level of a heading that prints inside the response only.
   */
  | { kind: "heading"; level: number; text: string; inside?: number; id?: string }
  | { kind: "lead_in"; label: string | null; text: string }
  /**
   * `bullet`: the RFP set the question as a bulleted item; it takes TSI Question Bullet. `answer_only`: a writer left the question's words out (D-342), so only its answer prints.
   * `joined`: a person joined rows into this one (D-452), so each line of its words prints as its own paragraph.
   */
  | { kind: "question"; label: string | null; text: string; bullet?: boolean; joined?: boolean; answer_only?: boolean; answer: { tag: string; alias: string; text: string }; id?: string }
  /** D-426: a question a person sent to the buyer's form: its line as a question's, then `line` in body text where the answer would be. No answer box. */
  | { kind: "form"; label: string | null; text: string; line: string; bullet?: boolean; joined?: boolean; answer_only?: boolean; id?: string }
  /** D-298: the compliance matrix, a heading at `level` and its table, where the team placed it. */
  | { kind: "matrix"; level: number; rows: PrintedMatrixRow[] };

/** D-419: one appendix as the proposal lists it. `separate`: the line under it for a separate file; null when it is inside the Word file. */
export interface ProposalAppendix {
  title: string;
  separate: string | null;
}

/** "In this document, after this list": an appendix inside the Word file, on its own page. */
export const INSIDE_LINE = "In this document, after this list.";

export interface ProposalInput {
  template: TemplateId;
  cover: Cover;
  lockup: Lockup;
  lockupPng?: Buffer;
  fields: ProposalFields;
  body: BodyItem[];
  /**
   * The appendices in order (D-419). A plain name is one inside the Word file, lettered A, B, … as before.
   * An item carries its own title; a `separate` line says where its file went, and an item without one
   * gets its own page after the list.
   */
  appendices: Array<string | ProposalAppendix>;
  /** D-233: the pictures the answers show, by exhibit id; each goes in where its line stands. */
  figures?: ReadonlyMap<string, FigureFile>;
  /** D-225. A file taken before the proposal opens: this note leads the response, and every running header reads DRAFT. */
  draft?: string;
  /**
   * The client after its first mention, as people there say it ("FAU College of Medicine"): the cover
   * and the letter name the client in full, the running headers, the summary and the answers'
   * [ClientName] use this. Blank keeps the full name everywhere.
   */
  client_short?: string;
  /** D-241. The RFP's type (RFP Type, enums.ts): the cover and headers say "RFQ No." for an RFQ. */
  rfx_type?: string | null;
  /** D-265. A person said this proposal has no executive summary: its page, proof points and all, is left out. */
  no_summary?: boolean;
  /** D-277. The RFP the file is for: set, each line a person writes goes in a tagged control, so an edited copy can bring it back. */
  rfp_id?: string;
}

export interface ProposalResult {
  buffer: Buffer;
  /** Placeholders still in the document, outside the answers, in the order they appear. */
  unfilled: string[];
}

const STYLE = {
  question: "TSIQuestionwithoutNumber",
  questionBullet: "TSIQuestionBullet",
  body: "TSIBodyText",
  bullet: ["TSIBulletList1", "TSIBulletList2"],
  finalBullet: ["TSIBulletList1-FinalBullet", "TSIBulletList2-FinalBullet"],
  instruction: "TSIInstruction",
} as const;

const SEP: Array<[string, string]> = [
  ["[email] | [phone]", " | "],
  ["[email] · [phone]", " · "],
  ["[email | phone]", " | "],
  ["[email]  ·  [phone]", "  ·  "],
];

/** The optional lines dropped, not left as brackets, when nobody gave them: the buyer's To block, and TSI's phone, optional (D-263). */
const OPTIONAL_LINES: Record<string, keyof ProposalFields> = {
  "[Contact name]": "buyer_name",
  "[Title]": "buyer_title",
  "[Address]": "buyer_address",
  "[City, State ZIP]": "buyer_city",
  "[phone]": "contact_phone",
};

const joined = (parts: string[], sep: string) => parts.map((p) => p.trim()).filter(Boolean).join(sep);
const letter = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : `${String.fromCharCode(64 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);

/**
 * The placeholder fills, longest and most specific first. A blank value leaves the placeholder.
 * D-277: the third item names a line a person writes, which can go in a tagged control.
 */
function fills(f: ProposalFields): Array<[string | RegExp, string, WordField?]> {
  // With no TSI contact both of its lines keep one bracket that names them, so the buyer's own
  // "[Contact name]" and "[Title]" fills below never put the buyer on TSI's lines.
  const contact = f.contact_name.trim() ? joined([f.contact_name, f.contact_title], ", ") : "[Authorized contact name]";
  return [
    ["[Authorized contact name], [Title]", contact],
    ["[Contact name], [Title]", contact],
    ...SEP.map(([k, sep]): [string, string] => [k, joined([f.contact_email, f.contact_phone], sep)]),
    ["[email]", f.contact_email],
    ["[phone]", f.contact_phone],
    ["[Response title]", f.response_title],
    ["[Client / prospect name]", f.client],
    ["[RFP / solicitation title]", f.rfp_title],
    ["[RFP title]", f.rfp_title],
    ["[Client name]", f.client],
    ["[00000]", f.rfp_number],
    ["[Month DD, YYYY]", f.submitted_on],
    ["[Contact name]", f.buyer_name],
    ["[Title]", f.buyer_title],
    ["[Organization name]", f.buyer_org],
    ["[Address]", f.buyer_address],
    ["[City, State ZIP]", f.buyer_city],
    ["[Mr./Ms. Last name]", f.salutation, "salutation"],
    [/\[state the core outcome[^\]]*\]/, asClause(f.outcome), "outcome"],
    [/\[reference the client[^\]]*\]/, asClause(f.goal), "goal"],
    [/\[One or two sentences[^\]]*\]/, f.lead, "lead"],
    [/\[One closing line[^\]]*\]/, f.closing_line, "closing_line"],
    ["[Closing headline]", f.closing_headline, "closing_headline"],
  ];
}

/** D-241. What the template's "RFP No." says for the RFP's type: "RFQ No.", "ITB No."; "Solicitation No." for a type with no short form. */
export function solicitationWord(rfx: string | null | undefined): string {
  if (!rfx || rfx === "rfp") return "RFP";
  return ["rfi", "rfq", "ifb", "itb", "itn"].includes(rfx) ? rfx.toUpperCase() : "Solicitation";
}

/** D-277. The body's lines a person writes, each put in a tagged control the first time the body prints it. */
interface Tagging {
  rfp_id: string;
  used: Set<WordField>;
  slots: Slot[];
  ids: WordIds;
}

/** Word reads these ids as signed 32-bit numbers. */
const WORD_ID_MAX = 2_147_483_647;

/** A count that passes over every id already used in its space: the template's own and those other counts in the space gave. */
class IdCount {
  constructor(
    private next: number,
    private readonly used: Set<number>,
  ) {}
  take(): number {
    while (this.used.has(this.next)) this.next++;
    if (this.next > WORD_ID_MAX) throw new Error("This template holds too many ids for Word to number another.");
    this.used.add(this.next);
    return this.next++;
  }
}

/**
 * Word's ids for one document: content controls share one space and bookmarks have their own. Each fill
 * makes its own, so two exports at once never share a count and one input always numbers the same,
 * and each count passes over every id the template already uses, so Word never sees one twice.
 */
class WordIds {
  /** The summary, the letter and the cover's lines a person writes. */
  readonly field: IdCount;
  /** Each answer's control. */
  readonly control: IdCount;
  readonly bookmark: IdCount;
  constructor(taken: ReadonlySet<number> = new Set()) {
    // Fields and answers are both content controls: one space, so neither count can reach into the other's.
    const controls = new Set(taken);
    this.field = new IdCount(6100, controls);
    this.control = new IdCount(7100, controls);
    this.bookmark = new IdCount(9100, new Set(taken));
  }
}

/** Every number the pattern's first group matches across the parts. */
function idsIn(parts: string[], pattern: RegExp): Set<number> {
  const found = new Set<number>();
  for (const xml of parts) for (const m of xml.matchAll(pattern)) found.add(Number(m[1]));
  return found;
}

/** A tagged line waiting in a paragraph's words for its control: its tag, name and words, and whether they are the template's own placeholder. */
interface Slot {
  tag: string;
  alias: string;
  text: string;
  showing: boolean;
}

/** Marks a slot inside a run's words until `inlineControls` puts the control there. */
const SLOT = /\uE000(\d+)\uE001/;

function fillParagraph(xml: string, f: ProposalFields, word = "RFP", tagging?: Tagging): string {
  // No RFP number: "RFP No. [00000] | " (or " · ") goes from the running header rather than reading "RFP No. [00000]".
  if (!f.rfp_number.trim()) xml = replaceInParagraph(xml, /RFP No\. \[00000\]\s*[|·]\s*/, () => "");
  let slotted = false;
  for (const [find, value, field] of fills(f)) {
    if (field && tagging && !tagging.used.has(field)) {
      // A blank line keeps the template's placeholder, inside the control, for a person to type over.
      xml = replaceInParagraph(xml, find, (matched) => {
        if (tagging.used.has(field)) return value.trim() ? xmlChars(value.trim()) : matched;
        tagging.used.add(field);
        slotted = true;
        const text = value.trim() ? xmlChars(value.trim()) : matched;
        tagging.slots.push({ tag: formatFieldTag({ rfp_id: tagging.rfp_id, field, hash: wordsHash(value.trim() ? value.trim() : "") }), alias: WORD_FIELD_LABEL[field], text, showing: !value.trim() });
        return `\uE000${tagging.slots.length - 1}\uE001`;
      });
      continue;
    }
    if (!value.trim()) continue;
    xml = replaceInParagraph(xml, find, () => xmlChars(value.trim()));
  }
  if (slotted && tagging) xml = inlineControls(xml, tagging.slots, tagging.ids);
  // D-263: no named person, so the To line goes; on the TSI letter it shares a line with the date.
  if (!f.buyer_name.trim()) xml = replaceInParagraph(xml, "[Contact name]", () => "");
  if (word !== "RFP") xml = replaceInParagraph(xml, /RFP No\./, () => xmlChars(`${word} No.`));
  return xml;
}

/** D-277. A tagged line's control, as its run: the run's look kept on its words. */
function inlineControl(slot: Slot, rPr: string, ids: WordIds): string {
  const pr = `<w:alias w:val="${esc(slot.alias)}"/><w:tag w:val="${esc(slot.tag)}"/><w:id w:val="${ids.field.take()}"/><w:lock w:val="sdtLocked"/>${slot.showing ? "<w:showingPlcHdr/>" : ""}`;
  return `<w:sdt><w:sdtPr>${pr}</w:sdtPr><w:sdtContent><w:r>${rPr}<w:t xml:space="preserve">${esc(slot.text)}</w:t></w:r></w:sdtContent></w:sdt>`;
}

/** D-277. Each slot's run split in three: the words before it, its control, the words after it. */
function inlineControls(xml: string, slots: Slot[], ids: WordIds): string {
  const split = (run: string): string => {
    const at = SLOT.exec(run);
    if (!at) return run;
    const open = /^<w:r\b[^>]*>/.exec(run)?.[0] ?? "<w:r>";
    const inner = run.slice(open.length, run.length - "</w:r>".length);
    const rPr = /^<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>/.exec(inner)?.[0] ?? "";
    const rest = inner.slice(rPr.length);
    const t = [...rest.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].find((m) => SLOT.test(m[1]));
    if (!t) return run;
    const tAt = t.index ?? 0;
    const pre = rest.slice(0, tAt);
    const post = rest.slice(tAt + t[0].length);
    const m = SLOT.exec(t[1])!;
    const before = t[1].slice(0, m.index);
    const after = t[1].slice(m.index + m[0].length);
    const head = pre || before ? `${open}${rPr}${pre}${before ? `<w:t xml:space="preserve">${before}</w:t>` : ""}</w:r>` : "";
    const tail = after || post ? split(`${open}${rPr}${after ? `<w:t xml:space="preserve">${after}</w:t>` : ""}${post}</w:r>`) : "";
    return head + inlineControl(slots[Number(m[1])], rPr, ids) + tail;
  };
  return xml.replace(/<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g, split);
}

/** D-277. The summary in its tagged control: its paragraphs, or the template's guidance in grey to type over. */
function summaryControl(rfp_id: string, summary: string, guidance: string, protos: Protos, ids: WordIds): Block {
  const pr = `<w:alias w:val="${esc(WORD_FIELD_LABEL.summary)}"/><w:tag w:val="${esc(formatFieldTag({ rfp_id, field: "summary", hash: wordsHash(summary) }))}"/><w:id w:val="${ids.field.take()}"/><w:lock w:val="sdtLocked"/>`;
  if (!summary) {
    const grey = protoParagraph({ ...protos.body, rPr: '<w:rPr><w:color w:val="8A94A3"/></w:rPr>' }, [{ text: xmlChars(guidance) }]);
    return { kind: "sdt", xml: `<w:sdt><w:sdtPr>${pr}<w:showingPlcHdr/></w:sdtPr><w:sdtContent>${grey}</w:sdtContent></w:sdt>` };
  }
  return { kind: "sdt", xml: `<w:sdt><w:sdtPr>${pr}</w:sdtPr><w:sdtContent>${answerParagraphs(summary, protos).join("")}</w:sdtContent></w:sdt>` };
}

/** D-414. The letter's body in its tagged control, one TSI Body Text paragraph per paragraph. */
function letterControl(rfp_id: string | undefined, body: string, protos: Protos, ids: WordIds): Block[] {
  const paras = answerParagraphs(body, protos);
  if (!rfp_id) return paras.map((xml): Block => ({ kind: xml.startsWith("<w:tbl>") ? "tbl" : "p", xml }));
  const pr = `<w:alias w:val="${esc(WORD_FIELD_LABEL.letter_body)}"/><w:tag w:val="${esc(formatFieldTag({ rfp_id, field: "letter_body", hash: wordsHash(body) }))}"/><w:id w:val="${ids.field.take()}"/><w:lock w:val="sdtLocked"/>`;
  return [{ kind: "sdt", xml: `<w:sdt><w:sdtPr>${pr}</w:sdtPr><w:sdtContent>${paras.join("")}</w:sdtContent></w:sdt>` }];
}

/** A line's runs. D-280: never a line break (w:br); a line of its own is a paragraph of its own. */
function runsOf(text: string): Run[] {
  const spans = parseInline(text.replace(/\n/g, " "));
  return (spans.length ? spans : [{ text: "" }]).map((s) => ({ text: s.text, bold: s.bold, italic: s.italic }));
}

/** D-278: a table cell's runs. A line break inside a cell (stored "<br>") stays a w:br, as agreed for D-280. */
function cellRuns(text: string): Run[] {
  return text.split("\n").flatMap((line, i) => {
    const runs = runsOf(line);
    if (i > 0) runs[0] = { ...runs[0], br: true };
    return runs;
  });
}

interface Line {
  depth: number;
  ordered: boolean;
  n: number;
  text: string;
}

function listLines(list: ListBlock, depth: number, out: Line[] = []): Line[] {
  list.items.forEach((item, i) => {
    out.push({ depth, ordered: list.ordered, n: list.start + i, text: item.text });
    for (const child of item.children) listLines(child, depth + 1, out);
  });
  return out;
}

/** The looks a filled response needs, each taken from the template's own sample paragraph. */
export interface Protos {
  question: Proto;
  /** A question the RFP bulleted: TSI Question Bullet when the template has it, else the question's look. */
  questionBullet: Proto;
  body: Proto;
  bullet: [Proto, Proto];
  finalBullet: [Proto, Proto];
  appendixHeading: Proto;
  appendixBody: Proto;
}

const DEFAULT_PROTOS: Protos = {
  question: styleProto(STYLE.question),
  questionBullet: styleProto(STYLE.questionBullet),
  body: styleProto(STYLE.body),
  bullet: [styleProto(STYLE.bullet[0]), styleProto(STYLE.bullet[1])],
  finalBullet: [styleProto(STYLE.finalBullet[0]), styleProto(STYLE.finalBullet[1])],
  appendixHeading: styleProto("Heading2"),
  appendixBody: styleProto(STYLE.body),
};

/** The second-level list style for a first-level one, when the template has it. */
const LEVEL_TWO: Record<string, string> = { TSIBulletList1: "TSIBulletList2", "TSIBulletList1-FinalBullet": "TSIBulletList2-FinalBullet", ListBullet: "ListBullet2" };

/**
 * Reads the template's samples: "[Paste the RFP question here…]", "[Answer in
 * plain…]", the "[Supporting point…]" bullets (the last one's style is the list's final line when it
 * differs) and "Appendix A: [Name]". A sample a template lacks falls back to the TSI style.
 */
function protosOf(blocks: Block[], styles: string): Protos {
  const paras = blocks.filter((b) => b.kind === "p");
  const find = (test: (t: string) => boolean) => paras.find((b) => test(textOf(b.xml)));
  const proto = (test: (t: string) => boolean, fallback: Proto) => {
    const b = find(test);
    return b ? protoFrom(b.xml) : fallback;
  };
  const has = (style: string) => styles.includes(`w:styleId="${style}"`);
  const bulletParas = paras.filter((b) => textOf(b.xml).includes("[Supporting point"));
  const bullet = bulletParas.length ? protoFrom(bulletParas[0].xml) : DEFAULT_PROTOS.bullet[0];
  const lastBullet = bulletParas.length ? protoFrom(bulletParas[bulletParas.length - 1].xml) : DEFAULT_PROTOS.finalBullet[0];
  const styleIn = (p: Proto) => /<w:pStyle w:val="([^"]+)"/.exec(p.pPr)?.[1] ?? "";
  const second = (p: Proto) => {
    const two = LEVEL_TWO[styleIn(p)];
    return two && has(two) ? restyled(p, two) : p;
  };
  const question = proto((t) => t.includes("Paste the RFP question here"), DEFAULT_PROTOS.question);
  return {
    question,
    questionBullet: has(STYLE.questionBullet) ? styleProto(STYLE.questionBullet) : question,
    body: proto((t) => t.startsWith("[Answer in plain"), DEFAULT_PROTOS.body),
    bullet: [bullet, second(bullet)],
    finalBullet: [lastBullet, second(lastBullet)],
    appendixHeading: proto((t) => /^Appendix A:/.test(t), DEFAULT_PROTOS.appendixHeading),
    appendixBody: proto((t) => t.startsWith("[Appendix content"), DEFAULT_PROTOS.appendixBody),
  };
}

/**
 * D-244, Nikki (2026-10-16): Heading 4 is Poppins 11 pt bold, in the headings' navy. The
 * templates had left Heading 4 as a small Times New Roman and Heading 5 as Word's theme default;
 * Heading 5 follows a step down, Poppins 10 pt bold. Only those two styles' run looks change.
 */
const HEADING_LOOKS: Record<string, string> = {
  Heading4: '<w:rPr><w:rFonts w:ascii="Poppins" w:eastAsiaTheme="majorEastAsia" w:hAnsi="Poppins" w:cstheme="majorBidi"/><w:b/><w:color w:val="001E41"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>',
  Heading5: '<w:rPr><w:rFonts w:ascii="Poppins" w:eastAsiaTheme="majorEastAsia" w:hAnsi="Poppins" w:cstheme="majorBidi"/><w:b/><w:color w:val="001E41"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>',
};

export function withHeadingLooks(styles: string): string {
  return styles.replace(/<w:style\b[^>]*w:styleId="(Heading[45])"[^>]*>[\s\S]*?<\/w:style>/g, (style, id: string) => {
    const look = HEADING_LOOKS[id];
    return /<w:rPr>[\s\S]*?<\/w:rPr>/.test(style) ? style.replace(/<w:rPr>[\s\S]*?<\/w:rPr>/, look) : style.replace("</w:style>", `${look}</w:style>`);
  });
}

/** Pixels to the EMUs Word sizes a picture in, at 96 pixels an inch. */
const EMU = 9525;

/**
 * D-233. The answers' graphics as the document's own pictures: each picture used gets one media part
 * and one relationship, and each spot it stands is an inline drawing whose alt text names the exhibit,
 * so a copy that comes back is matched to its graphic again. A graphic not on the RFP isn't written.
 */
export class FigureParts {
  readonly used = new Map<string, { rId: string; f: FigureFile }>();
  /** Each picture's drawing id: above the template's own when there is room, never one it already uses. */
  private readonly docPr: IdCount;
  constructor(
    private readonly files: ReadonlyMap<string, FigureFile> = new Map(),
    drawingIds: ReadonlySet<number> = new Set(),
  ) {
    const above = [...drawingIds].reduce((top, n) => Math.max(top, n), 9100) + 1;
    this.docPr = new IdCount(above + 100_000 <= WORD_ID_MAX ? above : 9100, new Set(drawingIds));
  }

  /** The paragraph that shows one graphic, or null when there is no picture for it. */
  paragraph(id: string, pPr: string): string | null {
    const f = this.files.get(id);
    if (!f) return null;
    let use = this.used.get(id);
    if (!use) {
      use = { rId: `rIdSignetFigure${this.used.size + 1}`, f };
      this.used.set(id, use);
    }
    const { width, height } = shownSize(f);
    const cx = width * EMU;
    const cy = height * EMU;
    const name = esc(xmlChars(f.name));
    const n = this.docPr.take();
    const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
    const PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";
    return (
      `<w:p>${pPr}<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
      `<wp:docPr id="${n}" name="${name}" descr="${name}" title="${figureAlt(f.exhibit_id)}"/>` +
      `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${A}" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
      `<a:graphic xmlns:a="${A}"><a:graphicData uri="${PIC}"><pic:pic xmlns:pic="${PIC}"><pic:nvPicPr><pic:cNvPr id="0" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${use.rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
    );
  }

  /** Writes each picture used, its relationship, and the types Word needs to open them. */
  async write(zip: JSZip): Promise<void> {
    if (!this.used.size) return;
    const relsFile = "word/_rels/document.xml.rels";
    let rels = (await zip.file(relsFile)?.async("string")) ?? "";
    for (const [id, { rId, f }] of this.used) {
      const media = `media/signet-figure-${id}.${f.type === "png" ? "png" : "jpeg"}`;
      zip.file(`word/${media}`, f.bytes);
      rels = rels.replace("</Relationships>", `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${media}"/></Relationships>`);
    }
    zip.file(relsFile, rels);
    let types = (await zip.file("[Content_Types].xml")?.async("string")) ?? "";
    for (const [ext, mime] of [["png", "image/png"], ["jpeg", "image/jpeg"]] as const) {
      if (!new RegExp(`Extension="${ext}"`, "i").test(types)) types = types.replace("</Types>", `<Default Extension="${ext}" ContentType="${mime}"/></Types>`);
    }
    zip.file("[Content_Types].xml", types);
  }
}

/** The text width of every TSI template's page, in twentieths of a point (6.5 inches). */
const TEXT_WIDTH = 9360;
const NAVY = "001E41";

/**
 * D-278. A table in an answer, in the template's TSI Table style: a navy header row and banded rows
 * when it has a header; labels and values (a client reference) stay white, their label column bold
 * navy, set on the words since TSI Table styles only a header row. The header row repeats on a new page.
 */
export function answerTable(t: TableBlock): string {
  const width = Math.max(1, ...t.rows.map((r) => r.length));
  const labels = !t.header && width > 1;
  // A label column takes a third of the width, the values the rest; otherwise the columns share it.
  const cols = Array.from({ length: width }, (_, c) => (labels ? (c === 0 ? Math.round(TEXT_WIDTH * 0.35) : Math.floor((TEXT_WIDTH * 0.65) / (width - 1))) : Math.floor(TEXT_WIDTH / width)));
  const look = `<w:tblLook w:val="${t.header ? "0420" : "0600"}" w:firstRow="${t.header ? 1 : 0}" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="${t.header ? 0 : 1}" w:noVBand="1"/>`;
  // D-463: a merged cell spans its columns (w:gridSpan), and each row it reaches down into continues it (w:vMerge).
  const rows = rowSlots(t).map((slots, i) => {
    const head = t.header && i === 0;
    const cells = slots.map((s) => {
      const runs = s.kind === "cell" ? cellRuns(s.text) : [];
      const label = labels && s.col === 0;
      const proto = head ? styleProto("TSITableHeader") : label ? { ...styleProto("TSITableText"), rPr: `<w:rPr><w:b/><w:bCs/><w:color w:val="${NAVY}"/></w:rPr>` } : styleProto("TSITableText");
      const w = cols.slice(s.col, s.col + s.across).reduce((a, b) => a + b, 0);
      const span = s.across > 1 ? `<w:gridSpan w:val="${s.across}"/>` : "";
      const down = s.kind === "below" ? "<w:vMerge/>" : s.down > 1 ? '<w:vMerge w:val="restart"/>' : "";
      return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span}${down}</w:tcPr>${protoParagraph(proto, runs)}</w:tc>`;
    });
    return `<w:tr>${head ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.join("")}</w:tr>`;
  });
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TSITable"/><w:tblW w:w="5000" w:type="pct"/>${look}</w:tblPr><w:tblGrid>${cols.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${rows.join("")}</w:tbl>`;
}

/**
 * An answer's paragraphs in the template's looks. Its headings take TSI Heading 1 and 2; bullets take the template's bullet sample (and
 * its second level), the last line of a list the sample's last line; a numbered line keeps its
 * typed number with a hanging indent, so numbering never runs on from one answer to the next.
 */
export function answerParagraphs(md: string, protos: Protos = DEFAULT_PROTOS, figures?: FigureParts): string[] {
  const out: string[] = [];
  for (const block of parseBlocks(xmlChars(md))) {
    if (block.type === "figure") {
      const p = figures?.paragraph(block.id, protos.body.pPr);
      if (p) out.push(p);
      continue;
    }
    if (block.type === "p") {
      // D-280: an imported table's "a | b" rows share a block; each is its own paragraph here.
      for (const line of block.text.split("\n")) out.push(protoParagraph(protos.body, runsOf(line)));
      continue;
    }
    if (block.type === "table") {
      out.push(answerTable(block));
      continue;
    }
    if (block.type === "lead") {
      out.push(protoParagraph(styleProto(leadStyle.word), runsOf(block.text)));
      continue;
    }
    if (block.type === "heading") {
      // D-276: every template has TSI Heading 1 and 2: on the page in the brand's headings, out of the table of contents.
      out.push(protoParagraph(styleProto(headingStyle(block.level).word), runsOf(block.text)));
      continue;
    }
    const lines = listLines(block, 0);
    lines.forEach((l, i) => {
      const depth = Math.min(l.depth, 1);
      const last = i === lines.length - 1;
      if (l.ordered) {
        const left = 360 * (l.depth + 1);
        out.push(protoParagraph(protos.body, [{ text: `${l.n}. ` }, ...runsOf(l.text)], { ind: { left, hanging: 360 } }));
      } else {
        out.push(protoParagraph(last ? protos.finalBullet[depth] : protos.bullet[depth], runsOf(l.text)));
      }
    });
  }
  return out;
}

/** D-298: a hidden bookmark (Word's leading "_") on the paragraph a matrix row's page number points at. */
const anchorName = (id: string) => `_Sig${id.replace(/[^A-Za-z0-9]/g, "")}`.slice(0, 40);

function bookmarked(p: string, name: string, ids: WordIds): string {
  const id = ids.bookmark.take();
  const at = p.indexOf("</w:pPr>");
  const start = at >= 0 ? at + "</w:pPr>".length : "<w:p>".length;
  return `${p.slice(0, start)}<w:bookmarkStart w:id="${id}" w:name="${name}"/>${p.slice(start, -"</w:p>".length)}<w:bookmarkEnd w:id="${id}"/></w:p>`;
}

/** D-342: a bookmark at the start of a content control's first paragraph, for an answer printed without its question. */
function bookmarkedFirst(sdt: string, name: string, ids: WordIds): string {
  const content = sdt.indexOf("<w:sdtContent>");
  const p = /<w:p(?=[ >])[^>]*>(?:<w:pPr>[\s\S]*?<\/w:pPr>)?/.exec(sdt.slice(content));
  if (content < 0 || !p) return sdt;
  const at = content + p.index + p[0].length;
  const id = ids.bookmark.take();
  return `${sdt.slice(0, at)}<w:bookmarkStart w:id="${id}" w:name="${name}"/><w:bookmarkEnd w:id="${id}"/>${sdt.slice(at)}`;
}

/** A PAGEREF field to a bookmark: Word fills in the page when the file opens (settings ask it to update fields). */
function pageRef(name: string, rPr: string): string {
  const r = (inner: string) => `<w:r>${rPr}${inner}</w:r>`;
  return `${r('<w:fldChar w:fldCharType="begin" w:dirty="true"/>')}${r(`<w:instrText xml:space="preserve"> PAGEREF ${name} \\h </w:instrText>`)}${r('<w:fldChar w:fldCharType="separate"/>')}${r('<w:t>#</w:t>')}${r('<w:fldChar w:fldCharType="end"/>')}`;
}

const MATRIX_HEAD = ["RFP section", "Requirement", "Comply", "Where answered", "Notes"];
/** Shares of the text width: the requirement and the notes take the most. */
const MATRIX_COLS = [0.11, 0.3, 0.14, 0.18, 0.27].map((f) => Math.floor(TEXT_WIDTH * f));

/**
 * D-298, part C. The compliance matrix the buyer reads, in the template's TSI Table style with a header
 * row that repeats on each page. Where answered names each question or heading and the page it starts on.
 */
export function matrixTable(rows: PrintedMatrixRow[], anchored: Set<string>): string {
  const cell = (w: number, inner: string) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
  const text = styleProto("TSITableText");
  const head = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${MATRIX_HEAD.map((h, c) => cell(MATRIX_COLS[c], protoParagraph(styleProto("TSITableHeader"), [{ text: h }]))).join("")}</w:tr>`;
  const body = rows.map((r) => {
    const where = r.where.length
      ? r.where.map((w) => {
          const p = protoParagraph(text, [{ text: xmlChars(anchored.has(w.target_id) ? `${w.ref}, page ` : w.ref) }]);
          return anchored.has(w.target_id) ? `${p.slice(0, -"</w:p>".length)}${pageRef(anchorName(w.target_id), text.rPr)}</w:p>` : p;
        })
      : [protoParagraph(text, [])];
    const cells = [
      protoParagraph(text, [{ text: xmlChars(r.section) }]),
      // The RFP's own words print as they are: a "*" in them is the buyer's, not emphasis.
      protoParagraph(text, xmlChars(r.requirement).split("\n").map((line, i) => ({ text: line, ...(i ? { br: true } : {}) }))),
      protoParagraph(text, [{ text: r.comply ?? "" }]),
      where.join(""),
      protoParagraph(text, cellRuns(xmlChars(r.notes ?? ""))),
    ];
    return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cells.map((c, i) => cell(MATRIX_COLS[i], c)).join("")}</w:tr>`;
  });
  const look = '<w:tblLook w:val="0420" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>';
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TSITable"/><w:tblW w:w="5000" w:type="pct"/>${look}</w:tblPr><w:tblGrid>${MATRIX_COLS.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${head}${body.join("")}</w:tbl>`;
}

/** One answer in a tagged control (word-tags.ts): its paragraphs, or grey words to type over when it is empty. */
function answerControl(a: { tag: string; alias: string; text: string }, client: string, protos: Protos, ids: WordIds, figures?: FigureParts): string {
  const words = client.trim() ? a.text.replace(CLIENT_TOKEN, client.trim()) : a.text;
  const paras = words.trim() ? answerParagraphs(words, protos, figures) : [];
  const pr = `<w:alias w:val="${esc(a.alias)}"/><w:tag w:val="${esc(a.tag)}"/><w:id w:val="${ids.control.take()}"/><w:lock w:val="sdtLocked"/>`;
  if (!paras.length) {
    const grey = protoParagraph({ ...protos.body, rPr: '<w:rPr><w:color w:val="8A94A3"/></w:rPr>' }, [{ text: PLACEHOLDER }]);
    return `<w:sdt><w:sdtPr>${pr}<w:showingPlcHdr/></w:sdtPr><w:sdtContent>${grey}</w:sdtContent></w:sdt>`;
  }
  return `<w:sdt><w:sdtPr>${pr}</w:sdtPr><w:sdtContent>${paras.join("")}</w:sdtContent></w:sdt>`;
}

/** A bullet the RFP typed in front of a line ("• ", "▪ "); Word draws its own, so the typed one comes off. */
const TYPED_BULLET = /^[•▪◦●○■□➢►▶✓]\s+/;

/**
 * A question's paragraphs. As the UAS sample writes it: the RFP's number, two spaces, the question verbatim,
 * in TSI Question Bullet when the RFP bulleted it. D-452: a question a person joined from several rows prints
 * each line as its own paragraph, the label in front of the first; a line with a typed bullet takes TSI Question
 * Bullet without the typed mark, so Word shows one bullet, not two. Any other question is one paragraph, as before.
 */
function questionParagraphs(item: { label: string | null; text: string; bullet?: boolean; joined?: boolean }, protos: Protos): string[] {
  const look = item.bullet ? protos.questionBullet : protos.question;
  // A joined row with no line break in its words (a sentence the read cut in two, joined with a space) prints as before.
  if (!item.joined || !item.text.includes("\n")) return [protoParagraph(look, [{ text: xmlChars([item.label, item.text].filter(Boolean).join("  ")) }])];
  const lines = item.text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.map((line, i) => {
    const typed = TYPED_BULLET.exec(line);
    const words = typed ? line.slice(typed[0].length) : line;
    const proto = typed ? protos.questionBullet : look;
    // The last line stays on the page with the answer box under it (Design).
    return protoParagraph(i === lines.length - 1 ? keptWithNext(proto) : proto, [{ text: xmlChars([i ? null : item.label, words].filter(Boolean).join("  ")) }]);
  });
}

/** A look whose paragraph stays on the same page as the next one: Word's keepNext, after the style as the schema orders it. */
function keptWithNext(p: Protos["question"]): Protos["question"] {
  if (p.pPr.includes("<w:keepNext")) return p;
  if (!p.pPr) return { ...p, pPr: "<w:pPr><w:keepNext/></w:pPr>" };
  const style = /<w:pStyle [^>]*\/>/.exec(p.pPr);
  return { ...p, pPr: style ? p.pPr.replace(style[0], `${style[0]}<w:keepNext/>`) : p.pPr.replace("<w:pPr>", "<w:pPr><w:keepNext/>") };
}

/** The response: the RFP's headings at their own Word levels, questions and answers. */
function responseBlocks(body: BodyItem[], client: string, protos: Protos, ids: WordIds, figures?: FigureParts, underNote = false): Block[] {
  const blocks: Block[] = [];
  // D-298: the questions and headings a matrix row points at, when they're in this file, carry a bookmark for its page number.
  const wanted = new Set(body.flatMap((i) => (i.kind === "matrix" ? i.rows.flatMap((r) => r.where.map((w) => w.target_id)) : [])));
  const anchored = new Set(body.flatMap((i) => ((i.kind === "heading" || i.kind === "question" || i.kind === "form") && i.id && wanted.has(i.id) ? [i.id] : [])));
  const mark = (xml: string, id?: string) => (id && anchored.has(id) ? bookmarked(xml, anchorName(id), ids) : xml);
  for (const item of body) {
    if (item.kind === "matrix") {
      const look = blocks.length || !underNote ? styleProto(`Heading${Math.min(Math.max(item.level, 1), 9)}`) : { pPr: `<w:pPr><w:pStyle w:val="Heading${Math.min(Math.max(item.level, 1), 9)}"/><w:pageBreakBefore w:val="0"/></w:pPr>`, rPr: "" };
      blocks.push({ kind: "p", xml: protoParagraph(look, [{ text: "Compliance Matrix" }]) });
      blocks.push({ kind: "tbl", xml: matrixTable(item.rows, anchored) });
    } else if (item.kind === "heading") {
      // D-244: the RFP's Heading 1 is Word's Heading 1, and so on down; every template has Heading 1 to 9.
      // D-261: TSI Heading 1-3 carry no outline level, so the templates' table of contents leaves them out.
      const style = item.inside ? `TSIHeading${Math.min(Math.max(item.inside, 1), 3)}` : `Heading${Math.min(Math.max(item.level, 1), 9)}`;
      // TSI's Heading 1 starts a page; right under the early-draft note that page would hold the note alone.
      const look = blocks.length || !underNote ? styleProto(style) : { pPr: `<w:pPr><w:pStyle w:val="${style}"/><w:pageBreakBefore w:val="0"/></w:pPr>`, rPr: "" };
      blocks.push({ kind: "p", xml: mark(protoParagraph(look, [{ text: xmlChars(item.text) }]), item.id) });
    } else if (item.kind === "lead_in") {
      // D-221: the RFP's words above the questions they introduce, as the questions are written, with no answer.
      blocks.push({ kind: "p", xml: protoParagraph(protos.question, [{ text: xmlChars([item.label, item.text].filter(Boolean).join("  ")) }]) });
    } else if (item.kind === "form") {
      // D-426: the pointer sits where the answer would, in the answer's body text. With the question left out (D-342)
      // the label goes in front ("#134 · See the buyer's form."), so two such lines in one section still say which is which.
      if (!item.answer_only) for (const [i, xml] of questionParagraphs(item, protos).entries()) blocks.push({ kind: "p", xml: i ? xml : mark(xml, item.id) });
      const words = item.answer_only && item.label ? `${item.label} · ${item.line}` : item.line;
      const line = protoParagraph(protos.body, [{ text: xmlChars(words) }]);
      blocks.push({ kind: "p", xml: item.answer_only ? mark(line, item.id) : line });
    } else if (item.answer_only) {
      // D-342: the answer alone, in the question's place; a matrix row that points here takes the answer's page.
      const sdt = answerControl(item.answer, client, protos, ids, figures);
      blocks.push({ kind: "sdt", xml: item.id && anchored.has(item.id) ? bookmarkedFirst(sdt, anchorName(item.id), ids) : sdt });
    } else {
      // As the UAS sample writes it: the RFP's number, two spaces, the question verbatim.
      for (const [i, xml] of questionParagraphs(item, protos).entries()) blocks.push({ kind: "p", xml: i ? xml : mark(xml, item.id) });
      blocks.push({ kind: "sdt", xml: answerControl(item.answer, client, protos, ids, figures) });
    }
  }
  return blocks;
}

/**
 * D-265. The response starts a page, as the template's own heading did: a first block that isn't a
 * Heading 1 (which starts one by its style) is given a page break before it.
 */
function startsPage(blocks: Block[]): Block[] {
  const first = blocks[0];
  // D-342: an answer printed without its question can come first; its first paragraph takes the break.
  if (first?.kind === "sdt" && !first.xml.includes("<w:pageBreakBefore")) {
    const at = first.xml.indexOf("<w:sdtContent>");
    // Word ignores a break inside a table cell, so an answer that opens with a table takes an empty paragraph above it.
    if (at >= 0 && first.xml.startsWith("<w:tbl", at + "<w:sdtContent>".length)) return [{ kind: "p", xml: "<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>" }, ...blocks];
    const p = at < 0 ? null : /<w:p(?=[ >])[^>]*>(<w:pPr>(?:<w:pStyle [^>]*\/>)?(?:<w:keepNext[^>]*\/>)?(?:<w:keepLines[^>]*\/>)?)?/.exec(first.xml.slice(at));
    if (!p) return blocks;
    const start = at + p.index;
    const head = p[1] ? `${p[0]}<w:pageBreakBefore/>` : `${p[0]}<w:pPr><w:pageBreakBefore/></w:pPr>`;
    return [{ ...first, xml: first.xml.slice(0, start) + head + first.xml.slice(start + p[0].length) }, ...blocks.slice(1)];
  }
  if (!first || first.kind !== "p" || styleOf(first.xml) === "Heading1" || first.xml.includes("<w:pageBreakBefore")) return blocks;
  // Word wants it after the style and the keep-with marks, in that order.
  const xml = first.xml.includes("<w:pPr>")
    ? first.xml.replace(/<w:pPr>((?:<w:pStyle [^>]*\/>)?(?:<w:keepNext[^>]*\/>)?(?:<w:keepLines[^>]*\/>)?)/, "<w:pPr>$1<w:pageBreakBefore/>")
    : first.xml.replace(/<w:p\b([^>]*)>/, "<w:p$1><w:pPr><w:pageBreakBefore/></w:pPr>");
  return [{ ...first, xml }, ...blocks.slice(1)];
}

const isHeading1 = (b: Block, text: string) => b.kind === "p" && styleOf(b.xml) === "Heading1" && textOf(b.xml).trim().toLowerCase() === text;
const isInstruction = (b: Block) => b.kind === "p" && styleOf(b.xml) === STYLE.instruction;

function indexOrThrow(blocks: Block[], test: (b: Block) => boolean, what: string, from = 0): number {
  const i = blocks.findIndex((b, j) => j >= from && test(b));
  if (i < 0) throw new Error(`This template has no ${what}, so it cannot be filled. Check it still follows the TSI template layout.`);
  return i;
}

/** The table of contents: its field kept, its "[Right-click…]" words gone, marked to rebuild on open. */
function tocParagraph(xml: string, hasToc1: boolean): string {
  let out = xml.replace(/<w:r\b(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g, (run) => {
    if (run.includes("<w:fldChar") || run.includes("<w:instrText")) return run;
    return "";
  });
  out = out.replace('w:fldCharType="begin"/>', 'w:fldCharType="begin" w:dirty="true"/>');
  return withStyle(out, hasToc1 ? "TOC1" : null);
}

/** Puts a sub-brand lockup in place of the light cover's logo: width kept, height from the PNG. */
function swapLogo(xml: string, rId: string, png: Buffer): string {
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  let done = false;
  return xml.replace(/<w:drawing>(?:(?!<\/w:drawing>)[\s\S])*?<\/w:drawing>/g, (d) => {
    // The cover's background picture is anchored behind the page; the logo is the first inline one.
    if (done || !d.includes("<wp:inline")) return d;
    done = true;
    const cx = Number(/<wp:extent cx="(\d+)"/.exec(d)?.[1] ?? 0);
    if (!cx) return d;
    const cy = Math.round(cx * (h / w));
    return d
      .replace(/r:embed="[^"]+"/, `r:embed="${rId}"`)
      .replace(/<wp:extent cx="\d+" cy="\d+"\/>/, `<wp:extent cx="${cx}" cy="${cy}"/>`)
      .replace(/<a:ext cx="\d+" cy="\d+"\/>/, `<a:ext cx="${cx}" cy="${cy}"/>`);
  });
}

/** Word's settings: rebuild fields (the table of contents) when the file opens. Order matters to Word. */
function withUpdateFields(settings: string): string {
  if (settings.includes("<w:updateFields")) return settings;
  const before = ["<w:hdrShapeDefaults", "<w:footnotePr", "<w:endnotePr", "<w:compat", "<w:docVars", "<w:rsids", "<m:mathPr", "<w:attachedSchema", "<w:themeFontLang", "<w:clrSchemeMapping", "<w:decimalSymbol", "<w:listSeparator", "</w:settings>"];
  for (const tag of before) {
    const at = settings.indexOf(tag);
    if (at >= 0) return settings.slice(0, at) + '<w:updateFields w:val="true"/>' + settings.slice(at);
  }
  return settings;
}

const PLACEHOLDER_RE = /\[[^\][]{1,160}\]/g;

/** D-277: a proposal line's control, whose words are the body's own: a placeholder left in one is still to fill. */
const FIELD_CONTROL = /<w:sdt><w:sdtPr>(?:(?!<\/w:sdtPr>)[\s\S])*?w:val="tsi:p:(?:(?!<\/w:sdtPr>)[\s\S])*?<\/w:sdtPr><w:sdtContent>((?:(?!<\/w:sdtContent>)[\s\S])*)<\/w:sdtContent><\/w:sdt>/g;

function leftovers(xml: string): string[] {
  const outside = xml.replace(FIELD_CONTROL, "$1").replace(/<w:sdt>(?:(?!<\/w:sdt>)[\s\S])*?<\/w:sdt>/g, "");
  const out: string[] = [];
  for (const p of outside.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []) {
    if (styleOf(p) === STYLE.instruction) continue;
    for (const m of textOf(p).matchAll(PLACEHOLDER_RE)) out.push(m[0]);
  }
  return out;
}

export async function fillProposal(template: Buffer, input: ProposalInput): Promise<ProposalResult> {
  const zip = await JSZip.loadAsync(template);
  const docFile = zip.file("word/document.xml");
  if (!docFile) throw new Error("That template has no document part.");
  const f = input.fields;
  const tpl = TEMPLATES[input.template];
  const short = input.client_short?.trim() || f.client.trim();
  const word = solicitationWord(input.rfx_type);
  const styles = (await zip.file("word/styles.xml")?.async("string")) ?? "";
  if (styles) zip.file("word/styles.xml", withHeadingLooks(styles));
  const parts = splitBody(await docFile.async("string"));
  let blocks = parts.blocks;
  const protos = protosOf(blocks, styles);
  // Word refuses a file whose drawings or controls share an id, so each count starts above the template's own.
  const xmlParts = await Promise.all(Object.keys(zip.files).filter((n) => /^word\/[^/]+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")));
  const figureParts = new FigureParts(input.figures, idsIn(xmlParts, /<(?:wp:docPr|pic:cNvPr|wps:cNvPr|a:cNvPr)\b[^>]*?\sid="(\d+)"/g));
  const ids = new WordIds(idsIn(xmlParts, /\bw:id(?:="|\s+w:val=")(\d+)"/g));

  // Cover: the first section is the light editorial cover, the second the full-bleed one.
  const breaks = blocks.map((b, i) => (hasSectionBreak(b) && b.kind === "p" ? i : -1)).filter((i) => i >= 0);
  if (breaks.length < 4) throw new Error("This template's sections are not the TSI layout (two covers, letter, body, closing page).");
  const [endCover1, endCover2] = breaks;
  if (input.cover === "editorial") {
    blocks = [...blocks.slice(0, endCover1 + 1), ...blocks.slice(endCover2 + 1)];
  } else {
    blocks = blocks.slice(endCover1 + 1);
  }

  // Logo: a sub-brand lockup on the TSI template's light cover.
  if (input.cover === "editorial" && tpl.lockups && input.lockup !== "tsi" && input.lockupPng) {
    const relsFile = "word/_rels/document.xml.rels";
    let rels = (await zip.file(relsFile)?.async("string")) ?? "";
    const rId = "rIdTsiLockup";
    const media = `media/lockup-${input.lockup}.png`;
    zip.file(`word/${media}`, input.lockupPng);
    rels = rels.replace("</Relationships>", `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${media}"/></Relationships>`);
    zip.file(relsFile, rels);
    const coverEnd = blocks.findIndex((b) => hasSectionBreak(b));
    const at = blocks.findIndex((b, i) => i <= coverEnd && b.xml.includes("<wp:inline"));
    if (at >= 0) blocks[at] = { ...blocks[at], xml: swapLogo(blocks[at].xml, rId, input.lockupPng) };
  }

  // Executive summary, response and appendices, found by their Heading 1s.
  // The executive summary's grey guidance, when it stays: it is in the file, so it is still to fill (D-263).
  let guidance: string | null = null;
  const exec = indexOrThrow(blocks, (b) => isHeading1(b, "executive summary"), "Executive summary heading");
  const summary = input.no_summary ? "" : (short ? f.summary.replace(CLIENT_TOKEN, short) : f.summary).trim();
  if (input.no_summary) {
    const next = indexOrThrow(blocks, (b) => isHeading1(b, "proposal response"), "Proposal response heading", exec + 1);
    if (blocks.slice(exec, next).some(hasSectionBreak)) throw new Error("This template's executive summary is not where it is expected.");
    blocks.splice(exec, next - exec);
  } else {
    const instr = blocks.findIndex((b, i) => i > exec && isInstruction(b));
    const firstHeadingAfter = blocks.findIndex((b, i) => i > exec && b.kind === "p" && styleOf(b.xml) === "Heading1");
    if (instr > exec && (firstHeadingAfter < 0 || instr < firstHeadingAfter)) {
      const words = textOf(blocks[instr].xml).trim();
      // D-277: the summary in its control; an empty one shows the template's guidance to type over, still reported as to fill.
      if (input.rfp_id && (summary || /^\[Replace this section/.test(words))) {
        blocks.splice(instr, 1, summaryControl(input.rfp_id, summary, words, protos, ids));
        if (!summary) guidance = words;
      } else if (summary) {
        blocks.splice(instr, 1, ...answerParagraphs(summary, protos).map((xml): Block => ({ kind: xml.startsWith("<w:tbl>") ? "tbl" : "p", xml })));
      }
    }
  }

  // D-414: the letter's body in place of the template's two opening paragraphs.
  const body = f.letter_body?.trim() ? (short ? f.letter_body.replace(CLIENT_TOKEN, short) : f.letter_body).trim() : "";
  if (body) {
    const opens = blocks.findIndex((b) => b.kind === "p" && opensLetter(textOf(b.xml).trim()));
    if (opens < 0) throw new Error("This template has no letter paragraph that opens \"On behalf of\", so the letter cannot be filled.");
    const goes = opens + 1 < blocks.length && blocks[opens + 1].kind === "p" && continuesLetter(textOf(blocks[opens + 1].xml)) ? 2 : 1;
    blocks.splice(opens, goes, ...letterControl(input.rfp_id, body, protos, ids));
  }

  const response = indexOrThrow(blocks, (b) => isHeading1(b, "proposal response"), "Proposal response heading");
  const appendices = indexOrThrow(blocks, (b) => isHeading1(b, "appendices"), "Appendices heading", response + 1);
  if (blocks.slice(response + 1, appendices).some(hasSectionBreak)) throw new Error("This template's response section is not where it is expected.");
  const note: Block[] = input.draft ? [{ kind: "p", xml: protoParagraph(protos.body, [{ text: xmlChars(input.draft), bold: true }]) }] : [];
  // D-265, Nikki: the template's "Proposal response" heading was a placeholder for a person; the RFP's first section takes its place.
  const made = startsPage([...note, ...responseBlocks(input.body, short, protos, ids, figureParts, note.length > 0)]);
  blocks.splice(response, appendices - response, ...made);

  const appStart = blocks.findIndex((b) => isHeading1(b, "appendices"));
  const appEnd = blocks.findIndex((b, i) => i > appStart && hasSectionBreak(b));
  const pageBreak = blocks.slice(appStart, appEnd).find((b) => b.xml.includes('w:type="page"'))?.xml ?? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  if (input.appendices.length) {
    const made: Block[] = [];
    const items = input.appendices.map((a, i) => (typeof a === "string" ? { title: `Appendix ${letter(i)}: ${a}`, separate: null } : a));
    const inside = items.filter((a) => a.separate === null);
    // D-419: a list of every appendix when any goes as a separate file; then each one inside the file on its own page.
    if (inside.length < items.length) {
      for (const a of items) {
        made.push({ kind: "p", xml: protoParagraph(protos.appendixBody, [{ text: xmlChars(a.title), bold: true }]) });
        made.push({ kind: "p", xml: protoParagraph(protos.appendixBody, [{ text: xmlChars(a.separate ?? INSIDE_LINE) }]) });
      }
    }
    inside.forEach((a, i) => {
      if (i > 0 || made.length) made.push({ kind: "p", xml: pageBreak });
      made.push({ kind: "p", xml: protoParagraph(protos.appendixHeading, [{ text: xmlChars(a.title) }]) });
      made.push({ kind: "p", xml: protoParagraph(protos.appendixBody, [{ text: "[Appendix content or a pointer to an attached file.]" }]) });
    });
    blocks.splice(appStart + 1, appEnd - appStart - 1, ...made);
  } else {
    blocks.splice(appStart, appEnd - appStart);
  }

  // Every other paragraph: placeholders, the signer, instructions, the contents field.
  const hasToc1 = styles.includes('w:styleId="TOC1"');
  // The template prints its own signer; a different name or title swaps both lines.
  const swapSigner = !!f.signer_name.trim() && (f.signer_name.trim() !== tpl.written.name || f.signer_title.trim() !== tpl.written.title);
  const out: Block[] = [];
  let signerAt = -1;
  // The company's full name the first time the letter writes it, its short name after: "Transworld Systems Inc. (TSI)".
  const intro = tpl.introduces;
  // D-414: a body that names the company has introduced it; the template's next mention stays plain.
  let introduced = !intro || (!!body && body.includes(intro.name));
  const tagging: Tagging | undefined = input.rfp_id ? { rfp_id: input.rfp_id, used: new Set(), slots: [], ids } : undefined;
  for (const b of blocks) {
    if (b.kind !== "p") {
      out.push(b.kind === "tbl" ? { ...b, xml: b.xml.replace(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g, (p) => fillParagraph(p, f, word, tagging)) } : b);
      continue;
    }
    const words = textOf(b.xml).trim();
    if (isInstruction(b)) {
      if (hasField(b.xml)) out.push({ ...b, xml: tocParagraph(b.xml, hasToc1) });
      else if (/^\[Replace this section/.test(words) && !summary) {
        out.push(b);
        guidance = words;
      }
      else if (b.xml.includes("<w:drawing") || b.xml.includes("<w:sectPr") || /client logo/i.test(words)) out.push({ ...b, xml: blanked(b.xml) });
      continue;
    }
    // The cover's "RFP No." line when the RFP has no number.
    if (!f.rfp_number.trim() && words === "RFP No. [00000]") continue;
    if (words in OPTIONAL_LINES && !f[OPTIONAL_LINES[words]].trim()) {
      // The block's last line keeps the space after it.
      const prev = out.at(-1);
      if (styleOf(b.xml) === "TSIBodyTextNoSpaceBefore" && prev && styleOf(prev.xml) === "TSIBodyTextNoSpaceBeforeAfter") out[out.length - 1] = { ...prev, xml: withStyle(prev.xml, "TSIBodyTextNoSpaceBefore") };
      continue;
    }
    if (swapSigner && words === tpl.written.name) {
      signerAt = out.length;
      out.push({ ...b, xml: replaceInParagraph(b.xml, tpl.written.name, () => xmlChars(f.signer_name.trim())) });
      continue;
    }
    if (swapSigner && signerAt === out.length - 1 && words === tpl.written.title) {
      out.push({ ...b, xml: replaceInParagraph(b.xml, tpl.written.title, () => xmlChars(f.signer_title.trim() || "[Title]")) });
      continue;
    }
    let xml = b.xml;
    if (intro && !introduced && words.includes(intro.name)) {
      introduced = true;
      const once = new RegExp(`${intro.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?! \\(${intro.short}\\))`);
      xml = replaceInParagraph(xml, once, (m) => xmlChars(`${m} (${intro.short})`));
    }
    out.push({ ...b, xml: fillParagraph(xml, f, word, tagging) });
  }

  const documentXml = joinBody({ ...parts, blocks: out });
  zip.file("word/document.xml", documentXml);

  // Headers and footers carry the client, RFP number and title on every page.
  const unfilled = [...leftovers(documentXml), ...(guidance ? [guidance] : [])];
  const running = { ...f, client: input.draft ? `DRAFT · ${short}`.trim() : short };
  for (const name of Object.keys(zip.files).filter((n) => /^word\/(header|footer)\d+\.xml$/.test(n))) {
    const xml = (await zip.file(name)!.async("string")).replace(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g, (p) => fillParagraph(p, /^word\/header/.test(name) ? running : f, word));
    zip.file(name, xml);
    unfilled.push(...leftovers(xml));
  }

  await figureParts.write(zip);

  // A document, not a template, that rebuilds its contents when it opens.
  const types = (await zip.file("[Content_Types].xml")?.async("string")) ?? "";
  zip.file("[Content_Types].xml", types.replace("wordprocessingml.template.main+xml", "wordprocessingml.document.main+xml"));
  const settings = await zip.file("word/settings.xml")?.async("string");
  if (settings) zip.file("word/settings.xml", withUpdateFields(settings).replace(/<w:attachedTemplate [^>]*\/>/, ""));

  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return { buffer, unfilled: [...new Set(unfilled)] };
}
