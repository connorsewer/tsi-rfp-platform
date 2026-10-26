import { cn } from "@/lib/utils";
import { OwnerForm } from "@/components/work/owner-form";
import { closeRfpAction, reopenRfpAction, saveRfpDetails } from "@/app/work/actions";
import { addPersonFromPicker } from "@/app/settings/people/actions";
import { ENTITY } from "@/lib/domain/enums";
import { wallInput } from "@/lib/rfp/details";
import { entityForLine, RFP_LINES } from "@/lib/rfp/entity";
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
import { IdentityTag } from "@/components/tsi/identity-tag";
import { entityHue } from "@/lib/design/identity";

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
 * WO-UI-04 (shell.md RFP rows), D-198 (DESIGN.md rule 2). Two rows at every width. The name row: the
 * name, the tier, the More menu (How this stage works, who's on it, Edit RFP details, Close) and Export.
 * The facts line: due, owner, decision and The RFP, on one line that never wraps; below @xl it keeps due
 * and The RFP. No counts and no inline acts: approvals live on Overview and in Review, the owner is a
 * plain value, and its Assign dialog opens from `?assign=1`. The decision keeps the system's suggestion
 * beside the person's choice.
 */
/** AI cost lives on Activity and Settings, and "Last time" on Decide's track record, not in every stage header. */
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
  superAdmin = false,
}: {
  frame: RfpFrame;
  actorId: string;
  theRfp?: React.ReactNode;
  /** Edit RFP details, Close and Reopen show only to someone whose save works (a super admin, D-111). */
  canEdit?: boolean;
  /** A viewer reads the owner; who's on it is a writer's to change. */
  canWrite?: boolean;
  /** Export's Word copies show only to someone the Word routes serve (`takesWord`). */
  canTakeWord?: boolean;
  /** D-225: Export shows at every stage. */
  superAdmin?: boolean;
  /** Whether the header offers Close, Reopen (closed by hand) or neither (closed by an outcome). */
  closeState?: "open" | "by_hand" | "outcome";
  /** D-144. What Close as a duplicate offers to keep. */
  duplicates?: Array<{ rfp_id: string; name: string; crm: boolean }>;
  /** D-145: a super admin's Delete, in the header's More menu. */
  remove?: RfpRemoval | null;
}) {
  const { rfp, decision, tier, roster } = frame;
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const entity = rfp.entity ?? entityForLine(rfp.line_of_business);
  const owner = rfp.opportunity_owner_id ? actorName(rfp.opportunity_owner_id, names) : null;
  // A closed RFP is a record. No countdown; the Due fact reads how and when it ended.
  const closed = !!rfp.lifecycle_state?.endsWith("_closed");
  const due = closed ? null : countdown(rfp.submission_deadline, rfp.submission_timezone);
  const tsiAt = tsiDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource);
  const details = canEdit
    ? {
        values: {
          rfp_id: rfp.rfp_id,
          rfp_name: rfp.rfp_name,
          issuer_name: rfp.issuer_name ?? "",
          client_short_name: rfp.client_short_name ?? "",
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
        },
        roster,
        lines: rfp.line_of_business === "TSI_CANADA" ? [...RFP_LINES, "TSI_CANADA"] : RFP_LINES,
        entities: ENTITY,
        save: saveRfpDetails,
      }
    : null;
  return (
    <div data-tour="rfp-header" className="flex flex-col px-4 pt-4 pb-3 transition-[padding] duration-(--dur-2) ease-out-ui @xl:px-rfp @xl:group-data-condensed/head:py-2.5">
      <div className="flex min-w-0 items-center gap-x-3 @max-3xl:flex-wrap @max-3xl:gap-y-1.5 @xl:group-data-condensed/head:flex-nowrap">
        {/* X-13: a long name takes one line beside the tags at @3xl and up (the full name is the title). In a narrower pane (a phone, or the
            work panel beside a docked Ask or the evidence panel) it takes the whole row and the tags wrap under it.
            Folded, the name row stays one line. D-285: on a phone too, and the top bar takes the name over once it scrolls away. */}
        <h1
          data-rfp-title
          className="line-clamp-2 min-w-0 @max-xl:line-clamp-1 text-rfp-title font-semibold @max-3xl:basis-full @3xl:line-clamp-1 @xl:group-data-condensed/head:line-clamp-1 @xl:group-data-condensed/head:basis-auto"
          title={rfp.rfp_name}
        >
          {rfp.rfp_name}
        </h1>
        {rfp.support_tier ? (
          <Tip plain text={tier?.override_flag ? `Assigned by ${actorName(tier.assigned_by, names)}; suggested ${label(tier.recommended_tier).toLowerCase()}` : undefined}><span className="shrink-0">
            <Tag>{label(rfp.support_tier)}</Tag>
          </span></Tip>
        ) : (
          <span className="shrink-0 text-meta text-muted-foreground">Tier not assigned</span>
        )}
        {entity !== "TSI" && (
          <IdentityTag hue={entityHue(entity)} className="shrink-0">
            {label(entity)}
          </IdentityTag>
        )}
        {/* The stage bar's dot already names the stage, so the pill shows only a closed RFP's outcome. Neutral. */}
        {/* The facts line reads "Closed <date> · Lost"; folded, the pill keeps the outcome on the name row. */}
        {closed && <LifecyclePill state={rfp.lifecycle_state} className="hidden shrink-0 @xl:group-data-condensed/head:inline-flex" />}
        {/* Folded, the name row keeps the days left. */}
        {due && <span className="hidden shrink-0 text-table text-muted-foreground tabular-nums @xl:group-data-condensed/head:inline">{due}</span>}
        <RfpMoreMenu
          rfpId={rfp.rfp_id}
          rfpName={rfp.rfp_name}
          close={canEdit ? { close: closeRfpAction, reopen: reopenRfpAction } : null}
          closeState={closeState}
          duplicates={duplicates}
          remove={remove}
          details={details}
          assign={canWrite}
          guide={!closed}
        />
        {/* D-178 (Nikki, 8 Oct): one Export from Draft on, whatever page is open and however much is written. D-225: a super admin's at any stage. */}
        {frame.facts.questions > 0 && (superAdmin || frame.facts.drafted > 0 || STAGES.findIndex((s) => s.key === currentStage(frame.facts)) >= STAGES.findIndex((s) => s.key === "draft")) && (
          <ExportMenu rfpId={rfp.rfp_id} approved={frame.facts.approved} word={canTakeWord} />
        )}
      </div>
      {/* The facts fold away while the work scrolls; hidden, they leave the tab order too. */}
      <div className="grid grid-rows-[1fr] pt-1 transition-[grid-template-rows,opacity,padding,visibility] duration-(--dur-2) ease-out-ui @xl:group-data-condensed/head:invisible @xl:group-data-condensed/head:grid-rows-[0fr] @xl:group-data-condensed/head:pt-0 @xl:group-data-condensed/head:opacity-0">
      {/* D-198: one line that never wraps a fact. The deadline, its zone and its countdown stay whole; the decision gives way by truncating; `overflow-clip` (unlike hidden) can't be scrolled sideways by focus.
          Below 48rem (a phone, or Ask docked beside a narrow pane) the facts may wrap between themselves, so The RFP drops to the next line rather than being cut. */}
      <div className="flex min-h-0 min-w-0 flex-nowrap items-center gap-x-6 @max-3xl:flex-wrap @max-3xl:gap-y-1 overflow-clip [overflow-clip-margin:4px] text-control @max-xl:gap-x-4 [&>*]:shrink-0 [&>*:nth-child(3)]:shrink [&>*:nth-child(3)]:min-w-0">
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
              {tsiAt && <span className="text-muted-foreground @max-3xl:hidden"> ({tsiAt})</span>}
              {/* Phones: "not confirmed" takes the countdown's place, so the line still fits with The RFP. */}
              {due && <span className={cn("text-muted-foreground", !frame.deadlineConfirmed && "@max-xl:hidden")}> · {due}</span>}
              {/* D-259: the same fact Fields and the submission checklist state, so the header never reads as settled when they don't. */}
              {!frame.deadlineConfirmed && (
                <>
                  <span className="text-muted-foreground"> · </span>
                  {/* A link to Fields, where the deadline is confirmed: underlined so it reads as one, muted so it stays a fact. */}
                  <a href={`/rfps/${rfp.rfp_id}/extraction`} className="text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground hover:decoration-solid focus-visible:focus-ring">
                    not confirmed
                  </a>
                </>
              )}
            </span>
          ) : (
            <a href={`/rfps/${rfp.rfp_id}/extraction`} className="text-muted-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
              No deadline yet
            </a>
          )}
        </Fact>
        )}
        {/* Phones keep one fact line; Plan's Who's on it and "Waiting on you" carry the owner. */}
        <Fact term="Deal owner" className="@max-xl:hidden">
          <span className={cn("min-w-0 truncate", owner ? "text-foreground" : "text-muted-foreground")}>{owner ?? "Unassigned"}</span>
        </Fact>
        {/* Phones keep the facts that ask something of you; the Decide tab carries the decision. */}
        <Fact term="Decision" className="@max-xl:hidden">
          {decision ? (
            // Short enough never to truncate; the rest on hover.
            <span
              className="min-w-0 truncate"
              title={`${label(decision.decision)}, recorded by ${actorName(decision.decision_owner_id, names)}${decision.system_recommendation !== decision.decision ? `. The system suggested ${label(decision.system_recommendation).toLowerCase()}.` : ""}`}
            >
              <span className="text-foreground">{label(decision.decision)}</span>
              {/* Narrower than @3xl the word stands alone; the title carries who and the suggestion. */}
              <span className="text-muted-foreground @max-3xl:hidden"> · {firstName(actorName(decision.decision_owner_id, names))}</span>
              {decision.system_recommendation !== decision.decision && <span className="text-muted-foreground @max-3xl:hidden">, over the suggestion</span>}
            </span>
          ) : (
            <span className="text-muted-foreground">Not yet recorded</span>
          )}
        </Fact>
        {/* The CRM record's number and status live in The RFP's "From the CRM", so the facts fit one line. */}
        {theRfp}
      </div>
      </div>
      {/* `?assign=1` (Who's on it, the More menu, Today, "Waiting on you") opens who's on it in place. */}
      {canWrite && <OwnerForm bare rfp_id={rfp.rfp_id} actor_id={actorId} owner_id={rfp.opportunity_owner_id} lead_id={rfp.rfp_lead_id} writer_id={rfp.proposal_writer_ids[0] ?? null} roster={roster} addPerson={canEdit ? addPersonFromPicker : undefined} />}
    </div>
  );
}
