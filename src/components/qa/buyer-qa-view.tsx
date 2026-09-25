"use client";

import { Copy, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { EmptyState } from "@/components/tsi/empty-state";
import { CHECKBOX, HELP, submitOnModEnter, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { SectionHeading } from "@/components/tsi/page-header";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { AddendumLogRow, BuyerQa, BuyerQuestionRow } from "@/lib/rfp/buyer-questions";
import { questionsToSend } from "@/lib/rfp/buyer-questions-text";
import type { BuyerSuggestion, SuggestionsState } from "@/lib/rfp/buyer-suggestions";
import type { OpenAddendumAnswer } from "@/lib/rfp/addendum-answers";

type Act = (rfp_id: string, fd: FormData) => Promise<ActResult>;

export interface BuyerQaActs {
  ask: Act;
  edit: Act;
  markSent: Act;
  answer: Act;
  withdraw: Act;
  keep: Act;
  dropSuggestion: Act;
  suggest: (rfp_id: string) => Promise<ActResult>;
  recordFromAddendum: Act;
  dropFromAddendum: Act;
}

/** One question as the buyer will read it: its RFP number, then the words. */
function QuestionText({ q }: { q: Pick<BuyerQuestionRow, "label" | "question_text"> }) {
  return (
    <p className="text-reading text-pretty whitespace-pre-line">
      {q.label && <span className="mr-2 font-mono text-table text-muted-foreground tabular-nums">{q.label}</span>}
      {q.question_text}
    </p>
  );
}

function Composer({ rfpId, ask, about }: { rfpId: string; ask: Act; about: Array<{ value: string; label: string }> }) {
  const [text, setText] = useState("");
  const [req, setReq] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, ask, () => {
    setText("");
    setReq("");
  });
  return (
    <form
      className="flex flex-col gap-2"
      onKeyDown={submitOnModEnter}
      action={(fd) => run(fd, setError)}
    >
      <Textarea name="question" aria-label="Question for the buyer" placeholder="Ask the buyer to clarify something the RFP leaves open" value={text} onChange={(e) => setText(e.target.value)} className="min-h-20" />
      <div className="flex flex-wrap items-center gap-2">
        {about.length > 0 && (
          <ChoiceSelect
            name="requirement_id"
            aria-label="Which RFP question it is about"
            value={req}
            onValueChange={setReq}
            placeholder="About the whole RFP"
            options={[{ value: "", label: "About the whole RFP" }, ...about]}
            className="w-64 max-w-full"
          />
        )}
        <Button type="submit" size="sm" disabled={!text.trim() || pending} aria-busy={pending}>
          {pending && <Spinner />}
          Save question
        </Button>
        {error && (
          <span role="alert" className="text-table text-gov-contradicts">
            {error}
          </span>
        )}
      </div>
    </form>
  );
}

function DraftRow({ rfpId, q, acts }: { rfpId: string; q: BuyerQuestionRow; acts: BuyerQaActs }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edit = useActSubmit(rfpId, acts.edit, () => setEditing(false));
  const drop = useActSubmit(rfpId, acts.withdraw);
  return (
    <li className="flex flex-col gap-1.5 py-3">
      {editing ? (
        <form className="flex flex-col gap-2" onKeyDown={(e) => (e.key === "Escape" ? setEditing(false) : submitOnModEnter(e))} action={(fd) => edit.run(fd, setError)}>
          <input type="hidden" name="id" value={q.buyer_question_id} />
          <Textarea name="question" aria-label={`Edit the question${q.label ? ` about ${q.label}` : ""}`} defaultValue={q.question_text} autoFocus className="min-h-20" />
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={edit.pending} aria-busy={edit.pending}>
              {edit.pending && <Spinner />}
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            {error && <span role="alert" className="text-table text-gov-contradicts">{error}</span>}
          </div>
        </form>
      ) : (
        <>
          <QuestionText q={q} />
          <div className="-ml-2 flex items-center gap-1 text-meta">
            <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <form action={(fd) => drop.run(fd, setError)}>
              <input type="hidden" name="id" value={q.buyer_question_id} />
              <Button type="submit" size="xs" variant="ghost" disabled={drop.pending} aria-busy={drop.pending}>
                {drop.pending && <Spinner />}
                Drop
              </Button>
            </form>
            {error && <span role="alert" className="text-gov-contradicts">{error}</span>}
          </div>
        </>
      )}
    </li>
  );
}

function SentRow({ rfpId, q, acts, sources, day }: { rfpId: string; q: BuyerQuestionRow; acts: BuyerQaActs; sources: AddendumLogRow[]; day: (iso: string) => string }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = useActSubmit(rfpId, acts.answer, () => setOpen(false));
  const drop = useActSubmit(rfpId, acts.withdraw);
  return (
    <li className="flex flex-col gap-1.5 py-3">
      <QuestionText q={q} />
      <p className="text-meta text-muted-foreground">Sent {q.sent_at ? day(q.sent_at) : ""}, no answer yet</p>
      {open ? (
        <form className="mt-1 flex flex-col gap-2 rounded-sm border border-border bg-surface p-3" onKeyDown={(e) => (e.key === "Escape" ? setOpen(false) : submitOnModEnter(e))} action={(fd) => answer.run(fd, setError)}>
          <input type="hidden" name="id" value={q.buyer_question_id} />
          <Textarea name="answer" aria-label="What the buyer answered" placeholder="Paste the buyer's answer" autoFocus className="min-h-20" />
          <div className="flex flex-wrap items-center gap-2">
            <ChoiceSelect
              name="source"
              aria-label="Where the answer came from"
              defaultValue=""
              placeholder="By email or on a call"
              options={[{ value: "", label: "By email or on a call" }, ...sources.map((s) => ({ value: s.package_item_id, label: `In ${s.name}` }))]}
              className="w-64 max-w-full"
            />
          </div>
          {q.drafted_response_item_id && (
            <label className="flex items-start gap-2 text-table">
              <input type="checkbox" name="send_back" defaultChecked className={`${CHECKBOX} mt-px`} />
              <span>
                Send the drafted answer to {q.label ?? "this question"} back for another look
                <span className={`block ${HELP}`}>Its drafter reads the buyer&rsquo;s answer as the reason.</span>
              </span>
            </label>
          )}
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={answer.pending} aria-busy={answer.pending}>
              {answer.pending && <Spinner />}
              Record answer
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            {error && <span role="alert" className="text-table text-gov-contradicts">{error}</span>}
          </div>
        </form>
      ) : (
        <div className="flex items-center gap-1 text-meta">
          <Button type="button" size="xs" variant="outline" onClick={() => setOpen(true)}>
            Record answer
          </Button>
          <form action={(fd) => drop.run(fd, setError)}>
            <input type="hidden" name="id" value={q.buyer_question_id} />
            <Button type="submit" size="xs" variant="ghost" disabled={drop.pending} aria-busy={drop.pending}>
              {drop.pending && <Spinner />}
              Drop
            </Button>
          </form>
          {error && <span role="alert" className="text-gov-contradicts">{error}</span>}
        </div>
      )}
    </li>
  );
}

/** D-120. One suggested question: add it as it stands, edit it first, or drop it. */
function SuggestionRow({ rfpId, s, acts }: { rfpId: string; s: BuyerSuggestion; acts: BuyerQaActs }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keep = useActSubmit(rfpId, acts.keep);
  const drop = useActSubmit(rfpId, acts.dropSuggestion);
  return (
    <li className="flex flex-col gap-1.5 py-3">
      {editing ? (
        <form className="flex flex-col gap-2" onKeyDown={(e) => (e.key === "Escape" ? setEditing(false) : submitOnModEnter(e))} action={(fd) => keep.run(fd, setError)}>
          <input type="hidden" name="key" value={s.key} />
          <Textarea name="question" aria-label={`Edit the suggested question${s.label ? ` about ${s.label}` : ""}`} defaultValue={s.question} autoFocus className="min-h-20" />
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={keep.pending} aria-busy={keep.pending}>
              {keep.pending && <Spinner />}
              Add to send
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            {error && <span role="alert" className="text-table text-gov-contradicts">{error}</span>}
          </div>
        </form>
      ) : (
        <>
          <QuestionText q={{ label: s.label, question_text: s.question }} />
          <p className="text-meta text-pretty text-muted-foreground">{s.why}</p>
          <div className="-ml-2 flex items-center gap-1 text-meta">
            <form action={(fd) => keep.run(fd, setError)}>
              <input type="hidden" name="key" value={s.key} />
              <Button type="submit" size="xs" variant="ghost" disabled={keep.pending} aria-busy={keep.pending}>
                {keep.pending && <Spinner />}
                Add
              </Button>
            </form>
            <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <form action={(fd) => drop.run(fd, setError)}>
              <input type="hidden" name="key" value={s.key} />
              <Button type="submit" size="xs" variant="ghost" disabled={drop.pending} aria-busy={drop.pending}>
                {drop.pending && <Spinner />}
                Drop
              </Button>
            </form>
            {error && <span role="alert" className="text-gov-contradicts">{error}</span>}
          </div>
        </>
      )}
    </li>
  );
}

/** "2" is a page; a row or a sheet names itself. */
const where = (locator: string | null) => (!locator ? "" : /^\d+$/.test(locator) ? `, page ${locator}` : `, ${locator}`);

/**
 * AG-14. An answer an addendum gives: record it as printed, edit it first, or drop it. One to a
 * question TSI asked is recorded against that question; one to another bidder's joins the log.
 */
function AddendumAnswerRow({ rfpId, a, acts }: { rfpId: string; a: OpenAddendumAnswer; acts: BuyerQaActs }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const record = useActSubmit(rfpId, acts.recordFromAddendum);
  const drop = useActSubmit(rfpId, acts.dropFromAddendum);
  const sendBack = a.drafted && (
    <label className="flex items-start gap-2 text-table">
      <input type="checkbox" name="send_back" defaultChecked className={`${CHECKBOX} mt-px`} />
      <span>
        Send the drafted answer to {a.label ?? "this question"} back for another look
        <span className={`block ${HELP}`}>Its drafter reads the buyer&rsquo;s answer as the reason.</span>
      </span>
    </label>
  );
  return (
    <li className="flex flex-col gap-1.5 py-3">
      <QuestionText q={{ label: a.label, question_text: a.question }} />
      <p className="text-meta text-pretty text-muted-foreground">
        {a.logged_question && a.logged_question !== a.question ? <>Answers your question &ldquo;{a.logged_question}&rdquo;</> : a.buyer_question_id ? "Answers your question" : "Asked by another bidder"}
      </p>
      <form className="flex flex-col gap-2" onKeyDown={(e) => (e.key === "Escape" ? setEditing(false) : submitOnModEnter(e))} action={(fd) => record.run(fd, setError)}>
        <input type="hidden" name="key" value={a.key} />
        {editing ? (
          <Textarea name="answer" aria-label="The buyer's answer, as you'll record it" defaultValue={a.answer} autoFocus className="min-h-20" />
        ) : (
          <blockquote className="border-l-2 border-border pl-3 text-reading text-pretty whitespace-pre-line">{a.answer}</blockquote>
        )}
        <p className="text-meta text-pretty text-muted-foreground">
          In{" "}
          <Link href={`/rfps/${rfpId}/package`} className="text-link underline-offset-2 hover:underline">
            {a.file}
          </Link>
          {where(a.locator)}
          {a.quote.trim() === a.answer.trim() ? "." : <>: &ldquo;{a.quote}&rdquo;</>}
        </p>
        {sendBack}
        <div className="-ml-2 flex items-center gap-1 text-meta">
          <Button type="submit" size="xs" variant="ghost" disabled={record.pending} aria-busy={record.pending}>
            {record.pending && <Spinner />}
            Record
          </Button>
          {editing ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          ) : (
            <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
          <Button type="submit" size="xs" variant="ghost" formAction={(fd) => drop.run(fd, setError)} disabled={drop.pending} aria-busy={drop.pending}>
            {drop.pending && <Spinner />}
            Drop
          </Button>
          {error && <span role="alert" className="text-gov-contradicts">{error}</span>}
        </div>
      </form>
    </li>
  );
}

/** D-120: suggest questions from the RFP, and show the run while it goes. */
function SuggestLine({ rfpId, state, suggest }: { rfpId: string; state: SuggestionsState; suggest: BuyerQaActs["suggest"] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!state.running) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [state.running, router]);
  if (state.running)
    return (
      <p role="status" className="inline-flex items-center gap-1.5 text-meta text-activity">
        <Spinner className="size-3.5" /> Reading the RFP for questions to ask
      </p>
    );
  if (!state.can_suggest) return null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-meta text-muted-foreground">
      {state.failed && <span className="text-gov-contradicts">{state.failed}</span>}
      {!state.failed && state.last_at && !state.open.length && <span>Nothing more to ask from the last read.</span>}
      <button
        type="button"
        disabled={pending}
        className="inline-flex items-center gap-1 rounded-xs text-link underline-offset-2 hover:underline focus-visible:focus-ring disabled:opacity-60"
        onClick={() =>
          start(async () => {
            const r = await suggest(rfpId);
            if (!r.ok) toast.error(r.message);
            router.refresh();
          })
        }
      >
        <Sparkles aria-hidden className="size-3.5" />
        {state.last_at ? "Suggest again" : "Suggest questions from the RFP"}
      </button>
    </p>
  );
}

/**
 * D-102. The RFP › Q&A: what TSI asked the buyer and what came back, beside the addenda. The
 * questions to send sit first while the questions deadline is ahead; nothing sends from here.
 */
export function BuyerQaView({
  rfpId,
  rfpName,
  qa,
  about,
  acts,
  deadline,
  names,
  dates,
  suggestions,
  fromAddenda,
}: {
  rfpId: string;
  rfpName: string;
  qa: BuyerQa;
  /** D-120: suggested questions and the suggestion run. */
  suggestions: SuggestionsState;
  /** AG-14: answers the addenda give that nobody has recorded or dropped. */
  fromAddenda: OpenAddendumAnswer[];
  /** The RFP's questions, for "About". */
  about: Array<{ value: string; label: string }>;
  acts: BuyerQaActs;
  /** The questions deadline in words, and whether it has passed. */
  deadline: { text: string; passed: boolean } | null;
  /** Who recorded what, by person id. */
  names: Record<string, string>;
  /** ISO datetimes as the page prints them, precomputed on the server so they read the same. */
  dates: Record<string, string>;
}) {
  const [error, setError] = useState<string | null>(null);
  const sent = useActSubmit(rfpId, acts.markSent);
  const day = (iso: string) => dates[iso] ?? iso.slice(0, 10);
  const who = (id: string | null) => (id ? (names[id] ?? id) : "someone");
  const nothing = !fromAddenda.length && !qa.drafts.length && !qa.sent.length && !qa.answered.length && !qa.addenda.length;
  const copy = () =>
    void navigator.clipboard.writeText(questionsToSend(qa.drafts, rfpName)).then(
      () => toast("Copied as a numbered list. Send it the way the RFP asks, then mark them sent."),
      () => toast.error("The browser blocked the copy."),
    );

  return (
    <div className="flex max-w-split flex-col gap-8">
      <p className="text-table text-pretty text-muted-foreground">
        {deadline
          ? deadline.passed
            ? `The questions deadline passed on ${deadline.text}.`
            : `Questions to the buyer are due ${deadline.text}.`
          : "The RFP states no questions deadline."}{" "}
        Nothing sends from here: send them the way the RFP asks and mark them sent.
      </p>

      {fromAddenda.length > 0 && (
        <section aria-labelledby="qa-from-addenda-h" className="flex flex-col gap-1">
          <SectionHeading id="qa-from-addenda-h" title="Answers in the addenda" meta={String(fromAddenda.length)} />
          <p className={HELP}>Read from the addenda. Record the ones that hold; nothing goes in the log until you do.</p>
          <ul className="flex flex-col divide-y divide-border">
            {fromAddenda.map((a) => (
              <AddendumAnswerRow key={a.key} rfpId={rfpId} a={a} acts={acts} />
            ))}
          </ul>
        </section>
      )}

      {suggestions.open.length > 0 && (
        <section aria-labelledby="qa-suggested-h" className="flex flex-col gap-1">
          <SectionHeading id="qa-suggested-h" title="Suggested questions" meta={String(suggestions.open.length)} />
          <p className={HELP}>From what the RFP leaves unclear. Add the ones worth asking; they join the questions to send.</p>
          <ul className="flex flex-col divide-y divide-border">
            {suggestions.open.map((s) => (
              <SuggestionRow key={s.key} rfpId={rfpId} s={s} acts={acts} />
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="qa-send-h" className="flex flex-col gap-3">
        <SectionHeading
          id="qa-send-h"
          title={qa.drafts.length ? "To send" : "Ask the buyer"}
          meta={qa.drafts.length ? String(qa.drafts.length) : undefined}
          actions={
            qa.drafts.length > 0 && (
              <>
                <Button type="button" size="sm" variant="outline" onClick={copy}>
                  <Copy aria-hidden />
                  Copy all
                </Button>
                <form action={(fd) => sent.run(fd, setError)}>
                  {qa.drafts.map((q) => (
                    <input key={q.buyer_question_id} type="hidden" name="id" value={q.buyer_question_id} />
                  ))}
                  <Button type="submit" size="sm" disabled={sent.pending} aria-busy={sent.pending}>
                    {sent.pending && <Spinner />}
                    {qa.drafts.length === 1 ? "Mark sent" : `Mark ${qa.drafts.length} sent`}
                  </Button>
                </form>
              </>
            )
          }
        />
        {error && (
          <p role="alert" className="text-table text-gov-contradicts">
            {error}
          </p>
        )}
        {qa.drafts.length > 0 && (
          <ul className="flex flex-col divide-y divide-border border-y border-border">
            {qa.drafts.map((q) => (
              <DraftRow key={q.buyer_question_id} rfpId={rfpId} q={q} acts={acts} />
            ))}
          </ul>
        )}
        {nothing && (
          <p className="text-table text-pretty text-muted-foreground">
            No questions for the buyer yet. Ask from a question in{" "}
            <Link href={`/rfps/${rfpId}/drafting`} className="text-link underline-offset-2 hover:underline">
              Draft
            </Link>{" "}
            when its wording leaves something open, or write one here.
          </p>
        )}
        <Composer rfpId={rfpId} ask={acts.ask} about={about} />
        <SuggestLine rfpId={rfpId} state={suggestions} suggest={acts.suggest} />
      </section>

      {qa.sent.length > 0 && (
        <section aria-labelledby="qa-wait-h" className="flex flex-col gap-1">
          <SectionHeading id="qa-wait-h" title="Waiting on the buyer" meta={String(qa.sent.length)} />
          <ul className="flex flex-col divide-y divide-border">
            {qa.sent.map((q) => (
              <SentRow key={q.buyer_question_id} rfpId={rfpId} q={q} acts={acts} sources={qa.addenda} day={day} />
            ))}
          </ul>
        </section>
      )}

      {qa.answered.length > 0 && (
        <section aria-labelledby="qa-answered-h" className="flex flex-col gap-1">
          <SectionHeading id="qa-answered-h" title="Answered" meta={String(qa.answered.length)} />
          <ul className="flex flex-col divide-y divide-border">
            {qa.answered.map((q) => (
              <li key={q.buyer_question_id} className="flex flex-col gap-1.5 py-3">
                <QuestionText q={q} />
                <blockquote className="border-l-2 border-activity pl-3 text-reading text-pretty whitespace-pre-line">{q.answer_text}</blockquote>
                <p className="text-meta text-muted-foreground">
                  {q.source_name ? `In ${q.source_name}` : "By email or on a call"} · recorded by {who(q.answered_by)} on {q.answered_at ? day(q.answered_at) : ""}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {qa.addenda.length > 0 && (
        <section aria-labelledby="qa-addenda-h" className="flex flex-col gap-1">
          <SectionHeading id="qa-addenda-h" title="Addenda" meta={String(qa.addenda.length)} />
          <ul className="flex flex-col divide-y divide-border">
            {qa.addenda.map((a) => (
              <li key={a.package_item_id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5 text-table">
                <span className="min-w-0 break-all">{a.name}</span>
                <span className="text-meta text-muted-foreground">
                  Arrived {day(a.added_at)} ·{" "}
                  {a.checked ? (
                    `checked by ${who(a.checked.by)}`
                  ) : (
                    <Link href={`/rfps/${rfpId}/package`} className="text-link underline-offset-2 hover:underline">
                      Check what it changes
                    </Link>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {qa.withdrawn > 0 && <EmptyState title={`${qa.withdrawn} ${qa.withdrawn === 1 ? "question" : "questions"} dropped`} body="They stay on the record in Activity." />}
    </div>
  );
}
