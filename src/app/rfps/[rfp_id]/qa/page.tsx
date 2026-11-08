import { notFound } from "next/navigation";
import { BuyerQaView } from "@/components/qa/buyer-qa-view";
import { getDb } from "@/lib/domain/db";
import { monthDay, weekdayMonthDay } from "@/lib/format/date";
import { qaPage } from "@/lib/rfp/qa-page";
import { actorName } from "@/lib/shell/people";
import { askBuyerAction, dropAddendumAnswerAction, dropSuggestionAction, editBuyerQuestionAction, keepSuggestionAction, markSentAction, recordAddendumAnswerAction, recordAnswerAction, suggestAction, withdrawAction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { rowNamesFor } from "@/lib/extract/row-name-db";
import { pickerLabel } from "@/lib/extract/row-name";

export const metadata = { title: "Q&A · Signet" };
export const dynamic = "force-dynamic";


/** D-102. The RFP › Q&A: questions to the buyer, the answers, and the addenda. */
export default async function QaPage({ params }: PageProps<"/rfps/[rfp_id]/qa">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const now = new Date();
  const page = qaPage(getDb(), rfp_id, now);
  if (!page) notFound();
  const { rfp, qa, questions, roster, suggestions, fromAddenda } = page;
  const named = rowNamesFor(getDb(), rfp_id);
  const about = questions.map((r) => ({ value: r.id, label: pickerLabel(named.get(r.id) ?? r.label ?? `#${r.ordinal + 1}`, r.text) }));
  const ids = [...qa.answered.map((q) => q.answered_by), ...qa.addenda.map((a) => a.checked?.by)].filter((x): x is string => !!x);
  const names = Object.fromEntries(ids.map((id) => [id, actorName(id, roster)]));
  const isoDates = [
    ...[...qa.drafts, ...qa.sent, ...qa.answered].flatMap((q) => [q.sent_at, q.answered_at]),
    ...qa.addenda.map((a) => a.added_at),
  ].filter((x): x is string => !!x);
  const dates = Object.fromEntries(isoDates.map((iso) => [iso, monthDay(iso)]));
  const due = qa.questions_deadline;
  const deadline = due ? { text: weekdayMonthDay(due), passed: new Date(due).getTime() < now.getTime() } : null;

  return (
    <BuyerQaView
      rfpId={rfp_id}
      rfpName={rfp.name}
      qa={qa}
      about={about}
      deadline={deadline}
      names={names}
      dates={dates}
      suggestions={suggestions}
      fromAddenda={fromAddenda}
      acts={{ ask: askBuyerAction, edit: editBuyerQuestionAction, markSent: markSentAction, answer: recordAnswerAction, withdraw: withdrawAction, keep: keepSuggestionAction, dropSuggestion: dropSuggestionAction, suggest: suggestAction, recordFromAddendum: recordAddendumAnswerAction, dropFromAddendum: dropAddendumAnswerAction }}
    />
  );
}
