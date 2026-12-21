import { z } from "zod";

/**
 * The keys of `content_items.metadata` that retrieval reads, written down once. Search,
 * drafting and the library counts read them straight from the JSON in SQL (`'$.refine.duplicate_of'`),
 * so a misspelt path or a value of the wrong shape doesn't fail: it quietly turns a filter off.
 * The schema checks the shapes (the library health check counts entries that break it); the paths
 * list is what every `'$.…'` read of these keys must use (metadata-contract.test.ts scans the code).
 * Every object is loose: other keys may sit beside these.
 */
const RetrievalMetadata = z
  .object({
    /** D-027 refine pass (refine.ts RefineState). */
    refine: z
      .object({
        content_hash: z.string().optional(),
        quality: z.array(z.enum(["empty", "pointer_only", "placeholder"])).optional(),
        duplicate_of: z.string().optional(),
        conflicts_with: z.array(z.object({ id: z.string(), probability: z.number() }).loose()).optional(),
      })
      .loose()
      .optional(),
    enrichment: z
      .object({
        content_hash: z.string().optional(),
        summary: z.string().nullish(),
        client_specific: z.boolean().optional(),
        out_of_date: z.boolean().optional(),
      })
      .loose()
      .optional(),
    /** D-213: a person's word on whether the answer was written for one client; outranks the read above. */
    one_client: z.object({ value: z.boolean() }).loose().optional(),
    /** Heavy use in the "used 3+ since" export: any value counts. */
    heavy_use: z.unknown().optional(),
    facts_check: z
      .object({ text_hash: z.string(), at: z.string(), flags: z.array(z.object({ kind: z.string(), verdict: z.string() }).loose()) })
      .loose()
      .optional(),
  })
  .loose();

/** Every JSON path of these keys the code may read. */
export const RETRIEVAL_METADATA_PATHS = [
  "$.refine",
  "$.refine.content_hash",
  "$.refine.quality",
  "$.refine.duplicate_of",
  "$.refine.conflicts_with",
  "$.enrichment",
  "$.enrichment.content_hash",
  "$.enrichment.summary",
  "$.enrichment.client_specific",
  "$.enrichment.out_of_date",
  "$.enrichment.at",
  "$.one_client",
  "$.one_client.value",
  "$.heavy_use",
  "$.facts_check",
  "$.facts_check.text_hash",
  "$.facts_check.at",
  "$.facts_check.flags",
  "$.facts_check.rules",
] as const;

/** Top-level keys the contract covers: a `'$.<key>…'` read under one of these must be listed above. */
export const RETRIEVAL_METADATA_ROOTS = ["refine", "enrichment", "one_client", "heavy_use", "facts_check"] as const;

/** True when the metadata's retrieval keys have the shapes retrieval expects. */
export function metadataOnContract(metadata: unknown): boolean {
  return RetrievalMetadata.safeParse(metadata ?? {}).success;
}
