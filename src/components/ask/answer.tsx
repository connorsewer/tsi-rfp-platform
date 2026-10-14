"use client";

import { useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { createContext, Fragment, memo, useContext, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { CitePill } from "@/components/evidence/cite-pill";
import { useShowEvidence } from "@/components/shell/right-dock";
import { TextLink } from "@/components/tsi/text-link";
import { NOT_AVAILABLE, parseAnswer, type Block, type Inline } from "@/lib/ask/markdown";
import type { Source } from "@/lib/ask/sources";
import { cn } from "@/lib/utils";
import { CitationCard } from "./inline-citation";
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

type Shown = Exclude<Source, { kind: "missing" }>;

/** The ids among a claim's citation that draw as a source the person can see, each once, in order. */
function shownOf(group: readonly string[], cites: Cites): string[] {
  return [...new Set(group)].filter((id) => cites.cited?.has(id) && cites.sources[id] && cites.sources[id].kind !== "missing");
}

function Cite({ id, group, cites }: { id: string; group: readonly string[]; cites: Cites }) {
  const [ev] = useQueryState("ev");
  const open = useOpenSource();
  const claim = useContext(ClaimContext);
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
  // B4 touch: the card steps through the sources this claim cites, from this pill's; spoken, the pill says where it is among them (C1).
  const shown = shownOf(group, cites);
  const at = shown.indexOf(id);
  const place = shown.length > 1 ? `${name}, ${at + 1} of ${shown.length}` : name;
  return (
    <CitePill
      label={[`${place}. ${source.label}`, source.detail, opens].filter(Boolean).join(". ")}
      tip={{ title: source.label, detail: source.detail, quote: source.quote }}
      card={<CitationCard sources={shown.map((s) => cites.sources[s] as Shown)} start={at} />}
      align="start"
      pressed={!!source.ev && ev === source.ev}
      onPress={opensSomewhere(source) ? () => open(source) : undefined}
      onPoint={claim ? (on) => claim.current?.toggleAttribute("data-lit", on) : undefined}
    >
      {n}
    </CitePill>
  );
}

/** The claim a pill sits at the end of: its span, which pointing at or focusing the pill lights (C3). */
const ClaimContext = createContext<RefObject<HTMLSpanElement | null> | null>(null);

/** A run of an answer's words up to the citation that backs them, or words no citation backs. */
export interface Claim {
  pieces: Inline[];
  /** The ids the run's citation names; none for words between claims. */
  ids?: string[];
}

/** Where a claim may break: after a stop, a question or exclamation mark and its space, and after a line break. Not after a colon, which leads into the words it introduces. */
const CLAIM_BREAK = /(?<=[.?!]\s+|\n)(?=\S)/;
const ENDS_CLAIM = /(?:[.?!]\s+|\n)$/;
const blank = (pieces: readonly Inline[]) => pieces.every((p) => p.t === "text" && !p.v.trim());

/**
 * B4 touch: a block's words cut into the claims its citations back. A claim runs from the end of the
 * sentence before it, or the citation before it, up to its own citation; a citation right after a
 * sentence's stop backs that sentence (the manual's "Calls are kept. [[a]]"), and a citation with
 * nothing but space before it backs the same claim as the one before.
 */
export function claimsOf(pieces: readonly Inline[]): Claim[] {
  const out: Claim[] = [];
  let run: Inline[] = [];
  // Words no citation backs stay one run, however many sentences they hold.
  const close = () => {
    const last = out[out.length - 1];
    if (run.length && last && !last.ids) last.pieces.push(...run);
    else if (run.length) out.push({ pieces: run });
    run = [];
  };
  // A run that ended at a stop or a line break waits to see what follows: a pill joins it to its claim; anything else starts a new one.
  let pending = false;
  for (const p of pieces) {
    if (pending && p.t !== "cite") close();
    pending = false;
    if (p.t === "cite") {
      const last = out[out.length - 1];
      if (blank(run) && last?.ids) {
        last.pieces.push(...run, p);
        last.ids = [...last.ids, ...p.ids];
      } else out.push({ pieces: [...run, p], ids: p.ids });
      run = [];
    } else if (p.t === "text") {
      p.v.split(CLAIM_BREAK).filter(Boolean).forEach((s, i) => {
        if (i > 0) close();
        run.push({ t: "text", v: s });
      });
      pending = ENDS_CLAIM.test(p.v);
    } else run.push(p);
  }
  close();
  return out;
}

/** A claim's span: it lights while one of its pills is pointed at or focused, or a sources row naming one of its numbers is. */
function ClaimSpan({ numbers, children }: { numbers: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  return (
    <ClaimContext.Provider value={ref}>
      <span ref={ref} data-claim={numbers} className="rounded-xs box-decoration-clone transition-colors duration-(--dur-1) ease-out-ui data-lit:bg-selection">
        {children}
      </span>
    </ClaimContext.Provider>
  );
}

/** Light, or stop lighting, every claim in this turn that source `n` backs: a sources row pointed at or focused (R7, C3). */
export function lightCited(from: Element, n: number, on: boolean) {
  for (const el of from.closest("article")?.querySelectorAll(`[data-claim~="${n}"]`) ?? []) el.toggleAttribute("data-lit", on);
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
              <TextLink inline key={i} href={keepAsk(p.href, ask)}>
                <Pieces pieces={p.c} cites={cites} settling={settling} />
              </TextLink>
            );
          case "cite":
            return (
              <Fragment key={i}>
                {p.ids.map((id, k) => (
                  <Cite key={`${id}-${k}`} id={id} group={p.ids} cites={cites} />
                ))}
              </Fragment>
            );
        }
      })}
    </>
  );
}

/** A block's words: while they stream, as they settle; once settled, cut into the claims their pills light. */
function Words({ pieces, cites, settling }: { pieces: Inline[]; cites: Cites; settling: boolean }) {
  const claims = useMemo(() => (settling ? null : claimsOf(pieces)), [pieces, settling]);
  if (!claims) return <Pieces pieces={pieces} cites={cites} settling />;
  return claims.map((c, i) =>
    c.ids ? (
      <ClaimSpan key={i} numbers={c.ids.map((id) => cites.numbers.get(id) ?? 0).join(" ")}>
        <Pieces pieces={c.pieces} cites={cites} settling={false} />
      </ClaimSpan>
    ) : (
      <Pieces key={i} pieces={c.pieces} cites={cites} settling={false} />
    ),
  );
}

function BlockView({ block, cites, settling }: { block: Block; cites: Cites; settling: boolean }) {
  switch (block.t) {
    case "p":
      return (
        <p className="text-pretty">
          <Words pieces={block.c} cites={cites} settling={settling} />
        </p>
      );
    case "h":
      return (
        <p className="font-semibold text-balance">
          <Words pieces={block.c} cites={cites} settling={settling} />
        </p>
      );
    case "ul":
    case "ol": {
      const List = block.t;
      return (
        <List className={cn("flex flex-col gap-1 pl-5", block.t === "ul" ? "list-disc" : "list-decimal")}>
          {block.items.map((item, i) => (
            <li key={i} className="pl-0.5 text-pretty">
              <Words pieces={item} cites={cites} settling={settling} />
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
