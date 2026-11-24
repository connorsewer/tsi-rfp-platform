import type { PROPOSAL_BLOCK_LABEL } from "@/lib/ai-gateway/task-schemas";
import type { ProposalPiece } from "@/lib/retrieve/import/proposals";
import type { ProposalBlock } from "./hold-back";

/** What the model says each block of a submitted proposal is (AI-TASK-053). */
export type BlockLabel = (typeof PROPOSAL_BLOCK_LABEL)[number];

/** A run of consecutive blocks with one label, as the model gives it. `run` tells two runs with the same label apart. */
export interface Labelled {
  label: BlockLabel;
  run: string;
}

/**
 * The pieces, from the labels: the app copies the file's words, the model only says what each block
 * is. A question (or a heading that starts a narrative piece) opens a piece; the answer blocks after it
 * are its answer. Answers under a group heading with no question form a piece named by the group
 * heading. Two answer rows of one table are two pieces: each row holds its own question cell.
 * A held block, and a block with no label, is never part of a piece.
 */
export function assemblePieces(blocks: ProposalBlock[], labelOf: (b: ProposalBlock) => Labelled | undefined): ProposalPiece[] {
  const pieces: ProposalPiece[] = [];
  let section = "";
  let open: { kind: ProposalPiece["kind"]; question: string; section: string; parts: string[]; run: string; fromSection: boolean; lastTable?: number } | null = null;
  const flush = () => {
    if (open?.parts.length) pieces.push({ kind: open.kind, question: open.question, section: open.section, answer: open.parts.join("\n").trim(), ordinal: pieces.length + 1 });
    open = null;
  };
  for (const b of blocks) {
    const l = b.held ? undefined : labelOf(b);
    if (!l) continue;
    if (l.label === "question" || l.label === "heading") {
      if (open && !open.fromSection && open.run === l.run && !open.parts.length) open.question += `\n${b.text}`;
      else {
        flush();
        open = { kind: l.label === "question" ? "question" : "section", question: b.text, section, parts: [], run: l.run, fromSection: false };
      }
    } else if (l.label === "answer") {
      if (b.table && open?.parts.length && open.lastTable === b.table) flush();
      open ??= { kind: "section", question: section || "(no heading)", section, parts: [], run: "", fromSection: true };
      open.parts.push(b.text);
      open.lastTable = b.table;
    } else if (l.label === "group_heading" || b.kind === "sheet") {
      flush();
      section = b.text;
    }
  }
  flush();
  return pieces;
}
