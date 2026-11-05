/**
 * Client-safe (no db): a file's role in an RFP. A file is either part of the RFP (read for requirements and fields) or
 * background (an earlier round, a buyer report, a past bid, a contract): never read for requirements and never retyped by
 * the inventory, but Ask can read and cite it. No column holds the role. A background file is `version_status = "reference"`,
 * which the reads, the context and the inventory already leave out, and its kind is `document_type`. The year of an earlier
 * round rides on the `package_item.corrected` event (see `roundOf` in corrections.ts).
 */
export const BACKGROUND_KINDS = ["earlier_round", "buyer_report", "past_bid", "contract", "background", "keep_unread"] as const;
export type BackgroundKind = (typeof BACKGROUND_KINDS)[number];

export const RFP_FILE_TYPES = ["solicitation", "questionnaire", "pricing_form", "submission_form", "addendum", "terms", "attachment", "unknown"] as const;

export const KIND_WORDS: Record<BackgroundKind, string> = {
  earlier_round: "Earlier round",
  buyer_report: "Buyer report",
  past_bid: "Past bid",
  contract: "Past contract",
  background: "Other background",
  keep_unread: "Kept without reading",
};

/** D-283: a file kept with the RFP that Signet never reads: no text, so Ask and drafting never see it. */
export const KEEP_UNREAD = "keep_unread";

export const isKind = (t: string): t is BackgroundKind => (BACKGROUND_KINDS as readonly string[]).includes(t);

/** Background is the stored "reference" version; a file is read for requirements only when it isn't. */
export const isBackground = (f: { version_status: string }): boolean => f.version_status === "reference";

/** The kind of a background file, or null for a file that is part of the RFP. The older "reference" and "tsi_prior_response" types read as Other background and Past bid. */
export function backgroundKind(f: { document_type: string; version_status: string }): BackgroundKind | null {
  if (!isBackground(f)) return null;
  if (isKind(f.document_type)) return f.document_type;
  return f.document_type === "tsi_prior_response" ? "past_bid" : "background";
}

/** "Earlier round · 2023", the Version cell of a background file. */
export function kindLine(kind: BackgroundKind, round: number | null | undefined): string {
  return kind === "earlier_round" && round ? `${KIND_WORDS[kind]} · ${round}` : KIND_WORDS[kind];
}

export const ROUND_MIN = 1990;
export const ROUND_MAX = 2100;
export const validRound = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= ROUND_MIN && n <= ROUND_MAX;

/**
 * The type and version a correction leaves, so the two never disagree. A background kind makes the file background; the
 * background version with an RFP type gets the plain background kind; moving a background file back to the RFP clears its
 * kind to unknown, so the inventory types it again.
 */
export function settleRole(row: { document_type: string; version_status: string }, given: { document_type?: string | null; version_status?: string | null }): { document_type: string; version_status: string } {
  const type = given.document_type ?? row.document_type;
  const version = given.version_status ?? row.version_status;
  if (isKind(type) && given.document_type != null) return { document_type: type, version_status: "reference" };
  if (version === "reference" && given.version_status != null) return { document_type: isKind(type) ? type : "background", version_status: "reference" };
  if (isBackground(row) && version !== "reference" && given.document_type == null && (isKind(type) || type === "reference" || type === "tsi_prior_response")) return { document_type: "unknown", version_status: version };
  return { document_type: type, version_status: version };
}

/** Add files: one kind per picked file, in the order the files are sent ("" for a file that is part of the RFP), and one year for the batch. */
export const KIND_FIELD = "file_kind";
export const ROUND_FIELD = "file_round";
