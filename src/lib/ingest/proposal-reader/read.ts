import { SpendCeilingError, type AiGateway } from "@/lib/ai-gateway/contracts";
import { proposalBlockLabellerTask } from "@/lib/ai-gateway/tasks/proposal-block-labeller";
import { count } from "@/lib/format/count";
import { xlsxReader } from "@/lib/ingest/passages/office";
import { pdfReader } from "@/lib/ingest/passages/pdf";
import type { Passage } from "@/lib/ingest/passages/types";
import type { ProposalPiece } from "@/lib/retrieve/import/proposals";
import { assemblePieces, type Labelled } from "./assemble";
import { proposalBlocks } from "./blocks";
import { holdBack, masked, priceLeft, type ProposalBlock } from "./hold-back";

/**
 * D-552. A PDF or Excel proposal TSI sent, read by AI-TASK-053: the app cuts the file into blocks,
 * holds back every block with a price figure, masks the money left, and asks the model only what each
 * block is. The pieces copy the file's words. Any failure is returned as `fallback`, so the caller reads
 * the file with the rules reader instead: the AI reader never stops a proposal being added (D-545).
 */

/** Blocks per call, as measured on Nov 18. */
const PART = 200;
/** Blocks shown before a part, for context only. */
const CONTEXT = 12;
/** Calls at once. */
const AT_ONCE = 4;
/** The whole file's deadline. */
export const READ_DEADLINE_MS = 10 * 60_000;
const HEAD = 220;
const TAIL = 80;

const STYLE: Record<ProposalBlock["kind"], string> = { heading: "heading", sheet: "sheet", paragraph: "paragraph", list_item: "list-item", table_row: "table-row" };

/** One block as the model sees it. A held block shows nothing of its words. */
export function shownBlock(b: ProposalBlock): string {
  if (b.held) return `<b${b.id}|${STYLE[b.kind]}> [held back]`;
  const t = masked(b.text).replace(/\s+/g, " ");
  return `<b${b.id}|${STYLE[b.kind]}> ${t.length > HEAD + TAIL + 20 ? `${t.slice(0, HEAD)} … ${t.slice(-TAIL)} (${t.split(" ").length} words)` : t}`;
}

export interface AiProposalRead {
  pieces: ProposalPiece[];
  /** What the reader left out, in plain words, for the result line. */
  left_out: string[];
  ai_run_ids: string[];
}

export interface AiReadContext {
  gateway: Pick<AiGateway, "generate">;
  correlation_id: string;
  /** The person who added the file: the run is charged to them (D-182). */
  spend_owner: string;
  /** Sheets the rules reader already read (Excel): their rows are not sent. */
  skip_sheets?: ReadonlySet<string>;
  deadline_ms?: number;
}

/** Why the AI read gave way to the rules reader, in plain words for the result line. */
export type Fallback = { fallback: string };

export async function readProposalWithAi(filePath: string, file: { name: string; type: "pdf" | "workbook" }, ctx: AiReadContext): Promise<AiProposalRead | Fallback> {
  const deadline = Date.now() + (ctx.deadline_ms ?? READ_DEADLINE_MS);
  let passages: Passage[];
  try {
    const reader = file.type === "pdf" ? pdfReader({ scans: false, ocr: false }) : xlsxReader();
    passages = (await reader.read(filePath)).passages;
  } catch {
    return { fallback: "the file could not be cut into passages" };
  }
  if (ctx.skip_sheets?.size) passages = passages.filter((p) => !p.anchor.some((a) => "sheet" in a && ctx.skip_sheets!.has(a.sheet)));
  const { blocks, furniture } = proposalBlocks(passages);
  if (!blocks.length) return { pieces: [], left_out: [], ai_run_ids: [] };
  holdBack(blocks);
  const shown = blocks.map(shownBlock);
  // The last guard: no money and no figure beside a charge word leaves the app, whatever the rules above missed.
  if (blocks.some((b) => !b.held && priceLeft(masked(b.text)))) return { fallback: "a price figure was left in what would be sent" };

  const shownFile = { name: file.type === "pdf" ? "proposal.pdf" : "proposal.xlsx", type: file.type };
  const labels = new Map<number, Labelled>();
  const ai_run_ids: string[] = [];
  const ask = async (ids: number[]) => {
    if (Date.now() > deadline) throw new Error("deadline");
    const first = blocks.findIndex((b) => b.id === ids[0]);
    const context = blocks.slice(Math.max(0, first - CONTEXT), first);
    const text = [...(context.length ? ["Blocks before this part, for context only:", ...context.map(shownBlock), "", "This part:"] : []), ...ids.map((id) => shown[id - 1])].join("\n");
    const run = await ctx.gateway.generate(
      proposalBlockLabellerTask,
      // The file's name often names the client and the bid, so the model sees only its type.
      { file: shownFile, first_id: ids[0], last_id: ids[ids.length - 1], blocks: { source_object_type: "proposal_file", source_object_id: shownFile.name, text } },
      { rfp_id: null, correlation_id: ctx.correlation_id, spend_owner: ctx.spend_owner },
    );
    ai_run_ids.push(run.ai_run_id);
    if (run.output.status !== "ok" || !run.output.result) throw new Error("not ok");
    // Only ids this part asked about, each once: an id the model made up is refused.
    // Each asked id is tested against the runs, so a run the model gives as 1 to a trillion costs nothing.
    const at = ai_run_ids.length;
    for (const id of ids) {
      if (labels.has(id)) continue;
      const r = run.output.result.runs.find((r) => r.from <= id && id <= r.to);
      if (r) labels.set(id, { label: r.label, run: `${at}:${r.from}` });
    }
  };

  const parts: number[][] = [];
  for (let at = 0; at < blocks.length; at += PART) parts.push(blocks.slice(at, at + PART).map((b) => b.id));
  try {
    let next = 0;
    const worker = async () => {
      while (next < parts.length) {
        const part = parts[next++];
        await ask(part);
        // Ask once more for the ids a part left out, as the requirements read does.
        const gap = part.filter((id) => !labels.has(id));
        if (gap.length) await ask(gap);
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, parts.length) }, worker));
  } catch (e) {
    const why = e instanceof Error && e.message === "deadline" ? "it took longer than 10 minutes" : e instanceof SpendCeilingError ? "the spending limit was reached" : "the AI read did not finish";
    return { fallback: why };
  }

  const pieces = assemblePieces(blocks, (b) => labels.get(b.id));
  const held = blocks.filter((b) => b.held).length;
  const unlabelled = blocks.filter((b) => !b.held && !labels.has(b.id)).length;
  const left_out = [
    held ? `${count(held, "block")} with a price figure, never sent to the AI` : "",
    furniture ? `${count(furniture, "page header, footer or page number line")}` : "",
    unlabelled ? `${count(unlabelled, "block")} the AI gave no label` : "",
  ].filter(Boolean);
  return { pieces, left_out, ai_run_ids };
}
