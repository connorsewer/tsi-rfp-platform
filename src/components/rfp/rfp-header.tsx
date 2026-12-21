import { OwnerForm } from "@/components/work/owner-form";
import { closeRfpAction, reopenRfpAction, saveRfpDetails } from "@/app/work/actions";
import { addPersonFromPicker } from "@/app/settings/people/actions";
import { ENTITY, type RfpView } from "@/lib/domain/enums";
import { wallInput } from "@/lib/rfp/details";
import { entityForLine, RFP_LINES } from "@/lib/rfp/entity";
import { ExportMenu } from "./export-menu";
import { type HeaderFold, RfpMoreMenu, type RfpRemoval } from "./rfp-more-menu";
import { HIT_Y } from "@/components/ui/hit-area";
import { cn } from "@/lib/utils";
import { Tag } from "@/components/tsi/state-pill";
import { endedWord } from "@/lib/rfp/state-words";
import { actorName } from "@/lib/shell/people";
import type { RfpFrame } from "@/lib/rfp/frame";
import { formatDeadlineTime, tsiDeadlineTime } from "./dates";
import { DeadlineChip } from "@/components/tsi/deadline-chip";
import { YourMoveChip } from "./your-move-chip";
import { OpenWorkChip, type OpenWorkView } from "./open-work-chip";
import { label } from "./labels";
import { monthDayYear } from "@/lib/format/date";
import { Tip } from "@/components/tsi/tip";
import { IdentityTag } from "@/components/tsi/identity-tag";
import { entityHue } from "@/lib/design/identity";
import { isPersonsOwn } from "@/lib/rfp/mine";

/**
 * WO-UI-04 (shell.md RFP rows), D-198 (DESIGN.md rule 2), D-288 to D-290, D-294, D-332. Two rows at every width: the
 * name, then the deadline as relative time in the attention chip, the open-work chip (D-481 step 3), the tier, the entity, the blue "your move" chip,
 * The RFP, the More menu (How this stage works, who's on it, Edit RFP details, Close) and Export. No facts
 * line, no other count and no inline acts: the deal owner and the decision are on the record in The RFP, approvals
 * live on Overview and in Review, and the Assign dialog opens from `?assign=1`.
 */
/** AI cost lives on Activity and Settings, and "Last time" on Decide's track record, not in every stage header. */
export function RfpHeader({
  frame,
  actorId,
  personId,
  theRfp,
  closeState = "open",
  duplicates,
  remove,
  move,
  ownAct = false,
  otherView,
  openWork = null,
  canAdminister = false,
  canClose = false,
  canWrite = true,
  canTakeWord = false,
}: {
  frame: RfpFrame;
  actorId: string;
  /** D-355: the person's People row; the team fields can hold it instead of the actor id (as the rail reads them). */
  personId?: string;
  theRfp?: React.ReactNode;
  /** Adding a person shows only to someone whose save works (a super admin, D-111, D-536). */
  canAdminister?: boolean;
  /** D-545: Close and Reopen are any writer's. */
  canClose?: boolean;
  /** A viewer reads the owner and the details; who's on it and the details are a writer's to change (D-536). */
  canWrite?: boolean;
  /** Export's Word copies show only to someone the Word routes serve (`takesWord`). */
  canTakeWord?: boolean;
  /** Whether the header offers Close (open) or Reopen (closed by hand or by an outcome, D-545). */
  closeState?: "open" | "by_hand" | "outcome";
  /** D-144. What Close as a duplicate offers to keep. */
  duplicates?: Array<{ rfp_id: string; name: string; crm: boolean }>;
  /** D-145: a super admin's Delete, in the header's More menu. */
  remove?: RfpRemoval | null;
  /** D-289: the act this RFP waits on the person for, as the name row's blue chip. */
  move?: { title: string; href: string } | null;
  /** D-355: an open act of the person's on this RFP waits on them (it is in their Today queue). */
  ownAct?: boolean;
  /** D-516: the view More offers, "Use Lite" in Full or "Use Full" in Lite. */
  otherView?: RfpView;
  /** D-481 step 3: the RFP's open work for the chip and its drawer, from drafting to the send; null elsewhere. */
  openWork?: OpenWorkView | null;
}) {
  const { rfp, tier, roster } = frame;
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const entity = rfp.entity ?? entityForLine(rfp.line_of_business);
  // A closed RFP is a record. No deadline chip; the name row reads how and when it ended.
  const closed = !!rfp.lifecycle_state?.endsWith("_closed");
  // D-290: both clocks, the RFP's own and the person's (D-053, D-164), on hover.
  const tsiAt = tsiDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource);
  const exact = `${formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource)}${tsiAt ? ` (${tsiAt})` : ""}`;
  // Late and the person's own is the blue chip (DESIGN.md rule 3), by the one rule Today and the rail read (D-355).
  const mine = isPersonsOwn(rfp, [actorId, ...(personId ? [personId] : [])], ownAct);
  const details = canWrite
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
  // D-545: Export shows at every stage, once there is a question to put in it.
  const showExport = frame.facts.questions > 0;
  const fold: HeaderFold = {
    facts: [rfp.support_tier ? label(rfp.support_tier) : "Tier not assigned", entity !== "TSI" ? label(entity) : null].filter(Boolean).join(" · "),
    confirmHref: !closed && rfp.submission_deadline && !frame.deadlineConfirmed ? `/rfps/${rfp.rfp_id}/extraction` : null,
    exportOffer: showExport ? { drafted: frame.facts.drafted, word: canTakeWord } : null,
  };
  return (
    // D-294: on every width the frame tucks on scroll. Once the work scrolls the whole header folds away and the
    // top bar's crumb takes the RFP's name (TitleHandoff on a phone, CondenseOnScroll wider); the stage bar stays.
    <div data-tour="rfp-header" className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity,visibility] duration-(--dur-2) ease-out-ui @xl:group-data-condensed/head:invisible @xl:group-data-condensed/head:grid-rows-[0fr] @xl:group-data-condensed/head:opacity-0">
      <div className="flex min-h-0 flex-col overflow-hidden px-4 pt-4 pb-3 @xl:px-rfp @xl:group-data-condensed/head:py-0">
        {/* D-332: two rows at every width. The name has the first to itself, two lines at most (the full name is its title),
            and the standing facts and acts share the second: the deadline, tier, line of business and Your next step, then
            The RFP, More and Export at the right. Where the pane is narrower than @5xl The RFP and Export fold into More; on a phone More
            moves up beside the name and tier, line of business, The RFP and Export fold into it, so the second row is the
            deadline and Your next step, on one line (D-354): "not confirmed" and then the chip's words give way with "…". */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <h1 data-rfp-title className="line-clamp-2 min-w-0 basis-full @max-xl:line-clamp-3 text-rfp-title font-semibold @max-xl:order-first @max-xl:grow @max-xl:basis-[calc(100%-3.5rem)]" title={rfp.rfp_name}>
            {rfp.rfp_name}
          </h1>
          {/* D-354: on a phone the deadline and Your next step keep one line; the chip's words give way ("…") before it wraps. Wider,
              this wrapper is no box at all and its parts sit in the row as before. */}
          <div data-rfp-facts-row className="contents @max-xl:flex @max-xl:min-w-0 @max-xl:basis-full @max-xl:items-center @max-xl:gap-x-3">
          {closed ? (
            <span className="shrink-0 text-control text-muted-foreground tabular-nums @max-xl:min-w-0 @max-xl:shrink @max-xl:truncate">
              Closed {frame.closedAt ? `${monthDayYear(frame.closedAt)} · ` : ""}
              {endedWord(rfp.lifecycle_state!)}
            </span>
          ) : rfp.submission_deadline ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 @max-xl:min-w-0 @max-xl:shrink">
              <DeadlineChip deadline={rfp.submission_deadline} timezone={rfp.submission_timezone} mine={mine} exact={`Due ${exact}`} />
              {/* D-259: the same fact Fields and the submission checklist state, so the header never reads as settled when they don't.
                  A link to Fields, where the deadline is confirmed: underlined so it reads as one, muted so it stays a fact. */}
              {!frame.deadlineConfirmed && (
                <a href={`/rfps/${rfp.rfp_id}/extraction`} className={cn(HIT_Y, "min-w-0 truncate text-meta text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground hover:decoration-solid focus-visible:focus-ring")}>
                  not confirmed
                </a>
              )}
            </span>
          ) : (
            <a href={`/rfps/${rfp.rfp_id}/extraction`} className="shrink-0 text-control text-muted-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
              No deadline yet
            </a>
          )}
          {openWork && !closed && <OpenWorkChip rfpName={rfp.rfp_name} open={openWork} />}
          {rfp.support_tier ? (
            <Tip plain text={tier?.override_flag ? `Assigned by ${actorName(tier.assigned_by, names)}; suggested ${label(tier.recommended_tier).toLowerCase()}` : undefined}><span data-rfp-facts className="shrink-0 @max-xl:hidden">
              <Tag>{label(rfp.support_tier)}</Tag>
            </span></Tip>
          ) : (
            <span data-rfp-facts className="shrink-0 text-meta text-muted-foreground @max-xl:hidden">Tier not assigned</span>
          )}
          {entity !== "TSI" && (
            <IdentityTag hue={entityHue(entity)} className="shrink-0 @max-xl:hidden">
              {label(entity)}
            </IdentityTag>
          )}
          {move && <YourMoveChip move={move} />}
          </div>
          <span data-rfp-acts className="ml-auto flex shrink-0 items-center gap-3 @max-xl:-order-1 @max-xl:ml-0">
            {/* The CRM record's number and status, the deal owner and the decision live in The RFP. */}
            {theRfp && <span data-rfp-link className="inline-flex @max-5xl:hidden">{theRfp}</span>}
            <RfpMoreMenu
              rfpId={rfp.rfp_id}
              rfpName={rfp.rfp_name}
              close={canClose ? { close: closeRfpAction, reopen: reopenRfpAction } : null}
              closeState={closeState}
              duplicates={duplicates}
              remove={remove}
              details={details}
              assign={canWrite}
              guide={!closed}
              fold={fold}
              otherView={otherView}
            />
            {/* D-178 (Nikki, 8 Oct): one Export, whatever page is open and however much is written. D-545: at every stage. */}
            {showExport && <ExportMenu rfpId={rfp.rfp_id} drafted={frame.facts.drafted} word={canTakeWord} className="@max-5xl:hidden" />}
          </span>
        </div>
        {/* `?assign=1` (Who works on it, the More menu, Today, the Your move chip) opens who's on it in place. */}
        {canWrite && <OwnerForm bare rfp_id={rfp.rfp_id} actor_id={actorId} owner_id={rfp.opportunity_owner_id} lead_id={rfp.rfp_lead_id} writer_id={rfp.proposal_writer_ids[0] ?? null} roster={roster} addPerson={canAdminister ? addPersonFromPicker : undefined} />}
      </div>
    </div>
  );
}
