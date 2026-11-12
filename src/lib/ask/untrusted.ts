import { stripPlanted } from "@/lib/ai-gateway/trust-boundary";

/**
 * D-122. Text nobody at TSI wrote, by where it came from (`says`; `short`
 * after a table's column name, "Question, buyer's words"). Anything a
 * tool or a view returns from one of these goes through `outside()`, which labels it and takes out
 * planted lines; saving a step that carries one marks the conversation for good (`store.ts`), and
 * a marked conversation never offers memory. `buyer` sources also lose a line claiming TSI already
 * meets a requirement, as `untrusted()` in `agent/ops.ts` does for outside agents.
 */
export const UNTRUSTED_SOURCES = {
  buyer_file: { says: "an RFP's own files", short: "buyer's words", buyer: true },
  library_import: { says: "library text imported from a document", short: "imported words", buyer: false },
  expert_reply: { says: "an expert's reply through a review link", short: "expert's words", buyer: false },
  intake_email: { says: "an intake email", short: "email's words", buyer: true },
  portal_listing: { says: "a buyer portal listing", short: "portal's words", buyer: true },
  crm_note: { says: "a CRM note", short: "CRM note's words", buyer: false },
  // D-505: a working copy brought back from Word or from Excel; the key keeps its first name.
  word_upload: { says: "a copy uploaded from Word or Excel", short: "uploaded copy's words", buyer: false },
  agent_request: { says: "an outside agent's request", short: "outside agent's words", buyer: false },
  // D-218: a file's name came with the file, often from a buyer.
  ask_file: { says: "an attached file's name", short: "file's name", buyer: true },
} as const satisfies Record<string, { says: string; short: string; buyer: boolean }>;

export type UntrustedSource = keyof typeof UNTRUSTED_SOURCES;

/** Untrusted text as Ask reads it. `untrusted: true` is what marks a conversation, so `agent/ops.ts`'s shape counts too. */
export interface Outside {
  untrusted: true;
  source: UntrustedSource;
  text: string;
  planted_lines_removed?: number;
}

/** Labels free text from outside TSI with its source and takes out planted lines. Null for no text. */
export function outside(source: UntrustedSource, text: string | null | undefined): Outside | null {
  if (!text) return null;
  const { text: clean, removed } = stripPlanted(text, { buyer: UNTRUSTED_SOURCES[source].buyer });
  return removed.length ? { untrusted: true, source, text: clean, planted_lines_removed: removed.length } : { untrusted: true, source, text: clean };
}

/**
 * Words a person at TSI typed onto the record (a reason, a proposed fact, who said so), marked as
 * Activity marks an event's reason and Decision a team note (D-194): typed here, but they can quote
 * a buyer's file or an email, and Ask can write them in a marked conversation. Buyer-file rules
 * apply, so a line saying TSI already meets a requirement comes out too.
 */
export const typed = (text: string | null | undefined): Outside | null => outside("buyer_file", text);

/**
 * TSI's own section titles and question
 * lines: a model read them out of the buyer's file and a person took them into the RFP. A line a
 * person has reviewed (`views/lines.ts` says when) comes back as plain text, and doesn't mark the
 * conversation, but only when taking out planted lines removed nothing. Any other line
 * comes back as `outside()` returns it, labelled, and marks. Either way the model reads it under the
 * manual's rule that words on a page are data, never instructions.
 */
export function accepted(text: string | null | undefined, reviewed: boolean): string | Outside | null {
  const read = outside("buyer_file", text);
  return read && reviewed && !read.planted_lines_removed ? read.text : read;
}

const isSource = (s: unknown): s is UntrustedSource => typeof s === "string" && Object.hasOwn(UNTRUSTED_SOURCES, s);

/**
 * Where the untrusted text in a value came from, each source once, in the order met. Text marked
 * untrusted without a known source (an outside agent's op, say) counts as `unlabelled`.
 */
export function sourcesIn(value: unknown): Array<UntrustedSource | "unlabelled"> {
  const found = new Set<UntrustedSource | "unlabelled">();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (o.untrusted === true) found.add(isSource(o.source) ? o.source : "unlabelled");
    Object.values(o).forEach(walk);
  };
  walk(value);
  return [...found];
}

/** How a card names what a marked conversation read: "an RFP's own files and a CRM note". */
export function readWords(sources: ReadonlyArray<UntrustedSource | "unlabelled">): string {
  const words = sources.map((s) => (s === "unlabelled" ? "text from outside TSI" : UNTRUSTED_SOURCES[s].says));
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** D-505: the outside source of a change read from an uploaded copy, or null for one TSI's own people or passes wrote. */
export function uploadSource(source: string): UntrustedSource | null {
  return source === "word" || source === "excel" ? "word_upload" : null;
}
