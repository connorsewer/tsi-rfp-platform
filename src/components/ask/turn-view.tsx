"use client";

import { Check, Copy, Download, Pencil, RotateCcw, ThumbsDown } from "lucide-react";
import Link from "@/components/ui/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useQueryState } from "nuqs";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useZone } from "@/components/shell/zone";
import type { CardView } from "@/lib/actions/cards";
import { blockOf, blockSays, type TableBlock } from "@/lib/ask/block-shape";
import { appHref, citesIn, parseAnswer } from "@/lib/ask/markdown";
import { MAX_RETRIES } from "@/lib/ask/retry";
import type { Source } from "@/lib/ask/sources";
import type { MySpend } from "@/lib/ask/spend";
import type { TurnFlag } from "@/lib/ask/flag-shape";
import type { TurnUndo } from "@/lib/ask/undo";
import { DOWNLOAD_TOOLS, wordCopyOf, type WordCopy } from "@/lib/ask/word-link";
import type { ChangeRow } from "@/lib/export/changes-view";
import { cn } from "@/lib/utils";
import { ActCard } from "./act-card";
import { Action, Actions, CopyAction } from "./actions";
import { BlockBoundary, BlockSays, TableBlockSkeleton, TableBlockView } from "./blocks/table-block";
import { AnswerText, keepAsk, type Cites } from "./answer";
import { cardSays, endingWords, needsYou } from "./announce";
import { FlagForm } from "./flag-turn";
import { answerText } from "./copy";
import { citedSources, Sources } from "./sources";
import { cardShown, land, landAfter, landMain, MOUNT_MS, titledSpot } from "./land";
import { leftIn, TurnChanges } from "./turn-changes";
import { KIND_WORD } from "./tray";
import { UndoTurn } from "./undo-turn";
import type { Decided, FlagResult, Part, Pressed, ShownTurn, Undid } from "./use-ask";
import { isAct, isTool, toolName, WorkLine, type ToolPart } from "./work-line";
import { attachedLine } from "./attach";
import { turnOffers } from "./turn-offers";

/** One turn: the person's message, Ask's work line, answer, cards, proposed words and ending. Replies are page text,
 * not bubbles. A finished turn keeps its object while another streams, so it doesn't render again. */

/** Whole sentences only; the one being written waits until it ends. */
export function settled(text: string): string {
  const cut = Math.max(text.lastIndexOf("\n"), ...[". ", "? ", "! ", ": "].map((end) => text.lastIndexOf(end) + 1));
  return cut > 0 ? text.slice(0, cut) : "";
}

interface Clarify {
  asked: string;
  choices: string[];
  skip: string;
}

export type Piece =
  | { kind: "text"; text: string; cited: Set<string> }
  | { kind: "clarify"; q: Clarify }
  | { kind: "card"; id: string; says: string; read: Array<{ href: string; page: string }> }
  | ({ kind: "download" } & WordCopy)
  | { kind: "block"; block: TableBlock; call?: string }
  | { kind: "block-says"; says: string }
  | { kind: "block-waiting" }
  | { kind: "refused"; says: string }
  | { kind: "open"; href: string; page: string; row: string | null; card: string | null; rfp: string | null };

/** The model reads the same sentence and says only what comes next, so it is never restated. `invalid_input` is the
 * model's to fix and stays in the work line. */
function refusedOf(p: ToolPart): string | null {
  const o = p.output as { ok?: unknown; code?: unknown; error?: unknown } | undefined;
  return p.state === "output-available" && o?.ok === false && o.code !== "invalid_input" && typeof o.error === "string" && o.error.trim() ? o.error : null;
}

/** Ask never moves the page itself. */
function openOf(p: ToolPart): { href: string; page: string; row: string | null; card: string | null; rfp: string | null } | null {
  const o = p.output as { ok?: unknown; path?: unknown; page?: unknown; row?: unknown; card?: unknown; rfp?: unknown } | undefined;
  const href = p.state === "output-available" && o?.ok && typeof o.path === "string" ? appHref(o.path) : null;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return href && typeof o?.page === "string" && o.page ? { href, page: o.page, row: text(o.row), card: text(o.card), rfp: text(o.rfp) } : null;
}

/** By first citation, so a source cited again keeps its number. */
function numbered(shown: readonly Piece[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const p of shown) if (p.kind === "text") for (const id of citesIn(parseAnswer(p.text, "all"))) if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
  return numbers;
}

function readOf(p: ToolPart): { href: string; page: string } | null {
  const o = p.output as { ok?: unknown; path?: unknown; page?: unknown } | undefined;
  const href = p.state === "output-available" && o?.ok && typeof o.path === "string" ? appHref(o.path) : null;
  return href && typeof o?.page === "string" && o.page ? { href, page: o.page } : null;
}

function cardOf(p: ToolPart): { id: string; says: string } | null {
  const id = (p.output as { card?: { id?: unknown } } | undefined)?.card?.id;
  const says = cardSays(p);
  return typeof id === "string" && says ? { id, says } : null;
}

/** A card draws after the text that follows its call (Ask's sentence introducing it), so it never reads before what it is. */
export function pieces(parts: Part[], live: boolean): Piece[] {
  const out: Piece[] = [];
  const read: Array<{ href: string; page: string }> = [];
  let cards: Piece[] = [];
  const push = (piece: Piece) => {
    out.push(piece);
    if (piece.kind !== "text" || !cards.length) return;
    out.push(...cards);
    cards = [];
  };
  parts.forEach((p, i) => {
    if (p.type === "text") {
      const next = parts[i + 1] as { type: string; data?: { ids?: string[] } } | undefined;
      const text = live && "state" in p && p.state === "streaming" ? settled(p.text) : p.text;
      if (text.trim()) push({ kind: "text", text, cited: new Set(next?.type === "data-cite" ? (next.data?.ids ?? []) : []) });
    } else if (isTool(p) && toolName(p as ToolPart) === "ask_clarify") {
      const o = (p as ToolPart).output as Partial<Clarify> & { ok?: boolean };
      if (o?.ok && o.asked && Array.isArray(o.choices)) push({ kind: "clarify", q: { asked: o.asked, choices: o.choices, skip: o.skip ?? "" } });
    } else if (isTool(p) && toolName(p as ToolPart) === "ask_show") {
      const t = p as ToolPart;
      if (t.state === "input-streaming" || t.state === "input-available") {
        if (live) push({ kind: "block-waiting" });
      } else if (t.output?.ok) {
        const block = blockOf(t.output);
        const says = blockSays(t.output);
        if (block) push({ kind: "block", block, call: t.toolCallId });
        else if (says) push({ kind: "block-says", says });
      }
    } else if (isTool(p) && DOWNLOAD_TOOLS.has(toolName(p as ToolPart))) {
      const link = wordCopyOf((p as ToolPart).output);
      if (link) push({ kind: "download", ...link });
    } else if (isTool(p) && toolName(p as ToolPart) === "page_open") {
      const open = openOf(p as ToolPart);
      if (open && !out.some((o) => o.kind === "open" && o.href === open.href && o.row === open.row && o.card === open.card)) push({ kind: "open", ...open });
    } else if (isTool(p) && toolName(p as ToolPart) === "page_read") {
      const page = readOf(p as ToolPart);
      if (page && !read.some((r) => r.href === page.href)) read.push(page);
    } else if (isTool(p) && isAct(p as ToolPart)) {
      const card = cardOf(p as ToolPart);
      const refused = refusedOf(p as ToolPart);
      if (card) cards.push({ kind: "card", ...card, read: [...read] });
      else if (refused) push({ kind: "refused", says: refused });
    }
  });
  out.push(...cards);
  return out;
}

/** A turn that needs the person ends on "Go to <page>", so an answer link to that same page is left out. */
export function shownPieces(turn: ShownTurn): Piece[] {
  const all = pieces(turn.parts, turn.live);
  const go = turn.status === "needs_you" ? needsYou(turn).href : null;
  return go ? all.filter((p) => !(p.kind === "open" && !p.row && !p.card && p.href === go)) : all;
}

/** Followed to the newest fresh card made in its place. */
export function currentCard(cards: Record<string, CardView>, id: string): CardView | undefined {
  let card = cards[id];
  const seen = new Set<string>();
  while (card?.replaced_by && cards[card.replaced_by] && !seen.has(card.id)) {
    seen.add(card.id);
    card = cards[card.replaced_by];
  }
  return card;
}

export interface TurnActions {
  send: (message: string) => void;
  retry: (turn: ShownTurn) => void;
  edit: (turn: ShownTurn) => void;
  again: (turn: ShownTurn) => void;
  say: (line: string) => void;
  press: (card_id: string, decision: "accepted" | "rejected" | "fresh", edits?: Record<string, unknown>) => Promise<Pressed>;
  decideChange: (input: { change_id: string; decision: "accepted" | "rejected"; edited_text?: string; seen_version?: number }) => Promise<Decided>;
  undo: (turn_id: string) => Promise<Undid>;
  flag: (turn_id: string, note: string | null | "remove") => Promise<FlagResult>;
  wide?: (block: TableBlock, turn: ShownTurn, opener: HTMLElement) => void;
}

export const TurnView = memo(function TurnView({
  turn,
  latest,
  idle,
  sources,
  spend,
  cards,
  changes,
  decideHere,
  readFrom,
  undo,
  flag,
  answered,
  actions,
  sharedBy,
}: {
  turn: ShownTurn;
  /** Only the last turn's question can be edited and only its buttons act. */
  latest: boolean;
  idle: boolean;
  sources: Record<string, Source>;
  spend: MySpend | null;
  cards: Record<string, CardView>;
  changes: ChangeRow[] | undefined;
  /** Otherwise they wait on Draft › Changes. */
  decideHere: boolean;
  readFrom: string | null;
  undo: TurnUndo | undefined;
  flag?: TurnFlag;
  answered: string | null;
  actions: TurnActions;
  /** D-190: nothing in it is the reader's to press. */
  sharedBy?: string | null;
}) {
  const zone = useZone();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- what shownPieces reads of the turn, so a finished turn keeps its pieces
  const shown = useMemo(() => shownPieces(turn), [turn.parts, turn.live, turn.status, turn.context]);
  const cites = useMemo(() => {
    const numbers = numbered(shown);
    return shown.map((p): Cites | null => (p.kind === "text" ? { sources, cited: turn.live ? null : p.cited, numbers } : null));
  }, [shown, sources, turn.live]);
  const used = useMemo(() => {
    if (turn.live) return [];
    const cited = new Set(shown.flatMap((p) => (p.kind === "text" ? [...p.cited] : [])));
    return citedSources(numbered(shown), cited, sources);
  }, [shown, sources, turn.live]);
  const left = useMemo(() => (turn.live ? [] : leftIn(turn.parts)), [turn.parts, turn.live]);
  const mine = !sharedBy;
  const can = mine && latest && idle;
  return (
    <article className="group/turn flex flex-col gap-2.5" aria-label="A question and its answer">
      <div className="flex flex-col gap-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1">
        {turn.context?.selection && <blockquote className="border-l-2 border-activity pl-2.5 font-reading text-table text-pretty text-muted-foreground italic">{turn.context.selection}</blockquote>}
        {/* A workflow run from "/" shows its name over the words it sent, so nothing it said is hidden. */}
        {turn.context?.workflow && <p className="text-meta text-tertiary">{turn.context.workflow}</p>}
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-body font-semibold text-pretty whitespace-pre-wrap">{turn.question}</p>
        </div>
        <PinnedLine turn={turn} />
        {turn.files?.length ? <p className="text-meta text-tertiary">{attachedLine(turn.files)}</p> : null}
        {turn.context?.question_ids?.length ? (
          <p className="text-meta text-tertiary">{turn.context.question_ids.length === 1 ? "About 1 question" : `About ${turn.context.question_ids.length} questions`}</p>
        ) : null}
      </div>

      <WorkLine turn={turn} />

      {shown.map((piece, i) =>
        piece.kind === "text" ? (
          <AnswerText key={i} text={piece.text} cites={cites[i]!} settling={turn.live} />
        ) : piece.kind === "card" ? (
          <ActCard key={piece.id} says={piece.says} card={currentCard(cards, piece.id)} read={piece.read} readFrom={readFrom} idle={idle} press={actions.press} />
        ) : piece.kind === "download" ? (
          <WordLink key={i} copy={piece} />
        ) : piece.kind === "block" ? (
          <BlockBoundary key={i} fallback={<BlockSays says={piece.block.says} opens={piece.block.opens} />}>
            <TableBlockView block={piece.block} say={actions.say} onWide={actions.wide && ((opener) => actions.wide?.(piece.block, turn, opener))} add={mine && !turn.live && piece.call ? { turn_id: turn.turn_id, call: piece.call } : undefined} />
          </BlockBoundary>
        ) : piece.kind === "block-says" ? (
          <BlockSays key={i} says={piece.says} />
        ) : piece.kind === "block-waiting" ? (
          <TableBlockSkeleton key={i} />
        ) : piece.kind === "refused" ? (
          <p key={i} className="text-meta text-pretty text-muted-foreground">
            {piece.says}
          </p>
        ) : piece.kind === "open" ? (
          <OpenLink key={i} href={piece.href} page={piece.page} row={piece.row} card={piece.card} rfp={piece.rfp} />
        ) : (
          <ClarifyView key={i} q={piece.q} latest={mine && latest} idle={idle} answered={answered} send={actions.send} />
        ),
      )}

      {used.length > 0 && <Sources list={used} />}

      {!turn.live && turn.status !== "running" && <TurnRow turn={turn} shown={shown} sources={sources} latest={latest} idle={idle} acted={!!undo || !!changes?.length} flag={flag} actions={actions} readOnly={!mine} />}

      {!turn.live && <TurnChanges rows={changes ?? NO_ROWS} left={left} decideHere={decideHere} decide={actions.decideChange} />}

      {sharedBy ? <SharedEnding turn={turn} by={sharedBy} /> : <Ending turn={turn} can={can} spend={spend} zone={zone} actions={actions} />}

      {!turn.live && turn.status !== "running" && <UndoTurn state={undo} idle={idle} undo={() => actions.undo(turn.turn_id)} />}
    </article>
  );
});

const NO_ROWS: ChangeRow[] = [];

/** A count while the saved copy is on its way. */
function PinnedLine({ turn }: { turn: ShownTurn }) {
  const sent = turn.context?.items?.length ?? 0;
  if (turn.pinned?.length) {
    const names = turn.pinned.map((p) => (p.label ? `${KIND_WORD[p.kind]} · ${p.label}` : `${KIND_WORD[p.kind]} · not found`));
    return <p className="text-meta text-tertiary">Added: {names.join(", ")}</p>;
  }
  return sent ? <p className="text-meta text-tertiary">{sent === 1 ? "With 1 added record" : `With ${sent} added records`}</p> : null;
}

/** On the latest turn the choices send words; on an earlier one they are its record, the one sent next marked taken. */
function ClarifyView({ q, latest, idle, answered, send }: { q: Clarify; latest: boolean; idle: boolean; answered: string | null; send: (message: string) => void }) {
  const skipSays = q.skip ? `Skip: ${q.skip}.` : null;
  if (!latest) {
    const rows = [...q.choices.map((c) => ({ words: c, sends: c })), ...(skipSays ? [{ words: `Skip: ${q.skip}`, sends: skipSays }] : [])];
    return (
      <div className="flex flex-col gap-1.5 rounded-md border border-dashed border-border-strong p-3">
        <p className="text-body text-pretty">{q.asked}</p>
        <ul className="flex flex-col gap-0.5 text-table text-muted-foreground">
          {rows.map((r) => {
            const taken = r.sends === answered;
            return (
              <li key={r.sends} className={cn("flex items-baseline gap-1.5", taken && "text-foreground")}>
                {taken ? <Check aria-hidden className="size-3.5 shrink-0 self-center" /> : <span aria-hidden className="size-3.5 shrink-0" />}
                <span className="text-pretty">
                  {taken && <span className="sr-only">Chosen: </span>}
                  {r.words}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border border-dashed border-border-strong p-3">
      <p className="text-body text-pretty">{q.asked}</p>
      <div className="flex flex-wrap gap-1.5">
        {q.choices.map((c) => (
          <Button key={c} variant="outline" size="sm" disabled={!idle} onClick={() => send(c)} className="h-auto min-h-7 py-1 text-left whitespace-normal">
            {c}
          </Button>
        ))}
      </div>
      {skipSays && (
        <Button variant="ghost" size="sm" disabled={!idle} onClick={() => send(skipSays)} className="h-auto min-h-7 self-start py-1 text-left whitespace-normal">
          Skip: {q.skip}
        </Button>
      )}
    </div>
  );
}

/** The quiet actions under a settled answer. An earlier turn's row shows on hover, focus or touch, and its buttons
 * stay in the tab order. */
function TurnRow({
  turn,
  shown,
  sources,
  latest,
  idle,
  acted,
  flag,
  actions,
  readOnly = false,
}: {
  turn: ShownTurn;
  shown: Piece[];
  sources: Record<string, Source>;
  latest: boolean;
  idle: boolean;
  /** Asking it again could do that twice. */
  acted: boolean;
  flag: TurnFlag | undefined;
  actions: TurnActions;
  readOnly?: boolean;
}) {
  const failed = turn.status === "failed";
  const copies = !failed && shown.some((p) => p.kind === "text" || p.kind === "clarify" || p.kind === "card" || p.kind === "block" || p.kind === "block-says");
  const { edits, again } = turnOffers({ status: turn.status, readOnly: !!readOnly, latest, idle, acted, card: shown.some((p) => p.kind === "card") });
  // A flag already made keeps the row showing, so it is never a hidden state.
  const wrong = !readOnly && (turn.status === "done" || turn.status === "stopped");
  const [asking, setAsking] = useState(false);
  const opener = useRef<HTMLDivElement>(null);
  if (!copies && !edits && !again && !wrong) return null;
  return (
    <>
    <Actions
      aria-label="This answer"
      ref={opener}
      className={cn(
        "-ml-1 -mt-1",
        !latest && "opacity-0 transition-opacity duration-(--dur-1) ease-out-ui group-hover/turn:opacity-100 group-focus-within/turn:opacity-100 [@media(hover:none)]:opacity-100",
        (flag || asking) && "opacity-100",
      )}
    >
      {copies && <CopyAction label="Copy the answer" icon={<Copy />} text={() => answerText(shown, sources)} say={actions.say} />}
      {edits && (
        <Action label="Edit your question" onClick={() => actions.edit(turn)}>
          <Pencil aria-hidden />
        </Action>
      )}
      {again && (
        <Action label="Ask again" onClick={() => actions.again(turn)}>
          <RotateCcw aria-hidden />
        </Action>
      )}
      {wrong && (
        <Action label={flag ? "Flagged as wrong. Change or take back" : "This was wrong"} aria-pressed={!!flag} aria-expanded={asking} onClick={() => setAsking((a) => !a)} className={cn(flag && "text-foreground")}>
          <ThumbsDown aria-hidden className={cn(flag && "fill-current")} />
        </Action>
      )}
    </Actions>
    {wrong && asking && (
      <FlagForm
        flag={flag}
        save={(note) => actions.flag(turn.turn_id, note)}
        remove={() => actions.flag(turn.turn_id, "remove")}
        say={actions.say}
        close={() => {
          setAsking(false);
          opener.current?.querySelector<HTMLElement>("[aria-pressed]")?.focus();
        }}
      />
    )}
    </>
  );
}

function Note({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-2.5 text-table text-muted-foreground [div:first-child+&]:border-t-0 [div:first-child+&]:pt-0">
      <div className="text-pretty">{children}</div>
      {action && <div className="flex flex-wrap gap-1.5">{action}</div>}
    </div>
  );
}

/** A turn waiting on its owner says who; any other ending says what happened, with nothing to press. */
function SharedEnding({ turn, by }: { turn: ShownTurn; by: string }) {
  const waits = turn.waiting || turn.status === "needs_you" || turn.status === "paused";
  if (waits) return <Note>Waiting on {by}.</Note>;
  const words = endingWords(turn, null, "UTC");
  return words ? <Note>{words.says}</Note> : null;
}

function Ending({ turn, can, spend, zone, actions }: { turn: ShownTurn; can: boolean; spend: MySpend | null; zone: string; actions: TurnActions }) {
  const [ask] = useQueryState("ask");
  const [kept, setKept] = useState(false);
  const words = endingWords(turn, spend, zone);
  if (!words) return null;
  switch (turn.status) {
    case "paused":
      return (
        <Note
          action={
            can &&
            !kept && (
              <>
                <Button size="sm" onClick={() => actions.retry(turn)}>
                  Keep going
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setKept(true)}>
                  Stop here
                </Button>
              </>
            )
          }
        >
          {words.says}
        </Note>
      );
    case "over_allowance":
      return (
        <Note>
          <p>{words.says}</p>
          {words.more && <p className="text-meta text-tertiary">{words.more}</p>}
        </Note>
      );
    case "interrupted":
      return (
        <Note
          action={
            can && (
              <Button size="sm" variant="outline" onClick={() => actions.send("Continue.")}>
                Continue
              </Button>
            )
          }
        >
          {words.says}
        </Note>
      );
    case "failed":
      return (
        <Note
          action={
            can && (
              <>
                {turn.retries < MAX_RETRIES && (
                  <Button size="sm" variant="outline" onClick={() => actions.retry(turn)}>
                    Retry
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => actions.edit(turn)}>
                  <Pencil aria-hidden />
                  Edit and retry
                </Button>
              </>
            )
          }
        >
          <p>{words.says}</p>
          {words.more && <p className="text-meta text-tertiary">{words.more}</p>}
        </Note>
      );
    case "needs_you": {
      const go = needsYou(turn);
      return (
        <Note
          action={
            go.href && (
              <Button size="sm" variant="outline" render={<Link href={keepAsk(go.href, ask)} />} nativeButton={false}>
                Go to {go.place}
              </Button>
            )
          }
        >
          <span className="flex items-start gap-2">
            <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-activity" />
            <span className="text-foreground">{words.says}</span>
          </span>
        </Note>
      );
    }
    default:
      return <Note>{words.says}</Note>;
  }
}

function placeOf(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  for (const key of ["ask", "ev", "askv"]) params.delete(key);
  params.sort();
  const q = params.toString();
  return `${pathname}${q ? `?${q}` : ""}`;
}

const notShown = (row: boolean, card: string | null) =>
  row ? "That row is not shown on this page. If the list has a filter, clear the filter and press the button again." : card ? `“${card}” is not on this page now.` : "That part of the page is not shown now.";

function hashOf(url: URL): string {
  try {
    return decodeURIComponent(url.hash.slice(1));
  } catch {
    return url.hash.slice(1);
  }
}

/** The page Ask pointed at. The press lights the row or card it named; on that page already it only brings it into view,
 * so the press is never a link to where the person is. D-330: its words name what it shows. */
function OpenLink({ href, page, row, card, rfp }: { href: string; page: string; row: string | null; card: string | null; rfp: string | null }) {
  const [ask] = useQueryState("ask");
  const pathname = usePathname();
  const search = useSearchParams();
  const url = new URL(href, "http://app.local");
  const here = placeOf(pathname, search.toString()) === placeOf(url.pathname, url.search);
  const spot = row ?? (card ? titledSpot(card) : hashOf(url) || null);
  // Read again as the page draws or changes (data streaming in, a filter). A row wins over a card.
  const [heading, setHeading] = useState<string | null>(null);
  const query = search.toString();
  useEffect(() => {
    if (!here || row) return;
    let frame = 0;
    const until = performance.now() + MOUNT_MS;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const shown = cardShown(spot);
        setHeading(shown);
        if (!shown && performance.now() < until) read();
      });
    };
    read();
    const main = document.getElementById("main");
    const seen = main ? new MutationObserver(read) : null;
    if (main) seen!.observe(main, { childList: true, subtree: true });
    return () => {
      seen?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [here, row, spot, pathname, query]);
  if (here) {
    const named = row ? null : (heading ?? card);
    // A `#` card not drawn yet never reads as the page alone, so two buttons never say the same.
    const hashed = !!spot && !row && !card;
    return (
      <Button size="sm" variant="outline" onClick={() => (spot ? land(spot, () => toast(notShown(!!row, card))) : landMain())} className="h-auto min-h-7 max-w-full self-start py-1 text-left whitespace-normal">
        {named ? `Show “${named}”` : row ? "Show the row" : hashed ? "Show the part of the page" : `Show on ${page}`}
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      render={<Link href={keepAsk(href, ask)} onClick={() => spot && landAfter(href, spot, () => toast(notShown(!!row, card)))} />}
      nativeButton={false}
      className="h-auto min-h-7 max-w-full self-start py-1 text-left whitespace-normal"
    >
      {`${card && !row ? `Open “${card}” on ${page}` : `Open ${page}`}${rfp && rfpIn(url.pathname) !== rfpIn(pathname) ? ` for ${rfp}` : ""}`}
    </Button>
  );
}

/** D-330. */
const rfpIn = (pathname: string) => /^\/rfps\/([^/?#]+)/.exec(pathname)?.[1] ?? null;

/** Downloads through the route, under the person's session. */
function WordLink({ copy }: { copy: WordCopy }) {
  return (
    <a href={copy.href} download className="flex items-start gap-2.5 rounded-md border border-border p-3 hover:bg-surface-hover focus-visible:focus-ring">
      <Download aria-hidden className="mt-0.5 size-4 shrink-0 text-tertiary" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body font-semibold text-pretty">{copy.label}</span>
        <span className="text-meta text-pretty text-tertiary">{copy.holds}</span>
      </span>
      <span className="shrink-0 text-meta text-muted-foreground">Download</span>
    </a>
  );
}
