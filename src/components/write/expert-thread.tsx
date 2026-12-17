"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { SmeReplyNote } from "@/lib/review/sme-check";
import { cn } from "@/lib/utils";
import { useActs } from "./answer-acts";
import { TextLink } from "@/components/tsi/text-link";

export interface ExpertAsk {
  id: string;
  /** "Dani Smathers", or null while nobody is chosen. */
  person: string | null;
  /** The question's subject, so two asks of one person read apart. */
  subject: string;
  /** Signet Lite B5: closed by "Approve without expert input", with the person's reason. */
  reason?: string | null;
  /** Where it stands, in words: "waiting, due Thu, Sep 25". */
  state: string;
  overdue: boolean;
  answer: string | null;
  note: SmeReplyNote | null;
  href: string;
}

/** A review link on this question's answer: still open, or what the reviewer recorded. */
export interface AnswerReview {
  id: string;
  person: string;
  /** "sent it back with a question, Thu, Sep 24", or "link open until Wed, Oct 7". */
  state: string;
  /** The reviewer didn't approve, so the writer has something to act on. */
  attention: boolean;
  reason: string | null;
  conditions: string | null;
  /** Set when the review was on an earlier version: "version 1". */
  older: string | null;
  href: string;
}

/**
 * The expert loop, under the question it belongs to: who was asked, where it
 * stands, and the reply with the act that brings it into the answer. The writer shapes the
 * words and saves a new version; nothing is written for them.
 */
export function ExpertThread({ asks, reviews = [], hasDraft }: { asks: ExpertAsk[]; reviews?: AnswerReview[]; hasDraft: boolean }) {
  if (asks.length === 0 && reviews.length === 0) return null;
  return (
    <ul aria-label="Expert questions and reviews" className="mt-1 flex flex-col gap-2 text-table">
      {reviews.map((r) => (
        <ReviewItem key={r.id} review={r} />
      ))}
      {asks.map((a) => (
        <ExpertItem key={a.id} ask={a} hasDraft={hasDraft} />
      ))}
    </ul>
  );
}

function ReviewItem({ review: r }: { review: AnswerReview }) {
  return (
    <li className="flex flex-col gap-1">
      <p className="flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-muted-foreground">Review</span>
        <span className="font-semibold text-foreground">{r.person}</span>
        <span className={cn(r.attention ? "text-foreground" : "text-muted-foreground")}>· {r.state}</span>
        {r.older && <span className="text-muted-foreground">· on {r.older}</span>}
        <TextLink inline href={r.href}>
          Open
        </TextLink>
      </p>
      {r.reason && <blockquote className="border-l-2 border-border-strong pl-3 whitespace-pre-line text-pretty text-foreground">{r.reason}</blockquote>}
      {r.conditions && <p className="text-pretty text-muted-foreground">Conditions: {r.conditions}</p>}
    </li>
  );
}

function ExpertItem({ ask, hasDraft }: { ask: ExpertAsk; hasDraft: boolean }) {
  const { startFrom } = useActs();
  const [all, setAll] = useState(false);
  const long = (ask.answer?.length ?? 0) > 280;
  return (
    <li className="flex flex-col gap-1">
      <p className="flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-muted-foreground">{ask.answer ? "Expert reply" : "Asked"}</span>
        <span className="font-semibold text-foreground">{ask.person ?? "an expert"}</span>
        <span className="text-foreground">· {ask.subject}</span>
        <span className={cn(ask.overdue ? "text-attention" : "text-muted-foreground")}>· {ask.state}</span>
        <TextLink inline href={ask.href}>
          Open
        </TextLink>
      </p>
      {ask.reason && <p className="text-pretty text-muted-foreground">Reason: {ask.reason}</p>}
      {ask.answer && (
        <>
          <blockquote className={cn("border-l-2 border-border-strong pl-3 whitespace-pre-line text-pretty text-foreground", !all && long && "line-clamp-4")}>{ask.answer}</blockquote>
          {ask.note && <p className={cn("text-pretty", ask.note.tone === "contradicts" ? "text-gov-contradicts" : "text-gov-unverified")}>{ask.note.text}</p>}
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => startFrom(ask.answer!)}>
              {hasDraft ? "Insert their answer" : "Write from their answer"}
            </Button>
            {long && (
              <Button size="sm" variant="ghost" onClick={() => setAll((v) => !v)}>
                {all ? "Show less" : "Show all"}
              </Button>
            )}
          </div>
        </>
      )}
    </li>
  );
}

/** Each gap opens Ask an expert with the gap as the question and the area filled in. */
export function AskAbout({ question }: { question: string }) {
  const { ask } = useActs();
  if (!ask) return null;
  return (
    <Button size="xs" variant="ghost" className="ml-auto shrink-0 text-link" onClick={() => ask({ question })}>
      Ask
    </Button>
  );
}
