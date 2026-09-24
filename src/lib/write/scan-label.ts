/**
 * Audit W-06. The Write list shows each question in a narrow column, so the words that tell
 * questions apart have to come first. This drops the opener RFPs repeat on every line ("The
 * application/solution/service…", "Describe how your company…", "The proponent must…") and keeps
 * the rest as written. Pure text work: nothing is rewritten, summarized or sent anywhere.
 */

const SUBJECT = String.raw`(?:application\/solution\/service|application|solution|service|system|platform|software|proponent|vendor|proposer|offeror|respondent|bidder|contractor|supplier|provider|consultant|firm|company|organi[sz]ation)`;

const LEADS: RegExp[] = [
  /^please\s+/i,
  // "Describe how your company ensures…" → "Ensures…"
  new RegExp(String.raw`^(?:describe|explain|detail|outline|demonstrate)\s+how\s+(?:your|the)\s+${SUBJECT}\s+`, "i"),
  // "Describe your company's ability to provide…" → "Provide…"
  new RegExp(String.raw`^(?:describe|explain|detail|outline)\s+(?:your|the)\s+${SUBJECT}['’]s\s+(?:ability|capability|capacity)\s+to\s+`, "i"),
  // "The proponent must host…" → "Host…"; "The solution supports…" → "Supports…". Not "The proponent's…".
  new RegExp(String.raw`^(?:the\s+|your\s+)?${SUBJECT}\s+(?!['’]s\b)`, "i"),
  /^(?:must|shall|should|will|can|is required to|is able to|has the ability to)\s+(?:be able to\s+|have the ability to\s+)?/i,
  /^(?:the\s+)?ability\s+to\s+/i,
];

/** The question with its repeated opener dropped, first letter capitalized. Falls back to the text as given. */
export function scanLabel(text: string): string {
  let out = text.trim();
  for (const lead of LEADS) {
    const next = out.replace(lead, "");
    // Never strip down to nothing, or to a fragment too short to read.
    if (next !== out && next.trim().length >= 12) out = next.trim();
  }
  return out.charAt(0).toUpperCase() + out.slice(1);
}
