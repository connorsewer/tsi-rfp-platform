import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { document_chunks } from "@/lib/domain/schema";
import type { SourceLocator } from "@/lib/domain/source-reference";
import { CITATION_DESCRIPTIONS, CITATION_OPTIONS, CITATION_QUESTION } from "@/lib/draft/citation-check";
import { mapLimit } from "@/lib/concurrency";
import { readChoice } from "@/lib/ai-gateway/judge-read";
import { labelInSentence } from "@/lib/rfp/state-words";
import { fieldLabel } from "@/lib/today/fields";

/**
 * D-031. Each field the extractor reports as found is read back by Jev against the passage it
 * cites, with the citation check's own question (spike-tuned, not reworded). The passage is the
 * stored chunk at that locator, not the extractor's excerpt, so an invented quote can't vouch
 * for itself. Checked live before building: a right deadline read supports at 1.00, the
 * questions deadline passed off as the submission deadline contradicts at 0.96, a wrong time
 * zone supports at only 0.75, and a field the passage never mentions says nothing at 1.00.
 *
 * Advisory like the reranker: with no judge, the extractor's own numbers stand.
 */

/** Citations read per field. The extractor rarely gives more than two for a found field. */
const MAX_CITATIONS = 2;
/** Characters of the cited chunk the judge reads. */
const PASSAGE_CHARS = 2_000;

const question: JudgeQuestion = {
  kind: "choice",
  id: "citation",
  question: CITATION_QUESTION,
  options: [...CITATION_OPTIONS],
  descriptions: CITATION_DESCRIPTIONS,
};

export interface FieldToCheck {
  field_name: string;
  extracted_value: string | null;
  normalized_value: string | null;
  citations: SourceLocator[];
}

export interface FieldRead {
  /** Best "supports" probability across the field's citations. */
  supports: number;
  /** Highest "contradicts" probability across them. */
  contradicts: number;
  calibrated: boolean;
  /**
   * Adversarial M2: no stored chunk sits at any place the field cites, so there is nothing
   * to read it against. The extractor's own quote can't vouch for itself.
   */
  no_source?: true;
}

/** "The submission deadline is "2:00 PM CST, October 15, 2026", normalized as 2026-10-15T14:00:00-06:00." */
export function fieldClaim(f: Pick<FieldToCheck, "field_name" | "extracted_value" | "normalized_value">): string {
  const value = f.extracted_value ?? f.normalized_value ?? "";
  const normalized = f.normalized_value && f.normalized_value !== value ? `, normalized as ${f.normalized_value}` : "";
  return `The ${labelInSentence(f.field_name, fieldLabel)} is "${value}"${normalized}.`;
}

/** The stored chunk at a citation's locator. The extractor's excerpt only centres the window. */
function passageFor(db: Db, rfp_id: string, c: SourceLocator): string | null {
  const chunk = db
    .select({ text: document_chunks.text })
    .from(document_chunks)
    .where(and(eq(document_chunks.rfp_id, rfp_id), eq(document_chunks.package_item_id, c.source_object_id), eq(document_chunks.locator_value, c.locator_value)))
    .get();
  const text = chunk?.text;
  if (!text) return null;
  if (text.length <= PASSAGE_CHARS) return text;
  // A long chunk: centre the window on the extractor's excerpt when it can be found.
  const at = c.evidence_text ? text.indexOf(c.evidence_text.slice(0, 80)) : -1;
  const start = at < 0 ? 0 : Math.max(0, at - PASSAGE_CHARS / 2);
  return text.slice(start, start + PASSAGE_CHARS);
}

export async function checkFields(
  db: Db,
  gateway: Pick<AiGateway, "judge">,
  rfp_id: string,
  fields: FieldToCheck[],
  correlation_id: string,
): Promise<Map<string, FieldRead>> {
  const reads = new Map<string, FieldRead>();
  const pairs = fields.flatMap((f) => {
    const found = f.citations.slice(0, MAX_CITATIONS).flatMap((c) => {
      const passage = passageFor(db, rfp_id, c);
      return passage ? [{ field_name: f.field_name, claim: fieldClaim(f), passage }] : [];
    });
    if (!found.length && f.citations.length) reads.set(f.field_name, { supports: 0, contradicts: 0, calibrated: false, no_source: true });
    return found;
  });

  await mapLimit(pairs, 4, async ({ field_name, claim, passage }) => {
    try {
      const result = await gateway.judge({ claim, source_passage: passage }, [question], { rfp_id, correlation_id, cache: true, feature: "field_check" });
      const answer = readChoice(result, "citation");
      if (!answer) return;
      const prev = reads.get(field_name);
      reads.set(field_name, {
        supports: Math.max(prev?.supports ?? 0, answer.probabilities.supports ?? 0),
        contradicts: Math.max(prev?.contradicts ?? 0, answer.probabilities.contradicts ?? 0),
        calibrated: (prev?.calibrated ?? true) && result.calibrated,
      });
    } catch {
      // Judge unavailable for this pair. The extractor's number stands for the field.
    }
  });
  return reads;
}
