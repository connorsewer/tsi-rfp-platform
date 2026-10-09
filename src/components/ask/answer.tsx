"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { Fragment, memo, useMemo, useState } from "react";
import { useShowEvidence } from "@/components/shell/right-dock";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { parseAnswer, type Block, type Inline } from "@/lib/ask/markdown";
import type { Source } from "@/lib/ask/sources";
import { cn } from "@/lib/utils";

/**
 * WO-ask step 1 items 5 and 8. Ask's answer as the panel draws it: plain React from parsed
 * markdown (never HTML), links only to the app's own pages, and a chip for each run of
 * citations. The chip counts its sources; hovering it pages through them, read from the records
 * for the person reading. Clicking opens the first in Evidence, or its page, and Ask stays open.
 * Evidence comes to the front of the dock even when it already shows that source (review finding 1).
 */

/** An app path with Ask kept open on it, so following a link never closes the conversation. */
export function keepAsk(href: string, ask: string | null): string {
  const url = new URL(href, "http://app.local");
  if (ask) url.searchParams.set("ask", ask);
  return `${url.pathname}${url.search}${url.hash}`;
}

function Cite({ ids, sources }: { ids: string[]; sources: Record<string, Source> }) {
  const [ask] = useQueryState("ask");
  const [, setEv] = useQueryState("ev");
  const showEvidence = useShowEvidence();
  const router = useRouter();
  const [at, setAt] = useState(0);
  // The card opens on hover only: a click opens the source, and the chip may go behind Evidence, so the card never hangs from a hidden chip.
  const [open, setOpen] = useState(false);
  const all = ids.map((id) => sources[id] ?? null);
  const known = all.filter((s): s is Source => !!s);
  const source = known[Math.min(at, known.length - 1)];
  const go = (s: Source | undefined) => {
    if (!s || s.kind === "missing") return;
    setOpen(false);
    if ("ev" in s && s.ev) {
      if (showEvidence) showEvidence(s.ev);
      else void setEv(s.ev);
    } else if ("href" in s && s.href) router.push(keepAsk(s.href, ask));
  };
  const chip = (
    <button
      type="button"
      onClick={() => go(known[0])}
      aria-label={ids.length === 1 ? "1 source" : `${ids.length} sources`}
      className="relative mx-px inline-flex h-5 min-w-5 -translate-y-px items-center justify-center rounded-xs border border-border-strong bg-surface px-1 align-middle font-sans text-label-xs leading-none text-muted-foreground tabular-nums hover:border-link hover:text-link focus-visible:focus-ring active:scale-[0.97]"
    >
      {ids.length}
    </button>
  );
  // Until the turn is read back, a chip has nothing to show yet.
  if (!source) return chip;
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        const from = details.event?.target;
        setOpen(next && details.reason !== "trigger-press" && !(from instanceof Element && from.getClientRects().length === 0));
      }}
    >
      <PopoverTrigger openOnHover delay={150} render={chip} />
      <PopoverContent side="bottom" align="start" className="w-80 gap-2">
        <div className="flex items-baseline gap-2">
          <p className={cn("min-w-0 flex-1 truncate", source.kind === "missing" ? "text-tertiary" : "font-semibold")}>{source.label}</p>
          {known.length > 1 && (
            <div className="flex shrink-0 items-center gap-0.5 text-meta text-tertiary tabular-nums">
              <button type="button" aria-label="Previous source" disabled={at === 0} onClick={() => setAt((n) => Math.max(0, n - 1))} className="inline-grid size-5 place-items-center rounded-xs hover:bg-surface-hover focus-visible:focus-ring disabled:opacity-40">
                <ChevronLeft aria-hidden className="size-3.5" />
              </button>
              {Math.min(at, known.length - 1) + 1} of {known.length}
              <button
                type="button"
                aria-label="Next source"
                disabled={at >= known.length - 1}
                onClick={() => setAt((n) => Math.min(known.length - 1, n + 1))}
                className="inline-grid size-5 place-items-center rounded-xs hover:bg-surface-hover focus-visible:focus-ring disabled:opacity-40"
              >
                <ChevronRight aria-hidden className="size-3.5" />
              </button>
            </div>
          )}
        </div>
        {source.kind !== "missing" && (
          <>
            {source.detail && <p className="text-meta text-tertiary">{source.detail}</p>}
            {source.quote && <p className="border-l-2 border-border pl-2 font-reading text-table text-pretty">&ldquo;{source.quote}&rdquo;</p>}
            {(source.ev || source.href) && (
              <button type="button" onClick={() => go(source)} className="self-start text-meta text-link hover:underline focus-visible:focus-ring">
                {source.ev ? "Open in Evidence" : "Go to it"}
              </button>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Where live text breaks into sentences: after a stop, a question or exclamation mark or a colon and its space, and after a line break. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.?!:]\s+|\n)(?=\S)/).filter(Boolean);
}

/**
 * Live text a sentence to a span (review finding 5). Only a new span mounts, so each sentence
 * settles in place from a 3 px blur once (DESIGN.md's tsi-morph) and the ones before it stay
 * still. It plays under reduced motion too, which keeps fades and blur.
 */
function Sentences({ text }: { text: string }) {
  return sentences(text).map((s, i) => (
    <span key={i} className="animate-morph">
      {s}
    </span>
  ));
}

function Pieces({ pieces, sources, settling }: { pieces: Inline[]; sources: Record<string, Source>; settling: boolean }) {
  const [ask] = useQueryState("ask");
  return (
    <>
      {pieces.map((p, i) => {
        switch (p.t) {
          case "text":
            return settling ? <Sentences key={i} text={p.v} /> : <Fragment key={i}>{p.v}</Fragment>;
          case "strong":
            return (
              <strong key={i} className="font-semibold">
                <Pieces pieces={p.c} sources={sources} settling={settling} />
              </strong>
            );
          case "em":
            return (
              <em key={i}>
                <Pieces pieces={p.c} sources={sources} settling={settling} />
              </em>
            );
          case "code":
            return (
              <code key={i} className="rounded-xs bg-surface-subtle px-1 font-mono text-table">
                {p.v}
              </code>
            );
          case "link":
            return (
              <Link key={i} href={keepAsk(p.href, ask)} className="text-link underline-offset-2 hover:underline focus-visible:focus-ring">
                <Pieces pieces={p.c} sources={sources} settling={settling} />
              </Link>
            );
          case "cite":
            return <Cite key={i} ids={p.ids} sources={sources} />;
        }
      })}
    </>
  );
}

function BlockView({ block, sources, settling }: { block: Block; sources: Record<string, Source>; settling: boolean }) {
  switch (block.t) {
    case "p":
      return (
        <p className="text-pretty">
          <Pieces pieces={block.c} sources={sources} settling={settling} />
        </p>
      );
    case "h":
      return (
        <p className="font-semibold text-balance">
          <Pieces pieces={block.c} sources={sources} settling={settling} />
        </p>
      );
    case "ul":
    case "ol": {
      const List = block.t;
      return (
        <List className={cn("flex flex-col gap-1 pl-5", block.t === "ul" ? "list-disc" : "list-decimal")}>
          {block.items.map((item, i) => (
            <li key={i} className="pl-0.5 text-pretty">
              <Pieces pieces={item} sources={sources} settling={settling} />
            </li>
          ))}
        </List>
      );
    }
    case "pre":
      return <pre className="overflow-x-auto rounded-sm bg-surface-subtle p-2 font-mono text-table whitespace-pre">{block.v}</pre>;
  }
}

/**
 * One text part of an answer. `cited` holds the ids its citation check kept; a live part has none
 * yet, so its markers draw nothing until the saved turn replaces it. `settling` while it streams:
 * each new sentence settles in. A part whose text hasn't changed is neither parsed nor drawn again.
 */
export const AnswerText = memo(function AnswerText({ text, cited, sources, settling = false }: { text: string; cited: ReadonlySet<string>; sources: Record<string, Source>; settling?: boolean }) {
  const blocks = useMemo(() => parseAnswer(text, cited), [text, cited]);
  return (
    <div className="flex flex-col gap-2 text-body">
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} sources={sources} settling={settling} />
      ))}
    </div>
  );
});
