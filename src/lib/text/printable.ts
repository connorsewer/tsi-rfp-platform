/**
 * The RFP's words as a Word file can print them. A PDF with no Unicode for a Symbol or Wingdings
 * bullet hands it over in the private-use range (U+F0B7), and Poppins draws that as an empty box;
 * Calibri's "ti" and "tf" ligatures come out as "Ɵ" and "ƞ" ("documentaƟon"). Read-time only: the
 * stored words stay as the file gave them.
 */

/** The marks PDFs most often carry this way, by their Symbol or Wingdings code. Any other is dropped. */
const MARKS: Record<string, string> = { "": "•", "": "▪", "": "■", "": "➢", "": "❖", "": "✓", "": "☐" };
const PRIVATE = /[-]/g;

export function printable(text: string): string {
  if (!/[-Ɵƞ]/.test(text)) return text;
  const out = text
    // Only inside a word: "CerƟfied", "plaƞorms".
    .replace(/(?<=\p{L})Ɵ|Ɵ(?=\p{Ll})/gu, "ti")
    .replace(/(?<=\p{L})ƞ(?=\p{Ll})/gu, "tf")
    // A mark at either end opens or closes nothing ("Organizational Overview "); one between words is the RFP's next item.
    .replace(/^[\s-]+|[\s-]+$/g, (m) => m.replace(PRIVATE, "").replace(/\s+/g, ""))
    .replace(PRIVATE, (c) => MARKS[c] ?? "");
  return out.replace(/ {2,}/g, " ");
}
