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
import { endedWord } from "./lifecycle-pill";
import { actorName } from "@/lib/shell/people";
import type { RfpFrame } from "@/lib/rfp/frame";
import { formatDeadlineTime, tsiDeadlineTime } from "./dates";
import { DeadlineChip } from "@/components/tsi/deadline-chip";
import { YourMoveChip } from "./your-move-chip";
import { label } from "./labels";
import { monthDayYear } from "@/lib/format/date";
import { Tip } from "@/components/tsi/tip";
import { IdentityTag } from "@/components/tsi/identity-tag";
import { entityHue } from "@/lib/design/identity";

/**
 * WO-UI-04 (shell.md RFP rows), D-198 (DESIGN.md rule 2), D-288 to D-290, D-294. One row at every width: the
 * name, the deadline as relative time in the attention chip, the tier, the entity, the blue "your move" chip,
 * then The RFP, the More menu (How this stage works, who's on it, Edit RFP details, Close) and Export. No facts
 * line, no counts and no inline acts: the deal owner and the decision are on the record in The RFP, approvals
 * live on Overview and in Review, and the Assign dialog opens from `?assign=1`.
 */
/** AI cost lives on Activity and Settings, and "Last time" on Decide's track record, not in every stage header. */
export function RfpHeader({
  frame,
  actorId,
  theRfp,
  closeState = "open",
  duplicates,
  remove,
  move,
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
  /** D-289: the act this RFP waits on the person for, as the name row's blue chip. */
  move?: { title: string; href: string } | null;
}) {
  const { rfp, tier, roster } = frame;
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const entity = rfp.entity ?? entityForLine(rfp.line_of_business);
  // A closed RFP is a record. No deadline chip; the name row reads how and when it ended.
  const closed = !!rfp.lifecycle_state?.endsWith("_closed");
  // D-290: both clocks, the RFP's own and the person's (D-053, D-164), on hover.
  const tsiAt = tsiDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource);
  const exact = `${formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource)}${tsiAt ? ` (${tsiAt})` : ""}`;
  // Late and the person's own is the blue chip (DESIGN.md rule 3).
  const mine = [rfp.opportunity_owner_id, rfp.rfp_lead_id, ...rfp.proposal_writer_ids].includes(actorId);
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
    // D-294: on every width the frame tucks on scroll. Once the work scrolls the whole header folds away and the
    // top bar's crumb takes the RFP's name (TitleHandoff on a phone, CondenseOnScroll wider); the stage bar stays.
    <div data-tour="rfp-header" className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity,visibility] duration-(--dur-2) ease-out-ui @xl:group-data-condensed/head:invisible @xl:group-data-condensed/head:grid-rows-[0fr] @xl:group-data-condensed/head:opacity-0">
      <div className="flex min-h-0 flex-col overflow-hidden px-4 pt-4 pb-3 @xl:px-rfp @xl:group-data-condensed/head:py-0">
        {/* D-198 rule 2, revised by D-290: one row and no facts line. The deadline is relative time in the attention chip,
            with both clocks on hover; the deal owner and the decision are on the record in The RFP. */}
        <div className="flex min-w-0 items-start gap-x-3 gap-y-1.5 @max-xl:flex-wrap @max-xl:items-center">
          {/* The name and its chips wrap within their own cluster, so The RFP, More and Export never take a line of their own
              beside a pane. Narrower than @xl the cluster opens up (contents): the name takes the first line, and the chips and then
              The RFP, More and Export flow after it from the left edge, so the acts join the last chip line when it has room (UI review PR 10). */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5 @max-xl:contents">
            {/* X-13: a long name takes one line beside the chips at @3xl and up, cut mid-word so it fills its room (the full name is the title);
                it keeps 20rem at least, and where the chips would leave it less the last of them wrap to a second line. Narrower it takes
                the whole row and the chips wrap under it. D-285: on a phone it is one line, and the top bar takes it over once it scrolls away. */}
            <h1
              data-rfp-title
              className="min-w-0 shrink text-rfp-title font-semibold @max-3xl:basis-full @max-3xl:line-clamp-2 @max-xl:line-clamp-1 @3xl:min-w-[min(100%,20rem)] @3xl:flex-1 @3xl:truncate"
              title={rfp.rfp_name}
            >
              {rfp.rfp_name}
            </h1>
            {closed ? (
              <span className="shrink-0 text-control text-muted-foreground tabular-nums">
                Closed {frame.closedAt ? `${monthDayYear(frame.closedAt)} · ` : ""}
                {endedWord(rfp.lifecycle_state!)}
              </span>
            ) : rfp.submission_deadline ? (
              <span className="inline-flex shrink-0 items-center gap-1.5">
                <DeadlineChip deadline={rfp.submission_deadline} timezone={rfp.submission_timezone} mine={mine} exact={`Due ${exact}`} />
                {/* D-259: the same fact Fields and the submission checklist state, so the header never reads as settled when they don't.
                    A link to Fields, where the deadline is confirmed: underlined so it reads as one, muted so it stays a fact. */}
                {!frame.deadlineConfirmed && (
                  <a href={`/rfps/${rfp.rfp_id}/extraction`} className="text-meta text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground hover:decoration-solid focus-visible:focus-ring">
                    not confirmed
                  </a>
                )}
              </span>
            ) : (
              <a href={`/rfps/${rfp.rfp_id}/extraction`} className="shrink-0 text-control text-muted-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
                No deadline yet
              </a>
            )}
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
            {move && <YourMoveChip move={move} />}
          </div>
          <span data-rfp-acts className="ml-auto flex shrink-0 items-center gap-3 @max-xl:ml-0">
            {/* The CRM record's number and status, the deal owner and the decision live in The RFP. */}
            {theRfp}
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
          </span>
        </div>
        {/* `?assign=1` (Who works on it, the More menu, Today, the Your move chip) opens who's on it in place. */}
        {canWrite && <OwnerForm bare rfp_id={rfp.rfp_id} actor_id={actorId} owner_id={rfp.opportunity_owner_id} lead_id={rfp.rfp_lead_id} writer_id={rfp.proposal_writer_ids[0] ?? null} roster={roster} addPerson={canEdit ? addPersonFromPicker : undefined} />}
      </div>
    </div>
  );
}
