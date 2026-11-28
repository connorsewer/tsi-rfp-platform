/**
 * D-567. The words a response outline is built from, in one place: what an item in an outline is,
 * what a fixed part holds, and what kind of document each deliverable is. The outline, the reader that
 * proposes one, and the export all read these lists, so a kind is added here and nowhere else.
 */

/**
 * An item in a deliverable's outline.
 * - section: a heading in the response, with items under it.
 * - answer: a place TSI writes, which covers RFP rows.
 * - fixed_part: a part with set content, such as a cover letter or a form.
 * - grid: a buyer's table with cells to fill.
 */
export const OUTLINE_ITEM_KINDS = ["section", "answer", "fixed_part", "grid"] as const;
export type OutlineItemKind = (typeof OUTLINE_ITEM_KINDS)[number];

/**
 * What a fixed part holds. A matrix is the compliance matrix; an attachment is a buyer's file sent back
 * as it is, such as a signed addendum acknowledgement; a lead-in is the buyer's own paragraph printed
 * above the answers it introduces; other is a part no type here names, such as a claim of
 * confidentiality. A form, in a narrative, is the line that says an answer is on the buyer's form.
 */
export const FIXED_PART_TYPES = ["cover_letter", "title_page", "table_of_contents", "executive_summary", "form", "exhibit", "matrix", "attachment", "lead_in", "page_break", "other"] as const;
export type FixedPartType = (typeof FIXED_PART_TYPES)[number];

/**
 * A document the buyer asks TSI to send.
 * - narrative_word: the response TSI writes, as a Word file.
 * - buyer_spreadsheet: a workbook the buyer gave, filled in.
 * - supporting_document: another Word file TSI writes, such as a security plan.
 * - buyer_form: a form the buyer gave, filled in.
 * - portal: answers typed into the buyer's portal.
 * - library_file: a file from the Library sent as it is, such as an insurance certificate.
 */
export const DELIVERABLE_KINDS = ["narrative_word", "buyer_spreadsheet", "supporting_document", "buyer_form", "portal", "library_file"] as const;
export type DeliverableKind = (typeof DELIVERABLE_KINDS)[number];

/** D-575: the documents TSI writes as Word files, so they print in a document format. A buyer's file keeps its own. */
export const FORMATTED_KINDS: readonly DeliverableKind[] = ["narrative_word", "supporting_document"];
