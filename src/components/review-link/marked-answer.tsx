import { Fragment, type ReactNode } from "react";
import { GovernanceChip, GovIconGlyph } from "@/components/tsi/governance-chip";
import { DEFAULT_ICON, type GovFamily } from "@/components/tsi/governance-map";
import { RichBlocks, RichInline, type Leaf } from "@/components/tsi/rich-text";
import { byRank, flagPhrase, mapCitationMarkers, markPhrases, stripMarkers, type MarkTone } from "@/components/write/citations";
import { expertDetail } from "@/lib/governance/expert-text";
import { cn } from "@/lib/utils";
import { SourcePill, type PillSource } from "./source-pill";

export interface AnswerFlag {
  kind: string;
  verdict: string;
  claim_text: string;
  detail: string;
}

/** The flags an expert is shown: blocked and contradicted claims, and unverified ones the checks did read. */
const SHOWN: Record<string, GovFamily> = { blocked: "blocked", red: "contradicts", amber: "unverified" };
const WORD: Partial<Record<GovFamily, string>> = { blocked: "Blocked", contradicts: "Contradicts", unverified: "Unverified" };
const TONE: Partial<Record<GovFamily, MarkTone>> = { blocked: "blocked", contradicts: "contradicts", unverified: "unbacked" };
const FAMILY: Record<MarkTone, GovFamily> = { blocked: "blocked", contradicts: "contradicts", unbacked: "unverified", comment: "neutral", blank: "unverified" };
// The words a flag is about, in its family: blocked is the filled slab, contradicts red, unverified amber (DESIGN.md rule 1).
const MARK: Record<MarkTone, string> = {
  blocked: "rounded-[2px] bg-gov-blocked px-0.5 text-on-gov-blocked box-decoration-clone",
  contradicts: "bg-gov-contradicts-bg text-inherit underline decoration-gov-contradicts decoration-wavy decoration-1 underline-offset-4",
  unbacked: "bg-transparent text-inherit underline decoration-gov-unverified decoration-dashed decoration-[1.5px] underline-offset-4",
  comment: "bg-transparent text-inherit",
  blank: "rounded-[2px] bg-gov-unverified-bg px-0.5 text-inherit",
};
const ICON_CLASS: Partial<Record<GovFamily, string>> = { blocked: "text-on-gov-blocked", contradicts: "text-gov-contradicts", unverified: "text-gov-unverified" };

// Unverified is about a sentence the answer says: no source backs it, or a commitment nothing supports. A source's
// own standing (trust_status) is its chip in the source list, never a mark on the answer.
const UNVERIFIED_KINDS = new Set(["citation_check", "promise_expansion"]);

/** Flags worth an expert's attention, worst first. A check that never read the sentence says nothing about it. */
export function shownFlags(flags: readonly AnswerFlag[]): Array<AnswerFlag & { family: GovFamily; phrase: string }> {
  const order: GovFamily[] = ["blocked", "contradicts", "unverified"];
  return flags
    .filter((f) => SHOWN[f.verdict] && (f.verdict !== "amber" || (UNVERIFIED_KINDS.has(f.kind) && !/^Not checked|changed or was removed|out of date/.test(f.detail))))
    // A marker often sits between the last word and the full stop, so an unverified sentence matches without it.
    .map((f) => ({ ...f, family: SHOWN[f.verdict], phrase: f.verdict === "amber" ? flagPhrase(f).replace(/[.!?]+$/, "") : flagPhrase(f) }))
    .filter((f) => f.phrase.length >= 3)
    .sort((a, b) => order.indexOf(a.family) - order.indexOf(b.family));
}

function FlagNote({ flag }: { flag: AnswerFlag & { family: GovFamily; phrase: string } }) {
  const detail = expertDetail(flag.detail);
  return (
    <li className="flex flex-col gap-1 text-table text-pretty sm:flex-row sm:items-baseline sm:gap-2">
      <GovernanceChip family={flag.family} label={WORD[flag.family]} icon={DEFAULT_ICON[flag.family]} className="self-start" />
      <span className="text-muted-foreground">
        {/* A detail that opens on the words it flags already quotes them, so the claim isn't said twice. */}
        {!/^["“]/.test(detail) && <span className="text-foreground">&ldquo;{flag.phrase}&rdquo; </span>}
        {detail}
      </span>
    </li>
  );
}

/**
 * The answer an expert checks (the expert page brief): each flag marks the exact words it is about,
 * with its reason in a note under that paragraph (Writer and Grammarly style), and each citation is a
 * superscript number on the claim that opens its source. A flag whose words aren't in the answer as
 * written keeps its note, after the answer.
 */
export function MarkedAnswer({ text, flags, sources }: { text: string; flags: readonly AnswerFlag[]; sources: ReadonlyArray<PillSource & { content_item_id: string }> }) {
  const shown = shownFlags(flags);
  const phrases = shown.map((f) => ({ phrase: f.phrase, tone: TONE[f.family]! }));
  const pills = new Map(sources.map((s) => [s.content_item_id, s]));
  const placed = new Set<number>();
  const notesFor = (words: string) => {
    const plain = stripMarkers(words).toLowerCase();
    return shown.flatMap((f, i) => (!placed.has(i) && plain.includes(f.phrase.trim().toLowerCase()) ? (placed.add(i), [f]) : []));
  };

  const leaf: Leaf = (words, key) =>
    mapCitationMarkers(words, sources).map((s, j) =>
      s.kind === "text" ? (
        <Fragment key={`${key}-${j}`}>
          {markPhrases(s.text, phrases).map((piece, k) => {
            if (!piece.mark) return <span key={k}>{piece.text}</span>;
            const family = FAMILY[piece.mark];
            return (
              <mark key={k} className={MARK[piece.mark]}>
                {piece.text}
                <GovIconGlyph icon={DEFAULT_ICON[family]} className={cn("ml-0.5 inline size-3 align-baseline", ICON_CLASS[family])} />
                <span className="sr-only"> ({WORD[family]})</span>
              </mark>
            );
          })}
        </Fragment>
      ) : (
        <Fragment key={`${key}-${j}`}>
          {(() => {
            const ranked = byRank(s.targets).flatMap((t) => {
              const source = t.rank !== null ? pills.get(t.content_item_id) : undefined;
              return source ? [source] : [];
            });
            return ranked.length ? <SourcePill sources={ranked} /> : <sup className="text-label-xs text-tertiary italic">source</sup>;
          })()}
        </Fragment>
      ),
    );

  const paragraph = (words: string, key: string): ReactNode => {
    const notes = notesFor(words);
    return (
      <div key={key} className="flex flex-col gap-2">
        <p className="whitespace-pre-wrap">
          <RichInline text={words} leaf={leaf} />
        </p>
        {notes.length > 0 && (
          <ul className="flex flex-col gap-1.5 border-l-2 border-border pl-3 font-sans">
            {notes.map((f, i) => (
              <FlagNote key={i} flag={f} />
            ))}
          </ul>
        )}
      </div>
    );
  };

  // Called, not mounted, so every paragraph has claimed its notes before the leftovers are listed.
  const blocks = RichBlocks({ text, leaf, paragraph, blockClassName: "" });
  return (
    <>
      {blocks}
      <Rest shown={shown} placed={placed} />
    </>
  );
}

/**
 * Notes for blocked and contradicted flags whose words weren't found in a paragraph (a paraphrase, a list
 * or a table), after the answer. An unverified sentence that isn't there any more says nothing.
 */
function Rest({ shown, placed }: { shown: ReturnType<typeof shownFlags>; placed: Set<number> }) {
  const rest = shown.filter((f, i) => !placed.has(i) && f.family !== "unverified");
  if (!rest.length) return null;
  return (
    <ul className="flex flex-col gap-1.5 border-l-2 border-border pl-3 font-sans">
      {rest.map((f, i) => (
        <FlagNote key={i} flag={f} />
      ))}
    </ul>
  );
}
