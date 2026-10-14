"use client";

import { ChevronRight, Circle, CircleX, FileText, PencilLine, Search, SquareDashed, type LucideIcon } from "lucide-react";
import { useQueryState } from "nuqs";
import { useEffect, useState } from "react";
import { TextLink } from "@/components/tsi/text-link";
import { isAppRead } from "@/lib/ask/first-read";
import { appHref } from "@/lib/ask/markdown";
import { usdFine } from "@/lib/format/money";
import { cn } from "@/lib/utils";
import { keepAsk } from "./answer";
import { Shimmer } from "./shimmer";
import type { Part, ShownTurn } from "./use-ask";

/**
 * WO-ask step 1 item 5 (the folded work line). One line says what Ask is doing, in words: no
 * spinner and no "Thinking…". While the turn runs the line carries what it has cost so far, from
 * the stream's meter (lib/ask/meter.ts), and changes without rolling. When the turn ends it folds
 * to "Worked for 4s" with what it read and what it cost, one click from every step. The panel's
 * one live region speaks for it, so the line itself stays quiet to a screen reader.
 *
 * R4a: something true is on screen within half a second of Enter. The running line counts the
 * seconds from the first frame ("Reading your question · 0s"), and its words carry the screen's
 * one pulse: a sweep in place of the dot, which comes back, still, under reduced motion. R4b: the
 * page the person is on is read before the model runs and arrives first, so the line names it
 * ("Read Plan & assign · 0s") until the model's first step shows.
 *
 * R7 §3: unfolded, a settled turn's steps read as a timeline, an icon for each kind of step on a
 * thin connector, each named in a few words by its view title and how it went, never the refusal
 * sentence (oversight condition 3: that is the answer's to show, once). A page it read ends with
 * "Go to it", a link to press. The list appears at once and its rows fade; nothing in it pulses.
 */

export interface ToolPart {
  type: `tool-${string}`;
  toolCallId: string;
  state: "input-streaming" | "input-available" | "output-available" | "output-error";
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  errorText?: string;
}

export const isTool = (p: Part): p is Part & ToolPart => p.type.startsWith("tool-");
export const toolName = (p: ToolPart) => p.type.slice("tool-".length);

const quoted = (v: unknown) => (typeof v === "string" && v ? `“${v}”` : "");

/**
 * What a tool call does, as a verb: "Reading" while it runs, "Read" once done. A page is named by
 * its title, as the app names it, never by its path (audit B3); the title comes with the result.
 */
export function verb(p: ToolPart, done: boolean): string {
  const input = p.input ?? {};
  const page = typeof p.output?.page === "string" && p.output.page ? p.output.page : null;
  switch (toolName(p)) {
    case "page_read":
      return done ? (page ? `Read ${page}` : "Tried to read a page") : "Reading a page";
    case "page_open":
      // C3: Ask never moves the page. It hands the person a link to press.
      return done ? (page ? `Gave you a link to ${page}` : "Tried to find a page") : "Finding the page";
    case "app_search":
      return `${done ? "Searched" : "Searching"} the app for ${quoted(input.query)}`.trim();
    case "library_search":
      return `${done ? "Searched" : "Searching"} the library for ${quoted(input.query)}`.trim();
    case "file_read":
      return done ? "Read a file in the package" : "Reading a file in the package";
    case "spend_mine":
      return done ? "Checked your AI spend" : "Checking your AI spend";
    case "ask_clarify":
      return done ? "Asked you" : "Asking you";
    case "word_copy":
      return done ? (p.output?.ok ? "Gave you a Word copy's link" : "Tried to give you a Word copy") : "Getting a Word copy's link";
    case "ask_show": {
      const title = (p.output?.block as { title?: unknown } | undefined)?.title;
      return done ? (p.output?.ok && typeof title === "string" ? `Showed ${quoted(title)} as a table` : "Tried to show a table") : "Drawing a table";
    }
    default: {
      // Every other tool is an act (WO-ask step 2): it ran, it put a change on a card, it proposed words (S2b), or it was refused.
      const o = p.output ?? {};
      const proposes = toolName(p) === "answer_revise";
      if (!done) return proposes ? "Drafting new words" : "Making a change";
      if (o.ok && o.card) return "Put a change on a card for you";
      if (o.ok && o.proposed) return `Proposed new words for ${(o.proposed as { label?: string }).label ?? "an answer"}`;
      if (o.ok && o.left) return `Left ${(o.left as { label?: string }).label ?? "an answer"} as it is`;
      if (proposes) return "Tried to draft new words";
      if (o.ok && typeof o.did === "string") return typeof o.said === "string" && o.said.trim() ? o.said.trim().replace(/\.$/, "") : `Ran ${quoted(o.did)}`;
      return "Tried to make a change";
    }
  }
}

const ended = (p: ToolPart) => p.state === "output-available" || p.state === "output-error";

/** The live line: what the last step is doing now. */
export function liveVerb(parts: Part[]): string {
  const last = parts.at(-1);
  if (!last) return "Reading your question";
  // R4b: until the model's first step shows anything, the line names the page read before it ran.
  const shown = parts.filter((p) => p.type !== "step-start");
  if (shown.length === 1 && isTool(shown[0]) && isAppRead(shown[0]) && ended(shown[0])) return verb(shown[0], true);
  if (last.type === "text") return "Writing the answer";
  if (isTool(last)) return ended(last) ? "Thinking it through" : verb(last, false);
  return "Thinking it through";
}

/** "4s", "1m 12s". */
export function seconds(s: number): string {
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function took(turn: ShownTurn): string {
  const ms = turn.finished_at ? new Date(turn.finished_at).getTime() - new Date(turn.started_at).getTime() : 0;
  return seconds(Math.max(1, Math.round(ms / 1000)));
}

/** Whole seconds from `from` to `now`; never below zero, for a server clock a little ahead of the browser's. */
export function elapsed(from: number, now: number): number {
  return Math.max(0, Math.floor((now - from) / 1000));
}

/** How long until the count next turns over, so the clock ticks on the second rather than drifting across it. */
export function untilNextSecond(from: number, now: number): number {
  return 1000 - (Math.max(0, now - from) % 1000);
}

/**
 * Where the running line's clock counts from. A turn this panel sent counts from Enter: the
 * pending turn's start is the browser's own clock, and it keeps it when the server names the turn.
 * A turn found running after a reload counts from the server's start. A turn Retry sets running
 * again (`restarted`) counts from the press, not from when it first began. A turn that isn't
 * running has no clock.
 */
export function clockFrom(turn: Pick<ShownTurn, "status" | "started_at">, restarted: number | null): number | null {
  if (turn.status !== "running") return null;
  return restarted ?? Date.parse(turn.started_at);
}

/** The seconds the running line shows, ticking on the second; null once the turn stops running. */
function useClock(turn: ShownTurn): number | null {
  const { status, started_at } = turn;
  const running = status === "running";
  const [shown, setShown] = useState<number | null>(() => (running ? elapsed(Date.parse(started_at), Date.now()) : null));
  // A turn that starts running again while this line is on screen (Retry) counts again from the press.
  const [was, setWas] = useState(running);
  const [retried, setRetried] = useState(false);
  if (was !== running) {
    setWas(running);
    setRetried(running);
    setShown(running ? 0 : null);
  }
  useEffect(() => {
    const from = clockFrom({ status, started_at }, retried ? Date.now() : null);
    if (from === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const now = Date.now();
      setShown(elapsed(from, now));
      timer = setTimeout(tick, untilNextSecond(from, now));
    };
    tick();
    return () => clearTimeout(timer);
  }, [status, started_at, retried]);
  return running ? shown : null;
}

/** A tool that changes something, or tries to, as opposed to one that reads (WO-ask step 2). */
export const isAct = (t: ToolPart) => !READS.has(toolName(t));
const READS = new Set(["page_read", "page_open", "app_search", "library_search", "file_read", "spend_mine", "ask_clarify", "word_copy", "ask_show"]);

/** "read 3 pages, 1 file, searched twice, made 1 change, 1 card for you". */
function tally(tools: ToolPart[]): string {
  const count = (names: string[]) => tools.filter((t) => names.includes(toolName(t))).length;
  const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
  const read = count(["page_read"]);
  const files = count(["file_read"]);
  const searched = count(["app_search", "library_search"]);
  const tables = tools.filter((t) => toolName(t) === "ask_show" && t.output?.ok).length;
  const acts = tools.filter((t) => isAct(t) && t.output?.ok);
  const cards = acts.filter((t) => t.output?.card).length;
  const proposed = acts.filter((t) => t.output?.proposed).length;
  const ran = acts.filter((t) => typeof t.output?.did === "string").length;
  return [
    read ? `read ${read === 1 ? "1 page" : `${read} pages`}` : null,
    files ? `${read ? "" : "read "}${files === 1 ? "1 file" : `${files} files`}` : null,
    searched ? `searched ${times(searched)}` : null,
    tables ? `showed ${tables === 1 ? "1 table" : `${tables} tables`}` : null,
    ran ? `made ${ran === 1 ? "1 change" : `${ran} changes`}` : null,
    proposed ? `proposed ${proposed === 1 ? "1 change" : `${proposed} changes`}` : null,
    cards ? `${cards === 1 ? "1 card" : `${cards} cards`} for you` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** A step that didn't go through: an error, or an act the app refused. */
const failedStep = (t: ToolPart) => t.state === "output-error" || t.output?.ok === false;

/** The icon for a step's kind (R7 §3): a page or file read, a search, a change, a card that waits, a step that failed. */
export function stepIcon(t: ToolPart): LucideIcon {
  if (failedStep(t)) return CircleX;
  const name = toolName(t);
  if (name === "page_read" || name === "file_read") return FileText;
  if (name === "app_search" || name === "library_search") return Search;
  if (isAct(t)) return t.output?.card ? SquareDashed : t.output?.did || t.output?.proposed ? PencilLine : Circle;
  return Circle;
}

/** A page a read step read, to go to with a press; none for any other step. */
export function stepPage(t: ToolPart): string | null {
  const path = toolName(t) === "page_read" && t.output?.ok && typeof t.output.path === "string" ? t.output.path : null;
  return path ? appHref(path) : null;
}

function Steps({ tools }: { tools: ToolPart[] }) {
  const [ask] = useQueryState("ask");
  return (
    <ol className="flex flex-col text-meta text-tertiary">
      {tools.map((t, i) => {
        const Icon = stepIcon(t);
        const page = stepPage(t);
        return (
          <li key={t.toolCallId} className="flex gap-2 animate-in fade-in-0 duration-(--dur-1) ease-out-ui">
            <span aria-hidden className="flex w-3.5 shrink-0 flex-col items-center pt-px">
              <Icon className="size-3.5 shrink-0" />
              {i < tools.length - 1 && <span className="mt-0.5 w-px flex-1 bg-border" />}
            </span>
            <span className="min-w-0 pb-2 text-pretty">
              {verb(t, true)}
              {page && (
                <>
                  {" · "}
                  <TextLink inline href={keepAsk(page, ask)}>
                    Go to it
                  </TextLink>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function WorkLine({ turn }: { turn: ShownTurn }) {
  const [open, setOpen] = useState(false);
  const clock = useClock(turn);
  const tools = turn.parts.filter(isTool) as ToolPart[];
  if (turn.status === "running") {
    const now = liveVerb(turn.parts);
    return (
      // A word space between the verb and "· 1s", as in the folded line; the dot keeps its 8 px.
      <p className="flex items-center gap-1 text-meta text-tertiary">
        {/* The sweep is the line's one pulse; under reduced motion or forced colours it stops and the still dot says Ask is at work. */}
        <span aria-hidden className="mr-1 size-1.5 shrink-0 rounded-full bg-activity motion-safe:not-forced-colors:hidden" />
        <span key={now} className="min-w-0 motion-safe:animate-morph">
          <Shimmer className="block truncate">{now}</Shimmer>
        </span>
        {clock !== null && <span className="shrink-0 tabular-nums">· {seconds(clock)}</span>}
        {turn.spent_usd > 0 && <span className="ml-auto shrink-0 tabular-nums">{usdFine(turn.spent_usd)}</span>}
      </p>
    );
  }
  if (!tools.length && !turn.spent_usd) return null;
  const summary = [`Worked for ${took(turn)}`, tally(tools), turn.spent_usd ? usdFine(turn.spent_usd) : null].filter(Boolean).join(" · ");
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 self-start rounded-xs text-meta text-tertiary hover:text-muted-foreground focus-visible:focus-ring"
      >
        <ChevronRight aria-hidden className={cn("size-3 transition-transform duration-(--dur-1)", open && "rotate-90")} />
        {summary}
      </button>
      {open && <Steps tools={tools} />}
    </div>
  );
}
