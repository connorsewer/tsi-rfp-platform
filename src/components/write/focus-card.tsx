import type { Db } from "@/lib/domain/db";
import { Card } from "@/components/tsi/card";
import { ActsProvider, EditableBody } from "@/components/write/answer-acts";
import { AnswerBody } from "@/components/write/answer-body";
import { AnswerActionBar } from "@/components/write/answer-action-bar";
import { AnswerFigures } from "@/components/exhibits/answer-figure";
import { AnswerStart } from "@/components/write/answer-start";
import { BestGuessBlock } from "@/components/write/best-guess";
import { ChangesReview, RecordsAsProvider } from "@/components/export/changes-review";
import { FocusEditAct, SkipLink } from "@/components/write/focus-act";
import { TextLink } from "@/components/tsi/text-link";
import { MARK_WORDS, needsWord, type AnswerMark } from "@/lib/write/answer-mark";
import { answerInDocument } from "@/lib/write/document-link";
import type { DocumentAnswer } from "@/lib/write/document";
import type { GuessView } from "@/lib/write/best-guess-view";
import type { ChangeRow } from "@/lib/export/changes-view";
import { answerDetail } from "@/lib/write/answers";
import { checkedVersions } from "@/lib/governance/run";
import { isChecking } from "@/lib/draft/check-answer";
import { askRouting } from "@/lib/review/sme";
import { currentResponse, savedFirst } from "@/lib/domain/latest-version";
import { figuresOf } from "@/lib/exhibits/read";
import { people } from "@/lib/domain/schema";
import { usd } from "@/lib/format/money";
import { count } from "@/lib/format/count";
import { takeOffExhibitAction, uploadPicture } from "@/app/rfps/[rfp_id]/exhibits/actions";
import { acceptApproveRfpChange, decideRfpChange, placeChangeAction, placeFactAction, redoRfpChange, writeBestGuessAction } from "@/app/rfps/[rfp_id]/drafting/actions";

/** D-658: the open answer on Draft's Needs you, with exactly one dark button in every state: its own next step. Every act is the one Answers has. */
export function FocusCard({
  db,
  rfpId,
  a,
  mark,
  position,
  total,
  running,
  canWrite,
  me,
  role,
  perDraft,
  guess,
  changes,
  openComments,
}: {
  db: Db;
  rfpId: string;
  a: DocumentAnswer;
  mark: AnswerMark | undefined;
  /** Its place in Needs you; null when a link opened an answer that does not need the person. */
  position: number | null;
  total: number;
  running: boolean;
  canWrite: boolean;
  me: string;
  role: Parameters<typeof AnswerActionBar>[0]["role"];
  perDraft: number | null;
  guess: GuessView | null;
  changes: ChangeRow[];
  openComments: number;
}) {
  const detail = answerDetail(db, rfpId, a.requirement_id);
  if (!detail) return null;
  const item = detail.item;
  // D-430: as on Answers, a version saved while a person edits shows before they press Save.
  const newest = item && currentResponse(db, a.requirement_id);
  const latest = newest ? { ...savedFirst(db, newest), words: newest.response_text } : null;
  const markLine = needsWord(mark, running);
  const editAct = canWrite && item && (mark === "to_confirm" || mark === "question_changed") ? MARK_WORDS[mark].act : null;
  const lead = mark === "to_read" ? "approve" : "quiet";
  const routing = askRouting(db, rfpId);
  const roster = db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).orderBy(people.name).all();
  const cost = perDraft ? `About ${usd(perDraft)}.` : null;
  return (
    <section data-open-answer tabIndex={-1} className="scroll-mt-4 rounded-md outline-none focus-visible:focus-ring" aria-label={position ? `${a.label}, ${position} of ${total} that need you` : a.label}>
    <Card as="div" bodyClassName="flex flex-col gap-3 px-5 pt-4 pb-0">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-meta text-tertiary">
        <span className="tabular-nums">
          {position ? `${position.toLocaleString()} of ${total.toLocaleString()} · ` : ""}
          {a.label}
        </span>
        {markLine && <span className="text-secondary-text">{markLine}</span>}
        <span className="ml-auto flex items-baseline gap-3">
          {a.owner_name && <span>Writer: {a.mine ? "You" : a.owner_name}</span>}
          <SkipLink requirementId={a.requirement_id} />
        </span>
      </p>
      <p className="max-w-[68ch] text-table text-pretty text-secondary-text">{a.question}</p>
      <ActsProvider key={a.requirement_id} text={item?.response_text ?? ""} shown={item ? { response_item_id: item.response_item_id } : null} latest={latest}>
        {/* A waiting change shows its old and new words, so the answer is not shown twice (as the document does). */}
        {item && !(mark === "proposed_change" && changes.length > 0) ? (
          <div className="max-w-[68ch]" data-answer={a.requirement_id} data-item={item.response_item_id}>
            <EditableBody characterLimit={detail.requirement.character_limit} sourceSet={detail.sourceSet} figures={{ rfpId, figures: figuresOf(db, rfpId), add: { upload: uploadPicture.bind(null, rfpId), takeOff: takeOffExhibitAction.bind(null, rfpId) } }}>
              <AnswerFigures requirementId={a.requirement_id} text={item.response_text} canWrite={canWrite && item.version === detail.latestVersion}>
                <AnswerBody text={item.response_text} responseItemId={item.response_item_id} sourceSet={detail.sourceSet} passages={detail.passages} flagged={a.item?.notes ?? []} />
              </AnswerFigures>
            </EditableBody>
          </div>
        ) : item || (running && mark === "not_drafted") ? null : canWrite && !guess ? (
          <AnswerStart rfpId={rfpId} requirementId={a.requirement_id} label={a.label} cost={perDraft ? `about ${usd(perDraft)}` : null} declined={a.declined} held={a.held} heldWords={a.held_words} heldList={a.held_list} answersHref={`/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(a.requirement_id)}`} lead />
        ) : null}
        {guess && <BestGuessBlock rfpId={rfpId} requirementId={a.requirement_id} guess={guess} me={me} cost={cost} canWrite={canWrite} decide={decideRfpChange} write={writeBestGuessAction} />}
        {canWrite && changes.length > 0 && (
          <RecordsAsProvider name={me}>
            <ChangesReview inline lead rows={changes} decide={decideRfpChange.bind(null, rfpId)} acceptApprove={acceptApproveRfpChange.bind(null, rfpId)} redo={redoRfpChange.bind(null, rfpId)} place={placeChangeAction.bind(null, rfpId)} placeFact={placeFactAction.bind(null, rfpId)} resolves />
          </RecordsAsProvider>
        )}
        {openComments > 0 && (
          <p className="text-table">
            <TextLink href={answerInDocument(rfpId, a.requirement_id)}>{count(openComments, "open comment")}</TextLink>
          </p>
        )}
        {editAct && <FocusEditAct label={editAct} />}
        {canWrite && item && (
          <div className="-mx-5">
            <AnswerActionBar
              db={db}
              rfpId={rfpId}
              detail={detail}
              checked={checkedVersions(db, [item.response_item_id]).has(item.response_item_id)}
              checkingNow={isChecking(db, item.response_item_id)}
              drafterWords={false}
              routing={routing}
              roster={roster}
              perDraft={perDraft}
              role={role}
              lead={lead}
              changeWaiting={mark === "proposed_change" && changes.length > 0}
              editShown={!!editAct}
            />
          </div>
        )}
      </ActsProvider>
    </Card>
    </section>
  );
}
