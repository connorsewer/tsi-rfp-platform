import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import {
  bid_decisions,
  extracted_fields,
  portal_checklists,
  practice_rfps,
  requirement_gates,
  requirements,
  response_items,
  rfp_opportunities,
  sme_questions,
  triage_decision_packages,
  workflow_events,
} from "@/lib/domain/schema";
import { createRetrievalSnapshot } from "@/lib/retrieve/snapshot";
import { searchContent } from "@/lib/retrieve/search";
import { txDb } from "@/lib/domain/tx";

/**
 * D-132. A practice RFP: made from the app for one person when they ask for it, so the tour can
 * ask them to do each act for real on a bid that doesn't matter. Nothing calls a model. The two
 * drafts are built from the top library match for their question, the way a draft cites its
 * sources. It stays out of every shared view (lib/tour/practice-scope.ts).
 */

export const PRACTICE_ACTOR = "tour.startPractice";
export const PRACTICE_ISSUER = "City of Fairview (practice)";

interface Seed {
  text: string;
  category: string;
  mandatory: "mandatory" | "scored" | "requested";
  kind?: "question" | "instruction";
  /** Drafted from the library at the start, so there is something to approve. */
  drafted?: boolean;
  gate?: "pass_candidate" | "conditional_candidate";
}

const SEEDS: Seed[] = [
  { text: "Describe your approach to early-out and bad-debt collections for a municipal utility.", category: "Service approach", mandatory: "scored", drafted: true },
  { text: "Describe how you protect personal information, including encryption in transit and at rest.", category: "Information security", mandatory: "mandatory", drafted: true },
  { text: "Confirm that you hold a collection agency licence in the state, and give its number.", category: "Licensing", mandatory: "mandatory", gate: "conditional_candidate" },
  { text: "Describe how the city's residents can reach an agent, including hours and languages.", category: "Customer service", mandatory: "scored" },
  { text: "Provide three references from public-sector clients served in the last five years.", category: "References", mandatory: "requested" },
  { text: "Proposals must be submitted through the city's supplier portal by the deadline.", category: "Submission", mandatory: "mandatory", kind: "instruction", gate: "pass_candidate" },
];

/** The practice RFP this person is working, if any. */
export function activePractice(db: Db, actorId: string): string | null {
  return (
    db
      .select({ id: practice_rfps.rfp_id })
      .from(practice_rfps)
      .where(and(eq(practice_rfps.actor_id, actorId), isNull(practice_rfps.retired_at)))
      .orderBy(desc(practice_rfps.created_at))
      .get()?.id ?? null
  );
}

/** The library's best matches for a question (read before the rows are written; the index isn't transactional). */
function matches(db: Db, question: string) {
  const hits = searchContent(db, { query: question, usableOnly: true, limit: 3, snippets: false });
  if (!hits.length) return null;
  const body = db.get<{ body: string }>(sql`select content_text_or_reference as body from content_items where content_item_id = ${hits[0].content_item_id}`)?.body ?? "";
  // A sentence ends at a stop before a capital, so "TLS 1.2" stays whole.
  const sentences = body.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z])/);
  const text = sentences.slice(0, 2).join(" ").trim();
  return text ? { hits, text, first: sentences[0].trim() } : null;
}

/**
 * Retires the person's practice RFP, if they have one, and makes a fresh one at Triage with a
 * decision package waiting on them. Returns its id.
 */
export function startPractice(db: Db, actorId: string, now: Date = new Date()): string {
  const at = now.toISOString();
  const day = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString();
  const found = SEEDS.map((seed) => (seed.drafted ? matches(db, seed.text) : null));
  return db.transaction((tx) => {
    tx.update(practice_rfps).set({ retired_at: at }).where(and(eq(practice_rfps.actor_id, actorId), isNull(practice_rfps.retired_at))).run();
    const rfp_id = crypto.randomUUID();
    tx.insert(rfp_opportunities)
      .values({
        rfp_id,
        rfp_name: "Practice: City of Fairview collections services",
        issuer_name: PRACTICE_ISSUER,
        solicitation_number: "PRACTICE-01",
        account_type: "new_logo",
        line_of_business: "ARM",
        lifecycle_state: "decision_pending",
        decision_state: "owner_review_needed",
        package_completeness_state: "complete_attested",
        submission_deadline: day(14),
        submission_timezone: "America/New_York",
        submission_method: ["portal"],
        next_action: "Record the pursue decision",
        created_at: at,
        updated_at: at,
      })
      .run();
    tx.insert(practice_rfps).values({ rfp_id, actor_id: actorId, created_at: at }).run();
    // D-151: the Triage checks are on the record, so the practice pursue isn't refused.
    tx.insert(portal_checklists)
      .values({ rfp_id, portal_name: "Fairview supplier portal", downloadable_files_checked: true, attested_by: actorId, attested_at: at, last_checked_at: at })
      .run();

    const reqIds = SEEDS.map((s, i) => {
      const requirement_id = crypto.randomUUID();
      tx.insert(requirements)
        .values({
          requirement_id,
          rfp_id,
          ordinal: i,
          requirement_text: s.text,
          normalized_requirement: s.text,
          category: s.category,
          kind: s.kind ?? "question",
          mandatory_level: s.mandatory,
          source_label: `${i + 1}`,
        })
        .run();
      if (s.gate)
        tx.insert(requirement_gates)
          .values({ rfp_id, requirement_id, gate_category: s.category, system_classification: s.gate, system_rationale: s.gate === "pass_candidate" ? "TSI submits through supplier portals routinely." : "The licence depends on the state; check it's current before pursuing.", confidence: 0.7 })
          .run();
      return requirement_id;
    });

    tx.insert(extracted_fields)
      .values([
        { rfp_id, field_name: "submission_deadline", extracted_value: day(14), confidence: 0.95, status: "found" as const },
        { rfp_id, field_name: "submission_method", extracted_value: "Supplier portal", confidence: 0.9, status: "found" as const },
        { rfp_id, field_name: "issuer_name", extracted_value: PRACTICE_ISSUER, confidence: 0.99, status: "found" as const },
      ])
      .run();

    tx.insert(triage_decision_packages)
      .values({
        rfp_id,
        package_completeness_summary: "Attested.",
        executive_summary: "A practice bid: municipal utility collections, inside ARM's footprint. One gate reads as conditional: the state licence. Pursuing looks right if the licence is current.",
        gate_summary: { classification: "conditional_candidate", blockers: [], conditions: [{ text: "State collection agency licence", citations: [] }] },
        attractiveness_summary: { level: "high", positive_factors: [{ text: "Utility collections is a core ARM line", citations: [] }], concerns: [] },
        delivery_feasibility_summary: { level: "feasible", factors: [{ text: "Two weeks to the deadline with six requirements", citations: [] }], days_remaining: 14 },
        risk_summary: { level: "low", risks: [{ text: "References must be public-sector", citations: [] }] },
        missing_information: [],
        material_assumptions: ["The state licence is current"],
        dimension_scores: { eligibility: 3.6, attractiveness: 4.0, delivery_feasibility: 3.8 },
        required_decision_owner_id: actorId,
        decision_due_at: day(2),
        generated_at: at,
        recommended_decision: "conditional_pursue",
        recommended_support_tier: "standard",
        recommendation_confidence: 0.8,
      })
      .run();

    // A draft cites the match it was built from, through a frozen snapshot like any draft.
    found.forEach((m, i) => {
      if (!m) return;
      const top = m.hits[0].content_item_id;
      const snapshot = createRetrievalSnapshot(txDb(tx), { rfp_id, requirement_id: reqIds[i], query: SEEDS[i].text, filters: { practice: true }, hits: m.hits });
      tx.insert(response_items)
        .values({
          rfp_id,
          requirement_id: reqIds[i],
          version: 1,
          response_text: m.text,
          status: "drafted",
          source_content_item_ids: [top],
          claims: [{ claim_text: m.first, source_ids: [top], support_class: "direct_source" }],
          retrieval_snapshot_id: snapshot.retrieval_snapshot_id,
          created_at: at,
        })
        .run();
    });

    tx.insert(workflow_events)
      .values({
        correlation_id: rfp_id,
        rfp_id,
        event_type: "rfp.created",
        new_state: "decision_pending",
        actor_type: "system",
        actor_id: PRACTICE_ACTOR,
        reason: `A practice RFP for ${actorId}, made from the tour.`,
        related_object_type: "rfp_opportunity",
        related_object_id: rfp_id,
      })
      .run();
    return rfp_id;
  });
}

export type PracticeTask = "decide" | "lead" | "approve" | "ask";

/** Which of the tour's acts the person has done on their practice RFP. */
export function practiceProgress(db: Db, rfp_id: string): Record<PracticeTask, boolean> {
  const has = (q: ReturnType<typeof sql>) => !!db.get(q);
  return {
    decide: has(sql`select 1 from ${bid_decisions} where rfp_id = ${rfp_id} limit 1`),
    lead: has(sql`select 1 from ${rfp_opportunities} where rfp_id = ${rfp_id} and rfp_lead_id is not null`),
    approve: has(sql`select 1 from ${response_items} where rfp_id = ${rfp_id} and status = 'approved' limit 1`),
    ask: has(sql`select 1 from ${sme_questions} where rfp_id = ${rfp_id} limit 1`),
  };
}
