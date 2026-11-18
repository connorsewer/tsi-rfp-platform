import { eq } from "drizzle-orm";
import { rfp_opportunities } from "@/lib/domain/schema";
import { factValues, openFactRequests } from "@/lib/facts/fact-home";
import { factProposals } from "@/lib/facts/proposals";
import { factStewardship } from "@/lib/facts/stewardship";
import { factUsage, proofOf, registryOverlayView } from "@/lib/governance/registry";
import { factLinkCounts } from "@/lib/library/fact-links";
import { actorName } from "@/lib/shell/people";
import { entryWords } from "./library";
import { typed } from "../untrusted";
import { defineView } from "../view";

/**
 * Draft › Facts registry: each fact's value, proof and keeper, where this RFP's answers state it,
 * the values that differ here, open requests, and the figures the library states that the
 * registry doesn't hold. The entries a proposal quotes may be imports nobody has reviewed, so
 * their titles and words come back marked. It reads the fact links as they stand; the page refreshes them.
 */
export const registryView = defineView({
  route: "/rfps/[rfp_id]/drafting/registry",
  title: "Facts registry",
  read: ({ db, params }) => {
    const { rfp_id } = params;
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
    const used = factUsage(db, rfp_id);
    const library = factLinkCounts(db);
    const steward = factStewardship(db);
    return {
      facts: registryOverlayView(db).map((r) => {
        const s = steward.get(r.fact_id);
        return {
          id: r.fact_id,
          label: r.label,
          value: r.value_text,
          unit: r.unit,
          source: r.source,
          proof: proofOf(r).label,
          note: r.note,
          replaces: r.supersedes?.value_text ?? null,
          replaced_by: r.superseded_by?.value_text ?? null,
          stated_here: (used.get(r.fact_id) ?? []).map((u) => ({ label: u.label, check: u.verdict })),
          library: library.get(r.fact_id) ?? null,
          keeper: s ? { owner: s.owner?.name ?? null, backup: s.backup?.name ?? null, checked_at: s.checked_at, due_at: s.due_at, state: s.state } : null,
        };
      }),
      values_here: factValues(db, rfp_id).map((v) => ({ fact: v.label, where: v.where, value: v.value_text, registry: v.registry, reason: typed(v.reason), by: actorName(v.set_by), at: v.set_at })),
      requests: openFactRequests(db).map((q) => ({ fact: q.label, now: q.value_text, asked: typed(q.asked), reason: typed(q.reason), by: actorName(q.requested_by), at: q.requested_at, changes_in_kb_file: q.kb, proposed_fact: q.proposed && { holds_it: q.proposed.holder_words, said_by: typed(q.proposed.said_by) }, ...(q.question ? { question: { request_id: q.request_id, suggested: typed(q.asked), department: q.question.department, seen_in_bids: q.question.bids, values_differ: q.question.differ, why: typed(q.question.why), values_seen: q.question.seen.map(typed), certification_check: q.question.flag } } : {}) })),
      library_proposes: factProposals(db).map((p) => ({
        key: p.key,
        label: p.label,
        unit: p.unit,
        answers: p.answers,
        values: p.values.map((v) => ({ value: v.text, answers: v.answers })),
        examples: p.examples.map((e) => ({ entry: e.content_item_id, title: entryWords(e.trust_status, e.title), context: entryWords(e.trust_status, e.context) })),
      })),
    };
  },
});
