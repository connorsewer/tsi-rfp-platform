import type { Db } from "@/lib/domain/db";
import { ActionBar, type OverriddenFlag } from "@/components/write/answer-acts";
import { encodeFlag } from "@/components/tsi/governance-map";
import { stripMarkers } from "@/components/write/citations";
import { exhibitsOf, questionsOf } from "@/lib/exhibits/read";
import { openSentAskNames } from "@/lib/review/states";
import { isApprovedStatus } from "@/lib/review/approved";
import { destinations, leavesWord } from "@/lib/extract/destinations";
import { takesWord } from "@/lib/export/takes-word";
import { usd } from "@/lib/format/money";
import type { answerDetail } from "@/lib/write/answers";
import type { askRouting } from "@/lib/review/sme";
import { setQuestionPrintAction } from "@/app/rfps/[rfp_id]/requirements/actions";
import { draftOneAnswer } from "@/app/rfps/[rfp_id]/drafting/actions";
import { runGovernanceChecks } from "@/app/rfps/[rfp_id]/drafting/governance-actions";
import { createReviewLink } from "@/app/rfps/[rfp_id]/drafting/review-link-actions";
import { approveAnswer, approveQuestionDispatch, approveWithoutExpert, draftQuestion, restoreAnswer, saveEdit, sendAnswerBack } from "@/app/rfps/[rfp_id]/review/actions";

type Detail = NonNullable<ReturnType<typeof answerDetail>>;

/** Blocked and contradicted claims on this version: approving means overriding each by name. */
export function overridesOf(item: Detail["item"]): OverriddenFlag[] {
  return (item?.flags ?? [])
    .filter((f): f is typeof f & { verdict: "blocked" | "red" } => f.verdict === "blocked" || f.verdict === "red")
    .map((f) => ({ claim_text: stripMarkers(f.claim_text), verdict: f.verdict, label: encodeFlag(f).label }));
}

/**
 * Upload-to-draft P3 (Code, rev 4): the one acts bar on an answer, built in one place. Draft › Answers renders it under
 * the open answer, and Draft's Needs you renders it on its focus card, so both read the same approve, edit and ask
 * rules and key A approves exactly as the button does. Only one is mounted on a page. Null when there is nothing to act on.
 */
export function AnswerActionBar({
  db,
  rfpId,
  detail,
  checked,
  checkingNow,
  nextHref,
  drafterWords,
  routing,
  roster,
  perDraft,
  role,
  lead,
  changeWaiting,
  editShown,
}: {
  db: Db;
  rfpId: string;
  detail: Detail;
  checked: boolean;
  checkingNow: boolean;
  nextHref: string | null;
  drafterWords: boolean;
  routing: ReturnType<typeof askRouting>;
  roster: Array<{ id: string; name: string; department: string | null }>;
  perDraft: number | null;
  role: Parameters<typeof takesWord>[0];
  /** "quiet" draws Approve at normal weight, so another act on the card is the one dark button (Draft's focus card). */
  lead?: "approve" | "quiet";
  /** A change to this answer waits on the card: its block holds the one Edit and Reject. */
  changeWaiting?: boolean;
  /** The card shows the edit as its own step, so the bar does not show Edit answer too. */
  editShown?: boolean;
}) {
  const item = detail.item;
  if (!item) return null;
  const r = detail.requirement;
  const exhibits = exhibitsOf(db, rfpId);
  const others = exhibits.filter((e) => !e.ties.some((t) => t.requirement_id === r.requirement_id));
  return (
    <ActionBar
      rfpId={rfpId}
      responseItemId={item.response_item_id}
      requirementId={r.requirement_id}
      label={r.label}
      version={item.version}
      latestVersion={detail.latestVersion ?? item.version}
      status={item.status}
      overrides={overridesOf(item)}
      askTo={routing.askTo}
      chosenTo={routing.chosenTo}
      nextHref={nextHref}
      domains={routing.domains}
      approve={approveAnswer.bind(null, rfpId)}
      save={saveEdit.bind(null, rfpId)}
      restore={restoreAnswer.bind(null, rfpId)}
      restorable={detail.restorable}
      latestApproved={isApprovedStatus(detail.versions[0]?.status)}
      sendBack={sendAnswerBack.bind(null, rfpId)}
      askExpert={draftQuestion.bind(null, rfpId)}
      linkQuestion={approveQuestionDispatch.bind(null, rfpId)}
      withoutExpert={{
        act: approveWithoutExpert.bind(null, rfpId),
        // Signet Lite B5: the questions already sent for this answer and not yet answered.
        asks: openSentAskNames(db, r.requirement_id),
      }}
      runChecks={runGovernanceChecks}
      checkingNow={checkingNow}
      checked={checked}
      drafterWords={drafterWords}
      people={roster}
      createLink={createReviewLink.bind(null, rfpId, item.response_item_id)}
      lead={lead}
      changeWaiting={changeWaiting}
      editShown={editShown}
      extras={{
        redraft: { cost: perDraft ? `about ${usd(perDraft)}` : null, run: draftOneAnswer },
        tie: { req: { requirement_id: r.requirement_id, label: r.label, text: r.text }, others, questions: questionsOf(db, rfpId) },
        graphic: { text: item.response_text },
        // D-342: not offered when a person sent the answer outside the Word response, unless its words are already left out.
        ...(!r.question_print || !leavesWord(destinations(db, rfpId).get(r.requirement_id)) ? { questionWords: { print: r.question_print, set: setQuestionPrintAction } } : {}),
        ...(takesWord(role) ? { wordHref: `/rfps/${rfpId}/export/word?requirement=${r.requirement_id}` } : {}),
      }}
    />
  );
}
