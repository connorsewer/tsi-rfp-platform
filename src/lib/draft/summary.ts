import { and, asc, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, requirements, response_items } from "@/lib/domain/schema";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import { headingOf, plainText } from "@/lib/text/rich";
import { UNUSABLE_TRUST } from "@/lib/retrieve/search";
import { createRetrievalSnapshot, type SnapshotRow } from "@/lib/retrieve/snapshot";
import { clip } from "@/lib/text/clip";
import { isApprovedStatus } from "@/lib/review/approved";

/** D-424: a heading read into one line of text ends as a sentence does, so it never runs into the words after it. */
export const headingsAsSentences = (md: string) =>
  md
    .split("\n")
    .map((line) => {
      const h = headingOf(line);
      return h ? `${h.text.replace(/[.:;]+$/, "")}.` : line;
    })
    .join("\n");

/**
 * D-127. Drafting is one question at a time from the library, which suits
 * "Describe your MFA" and fails "Provide an executive summary" or a cover letter: those summarise
 * this bid, and no library answer is about this bid. A question that asks for one is drafted from
 * the RFP's own answers instead. They go to the drafter as context it may not cite, and the
 * library entries those answers cite join its sources, so every sentence it writes is still cited
 * and checked like any other answer.
 */

export type SummaryKind = "executive_summary" | "cover_letter";

const COVER = /\b(cover(ing)? letter|letter of (transmittal|introduction|submission)|transmittal letter)\b/i;
const EXEC = /\b(executive|management) summary\b/i;

/** What kind of summary a requirement asks for, from its words and label. Null for everything else. */
export function summaryKind(r: { requirement_text: string; source_label?: string | null }): SummaryKind | null {
  const text = `${r.source_label ?? ""} ${r.requirement_text}`;
  return COVER.test(text) ? "cover_letter" : EXEC.test(text) ? "executive_summary" : null;
}

/**
 * Whether a requirement's words ask for an executive summary at all, even beside a cover letter:
 * "Submission Cover Letter & Executive Summary" is read as a cover letter by `summaryKind`, but it
 * still gives the summary its asks and its page limit.
 */
export function namesSummary(r: { requirement_text: string; source_label?: string | null }): boolean {
  return EXEC.test(`${r.source_label ?? ""} ${r.requirement_text}`);
}

/** A summary has little to say before the rest of the bid is drafted. */
export const SUMMARY_MIN_ANSWERS = 3;
const MAX_ANSWERS = 30;
const ANSWER_CHARS = 500;
/** Library entries the answers cite, most-cited first, that join the summary's sources. */
const SUMMARY_POOL = 8;

export interface SummaryBasis {
  kind: SummaryKind;
  /** The RFP's other answers as they stand, approved first, fenced for the drafter. Never cited. */
  answers: UntrustedText[];
  /** The library entries those answers cite, most-cited first. */
  pool: string[];
}

/** The rest of the bid, for a summary. Null when the requirement isn't one, or too few answers exist yet. */
export function summaryBasis(db: Db, rfp_id: string, requirement: typeof requirements.$inferSelect): SummaryBasis | null {
  const kind = summaryKind(requirement);
  if (!kind) return null;
  const bid = bidSoFar(db, rfp_id, requirement.requirement_id);
  return bid ? { kind, ...bid } : null;
}

/**
 * The bid's answers as they stand, approved first, and the library entries they cite, leaving out
 * the question named and any other summary. Null while fewer than SUMMARY_MIN_ANSWERS exist.
 * D-265: the proposal's own executive summary is written from the same.
 */
export function bidSoFar(db: Db, rfp_id: string, except: string | null): Omit<SummaryBasis, "kind"> | null {
  const rows = db
    .select({ item: response_items, label: requirements.source_label, question: requirements.requirement_text, ordinal: requirements.ordinal })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(except ? and(eq(response_items.rfp_id, rfp_id), ne(response_items.requirement_id, except)) : eq(response_items.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal))
    .all();
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const seen = latest.get(r.item.requirement_id);
    if (!seen || r.item.version > seen.item.version) latest.set(r.item.requirement_id, r);
  }
  // Another summary is not what this one summarises.
  const current = [...latest.values()].filter((r) => r.item.response_text.trim() && !summaryKind({ requirement_text: r.question, source_label: r.label }));
  if (current.length < SUMMARY_MIN_ANSWERS) return null;

  const approved = (s: string) => isApprovedStatus(s);
  const ordered = [...current.filter((r) => approved(r.item.status)), ...current.filter((r) => !approved(r.item.status))];
  const counts = new Map<string, number>();
  for (const r of ordered) for (const id of new Set(r.item.source_content_item_ids ?? [])) counts.set(id, (counts.get(id) ?? 0) + (approved(r.item.status) ? 2 : 1));
  return {
    answers: ordered.slice(0, MAX_ANSWERS).map((r) => ({
      source_object_type: "answer_so_far",
      source_object_id: r.label ?? r.item.requirement_id,
      text: `${r.label ? `${r.label} ` : ""}${clip(r.question.replace(/\s+/g, " ").trim(), 160)}\n${clip(plainText(headingsAsSentences(r.item.response_text)).replace(/\[[^\]]+\]/g, "").replace(/\s+/g, " ").trim(), ANSWER_CHARS)}`,
    })),
    pool: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, SUMMARY_POOL).map(([id]) => id),
  };
}

/**
 * The summary's frozen sources: the library entries the answers cite, still usable, in that order.
 * No search and no rerank: a relevance judge would score an MFA answer low against "Provide an
 * executive summary", yet it is exactly what the summary's sentence about MFA rests on.
 */
export function summarySnapshot(db: Db, rfp_id: string, requirement: typeof requirements.$inferSelect, basis: SummaryBasis): SnapshotRow {
  const items = basis.pool.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, basis.pool)).all() : [];
  const usable = new Map(
    items
      .filter((c) => !(UNUSABLE_TRUST as readonly string[]).includes(c.trust_status) && !(c.metadata as { refine?: { duplicate_of?: string } } | null)?.refine?.duplicate_of && !(c.metadata as { expert_hold?: unknown } | null)?.expert_hold)
      .map((c) => [c.content_item_id, c] as const),
  );
  const hits = basis.pool.flatMap((id) => {
    const c = usable.get(id);
    return c
      ? [{ content_item_id: c.content_item_id, title: c.title, content_hash: c.content_hash, trust_status: c.trust_status, usage_count: c.usage_count, origin: c.origin, line_of_business_tags: c.line_of_business_tags ?? [], domain_tags: c.domain_tags ?? [], lexical_rank: 0, score: null, snippet: "" }]
      : [];
  });
  return createRetrievalSnapshot(db, { rfp_id, requirement_id: requirement.requirement_id, query: requirement.requirement_text, filters: { summary: basis.kind }, hits });
}

/** How many of the RFP's other questions have an answer, for the Write page's line. */
export function answeredElsewhere(db: Db, rfp_id: string, requirement_id: string): number {
  return new Set(
    db
      .select({ id: response_items.requirement_id })
      .from(response_items)
      .where(and(eq(response_items.rfp_id, rfp_id), ne(response_items.requirement_id, requirement_id)))
      .all()
      .map((r) => r.id),
  ).size;
}

/** The drafter's words when a summary can't be drafted yet. */
export const summaryTooSoon = (kind: SummaryKind) =>
  `The ${kind === "cover_letter" ? "cover letter" : "executive summary"} is drafted from this RFP's other answers. Draft at least ${SUMMARY_MIN_ANSWERS} of them first.`;
