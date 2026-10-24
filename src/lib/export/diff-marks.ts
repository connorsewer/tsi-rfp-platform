import { inlineMarks } from "@/lib/text/rich";
import type { DiffPart } from "./changes-view";

/** A stretch of a redline in one kind and one look. */
export type MarkedPart = DiffPart & { bold: boolean; italic: boolean };

/**
 * D-277: a redline's parts with the light marks read, not printed: the asterisks go and their words
 * show bold or italic. Kept and added words read as the new words mark them, removed words as the old.
 */
export function markedParts(parts: DiffPart[]): MarkedPart[] {
  const before = parts.filter((p) => p.kind !== "add").map((p) => p.text).join("");
  const after = parts.filter((p) => p.kind !== "del").map((p) => p.text).join("");
  const [old, now] = [inlineMarks(before), inlineMarks(after)];
  const out: MarkedPart[] = [];
  let [i, j] = [0, 0];
  for (const p of parts) {
    for (const ch of p.text) {
      const [m, at] = p.kind === "del" ? [old, i] : [now, j];
      if (p.kind !== "add") i += ch.length;
      if (p.kind !== "del") j += ch.length;
      if (m.hidden[at]) continue;
      const look = { kind: p.kind, bold: m.bold[at], italic: m.italic[at] };
      const prev = out.at(-1);
      if (prev && prev.kind === look.kind && prev.bold === look.bold && prev.italic === look.italic) prev.text += ch;
      else out.push({ ...look, text: ch });
    }
  }
  return out;
}
