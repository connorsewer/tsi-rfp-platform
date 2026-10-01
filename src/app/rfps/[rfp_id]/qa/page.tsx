import { and, asc, eq } from "drizzle-orm";
import { BuyerQaView } from "@/components/qa/buyer-qa-view";
import { getDb } from "@/lib/domain/db";
import { people, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { monthDay, weekdayMonthDay } from "@/lib/format/date";
import { buyerQa } from "@/lib/rfp/buyer-questions";
import { suggestionsState } from "@/lib/rfp/buyer-suggestions";
import { openAddendumAnswers } from "@/lib/rfp/addendum-answers";
import { actorName } from "@/lib/shell/people";
import { askBuyerAction, dropAddendumAnswerAction, dropSuggestionAction, editBuyerQuestionAction, keepSuggestionAction, markSentAction, recordAddendumAnswerAction, recordAnswerAction, suggestAction, withdrawAction } from "./actions";
import { clip } from "@/lib/text/clip";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Q&A · TSI RFX" };
export const dynamic = "force-dynamic";


/** D-102. The RFP › Q&A: questions to the buyer, the answers, and the addenda. */
export default async function QaPage({ params }: PageProps<"/rfps/[rfp_id]/qa">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const qa = buyerQa(db, rfp_id);
  const about = db
    .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal, text: requirements.requirement_text })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all()
    .map((r) => ({ value: r.id, label: `${r.label ?? `#${r.ordinal + 1}`}  ${clip(r.text.replace(/\s+/g, " "), 60)}` }));
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const ids = [...qa.answered.map((q) => q.answered_by), ...qa.addenda.map((a) => a.checked?.by)].filter((x): x is string => !!x);
  const names = Object.fromEntries(ids.map((id) => [id, actorName(id, roster)]));
  const isoDates = [
    ...[...qa.drafts, ...qa.sent, ...qa.answered].flatMap((q) => [q.sent_at, q.answered_at]),
    ...qa.addenda.map((a) => a.added_at),
  ].filter((x): x is string => !!x);
  const dates = Object.fromEntries(isoDates.map((iso) => [iso, monthDay(iso)]));
  const now = new Date();
  const due = qa.questions_deadline;
  const deadline = due ? { text: weekdayMonthDay(due), passed: new Date(due).getTime() < now.getTime() } : null;

  return (
    <BuyerQaView
      rfpId={rfp_id}
      rfpName={rfp?.name ?? ""}
      qa={qa}
      about={about}
      deadline={deadline}
      names={names}
      dates={dates}
      suggestions={suggestionsState(db, rfp_id, now)}
      fromAddenda={openAddendumAnswers(db, rfp_id)}
      acts={{ ask: askBuyerAction, edit: editBuyerQuestionAction, markSent: markSentAction, answer: recordAnswerAction, withdraw: withdrawAction, keep: keepSuggestionAction, dropSuggestion: dropSuggestionAction, suggest: suggestAction, recordFromAddendum: recordAddendumAnswerAction, dropFromAddendum: dropAddendumAnswerAction }}
    />
  );
}
