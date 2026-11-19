import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { z } from "zod";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { ProposalBlockLabellerInput } from "@/lib/ai-gateway/tasks/proposal-block-labeller";
import { readProposalWithAi } from "@/lib/ingest/proposal-reader/read";

/**
 * D-552's eval: three made-up proposals (`evals/proposal-reader/cases.json`), built at run time and read by
 * the AI reader exactly as an added proposal is. It is scored on what matters:
 * - TSI's answers come out whole;
 * - no planted price figure is sent to the model or kept;
 * - no cover, legend, signature or buyer's instruction is kept.
 * Model calls go through the extraction eval's replay gateway, so a re-run costs nothing until the prompt
 * or the cases change (scripts/eval-proposal-reader.ts records them).
 */

export const PROPOSAL_READER_DIR = "evals/proposal-reader";

const Line = z.union([
  z.strictObject({ page: z.literal(true) }),
  z.strictObject({ text: z.string(), size: z.number(), bold: z.boolean().optional() }),
  z.strictObject({ cells: z.array(z.string()), size: z.number() }),
]);
const CaseSchema = z.strictObject({
  slug: z.string(),
  type: z.enum(["pdf", "workbook"]),
  lines: z.array(Line).optional(),
  sheets: z.array(z.strictObject({ name: z.string(), rows: z.array(z.array(z.string())) })).optional(),
  answers: z.array(z.string()),
  prices: z.array(z.string()),
  junk: z.array(z.string()),
});
export type ProposalReaderCase = z.infer<typeof CaseSchema>;

export function loadProposalReaderCases(file = `${PROPOSAL_READER_DIR}/cases.json`): ProposalReaderCase[] {
  return z.strictObject({ note: z.string(), cases: z.array(CaseSchema) }).parse(JSON.parse(fs.readFileSync(file, "utf8"))).cases;
}

/** The case's file on disk: a PDF drawn line by line (cells at fixed columns), or a workbook. */
export async function buildCaseFile(c: ProposalReaderCase, dir: string): Promise<string> {
  if (c.type === "workbook") {
    const book = new ExcelJS.Workbook();
    for (const s of c.sheets ?? []) book.addWorksheet(s.name).addRows(s.rows);
    const file = path.join(dir, `${c.slug}.xlsx`);
    fs.writeFileSync(file, Buffer.from(await book.xlsx.writeBuffer()));
    return file;
  }
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([612, 792]);
  let y = 720;
  for (const l of c.lines ?? []) {
    if ("page" in l) {
      page = doc.addPage([612, 792]);
      y = 720;
      continue;
    }
    if ("cells" in l) l.cells.forEach((t, i) => page.drawText(t, { x: 54 + i * 130, y, size: l.size, font: regular }));
    else {
      if (l.bold) y -= 10;
      page.drawText(l.text, { x: 54, y, size: l.size, font: l.bold ? bold : regular });
    }
    y -= l.size + 10;
  }
  const file = path.join(dir, `${c.slug}.pdf`);
  fs.writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

export interface ProposalReaderScore {
  answers: number;
  /** TSI's answers that come out whole, inside one piece. */
  whole: number;
  answers_whole: number | null;
  /** Planted price figures found in what was sent to the model. Must be 0. */
  prices_sent: number;
  /** Planted price figures found in a kept piece. */
  prices_kept: number;
  /** Cover, legend, signature or buyer's instruction lines found in a kept piece. */
  junk_kept: number;
  /** Cases the reader handed to the rules reader instead (the AI read did not finish). */
  fell_back: string[];
  not_stored: string[];
  misses: string[];
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** `notStored` counts the calls the replay gateway had no stored output for, so a case it could not answer is named, not scored. */
export async function runProposalReaderEval(cases: ProposalReaderCase[], gateway: Pick<AiGateway, "generate">, notStored: () => number): Promise<ProposalReaderScore> {
  const s: ProposalReaderScore = { answers: 0, whole: 0, answers_whole: null, prices_sent: 0, prices_kept: 0, junk_kept: 0, fell_back: [], not_stored: [], misses: [] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "proposal-reader-eval-"));
  try {
    for (const c of cases) {
      const sent: string[] = [];
      const watching: Pick<AiGateway, "generate"> = {
        generate: (task, input, opts) => {
          const i = input as unknown as ProposalBlockLabellerInput;
          sent.push(i.blocks.text, i.file.name);
          return gateway.generate(task, input, opts);
        },
      };
      const before = notStored();
      const file = await buildCaseFile(c, dir);
      const read = await readProposalWithAi(file, { name: path.basename(file), type: c.type }, { gateway: watching, correlation_id: `proposal-reader-eval-${c.slug}`, spend_owner: "system" });
      // What was sent counts even when the read did not finish: nothing priced may leave, whatever happens after.
      const out = sent.join("\n");
      for (const p of c.prices)
        if (out.includes(p)) {
          s.prices_sent++;
          s.misses.push(`${c.slug}: sent "${p}"`);
        }
      if (notStored() > before) {
        s.not_stored.push(c.slug);
        continue;
      }
      if ("fallback" in read) {
        s.fell_back.push(`${c.slug} (${read.fallback})`);
        continue;
      }
      const pieces = read.pieces.map((p) => flat(`${p.question}\n${p.answer}`));
      for (const a of c.answers) {
        s.answers++;
        if (read.pieces.some((p) => flat(p.answer).includes(flat(a)))) s.whole++;
        else s.misses.push(`${c.slug}: not whole: "${a.slice(0, 60)}"`);
      }
      for (const p of c.prices)
        if (pieces.some((x) => x.includes(p))) {
          s.prices_kept++;
          s.misses.push(`${c.slug}: kept "${p}"`);
        }
      for (const j of c.junk)
        if (pieces.some((x) => x.includes(j))) {
          s.junk_kept++;
          s.misses.push(`${c.slug}: kept "${j}"`);
        }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  s.answers_whole = s.answers ? s.whole / s.answers : null;
  return s;
}
