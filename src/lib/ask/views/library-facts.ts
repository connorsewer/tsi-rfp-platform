import { mayEdit } from "@/lib/auth/may";
import { factValues, openFactRequests } from "@/lib/facts/fact-home";
import { factProposals } from "@/lib/facts/proposals";
import { factStewardship } from "@/lib/facts/stewardship";
import { factSections } from "@/lib/facts/sections";
import { proofOf, factsInForce } from "@/lib/governance/registry";
import { factLinkCounts } from "@/lib/library/fact-links";
import { previewFactWording } from "@/lib/library/fact-wording";
import { entryWords } from "./library";
import { typed } from "../untrusted";
import { defineView } from "../view";

/**
 * Library › Facts (D-101): the registry for the whole library, each fact's value, proof and keeper,
 * the values set for one RFP or line of business, open requests, and the figures the library
 * states that the registry doesn't hold. The entries a proposal quotes may be imports nobody has
 * reviewed, so their titles and words come back marked. It reads the fact links as they stand;
 * the page refreshes them. A super admin also sees the Fix wording preview (D-379): each answer the
 * confirmed facts' rules would change, its words after, and the sentences left for an expert.
 */
export const libraryFactsView = defineView({
  route: "/content/facts",
  title: "Facts",
  roleShaped: true,
  read: ({ db, principal }) => {
    const library = factLinkCounts(db);
    const steward = factStewardship(db);
    // D-637: the sections the team made, in order; a fact in none reads under Other facts.
    const sections = factSections(db);
    const sectionOf = new Map(sections.flatMap((s) => s.fact_ids.map((id) => [id, s.name] as const)));
    return {
      sections: sections.map((s) => ({ name: s.name, position: s.position, facts: s.fact_ids.length })),
      facts: factsInForce(db).map((r) => {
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
          library: library.get(r.fact_id) ?? null,
          section: sectionOf.get(r.fact_id) ?? null,
          keeper: s ? { writer: s.writer?.name ?? null, expert: s.owner?.name ?? null, backup: s.backup?.name ?? null, checked_at: s.checked_at, due_at: s.due_at, state: s.state } : null,
        };
      }),
      values_set: factValues(db, null).map((v) => ({ fact: v.label, where: v.where, value: v.value_text, registry: v.registry, reason: typed(v.reason), by: v.set_by, at: v.set_at })),
      requests: openFactRequests(db).map((q) => ({ fact: q.label, now: q.value_text, asked: typed(q.asked), reason: typed(q.reason), by: q.requested_by, at: q.requested_at, proposed_fact: q.proposed && { holds_it: q.proposed.holder_words, said_by: typed(q.proposed.said_by) }, ...(q.question ? { question: { request_id: q.request_id, suggested: typed(q.asked), department: q.question.department, seen_in_bids: q.question.bids, values_differ: q.question.differ, why: typed(q.question.why), values_seen: q.question.seen.map(typed), certification_check: q.question.flag } } : {}) })),
      library_proposes: factProposals(db).map((p) => ({
        key: p.key,
        label: p.label,
        unit: p.unit,
        answers: p.answers,
        values: p.values.map((v) => ({ value: v.text, answers: v.answers })),
        examples: p.examples.map((e) => ({ entry: e.content_item_id, title: entryWords(e.trust_status, e.title), context: entryWords(e.trust_status, e.context) })),
      })),
      ...(mayEdit(principal.role) && { fix_wording: fixWording(db) }),
    };
  },
});

/** What Fix wording lists; fact_wording_apply takes the ids of the answers a person selects. */
function fixWording(db: Parameters<typeof previewFactWording>[0]) {
  return previewFactWording(db).groups.map((g) => ({
    fact: g.label,
    confirmed_by: g.confirmed_by,
    answers: g.items.map((i) => ({ entry: i.id, title: entryWords(i.trust_status, i.title), after: entryWords(i.trust_status, i.body_after), rules: i.changes.map((c) => c.rule), sent_before: i.sent_before })),
    left_for_an_expert: g.left.length,
  }));
}
