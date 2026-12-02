import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements, response_items, retrieval_snapshots, rfp_opportunities } from "@/lib/domain/schema";
import { coverFor } from "@/lib/people/directory";
import { domainTagsFor } from "@/lib/retrieve/domains";
import { latestCoverage } from "@/lib/library/coverage";
import { notPractice } from "@/lib/tour/practice-scope";
import { isClosed, wentOut } from "@/lib/rfp/lifecycle";
import { isApprovedStatus } from "@/lib/review/approved";
import { rowNamesFor } from "@/lib/extract/row-name";

/**
 * D-028. Questions the library could not answer: drafting found no usable source (its latest
 * retrieval came back empty), or a reviewer sent the answer back for a source. Grouped by
 * subject area with the person who covers it, so the library grows where RFPs keep asking.
 * A question drops off once an answer to it is approved; that answer then waits in the Inbox.
 */

export interface GapQuestion {
  rfp_id: string;
  rfp_name: string;
  requirement_id: string;
  label: string;
  text: string;
  /** D-069 "not_in_library": the library read found nothing for it before drafting. */
  why: "no_source" | "sent_back" | "not_in_library";
}

export interface GapGroup {
  /** A subject area, or null when the keyword table places the question nowhere. */
  domain: string | null;
  count: number;
  covered_by: string | null;
  questions: GapQuestion[];
}

const EXAMPLES = 3;

export function libraryGaps(db: Db, now: Date = new Date()): GapGroup[] {
  const latestSnapshot = new Map<string, number>();
  for (const s of db
    .select({ requirement_id: retrieval_snapshots.requirement_id, n: retrieval_snapshots.source_set })
    .from(retrieval_snapshots)
    .orderBy(desc(retrieval_snapshots.created_at))
    .all()) {
    if (!latestSnapshot.has(s.requirement_id)) latestSnapshot.set(s.requirement_id, s.n.length);
  }
  const latestAnswer = new Map<string, string>();
  for (const r of db
    .select({ requirement_id: response_items.requirement_id, status: response_items.status })
    .from(response_items)
    .orderBy(desc(response_items.version), desc(response_items.created_at))
    .all()) {
    if (!latestAnswer.has(r.requirement_id)) latestAnswer.set(r.requirement_id, r.status);
  }

  // D-069: before drafting, the library read's misses are gaps too. D-132: practice RFPs stay out.
  const missing = new Set<string>();
  for (const { rfp_id } of db.select({ rfp_id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(notPractice(rfp_opportunities.rfp_id)).all()) {
    for (const r of latestCoverage(db, rfp_id)?.rows ?? []) if (r.level === "none") missing.add(r.requirement_id);
  }

  const groups = new Map<string, GapGroup>();
  const rows = db
    .select({ q: requirements, rfp_name: rfp_opportunities.rfp_name, state: rfp_opportunities.lifecycle_state })
    .from(requirements)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, requirements.rfp_id))
    .where(and(eq(requirements.kind, "question"), notPractice(requirements.rfp_id)))
    .orderBy(desc(requirements.created_at), requirements.ordinal)
    .all();
  for (const { q, rfp_name, state } of rows) {
    // D-145: a bid that closed without going out (passed, cancelled, withdrawn, a duplicate) asks nothing of the library.
    if (isClosed(state) && !wentOut(state)) continue;
    const answer = latestAnswer.get(q.requirement_id);
    if (isApprovedStatus(answer)) continue;
    const snap = latestSnapshot.get(q.requirement_id);
    const why = answer === "needs_source" ? "sent_back" : snap === 0 ? "no_source" : snap === undefined && missing.has(q.requirement_id) ? "not_in_library" : null;
    if (!why) continue;
    const domain = domainTagsFor(q.category, q.requirement_text)[0] ?? null;
    const key = domain ?? "";
    const g = groups.get(key) ?? { domain, count: 0, covered_by: null, questions: [] };
    g.count++;
    if (g.questions.length < EXAMPLES) g.questions.push({ rfp_id: q.rfp_id, rfp_name, requirement_id: q.requirement_id, label: "", text: q.requirement_text, why });
    groups.set(key, g);
  }
  // D-585: the examples named as their pages name them, in one read for all of them.
  const names = rowNamesFor(db, [...groups.values()].flatMap((g) => g.questions.map((q) => q.requirement_id)));
  for (const g of groups.values()) for (const q of g.questions) q.label = names.get(q.requirement_id) ?? q.label;
  for (const g of groups.values()) if (g.domain) g.covered_by = coverFor(db, g.domain, { now }).ask?.name ?? null;
  return [...groups.values()].sort((a, b) => b.count - a.count || (a.domain ?? "~").localeCompare(b.domain ?? "~"));
}
