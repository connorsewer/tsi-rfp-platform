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
import { MARK_WORDS, type AnswerMark } from "@/lib/write/answer-mark";
import type { DocumentAnswer } from "@/lib/write/document";
import type { GuessView } from "@/lib/write/best-guess-view";
import type { ChangeRow } from "@/lib/export/changes-view";
import { answerDetail } from "@/lib/write/answers";
import { checkedVersions } from "@/lib/governance/run";
import { isChecking } from "@/lib/draft/check-answer";
import { askRouting } from "@/lib/review/sme";
import { figuresOf } from "@/lib/exhibits/read";
import { people } from "@/lib/domain/schema";
import { usd } from "@/lib/format/money";
import { takeOffExhibitAction, uploadPicture } from "@/app/rfps/[rfp_id]/exhibits/actions";
import { acceptApproveRfpChange, decideRfpChange, placeChangeAction, placeFactAction, redoRfpChange, writeBestGuessAction } from "@/app/rfps/[rfp_id]/drafting/actions";

/** The mark's words on the card: plain text, never a coloured chip (Design). */
const MARK_LINE: Record<AnswerMark, string | null> = { ...Object.fromEntries(Object.entries(MARK_WORDS).map(([k, v]) => [k, v.mark])), not_drafted: "Not drafted" } as Record<AnswerMark, string | null>;

/**
 * Upload-to-draft P3 (board 4): the first answer that needs a person, open, on Draft's Needs you. One dark button, the
 * answer's own next step: Fill the blank or Read again open the editor; a best guess or a waiting change shows its own
 * accept as the dark button; Library to read makes Approve dark; Not drafted makes Draft this answer dark. Every act
 * is the one Answers already has: the same acts bar (one mounted per page), so A approves exactly as its button does.
 */
export function FocusCard({
  db,
  rfpId,
  a,
  mark,
  position,
  total,
  nextHref,
  skipHref,
  running,
  canWrite,
  me,
  role,
  perDraft,
  guess,
  changes,
}: {
  db: Db;
  rfpId: string;
  a: DocumentAnswer;
  mark: AnswerMark | undefined;
  position: number;
  total: number;
  nextHref: string | null;
  skipHref: string | null;
  /** Signet's Draft all run is live: a row it is about to write says so, and offers no Draft this answer (Design MUST 5). */
  running: boolean;
  canWrite: boolean;
  me: string;
  role: Parameters<typeof AnswerActionBar>[0]["role"];
  perDraft: number | null;
  guess: GuessView | null;
  changes: ChangeRow[];
}) {
  const detail = answerDetail(db, rfpId, a.requirement_id);
  if (!detail) return null;
  const item = detail.item;
  const markLine = running && mark === "not_drafted" ? "Signet is drafting" : mark ? MARK_LINE[mark] : null;
  const editAct = canWrite && item && (mark === "to_confirm" || mark === "question_changed") ? MARK_WORDS[mark].act : null;
  const lead = mark === "to_read" ? "approve" : "quiet";
  const routing = askRouting(db, rfpId);
  const roster = db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).orderBy(people.name).all();
  const cost = perDraft ? `About ${usd(perDraft)}.` : null;
  return (
    <section aria-label={`${a.label}, ${position} of ${total} that need you`}>
    <Card as="div" bodyClassName="flex flex-col gap-3 px-5 pt-4 pb-0">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-meta text-tertiary">
        <span className="tabular-nums">
          {position.toLocaleString()} of {total.toLocaleString()} · {a.label}
        </span>
        {markLine && <span className="text-secondary-text">{markLine}</span>}
        <span className="ml-auto flex items-baseline gap-3">
          {a.owner_name && <span>Writer: {a.mine ? "You" : a.owner_name}</span>}
          {skipHref && <SkipLink href={skipHref} />}
        </span>
      </p>
      <p className="max-w-[68ch] text-table text-pretty text-secondary-text">{a.question}</p>
      <ActsProvider key={a.requirement_id} text={item?.response_text ?? ""} shown={item ? { response_item_id: item.response_item_id } : null}>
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
        {editAct && <FocusEditAct label={editAct} />}
        {canWrite && item && (
          <div className="-mx-5">
            <AnswerActionBar
              db={db}
              rfpId={rfpId}
              detail={detail}
              checked={checkedVersions(db, [item.response_item_id]).has(item.response_item_id)}
              checkingNow={isChecking(db, item.response_item_id)}
              nextHref={nextHref}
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
