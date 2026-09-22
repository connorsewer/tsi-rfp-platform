import { z } from "zod";
import { LOCATOR_TYPE, SOURCE_OBJECT_TYPE, SUPPORT_CLASS } from "./enums";

/**
 * Two shapes, on purpose (plan §5b rule 2):
 *
 * - `SourceLocator` is what a model may emit: where the evidence is. No ids,
 *   no timestamps, no actor. Every task-output schema cites with this.
 * - `SourceReference` is the persisted row (vault SourceReference.schema.json).
 *   The app mints `source_reference_id`, `captured_at`, `captured_by`.
 */

export const SourceLocatorSchema = z.object({
  source_object_type: z.enum(SOURCE_OBJECT_TYPE),
  /** package_item_id, content_item_id, etc. Must be an id the task was given. */
  source_object_id: z.string().min(1),
  locator_type: z.enum(LOCATOR_TYPE),
  /** Human-readable: "page 7", "sheet Security row 12", "section 3.2". */
  locator_value: z.string().min(1),
  /** Short excerpt that supports the claim. Under 300 chars. */
  evidence_text: z.string().max(600).nullable(),
});
export type SourceLocator = z.infer<typeof SourceLocatorSchema>;

export const SourceReferenceSchema = SourceLocatorSchema.extend({
  source_reference_id: z.string().uuid(),
  checksum: z.string().nullable(),
  captured_at: z.string().datetime(),
  captured_by: z.string().min(1),
});
export type SourceReference = z.infer<typeof SourceReferenceSchema>;

/** One cited claim inside a draft. Used by drafting output and the citation check. */
export const CitedClaimSchema = z.object({
  claim_text: z.string().min(1),
  /** Ids from the frozen retrieval source set. Never anything else. */
  source_ids: z.array(z.string().min(1)),
  support_class: z.enum(SUPPORT_CLASS),
});
export type CitedClaim = z.infer<typeof CitedClaimSchema>;
