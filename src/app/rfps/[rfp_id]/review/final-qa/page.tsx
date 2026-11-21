import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { BadgeCheck } from "lucide-react";
import { EmptyState } from "@/components/tsi/empty-state";
import { Quiet, Section } from "@/components/decide/section";
import { formatDateTime } from "@/components/rfp/dates";
import { SignOffFinalQaForm, StartFinalQaForm } from "@/components/submission/forms";
import { ResponseReadPanel } from "@/components/submission/response-read";
import { StageChecks } from "@/components/package/stage-checks";
import { PageFrame } from "@/components/tsi/page-header";
import { SectionKeys } from "@/components/tsi/section-keys";
import { StatePill } from "@/components/tsi/state-pill";
import { TextLink } from "@/components/tsi/text-link";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { finalQaStatus, signOffRefusal, startRefusal } from "@/lib/export/final-qa";
import { finalQaCards } from "@/lib/export/final-qa-start";
import { lastEvent } from "@/lib/export/paths";
import { responseRead } from "@/lib/export/response-read";
import { me as signedIn } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { confirmChecks, setMethodAction } from "../../package/actions";
import { readResponseAgain, submitSignOffFinalQa, submitStartFinalQa } from "../../submission/actions";
import { peopleNames } from "@/lib/people/roster";
import { withLineNote } from "@/lib/rfp/open-work-cards";
import { rfpOpenWork } from "@/lib/rfp/open-work-lines";

export const metadata = { title: "Final QA · Signet" };
export const dynamic = "force-dynamic";

/**
 * Review › Final QA: a person starts it and signs it off whenever they choose (D-545); what was still open goes on
 * the record. It moved here from the Submit checklist, which now links to it,
 * so the stage that lights is the stage where the work happens.
 */
export default async function FinalQaPage({ params }: PageProps<"/rfps/[rfp_id]/review/final-qa">) {
  await showViewerTimes();
  const signed = await signedIn();
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select({ lifecycle_state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();

  const roster = peopleNames(db);
  const who = (id: string | null | undefined) => actorName(id, roster);
  const me = who(signed.actorId);
  const qa = finalQaStatus(db, rfp_id);
  // D-545: neither act waits on open work. Each is offered wherever the server takes it, and records what was open.
  const canStart = (qa.state === "not_ready" || qa.state === "ready") && startRefusal(db, rfp_id) === null;
  const canSignOff = (qa.state === "in_qa" || (qa.state === "not_ready" && !canStart)) && signOffRefusal(db, rfp_id) === null;
  // D-151, D-528, D-529: which checks show here (finalQaCards). They never hold an act.
  // D-481 step 3 (Design MUST 4): each card leads with open work's own sentence for its checks.
  const { lines } = rfpOpenWork(db, rfp_id);
  const { draft, review } = finalQaCards(db, rfp_id, qa.state);
  const cards = { draft: draft && withLineNote(draft, lines), review: review && withLineNote(review, lines) };
  const whole = responseRead(db, rfp_id);
  const last = lastEvent(db, rfp_id, qa.state === "signed_off" ? "final_qa.signed_off" : "final_qa.started");

  // Sent or closed with no final QA on record: one line bare on the page edge, as To approve draws its gate.
  if (qa.state === "not_ready" && !canStart && !canSignOff) {
    return (
      <PageFrame width="reading">
        {/* The tour's Final QA step points at this id in every state. */}
        <div id="s-final-qa">
          <EmptyState icon={BadgeCheck} className="px-0" title={qa.reason} />
        </div>
      </PageFrame>
    );
  }

  return (
    <PageFrame width="reading">
      <SectionKeys acts={canStart || canSignOff ? [{ key: "q", label: canStart ? "Start final QA" : "Sign off final QA", target: "#final-qa-form" }] : []} />
      {/* Rule 15: one section, so no heading and no number column; the tab already says Final QA. */}
      <Section
        id="s-final-qa"
        label="Final QA"
        ev={last ? `event:${last.sequence}` : undefined}
        aside={qa.state === "signed_off" ? <span className="text-meta text-muted-foreground">Signed off</span> : qa.state === "in_qa" ? <StatePill mine>In final QA</StatePill> : null}
      >
        {cards.draft && <StageChecks rfpId={rfp_id} {...cards.draft} confirm={confirmChecks} setMethod={setMethodAction} />}
        {canStart && <StartFinalQaForm rfpId={rfp_id} actorName={me} questions={qa.questions} notDone={qa.state === "not_ready" ? qa.notDone : 0} submit={submitStartFinalQa} />}
        {(qa.state === "in_qa" || qa.state === "signed_off") && (
          <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-table">
            <dt className="text-meta text-muted-foreground">Started by</dt>
            <dd className="min-w-0 text-pretty">{qa.started_by ? `${who(qa.started_by)}${qa.started_at ? `, ${formatDateTime(qa.started_at)}` : ""}` : "Not yet recorded"}</dd>
            {qa.state === "signed_off" && (
              <>
                <dt className="text-meta text-muted-foreground">Signed off by</dt>
                <dd className="min-w-0 text-pretty">{`${who(qa.signed_off_by)}, ${formatDateTime(qa.signed_off_at)}`}</dd>
                {qa.note && (
                  <>
                    <dt className="text-meta text-muted-foreground">What was checked</dt>
                    <dd className="min-w-0 text-pretty">{qa.note}</dd>
                  </>
                )}
              </>
            )}
          </dl>
        )}
        {(qa.state === "in_qa" || qa.state === "signed_off") && <ResponseReadPanel rfpId={rfp_id} read={whole} when={whole.read ? formatDateTime(whole.read.at) : null} readAgain={readResponseAgain} />}
        {cards.review && <StageChecks rfpId={rfp_id} {...cards.review} confirm={confirmChecks} setMethod={setMethodAction} />}
        {canSignOff && <SignOffFinalQaForm rfpId={rfp_id} actorName={me} submit={submitSignOffFinalQa} />}
        {qa.state === "signed_off" && (
          <Quiet>
            Next: authorize the submission on <TextLink inline href={`/rfps/${rfp_id}/submission#s-authorize`}>Submit › Checklist</TextLink>.
          </Quiet>
        )}
      </Section>
    </PageFrame>
  );
}
