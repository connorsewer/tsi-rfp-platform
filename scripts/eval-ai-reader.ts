/**
 * `NODE_USE_ENV_PROXY=1 npx tsx scripts/eval-ai-reader.ts --files <dir> --out <dir> [--model gpt-6.1-sol] [--judge gpt-6.1-sol] [--sample 6]`
 *
 * D-381, offline test only. Reads each Word file in `--files` two ways and compares them:
 * - today's reader (`readProposalDoc`, split by TSI's question styles or Heading 1), and
 * - the AI reader (AI-TASK-044 draft): the file's blocks in order, text boxes included, with pricing
 *   withheld before any model sees it; the model only labels blocks (question, answer, heading, or
 *   left out and why). Every answer is assembled from the file's own blocks, so its words are TSI's.
 * Then a judge scores a sample of pieces from both readers without knowing which reader made them.
 * Nothing is written to any database. Output: one JSON per file plus summary.json.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { bodyChildren, docxLinks, docxNumbering, ListCounter, paragraphText, tableAnswerText, xmlEvents, type BodyChild } from "@/lib/retrieve/import/library-doc";
import { readProposalDoc, type ProposalPiece } from "@/lib/retrieve/import/proposals";

const args = process.argv.slice(2);
const opt = (name: string, fallback?: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const FILES = opt("--files")!;
const OUT = opt("--out")!;
const MODEL = opt("--model", "gpt-6.1-sol")!;
const JUDGE = opt("--judge", "gpt-6.1-sol")!;
const SAMPLE = Number(opt("--sample", "6"));
const ONLY = opt("--only");

// ---------- blocks ----------

/** Word keeps a text box inside a run of its anchor paragraph, and a second copy in mc:Fallback. Drop the copy and move each box's paragraphs after the anchor paragraph. */
export function hoistTextBoxes(xml: string): string {
  let s = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, "");
  for (let guard = 0; guard < 5000; guard++) {
    const start = s.indexOf("<w:txbxContent>");
    if (start < 0) break;
    let depth = 0;
    let i = start;
    let end = -1;
    const re = /<w:txbxContent>|<\/w:txbxContent>/g;
    re.lastIndex = start;
    for (let m = re.exec(s); m; m = re.exec(s)) {
      depth += m[0] === "<w:txbxContent>" ? 1 : -1;
      if (depth === 0) {
        end = m.index + m[0].length;
        break;
      }
    }
    if (end < 0) break;
    const inner = s.slice(start + "<w:txbxContent>".length, end - "</w:txbxContent>".length);
    s = s.slice(0, start) + s.slice(end);
    const close = s.indexOf("</w:p>", start);
    if (close < 0) break;
    i = close + "</w:p>".length;
    s = s.slice(0, i) + inner + s.slice(i);
  }
  return s;
}

export interface Block {
  id: number;
  style: string;
  text: string;
  table: boolean;
  /** Set when the block is withheld from every model as pricing. */
  pricing?: boolean;
}

const PRICING = /\bpric(?:e|es|ing)\b|\bfee schedule\b|\bcost proposal\b|\brate sheet\b|\bcontingency (?:fee|rate)\b|\bcommission rate\b|\$\s?\d[\d,]*(?:\.\d+)?\s*(?:per|\/)\b|\b\d{1,2}(?:\.\d+)?\s?%\s*(?:contingency|commission|fee)\b|\bGSA (?:ceiling|schedule rate)\b/i;

async function blocksOf(file: string): Promise<Block[]> {
  const r = spawnSync("unzip", ["-p", file, "word/document.xml"], { encoding: "utf8", maxBuffer: 400 * 1024 * 1024 });
  const xml = hoistTextBoxes(r.stdout);
  async function* one() {
    yield xml;
  }
  const lists = new ListCounter(docxNumbering(file));
  const out: Block[] = [];
  const images: string[] = [];
  for await (const child of bodyChildren(xmlEvents(one()), lists, docxLinks(file)) as AsyncGenerator<BodyChild>) {
    const text = child.kind === "tbl" ? tableAnswerText(child, images) : paragraphText(child, images);
    if (!text || !text.replace(/\[image( \d+)?\]/g, "").trim()) continue;
    const b: Block = { id: out.length + 1, style: child.kind === "p" ? child.style : "table", text: text.replace(/\[image \d+\]/g, "[picture]"), table: child.kind === "tbl" };
    if (PRICING.test(b.text)) b.pricing = true;
    out.push(b);
  }
  return out;
}

// ---------- model ----------

let spentUsd = 0;
const PRICE: Record<string, [number, number]> = { "gpt-6.1-sol": [2, 10], "gpt-6-sol": [2, 10], "gpt-6.1-terra": [1, 5], "gpt-6-luna": [0.1, 0.5] };

async function chat(model: string, system: string, user: string, schema: object, name: string): Promise<unknown> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer sk-proxy" },
      body: JSON.stringify({
        model,

        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        response_format: { type: "json_schema", json_schema: { name, strict: true, schema } },
      }),
    });
    const raw = await res.text();
    let body: { usage: { prompt_tokens: number; completion_tokens: number }; choices: Array<{ message: { content: string } }> } | null = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    if (!res.ok || !body) {
      if (attempt === 4) throw new Error(`${res.status} ${raw.slice(0, 400)}`);
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      continue;
    }
    const [inp, outp] = PRICE[model] ?? [2, 10];
    spentUsd += (body.usage.prompt_tokens * inp + body.usage.completion_tokens * outp) / 1e6;
    return JSON.parse(body.choices[0].message.content);
  }
}

const LABELS = ["question", "heading", "answer", "group_heading", "legend", "cover", "contents", "signature", "form", "pointer", "buyer_instructions", "pricing", "other_out"] as const;

const READER_SYSTEM = `You read a proposal or document that TSI (a collections and revenue cycle company) sent to a buyer, so its reusable answers can go into TSI's answer library.
The document is given as numbered blocks in order: "B<n> [style] text". Long blocks are cut short; you only need to know where they sit.
Label every block, as runs of consecutive blocks with one label each. Labels:
- question: the buyer's question or requirement as TSI restated it, which starts a new piece. Several blocks in a row can form one question.
- heading: a heading that starts a narrative piece (for example "Quality Control Plan") when there is no question.
- answer: TSI's words that answer the piece started by the last question or heading.
- group_heading: a heading that only groups pieces (for example "SECTION 2 – GENERAL INFORMATION"). It is kept as the section name.
- legend: page legends and repeated marks such as "TSI PROPRIETARY AND CONFIDENTIAL", page numbers, headers and footers.
- cover: cover page lines, titles, "Prepared for", submission dates, addresses on the cover.
- contents: a table of contents.
- signature: signatures, sign-off lines, letter greetings and closings.
- form: filled forms, representations and certifications (FAR or similar), checklists of form fields, acknowledgments of addenda.
- pointer: a line whose only content is a pointer to another section ("See Section 4.2", "Refer to Attachment B").
- buyer_instructions: the buyer's own instructions or text copied in that is not TSI's answer.
- pricing: anything about price, fees or rates. Blocks shown as [withheld: pricing] are always pricing.
- other_out: anything else that does not belong in an answer library.
Rules: every block from the first to the last is in exactly one run, runs are in order and do not overlap. Do not label a block as answer unless it is TSI's own words. An answer that only points elsewhere is a pointer.
For each run labeled question or heading, also give library_question: the piece as one plain question a future buyer could ask, in simple English, with no buyer name. For other runs give library_question as "".
Also give document_kind.`;

const READER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["document_kind", "runs"],
  properties: {
    document_kind: { type: "string", enum: ["questionnaire_response", "narrative_proposal", "forms_and_certifications", "cover_or_letter", "mixed", "other"] },
    runs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to", "label", "library_question"],
        properties: { from: { type: "integer" }, to: { type: "integer" }, label: { type: "string", enum: LABELS }, library_question: { type: "string" } },
      },
    },
  },
};

const SHOWN_MAX = 260;
const WINDOW = 220;

type Run = { from: number; to: number; label: (typeof LABELS)[number]; library_question: string };

async function aiRead(blocks: Block[]): Promise<{ kind: string; labels: Map<number, Run> }> {
  const labels = new Map<number, Run>();
  let kind = "other";
  for (let at = 0; at < blocks.length; at += WINDOW) {
    const win = blocks.slice(at, at + WINDOW);
    const before = blocks.slice(Math.max(0, at - 12), at);
    const line = (b: Block) => `B${b.id} [${b.style}] ${b.pricing ? "[withheld: pricing]" : b.text.length > SHOWN_MAX ? `${b.text.slice(0, SHOWN_MAX).replace(/\s+/g, " ")}… (${b.text.length - SHOWN_MAX} more characters)` : b.text.replace(/\s+/g, " ")}`;
    const context = before.length ? `Blocks before this part, already labeled, for context only:\n${before.map((b) => `${line(b)}  => ${labels.get(b.id)?.label ?? "?"}`).join("\n")}\n\n` : "";
    const user = `${context}Label blocks B${win[0].id} to B${win[win.length - 1].id}:\n${win.map(line).join("\n")}`;
    const out = await chat(MODEL, READER_SYSTEM, user, READER_SCHEMA, "labels");
    if (at === 0) kind = out.document_kind;
    for (const run of out.runs as Run[]) for (let id = Math.max(run.from, win[0].id); id <= Math.min(run.to, win[win.length - 1].id); id++) if (!labels.has(id)) labels.set(id, run);
  }
  return { kind, labels };
}

export interface Piece {
  question: string;
  library_question?: string;
  section: string;
  answer: string;
}

function piecesFromLabels(blocks: Block[], labels: Map<number, Run>): { pieces: Piece[]; unlabeled: number; out: Record<string, number> } {
  const pieces: Piece[] = [];
  const out: Record<string, number> = {};
  let unlabeled = 0;
  let section = "";
  let open: (Piece & { parts: string[]; lastWasQ: boolean; runKey: string }) | null = null;
  const flush = () => {
    if (open && open.parts.length) pieces.push({ question: open.question, library_question: open.library_question, section: open.section, answer: open.parts.join("\n").trim() });
    open = null;
  };
  for (const b of blocks) {
    const run = labels.get(b.id);
    if (!run) {
      unlabeled++;
      continue;
    }
    const key = `${run.from}-${run.to}`;
    // Pricing never enters a piece, whatever the label.
    if (b.pricing) {
      out.pricing = (out.pricing ?? 0) + 1;
      continue;
    }
    if (run.label === "question" || run.label === "heading") {
      if (open && open.runKey === key) open.question += `\n${b.text}`;
      else {
        flush();
        open = { question: b.text, library_question: run.library_question, section, answer: "", parts: [], lastWasQ: true, runKey: key };
      }
    } else if (run.label === "answer") {
      if (open) open.parts.push(b.text);
      else out.answer_without_question = (out.answer_without_question ?? 0) + 1;
    } else if (run.label === "group_heading") {
      flush();
      section = b.text;
    } else out[run.label] = (out[run.label] ?? 0) + 1;
  }
  flush();
  return { pieces, unlabeled, out };
}

// ---------- measures ----------

const LEGEND = /proprietary (?:and|&) confidential|confidential and proprietary|\bpage \d+ of \d+\b/i;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (s: string) => norm(s).split(" ").filter(Boolean).length;

function measures(blocks: Block[], pieces: Piece[]) {
  const answerWords = pieces.reduce((n, p) => n + words(p.answer), 0);
  const fileWords = blocks.reduce((n, b) => n + words(b.text), 0);
  return {
    pieces: pieces.length,
    answer_words: answerWords,
    share_of_file_words: fileWords ? Math.round((1000 * answerWords) / fileWords) / 10 : 0,
    with_legend: pieces.filter((p) => LEGEND.test(p.answer)).length,
    with_pricing_words: pieces.filter((p) => PRICING.test(p.answer)).length,
    empty_or_tiny: pieces.filter((p) => words(p.answer) < 8).length,
  };
}

/** Text boxes today's reader cannot see: words in blocks whose text appears in no old piece. */
function missedByOld(blocks: Block[], old: ProposalPiece[], labels: Map<number, Run>) {
  const oldText = norm(old.map((p) => `${p.question} ${p.answer}`).join(" "));
  let n = 0;
  let w = 0;
  const examples: string[] = [];
  for (const b of blocks) {
    const l = labels.get(b.id)?.label;
    if (l !== "answer" || b.pricing) continue;
    const t = norm(b.text);
    if (t.length < 40) continue;
    if (!oldText.includes(t.slice(0, 120))) {
      n++;
      w += words(b.text);
      if (examples.length < 3) examples.push(b.text.slice(0, 160));
    }
  }
  return { blocks: n, words: w, examples };
}

// ---------- judge ----------

const JUDGE_SYSTEM = `You check one piece that is about to go into TSI's answer library. TSI sells collections and revenue cycle services.
A good piece is a question (or heading) and TSI's answer that:
- answer_complete: holds TSI's whole answer to that question, not cut off and not missing a part the question asks for (judge from the text only),
- answer_only: holds nothing that belongs to another question, and no page legends, cover lines, page numbers, contents lines, form fields, signatures or buyer instructions,
- reusable: could help answer a similar question for another buyer.
Score each as true or false, and give a one-line reason for any false.`;

const JUDGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["answer_complete", "answer_only", "reusable", "reason"],
  properties: { answer_complete: { type: "boolean" }, answer_only: { type: "boolean" }, reusable: { type: "boolean" }, reason: { type: "string" } },
};

function sample<T>(xs: T[], n: number, seed: number): T[] {
  const a = [...xs];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

async function judge(p: Piece) {
  const answer = p.answer.length > 6000 ? `${p.answer.slice(0, 6000)}\n… (answer continues)` : p.answer;
  return chat(JUDGE, JUDGE_SYSTEM, `Section: ${p.section || "(none)"}\nQuestion or heading:\n${p.question}\n\nAnswer:\n${answer}`, JUDGE_SCHEMA, "verdict");
}

// ---------- main ----------

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const files = fs.readdirSync(FILES).filter((f) => f.endsWith(".docx") && (!ONLY || f.includes(ONLY))).sort();
  const summary: unknown[] = [];
  for (const [i, f] of files.entries()) {
    const file = path.join(FILES, f);
    const done = path.join(OUT, `${f}.json`);
    if (fs.existsSync(done)) {
      const { ai_pieces: _a, old_pieces: _o, ...row } = JSON.parse(fs.readFileSync(done, "utf8"));
      summary.push(row);
      continue;
    }
    const blocks = await blocksOf(file);
    let old: ProposalPiece[] = [];
    try {
      old = await readProposalDoc(file);
    } catch {
      old = [];
    }
    const oldPieces: Piece[] = old.map((p) => ({ question: p.question, section: p.section, answer: p.answer }));
    const { kind, labels } = await aiRead(blocks);
    const { pieces, unlabeled, out } = piecesFromLabels(blocks, labels);
    const oldJ = await Promise.all(sample(oldPieces, SAMPLE, i + 1).map(judge));
    const newJ = await Promise.all(sample(pieces, SAMPLE, i + 1).map(judge));
    const row = {
      file: f,
      blocks: blocks.length,
      pricing_blocks_withheld: blocks.filter((b) => b.pricing).length,
      document_kind: kind,
      unlabeled,
      left_out: out,
      old: measures(blocks, oldPieces),
      ai: measures(blocks, pieces),
      ai_words_old_missed: missedByOld(blocks, old, labels),
      judged: { old: oldJ, ai: newJ },
    };
    fs.writeFileSync(path.join(OUT, `${f}.json`), JSON.stringify({ ...row, ai_pieces: pieces, old_pieces: oldPieces }, null, 1));
    summary.push(row);
    console.log(`${f}: blocks ${blocks.length}, old ${row.old.pieces} pieces (${row.old.with_legend} legend), ai ${row.ai.pieces} (${row.ai.with_legend} legend), missed by old ${row.ai_words_old_missed.words} words, $${spentUsd.toFixed(2)}`);
  }
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify({ model: MODEL, judge: JUDGE, spent_usd: spentUsd, files: summary }, null, 1));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
