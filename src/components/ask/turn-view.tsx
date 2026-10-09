"use client";

import { Pencil } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useZone } from "@/components/shell/zone";
import type { Source } from "@/lib/ask/sources";
import type { MySpend } from "@/lib/ask/spend";
import { usdGrouped } from "@/lib/format/money";
import { AnswerText } from "./answer";
import type { Part, ShownTurn } from "./use-ask";
import { isTool, toolName, WorkLine, type ToolPart } from "./work-line";

/**
 * WO-ask step 1. One turn in the conversation: the person's message (with what they pointed at),
 * Ask's work line, its answer, a clarifying question when it asked one, and how the turn ended,
 * with one way forward. Ask's replies are page text, not bubbles.
 */

/** Live text shows whole sentences only; the one being written waits until it ends. */
export function settled(text: string): string {
  const cut = Math.max(text.lastIndexOf("\n"), ...[". ", "? ", "! ", ": "].map((end) => text.lastIndexOf(end) + 1));
  return cut > 0 ? text.slice(0, cut) : "";
}

interface Clarify {
  asked: string;
  choices: string[];
  skip: string;
}

/** The answer's pieces in order: each text with the ids its citation check kept, and a clarifying question. */
function pieces(parts: Part[], live: boolean): Array<{ kind: "text"; text: string; cited: Set<string> } | { kind: "clarify"; q: Clarify }> {
  const out: Array<{ kind: "text"; text: string; cited: Set<string> } | { kind: "clarify"; q: Clarify }> = [];
  parts.forEach((p, i) => {
    if (p.type === "text") {
      const next = parts[i + 1] as { type: string; data?: { ids?: string[] } } | undefined;
      const text = live && "state" in p && p.state === "streaming" ? settled(p.text) : p.text;
      if (text.trim()) out.push({ kind: "text", text, cited: new Set(next?.type === "data-cite" ? (next.data?.ids ?? []) : []) });
    } else if (isTool(p) && toolName(p as ToolPart) === "ask_clarify") {
      const o = (p as ToolPart).output as Partial<Clarify> & { ok?: boolean };
      if (o?.ok && o.asked && Array.isArray(o.choices)) out.push({ kind: "clarify", q: { asked: o.asked, choices: o.choices, skip: o.skip ?? "" } });
    }
  });
  return out;
}

/** "Monday at 12:00 AM CT". */
function resetWords(iso: string, zone: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-US", { weekday: "long", timeZone: zone });
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone, timeZoneName: "short" }).replace(/\b([CEMP])[SD]T\b/, "$1T");
  return `${day} at ${time}`;
}

export interface TurnActions {
  /** Sends words as the person's next message. */
  send: (message: string) => void;
  /** Starts this turn's question again, in its place. */
  retry: (turn: ShownTurn) => void;
  edit: (turn: ShownTurn) => void;
}

export function TurnView({
  turn,
  latest,
  idle,
  sources,
  spend,
  actions,
}: {
  turn: ShownTurn;
  /** The conversation's last turn: only its question can be edited and only its buttons act. */
  latest: boolean;
  /** No turn is running, so a button can start one. */
  idle: boolean;
  sources: Record<string, Source>;
  spend: MySpend | null;
  actions: TurnActions;
}) {
  const zone = useZone();
  const shown = pieces(turn.parts, turn.live);
  const can = latest && idle;
  return (
    <article className="flex flex-col gap-2.5" aria-label="A question and its answer">
      <div className="group/q flex flex-col gap-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1">
        {turn.context?.selection && <blockquote className="border-l-2 border-activity pl-2.5 font-reading text-table text-pretty text-muted-foreground italic">{turn.context.selection}</blockquote>}
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-body font-semibold text-pretty whitespace-pre-wrap">{turn.question}</p>
          {can && turn.status !== "running" && (
            <button
              type="button"
              aria-label="Edit your question"
              onClick={() => actions.edit(turn)}
              className="inline-grid size-6 shrink-0 place-items-center rounded-xs text-tertiary opacity-0 group-hover/q:opacity-100 hover:bg-surface-hover hover:text-foreground focus-visible:opacity-100 focus-visible:focus-ring"
            >
              <Pencil aria-hidden className="size-3.5" />
            </button>
          )}
        </div>
        {turn.context?.question_ids?.length ? (
          <p className="text-meta text-tertiary">{turn.context.question_ids.length === 1 ? "About 1 question" : `About ${turn.context.question_ids.length} questions`}</p>
        ) : null}
      </div>

      <WorkLine turn={turn} />

      {shown.map((piece, i) =>
        piece.kind === "text" ? (
          <AnswerText key={i} text={piece.text} cited={turn.live ? new Set() : piece.cited} sources={sources} />
        ) : (
          <div key={i} className="flex flex-col gap-2 rounded-md border border-dashed border-border-strong p-3">
            <p className="text-body text-pretty">{piece.q.asked}</p>
            <div className="flex flex-wrap gap-1.5">
              {piece.q.choices.map((c) => (
                <Button key={c} variant="outline" size="sm" disabled={!can} onClick={() => actions.send(c)} className="h-auto min-h-7 py-1 text-left whitespace-normal">
                  {c}
                </Button>
              ))}
            </div>
            {piece.q.skip && (
              <Button variant="ghost" size="sm" disabled={!can} onClick={() => actions.send(`Skip, ${piece.q.skip}.`)} className="self-start">
                Skip, {piece.q.skip}
              </Button>
            )}
          </div>
        ),
      )}

      <Ending turn={turn} can={can} spend={spend} zone={zone} actions={actions} />
    </article>
  );
}

function Note({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-2.5 text-table text-muted-foreground">
      <div className="text-pretty">{children}</div>
      {action && <div className="flex flex-wrap gap-1.5">{action}</div>}
    </div>
  );
}

function Ending({ turn, can, spend, zone, actions }: { turn: ShownTurn; can: boolean; spend: MySpend | null; zone: string; actions: TurnActions }) {
  // "Stop here" after a pause: the turn has already ended, so it only puts the question away.
  const [kept, setKept] = useState(false);
  switch (turn.status) {
    case "stopped":
      return <Note>Stopped. Nothing after this point ran.</Note>;
    case "paused": {
      const meter = turn.note?.startsWith("Paused at");
      return (
        <Note
          action={
            can &&
            !kept && (
              <>
                <Button size="sm" onClick={() => actions.send("Keep going.")}>
                  Keep going
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setKept(true)}>
                  Stop here
                </Button>
              </>
            )
          }
        >
          {meter ? `This turn has used ${turn.note?.match(/\$[\d.]+/)?.[0] ?? "its limit"}. Keep going?` : "Ask has taken as many steps as one turn allows. Keep going?"}
        </Note>
      );
    }
    case "over_allowance":
      return (
        <Note>
          <p>You&rsquo;ve used your {spend ? usdGrouped(spend.allowance_usd) : "AI allowance"} for this week.</p>
          {spend && <p className="text-meta text-tertiary">Ask can take new work again {resetWords(spend.resets_at, zone)}.</p>}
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
          Interrupted by an update.
        </Note>
      );
    case "failed":
      return (
        <Note
          action={
            can && (
              <Button size="sm" variant="outline" onClick={() => actions.retry(turn)}>
                Retry
              </Button>
            )
          }
        >
          {(turn.note ?? "Ask couldn't finish this.").replace(/\.?$/, ".")} Nothing was changed.
        </Note>
      );
    default:
      return null;
  }
}
