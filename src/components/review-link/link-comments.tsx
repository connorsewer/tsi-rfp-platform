"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { OutsideWords } from "@/components/tsi/outside-words";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { COMMENT_MAX } from "@/lib/comments/limits";
import type { LinkThread } from "@/lib/comments/link";
import { cn } from "@/lib/utils";
import { Card } from "@/components/tsi/card";

/**
 * D-204, PR C: the team's open comments on the question a review link is about, for an expert who
 * isn't signed in. They read every thread and may reply to one while the link is open; the reply is
 * recorded under their name from People. They can't resolve, reopen or start a thread here.
 */
export function LinkComments({
  threads,
  replyingAs,
  reply,
}: {
  threads: LinkThread[];
  /** The reviewer named on the link: a reply is recorded under their name. */
  replyingAs: string | null;
  reply?: (thread_id: string, body: string) => Promise<{ ok: boolean; message: string }>;
}) {
  return (
    <ul className="flex flex-col gap-3">
      {threads.map((t) => (
        <li key={t.thread_id}>
          <Thread t={t} replyingAs={replyingAs} reply={reply} />
        </li>
      ))}
    </ul>
  );
}

function Thread({ t, replyingAs, reply }: { t: LinkThread; replyingAs: string | null; reply?: (thread_id: string, body: string) => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const missing = !text.trim() ? "Write the reply first." : text.length > COMMENT_MAX ? `Keep it under ${COMMENT_MAX.toLocaleString("en-US")} characters.` : null;
  const send = () => {
    if (missing || pending || !reply) return;
    setError(null);
    start(async () => {
      const r = await reply(t.thread_id, text);
      if (!r.ok) return setError(r.message);
      setText("");
      setOpen(false);
      setDone(r.message);
      router.refresh();
    });
  };
  return (
    <Card as="div" bodyClassName="flex flex-col gap-2 p-3 text-body sm:p-4">
      {t.on && <p className="line-clamp-2 text-table text-tertiary">{t.on}</p>}
      {t.comments.map((c, i) => (
        <div key={i} className={cn("flex flex-col gap-1", i > 0 && "ml-3 border-l border-border pl-3")}>
          <p className="text-table text-secondary-text">
            <span className="font-semibold text-foreground">{c.author}</span> · {c.from === "word" ? `from a Word file, ${c.when}` : c.from === "review_link" ? `from a review link, ${c.when}` : c.when}
            {i === 0 && t.for_you ? (
              <>
                {" · "}
                <span className="inline-flex items-center gap-1 text-foreground">
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-activity" />
                  for you
                </span>
              </>
            ) : i === 0 && t.for_name ? (
              ` · for ${t.for_name}`
            ) : null}
          </p>
          {c.outside ? (
            <OutsideWords from={c.from === "word" ? "the Word file's" : `${c.author}'s`}>{c.body}</OutsideWords>
          ) : (
            <p className="text-pretty whitespace-pre-line">{c.body}</p>
          )}
        </div>
      ))}
      {done && (
        <p role="status" className="text-table text-muted-foreground">
          {done}
        </p>
      )}
      {reply &&
        (open ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <label htmlFor={id} className="text-table text-muted-foreground">
              {replyingAs ? `Replying as ${replyingAs}` : "Your reply"}
            </label>
            <Textarea
              id={id}
              autoFocus
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              className="min-h-20 text-base pointer-fine:text-body"
            />
            {error && <FormError>{error}</FormError>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton missing={missing} pending={pending} keys={null} primary={false} variant="outline" hintClassName="order-first text-table">
                Reply
              </SubmitButton>
            </div>
          </form>
        ) : (
          <button type="button" onClick={() => setOpen(true)} className={cn(LINK_ALONE, "inline-flex min-h-11 items-center self-start text-body")}>
            Reply
          </button>
        ))}
    </Card>
  );
}
