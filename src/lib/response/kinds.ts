/**
 * The response outline's vocabulary: what TSI sends (deliverables) and what an outline item is.
 * One list for the outline editor, Ask's outline ops, the outline read and its eval, so they cannot drift.
 * Owned by the response outline module (src/lib/response).
 */

/** What TSI sends: its own Word narrative, a buyer's workbook or form, a supporting document, a portal, a Library file. */
export const DELIVERABLE_KINDS = [
  "narrative_word",
  "buyer_spreadsheet",
  "supporting_document",
  "buyer_form",
  "portal",
  "library_file",
] as const;
export type DeliverableKind = (typeof DELIVERABLE_KINDS)[number];

/** An outline item: a heading in our document, a place TSI writes, a fixed part, or one question with many answer cells. */
export const OUTLINE_ITEM_KINDS = [
  "section",
  "answer",
  "fixed_part",
  "grid",
] as const;
export type OutlineItemKind = (typeof OUTLINE_ITEM_KINDS)[number];

/** What a fixed part is. */
export const FIXED_PART_TYPES = [
  "cover_letter",
  "title_page",
  "table_of_contents",
  "executive_summary",
  "form",
  "exhibit",
  "matrix",
  "attachment",
  "page_break",
  "other",
] as const;
export type FixedPartType = (typeof FIXED_PART_TYPES)[number];
