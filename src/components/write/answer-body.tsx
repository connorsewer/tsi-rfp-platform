"use client";

import { useQueryState } from "nuqs";
import { usePaper } from "@/components/tsi/paper";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { plainDetail } from "@/components/tsi/governance-map";
import { RichBlocks, type Leaf } from "@/components/tsi/rich-text";
import type { EditorMark } from "@/components/tsi/rich-text-editor";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useKeys } from "@/components/shell/keymap";
import { byRank, citationOrder, citedIds, clipPieces, mapCitationMarkers, markPhrases, splitLastSentence, type CitationTarget, type MarkTone, type TextPiece } from "./citations";
import { CitePill } from "@/components/evidence/cite-pill";
import { citePassage } from "@/components/evidence/cited-passage";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { selectThread, useSelectedThread } from "@/components/write/comment-store";

export const itemRef = (contentItemId: string, responseItemId: string) => `item:${contentItemId}:${responseItemId}`;

/** A citation pill: the source's rank in the frozen set. Opens it in the evidence panel. */
export function CitationRef({ target, responseItemId, className, passage }: { target: CitationTarget; responseItemId: string; className?: string; passage?: string }) {
  const [ev, setEv] = useQueryState("ev");
  const ref = itemRef(target.content_item_id, responseItemId);
  const name = target.rank !== null ? `Source ${target.rank}` : "A source added after drafting";
  // Writer view W1: pointing at a citation also lights its source's row in Evidence, when that list is open.
  const light = (on: boolean) => {
    for (const row of document.querySelectorAll<HTMLElement>(`[data-source-row="${CSS.escape(target.content_item_id)}"][data-source-answer="${CSS.escape(responseItemId)}"]`)) {
      if (on) row.dataset.lit = "";
      else delete row.dataset.lit;
    }
  };
  // The pill's look is shared with Ask's citations (CitePill).
  return (
    <CitePill
      label={`${name}. Open in the evidence panel`}
      tip={passage ? { quote: passage.length > 220 ? `${passage.slice(0, 219).trimEnd()}…` : passage } : null}
      pressed={ev === ref}
      muted={target.rank === null}
      onPress={() => {
        // The panel marks the passage this pill stands for.
        citePassage(target.content_item_id, passage);
        void setEv(ref);
      }}
      onPoint={light}
      className={className}
    >
      {target.rank ?? "source"}
    </CitePill>
  );
}

const MARK_CLASS: Record<MarkTone, string> = {
  contradicts: "underline decoration-gov-contradicts decoration-wavy decoration-1 underline-offset-4",
  blocked: "bg-gov-contradicts-bg shadow-[inset_0_-2px_0_var(--gov-blocked)]",
  unbacked: "underline decoration-gov-unverified decoration-dashed decoration-1 underline-offset-4",
  comment: "underline decoration-tertiary decoration-dotted decoration-[1.5px] underline-offset-4",
  blank: "rounded-[2px] bg-gov-unverified-bg px-0.5 shadow-[inset_0_-1.5px_0_var(--gov-unverified)]",
};

/** The body's check marks for the editor, so the words keep them while they are edited. */
export function editorMarks(flagged: ReadonlyArray<{ phrase: string; tone: MarkTone; detail?: string }> | undefined): EditorMark[] {
  return (flagged ?? []).map((f) => ({ phrase: f.phrase, className: MARK_CLASS[f.tone], reason: f.detail ? plainDetail(f.detail) : undefined }));
}

export interface BodyProps {
  text: string;
  responseItemId: string;
  sourceSet: Array<{ content_item_id: string; rank: number }> | null;
  flagged: Array<{ phrase: string; tone: MarkTone; detail?: string }>;
  /** D-204: the words open comment threads are on, each with its thread; pressing them lights the thread. */
  comments?: Array<{ phrase: string; thread: string }>;
  /** Per cited source, the passage backing the sentences that cite it (answerDetail). */
  passages?: Record<string, string>;
  /** One of many on the page (Draft › Document): no evidence opened on its own and no 1 to 9 keys. */
  quiet?: boolean;
}

/**
 * The answer as it will ship, in reading width. Markers become rank pills; flagged
 * phrases carry a mark when the claim appears verbatim. Opens the first cited source
 * in the evidence panel when nothing is open yet, and owns 1 to 9.
 */
export function AnswerBody({ text, responseItemId, sourceSet, flagged: checks, comments, passages, quiet = false }: BodyProps) {
  const paper = usePaper();
  const flagged = useMemo(() => [...checks, ...(comments ?? []).map((c) => ({ phrase: c.phrase, tone: "comment" as const, thread: c.thread }))], [checks, comments]);
  const [ev, setEv] = useQueryState("ev");
  const order = useMemo(() => citationOrder(mapCitationMarkers(text, sourceSet)), [text, sourceSet]);
  const opened = useRef<string | null>(null);

  // Evidence panel open by default on this page when it docks: the first cited source, once per answer.
  useEffect(() => {
    if (quiet || opened.current === responseItemId) return;
    opened.current = responseItemId;
    // Below 1280 px the panel overlays the page, so it waits for a citation click.
    if (!window.matchMedia("(min-width: 1280px)").matches) return;
    const first = order.find((t) => t.rank !== null) ?? order[0] ?? (citedIds(text)[0] ? { content_item_id: citedIds(text)[0] } : null);
    if (!ev || (ev.startsWith("item:") && !ev.endsWith(`:${responseItemId}`))) {
      if (!first) return;
      citePassage(first.content_item_id, passages?.[first.content_item_id]);
      void setEv(itemRef(first.content_item_id, responseItemId), { history: "replace" });
    }
  }, [quiet, responseItemId, order, text, ev, setEv, passages]);

  // A source already open on this answer (a reload, a shared link) gets its passage too, at any width.
  useEffect(() => {
    const m = ev?.match(/^item:(.+):([^:]+)$/);
    if (!m || m[2] !== responseItemId) return;
    citePassage(m[1], passages?.[m[1]]);
  }, [ev, responseItemId, passages]);

  // 1 to 9 open citation N. They shadow the stage digits while an answer is open, even past the last citation.
  useKeys(
    Array.from({ length: quiet ? 0 : 9 }, (_, i) => ({
      keys: String(i + 1),
      label: i === 0 ? "Open a citation (1 to 9)" : undefined,
      run: () => {
        const hit = order.find((o) => o.rank === i + 1) ?? order[i];
        if (!hit) return;
        citePassage(hit.content_item_id, passages?.[hit.content_item_id]);
        void setEv(itemRef(hit.content_item_id, responseItemId));
      },
    })),
    { group: "Draft › Answers" },
  );

  const render = (pieces: readonly TextPiece[], key: string) =>
    pieces.map((piece, k) =>
      piece.mark === "comment" && piece.thread ? (
        <CommentMark key={`${key}-${k}`} thread={piece.thread}>
          {piece.text}
        </CommentMark>
      ) : piece.mark ? (
        <FlagMark key={`${key}-${k}`} tone={piece.mark} detail={piece.detail}>
          {piece.text}
        </FlagMark>
      ) : (
        <span key={`${key}-${k}`}>{piece.text}</span>
      ),
    );
  const marked = (text: string, key: string) => render(markPhrases(text, flagged), key);

  // D-060: bold, italic and lists read as formatting; markers and flagged phrases inside each run of words.
  // The sentence right before a citation pairs with it, so pointing at the pill lights what it backs.
  // A run is marked whole, then cut at the sentence, so a flagged phrase across the cut still shows.
  const leaf: Leaf = (words, key) => {
    const segments = mapCitationMarkers(words, sourceSet);
    const cut = (j: number) => {
      const s = segments[j];
      if (s?.kind !== "text") return null;
      const [head] = splitLastSentence(s.text);
      return { pieces: markPhrases(s.text, flagged), at: head.length, length: s.text.length };
    };
    return segments.map((s, j) => {
      if (s.kind === "text") {
        if (segments[j + 1]?.kind !== "cite") return marked(s.text, `${key}-${j}`);
        const run = cut(j)!;
        return <span key={`${key}-${j}`}>{render(clipPieces(run.pieces, 0, run.at), `${key}-${j}-h`)}</span>;
      }
      const run = cut(j - 1);
      const backed = run ? clipPieces(run.pieces, run.at, run.length) : [];
      const pills = (
        <span className="whitespace-nowrap">
          {byRank(s.targets).map((t, n) => (
            <span key={t.content_item_id}>
              {/* "Source 1, Source 3" to a screen reader, not "13". */}
              {n > 0 && <span className="sr-only">, </span>}
              <CitationRef target={t} responseItemId={responseItemId} passage={passages?.[t.content_item_id]} />
            </span>
          ))}
        </span>
      );
      return (
        <span key={`${key}-${j}`} className="cite-pair">
          {backed.length > 0 && <span className="cite-backed">{render(backed, `${key}-${j}-t`)}</span>}
          {pills}
        </span>
      );
    });
  };

  return (
    // On the paper the body text takes the paper's size and line (globals.css .paper .reading), as Word prints and the editor draws it.
    <div className={cn("reading flex flex-col gap-4 text-pretty", !paper && "font-reading text-reading")}>
      <RichBlocks text={text} leaf={leaf} blockClassName="" />
    </div>
  );
}

/**
 * A flagged phrase and what the check found. The detail was a
 * `title`, out of reach of keyboard, touch and screen readers. The mark takes focus
 * (a tap focuses it too), shows the detail beside it, and describes itself with it. A tap opens the detail too, since a
 * touch screen has no hover.
 */
function FlagMark({ tone, detail, children }: { tone: MarkTone; detail?: string; children: React.ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!detail) return <mark className={cn("bg-transparent text-inherit", MARK_CLASS[tone])}>{children}</mark>;
  // The shared tooltip, with the detail kept as the mark's description for screen readers.
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        render={
          <mark
            tabIndex={0}
            onClick={() => setOpen((was) => !was)}
            aria-describedby={id}
            className={cn("rounded-[2px] bg-transparent text-inherit outline-none focus-visible:focus-ring", MARK_CLASS[tone])}
          >
            {children}
            <span id={id} className="sr-only">
              {plainDetail(detail)}
            </span>
          </mark>
        }
      />
      <TooltipContent side="bottom" align="start" className="text-meta leading-5">
        {plainDetail(detail)}
      </TooltipContent>
    </Tooltip>
  );
}

/** Words a comment is on: a quiet dotted underline, lit in the selection blue with its thread. */
function CommentMark({ thread, children }: { thread: string; children: React.ReactNode }) {
  const lit = useSelectedThread() === thread;
  return (
    <mark
      data-comment-thread={thread}
      onClick={() => selectThread(thread)}
      className={cn("cursor-pointer rounded-[2px] text-inherit", lit ? "bg-selection underline decoration-activity decoration-dotted decoration-[1.5px] underline-offset-4" : cn("bg-transparent", MARK_CLASS.comment))}
    >
      {children}
    </mark>
  );
}

/** Opens any evidence ref (a registry fact, a run) in the panel. */
export function EvButton({ ev: target, children, className }: { ev: string; children: React.ReactNode; className?: string }) {
  const [ev, setEv] = useQueryState("ev");
  return (
    <button
      type="button"
      onClick={() => void setEv(target)}
      aria-pressed={ev === target}
      className={cn(LINK_INLINE, className)}
    >
      {children}
    </button>
  );
}
