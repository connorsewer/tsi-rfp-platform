import { weekdayMonthDay } from "@/lib/format/date";
import type { DraftDecline } from "@/lib/draft/draft";

/** Audit W-05: a question drafting already declined says so, with the saved reason. Answers and the Document read it alike. */
export function declineWords(decline: DraftDecline): string {
  const why =
    decline.reason_code === "no_relevant_source"
      ? "Drafting found no library entry that matches this question, so nothing was written."
      : `The drafter read the closest library entries and stopped: “${decline.reason.replace(/[.\s]+$/, "")}.”`;
  return `${why} Last tried ${weekdayMonthDay(decline.at)}.`;
}
