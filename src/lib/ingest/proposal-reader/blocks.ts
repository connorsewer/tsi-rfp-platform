import type { Passage } from "@/lib/ingest/passages/types";
import type { ProposalBlock } from "./hold-back";

/**
 * D-552. A submitted proposal's passages (the app's own readers cut them, D-187) as the blocks the AI
 * reader labels. Page furniture is left out. A PDF heading's level is the rank of its type size among
 * the file's headings. A workbook's sheet name comes before its rows as a block of its own, and each
 * sheet's rows are one table. Consecutive table rows in a PDF are one table.
 */
export function proposalBlocks(passages: Passage[]): { blocks: ProposalBlock[]; furniture: number } {
  const sizes = [...new Set(passages.filter((p) => p.shape === "heading").map((p) => p.style.size ?? 0))].sort((a, b) => b - a);
  const blocks: ProposalBlock[] = [];
  const add = (b: Omit<ProposalBlock, "id">) => blocks.push({ id: blocks.length + 1, ...b });
  let furniture = 0;
  let tables = 0;
  let lastTableKey: string | null = null;
  for (const p of passages) {
    if (p.shape === "furniture") {
      furniture++;
      continue;
    }
    const text = p.text.replace(/\t+/g, " | ").trim();
    if (!text) continue;
    const sheet = p.anchor.find((a): a is { sheet: string; row: number; cols: number[] } => "sheet" in a)?.sheet;
    if (p.shape === "table_row") {
      const key = sheet ? `sheet:${sheet}` : "pdf";
      if (key !== lastTableKey) {
        tables++;
        if (sheet) add({ kind: "sheet", text: sheet, level: 1 });
      }
      lastTableKey = key;
      add({ kind: "table_row", text, level: 99, table: tables });
      continue;
    }
    lastTableKey = null;
    if (p.shape === "heading") add({ kind: "heading", text, level: p.style.level ?? Math.min(6, sizes.indexOf(p.style.size ?? 0) + 1) });
    else add({ kind: p.shape, text, level: 99 });
  }
  return { blocks, furniture };
}
