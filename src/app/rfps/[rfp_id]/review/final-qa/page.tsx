import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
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
import { finalQaStatus } from "@/lib/export/final-qa";
import { lastEvent } from "@/lib/export/paths";
import { responseRead } from "@/lib/export/response-read";
import { stageCard } from "@/lib/ingest/stage-checks";
import { me as signedIn } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { confirmChecks, setMethodAction } from "../../package/actions";
import { readResponseAgain, submitSignOffFinalQa, submitStartFinalQa } from "../../submission/actions";
import { peopleNames } from "@/lib/people/roster";

export const metadata = { title: "Final QA · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * Audit A5-13. Review › Final QA: a person reads the whole response once every question is
 * approved, then signs it off. It moved here from the Submit checklist, which now links to it,
 * so the stage that lights is the stage where the work happens.
 */
export default async function FinalQaPage({ params }: PageProps<"/rfps/[rfp_id]/review/final-qa">) {
  await showViewerTimes();
  const signed = await signedIn();
  const { rfp_id } = await params;
  const db = getDb();
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) notFound();

  const roster = peopleNames(db);
  const who = (id: string | null | undefined) => actorName(id, roster);
  const me = who(signed.actorId);
  const qa = finalQaStatus(db, rfp_id);
  // D-151: the Draft checks stand before starting final QA, the Review checks before the sign-off.
  const draftCard = qa.state === "ready" ? stageCard(db, rfp_id, "draft") : null;
  const reviewCard = qa.state === "in_qa" ? stageCard(db, rfp_id, "review") : null;
  const whole = responseRead(db, rfp_id);
  const last = lastEvent(db, rfp_id, qa.state === "signed_off" ? "final_qa.signed_off" : "final_qa.started");

  return (
    <PageFrame width="split">
      <SectionKeys acts={(qa.state === "ready" && !draftCard) || (qa.state === "in_qa" && !reviewCard) ? [{ key: "q", label: qa.state === "ready" ? "Start final QA" : "Sign off final QA", target: "#final-qa-form" }] : []} />
      {/* Rule 15 (change 16): one section, so no heading and no number column; the tab already says Final QA. */}
      <Section
        id="s-final-qa"
        label="Final QA"
        ev={last ? `event:${last.sequence}` : undefined}
        aside={qa.state === "signed_off" ? <span className="text-meta text-muted-foreground">Signed off</span> : qa.state === "in_qa" ? <StatePill mine>In final QA</StatePill> : null}
      >
        {qa.state === "not_ready" && (
          <Quiet>
            {qa.reason}
            {qa.unapproved > 0 && (
              <>
                {" "}
                Final QA starts when every question is approved on <TextLink href={`/rfps/${rfp_id}/review/approve`}>Review › To approve</TextLink>.
              </>
            )}
          </Quiet>
        )}
        {draftCard && <StageChecks rfpId={rfp_id} {...draftCard} confirm={confirmChecks} setMethod={setMethodAction} />}
        {qa.state === "ready" && !draftCard && <StartFinalQaForm rfpId={rfp_id} actorName={me} questions={qa.questions} submit={submitStartFinalQa} />}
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
        {reviewCard && <StageChecks rfpId={rfp_id} {...reviewCard} confirm={confirmChecks} setMethod={setMethodAction} />}
        {qa.state === "in_qa" && !reviewCard && <SignOffFinalQaForm rfpId={rfp_id} actorName={me} submit={submitSignOffFinalQa} />}
        {qa.state === "signed_off" && (
          <Quiet>
            Next: authorize the submission on <TextLink href={`/rfps/${rfp_id}/submission#s-authorize`}>Submit › Checklist</TextLink>.
          </Quiet>
        )}
      </Section>
    </PageFrame>
  );
}
