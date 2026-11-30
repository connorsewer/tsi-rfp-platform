import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { isHeading } from "@/lib/extract/outline";
import type { WordCopy } from "./word-link";
import { isApprovedStatus } from "@/lib/review/approved";
import { hasWords } from "@/lib/export/answers-out";
import { REVIEW_COPY, WORKING_COPY } from "@/lib/export/copy-names";

/**
 * The Word copy, as a link and nothing more. Ask builds no file and sends
 * nothing: it hands the person the link the RFP's Export menu offers, built here from the RFP's id,
 * and says what the copy holds as of now. The person's own click downloads it through the route,
 * under their session, and the route writes its own event. Ask writes nothing.
 */
export const WORD_COPY_KINDS = ["draft", "approved", "proposal"] as const;
export type WordCopyKind = (typeof WORD_COPY_KINDS)[number];

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/**
 * The link to one Word copy of an RFP the person can see, and what it holds, read now; or why there
 * is none, in the app's words. The caller has already checked the person can read the RFP. D-545: the
 * proposal is there at every stage.
 */
export function wordCopy(db: Db, rfp_id: string, kind: WordCopyKind): { ok: true; copy: WordCopy } | { ok: false; error: string } {
  const rfp = db.select({ name: rfp_opportunities.rfp_name, state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return { ok: false, error: "There is no RFP with that id." };
  const base = `/rfps/${rfp_id}`;
  if (kind === "proposal") {
    return { ok: true, copy: { href: `${base}/drafting/proposal/file`, label: "Branded proposal in Word", holds: `The branded proposal for ${rfp.name} as it stands, filled from the RFP and Draft › Proposal.` } };
  }
  const questions = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .all()
    .filter((r) => !isHeading(r));
  if (!questions.length) return { ok: false, error: "This RFP has no questions to put in Word yet." };
  const latest = latestResponses(db, rfp_id);
  const answered = questions.filter((q) => latest.has(q.requirement_id)).length;
  if (kind === "draft")
    return {
      ok: true,
      copy: { href: `${base}/export/word`, label: WORKING_COPY.menu, holds: `All ${plural(questions.length, "question")}, ${answered.toLocaleString("en-US")} with an answer, each as it stands now, in boxes to edit and upload back.` },
    };
  // D-565: the review copy holds every answer with words, approved or not, and says beside each whether it is approved.
  const written = questions.filter((q) => { const a = latest.get(q.requirement_id); return !!a && hasWords(a); });
  if (!written.length) return { ok: false, error: "No question on this RFP has an answer yet, so there is nothing for the review copy." };
  const approved = written.filter((q) => isApprovedStatus(latest.get(q.requirement_id)?.status)).length;
  return {
    ok: true,
    copy: { href: `${base}/export/word?copy=approved`, label: REVIEW_COPY.menu, holds: `${plural(written.length, "answer")} of ${questions.length.toLocaleString("en-US")}, ${approved.toLocaleString("en-US")} of them approved, in requirement order with sources and checks. Each answer says if it is approved; questions with no answer yet are listed at the end.` },
  };
}
