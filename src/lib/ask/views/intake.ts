import { intakeList, outcomeLabel } from "@/lib/intake/intake-view";
import { outside } from "../untrusted";
import { defineView } from "../view";

/**
 * Intake, opened on `?show=` as the page is: the items still waiting on a person, or all of them
 * with the open ones first, each with how the system read it and what was decided. A subject and
 * a sender are the email's, or the buyer portal's for a notice the portal watch brought in; both
 * come back marked. It never seeds the demo queue, which the page does on a laptop copy.
 */
export const intakeView = defineView({
  route: "/intake",
  title: "Intake",
  read: ({ db, search }) => {
    const rows = intakeList(db);
    const show = search.get("show") === "all" ? "all" : "open";
    const open = rows.filter((r) => r.open);
    return {
      show,
      waiting_on_a_person: open.length,
      not_read_yet: open.filter((r) => r.classification === "unclassified" && !r.failed).length,
      could_not_read: open.filter((r) => r.failed).length,
      all: rows.length,
      items: rows
        .filter((r) => show === "all" || r.open)
        .sort((a, b) => Number(b.open) - Number(a.open))
        .map((r) => {
          const theirs = (text: string | null) => outside(r.channel === "portal_notification" ? "portal_listing" : "intake_email", text);
          return {
            id: r.id,
            received_at: r.received,
            subject: theirs(r.subject),
            sender: theirs(r.sender),
            channel: r.channel,
            state: r.state,
            demo: r.demo,
            duplicate_of: r.duplicate_of,
            needs_a_person: r.mine,
            read: r.failed ? { state: "failed" } : r.classification === "unclassified" ? { state: "not_read" } : { state: "read", classification: r.classification, confidence: r.confidence, action: r.recommended_action },
            past_bids_like_this: r.fit?.full ?? null,
            outcome: r.converted
              ? { outcome: r.review_outcome === "added_to_rfp" ? "added_to_rfp" : "converted", rfp_id: r.converted.id, rfp: r.converted.name }
              : r.review_outcome
                ? { outcome: r.review_outcome, said: r.routed_to ? `Routed to ${r.routed_to}` : outcomeLabel(r.review_outcome) }
                : null,
          };
        }),
    };
  },
});
