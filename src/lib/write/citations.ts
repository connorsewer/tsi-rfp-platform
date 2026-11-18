/**
 * WO-UI-07. Pure text work for an answer body: citation markers to ranks, and
 * flagged phrases to marks. Raw content item ids never render.
 */

/** The model writes `[<content_item_id>; <content_item_id>]` after a sentence. */
const MARKER = /\[([0-9a-f]{8}-[0-9a-f-]{27}(?:\s*[;,]\s*[0-9a-f]{8}-[0-9a-f-]{27})*)\]/g;

export interface CitationTarget {
  content_item_id: string;
  /** Rank in the frozen set, or null when the id is outside it (or the snapshot wasn't recorded). */
  rank: number | null;
}

export type BodySegment = { kind: "text"; text: string } | { kind: "cite"; targets: CitationTarget[] };

/**
 * Splits a body into text and citation segments. Each marker becomes the ranks
 * of its ids in the frozen set; an id the set doesn't hold keeps rank null so the
 * pill can say "source" instead of a number.
 */
export function mapCitationMarkers(text: string, sourceSet: ReadonlyArray<{ content_item_id: string; rank: number }> | null | undefined): BodySegment[] {
  const rankById = new Map((sourceSet ?? []).map((s) => [s.content_item_id, s.rank] as const));
  const out: BodySegment[] = [];
  let last = 0;
  for (const match of text.matchAll(MARKER)) {
    const index = match.index ?? 0;
    if (index > last) out.push({ kind: "text", text: text.slice(last, index) });
    const targets = match[1]
      .split(/[;,]/)
      .map((id) => id.trim())
      .filter(Boolean)
      .map((content_item_id) => ({ content_item_id, rank: rankById.get(content_item_id) ?? null }))
      // Change 15: a marker's numbers read in order (1 2 3, not 3 1 2); an id outside the set goes last.
      .sort((a, b) => (a.rank === null ? 1 : 0) - (b.rank === null ? 1 : 0) || (a.rank ?? 0) - (b.rank ?? 0));
    out.push({ kind: "cite", targets });
    last = index + match[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

/**
 * D-060. Splits text for the editor: each marker becomes a pill labelled with its
 * sources' ranks, and moves and deletes as one piece.
 */
export function citationAtoms(sourceSet: ReadonlyArray<{ content_item_id: string; rank: number }> | null | undefined) {
  const rankById = new Map((sourceSet ?? []).map((s) => [s.content_item_id, s.rank] as const));
  return (text: string): Array<string | { raw: string; label: string }> => {
    const out: Array<string | { raw: string; label: string }> = [];
    let last = 0;
    for (const m of text.matchAll(MARKER)) {
      const at = m.index ?? 0;
      if (at > last) out.push(text.slice(last, at));
      const ranks = m[1].split(/[;,]/).map((id) => rankById.get(id.trim()));
      out.push({ raw: m[0], label: ranks.every((r) => r !== undefined) ? [...ranks].sort((a, b) => a! - b!).join(", ") : "source" });
      last = at + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  };
}

/** Every content item a body cites, in first-cited order. Used to open the panel on the first source. */
export function citedIds(text: string): string[] {
  const seen: string[] = [];
  for (const match of text.matchAll(MARKER)) {
    for (const id of match[1].split(/[;,]/).map((s) => s.trim())) if (id && !seen.includes(id)) seen.push(id);
  }
  return seen;
}

/** The citation pills in reading order, numbered 1 to N for the 1 to 9 keys. */
export function citationOrder(segments: BodySegment[]): CitationTarget[] {
  const out: CitationTarget[] = [];
  for (const s of segments) if (s.kind === "cite") for (const t of s.targets) if (!out.some((o) => o.content_item_id === t.content_item_id)) out.push(t);
  return out.sort((a, b) => (a.rank === null ? 1 : 0) - (b.rank === null ? 1 : 0) || (a.rank ?? 0) - (b.rank ?? 0));
}

/** `unbacked`: a sentence no source was read as supporting, marked quietly for the reviewer. */
/** A check's mark on the words, or a comment's (D-204), which carries its thread. */
/** `blank`: a best guess's "[To confirm: …]" blank, which an expert fills (D-423). */
export type MarkTone = "contradicts" | "blocked" | "unbacked" | "comment" | "blank";
export type TextPiece = { text: string; mark?: MarkTone; detail?: string; thread?: string };

/**
 * Marks each flagged phrase where it appears verbatim, case-insensitive. A flag
 * whose claim is a paraphrase has no honest span, so it stays in Checks only.
 * Overlaps resolve to the earlier phrase; blocked wins a tie.
 */
export function markPhrases(text: string, phrases: ReadonlyArray<{ phrase: string; tone: MarkTone; detail?: string; thread?: string }>): TextPiece[] {
  const lower = text.toLowerCase();
  const hits: Array<{ start: number; end: number; tone: MarkTone; detail?: string; thread?: string }> = [];
  for (const p of phrases) {
    const needle = p.phrase.trim().toLowerCase();
    if (needle.length < 3) continue;
    let from = 0;
    for (;;) {
      const at = lower.indexOf(needle, from);
      if (at < 0) break;
      hits.push({ start: at, end: at + needle.length, tone: p.tone, detail: p.detail, ...(p.thread ? { thread: p.thread } : {}) });
      from = at + needle.length;
    }
  }
  hits.sort((a, b) => a.start - b.start || (a.tone === "blocked" ? -1 : 1));
  const out: TextPiece[] = [];
  let cursor = 0;
  for (const h of hits) {
    if (h.start < cursor) continue;
    if (h.start > cursor) out.push({ text: text.slice(cursor, h.start) });
    out.push({ text: text.slice(h.start, h.end), mark: h.tone, detail: h.detail, ...(h.thread ? { thread: h.thread } : {}) });
    cursor = h.end;
  }
  if (cursor < text.length || out.length === 0) out.push({ text: text.slice(cursor) });
  return out;
}

/** The pieces between two offsets of the text they were marked on, cut where a piece crosses an edge. */
export function clipPieces(pieces: readonly TextPiece[], from: number, to: number): TextPiece[] {
  const out: TextPiece[] = [];
  let at = 0;
  for (const p of pieces) {
    const start = at;
    const end = at + p.text.length;
    at = end;
    const a = Math.max(start, from);
    const b = Math.min(end, to);
    if (a < b) out.push({ ...p, text: p.text.slice(a - start, b - start) });
  }
  return out;
}

/**
 * Plain text shows each marker as "[1]" or "[1, 3]": the source's rank when the page
 * lists sources, otherwise first-cited order. `restore` puts the markers back into edited text,
 * so a reviewer can edit around the numbers without ever seeing an id.
 */
export function markersForEditing(text: string, sourceSet?: ReadonlyArray<{ content_item_id: string; rank: number }> | null): { text: string; restore: (edited: string) => string } {
  const number = new Map((sourceSet ?? []).map((s) => [s.content_item_id, s.rank] as const));
  let next = Math.max(0, ...number.values());
  for (const id of citedIds(text)) if (!number.has(id)) number.set(id, ++next);
  const markerByToken = new Map<string, string>();
  const shown = text.replace(MARKER, (marker, ids: string) => {
    const token = `[${[...new Set(ids.split(/[;,]/).map((id) => id.trim()).filter(Boolean))].map((id) => number.get(id)).join(", ")}]`;
    if (!markerByToken.has(token)) markerByToken.set(token, marker);
    return token;
  });
  return {
    text: shown,
    restore: (edited) => edited.replace(/\[\d+(?:, \d+)*\]/g, (token) => markerByToken.get(token) ?? token),
  };
}

/** An answer body for plain display: markers as "[1]", never ids. */
export function readableCitations(text: string): string {
  return markersForEditing(text).text;
}

/**
 * A flag's claim text can carry a citation marker, or the tail of one where the
 * checker split a sentence mid-marker. Neither may render.
 */
export function stripMarkers(text: string): string {
  return text
    .replace(MARKER, "")
    .replace(/(?:^|\s)\[?[0-9a-f]*(?:-[0-9a-f]+){2,}\]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const SPACED_MARKER = new RegExp(`[ \\t]*${MARKER.source}`, "g");

/**
 * D-334: the markers taken out as stripMarkers takes them, with the lines kept, for a page that draws
 * the answer's blocks (headings, Lead, lists, tables). stripMarkers runs everything onto one line, so a
 * "# " or Lead mark at the start made the whole answer one heading.
 */
export function stripMarkersKeepLines(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const lead = /^[ \t]*/.exec(line)![0];
      const rest = line.slice(lead.length).replace(SPACED_MARKER, "").replace(/(?:^|\s)\[?[0-9a-f]*(?:-[0-9a-f]+){2,}\]/g, "").replace(/[ \t]{2,}/g, " ").trim();
      return rest ? `${lead}${rest}` : "";
    })
    .join("\n")
    .trim();
}

/**
 * The phrase to mark for a flag: a number check quotes the exact number it read
 * at the start of its detail ("4,900 employees" is not…); otherwise the claim.
 */
export function flagPhrase(flag: { kind: string; claim_text: string; detail: string }): string {
  if (flag.kind === "number_check") {
    const quoted = /^\s*["“]([^"”]{2,80})["”]/.exec(flag.detail);
    if (quoted) return quoted[1];
  }
  return stripMarkers(flag.claim_text);
}

/**
 * The sentences the checks found no support for: new text, or read as saying
 * nothing about the claim. Matched without end punctuation, since a citation marker often sits
 * between the last word and the full stop. Reads that failed or sources that changed are left to
 * the Checks panel: those say nothing about the sentence itself.
 */
export function unbackedSentences(flags: ReadonlyArray<{ kind: string; verdict: string; claim_text: string; detail: string }>): Array<{ phrase: string; detail: string }> {
  return flags
    .filter((f) => f.kind === "citation_check" && f.verdict === "amber" && !/^Not checked|changed or was removed|out of date/.test(f.detail))
    .map((f) => ({ phrase: stripMarkers(f.claim_text).replace(/[.!?]+$/, ""), detail: f.detail.startsWith("New text") ? f.detail : `No source was read as backing this sentence. ${f.detail}` }));
}

/** Pills read in rank order ("1 2 3 6"); a source outside the frozen set goes last. */
export function byRank<T extends { rank: number | null }>(targets: T[]): T[] {
  return [...targets].sort((a, b) => (a.rank === null ? 1 : 0) - (b.rank === null ? 1 : 0) || (a.rank ?? 0) - (b.rank ?? 0));
}

/** A run of words and the sentence that ends it ("…since 1970." before a citation). The split keeps every character. */
export function splitLastSentence(text: string): [string, string] {
  const trimmed = text.replace(/\s+$/, "");
  const m = /^([\s\S]*[.!?]["”’)]*\s+)(\S[\s\S]*)$/.exec(trimmed);
  const cut = m ? m[1].length : 0;
  return [text.slice(0, cut), text.slice(cut)];
}
