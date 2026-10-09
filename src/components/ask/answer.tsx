"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { Fragment, memo, useMemo } from "react";
import { CitePill } from "@/components/evidence/cite-pill";
import { useShowEvidence } from "@/components/shell/right-dock";
import { NOT_AVAILABLE, parseAnswer, type Block, type Inline } from "@/lib/ask/markdown";
import type { Source } from "@/lib/ask/sources";
import { cn } from "@/lib/utils";
import { land, landAfter, rowOf } from "./land";

/**
 * WO-ask step 1 items 5 and 8, audit B4. Ask's answer as the panel draws it: plain React from
 * parsed markdown (never HTML), links only to the app's own pages, and a numbered pill for each
 * source it cites, the page's own citation pill. A source keeps its number wherever the turn cites
 * it again. Its words come from the records, read for the person reading, never from the model's;
 * a source the citation check didn't keep reads "Not available to you". While the turn streams the
 * pills hold their places and numbers, and press nothing until the turn is read back.
 *
 * A press, and only a press, moves anything, and Ask stays open: a source with words to show opens
 * in Evidence (brought to the front even when it already shows that source, review finding 1); a
 * source whose row is on this page lights there; any other goes to its page and its row lights there.
 */

/** An app path with Ask kept open on it, so following a link never closes the conversation. */
export function keepAsk(href: string, ask: string | null): string {
  const url = new URL(href, "http://app.local");
  if (ask) url.searchParams.set("ask", ask);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** What an answer's pills read: the turn's sources, the ids its check kept (none yet while it streams), and each source's number. */
export interface Cites {
  sources: Record<string, Source>;
  /** Null while the turn streams: no id is checked yet. */
  cited: ReadonlySet<string> | null;
  numbers: ReadonlyMap<string, number>;
}

/** A source a press can open: words to show in Evidence, a row to light, or a page to go to. */
export const opensSomewhere = (source: Exclude<Source, { kind: "missing" }>) => !!(source.ev || source.href || source.row);

/**
 * What pressing a source does, the one way for every place that names one (a pill, R7's sources
 * footer): Evidence for words to show, the row lit when it is on this page, else its page and the
 * row lit there. Called only from a press (the no-navigation guard holds every caller to it).
 */
export function useOpenSource(): (source: Exclude<Source, { kind: "missing" }>) => void {
  const [ask] = useQueryState("ask");
  const [, setEv] = useQueryState("ev");
  const showEvidence = useShowEvidence();
  const router = useRouter();
  return (source) => {
    if (source.ev) {
      if (showEvidence) showEvidence(source.ev);
      else void setEv(source.ev);
      if (source.row && rowOf(source.row)) land(source.row);
    } else if (source.row && rowOf(source.row)) land(source.row);
    else if (source.href) {
      if (source.row) landAfter(source.href, source.row);
      router.push(keepAsk(source.href, ask));
    }
  };
}

function Cite({ id, cites }: { id: string; cites: Cites }) {
  const [ev] = useQueryState("ev");
  const open = useOpenSource();
  const n = cites.numbers.get(id) ?? 0;
  const name = `Source ${n}`;
  // Streaming, or read back but its words not here yet: the pill holds its place.
  const source = cites.cited?.has(id) ? cites.sources[id] : undefined;
  if (!cites.cited || (cites.cited.has(id) && !source))
    return (
      <CitePill label={name} inert>
        {n}
      </CitePill>
    );
  if (!source || source.kind === "missing")
    return (
      <CitePill label={`${name}. ${NOT_AVAILABLE}`} tip={{ title: NOT_AVAILABLE }} align="start" muted>
        {n}
      </CitePill>
    );
  const opens = source.ev ? "Opens in the evidence panel" : source.href ? `Opens on ${source.on ?? source.label}` : null;
  return (
    <CitePill
      label={[`${name}. ${source.label}`, source.detail, opens].filter(Boolean).join(". ")}
      tip={{ title: source.label, detail: source.detail, quote: source.quote }}
      align="start"
      pressed={!!source.ev && ev === source.ev}
      onPress={opensSomewhere(source) ? () => open(source) : undefined}
    >
      {n}
    </CitePill>
  );
}

/** Where live text breaks into sentences: after a stop, a question or exclamation mark or a colon and its space, and after a line break. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.?!:]\s+|\n)(?=\S)/).filter(Boolean);
}

/**
 * Live text a sentence to a span (review finding 5). Only a new span mounts, so each sentence
 * settles in place once and the ones before it stay still.
 */
function Sentences({ text }: { text: string }) {
  return sentences(text).map((s, i) => <Cascade key={i} sentence={s} />);
}

/** DESIGN.md Motion: Ask's word cascade, 12 ms apart, capped at 240 ms. */
const WORD_MS = 12;
const CASCADE_MS = 240;

/**
 * R6: a sentence that just settled in Ask takes the word cascade in place of the blur: its words fade
 * in one after another, as opacity on text already laid out, so nothing reflows. Under reduced
 * motion the sentence fades in as one (DESIGN.md "Streamed text settles by the sentence").
 */
function Cascade({ sentence }: { sentence: string }) {
  let word = 0;
  return (
    <span className="motion-reduce:animate-fade">
      {sentence.split(/(\s+)/).map((piece, i) =>
        !piece || /^\s+$/.test(piece) ? (
          piece
        ) : (
          <span key={i} className="animate-word motion-reduce:animate-none" style={{ animationDelay: `${Math.min(word++ * WORD_MS, CASCADE_MS)}ms` }}>
            {piece}
          </span>
        ),
      )}
    </span>
  );
}

function Pieces({ pieces, cites, settling }: { pieces: Inline[]; cites: Cites; settling: boolean }) {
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
                <Pieces pieces={p.c} cites={cites} settling={settling} />
              </strong>
            );
          case "em":
            return (
              <em key={i}>
                <Pieces pieces={p.c} cites={cites} settling={settling} />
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
                <Pieces pieces={p.c} cites={cites} settling={settling} />
              </Link>
            );
          case "cite":
            return (
              <Fragment key={i}>
                {p.ids.map((id, k) => (
                  <Cite key={`${id}-${k}`} id={id} cites={cites} />
                ))}
              </Fragment>
            );
        }
      })}
    </>
  );
}

function BlockView({ block, cites, settling }: { block: Block; cites: Cites; settling: boolean }) {
  switch (block.t) {
    case "p":
      return (
        <p className="text-pretty">
          <Pieces pieces={block.c} cites={cites} settling={settling} />
        </p>
      );
    case "h":
      return (
        <p className="font-semibold text-balance">
          <Pieces pieces={block.c} cites={cites} settling={settling} />
        </p>
      );
    case "ul":
    case "ol": {
      const List = block.t;
      return (
        <List className={cn("flex flex-col gap-1 pl-5", block.t === "ul" ? "list-disc" : "list-decimal")}>
          {block.items.map((item, i) => (
            <li key={i} className="pl-0.5 text-pretty">
              <Pieces pieces={item} cites={cites} settling={settling} />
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
 * One text part of an answer. Every marker draws as a pill from the first sentence (`"all"`), so
 * nothing reflows when the check comes back; `cites` says which ones it kept. `settling` while it
 * streams: each new sentence settles in. A part whose text hasn't changed is parsed once.
 */
export const AnswerText = memo(function AnswerText({ text, cites, settling = false }: { text: string; cites: Cites; settling?: boolean }) {
  const blocks = useMemo(() => parseAnswer(text, "all"), [text]);
  return (
    <div className="flex flex-col gap-2 text-body">
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} cites={cites} settling={settling} />
      ))}
    </div>
  );
});
