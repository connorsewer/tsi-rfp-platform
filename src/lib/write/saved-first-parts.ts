import { diffWords } from "diff";
import type { DiffPart } from "@/lib/export/changes-view";
import { plainText } from "@/lib/text/rich";
import { stripMarkers } from "@/lib/write/citations";

/**
 * D-430. What the newer version changed against the version the person opened, word by word, in plain words: the
 * person reads it to carry those changes into their own words by hand. Citations and formatting are left out, since
 * they are not typed from this list. With nothing opened (writing where no version existed) every word reads as added.
 */
export function savedFirstParts(opened: string, theirs: string): DiffPart[] {
  const words = (t: string) => stripMarkers(plainText(t)).trim();
  return diffWords(words(opened), words(theirs)).map((d) => ({ kind: d.added ? "add" : d.removed ? "del" : "same", text: d.value }));
}

/** The typed words already are the newer version's, so there is nothing to tell (D-430). */
export const sameWords = (a: string, b: string) => stripMarkers(plainText(a)).replace(/\s+/g, " ").trim() === stripMarkers(plainText(b)).replace(/\s+/g, " ").trim();
