import { mayEdit } from "@/lib/auth/may";
import { FileText } from "lucide-react";
import { asc, eq } from "drizzle-orm";
import { PageFrame } from "@/components/tsi/page-header";
import { ProposalForm } from "@/components/write/proposal-form";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { buildProposal, letterHeld, letterQuestion, letterWriter, placeholderField, proposalClosed, proposalOpen, proposalSettings, summaryQuestion, summaryRead, summarySaidBy, summaryWriter } from "@/lib/export/proposal/build";
import { lastLetterDraft, letterDraftPlan } from "@/lib/draft/proposal-letter";
import { isClosed } from "@/lib/rfp/lifecycle";
import { lastSummaryDraft, personHolds, summaryDraftPlan } from "@/lib/draft/proposal-summary";
import { actorName } from "@/lib/shell/people";
import { peopleNames } from "@/lib/people/roster";
import { solicitationWord } from "@/lib/export/proposal/fill";
import { LOCKUP_LABEL, LOCKUPS, TEMPLATE_IDS, TEMPLATES, signersFor } from "@/lib/export/proposal/templates";
import { takesWord } from "@/lib/export/takes-word";
import { me, seesSuperAdminEdits } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { signInOn } from "@/lib/shell/actor";
import { checkAsksAction, confirmLetterWordsAction, confirmSummaryWordsAction, editAsksAction, markAskAction, redraftLetterAct, redraftSummaryAct, saveProposalAct, undoAsksEditAction } from "./actions";
import { asksView } from "@/lib/export/proposal/asks";
import { matrixSettings, printedMatrix } from "@/lib/export/matrix";
import { EmptyState } from "@/components/tsi/empty-state";
import { TextLink } from "@/components/tsi/text-link";
import { pendingFor } from "@/lib/changes/proposed";
import { fieldOfTarget, WORD_FIELD_LABEL } from "@/lib/export/proposal/word-fields";

export const metadata = { title: "Proposal · Signet" };
export const dynamic = "force-dynamic";

/**
 * D-177. Draft › Proposal: the full package in Nikki's branded template, open from the moment Plan
 * & assign is done so the team works on the real document while they write. The
 * still-to-fill list is read from a real fill of the template, so it lists exactly what the file
 * would still show as a [bracket].
 */

export default async function ProposalPage({ params }: PageProps<"/rfps/[rfp_id]/drafting/proposal">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  if (!proposalOpen(rfp.lifecycle_state)) {
    const plan = <TextLink href={`/rfps/${rfp_id}/plan${rfp.lifecycle_state === "planning" ? "#tier-h" : "#confirm-h"}`}>Open Plan & assign</TextLink>;
    // D-225: a super admin can still take the file, marked as a draft on every page.
    const early = await seesSuperAdminEdits();
    return (
      <PageFrame width="full">
        {/* DESIGN.md Empty states: one sentence and the act that unblocks it. */}
        <EmptyState icon={FileText}
          variant="panel"
          title={proposalClosed(rfp.lifecycle_state).replace("The proposal", "The branded proposal")}
          body={early ? "As a super admin you can take it now from Export as a draft: it reads DRAFT on every page, and a question with no answer yet is left empty." : undefined}
          action={
            early ? (
              <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <TextLink href={`/rfps/${rfp_id}/export`}>Continue to Export</TextLink>
                {plan}
              </span>
            ) : (
              plan
            )
          }
        />
      </PageFrame>
    );
  }
  const { settings } = proposalSettings(db, rfp_id);
  const built = await buildProposal(db, rfp_id);
  const said = summarySaidBy(db, rfp_id);
  const writer = summaryWriter(db, rfp_id);
  const plan = summaryDraftPlan(db, rfp_id);
  const viewer = await me();
  const canDraft = takesWord(viewer.role);
  // D-414: the letter's body, the same way as the summary.
  const lw = letterWriter(db, rfp_id);
  const lplan = letterDraftPlan(db, rfp_id);
  const names = peopleNames(db);
  const nameOf = (id: string) => actorName(id, names);
  const unfilled = [...new Map(built.unfilled.map((p) => placeholderField(p)).map((u) => [u.label, u] as const)).values()];
  // D-277: an edited copy's words for the summary or the letter wait on the changes page, not here.
  const fromWord = pendingFor(db, rfp_id).flatMap((c) => {
    const line = c.target_type === "proposal_field" ? fieldOfTarget(c.target_id) : null;
    return line ? [WORD_FIELD_LABEL[line.field]] : [];
  });
  return (
    <PageFrame width="full">
      {fromWord.length > 0 && (
        <p className="mb-4 rounded-sm border border-border bg-surface-subtle px-3 py-2 text-table text-pretty">
          New words from an edited Word copy wait for you to accept or reject: {[...new Set(fromWord)].join("; ")}.{" "}
          <TextLink inline href={`/rfps/${rfp_id}/drafting/changes`}>
            Review them
          </TextLink>
        </p>
      )}
      <ProposalForm
        asks={{ letter: asksView(db, rfp_id, "letter", nameOf), summary: asksView(db, rfp_id, "summary", nameOf), acts: canDraft ? { check: checkAsksAction, mark: markAskAction, edit: editAsksAction, undoEdit: undoAsksEditAction } : undefined }}
        rfpId={rfp_id}
        settings={settings as never}
        templates={TEMPLATE_IDS.map((id) => ({ id, label: TEMPLATES[id].label, brand: TEMPLATES[id].brand, lockups: TEMPLATES[id].lockups, closingHeadline: id === "debtnext", signers: signersFor(id) }))}
        lockups={LOCKUPS.map((id) => ({ id, label: LOCKUP_LABEL[id] }))}
        unfilled={unfilled}
        counts={{ questions: built.questions, answered: built.answered, appendices: built.appendices }}
        matrix={(() => {
          const m = matrixSettings(db, rfp_id);
          return { on: m.on, after: m.after?.label ?? null, empty: printedMatrix(db, rfp_id)?.rows.length === 0 };
        })()}
        save={saveProposalAct.bind(null, rfp_id) as never}
        canDownload={canDraft}
        clientShort={rfp.client_short_name}
        canEditDetails={!signInOn() || mayEdit(viewer.role)}
        summaryFrom={summaryQuestion(db, rfp_id)}
        summaryRead={summaryRead(db, rfp_id)}
        summarySaidBy={said ? actorName(said.actor_id, peopleNames(db)) : null}
        summaryDraft={{ writer: writer?.by === "person" ? (personHolds(db, rfp_id) ? "person" : null) : (writer?.by ?? null), at: writer?.by === "signet" ? writer.at : null, answers: writer?.by === "signet" ? writer.drafted.answers : plan.answers, why: plan.why, running: plan.running, last: lastSummaryDraft(db, rfp_id) }}
        redraft={canDraft ? (redraftSummaryAct as never) : undefined}
        confirmWords={canDraft ? confirmSummaryWordsAction : undefined}
        letterDraft={{ writer: lw?.by === "person" ? (letterHeld(db, rfp_id) ? "person" : null) : (lw?.by ?? null), at: lw?.by === "signet" ? lw.at : null, answers: lw?.by === "signet" ? lw.drafted.answers : lplan.answers, why: lplan.why, running: lplan.running, last: lastLetterDraft(db, rfp_id) }}
        letterFrom={letterQuestion(db, rfp_id)}
        redraftLetter={canDraft ? (redraftLetterAct as never) : undefined}
        confirmLetter={canDraft ? confirmLetterWordsAction : undefined}
        myName={canDraft ? viewer.name : null}
        closed={isClosed(rfp.lifecycle_state)}
        rfxWord={solicitationWord(rfp.rfx_type)}
        people={db.select({ name: people.name, title: people.title, email: people.email, phone: people.phone }).from(people).orderBy(asc(people.name)).all()}
      />
    </PageFrame>
  );
}
