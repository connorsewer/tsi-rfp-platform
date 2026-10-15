"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { addCommentAction, editCommentAction, reopenCommentAction, replyCommentAction, resolveCommentAction, withdrawCommentAction } from "@/app/rfps/[rfp_id]/drafting/comment-actions";
import { useHeldKeys, useRestore, useUndo } from "@/components/shell/undo";
import { OutsideWords } from "@/components/tsi/outside-words";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Optional } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { count } from "@/lib/format/count";
import { cn } from "@/lib/utils";
import type { ThreadView } from "@/lib/comments/comments";
import { COMMENT_MAX } from "@/lib/comments/limits";
import { closeCommentForm, openCommentForm, selectThread, useCommentDraft, useSelectedThread, type CommentDraft } from "./comment-store";

/**
 * D-204: comment threads on an answer, in the Document's margin and under an answer on Answers.
 * The selection bar's "Comment" opens the form here, on the words selected; the question line's
 * "Comment" opens it on the whole answer. Add, reply, resolve, reopen and withdraw are held for
 * Undo (D-100): the margin shows them at once and writes them after the toast. Pressing a thread or
 * its marked words lights both in the selection blue; nothing else changes colour.
 */

/** Hold keys: a new thread on an answer, a reply on a thread, and a thread's resolve, reopen or withdrawal. */
const newKey = (requirementId: string) => `comment:new:${requirementId}`;
const replyKey = (threadId: string) => `comment:reply:${threadId}`;
const stateKey = (threadId: string) => `comment:state:${threadId}`;
const withdrawKey = (commentId: string) => `comment:withdraw:${commentId}`;

interface Pending {
  key: string;
  quote: string;
  body: string;
  forName: string | null;
}

/** Someone a comment can be for: everyone on People, signed in or not (D-204). */
export interface CommentPerson {
  id: string;
  name: string;
}

/** The picker's "nobody" choice; the Select has no empty value of its own. */
const NO_ONE = "none";

/**
 * An answer's threads: open ones in the order their words come, the form when it is open on this
 * answer, and the resolved folded under one line at the foot. A viewer reads them with no controls.
 */
export function CommentThreads({
  rfpId,
  requirementId,
  label,
  threads,
  canWrite,
  me,
  people = [],
  className,
}: {
  rfpId: string;
  requirementId: string;
  label: string;
  threads: ThreadView[];
  canWrite: boolean;
  /** The reader's name, for what they just wrote while it is held. */
  me: string;
  /** Who "For" offers: everyone on People. */
  people?: CommentPerson[];
  className?: string;
}) {
  const draft = useCommentDraft();
  const held = useHeldKeys();
  const [pending, setPending] = useState<Pending[]>([]);
  const [showResolved, setShowResolved] = useState(false);
  // Undo gives the form back with its words, on the same words of the answer.
  const [restored, setRestored] = useState<{ body: string; forId: string }>({ body: "", forId: NO_ONE });
  useRestore<{ draft: CommentDraft; body: string; forId: string }>(newKey(requirementId), (d) => {
    setRestored({ body: d.body, forId: d.forId });
    openCommentForm(d.draft);
  });
  const drafting = draft?.requirementId === requirementId ? draft : null;

  // A thread whose resolve or reopen is held reads as it will be; a withdrawn one goes at once.
  const flipped = (t: ThreadView) => held.includes(stateKey(t.thread_id));
  const gone = (t: ThreadView) => t.comments.length === 1 && held.includes(withdrawKey(t.comments[0].comment_id));
  const live = threads.filter((t) => !gone(t));
  const open = live.filter((t) => !t.resolved !== flipped(t));
  const resolved = live.filter((t) => !!t.resolved !== flipped(t));
  const waiting = pending.filter((p) => held.includes(p.key));

  if (!open.length && !resolved.length && !waiting.length && !drafting) return null;
  return (
    <div role="group" aria-label={`Comments on ${label}`} className={cn("flex flex-col gap-2", className)}>
      {open.map((t) => (
        <Thread key={t.thread_id} rfpId={rfpId} label={label} t={t} canWrite={canWrite} me={me} resolvedNow={false} />
      ))}
      {waiting.map((p) => (
        <div key={p.key} className="flex flex-col gap-1 rounded-sm border border-border bg-surface p-2 text-meta">
          <span className="text-secondary-text">
            <span className="font-semibold text-foreground">{me}</span> · now{p.forName ? ` · for ${p.forName}` : ""}
          </span>
          {p.quote && <span className="line-clamp-2 text-tertiary">On “{p.quote}”</span>}
          <p className="text-table whitespace-pre-line text-pretty">{p.body}</p>
        </div>
      ))}
      {drafting && canWrite && (
        <Composer
          rfpId={rfpId}
          label={label}
          draft={drafting}
          initial={restored}
          people={people}
          onHeld={(p) => {
            setRestored({ body: "", forId: NO_ONE });
            setPending([p]);
          }}
          heldKey={newKey(requirementId)}
        />
      )}
      {resolved.length > 0 && (
        <>
          <button type="button" aria-expanded={showResolved} onClick={() => setShowResolved((s) => !s)} className={cn(LINK_ALONE, "self-start text-meta")}>
            {showResolved ? "Hide resolved" : `${count(resolved.length, "resolved comment")}`}
          </button>
          {showResolved && resolved.map((t) => <Thread key={t.thread_id} rfpId={rfpId} label={label} t={t} canWrite={canWrite} me={me} resolvedNow />)}
        </>
      )}
    </div>
  );
}

/** "Comment" on the question line: a thread on the whole answer. Hidden when the form is already open on it. */
export function CommentOnAnswer({ requirementId, responseItemId }: { requirementId: string; responseItemId: string | null }) {
  const draft = useCommentDraft();
  if (draft?.requirementId === requirementId) return null;
  return (
    <button type="button" onClick={() => openCommentForm({ requirementId, responseItemId, quote: "" })} className={LINK_ALONE}>
      Comment
    </button>
  );
}

function Composer({
  rfpId,
  label,
  draft,
  initial,
  people,
  onHeld,
  heldKey,
}: {
  rfpId: string;
  label: string;
  draft: CommentDraft;
  initial: { body: string; forId: string };
  people: CommentPerson[];
  onHeld: (p: Pending) => void;
  heldKey: string;
}) {
  const { hold } = useUndo();
  const router = useRouter();
  const [body, setBody] = useState(initial.body);
  const [forId, setForId] = useState(initial.forId);
  const box = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  // The box takes focus when the form opens, so the person writes straight away.
  useEffect(() => box.current?.focus(), [draft]);
  const missing = body.trim() ? (body.length > COMMENT_MAX ? `Keep it under ${COMMENT_MAX.toLocaleString("en-US")} characters.` : null) : "Write the comment first.";
  const submit = () => {
    const words = body.trim();
    const key = heldKey;
    const person = people.find((p) => p.id === forId) ?? null;
    onHeld({ key, quote: draft.quote, body: words, forName: person?.name ?? null });
    closeCommentForm();
    setBody("");
    setForId(NO_ONE);
    hold({
      key,
      message: person ? `Commented on ${label} for ${person.name}` : `Commented on ${label}`,
      data: { draft, body: words, forId: person?.id ?? NO_ONE },
      commit: async () => {
        const r = await addCommentAction(rfpId, draft.requirementId, draft.responseItemId, draft.quote || null, words, person?.id ?? null);
        if (r.ok) router.refresh();
        return { ok: r.ok, message: r.message };
      },
    });
  };
  return (
    <form
      aria-label={`Comment on ${label}`}
      className="flex flex-col gap-1.5 rounded-sm border border-activity bg-surface p-2 text-meta shadow-[inset_2px_0_0_var(--activity)]"
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing) submit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") closeCommentForm();
      }}
    >
      <label htmlFor={id} className="line-clamp-2 text-tertiary">
        {draft.quote ? `On “${draft.quote}”` : `On the whole of ${label}`}
      </label>
      <Textarea ref={box} id={id} rows={3} value={body} onChange={(e) => setBody(e.target.value)} className="min-h-16 text-table" />
      {people.length > 0 && (
        <div className="flex items-center gap-2">
          <label htmlFor={`${id}-for`} className="shrink-0 text-secondary-text">
            For <Optional />
          </label>
          <ChoiceSelect
            id={`${id}-for`}
            value={forId}
            onValueChange={setForId}
            className="h-8 min-w-0 text-meta"
            options={[{ value: NO_ONE, label: "No one in particular" }, ...people.map((p) => ({ value: p.id, label: p.name }))]}
          />
        </div>
      )}
      <p className="text-tertiary">Experts can see open comments on their review link.</p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => closeCommentForm()}>
          Cancel
        </Button>
        <SubmitButton missing={missing} primary={false} variant="outline" className="h-8 px-3 text-meta" hintClassName="order-first">
          Add comment
        </SubmitButton>
      </div>
    </form>
  );
}

function Thread({ rfpId, label, t, canWrite, me, resolvedNow }: { rfpId: string; label: string; t: ThreadView; canWrite: boolean; me: string; resolvedNow: boolean }) {
  const { hold } = useUndo();
  const router = useRouter();
  const selected = useSelectedThread() === t.thread_id;
  const held = useHeldKeys();
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState("");
  const [heldReply, setHeldReply] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const root = t.comments[0];
  const replyHeld = heldReply !== null && held.includes(replyKey(t.thread_id));
  const withdrawn = (id: string) => held.includes(withdrawKey(id));

  const settle = (act: "resolve" | "reopen") =>
    hold({
      key: stateKey(t.thread_id),
      message: act === "resolve" ? `Resolved the comment on ${label}` : `Opened the comment on ${label} again`,
      commit: async () => {
        const r = await (act === "resolve" ? resolveCommentAction : reopenCommentAction)(rfpId, t.thread_id);
        if (r.ok) router.refresh();
        return { ok: r.ok, message: r.message };
      },
    });

  const sendReply = () => {
    const words = reply.trim();
    setHeldReply(words);
    setReplying(false);
    setReply("");
    hold({
      key: replyKey(t.thread_id),
      message: `Replied on ${label}`,
      data: words,
      commit: async () => {
        const r = await replyCommentAction(rfpId, t.thread_id, words);
        if (r.ok) router.refresh();
        return { ok: r.ok, message: r.message };
      },
    });
  };
  useRestore<string>(replyKey(t.thread_id), (words) => {
    setReply(words);
    setReplying(true);
  });

  const withdraw = (commentId: string) =>
    hold({
      key: withdrawKey(commentId),
      message: "Withdrew your comment",
      commit: async () => {
        const r = await withdrawCommentAction(rfpId, commentId);
        if (r.ok) router.refresh();
        return { ok: r.ok, message: r.message };
      },
    });

  const missing = reply.trim() ? null : "Write the reply first.";
  const shown = t.comments.filter((c) => !withdrawn(c.comment_id));
  const settled = !!t.resolved !== held.includes(stateKey(t.thread_id));

  return (
    <div
      data-thread={t.thread_id}
      onClick={(e) => {
        // A press on the thread lights its words; its own buttons and fields do their own thing.
        if ((e.target as HTMLElement).closest("button, a, textarea, input, [role=menu]")) return;
        selectThread(t.thread_id);
      }}
      className={cn(
        "flex flex-col gap-1.5 rounded-sm border bg-surface p-2 text-meta",
        selected ? "border-activity shadow-[inset_2px_0_0_var(--activity)]" : "border-border",
        resolvedNow && "text-tertiary",
      )}
    >
      {t.quote ? (
        <button type="button" onClick={() => selectThread(t.thread_id)} aria-pressed={selected} className="line-clamp-2 text-left text-tertiary hover:text-secondary-text focus-visible:focus-ring">
          {t.was ?? `On “${t.quote}”`}
        </button>
      ) : null}
      {shown.map((c, i) => (
        <div key={c.comment_id} className={cn("flex flex-col gap-0.5", i > 0 && "ml-2.5 border-l border-border pl-2")}>
          <span className="text-secondary-text">
            <span className="font-semibold text-foreground">{c.author}</span> · {c.via === "word" ? `from a Word file, ${c.when}` : c.via === "review_link" ? `from a review link, ${c.when}` : c.via === "ask" ? `via Ask, ${c.when}` : c.when}
            {i === 0 && t.for_me ? (
              <>
                {" · "}
                <span className="inline-flex items-center gap-1 text-foreground">
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-activity" />
                  for you
                </span>
              </>
            ) : i === 0 && t.for_name ? (
              ` · for ${t.for_name}`
            ) : (
              ""
            )}
            {c.edited ? " · edited" : ""}
          </span>
          {editing !== null && editing === c.comment_id ? (
            <EditForm rfpId={rfpId} commentId={c.comment_id} body={c.body} onDone={() => setEditing(null)} />
          ) : c.outside ? (
            <OutsideWords from={c.via === "word" ? "the Word file's" : "the reviewer's"}>{c.body}</OutsideWords>
          ) : (
            <p className="text-table whitespace-pre-line text-pretty text-foreground">{c.body}</p>
          )}
          {canWrite && c.mine && editing !== c.comment_id && (
            <span className="flex gap-3">
              <button type="button" onClick={() => setEditing(c.comment_id)} className={cn(LINK_ALONE, "text-meta")}>
                Edit
              </button>
              {c.withdrawable && !replyHeld && (
                <button type="button" onClick={() => withdraw(c.comment_id)} className={cn(LINK_ALONE, "text-meta")}>
                  Withdraw
                </button>
              )}
            </span>
          )}
        </div>
      ))}
      {replyHeld && (
        <div className="ml-2.5 flex flex-col gap-0.5 border-l border-border pl-2">
          <span className="text-secondary-text">
            <span className="font-semibold text-foreground">{me}</span> · now
          </span>
          <p className="text-table whitespace-pre-line text-pretty text-foreground">{heldReply}</p>
        </div>
      )}
      {t.resolved && settled && (
        <span className="text-tertiary">{t.resolved.note ?? `Resolved by ${t.resolved.by}, ${t.resolved.when}`}</span>
      )}
      {canWrite && replying && (
        <form
          aria-label={`Reply to ${root.author}`}
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!missing) sendReply();
          }}
        >
          <Textarea aria-label="Reply" autoFocus rows={2} value={reply} onChange={(e) => setReply(e.target.value)} className="min-h-14 text-table" />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReplying(false)}>
              Cancel
            </Button>
            <SubmitButton missing={missing} primary={false} variant="outline" className="h-8 px-3 text-meta" hintClassName="order-first">
              Reply
            </SubmitButton>
          </div>
        </form>
      )}
      {canWrite && !replying && (
        <span className="flex flex-wrap gap-3">
          {!replyHeld && (
            <button type="button" onClick={() => setReplying(true)} className={cn(LINK_ALONE, "text-meta")}>
              Reply
            </button>
          )}
          <button type="button" onClick={() => settle(settled ? "reopen" : "resolve")} className={cn(LINK_ALONE, "text-meta")}>
            {settled ? "Reopen" : "Resolve"}
          </button>
        </span>
      )}
    </div>
  );
}

function EditForm({ rfpId, commentId, body, onDone }: { rfpId: string; commentId: string; body: string; onDone: () => void }) {
  const router = useRouter();
  const [words, setWords] = useState(body);
  const [pending, start] = useTransition();
  const missing = !words.trim() ? "Write the comment first." : words.trim() === body ? "Change the words first." : null;
  return (
    <form
      aria-label="Change your comment"
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (missing) return;
        start(async () => {
          const r = await editCommentAction(rfpId, commentId, words);
          if (!r.ok) return void toast.error(r.message);
          toast(r.message);
          onDone();
          router.refresh();
        });
      }}
    >
      <Textarea aria-label="Comment" autoFocus rows={3} value={words} onChange={(e) => setWords(e.target.value)} className="min-h-16 text-table" />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <SubmitButton missing={missing} pending={pending} primary={false} variant="outline" className="h-8 px-3 text-meta" hintClassName="order-first">
          Save
        </SubmitButton>
      </div>
    </form>
  );
}
