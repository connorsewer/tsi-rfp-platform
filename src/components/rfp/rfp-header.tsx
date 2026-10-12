import { Suspense } from "react";
import { cn } from "@/lib/utils";
import { PageHint } from "@/components/shell/page-hint";
import { OwnerForm } from "@/components/work/owner-form";
import { closeRfpAction, reopenRfpAction, saveRfpDetails } from "@/app/work/actions";
import { addPersonFromPicker } from "@/app/settings/people/actions";
import { ENTITY } from "@/lib/domain/enums";
import { wallInput } from "@/lib/rfp/details";
import { entityForLine, RFP_LINES } from "@/lib/rfp/entity";
import { RfpDetailsDialog } from "./details-dialog";
import { ExportMenu } from "./export-menu";
import { currentStage, STAGES } from "./stages";
import { RfpMoreMenu, type RfpRemoval } from "./rfp-more-menu";
import { Tag } from "@/components/tsi/state-pill";
import { endedWord, LifecyclePill } from "./lifecycle-pill";
import { actorName } from "@/lib/shell/people";
import type { RfpFrame } from "@/lib/rfp/frame";
import { daysLeft } from "@/lib/time/zone";
import { formatDeadlineTime, isPast, tsiDeadlineTime } from "./dates";
import { label } from "./labels";
import { firstName } from "@/lib/text/first-name";
import { monthDayYear } from "@/lib/format/date";
import { Tip } from "@/components/tsi/tip";

function Fact({ term, children, className }: { term: string; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap", className)}>
      <span className="text-muted-foreground">{term}</span>
      {children}
    </span>
  );
}

function countdown(iso: string | null, timezone: string | null): string | null {
  const days = daysLeft(iso, new Date(), timezone);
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

/** Audit W-17, IX-41: AI cost lives on Activity and Settings, and "Last time" on Decide's track record, not in every stage header. */
export function RfpHeader({
  frame,
  actorId,
  theRfp,
  closeState = "open",
  duplicates,
  remove,
  canEdit = false,
  canWrite = true,
  canTakeWord = false,
  line,
}: {
  frame: RfpFrame;
  actorId: string;
  theRfp?: React.ReactNode;
  /** Audit A5-15: the pencil, Close and Reopen show only to someone whose save works (a super admin, D-111). */
  canEdit?: boolean;
  /** Design C1: a viewer reads the owner; Assign and Change are a writer's. */
  canWrite?: boolean;
  /** Oversight L1 on #390: Export's Word copies show only to someone the Word routes serve (`takesWord`). */
  canTakeWord?: boolean;
  /** Whether the header offers Close, Reopen (closed by hand) or neither (closed by an outcome). */
  closeState?: "open" | "by_hand" | "outcome";
  /** D-144. What Close as a duplicate offers to keep. */
  duplicates?: Array<{ rfp_id: string; name: string; crm: boolean }>;
  /** D-145: a super admin's Delete, in the header's More menu. */
  remove?: RfpRemoval | null;
  /** D-193 (C4b): one plain line after "The RFP" ("18 of 62 approved"; closed, "$2.1M · 12 answers marked for reuse"). */
  line?: string | null;
}) {
  const { rfp, decision, tier, roster } = frame;
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const owner = rfp.opportunity_owner_id ? actorName(rfp.opportunity_owner_id, names) : null;
  // Design audit B8: a closed RFP is a record. No countdown; the Due fact reads how and when it ended.
  const closed = !!rfp.lifecycle_state?.endsWith("_closed");
  const due = closed ? null : countdown(rfp.submission_deadline, rfp.submission_timezone);
  const tsiAt = tsiDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource);
  return (
    <div data-tour="rfp-header" className="flex flex-col px-4 pt-4 pb-3 transition-[padding] duration-(--dur-2) ease-out-ui @xl:px-rfp @xl:group-data-condensed/head:py-2.5">
      <div className="flex min-w-0 items-center gap-x-3 @max-xl:flex-wrap @max-xl:gap-y-1.5">
        {/* Phones: the name takes two lines and the state wraps under it, rather than a clipped name. */}
        <h1 className="min-w-0 truncate text-title font-semibold @max-xl:line-clamp-2 @max-xl:basis-full @max-xl:whitespace-normal" title={rfp.rfp_name}>
          {rfp.rfp_name}
        </h1>
        {canEdit && (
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
          />
        )}
        <RfpMoreMenu rfpId={rfp.rfp_id} rfpName={rfp.rfp_name} close={canEdit ? { close: closeRfpAction, reopen: reopenRfpAction } : null} closeState={closeState} duplicates={duplicates} remove={remove} />
        {/* U3-18: the stage bar's dot already names the stage, so the pill shows only a closed RFP's outcome. Audit C-01: neutral. */}
        {/* Design audit B8: the facts line reads "Closed <date> · Lost"; folded, the pill keeps the outcome on the name row. */}
        {closed && <LifecyclePill state={rfp.lifecycle_state} className="hidden shrink-0 @xl:group-data-condensed/head:inline-flex" />}
        {/* Audit 6 P1: folded, the name row keeps the days left. */}
        {due && <span className="hidden shrink-0 text-table text-muted-foreground tabular-nums @xl:group-data-condensed/head:inline">{due}</span>}
        {rfp.support_tier ? (
          <Tip plain text={tier?.override_flag ? `Assigned by ${actorName(tier.assigned_by, names)}; suggested ${label(tier.recommended_tier).toLowerCase()}` : undefined}><span className="shrink-0">
            <Tag>{label(rfp.support_tier)}</Tag>
          </span></Tip>
        ) : (
          <span className="text-meta text-muted-foreground">Tier not assigned</span>
        )}
        {/* D-178 (Nikki, 8 Oct): one Export from Draft on, whatever page is open and however much is written. */}
        {frame.facts.questions > 0 && (frame.facts.drafted > 0 || STAGES.findIndex((s) => s.key === currentStage(frame.facts)) >= STAGES.findIndex((s) => s.key === "draft")) && (
          <ExportMenu rfpId={rfp.rfp_id} approved={frame.facts.approved} word={canTakeWord} />
        )}
      </div>
      {/* Audit 6 P1: the facts fold away while the work scrolls; hidden, they leave the tab order too. */}
      <div className="grid grid-rows-[1fr] pt-1 transition-[grid-template-rows,opacity,padding,visibility] duration-(--dur-2) ease-out-ui @xl:group-data-condensed/head:invisible @xl:group-data-condensed/head:grid-rows-[0fr] @xl:group-data-condensed/head:pt-0 @xl:group-data-condensed/head:opacity-0">
      {/* Audit RF-27: the facts wrap rather than clip, and `overflow-clip` (unlike hidden) can't be scrolled sideways by focus. */}
      <div className="flex min-h-0 min-w-0 flex-wrap items-center gap-x-6 gap-y-1 overflow-clip [overflow-clip-margin:4px] text-table @max-xl:gap-x-4 [&>*]:shrink-0 [&>*:nth-child(3)]:min-w-28 [&>*:nth-child(3)]:shrink">
        {closed ? (
          <Fact term="Closed">
            <span className="tabular-nums text-foreground">
              {frame.closedAt ? `${monthDayYear(frame.closedAt)} · ` : ""}
              {endedWord(rfp.lifecycle_state!)}
            </span>
          </Fact>
        ) : (
        <Fact term="Due">
          {rfp.submission_deadline ? (
            <span className="tabular-nums">
              <span className="font-semibold text-foreground">{formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource)}</span>
              {tsiAt && <span className="text-muted-foreground"> ({tsiAt})</span>}
              {due && <span className="text-muted-foreground"> · {due}</span>}
            </span>
          ) : (
            <a href={`/rfps/${rfp.rfp_id}/extraction`} className="text-muted-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
              No deadline yet
            </a>
          )}
        </Fact>
        )}
        {/* Audit RF-28: phones keep one fact line; Plan's Who's on it and "Waiting on you" carry the owner. */}
        <Fact term="Owner" className="@max-xl:hidden">
          <span className="text-foreground">{owner ?? "Unassigned"}</span>
          {canWrite && <OwnerForm rfp_id={rfp.rfp_id} actor_id={actorId} owner_id={rfp.opportunity_owner_id} lead_id={rfp.rfp_lead_id} writer_id={rfp.proposal_writer_ids[0] ?? null} roster={roster} addPerson={canEdit ? addPersonFromPicker : undefined} compact />}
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
              {decision.system_recommendation !== decision.decision && <span className="text-muted-foreground">, against the suggestion</span>}
            </span>
          ) : (
            <span className="text-muted-foreground">Not yet recorded</span>
          )}
        </Fact>
        {/* P1 (beauty pass): the CRM record's number and status live in The RFP's "From the CRM", so the facts fit one line. */}
        {theRfp}
        {line && <span className="text-muted-foreground tabular-nums">{line}</span>}
      </div>
      </div>
      {/* DESIGN.md Page frame (audit C5): the page hint sits under the title row, not in a banner above it. */}
      {/* Design audit B8: a stage tip teaches the work; a closed RFP has none left. */}
      {!closed && (
        <Suspense fallback={null}>
          <PageHint under className="pt-2 @xl:group-data-condensed/head:hidden" />
        </Suspense>
      )}
    </div>
  );
}
