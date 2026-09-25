import { cn } from "@/lib/utils";
import { OwnerForm } from "@/components/work/owner-form";
import { saveRfpDetails, setRfpClosed } from "@/app/work/actions";
import { ENTITY } from "@/lib/domain/enums";
import { wallInput } from "@/lib/rfp/details";
import { entityForLine, RFP_LINES } from "@/lib/rfp/entity";
import { RfpDetailsDialog } from "./details-dialog";
import { Tag } from "@/components/tsi/state-pill";
import { LifecyclePill } from "./lifecycle-pill";
import { actorName } from "@/lib/shell/people";
import type { RfpFrame } from "@/lib/rfp/frame";
import { lastBidPhrase, type LastBid } from "@/lib/write/last-time";
import { daysUntil, formatDeadlineTime, isPast } from "./dates";
import { label } from "./labels";

function Fact({ term, children, className }: { term: string; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap", className)}>
      <span className="text-muted-foreground">{term}</span>
      {children}
    </span>
  );
}

function countdown(iso: string | null, timezone: string | null): string | null {
  const days = daysUntil(iso, new Date(), timezone);
  if (days === null) return null;
  if (days < 0) return `${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"} overdue`;
  if (days === 0) return isPast(iso, new Date(), timezone) ? "passed today" : "today";
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * WO-UI-04 (shell.md RFP rows). One block: name, state, tier, then one line of facts.
 * Owner "Unassigned" is plain text plus Assign, never amber. The decision keeps the
 * system's suggestion beside the person's choice.
 */
/** "Danielle (Dani) Smathers" goes by Dani. */
const firstName = (name: string) => /\(([^)]+)\)/.exec(name)?.[1].trim().split(/\s+/)[0] ?? name.trim().split(/\s+/)[0];

/** Audit W-17: AI cost lives on Activity and Settings, not in every stage header. */
/** Where the RFP came from in Zoho, when it did: its number and Zoho's own status. */
export interface ZohoLine {
  zoho_number: string | null;
  status: string | null;
  disposition: string | null;
}

export function RfpHeader({
  frame,
  actorId,
  lastBid,
  theRfp,
  zoho,
  closeState = "open",
}: {
  frame: RfpFrame;
  actorId: string;
  lastBid?: LastBid | null;
  theRfp?: React.ReactNode;
  zoho?: ZohoLine | null;
  /** Whether the header offers Close, Reopen (closed by hand) or neither (closed by an outcome). */
  closeState?: "open" | "by_hand" | "outcome";
}) {
  const { rfp, decision, tier, roster } = frame;
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const owner = rfp.opportunity_owner_id ? actorName(rfp.opportunity_owner_id, names) : null;
  const due = countdown(rfp.submission_deadline, rfp.submission_timezone);
  return (
    <div className="flex flex-col gap-1 px-4 pt-4 pb-3 @xl:px-6">
      <div className="flex min-w-0 items-center gap-x-3 @max-xl:flex-wrap @max-xl:gap-y-1.5">
        {/* Phones: the name takes two lines and the state wraps under it, rather than a clipped name. */}
        <h1 className="min-w-0 truncate text-title font-semibold @max-xl:line-clamp-2 @max-xl:basis-full @max-xl:whitespace-normal" title={rfp.rfp_name}>
          {rfp.rfp_name}
        </h1>
        <RfpDetailsDialog
          values={{
            rfp_id: rfp.rfp_id,
            rfp_name: rfp.rfp_name,
            issuer_name: rfp.issuer_name ?? "",
            solicitation_number: rfp.solicitation_number ?? "",
            line_of_business: rfp.line_of_business ?? "",
            entity: rfp.entity ?? entityForLine(rfp.line_of_business),
            submission_deadline: wallInput(rfp.submission_deadline, rfp.submission_timezone),
            submission_timezone: rfp.submission_timezone ?? "",
            questions_deadline: wallInput(rfp.questions_deadline, rfp.submission_timezone),
            rfx_type: rfp.rfx_type ?? "",
            account_type: rfp.account_type,
            estimated_annual_value: rfp.estimated_annual_value_usd === null ? "" : String(rfp.estimated_annual_value_usd),
            estimated_total_value: rfp.estimated_total_value_usd === null ? "" : String(rfp.estimated_total_value_usd),
            strategic_value: rfp.strategic_value,
            complexity: rfp.complexity_candidate,
            service_scope: rfp.service_scope.join(", "),
            proposal_writer_ids: rfp.proposal_writer_ids,
            submission_method: rfp.submission_method,
          }}
          roster={roster}
          lines={rfp.line_of_business === "TSI_CANADA" ? [...RFP_LINES, "TSI_CANADA"] : RFP_LINES}
          entities={ENTITY}
          save={saveRfpDetails}
          close={setRfpClosed}
          closeState={closeState}
        />
        {/* Audit C-01: the lifecycle is a state, not the viewer's move, so the pill stays neutral. */}
        <LifecyclePill state={rfp.lifecycle_state} className="shrink-0" />
        {rfp.support_tier ? (
          <span className="shrink-0" title={tier?.override_flag ? `Assigned by ${actorName(tier.assigned_by, names)}; suggested ${label(tier.recommended_tier).toLowerCase()}` : undefined}>
            <Tag>{label(rfp.support_tier)}</Tag>
          </span>
        ) : (
          <span className="text-meta text-muted-foreground">Tier not assigned</span>
        )}
      </div>
      {/* Audit RF-27: the facts wrap rather than clip, and `overflow-clip` (unlike hidden) can't be scrolled sideways by focus. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-1 overflow-clip [overflow-clip-margin:4px] text-table @max-xl:gap-x-4 [&>*]:shrink-0 [&>*:nth-child(3)]:min-w-28 [&>*:nth-child(3)]:shrink">
        <Fact term="Due">
          {rfp.submission_deadline ? (
            <span className="tabular-nums">
              <span className="font-semibold text-foreground">{formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource)}</span>
              {due && <span className="text-muted-foreground"> · {due}</span>}
            </span>
          ) : (
            <a href={`/rfps/${rfp.rfp_id}/extraction`} className="text-muted-foreground underline-offset-2 hover:underline">
              Not extracted
            </a>
          )}
        </Fact>
        {/* Audit RF-28: phones keep one fact line; Plan's Who's on it and "Waiting on you" carry the owner. */}
        <Fact term="Owner" className="@max-xl:hidden">
          <span className="text-foreground">{owner ?? "Unassigned"}</span>
          <OwnerForm rfp_id={rfp.rfp_id} actor_id={actorId} owner_id={rfp.opportunity_owner_id} lead_id={rfp.rfp_lead_id} roster={roster} compact />
        </Fact>
        {/* Phones keep the two facts that ask something of you; the Decide tab carries the decision. */}
        <Fact term="Decision" className="@max-xl:hidden">
          {decision ? (
            // Audit W-17: short enough never to truncate; the rest on hover.
            <span
              className="min-w-0 truncate"
              title={`${label(decision.decision)}, recorded by ${actorName(decision.decision_owner_id, names)}${decision.system_recommendation !== decision.decision ? `. The system suggested ${label(decision.system_recommendation).toLowerCase()}.` : ""}`}
            >
              <span className="text-foreground">{label(decision.decision)}</span>
              <span className="text-muted-foreground"> · {firstName(actorName(decision.decision_owner_id, names))}</span>
              {decision.system_recommendation !== decision.decision && <span className="text-muted-foreground"> · over suggestion</span>}
            </span>
          ) : (
            <span className="text-muted-foreground">Not yet recorded</span>
          )}
        </Fact>
        {theRfp}
        {lastBid && (
          <Fact term="Last time" className="@max-xl:hidden">
            <a
              href={`/rfps/${lastBid.rfp_id}`}
              className="text-foreground underline-offset-2 hover:underline"
              title={[lastBid.rfp_name, lastBid.reason && `Reason: ${lastBid.reason}`, lastBid.awarded_to && `Awarded to ${lastBid.awarded_to}`].filter(Boolean).join(" · ")}
            >
              {lastBidPhrase(lastBid)}
            </a>
            {lastBid.reason && <span className="max-w-48 truncate text-muted-foreground">{lastBid.reason}</span>}
          </Fact>
        )}
        {zoho && (
          <Fact term="Zoho" className="@max-xl:hidden">
            <span className="text-muted-foreground" title="Imported from Zoho's RFP module under Settings › Zoho">
              {[zoho.zoho_number, zoho.disposition ?? zoho.status].filter(Boolean).join(" · ") || "Linked"}
            </span>
          </Fact>
        )}
      </div>
    </div>
  );
}
