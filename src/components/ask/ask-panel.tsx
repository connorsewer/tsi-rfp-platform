"use client";

import { ArrowUp, History, Maximize2, MessageSquare, Minimize2, Plus, Square, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useKeys } from "@/components/shell/keymap";
import { useShellState } from "@/components/shell/shell-state";
import { useZone } from "@/components/shell/zone";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { appHref } from "@/lib/ask/markdown";
import { queuedRunsAfter } from "@/lib/ask/queue";
import type { MySpend } from "@/lib/ask/spend";
import type { TurnContext } from "@/lib/ask/turn";
import { monthDay } from "@/lib/format/date";
import { usd, usdFine, usdGrouped } from "@/lib/format/money";
import { cn } from "@/lib/utils";
import { keepAsk } from "./answer";
import { heard, unsaid } from "./announce";
import type { AskOpening } from "./open-ask";
import { TurnView, type TurnActions } from "./turn-view";
import { UndoTurn } from "./undo-turn";
import { useAsk, type ShownTurn } from "./use-ask";
import { isTool, toolName, type ToolPart } from "./work-line";

/**
 * WO-ask step 1. The Ask tab in the right dock, dark behind `ASK`. A conversation in `?ask=`
 * ("new" until its first turn names it): the turns, a composer that says what the message is
 * about (the page, a selection, the questions picked), and the spend it counts against. Esc stops
 * a running turn. A message typed while Ask works waits as "Next" and runs only after the turn
 * ends done; after a pause, a stop, an interruption or a failure it goes back into the composer.
 *
 * At full size (⌘⇧J) the same panel fills the content area with the conversation in a 620 px
 * column; Esc or ⌘⇧J goes back. Its keys live in the keymap's "ask" layer (resolve.ts): while
 * focus is in the panel, the page's keys stand down. One polite live region says each finished
 * paragraph once and how every turn ended (review finding 3).
 */

/** The page the person is on, without the dock's own state. */
function where(): string {
  const params = new URLSearchParams(window.location.search);
  for (const key of ["ask", "ev", "askv"]) params.delete(key);
  const q = params.toString();
  return `${window.location.pathname}${q ? `?${q}` : ""}`;
}

const rfpIn = (path: string) => /^\/rfps\/([^/?#]+)/.exec(path)?.[1] ?? null;
const pageTitle = () => document.title.replace(/\s*·\s*TSI RFX$/, "").trim() || null;

/** The page's own name from its title ("Plan & assign · TSI RFX"), kept in step as the person moves; none on the server. */
function usePageTitle(): string | null {
  return useSyncExternalStore(
    (changed) => {
      const watch = new MutationObserver(changed);
      watch.observe(document.head, { subtree: true, childList: true, characterData: true });
      return () => watch.disconnect();
    },
    pageTitle,
    () => null,
  );
}

interface Queued {
  message: string;
  context: TurnContext;
}

interface Attached {
  selection?: string;
  question_ids?: string[];
}

/** The live region keeps its last few lines; older ones have been heard. */
const HEARD_KEPT = 3;

export function AskPanel({
  opening,
  focusKey,
  full,
  onSize,
  onClose,
  conversation,
}: {
  opening: AskOpening | null;
  /** Changes each time Ask is opened or brought forward by a key or openAsk: focus goes to the composer. */
  focusKey: number;
  full: boolean;
  onSize: (size: "dock" | "full", via?: "key" | "click") => void;
  onClose: () => void;
  /** R1: the conversation the shell holds, which stays put while a move to another page puts `?ask=` back; the URL's when not given. */
  conversation?: string | null;
}) {
  const [urlAsk, setAskId] = useQueryState("ask");
  const askId = conversation === undefined ? urlAsk : conversation;
  const router = useRouter();
  const shell = useShellState();
  const zone = useZone();
  const title = usePageTitle();
  const named = useCallback((id: string) => void setAskId(id), [setAskId]);
  const ask = useAsk(askId, named);
  const { send, stop } = ask;

  const [draft, setDraft] = useState("");
  const [attached, setAttached] = useState<Attached>({});
  const [editing, setEditing] = useState<ShownTurn | null>(null);
  const [queued, setQueued] = useState<Queued | null>(null);
  const next = useRef<Queued | null>(null);
  const queue = (q: Queued | null) => {
    next.current = q;
    setQueued(q);
  };
  const [error, setError] = useState<string | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);

  // What openAsk carried: its selection and questions ride with the next message, and a prompt waits in the composer, unsent.
  const [took, setTook] = useState<AskOpening | null>(null);
  if (opening && opening !== took) {
    setTook(opening);
    setAttached({ selection: opening.selection, question_ids: opening.question_ids });
    if (opening.prompt) setDraft(opening.prompt);
  }
  useEffect(() => {
    if (focusKey) composer.current?.focus({ preventScroll: true });
  }, [focusKey]);

  const running = ask.link !== "idle" || ask.turns.some((t) => t.status === "running");

  // The ask layer: Esc stops a running turn, else leaves full size. Off, it passes on, and the page's own Esc still stands down while focus is here.
  useKeys(
    [
      {
        keys: "escape",
        label: running ? "Stop the answer" : full ? "Back to the panel" : undefined,
        enabled: running || full,
        run: () => {
          if (running) void stop();
          else if (full) onSize("dock");
          else return false;
        },
      },
    ],
    { layer: "ask", within: panel, group: "Ask" },
  );

  // Review finding 4: a turn that ends with focus in the panel, and focus lost (the stop button gone, a choice disabled), hands it to the composer.
  const inside = useRef(false);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as globalThis.Node)) inside.current = false;
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, []);
  const wasRunning = useRef(running);
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    const focus = document.activeElement as HTMLElement | null;
    const lost = !focus || focus === document.body || (focus as HTMLButtonElement).disabled === true;
    if (ended && inside.current && lost) composer.current?.focus({ preventScroll: true });
  }, [running]);

  // Review finding 3: one polite live region for the panel. Each turn seen running says its finished paragraphs once, then how it ended.
  // What a turn has said is kept by its words, not a count: when the saved turn replaces the streamed one its
  // paragraphs can split differently, and a count would say one again or skip one (oversight L2).
  const live = useRef<HTMLDivElement>(null);
  const said = useRef(new Map<string, Map<string, number>>());
  useEffect(() => {
    const region = live.current;
    if (!region) return;
    for (const t of ask.turns) {
      if (t.status === "running" && !said.current.has(t.turn_id)) said.current.set(t.turn_id, new Map());
      const before = said.current.get(t.turn_id);
      if (!before) continue;
      for (const line of unsaid(heard(t, ask.spend, zone), before)) {
        const p = document.createElement("p");
        p.textContent = line;
        region.append(p);
      }
      while (region.childElementCount > HEARD_KEPT) region.firstElementChild?.remove();
      if (t.status !== "running") said.current.delete(t.turn_id);
    }
    // A turn no longer shown (the pending stand-in, another conversation) is let go.
    for (const id of said.current.keys()) if (!ask.turns.some((t) => t.turn_id === id)) said.current.delete(id);
  }, [ask.turns, ask.spend, zone]);
  const viewer = (ask.role ?? shell.onboarding.role) === "viewer";

  const contextNow = (): TurnContext => {
    const path = where();
    return { path, title: pageTitle(), rfp_id: rfpIn(path), selection: attached.selection ?? null, question_ids: attached.question_ids?.length ? attached.question_ids : undefined };
  };

  // The conversation follows the answer down, until the person scrolls up to read.
  const stick = useRef(true);
  const scroller = useRef<HTMLDivElement>(null);
  // Earlier turns go in above what the person is reading, which stays where it was on screen.
  const below = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && below.current !== null) {
      el.scrollTop = el.scrollHeight - below.current;
      below.current = null;
      // The last earlier turns loaded take "Show earlier" away with them: focus stays in the conversation.
      if (!document.activeElement || document.activeElement === document.body) el.focus({ preventScroll: true });
    } else if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [ask.turns]);
  const { loadEarlier } = ask;
  const showEarlier = useCallback(async () => {
    const el = scroller.current;
    if (el) below.current = el.scrollHeight - el.scrollTop;
    // A failed read, or one with nothing new, puts nothing above: the next turn sticks to the bottom as before (oversight on #379).
    if (!(await loadEarlier())) below.current = null;
  }, [loadEarlier]);

  // Retry (S2d) resumes the failed turn in place; a refusal says why, as a message that couldn't start does.
  const { retry: resume } = ask;
  const tryAgain = useCallback(
    async (turn: ShownTurn) => {
      setError(null);
      stick.current = true;
      const tried = await resume(turn);
      if (!tried.ok) setError(tried.message);
    },
    [resume],
  );

  const start = useCallback(
    async function run(message: string, context: TurnContext, replaces?: string | null): Promise<void> {
      setError(null);
      stick.current = true;
      const sent = await send(message, context, replaces);
      if (!sent.ok) {
        setError(sent.message);
        setDraft((d) => d || message);
      }
      const waiting = next.current;
      if (!waiting) return;
      next.current = null;
      setQueued(null);
      if (sent.ok && queuedRunsAfter(sent.status)) return run(waiting.message, waiting.context);
      setDraft((d) => (d ? `${waiting.message}\n${d}` : waiting.message));
    },
    [send],
  );

  const submit = () => {
    const message = draft.trim();
    if (!message) return;
    const context = contextNow();
    if (running) {
      // A turn this panel didn't start (the page reloaded mid-turn) has no stream here to queue behind.
      if (queued || ask.link === "reconnecting") return setError(queued ? null : "Ask is still answering. Wait for it, or stop it.");
      queue({ message, context });
    } else void start(message, context, editing?.turn_id ?? null);
    setDraft("");
    setAttached({});
    setEditing(null);
  };

  // Ask opens a page when its turn says so (page_open), once, with the conversation kept open beside it.
  const opened = useRef(new Set<string>());
  useEffect(() => {
    for (const t of ask.turns) {
      if (!t.live) continue;
      for (const p of t.parts) {
        if (!isTool(p) || toolName(p as ToolPart) !== "page_open") continue;
        const part = p as ToolPart;
        const href = part.state === "output-available" && part.output?.ok && typeof part.output.opened === "string" ? appHref(part.output.opened) : null;
        if (!href || opened.current.has(part.toolCallId)) continue;
        opened.current.add(part.toolCallId);
        router.push(keepAsk(href, askId));
      }
    }
  }, [ask.turns, askId, router]);

  // Review finding 2: the same actions every render, so a finished turn doesn't draw again while another streams.
  // A press that ran changed the page under the panel, and the top bar's Needs you dot: the server's copy is read again.
  const { press, undoTurn, decideChange } = ask;
  const pressCard = useCallback(
    async (card_id: string, decision: "accepted" | "rejected") => {
      const pressed = await press(card_id, decision);
      if (pressed.ok) router.refresh();
      return pressed;
    },
    [press, router],
  );
  // Undo this turn changes the page under the panel too, even when it stops part way.
  const takeBack = useCallback(
    async (turn_id: string) => {
      const undid = await undoTurn(turn_id);
      if (undid.reversed.length || undid.ok) router.refresh();
      return undid;
    },
    [undoTurn, router],
  );
  const latest = useRef({ start, tryAgain, contextNow, pressCard, takeBack, decideChange });
  useEffect(() => {
    latest.current = { start, tryAgain, contextNow, pressCard, takeBack, decideChange };
  });
  const actions = useMemo<TurnActions>(
    () => ({
      send: (message) => void latest.current.start(message, latest.current.contextNow()),
      retry: (turn) => void latest.current.tryAgain(turn),
      edit: (turn) => {
        setEditing(turn);
        setDraft(turn.question);
        composer.current?.focus();
      },
      press: (card_id, decision) => latest.current.pressCard(card_id, decision),
      // The review refreshes the page under the panel itself once a decision lands.
      decideChange: (input) => latest.current.decideChange(input),
      undo: (turn_id) => latest.current.takeBack(turn_id),
    }),
    [],
  );

  const newConversation = () => {
    void setAskId("new");
    setDraft("");
    setEditing(null);
    queue(null);
    setError(null);
    composer.current?.focus();
  };

  // A turn whose question was edited folds into one line; the new turn stands in its place.
  const replaced = new Set(ask.turns.map((t) => t.replaces_turn_id).filter(Boolean));
  const last = ask.turns.at(-1) ?? null;
  // The turn meter: a 2 px line under the header fills toward the turn's pause as the stream reports what it has spent.
  const working = ask.turns.findLast((t) => t.status === "running" && t.live);
  const metered = working && ask.pause_usd ? Math.min(1, working.spent_usd / ask.pause_usd) : 0;
  // At full size the conversation and the composer keep to a 620 px column in the middle.
  const column = full ? "px-[max(2rem,calc((100%-620px)/2))]" : "px-4";
  const rfpName = shell.rfpId && shell.rfpId === rfpIn(shell.path) ? shell.rfpName : null;
  const page = [rfpName, title].filter(Boolean).join(" · ");

  return (
    <aside
      ref={panel}
      aria-label="Ask"
      tabIndex={-1}
      data-esc={running || full || undefined}
      onFocus={() => (inside.current = true)}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) inside.current = false;
      }}
      className="flex h-full min-w-0 flex-col bg-surface outline-none"
    >
      <div className="relative flex h-11 shrink-0 items-center gap-1 border-b border-border pr-2 pl-4">
        <MessageSquare aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="ml-1 min-w-0 truncate text-table font-semibold">{ask.conversation?.title ?? "Ask"}</h2>
        <KbdHint className="ml-auto">{full ? "⌘⇧J" : "⌘J"}</KbdHint>
        <DropdownMenu>
          <DropdownMenuTrigger aria-label="Your conversations" className={ICON_BUTTON}>
            <History aria-hidden className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Your conversations</DropdownMenuLabel>
              {ask.conversations.length === 0 && <p className="px-1.5 py-1 text-meta text-tertiary">None yet.</p>}
              {ask.conversations.map((c) => (
                <DropdownMenuItem key={c.conversation_id} onClick={() => void setAskId(c.conversation_id)}>
                  <span className="min-w-0 flex-1 truncate">{c.title ?? "A conversation"}</span>
                  <span className="shrink-0 text-meta text-tertiary">{monthDay(c.updated_at, zone)}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <button type="button" onClick={newConversation} aria-label="New conversation" className={ICON_BUTTON}>
          <Plus aria-hidden className="size-4" />
        </button>
        <button type="button" onClick={() => onSize(full ? "dock" : "full", "click")} aria-label={full ? "Back to the panel" : "Full size"} title={full ? "Back to the panel (⌘⇧J)" : "Full size (⌘⇧J)"} className={ICON_BUTTON}>
          {full ? <Minimize2 aria-hidden className="size-4" /> : <Maximize2 aria-hidden className="size-4" />}
        </button>
        <button type="button" onClick={onClose} aria-label="Close Ask" title="Close (⌘J)" className={ICON_BUTTON}>
          <X aria-hidden className="size-4" />
        </button>
        <div aria-hidden className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden">
          <div className={cn("h-full origin-left bg-activity transition-[transform,opacity] duration-(--dur-3) ease-linear", !metered && "opacity-0")} style={{ transform: `scaleX(${metered})` }} />
        </div>
      </div>
      <div ref={live} aria-live="polite" className="sr-only" />
      {ask.conversation?.marked_at && <p className="shrink-0 border-b border-border px-4 py-1.5 text-meta text-tertiary">Read the buyer&rsquo;s files · won&rsquo;t offer memory</p>}

      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        tabIndex={-1}
        className={cn("flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto outline-none", full ? "py-8" : "py-4", column)}
      >
        {ask.earlier && (
          <button type="button" onClick={() => void showEarlier()} className="self-center rounded-xs text-meta text-muted-foreground hover:text-foreground focus-visible:focus-ring">
            Show earlier turns
          </button>
        )}
        {ask.turns.length === 0 && ask.missing ? (
          <Missing message={ask.missing} />
        ) : ask.turns.length === 0 ? (
          <Empty rfpName={rfpName} viewer={viewer} acts={ask.acts} onPick={setDraft} />
        ) : (
          ask.turns.map((t) =>
            replaced.has(t.turn_id) ? (
              // An edited question's turn keeps what it changed until it is undone (WO-ask: editing never reverses a write).
              <div key={t.turn_id} className="flex flex-col gap-1">
                <p className="truncate text-meta text-tertiary">Edited: {t.question}</p>
                <UndoTurn state={ask.undo[t.turn_id]} idle={!running} undo={() => actions.undo(t.turn_id)} />
              </div>
            ) : (
              <TurnView
                key={t.turn_id}
                turn={t}
                latest={t === last}
                idle={!running}
                sources={ask.sources}
                spend={ask.spend}
                cards={ask.cards}
                changes={ask.changes[t.turn_id]}
                decideHere={ask.acts}
                readFrom={ask.read_from}
                undo={ask.undo[t.turn_id]}
                actions={actions}
              />
            ),
          )
        )}
        {ask.link === "reconnecting" && <p className="text-meta text-tertiary">Reconnecting. The turn is still running.</p>}
      </div>

      <form
        className={cn("flex shrink-0 flex-col gap-2 border-t border-border", full ? cn("pt-3 pb-5", column) : "p-3")}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {queued && (
          <div className="flex items-center gap-2 rounded-sm bg-surface-subtle px-2 py-1 text-meta">
            <span className="shrink-0 text-tertiary">Next</span>
            <span className="min-w-0 flex-1 truncate">{queued.message}</span>
            <button type="button" aria-label="Don't send it" onClick={() => queue(null)} className="inline-grid size-5 place-items-center rounded-xs text-tertiary hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
              <X aria-hidden className="size-3.5" />
            </button>
          </div>
        )}
        <div className="flex flex-wrap gap-1.5">
          {page && <Chip>{page}</Chip>}
          {attached.selection && (
            <Chip onRemove={() => setAttached((a) => ({ ...a, selection: undefined }))} label="Remove the selection">
              <span className="font-reading italic">&ldquo;{attached.selection.length > 48 ? `${attached.selection.slice(0, 47).trimEnd()}…` : attached.selection}&rdquo;</span>
            </Chip>
          )}
          {attached.question_ids?.length ? (
            <Chip onRemove={() => setAttached((a) => ({ ...a, question_ids: undefined }))} label="Remove the questions">
              {attached.question_ids.length === 1 ? "1 question" : `${attached.question_ids.length} questions`}
            </Chip>
          ) : null}
          {editing && (
            <Chip
              onRemove={() => {
                setEditing(null);
                setDraft("");
              }}
              label="Stop editing"
            >
              Editing your question
            </Chip>
          )}
        </div>
        {editing && (ask.undo[editing.turn_id]?.open ?? 0) > 0 && <p className="text-meta text-tertiary">Its answer changed things. Editing keeps them; Undo this turn takes them back.</p>}
        <div className="relative">
          <Textarea
            ref={composer}
            data-dock-focus
            aria-label="Your question"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              submit();
            }}
            placeholder={viewer ? "Ask about any RFP" : "Ask, or say what to do"}
            rows={2}
            maxLength={8_000}
            className="max-h-48 resize-none rounded-lg pr-11 text-body"
          />
          {running && !draft.trim() ? (
            <Button type="button" size="icon-sm" variant="outline" aria-label="Stop (Esc)" onClick={() => void stop()} className="absolute right-2 bottom-2">
              <Square aria-hidden className="size-3 fill-current" />
            </Button>
          ) : (
            <Button type="submit" size="icon-sm" aria-label={running ? "Send next" : "Send"} disabled={!draft.trim() || (running && !!queued)} className="absolute right-2 bottom-2">
              <ArrowUp aria-hidden className="size-4" />
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-meta text-muted-foreground">
            {error}
          </p>
        )}
        <div className="flex items-center gap-2 text-meta text-tertiary">
          {viewer && <span>Read-only</span>}
          {ask.spend && <Spend spend={ask.spend} turn={last} />}
        </div>
      </form>
    </aside>
  );
}

const ICON_BUTTON = "inline-grid size-7 place-items-center rounded-sm text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring";

function Chip({ children, onRemove, label }: { children: React.ReactNode; onRemove?: () => void; label?: string }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-xs border border-border px-1.5 py-0.5 text-meta text-muted-foreground">
      <span className="min-w-0 truncate">{children}</span>
      {onRemove && (
        <button type="button" aria-label={label} onClick={onRemove} className="-mr-0.5 inline-grid size-4 shrink-0 place-items-center rounded-xs hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
          <X aria-hidden className="size-3" />
        </button>
      )}
    </span>
  );
}

/** D-182. "AI spend", not "Ask spend": the allowance counts everything the person starts. */
function Spend({ spend, turn }: { spend: MySpend; turn: ShownTurn | null }) {
  const zone = useZone();
  const resets = new Date(spend.resets_at).toLocaleDateString("en-US", { weekday: "long", timeZone: zone });
  const line = (
    <span className={cn("ml-auto tabular-nums", spend.this_week_usd >= spend.allowance_usd && "text-muted-foreground")}>
      {usd(spend.this_week_usd)} of your {usdGrouped(spend.allowance_usd)}
    </span>
  );
  return (
    <Tooltip>
      <TooltipTrigger render={line} />
      <TooltipContent side="top" align="end" className="flex w-60 flex-col gap-1 text-meta">
        {turn && (
          <span className="flex justify-between gap-3">
            <span>This answer</span>
            <span className="tabular-nums">{usdFine(turn.spent_usd)}</span>
          </span>
        )}
        <span className="flex justify-between gap-3">
          <span>Your AI spend this week</span>
          <span className="tabular-nums">
            {usd(spend.this_week_usd)} of {usdGrouped(spend.allowance_usd)}
          </span>
        </span>
        <span>Resets {resets}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/** Audit B1: the conversation in the address isn't this person's, or its link is wrong. It says so, never the empty state, and asking goes on in a new one. */
function Missing({ message }: { message: string }) {
  return (
    <div className="my-auto flex flex-col gap-2 py-6">
      <p className="text-table text-pretty">{message}</p>
      <p className="text-meta text-pretty text-tertiary">It isn&rsquo;t one of your conversations, or its link is wrong. What you ask below starts a new one.</p>
    </div>
  );
}

function Empty({ rfpName, viewer, acts, onPick }: { rfpName: string | null; viewer: boolean; acts: boolean; onPick: (text: string) => void }) {
  const moves = rfpName
    ? ["Where does this RFP stand?", "Which questions still need an answer?", "What's due this week?"]
    : ["What needs me today?", "Which RFPs are due next?", viewer ? "How have we answered SOC 2 questions before?" : "What's waiting on my review?"];
  return (
    <div className="my-auto flex flex-col gap-3 py-6">
      <p className="font-reading text-figure text-balance">{rfpName ? `What should we do on ${rfpName}?` : "What should we look at?"}</p>
      <div className="flex flex-col items-start gap-1">
        {moves.map((m) => (
          <button key={m} type="button" onClick={() => onPick(m)} className="rounded-xs text-left text-table text-muted-foreground hover:text-foreground focus-visible:focus-ring">
            {m}
          </button>
        ))}
      </div>
      <p className="text-meta text-tertiary">
        {acts
          ? "Ask reads the app as you and answers with its sources. It changes something only when you ask, and a change it can't undo waits on a card for you to press."
          : "Ask reads the app as you, answers with its sources, and changes nothing."}
      </p>
    </div>
  );
}
