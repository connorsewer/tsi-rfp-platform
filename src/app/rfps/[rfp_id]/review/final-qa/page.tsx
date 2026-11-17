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
import { beforeDrafting, finalQaStatus, qaStartable, questionsNotDrafted } from "@/lib/export/final-qa";
import { qaStartsItself } from "@/lib/export/final-qa-start";
import { lastEvent } from "@/lib/export/paths";
import { responseRead } from "@/lib/export/response-read";
import { stageCard } from "@/lib/ingest/stage-checks";
import { me as signedIn } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { confirmChecks, setMethodAction } from "../../package/actions";
import { readResponseAgain, submitSignOffFinalQa, submitStartFinalQa } from "../../submission/actions";
import { peopleNames } from "@/lib/people/roster";

export const metadata = { title: "Final QA · Signet" };
export const dynamic = "force-dynamic";

/**
 * Review › Final QA: a person reads the whole response once every question is
 * approved, then signs it off. It moved here from the Submit checklist, which now links to it,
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
  // D-151: the Draft checks stand before starting final QA, the Review checks before the sign-off.
  // D-528 (B16): while final QA starts by itself, both stop the send instead; the Review checks stay here to confirm, beside the sign-off.
  const startsItself = qaStartsItself();
  const draftCard = qa.state === "ready" && !startsItself ? stageCard(db, rfp_id, "draft") : null;
  const reviewCard = qa.state === "in_qa" ? stageCard(db, rfp_id, "review") : null;
  const reviewHolds = !!reviewCard && !startsItself;
  const whole = responseRead(db, rfp_id);
  const last = lastEvent(db, rfp_id, qa.state === "signed_off" ? "final_qa.signed_off" : "final_qa.started");

  // Gated: one line bare on the page edge, as To approve draws its gate (no card around one line), naming the step that comes first.
  if (qa.state === "not_ready") {
    const draftHref = `/rfps/${rfp_id}/drafting`;
    // Only while Final QA could start: past it, the reason says where the RFP stands instead.
    const undrafted = qa.notDone > 0 && qaStartable(rfp.lifecycle_state) ? questionsNotDrafted(db, rfp_id) : 0;
    return (
      <PageFrame width="reading">
        {/* The tour's Final QA step points at this id in every state. */}
        <div id="s-final-qa">
        {/* W-24: the same count line To approve leads with. */}
        {qa.questions > 0 && !beforeDrafting(rfp.lifecycle_state) && (
          <p className="text-meta text-tertiary tabular-nums">
            {(qa.questions - qa.notDone).toLocaleString()} of {qa.questions.toLocaleString()} done
          </p>
        )}
        {qa.questions === 0 || beforeDrafting(rfp.lifecycle_state) ? (
          <EmptyState icon={BadgeCheck} className="px-0" title="Nothing to check until answers are drafted." action={<TextLink href={draftHref}>Go to Draft</TextLink>} />
        ) : undrafted > 0 ? (
          // What keeps approval from finishing is the drafting, so the link goes to Draft, not to an empty To approve.
          <EmptyState icon={BadgeCheck} className="px-0" title="Final QA starts when every question is done." body={undrafted === 1 ? "1 is not drafted." : `${undrafted.toLocaleString()} are not drafted.`} action={<TextLink href={`${draftHref}?filter=todraft`}>Go to Draft</TextLink>} />
        ) : (
          <EmptyState
            icon={BadgeCheck}
            className="px-0"
            title={qa.reason}
            body={qa.notDone > 0 ? "Final QA starts when every question is done." : undefined}
            action={qa.notDone > 0 ? <TextLink href={`/rfps/${rfp_id}/review/approve`}>Open To approve</TextLink> : undefined}
          />
        )}
        </div>
      </PageFrame>
    );
  }

  return (
    <PageFrame width="reading">
      <SectionKeys acts={(qa.state === "ready" && !draftCard) || (qa.state === "in_qa" && !reviewHolds) ? [{ key: "q", label: qa.state === "ready" ? "Start final QA" : "Sign off final QA", target: "#final-qa-form" }] : []} />
      {/* Rule 15: one section, so no heading and no number column; the tab already says Final QA. */}
      <Section
        id="s-final-qa"
        label="Final QA"
        ev={last ? `event:${last.sequence}` : undefined}
        aside={qa.state === "signed_off" ? <span className="text-meta text-muted-foreground">Signed off</span> : qa.state === "in_qa" ? <StatePill mine>In final QA</StatePill> : null}
      >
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
        {qa.state === "in_qa" && !reviewHolds && <SignOffFinalQaForm rfpId={rfp_id} actorName={me} submit={submitSignOffFinalQa} noteRequired={!startsItself} />}
        {qa.state === "signed_off" && (
          <Quiet>
            Next: authorize the submission on <TextLink inline href={`/rfps/${rfp_id}/submission#s-authorize`}>Submit › Checklist</TextLink>.
          </Quiet>
        )}
      </Section>
    </PageFrame>
  );
}
