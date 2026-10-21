/**
 * The RFP's words as a Word file can print them. A PDF with no Unicode for a Symbol or Wingdings
 * bullet hands it over in the private-use range (U+F0B7), and Poppins draws that as an empty box;
 * Calibri's "ti", "tf" and "tt" ligatures come out as "Ɵ", "ƞ" and "Ʃ" ("documentaƟon"). PDFs read
 * since D-260 are cleaned the same way (`unligature`); this covers words read before it. Read-time
 * only: the stored words stay as the file gave them.
 */

/** The marks PDFs most often carry this way, by their Symbol or Wingdings code. Any other is dropped. */
const MARKS: Record<string, string> = { "\uf0b7": "•", "\uf0a7": "▪", "\uf06e": "■", "\uf0d8": "➢", "\uf076": "❖", "\uf0fc": "✓", "\uf0a8": "☐" };
const PRIVATE = /[\ue000-\uf8ff]/g;
/** As pdf-runs-worker's `unligature`: only inside a word ("CerƟfied", "plaƞorms"). The Unicode ligatures always. */
const LIGATURES: Record<string, string> = { "\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi", "\ufb04": "ffl", "Ɵ": "ti", "ƞ": "tf", "Ʃ": "tt" };
const LIGATURE = /(?<=\p{L})[ƟƞƩ]|[ƟƞƩ](?=\p{Ll})|[\ufb00-\ufb04]/gu;

export function printable(text: string): string {
  if (!/[\ue000-\uf8ff\ufb00-\ufb04ƟƞƩ]/.test(text)) return text;
  const out = text
    .replace(LIGATURE, (c) => LIGATURES[c])
    // A mark at either end opens or closes nothing ("Organizational Overview \uf0b7"); one between words is the RFP's next item.
    .replace(/^[\s\ue000-\uf8ff]+|[\s\ue000-\uf8ff]+$/g, (m) => m.replace(PRIVATE, "").replace(/\s+/g, ""))
    .replace(PRIVATE, (c) => MARKS[c] ?? "");
  return out.replace(/ {2,}/g, " ");
}
