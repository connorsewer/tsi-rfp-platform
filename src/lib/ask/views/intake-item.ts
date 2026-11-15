import { actorLabel, whoActedOn } from "@/lib/activity/actor-kind";
import { intakeDetailPage } from "@/lib/intake/detail-page";
import { outcomeLabel } from "@/lib/intake/intake-view";
import { DEMO_SOURCE_NAME } from "@/lib/intake/seed";
import { actorName } from "@/lib/shell/people";
import { outside } from "../untrusted";
import { defineView } from "../view";

/**
 * An intake item: what came in, what the system read, possible duplicates and the outcome on
 * record. Everything the email or the portal said is the sender's, and comes back marked; so do
 * the reader's rationale and quotes, which are made of it, the reasons on its activity, which can
 * carry it, and an answer through a route link.
 */
export const intakeItemView = defineView({
  route: "/intake/[intake_event_id]",
  title: "Intake item",
  read: ({ db, params }) => {
    const p = intakeDetailPage(db, params.intake_event_id);
    if (!p) return null;
    const { row, detail, item } = p;
    const from = detail.portal || row.source_channel === "portal_notification" ? "portal_listing" : "intake_email";
    const theirs = (text: string | null | undefined) => outside(from, text);
    const name = (id: string | null) => (id ? actorName(id, p.roster) : null);
    const actedBy = whoActedOn(db, p.events, p.roster);
    return {
      subject: theirs(row.subject_line),
      received_at: row.received_datetime,
      channel: row.source_channel,
      sender: { name: theirs(row.sender_name), email: theirs(row.sender_email) },
      source: row.source_name === DEMO_SOURCE_NAME ? "seeded demo row" : row.source_name,
      demo: detail.demo,
      notes: theirs(detail.notes),
      portal: detail.portal
        ? {
            source: detail.portal.source_name,
            buyer: theirs(detail.portal.buyer),
            posted: detail.portal.posted,
            due: detail.portal.due,
            solicitation_number: detail.portal.solicitation_number,
            why: detail.portal.why,
            check_first: detail.portal.watch,
            fit_at_import: detail.portal.fit_at_import,
          }
        : null,
      files: [...detail.files.map((f) => ({ name: theirs(f.original_filename), size_bytes: f.size_bytes, on: "intake" })), ...p.documents.map((d) => ({ name: theirs(d.label), size_bytes: null, on: p.portalName }))],
      read: p.failure
        ? { state: "failed" }
        : p.classified
          ? {
              state: "read",
              classification: row.classification,
              confidence: row.recommendation_confidence,
              rationale: theirs(row.recommendation_rationale),
              quotes: p.citations.map((c) => ({ text: theirs(c.evidence_text), where: c.locator_value || "the email", paraphrased: c.verbatim === false })),
              action: row.recommended_action,
              line_of_business: row.recommended_line_of_business,
              human_review_required: row.human_review_required,
            }
          : { state: p.reading ? "reading" : "not_read" },
      suggestion: {
        outcome: item.suggestedOutcome,
        line_of_business: item.suggestedLob,
        addendum_for: item.addendumFor ? { rfp_id: item.addendumFor.rfp_id, rfp: item.addendumFor.rfp_name, why: item.addendumFor.why } : null,
        notice_for: item.noticeFor ? { rfp_id: item.noticeFor.rfp_id, rfp: item.noticeFor.rfp_name, why: item.noticeFor.why } : null,
        convert_as: { rfp_name: theirs(item.convert.rfp_name), issuer: theirs(item.convert.issuer_name), solicitation_number: theirs(item.convert.solicitation_number), due: item.convert.due || null, due_said: theirs(item.convert.due_said) },
        past_bids_like_this: item.fit?.full ?? null,
      },
      duplicate_of: row.duplicate_of_intake_event_id,
      possible_duplicates: p.duplicates.map((d) => ({ id: d.intake_event_id, subject: theirs(d.subject_line), received_at: d.received_datetime, reason: d.reason })),
      outcome: row.converted_rfp_id
        ? { outcome: row.review_outcome === "added_to_rfp" ? "added_to_rfp" : "converted", rfp_id: row.converted_rfp_id, rfp: p.convertedName, by: name(row.reviewed_by), at: row.reviewed_at }
        : row.review_outcome
          ? {
              outcome: row.review_outcome,
              said: p.routedTo ? `Routed to ${p.routedTo.name}` : outcomeLabel(row.review_outcome),
              by: name(row.reviewed_by),
              at: row.reviewed_at,
              route: p.route ? { to: p.route.person, link: p.route.link?.state ?? null, due: p.route.link?.due_at ?? null, answer: p.route.answer ? { value: p.route.answer.value, note: outside("expert_reply", p.route.answer.note), at: p.route.answer.at } : null } : null,
            }
          : null,
      // An answer through a review link is whoever held the link's to write. Any other reason can carry what came in (the reader's rationale is made of it), so it is the sender's.
      activity: p.events.map((e) => ({ event: e.event_type, at: e.event_at, by: actorLabel(actedBy(e)), reason: e.metadata.via === "review_link" ? outside("expert_reply", e.reason) : theirs(e.reason) })),
    };
  },
});
