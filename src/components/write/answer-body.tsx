"use client";

import { useQueryState } from "nuqs";
import { useEffect, useId, useMemo, useRef } from "react";
import { plainDetail } from "@/components/tsi/governance-map";
import { RichBlocks, type Leaf } from "@/components/tsi/rich-text";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useKeys } from "@/components/shell/keymap";
import { byRank, citationOrder, citedIds, clipPieces, mapCitationMarkers, markPhrases, splitLastSentence, type CitationTarget, type MarkTone, type TextPiece } from "./citations";
import { citePassage } from "@/components/evidence/cited-passage";

export const itemRef = (contentItemId: string, responseItemId: string) => `item:${contentItemId}:${responseItemId}`;

/** A citation pill: the source's rank in the frozen set. Opens it in the evidence panel. */
export function CitationRef({ target, responseItemId, className, passage }: { target: CitationTarget; responseItemId: string; className?: string; passage?: string }) {
  const [ev, setEv] = useQueryState("ev");
  const tip = useId();
  const ref = itemRef(target.content_item_id, responseItemId);
  const active = ev === ref;
  const name = target.rank !== null ? `Source ${target.rank}` : "A source added after drafting";
  const quote = passage ? `“${passage.length > 220 ? `${passage.slice(0, 219).trimEnd()}…` : passage}”` : null;
  // Writer view W1: pointing at a citation also lights its source's row in Evidence, when that list is open.
  const light = (on: boolean) => {
    for (const row of document.querySelectorAll<HTMLElement>(`[data-source-row="${CSS.escape(target.content_item_id)}"][data-source-answer="${CSS.escape(responseItemId)}"]`)) {
      if (on) row.dataset.lit = "";
      else delete row.dataset.lit;
    }
  };
  const pill = (
    <button
      type="button"
      onClick={() => {
        // Gaps review small fix: the panel marks the passage this pill stands for.
        citePassage(target.content_item_id, passage);
        void setEv(ref);
      }}
      aria-label={`${name}. Open in the evidence panel`}
      aria-describedby={quote ? tip : undefined}
      aria-pressed={active}
      onPointerEnter={() => light(true)}
      onPointerLeave={() => light(false)}
      onFocus={() => light(true)}
      onBlur={() => light(false)}
      data-cite=""
      className={cn(
        "relative mx-px inline-flex h-5 min-w-5 -translate-y-px items-center justify-center rounded-xs border px-1 align-middle font-sans text-label-xs leading-none font-medium tabular-nums after:absolute after:-inset-1 after:content-['']",
        "border-border-strong bg-surface text-muted-foreground hover:border-link hover:text-link focus-visible:focus-ring",
        target.rank === null && "text-tertiary italic",
        active && "border-link bg-selection text-link",
        className,
      )}
    >
      {target.rank ?? "source"}
      {/* The passage stays the pill's description for screen readers; the tooltip is its visible twin. */}
      {quote && (
        <span id={tip} className="sr-only">
          {quote}
        </span>
      )}
    </button>
  );
  if (!quote) return pill;
  // Audit CS3-23: the shared tooltip closes on Esc or any key, and sits at popover elevation.
  return (
    <Tooltip>
      <TooltipTrigger render={pill} />
      <TooltipContent side="bottom" align="end" className="max-w-72 text-left text-meta leading-5 not-italic">
        {quote}
      </TooltipContent>
    </Tooltip>
  );
}

const MARK_CLASS: Record<MarkTone, string> = {
  contradicts: "underline decoration-gov-contradicts decoration-wavy decoration-1 underline-offset-4",
  blocked: "bg-gov-contradicts-bg shadow-[inset_0_-2px_0_var(--gov-blocked)]",
  unbacked: "underline decoration-gov-unverified decoration-dashed decoration-1 underline-offset-4",
};

export interface BodyProps {
  text: string;
  responseItemId: string;
  sourceSet: Array<{ content_item_id: string; rank: number }> | null;
  flagged: Array<{ phrase: string; tone: MarkTone; detail?: string }>;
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
export function AnswerBody({ text, responseItemId, sourceSet, flagged, passages, quiet = false }: BodyProps) {
  const [ev, setEv] = useQueryState("ev");
  const order = useMemo(() => citationOrder(mapCitationMarkers(text, sourceSet)), [text, sourceSet]);
  const opened = useRef<string | null>(null);

  // Evidence panel open by default on this page when it docks: the first cited source, once per answer.
  useEffect(() => {
    if (quiet || opened.current === responseItemId) return;
    opened.current = responseItemId;
    // Below 1280 px the panel overlays the page, so it waits for a citation click (design audit UI-03).
    if (!window.matchMedia("(min-width: 1280px)").matches) return;
    const first = order.find((t) => t.rank !== null) ?? order[0] ?? (citedIds(text)[0] ? { content_item_id: citedIds(text)[0] } : null);
    if (!ev || (ev.startsWith("item:") && !ev.endsWith(`:${responseItemId}`))) {
      if (!first) return;
      citePassage(first.content_item_id, passages?.[first.content_item_id]);
      void setEv(itemRef(first.content_item_id, responseItemId), { history: "replace" });
    }
  }, [quiet, responseItemId, order, text, ev, setEv, passages]);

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
      piece.mark ? (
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
              {/* Design audit RF-23: "Source 1, Source 3" to a screen reader, not "13". */}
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
    <div className="reading flex flex-col gap-4 text-reading text-pretty">
      <RichBlocks text={text} leaf={leaf} blockClassName="" />
    </div>
  );
}

/**
 * A flagged phrase and what the check found. Design audit CS-18: the detail was a
 * `title`, out of reach of keyboard, touch and screen readers. The mark takes focus
 * (a tap focuses it too), shows the detail beside it, and describes itself with it.
 */
function FlagMark({ tone, detail, children }: { tone: MarkTone; detail?: string; children: React.ReactNode }) {
  const id = useId();
  if (!detail) return <mark className={cn("bg-transparent text-inherit", MARK_CLASS[tone])}>{children}</mark>;
  // Audit CS3-23: the shared tooltip, with the detail kept as the mark's description for screen readers.
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <mark
            tabIndex={0}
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

/** Opens any evidence ref (a registry fact, a run) in the panel. */
export function EvButton({ ev: target, children, className }: { ev: string; children: React.ReactNode; className?: string }) {
  const [ev, setEv] = useQueryState("ev");
  return (
    <button
      type="button"
      onClick={() => void setEv(target)}
      aria-pressed={ev === target}
      className={cn("text-link underline decoration-link/40 underline-offset-2 hover:decoration-link focus-visible:focus-ring", className)}
    >
      {children}
    </button>
  );
}
