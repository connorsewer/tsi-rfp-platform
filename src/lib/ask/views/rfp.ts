import { exhibitsOf } from "@/lib/exhibits/read";
import { chainStatus } from "@/lib/chain/status";
import { packageRead } from "@/lib/chain/status-words";
import { openMatchSuggestions } from "@/lib/crm/match";
import { awardWords } from "@/lib/rfp/award-date";
import { rfpBrief } from "@/lib/rfp/brief";
import { rfpFrame } from "@/lib/rfp/frame";
import { rfpLanding } from "@/lib/rfp/landing";
import { rfpViewOfPerson } from "@/lib/rfp/rfp-view";
import { CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { currentStage, shownStages, stageProgress } from "@/lib/rfp/stages";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { actorName } from "@/lib/shell/people";
import { outside } from "../untrusted";
import { defineView } from "../view";
import { actsViewer, turnActs } from "./acts";
import { openWorkBlock } from "./open-work";

/** The drawer lists the first files and counts the rest. */
const FILES_SHOWN = 8;

/**
 * The RFP. Its address lands on a stage, so its view reads what frames every stage: the header's
 * facts, the stage bar, what the RFP is busy with or waits on, "The RFP" drawer (what needs you, the
 * key fields, the requirements and Q&A counts, the files, what the CRM adds), and where the address
 * lands for this person. The fields as read and the files' names are the buyer's, an act's line can
 * name the buyer's file, and the CRM's words are the CRM's: all of it comes back marked. The CRM's
 * review links are named, never given: a share link opens its file to whoever holds it.
 */
export const rfpView = defineView({
  route: "/rfps/[rfp_id]",
  title: "The RFP",
  roleShaped: true,
  read: async (ctx) => {
    const { db, principal, params } = ctx;
    const { rfp_id } = params;
    const frame = rfpFrame(db, rfp_id);
    if (!frame) return null;
    const { rfp, decision, tier, facts } = frame;
    const names = new Map(frame.roster.map((p) => [p.person_id, p.name] as const));
    const name = (id: string | null | undefined) => (id ? actorName(id, names) : null);
    const viewer = actsViewer(principal);
    const acts = turnActs(ctx).filter((a) => a.rfpId === rfp_id);
    const status = chainStatus(db, rfp_id, viewer, new Date(), acts);
    const read = packageRead(status);
    const brief = rfpBrief(db, rfp_id, acts);
    const closed = CLOSED_STATES.has(rfp.lifecycle_state);
    // "Same RFP?" asked on the header, until someone answers it.
    const match = closed ? undefined : openMatchSuggestions(db).find((m) => m.rfp_id === rfp_id);
    const exhibits = exhibitsOf(db, rfp_id);
    const act = (title: string, detail?: string | null) => outside("buyer_file", detail ? `${title} · ${detail}` : title);
    return {
      rfp: {
        rfp_id,
        name: rfp.rfp_name,
        issuer: rfp.issuer_name,
        ...(rfp.client_short_name ? { client_short_name: rfp.client_short_name } : {}),
        solicitation_number: rfp.solicitation_number,
        line_of_business: rfp.line_of_business,
        state: rfp.lifecycle_state,
        closed,
        due: rfp.submission_deadline,
        submission_time_zone: rfp.submission_timezone,
        questions_due: rfp.questions_deadline,
        // D-259: the buyer's other dates, only when the RFP has them. One the read found and nobody confirmed is on Fields, not here.
        ...(rfp.pre_bid_datetime ? { pre_bid_meeting: rfp.pre_bid_datetime } : {}),
        ...(rfp.q_and_a_release_datetime ? { answers_posted: rfp.q_and_a_release_datetime } : {}),
        // D-382: a day or a month only ("December 2026"), as the buyer gave it.
        ...(rfp.award_expected_datetime ? { award_expected: awardWords(rfp.award_expected_datetime, rfp.submission_timezone) } : {}),
      },
      deal_owner: name(rfp.opportunity_owner_id),
      lead: name(rfp.rfp_lead_id),
      writers: rfp.proposal_writer_ids.map(name),
      tier: rfp.support_tier ? { tier: rfp.support_tier, ...(tier?.override_flag ? { assigned_by: name(tier.assigned_by), suggested: tier.recommended_tier } : {}) } : null,
      decision: decision ? { decision: decision.decision, by: name(decision.decision_owner_id), at: decision.decided_at, against_suggestion: decision.system_recommendation !== decision.decision ? decision.system_recommendation : null } : null,
      stage: currentStage(facts),
      stages: shownStages(teamFeaturesOn()).map((s) => {
        const p = stageProgress(s.key, facts, teamFeaturesOn());
        return { stage: s.key, label: s.label, done: p.done, progress: p.text };
      }),
      counts: frame.counts,
      // D-481 step 4: the header's "N open" chip and its drawer, and the stage bar's counts (by_stage), from drafting to the send.
      open_work: openWorkBlock(ctx, rfp_id, rfp.lifecycle_state),
      lands_on: await rfpLanding(rfp_id, facts, principal.role, () => acts, "", rfpViewOfPerson(db, principal.person_id)),
      // A closed RFP lands on its Overview (D-193), but its outcome and debrief are still recorded on Debrief.
      still_open_when_closed: closed ? { what: "Record the outcome and the debrief", opens: `/rfps/${rfp_id}/submission/debrief` } : null,
      // The stage bar's line: a step running or stopped, drafting, checks, or the act it waits on.
      now: {
        running: status.running ? { step: status.running.name, message: status.running.message } : null,
        stopped: status.failed ? { step: status.failed.name, message: status.failed.message } : null,
        drafting: status.drafting,
        answers_being_checked: status.checking,
        waiting_on: status.waiting ? act(status.waiting.title) : null,
      },
      needs_you: brief.confirm.map((c) => ({ act: act(c.title, c.detail), opens: c.href })),
      key_facts: brief.fields.map((f) => ({ field: f.label, value: outside("buyer_file", f.value), confirmed: f.confirmed })),
      fields_open: brief.fieldsOpen,
      reading: read ? { step: read.name, status: read.status, message: read.message } : null,
      requirements: brief.requirements,
      buyer_qa: { to_send: brief.qa.drafts, waiting_on_the_buyer: brief.qa.sent, answered: brief.qa.answered, questions_due: brief.qa.questions_deadline },
      files: brief.files.slice(0, FILES_SHOWN).map((f) => ({ name: outside("buyer_file", f.name), type: f.type })),
      more_files: Math.max(0, brief.files.length - FILES_SHOWN),
      // D-222: TSI's own files that go in with the response; the Exhibits view lists them.
      exhibits: { count: exhibits.length, not_used_yet: exhibits.filter((e) => !e.ties.length).length, opens: `/rfps/${rfp_id}/exhibits` },
      triage_checks_recorded: brief.attested,
      from_the_crm: brief.crm.filter((f) => !f.href).map((f) => ({ field: f.label, value: outside("crm_note", f.value) })),
      crm_review_links: brief.crm.filter((f) => f.href).map((f) => f.label),
      same_rfp_in_the_crm: match ? { record: match.crm_number, name: outside("crm_note", match.crm_name), issuer: outside("crm_note", match.crm_issuer), due: match.crm_due } : null,
    };
  },
});
