import { and, eq, isNull } from "drizzle-orm";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { requirement_links, requirements } from "@/lib/domain/schema";
import { printsQuestion } from "@/lib/extract/question-print";
import { onMatrix } from "@/lib/export/matrix";
import { headingPaths, inDocumentOrder, isHeading } from "@/lib/extract/outline";

/**
 * D-567. The RFP rows an answer covers: the buyer's requirements it must address, which its drafter
 * reads beside its own words. One answer can cover rows from anywhere in the RFP, and a row can be
 * covered by more than one answer.
 *
 * Covers are stored as compliance matrix links (D-298, `requirement_links`): "row X is answered by Y"
 * is the same fact, so the matrix names the answer for every row it covers, Read again keeps both ends
 * (`touchedRequirementIds`), and no row is ever merged to give an answer its context.
 *
 * With no standing link, an answer whose words a writer left out of the response (D-342: a place to
 * write under the buyer's heading) covers the instructions in its heading's section: up to the next
 * heading at the same or a higher level. Rows under a deeper sub-heading count too, unless a question
 * there answers them. That default is worked out on each read and never stored; a person's or Ask's
 * link replaces it. It takes only rows the matrix can link (`onMatrix`), so a lead-in or background
 * paragraph stays context through the heading path, never a cover.
 *
 * Only a question is an answer. A matrix link to a heading ("see Exhibit D") says where a row is
 * answered for the buyer and never feeds a draft.
 */

type Requirement = typeof requirements.$inferSelect;

/** How many characters of covered rows one draft reads, so a long section cannot run a prompt away. */
export const COVERED_WORDS_MOST = 12_000;

/** How much of the answer's words and its covered rows the library search reads: enough to find the subject, not a whole section. */
export const COVERED_SEARCH_MOST = 1_500;

export interface Covers {
  /** Every row the answer covers, in the RFP's order. */
  rows: Requirement[];
  /** Linked: a person's or Ask's word. Heading: the default for an answer-only question. */
  from: "linked" | "heading" | "none";
}

/** Rows linked to the answer and still standing, by row id. */
function linkedTo(db: Db, rfp_id: string, answer_id: string): Set<string> {
  return new Set(
    db
      .select({ id: requirement_links.requirement_id })
      .from(requirement_links)
      .where(and(eq(requirement_links.rfp_id, rfp_id), eq(requirement_links.answered_by_requirement_id, answer_id), isNull(requirement_links.removed_at)))
      .all()
      .map((l) => l.id),
  );
}

/** Rows a standing link sends to any answer: the default never takes a row someone placed. */
function linkedAnywhere(db: Db, rfp_id: string): Set<string> {
  return new Set(
    db
      .select({ id: requirement_links.requirement_id })
      .from(requirement_links)
      .where(and(eq(requirement_links.rfp_id, rfp_id), isNull(requirement_links.removed_at)))
      .all()
      .map((l) => l.id),
  );
}

/** The instructions in the answer's heading's section that no question of their own answers. */
export function headingCovers(rows: Requirement[], answer: Requirement, placed: ReadonlySet<string>): Requirement[] {
  const paths = headingPaths(rows);
  const heading = (paths.get(answer.requirement_id) ?? []).at(-1);
  if (!heading) return [];
  const inSection = rows.filter((r) => r.requirement_id !== heading.requirement_id && (paths.get(r.requirement_id) ?? []).some((h) => h.requirement_id === heading.requirement_id));
  // A sub-heading that holds a question of its own answers its rows itself.
  const answered = new Set(
    inSection
      .filter((r) => r.kind === "question" && r.requirement_id !== answer.requirement_id)
      .map((q) => (paths.get(q.requirement_id) ?? []).at(-1)?.requirement_id)
      .filter((id): id is string => !!id && id !== heading.requirement_id),
  );
  return inSection.filter((r) => {
    if (isHeading(r) || !onMatrix(r) || r.kind === "question" || placed.has(r.requirement_id)) return false;
    const own = (paths.get(r.requirement_id) ?? []).at(-1);
    return !own || own.requirement_id === heading.requirement_id || !answered.has(own.requirement_id);
  });
}

/**
 * What the answer covers, linked first, else the heading default for an answer-only question. A
 * question whose words print and that nothing links to costs one indexed read: the RFP's rows are
 * read only when an answer covers some, so a batch draft stays as fast as before. A linked row the
 * matrix no longer takes (re-marked a heading or boilerplate since) is left out, as the default does.
 */
export function coveredRows(db: Db, rfp_id: string, answer: Requirement, read: () => Requirement[] = () => inDocumentOrder(db, rfp_id)): Covers {
  if (answer.kind !== "question") return { rows: [], from: "none" };
  const linked = linkedTo(db, rfp_id, answer.requirement_id);
  if (linked.size) {
    const rows = read().filter((r) => linked.has(r.requirement_id) && onMatrix(r));
    return rows.length ? { rows, from: "linked" } : { rows: [], from: "none" };
  }
  if (printsQuestion(answer)) return { rows: [], from: "none" };
  const found = headingCovers(read(), answer, linkedAnywhere(db, rfp_id));
  return found.length ? { rows: found, from: "heading" } : { rows: [], from: "none" };
}

export interface CoveredWords {
  /** One fenced segment per row read, in the RFP's order. */
  texts: UntrustedText[];
  /** How many rows the draft reads, of how many the answer covers. */
  read: number;
  of: number;
}

/** The covered rows as the drafter reads them, up to `COVERED_WORDS_MOST` characters; a row that would pass it is left out, with every row after it. */
export function coveredWords(covers: Covers, most = COVERED_WORDS_MOST): CoveredWords {
  const texts: UntrustedText[] = [];
  let used = 0;
  for (const r of covers.rows) {
    const text = r.source_label ? `${r.source_label} ${r.requirement_text}` : r.requirement_text;
    if (used + text.length > most) break;
    used += text.length;
    texts.push({ source_object_type: "covered_requirement", source_object_id: r.requirement_id, text });
  }
  return { texts, read: texts.length, of: covers.rows.length };
}
