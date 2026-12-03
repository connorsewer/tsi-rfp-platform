import type { SOURCE_OBJECT_TYPE } from "@/lib/domain/enums";
import { entryPage } from "@/lib/library/entry-page";
import { restrictedOf } from "@/lib/library/restricted";
import { actorName } from "@/lib/shell/people";
import { outside, uploadSource, type UntrustedSource } from "../untrusted";
import { defineView } from "../view";
import { imagesAsWords } from "@/lib/media/reads";
import { entryWords } from "./library";

/** Where a piece of evidence was quoted from, as an untrusted source. */
const EVIDENCE_FROM: Record<(typeof SOURCE_OBJECT_TYPE)[number], UntrustedSource> = {
  package_item: "buyer_file",
  portal_capture: "portal_listing",
  email: "intake_email",
  zoho_record: "crm_note",
  sme_question: "expert_reply",
  content_item: "library_import",
  transcript: "library_import",
  writer_word: "library_import",
  other: "library_import",
};

/**
 * A library entry: its words and standing, who keeps it, how it did, the changes waiting on it,
 * experts' verdicts, its evidence and where it was used. Text no one at TSI has reviewed comes
 * back marked: an unreviewed import's title and words, an edited copy back from Word and the
 * authors it names, a verdict through a review link, the evidence's quotes, and the buyers'
 * questions it answered.
 */
export const libraryEntryView = defineView({
  route: "/content/[id]",
  title: "Library entry",
  read: ({ db, params }) => {
    const p = entryPage(db, params.id);
    if (!p) return null;
    const { item, ledger, sources, usage, roster, conditions, refine } = p.detail;
    const name = (id: string | null | undefined) => (id ? actorName(id, roster) : null);
    const restricted = restrictedOf(item.metadata);
    const verdict = (v: (typeof p.verdicts)[number]) => ({ reviewer: v.reviewer, action: v.action, reason: outside("expert_reply", v.reason), conditions: outside("expert_reply", v.conditions), version: v.version, at: v.at, settled: v.settled });
    return {
      id: item.content_item_id,
      title: entryWords(item.trust_status, item.title),
      type: item.content_type,
      trust: { status: item.trust_status, decided_by: p.decided ? name(item.approver_id) : null, conditions },
      version: item.version,
      // D-234: a picture the AI has read reads as "[Graphic: what it shows]".
      text: entryWords(item.trust_status, imagesAsWords(db, item.content_text_or_reference, item.metadata)),
      // D-554: the writer keeps it up to date; the expert gives the content and signs it off.
      writer: name(item.writer_id),
      expert: name(item.owner_id),
      topics: item.domain_tags,
      lines_of_business: item.line_of_business_tags,
      also_review: p.alsoReview,
      restricted: restricted ? { reasons: restricted.reasons } : null,
      replaced_by: p.replacedBy,
      last_checked: item.last_reviewed_at,
      recheck: p.cadence,
      outcomes: p.outcomes ?? null,
      shipped: p.shipped ?? null,
      open_verdict: p.verdict ? verdict(p.verdict) : null,
      verdicts: p.verdicts.map(verdict),
      proposed_changes: p.waiting.map((c) => {
        // An edited copy back from Word is whoever edited it's to write, and so are the authors its tracked changes name.
        const up = uploadSource(c.source);
        return {
          id: c.change_id,
          from: c.source,
          reason: c.reason,
          proposal: up ? outside(up, c.editable) : c.editable,
          base_version: c.base_version,
          authors: up ? outside(up, c.authors.join(", ")) : c.authors,
          decision: c.decision,
        };
      }),
      evidence: sources.map((s) => ({ from: s.source_object_type, where: s.locator_value, quote: outside(EVIDENCE_FROM[s.source_object_type], s.evidence_text) })),
      used_in: usage.map((u) => ({ rfp_id: u.rfp_id, rfp: u.rfp?.rfp_name ?? null, question: u.requirement_label, question_text: outside("buyer_file", u.requirement_text), cited: u.cited, at: u.at })),
      reviews: ledger.map((l) => ({ from: l.from_trust_status, to: l.to_trust_status, by: name(l.actor_id), note: l.note, at: l.at })),
      refine: refine ? { quality: refine.quality, duplicate_of: refine.duplicate_of, conflicts: refine.conflicts, family: refine.family ? { main: refine.family.main, size: refine.family.size } : null } : null,
    };
  },
});
