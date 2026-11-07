/**
 * D-402, pure and client-safe: a choice row's words as a line shows them. The RFP's words often end on a blank to
 * fill ("Equal Pay Certificate under the name:"), so the line stops at the first colon and at about 80 characters.
 * A closing stop is dropped, since the line sits inside a sentence. The recorded words stay the RFP's own; this is
 * display only.
 */
export function choiceWords(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  const cut = (one.split(":")[0]!.trim() || one).replace(/[.;]+$/, "");
  if (cut.length <= 80) return cut;
  const short = cut.slice(0, 80);
  return `${short.slice(0, short.lastIndexOf(" ") > 40 ? short.lastIndexOf(" ") : 80).trimEnd()}…`;
}
