import { applyChange, editChanges, type EditChange } from "@/lib/library/edit-diff";
import { plainText } from "@/lib/text/rich";
import { normalizeText, restoreMarkers, shortenMarkers, textForMode } from "./word-tags";

/**
 * D-505. An answer edited in an Excel cell comes back as plain words: a cell holds no bold, no
 * list and no table. Each edit is placed onto the answer's own formatted words, word by word, so
 * bold, lists and tables stay wherever the words did not change. When an edit cannot be placed
 * exactly, the change keeps the cell's plain words and says the formatting would be lost.
 */

/** Said on a change whose Excel words could not be placed onto the answer's formatting. */
export const FORMATTING_LOST = "Formatting in Signet will be lost if you accept this: Excel keeps plain words only.";

export interface Placed {
  /** The answer's words with the edit in them, with the full citation markers. */
  text: string;
  /** True when the edit could not be placed, so the text is the cell's plain words. */
  formatting_lost: boolean;
}

/**
 * `answer`: the answer's words as stored (full markers, marks and lists). `wrote`: what the working
 * copy's cell held when it went out. `back`: what the cell holds now.
 */
export function placeEdit(answer: string, wrote: string, back: string): Placed {
  const short = shortenMarkers(answer);
  let placed = short;
  for (const change of editChanges(wrote, back)) placed = placeOne(placed, change);
  // Placed only when the formatted words now read, as a cell, exactly as the cell came back.
  if (sameCell(textForMode(plainText(placed), "w"), back)) return { text: restoreMarkers(placed, answer), formatting_lost: false };
  return { text: restoreMarkers(normalizeText(back), answer), formatting_lost: true };
}

/**
 * One change onto the formatted words. A change's anchor words can run across a mark the cell does
 * not show ("TSI encrypts" against "**TSI** encrypts"), so when the whole change finds no place, the
 * words it keeps on either side are dropped one at a time until it does. The check in placeEdit
 * decides whether the result is right.
 */
function placeOne(body: string, change: EditChange): string {
  for (const c of narrower(change)) {
    const out = applyChange(body, c);
    if (out !== body) return out;
  }
  return body;
}

const LEAD = /^\S+\s+/;
const TRAIL = /\s+\S+$/;

/** The change itself, then the same change with each shared leading, then trailing, word taken off. */
function narrower(change: EditChange): EditChange[] {
  const out = [change];
  for (const [cut, edge] of [[LEAD, (s: string) => s.match(LEAD)?.[0]], [TRAIL, (s: string) => s.match(TRAIL)?.[0]]] as const) {
    let { from, to } = change;
    for (;;) {
      const a = edge(from);
      if (!a || a !== edge(to) || !from.replace(cut, "").trim()) break;
      from = from.replace(cut, "");
      to = to.replace(cut, "");
      out.push({ from, to });
    }
  }
  return out;
}

/** Two cells that hold the same words, whatever Excel did to line endings and trailing spaces. */
export const sameCell = (a: string, b: string) => normalizeText(a).replace(/\s+/g, " ") === normalizeText(b).replace(/\s+/g, " ");
