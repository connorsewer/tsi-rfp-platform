import { desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements, response_items, retrieval_snapshots, rfp_opportunities } from "@/lib/domain/schema";
import { coverFor } from "@/lib/people/directory";
import { domainTagsFor } from "@/lib/retrieve/domains";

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
  why: "no_source" | "sent_back";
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

  const groups = new Map<string, GapGroup>();
  const rows = db
    .select({ q: requirements, rfp_name: rfp_opportunities.rfp_name })
    .from(requirements)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, requirements.rfp_id))
    .where(eq(requirements.kind, "question"))
    .orderBy(desc(requirements.created_at), requirements.ordinal)
    .all();
  for (const { q, rfp_name } of rows) {
    const answer = latestAnswer.get(q.requirement_id);
    if (answer === "approved" || answer === "final") continue;
    const why = answer === "needs_source" ? "sent_back" : latestSnapshot.get(q.requirement_id) === 0 ? "no_source" : null;
    if (!why) continue;
    const domain = domainTagsFor(q.category, q.requirement_text)[0] ?? null;
    const key = domain ?? "";
    const g = groups.get(key) ?? { domain, count: 0, covered_by: null, questions: [] };
    g.count++;
    if (g.questions.length < EXAMPLES) g.questions.push({ rfp_id: q.rfp_id, rfp_name, requirement_id: q.requirement_id, label: q.source_label ?? `#${q.ordinal + 1}`, text: q.requirement_text, why });
    groups.set(key, g);
  }
  for (const g of groups.values()) if (g.domain) g.covered_by = coverFor(db, g.domain, { now }).ask?.name ?? null;
  return [...groups.values()].sort((a, b) => b.count - a.count || (a.domain ?? "~").localeCompare(b.domain ?? "~"));
}
