/**
 * The buyer's own numbers, read off the page by code (parsing step 1). A label is what the RFP
 * prints in front of an item: "4.3.2", "1.", "a.", "(iv)", "Q12", "M-3", "Section 7.1". The model
 * never supplies one; when the page prints none, a passage has none.
 */

export interface LeadingLabel {
  /** The number as a person says it: parentheses and the trailing "." or ")" dropped ("(b)" is "b", "1." is "1"). */
  label: string | null;
  /** A bullet marker ("•", "-"): starts a list item, carries no number. */
  bullet: boolean;
  /** Where the words after the marker and its spacing start. */
  end: number;
}

/** The private-use range is where Symbol and Wingdings bullets land when a PDF has no Unicode for them. */
const BULLETS = "•●○■□▪◦·‣⁃–—\\-*➢➤►▶✓✔\\uE000-\\uF8FF";
const BULLET = new RegExp(`^[${BULLETS}](?=\\s|$)`, "u");
/** "1." "1)" "4.3.2" "4.3.2." "10." Up to three digits a part, so years and amounts never match. */
const NUMBERED = /^(\d{1,3}(?:\.\d{1,3}){0,5})([.)])?(?=\s|$)/;
/** "a." "B)" "iv." "IV)" */
const LETTERED = /^([A-Za-z]|[ivxlc]{2,6}|[IVXLC]{2,6})([.)])(?=\s|$)/;
/** "(b)" "(iv)" "(12)" */
const PARENTHESISED = /^\((\d{1,3}|[A-Za-z]|[ivxlc]{2,6}|[IVXLC]{2,6})\)(?=\s|$)/;
/** "Q12" "M-3" "REQ-4.1" "NFR 2" is not one (a space), "FR-12:" is. Only prefixes RFPs use for item numbers, so "W-9" and "COVID-19" never match. */
const PREFIXED = /^((?:Q|M|R|T|F|N|S|C|D|TR|FR|NFR|MR|SR|RQ|REQ|QA|TQ|SQ)-?\d{1,3}(?:\.\d{1,3}){0,4}[a-z]?)([.:)])?(?=\s|$)/;
/** "Section 7.1" "ARTICLE IV" "Part B" */
const SECTION = /^((?:Section|SECTION|Article|ARTICLE|Part|PART)\s+(?:\d{1,3}(?:\.\d{1,3}){0,4}|[IVXLC]{1,6}|[A-Z]))([.:)])?(?=\s|$)/;

/** The next non-space character after `at`, or "" at the end. */
function nextChar(text: string, at: number): string {
  const m = /\S/.exec(text.slice(at));
  return m ? m[0] : "";
}

const isLower = (ch: string) => ch !== "" && ch === ch.toLowerCase() && ch !== ch.toUpperCase();

function afterSpace(text: string, at: number): number {
  let i = at;
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

/**
 * The label printed at the start of `text`, if any. Ambiguous shapes need the words after them to
 * look like the start of an item: "1.5 million" is a number in a sentence, "1.5 Scope" is a label;
 * "Section 119.07, F.S." is a citation, "Section 7 Pricing" a label.
 */
export function leadingLabel(text: string): LeadingLabel | null {
  const b = BULLET.exec(text);
  if (b) return { label: null, bullet: true, end: afterSpace(text, b[0].length) };

  const n = NUMBERED.exec(text);
  if (n) {
    const dotted = n[1].includes(".");
    const punct = n[2];
    // A bare whole number ("12 months") is never a label; a dotted one without a trailing mark must lead into words that start an item.
    if (punct || (dotted && !isLower(nextChar(text, n[0].length)))) return { label: n[1], bullet: false, end: afterSpace(text, n[0].length) };
  }
  const p = PARENTHESISED.exec(text);
  if (p) return { label: p[1], bullet: false, end: afterSpace(text, p[0].length) };
  const l = LETTERED.exec(text);
  // "U.S." and "e.g." never match: the mark must be followed by a space.
  if (l) return { label: l[1], bullet: false, end: afterSpace(text, l[0].length) };
  const q = PREFIXED.exec(text);
  if (q && (q[2] || !isLower(nextChar(text, q[0].length)))) return { label: q[1], bullet: false, end: afterSpace(text, q[0].length) };
  const s = SECTION.exec(text);
  if (s && (s[2] || !isLower(nextChar(text, s[0].length)))) return { label: s[1].replace(/\s+/g, " "), bullet: false, end: afterSpace(text, s[0].length) };
  return null;
}

/**
 * `text` is nothing but a list marker: a "1." or "•" a PDF draws as its own object. Bonfire exports
 * draw every item number this way, after the page's prose, at the height of its item (FAU, 13 Oct).
 */
export function bareMarker(text: string): LeadingLabel | null {
  const t = text.trim();
  if (!t || t.length > 16) return null;
  const found = leadingLabel(t);
  if (!found || found.end < t.length) return null;
  // A lone whole number is a page number or a table cell, not a marker.
  if (!found.bullet && /^\d+$/.test(t)) return null;
  return found;
}
