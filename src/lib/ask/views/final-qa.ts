import { eq } from "drizzle-orm";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { finalQaOffers, finalQaStatus, signOffRefusal } from "@/lib/export/final-qa";
import { finalQaCards } from "@/lib/export/final-qa-start";
import { responseRead } from "@/lib/export/response-read";
import { withLineNote } from "@/lib/rfp/open-work-cards";
import { linesStopping, rfpOpenWork } from "@/lib/rfp/open-work-lines";
import { actorName } from "@/lib/shell/people";
import { defineView } from "../view";

/**
 * Review › Final QA: where final QA stands, the acts the page offers (D-545: Start and Sign off wherever the server
 * takes them, never waiting on a check), what is still open at each (open work's lines, D-481 step 4), the portal-check
 * cards the page shows (records, led by open work's sentence), who started and signed it off with what they checked, and
 * the read across the whole response. The read and its quotes are of TSI's own approved answers, and the checks' notes
 * and the sign-off note are TSI's words, so nothing here comes back marked.
 */
export const finalQaView = defineView({
  route: "/rfps/[rfp_id]/review/final-qa",
  title: "Final QA",
  read: ({ db, params }) => {
    const { rfp_id } = params;
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
    const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
    const who = (id: string | null | undefined) => (id ? actorName(id, roster) : null);
    const qa = finalQaStatus(db, rfp_id);
    const offers = finalQaOffers(db, rfp_id, qa.state);
    // D-151, D-528, D-529: the cards the page shows, each led by open work's sentence. They never hold an act.
    const { lines } = rfpOpenWork(db, rfp_id);
    const cards = finalQaCards(db, rfp_id, qa.state);
    const card = (c: (typeof cards)["draft"]) =>
      c && { stage: c.stage, title: c.title, note: c.note, ask_how_submitted: c.ask_method, checks: c.checks.map((k) => ({ key: k.key, label: k.label, done: k.done, not_applicable: k.not_applicable, by: k.who, note: k.note })) };
    const stillOpen = (step: "final_qa_start" | "sign_off") => linesStopping(lines, step).map((l) => l.words);
    const started = qa.state === "in_qa" || qa.state === "signed_off";
    const whole = started ? responseRead(db, rfp_id) : null;
    return {
      state: qa.state,
      not_ready: qa.state === "not_ready" ? { reason: qa.reason, questions: qa.questions, not_done: qa.notDone } : null,
      questions_done: qa.state === "ready" ? qa.questions : null,
      // What a person can do here now; what is still open is recorded with the act, never a refusal (D-545).
      offers: {
        start: offers.start ? { still_open: stillOpen("final_qa_start") } : null,
        // The sign-off whenever the server takes it: before final QA it starts it first under the same name (D-545).
        sign_off: signOffRefusal(db, rfp_id) === null ? { still_open: stillOpen("sign_off") } : null,
      },
      portal_checks: [card(cards.draft && withLineNote(cards.draft, lines)), card(cards.review && withLineNote(cards.review, lines))].filter((c) => !!c),
      started: started ? { by: who(qa.started_by), at: qa.started_at } : null,
      signed_off: qa.state === "signed_off" ? { by: who(qa.signed_off_by), at: qa.signed_off_at, what_was_checked: qa.note } : null,
      across_the_response: whole
        ? {
            answers: whole.answers,
            read: whole.read ? { at: whole.read.at, answers_changed_since: whole.read.stale } : null,
            reading: whole.reading,
            failed: whole.failed,
            findings: whole.findings.map((f) => ({ kind: f.kind, summary: f.summary, questions: f.questions, quotes: f.quotes })),
          }
        : null,
      // The next act: the one the page offers first, then the authorization once it is signed off.
      next: offers.start ? "start_final_qa" : offers.sign_off ? "sign_off_final_qa" : qa.state === "signed_off" ? "authorize_submission" : null,
    };
  },
});
