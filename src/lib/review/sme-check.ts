import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { response_items } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import type { SmeQuestionRow } from "./sme";
import { plainText } from "@/lib/text/rich";

/**
 * D-037. When a person records what an SME said, Jev reads the reply against the question
 * that was asked and, when the question hangs off a drafted answer, against that draft. The
 * read rides on the `sme_question.answered` event; the SME panel shows one line only when the
 * reply falls short or contradicts the draft. Nothing is blocked: a person decides.
 *
 * Checked live on 10 replies before building: complete replies read 0.79 to 0.93 on "answers
 * everything", replies missing a part, deflecting ("let me check") or off topic 0.04 to 0.23.
 * Replies that change a fact in the draft (a yearly review against a quarterly claim, a newer
 * SOC 2 period) read 0.91 to 0.97 on "contradicts"; agreeing replies 0.05 to 0.21.
 */

const QUESTION_CHARS = 2_000;
const TEXT_CHARS = 3_000;

export interface SmeReplyRead {
  /** Probability the reply answers everything the question asks. */
  answers: number | null;
  /** Probability the reply contradicts the linked draft. Null when there is no draft. */
  contradicts: number | null;
  calibrated: boolean;
}

export async function readSmeReply(
  db: Db,
  gateway: Pick<AiGateway, "judge">,
  question: Pick<SmeQuestionRow, "rfp_id" | "subject" | "body" | "response_item_id">,
  reply: string,
  correlation_id: string,
): Promise<SmeReplyRead | null> {
  const draft = question.response_item_id
    ? db.select({ text: response_items.response_text }).from(response_items).where(eq(response_items.response_item_id, question.response_item_id)).get()?.text
    : undefined;
  const questions: JudgeQuestion[] = [
    { kind: "noul", id: "answers", question: "Does the SME's reply answer everything the question asks?" },
    ...(draft ? [{ kind: "noul" as const, id: "contradicts", question: "Does the SME's reply contradict anything the draft answer states?" }] : []),
  ];
  const state = {
    question: `${question.subject}\n\n${question.body}`.slice(0, QUESTION_CHARS),
    reply: reply.slice(0, TEXT_CHARS),
    ...(draft ? { draft_answer: plainText(draft).slice(0, TEXT_CHARS) } : {}),
  };
  try {
    const result = await gateway.judge(state, questions, { rfp_id: question.rfp_id, correlation_id });
    const noul = (id: string) => {
      const a = result.answers.find((x) => x.id === id);
      return a && a.kind === "noul" ? a.probability : null;
    };
    const read = { answers: noul("answers"), contradicts: noul("contradicts"), calibrated: result.calibrated };
    return read.answers === null && read.contradicts === null ? null : read;
  } catch {
    // Judge unavailable. The answer is recorded without a read.
    return null;
  }
}

export interface SmeReplyNote {
  tone: "unverified" | "contradicts";
  text: string;
}

/** The one line the SME panel shows, or null when the reply reads as complete and consistent. */
export function smeReplyNote(read: SmeReplyRead | null): SmeReplyNote | null {
  if (!read) return null;
  const est = read.calibrated ? "" : ", estimated";
  if (read.contradicts !== null && read.contradicts >= policy.sme.reply_contradicts_accept.value) {
    return { tone: "contradicts", text: `Jev reads this reply as contradicting the current draft (${read.contradicts.toFixed(2)}${est}). Revise the answer before it goes further.` };
  }
  if (read.answers !== null && read.answers < policy.sme.reply_answers_min.value) {
    return { tone: "unverified", text: `Jev reads this reply as not answering everything asked (${read.answers.toFixed(2)}${est}). A follow-up may be needed.` };
  }
  return null;
}
