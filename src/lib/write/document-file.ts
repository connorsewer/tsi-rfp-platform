import type { DocumentAnswer, DocumentHeading, DocumentLeadIn, DocumentSection } from "./document";

/**
 * D-590. Draft › Document, one file at a time. A pure read over the page `documentOf` made, so the page,
 * Ask's view of it and the page-wide acts (Draft all, Approve N clean, Word) all start from the one walk,
 * and choosing a file needs no new read.
 */

/** A file the RFP's questions came from, as the File menu lists it; `NO_FILE` for questions from none. */
export interface DocumentFile {
  id: string;
  name: string;
  /** How many questions came from it. */
  questions: number;
}

type Block = DocumentHeading | DocumentLeadIn | DocumentAnswer;

/**
 * The page with only `file`'s questions, each under the headings the walk over every row gave it, so a heading
 * a person added keeps its questions. A heading stays while a question it holds stays; a lead-in stays with the
 * question it introduces; a section with none of the file's questions goes. Its counts are of what stays.
 */
export function sectionsOfFile(sections: readonly DocumentSection[], file: string): DocumentSection[] {
  return sections.flatMap((s) => {
    const blocks = keptBlocks(s.blocks, file);
    const answers = blocks.filter((b): b is DocumentAnswer => b.kind === "answer");
    if (!answers.length) return [];
    return [{ ...s, blocks, total: answers.length, drafted: answers.filter((a) => a.item).length, mine: answers.some((a) => a.mine) }];
  });
}

/** A file the menu lists, else null: an old link's file is the whole page. */
export function chosenFile(files: readonly DocumentFile[], file: string | null | undefined): string | null {
  return file && files.length > 1 && files.some((f) => f.id === file) ? file : null;
}

function keptBlocks(blocks: readonly Block[], file: string): Block[] {
  const keep = blocks.map((b) => b.kind === "answer" && b.file === file);
  // From the end. A lead-in stays when the block right after it is a kept question. A heading stays when a kept
  // question comes after it before the next heading at its level or above: `after` holds the levels of what is
  // kept further down, a question as the deepest, and a heading takes off what it holds.
  let after: number[] = [];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b.kind === "answer" && keep[i]) after.push(Infinity);
    if (b.kind === "lead_in") keep[i] = blocks[i + 1]?.kind === "answer" && keep[i + 1];
    if (b.kind === "heading") {
      keep[i] = after.some((level) => level > b.level);
      after = after.filter((level) => level <= b.level);
      if (keep[i]) after.push(b.level);
    }
  }
  return blocks.filter((_, i) => keep[i]);
}
