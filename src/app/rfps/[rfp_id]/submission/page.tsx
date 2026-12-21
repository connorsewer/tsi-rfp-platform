import { readinessLead, stillOpen } from "@/lib/rfp/open-work-cards";
import { shownNow } from "@/lib/shell/team-features-on";
import { mayEdit } from "@/lib/auth/may";
import { Check, Circle, Minus } from "lucide-react";
import { notFound } from "next/navigation";
import { Quiet, Section } from "@/components/decide/section";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { AuthorizationForm, NoArtifactsForm, ReceiptForm } from "@/components/submission/forms";
import { ReminderMark } from "@/components/submission/reminder-mark";
import { Meter } from "@/components/tsi/meter";
import { PageFrame } from "@/components/tsi/page-header";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { RailBlock, StageColumns } from "@/components/rfp/stage-columns";
import { SectionKeys } from "@/components/tsi/section-keys";
import { getDb } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import { ComplianceMatrix } from "@/components/submission/compliance-matrix";
import { lastEvent } from "@/lib/export/paths";
import { submissionPage } from "@/lib/export/submission-page";
import { REMINDERS } from "@/lib/export/reminders";
import { cn } from "@/lib/utils";
import { actorName } from "@/lib/shell/people";
import { me as signedIn } from "@/lib/shell/me";
import { confirmChecks, setMethodAction } from "../package/actions";
import { StageChecks } from "@/components/package/stage-checks";
import { confirmInstructionAction, markReminderAction, putBackReceiptAction, suggestPlacementsAction, submitAuthorization, submitNoArtifacts, submitReceipt, takeBackReceiptAction } from "./actions";
import { PutBackReceipt, TakeBackReceipt } from "@/components/submission/take-back-receipt";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { WhoCan } from "@/components/shell/who-can";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { isClosed, isDone } from "@/lib/rfp/lifecycle";
import { fieldRow, valueOf } from "@/lib/extract/field-value";
import { submissionMethodsIn } from "@/lib/extract/submission-method";
import { count } from "@/lib/format/count";
import { pastDeadline } from "@/lib/rfp/past-deadline";
import { crmSays, crmSentence } from "@/lib/rfp/crm-says";
import { PastDeadlineForm } from "@/components/today/past-deadline-form";
import { OpenOnHash } from "@/components/submission/open-on-hash";
import { AddFinal } from "@/components/submission/add-final";
import { addProposal, skipSentBid } from "@/app/content/actions";
import { settlePastDeadlineAction } from "@/app/work/actions";

export const metadata = { title: "Checklist · Signet" };
export const dynamic = "force-dynamic";

const DT = "text-meta text-muted-foreground";

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-table">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className={DT}>{k}</dt>
          <dd className="min-w-0 text-pretty">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A later act stays openable before the earlier record exists (submit.md Layout). */
function Later({ open, summary, children }: { open: boolean; summary: string; children: React.ReactNode }) {
  return (
    <details open={open} className="group/later">
      <summary className={cn(LINK_ALONE, "w-fit cursor-pointer text-table select-none group-open/later:mb-3")}>{summary}</summary>
      {children}
    </details>
  );
}

/**
 * S-16: while "Did this go out?" leads, everything that assumes the bid has not gone out folds under one line that says
 * where Signet's record stands. Opening it shows the same sections in the same order; a link to one of them opens it too
 * (OpenOnHash, so Safari does what Chrome does).
 */
function Rest({ fold, line, children }: { fold: boolean; line: string; children: React.ReactNode }) {
  if (!fold) return <>{children}</>;
  return (
    <details id="s-rest" className="group/rest">
      <summary className="flex w-fit cursor-pointer list-none flex-col gap-0.5 text-table select-none [&::-webkit-details-marker]:hidden">
        <span className="text-pretty text-muted-foreground">{line}</span>
        <span className={LINK_ALONE}>
          <span className="group-open/rest:hidden">Show the readiness list, authorization and receipt</span>
          <span className="hidden group-open/rest:inline">Hide Readiness, Authorize and Receipt</span>
        </span>
      </summary>
      <OpenOnHash id="s-rest" />
      <div className="mt-card-gap flex flex-col gap-card-gap">{children}</div>
    </details>
  );
}

/** D-417: the reminders a person marks done on the row. */
const REMINDER_KEYS: ReadonlySet<string> = new Set(REMINDERS);

/**
 * docs/ui/pages/submit.md (WO-UI-26). Submit › Checklist: readiness, then the human acts around
 * submission in order, with a rail that holds the verdict, what is on the record and the next act.
 * Final QA is done on Review › Final QA and the outcome on Debrief; this page links
 * to them. Stays at /submission until the Wave 2 route move.
 * This app never submits (rule 8).
 */

export default async function ChecklistPage({ params }: PageProps<"/rfps/[rfp_id]/submission">) {
  await showViewerTimes();
  const signed = await signedIn();
  // A viewer reads the checklist and the record; confirming, authorizing and receipts are a writer's.
  const { rfp_id } = await params;
  const db = getDb();
  const canWrite = await seesRfpEdits(db, rfp_id);
  const page = submissionPage(db, rfp_id);
  if (!page) notFound();
  const { rfp, roster, checklist, lineWords, matrix, placements, qa, submitCard, unmet, authorization, receipt, outcome, checksum, contents, counted, met, added, finalSkipped, copyOut, takeBack, takenBack } = page;
  const closed = isClosed(rfp.lifecycle_state);
  // Submitted or closed (often by the CRM, for a bid sent outside Signet): authorizing is refused from here on, so no form offers it.
  const pastSubmission = isDone(rfp.lifecycle_state);
  const record = closed || pastSubmission;
  // Cohesion pick D1: "Did this go out?" links here from Overview, the stage bar and RFPs, so the page holds the same form
  // Today does while the deadline is behind an open RFP. It leads the page; the rest waits on its answer.
  const overdue = !record && pastDeadline(rfp, new Date());
  // D-497: before the deadline, the CRM says it went out or was passed. The same question leads, and the rest stays open.
  const crm = !record && !overdue ? crmSays(db, [rfp]).get(rfp.rfp_id) : undefined;
  const shift = overdue || crm ? 1 : 0;
  // Sent outside Signet: no authorization or receipt will ever be on record here, so those rows don't apply and aren't counted.
  const notApplicable = (item: { key: string }) => pastSubmission && ((item.key === "authorization" && !authorization) || (item.key === "receipt" && !receipt));
  const who = (id: string | null | undefined) => actorName(id, roster);
  const me = who(signed.actorId);
  // The method the package names, found on Fields: suggested in the form (never chosen for the person), with the package's words under it.
  const methodWords = valueOf(fieldRow(db, rfp_id, "submission_method"));
  const suggestedMethod = rfp.submission_method[0] ?? submissionMethodsIn(methodWords)[0];

  const finalQaHref = shownNow(`/rfps/${rfp_id}/review/final-qa`);
  const debriefHref = shownNow(`/rfps/${rfp_id}/submission/debrief`);
  const ev = (type: E.WorkflowEventType) => {
    const e = lastEvent(db, rfp_id, type);
    return e ? `event:${e.sequence}` : undefined;
  };
  // What an authorization covers, each with its export time in the viewer's words.
  const packageList = contents.map((c) => ({ name: c.name, exportedAt: c.exported_at ? formatDateTime(c.exported_at) : null }));

  // While "Did this go out?" leads the page, the rail adds no link: the card is the next act. "See what blocks it" is the blocker count's own link.
  const nextAct: { label: string; href: string | null } | null = overdue || !page.next || page.next === "clear_blocking"
    ? null
    : {
        start_final_qa: { label: "Start final QA", href: finalQaHref },
        sign_off_final_qa: { label: "Sign off final QA", href: finalQaHref },
        authorize: { label: "Authorize submission", href: "#s-authorize" },
        record_receipt: { label: "Record receipt", href: "#s-receipt" },
        add_final: { label: "Add the final you submitted", href: "#s-final" },
        record_outcome: { label: "Record outcome", href: debriefHref },
      }[page.next];
  const next = nextAct?.href ? { label: nextAct.label, href: nextAct.href } : null;

  // Rule 7: a met row is folded into the count; an open row says its own state only when it is not a blocker.
  const open = (item: (typeof checklist)[number]) => !item.ok || !!item.vacuous;
  const blockingCount = unmet.length;
  const shownCounted = counted.filter((i) => !notApplicable(i)).length;
  const shownMet = counted.filter((i) => i.ok && !notApplicable(i)).length;
  const foldedRows = record ? [] : checklist.filter((i) => !open(i));
  const shownRows = record ? checklist : checklist.filter(open);
  // Open rows in two runs, the blocking ones first, so the "N blocking" count names rows a person can find.
  const openKeys = new Set(unmet.map((i) => i.key));
  const blockingRows = record ? [] : shownRows.filter((i) => openKeys.has(i.key));
  const otherRows = record ? shownRows : shownRows.filter((i) => !openKeys.has(i.key));
  const showSubmitChecks = canWrite && !!submitCard && !authorization && !pastSubmission;
  const authorizeN = (showSubmitChecks ? 3 : 2) + shift;
  // D-481 step 3 (Design MUST 4): an open row leads with open work's own sentence for it, then its specifics.
  const lead = (item: (typeof checklist)[number], text: string) => readinessLead(item, text, lineWords, record);
  const row = (item: (typeof checklist)[number]) => {
    if (notApplicable(item))
      return (
        <li key={item.key} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-baseline gap-x-2 border-t border-border py-2 text-table first:border-t-0">
          <span aria-hidden className="self-start pt-0.5 text-tertiary">
            <Minus className="size-3.5" />
          </span>
          <span className="min-w-0">
            <span>{item.label}</span>
            <span className="sr-only">: not applicable</span>
            <span aria-hidden className="ml-2 inline-block whitespace-nowrap text-meta text-muted-foreground">
              Not applicable
            </span>
            <span className="block text-pretty text-muted-foreground">Submitted outside Signet, so there is none on record here.</span>
          </span>
        </li>
      );
    const isOpen = open(item);
    const blocking = openKeys.has(item.key);
    return (
      <li key={item.key} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-baseline gap-x-2 border-t border-border py-2 text-table first:border-t-0">
        <span aria-hidden className={cn("self-start pt-0.5", !isOpen ? "text-tertiary" : "text-foreground")}>
          {!isOpen ? <Check className="size-3.5" /> : blocking ? <Circle className="size-3.5" strokeWidth={2.5} /> : <Minus className="size-3.5" />}
        </span>
        <span className="min-w-0">
          <span className={cn(isOpen && "font-semibold")}>{item.label}</span>
          <span className="sr-only">: {!isOpen ? "met" : item.vacuous ? "not yet" : blocking ? (item.unchecked ? "not checked, still open" : "still open") : item.unchecked ? "not checked" : "not yet"}</span>
          {isOpen && (!(blocking && !record) || item.unchecked) && (
            <span aria-hidden className="ml-2 inline-block whitespace-nowrap text-meta text-muted-foreground">
              {record ? (item.unchecked ? "Not checked" : "Not done") : item.advisory && !REMINDER_KEYS.has(item.key) ? "Advisory" : item.unchecked ? "Not checked" : "Not yet"}
            </span>
          )}
          {/* The mandatory-requirements list below holds the rows; this row says how many and points down to it. */}
          {item.key === "compliance_matrix" && !item.ok ? (
            <span className="block text-pretty text-muted-foreground">
              {lead(item, matrix.rows.length - matrix.met === 1 ? "1 mandatory requirement is still open." : `${matrix.rows.length - matrix.met} mandatory requirements are still open.`)}{" "}
              {!record && <TextLink inline href="#s-matrix">Open the list</TextLink>}
            </span>
          ) : (
            <span className="block text-pretty text-muted-foreground">
              {lead(
                item,
                item.key === "authorization" && authorization
                ? `Authorized by ${who(authorization.authorized_by)}, ${formatDateTime(authorization.authorized_at)}.`
                : item.key === "final_qa" && qa.state === "signed_off"
                  ? `Signed off by ${who(qa.signed_off_by)}, ${formatDateTime(qa.signed_off_at)}.`
                  : item.key === "final_qa" && qa.state === "in_qa"
                    ? `${qa.started_by ? `Started by ${who(qa.started_by)}. ` : ""}It needs a sign-off.`
                    : item.key === "receipt" && receipt
                      ? `${label(receipt.confirmation_type)} captured by ${who(receipt.submitted_by)}.`
                      : item.key === "required_artifacts" && item.confirmed
                        ? `${who(item.confirmed.by)} checked the solicitation on ${formatDateTime(item.confirmed.at)}: none are required.${item.confirmed.note ? ` “${item.confirmed.note}”` : ""}`
                        : REMINDER_KEYS.has(item.key) && item.confirmed
                          ? `Marked done by ${who(item.confirmed.by)}, ${formatDateTime(item.confirmed.at)}.`
                          : item.detail,
              )}
            </span>
          )}
          {!record && item.key === "final_qa" && !item.ok && finalQaHref && (
            <span className="mt-1 block">
              <TextLink href={finalQaHref}>Review › Final QA</TextLink>
            </span>
          )}
          {!record && item.key === "open_gates" && !item.ok && (
            <span className="mt-1 block">
              <TextLink href={`/rfps/${rfp_id}/requirements?filter=gates`}>Decide them on Triage › Requirements</TextLink>
            </span>
          )}
          {!record && item.key === "package_files" && !item.ok && (
            <span className="mt-1 block">
              <TextLink href={`/rfps/${rfp_id}/export`}>Submit › Export</TextLink>
            </span>
          )}
          {!record && item.lines && !item.ok && (
            <span className="mt-1 flex flex-col gap-0.5">
              {item.lines.map((l) => (
                <TextLink key={l.text} href={l.href}>
                  {l.text}
                </TextLink>
              ))}
            </span>
          )}
          {!record && (item.key === "pricing_form" || item.key === "signed_forms") && !item.ok && (
            <span className="mt-1 block">
              <TextLink href={`/rfps/${rfp_id}/package`}>Mark it on Triage › Files and checks</TextLink>
            </span>
          )}
          {!record && item.key === "branded_proposal" && !item.ok && (
            <span className="mt-1 block">
              <TextLink href={`/rfps/${rfp_id}/drafting/proposal`}>Draft › Proposal</TextLink>
            </span>
          )}
          {!record && item.key === "deadline_confirmed" && item.unchecked && (
            <span className="mt-1 block">
              <TextLink href={`/rfps/${rfp_id}/extraction`}>Confirm on Fields</TextLink>
            </span>
          )}
          {canWrite && !record && REMINDER_KEYS.has(item.key) && <ReminderMark rfpId={rfp_id} reminder={item.key} done={item.ok} label={item.label} mark={markReminderAction} />}
          {canWrite && item.key === "required_artifacts" && item.unchecked && <NoArtifactsForm rfpId={rfp_id} actorName={me} submit={submitNoArtifacts} />}
          {showSubmitChecks && item.key === "submit_checks" && !item.ok && (
            <span className="mt-1 block">
              <TextLink href="#s-checks">Confirm them under Submit checks</TextLink>
            </span>
          )}
        </span>
      </li>
    );
  };

  // Rule 6: the rail holds the verdict once. What is on the record is the Authorization and Receipt rows' and cards' own.
  const rail = (
    <>
      {/* A submitted or closed RFP's checklist is a record of where it stood, not progress toward a submission. */}
      {record ? (
        <RailBlock id="ready-h" label={closed ? "When it closed" : "When it went out"}>
          <p className="text-title-sm font-semibold">{`${shownMet} of ${shownCounted} done`}</p>
        </RailBlock>
      ) : (
        <RailBlock id="ready-h" label="Before you submit">
          {unmet.length === 0 ? (
            <p className="text-title-sm font-semibold">Nothing is open</p>
          ) : (
            <p className="text-title-sm font-semibold">
              {/* The count is the way to the rows it counts. */}
              <TextLink inline href={otherRows.length > 0 ? "#ready-blocking" : "#s-ready"}>{stillOpen(unmet.length)}</TextLink>
            </p>
          )}
          <Meter value={met} max={counted.length} label="Checks done" valueText={`${met} of ${counted.length} done`} barClassName="w-20" />
        </RailBlock>
      )}
      <div className="flex flex-col items-start gap-2 border-t border-divider pt-4">
        {/* X-14: the page's one primary is Authorize submission in its card. The rail only routes (a link). */}
        {next && canWrite && (!pastSubmission || page.next === "add_final" || page.next === "record_outcome") && <TextLink href={next.href}>{next.label}</TextLink>}
        <p className="text-meta text-pretty text-muted-foreground">Signet never submits. A person does, and this page is the record of it.</p>
      </div>
    </>
  );

  return (
    <PageFrame width="full">
      <SectionKeys
        acts={pastSubmission || overdue ? [] : [{ key: "a", label: "Authorize the submission", target: "#authorize-form" }]}
      />
      {/* X-17: past the deadline, or when the CRM says it went out (D-497), the page's one act is card 1, so no rail stacks above it on a phone. */}
      <StageColumns rail={overdue || crm ? null : rail} railLabel="Readiness and the next act">
        <div className="flex flex-col gap-card-gap">
        {(overdue || crm) && (
          <Section n={1} id="s-sent" title="Did this go out?">
            {/* The header already says the deadline on both clocks (D-053), so this line doesn't repeat it on one. */}
            <Quiet>
              {overdue ? "The deadline has passed" : crmSentence(crm!.word)}, and Signet still has this RFP at {label(rfp.lifecycle_state).toLowerCase()}.
            </Quiet>
            {mayEdit(signed.role) ? (
              <PastDeadlineForm inline rfpId={rfp_id} actorName={me} settle={settlePastDeadlineAction} />
            ) : (
              <WhoCan action="app/work/actions.ts settlePastDeadlineAction" act="say what happened" />
            )}
          </Section>
        )}
        <Rest
          fold={overdue}
          line={
            authorization
              ? `Authorized in Signet by ${who(authorization.authorized_by)}, ${formatDateTime(authorization.authorized_at)}.`
              : unmet.length > 0
                ? `Not authorized in Signet yet. ${unmet.length} ${unmet.length === 1 ? "thing is" : "things are"} still open.`
                : "Not authorized in Signet."
          }
        >
        <Section
          n={1 + shift}
          id="s-ready"
          title="Readiness"
          aside={
            <span className="text-meta text-muted-foreground tabular-nums">
              {record ? shownCounted : checklist.length} checks{!record && blockingCount > 0 ? ` · ${blockingCount} open before the send` : ""}
            </span>
          }
        >
          {blockingRows.length > 0 && otherRows.length > 0 ? (
            <>
              <h3 id="ready-blocking" className="scroll-mt-4 text-meta font-semibold text-muted-foreground">Before the send ({blockingRows.length})</h3>
              <ul className="flex flex-col">{blockingRows.map(row)}</ul>
              <h3 className="border-t border-border pt-2 text-meta font-semibold text-muted-foreground">Other checks ({otherRows.length})</h3>
              <ul className="flex flex-col">{otherRows.map(row)}</ul>
            </>
          ) : (
            <ul className="flex flex-col">{[...blockingRows, ...otherRows].map(row)}</ul>
          )}
          {foldedRows.length > 0 && (
            <details className="group/met border-t border-border pt-2">
              <summary className={cn(LINK_ALONE, "w-fit cursor-pointer text-table select-none group-open/met:mb-1")}>{foldedRows.length} met</summary>
              <ul className="flex flex-col">{foldedRows.map(row)}</ul>
            </details>
          )}
          <ComplianceMatrix rfpId={rfp_id} rows={matrix.rows} met={matrix.met} downloadHref={`/rfps/${rfp_id}/submission/matrix`} confirm={confirmInstructionAction} placements={placements} suggest={suggestPlacementsAction} />
        </Section>

        {showSubmitChecks && submitCard && (
          <Section n={2 + shift} id="s-checks" title="Submit checks">
            <StageChecks rfpId={rfp_id} {...submitCard} confirm={confirmChecks} setMethod={setMethodAction} quiet />
          </Section>
        )}

        <Section n={authorizeN} id="s-authorize" title="Authorize the submission" ev={ev("submission.authorized")} aside={authorization ? <span className="text-meta text-muted-foreground">Authorized</span> : null}>
          {authorization && (
            <Facts
              rows={[
                ["Authorized by", `${who(authorization.authorized_by)}, ${formatDateTime(authorization.authorized_at)}`],
                ["Method", label(authorization.submission_method)],
                ["Package", authorization.package_version],
                ["Package fingerprint", <span key="c" className="text-meta break-all text-muted-foreground tabular-nums">{authorization.package_checksum}</span>],
                ...(authorization.conditions.length ? ([["Conditions", authorization.conditions.join(" · ")]] as Array<[string, string]>) : []),
              ]}
            />
          )}
          {pastSubmission ? (
            !authorization && <Quiet>Already submitted or closed, so there is nothing to authorize here.</Quiet>
          ) : !canWrite ? (
            !authorization && <WhoCan action="app/rfps/[rfp_id]/submission/actions.ts submitAuthorization" act="record the authorization" />
          ) : authorization ? (
            <Later open={false} summary="Authorize again (a new record; this one is kept)">
              <AuthorizationForm rfpId={rfp_id} primary={!overdue && !authorization && unmet.length === 0} actorName={me} methods={E.SUBMISSION_METHOD} suggestedMethod={suggestedMethod} methodWords={methodWords} unmet={unmet} unmetListedAt="#s-ready" checksum={checksum} files={packageList} submit={submitAuthorization} />
            </Later>
          ) : (
            <AuthorizationForm rfpId={rfp_id} primary={!overdue && !authorization && unmet.length === 0} actorName={me} methods={E.SUBMISSION_METHOD} suggestedMethod={suggestedMethod} methodWords={methodWords} unmet={unmet} unmetListedAt="#s-ready" checksum={checksum} files={packageList} submit={submitAuthorization} />
          )}
        </Section>

        <Section n={authorizeN + 1} id="s-receipt" title="Receipt" ev={ev("submission.receipt_recorded")} aside={receipt ? <span className="text-meta text-muted-foreground">{label(receipt.delivery_status)}</span> : null}>
          {receipt && (
            <Facts
              rows={[
                ["Submitted by", `${who(receipt.submitted_by)}, ${formatDateTime(receipt.submitted_at)}`],
                ["Method", label(receipt.submission_method)],
                ["Confirmation", `${label(receipt.confirmation_type)}${receipt.confirmation_identifier ? ` · ${receipt.confirmation_identifier}` : ""}`],
                ...(receipt.evidence_references.length ? ([["Evidence", receipt.evidence_references.join(", ")]] as Array<[string, string]>) : []),
              ]}
            />
          )}
          {/* D-572: one press takes it back, with Undo in the toast. */}
          {receipt && canWrite && takeBack?.ok && (
            <TakeBackReceipt rfpId={rfp_id} receiptId={receipt.submission_receipt_id} takeBack={takeBackReceiptAction} putBack={putBackReceiptAction} />
          )}
          {takenBack?.withdrawn_at && (
            <Quiet>
              Receipt taken back by {who(takenBack.withdrawn_by ?? "")}, {formatDateTime(takenBack.withdrawn_at)}.
              {canWrite && (
                <>
                  {" "}
                  <PutBackReceipt rfpId={rfp_id} receiptId={takenBack.submission_receipt_id} takeBack={takeBackReceiptAction} putBack={putBackReceiptAction} />
                </>
              )}
            </Quiet>
          )}
          {/* A bid sent outside Signet has no authorization; the final proposal added from the Library is its record of what went. */}
          {added.map((x) => (
            <Quiet key={`${x.sent_on}:${x.file}`}>
              Final proposal added from the Library: <span className="break-all text-foreground">{x.file}</span>, sent to the buyer {x.sent_label}
              {x.added_by ? `, added by ${who(x.added_by)}` : ""}. {count(x.answers, "answer")} read from it.
            </Quiet>
          ))}
          {/* Zoom-out step 5: after the receipt, the final the team submitted, so the Library learns the Word edits. */}
          {receipt && canWrite && <AddFinal rfpId={rfp_id} added={added.length > 0} skipped={finalSkipped} add={addProposal} skip={skipSentBid} />}
          {/* D-545: a receipt needs no authorization in Signet; one recorded without says "Authorized outside Signet". D-572: after a take back the form stays folded. */}
          {canWrite ? (
            <Later open={!receipt && !takenBack} summary={receipt ? "Record another receipt" : "Record receipt"}>
              {/* D-566: the library takes the words in Signet when the receipt is recorded. A note only: the receipt always records. */}
              {copyOut && (
                <Quiet className="mb-3">
                  The Library gets the words in Signet. If you changed the Word copy,{" "}
                  <TextLink inline href={`/rfps/${rfp_id}/export#s-word`}>
                    bring it back
                  </TextLink>{" "}
                  to Signet first.
                </Quiet>
              )}
              <ReceiptForm rfpId={rfp_id} primary={!overdue && !receipt} actorName={me} methods={E.SUBMISSION_METHOD} confirmationTypes={E.CONFIRMATION_TYPE} authorizedMethod={authorization?.submission_method} submit={submitReceipt} undo={takeBackReceiptAction} />
            </Later>
          ) : (
            !receipt && <WhoCan action="app/rfps/[rfp_id]/submission/actions.ts submitReceipt" act="record the receipt" />
          )}
        </Section>

        {receipt && debriefHref && (
          <Quiet>
            {outcome ? `Outcome: ${label(outcome.final_outcome).toLowerCase()}. ` : ""}The outcome is recorded on <TextLink inline href={debriefHref}>Debrief</TextLink>
            {outcome ? ", with the CRM's final status beside it." : "."}
          </Quiet>
        )}
        {receipt && !debriefHref && outcome && <Quiet>Outcome: {label(outcome.final_outcome).toLowerCase()}.</Quiet>}
        </Rest>
        </div>
      </StageColumns>
    </PageFrame>
  );
}
