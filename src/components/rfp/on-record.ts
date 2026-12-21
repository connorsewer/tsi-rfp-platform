import { formatDeadlineTime, tsiDeadlineTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import type { RfpFrame } from "@/lib/rfp/frame";
import { monthDay } from "@/lib/format/date";
import { actorName } from "@/lib/shell/people";

export interface RecordRow {
  key: "due" | "owner" | "decision";
  label: string;
  value: string;
  muted?: boolean;
  /** The decision as a signed line (D-292): the word, then who recorded it, when, and what the system suggested when it differed. */
  signed?: { word: string; id: string; name: string; line: string };
}

/**
 * D-290: the RFP's facts on the record, which the header leaves out: the exact deadline on both clocks, the deal owner
 * and the decision. The RFP drawer's "On the record" and Overview's properties read the same rows, so they never differ.
 */
export function onRecord(frame: RfpFrame, decidedAt?: string | null, team = true): RecordRow[] {
  const rows = recordRows(frame, decidedAt);
  // D-650: with the team features off, nothing is said to be missing about a deal owner or a pursue decision; one on record still shows.
  return team ? rows : rows.filter((r) => r.key === "due" || !r.muted);
}

function recordRows(frame: RfpFrame, decidedAt?: string | null): RecordRow[] {
  const { rfp, decision, roster } = frame;
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const tsiAt = tsiDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource);
  return [
    rfp.submission_deadline
      ? { key: "due", label: "Due", value: `${formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource)}${tsiAt ? ` (${tsiAt})` : ""}${frame.deadlineConfirmed ? "" : " · not confirmed"}` }
      : { key: "due", label: "Due", value: "No deadline yet", muted: true },
    rfp.opportunity_owner_id ? { key: "owner", label: "Deal owner", value: actorName(rfp.opportunity_owner_id, names) } : { key: "owner", label: "Deal owner", value: "Unassigned", muted: true },
    decision ? decisionRow(decision, actorName(decision.decision_owner_id, names), decidedAt ?? decision.decided_at) : { key: "decision", label: "Decision", value: "Not yet recorded", muted: true },
  ];
}

function decisionRow(decision: NonNullable<RfpFrame["decision"]>, name: string, at: string | null): RecordRow {
  const over = decision.system_recommendation !== decision.decision ? ` (the system suggested: ${label(decision.system_recommendation).toLowerCase()})` : "";
  const word = label(decision.decision);
  return {
    key: "decision",
    label: "Decision",
    value: `${word} · ${name}${over}`,
    signed: { word, id: decision.decision_owner_id, name, line: `${name}${at ? `, ${monthDay(at)}` : ""}${over}` },
  };
}
