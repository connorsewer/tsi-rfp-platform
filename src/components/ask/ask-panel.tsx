"use client";

import { Maximize2, Minimize2, Paperclip, Pin as PinIcon, Plus, Users, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useKeys } from "@/components/shell/keymap";
import { useShellState } from "@/components/shell/shell-state";
import { useZone } from "@/components/shell/zone";
import { usePlatformKeys } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { note } from "@/lib/actions/refusals";
import { FILES_PER_MESSAGE } from "@/lib/ask/file-part";
import { queuedRunsAfter } from "@/lib/ask/queue";
import { UPLOAD_LIMIT_MB } from "@/lib/ingest/upload-limits";
import type { TableBlock } from "@/lib/ask/block-shape";
import type { TurnContext } from "@/lib/ask/turn";
import { dotted } from "@/lib/shell/away-words";
import type { Workspace } from "@/lib/shell/workspace";
import { cn } from "@/lib/utils";
import { heard, unsaid } from "./announce";
import { Landing } from "./land";
import { NEW_CONVERSATION, toSend, type AskOpening, type Pin } from "./open-ask";
import { TurnView, type TurnActions } from "./turn-view";
import { RecordsAsProvider } from "@/components/export/changes-review";
import { UndoTurn } from "./undo-turn";
import { carriesFiles, filesToSend, shownFiles, takeFiles, uploadFile, uploading, type ComposerFile, type Outgoing } from "./attach";
import { Composer, type Attached } from "./composer";
import { Conversations, ConversationsColumn } from "./conversations";
import { MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport } from "./message-scroller";
import { escapeDoes } from "./escape";
import { useGhost } from "./ghost";
import { mentionsIn, type Mention, type Person } from "./mentions";
import { usePeople } from "./people";
import { useWorkflows, type WorkflowRow } from "./workflows";
import { droppedLine, pinInto, pinsToSend } from "./tray";
import { Marker, MarkerContent } from "./marker";
import { markersBefore } from "./markers";
import { askedBefore } from "./recall";
import { AgentMark } from "./agent-mark";
import { Suggestion, Suggestions } from "./suggestion";
import { clearEvidenceCache } from "@/components/evidence/evidence-cache";
import { useAsk, type ConversationRow, type ShownTurn } from "./use-ask";
import { WideBlock, type Wide } from "./wide-block";

/** The one sentence for a message sent while Ask still answers, the server's own. */
const BUSY = note("busy_answering");

/**
 * The Ask tab in the right dock, dark behind `ASK`. A conversation in `?ask=`
 * ("new" until its first turn names it): the turns, a composer that says what the message is
 * about (the page, a selection, the questions picked), and the spend it counts against. Esc stops
 * a running turn. A message typed while Ask works waits as "Next" and runs only after the turn
 * ends done; after a pause, a stop, an interruption or a failure it goes back into the composer.
 *
 * At full size (⌘⇧J) the same panel fills the content area with the conversation in a 620 px
 * column; Esc or ⌘⇧J goes back. With room (lib/shell/workspace.ts) full size is a workspace:
 * your conversations on the left, the column, and, widest, the live page beside them as the canvas,
 * where a table opened wide lies over the page until Back. Its keys live in the keymap's "ask" layer (resolve.ts): while
 * focus is in the panel, the page's keys stand down. One polite live region says each finished
 * paragraph once and how every turn ended.
 */

/** The page the person is on, without the dock's own state. */
function where(): string {
  const params = new URLSearchParams(window.location.search);
  for (const key of ["ask", "ev", "askv"]) params.delete(key);
  const q = params.toString();
  return `${window.location.pathname}${q ? `?${q}` : ""}`;
}

const rfpIn = (path: string) => /^\/rfps\/([^/?#]+)/.exec(path)?.[1] ?? null;
// Without the tab title's working dot, so it never reaches a turn's context.
const pageTitle = () => dotted(document.title, false).replace(/\s*·\s*Signet$/, "").trim() || null;

/** The page's own name from its title ("Plan & assign · Signet"), kept in step as the person moves; none on the server. */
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
  mentions?: Mention[];
  files?: Outgoing;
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
  workspace = "one",
  canvas = null,
  onCanvas,
  personName,
}: {
  opening: AskOpening | null;
  /** Changes each time Ask is opened or brought forward by a key or openAsk: focus goes to the composer. */
  focusKey: number;
  full: boolean;
  onSize: (size: "dock" | "full", via?: "key" | "click") => void;
  onClose: () => void;
  /** The conversation the shell holds, which stays put while a move to another page puts `?ask=` back; the URL's when not given. */
  conversation?: string | null;
  /** How full size lays out at this width; "one" is the sheet. */
  workspace?: Workspace;
  /** The shell's canvas over the page panel, in "three"; a table opened wide is drawn there. */
  canvas?: HTMLElement | null;
  /** Whether a table lies over the page on the canvas, so the shell holds the page inert under it. */
  onCanvas?: (covered: boolean) => void;
  /** The signed-in person's name, for the empty state's greeting (D-228). */
  personName?: string;
}) {
  const [urlAsk, setAskId] = useQueryState("ask");
  const askId = conversation === undefined ? urlAsk : conversation;
  const router = useRouter();
  const shell = useShellState();
  const zone = useZone();
  const title = usePageTitle();
  const keys = usePlatformKeys();
  const named = useCallback((id: string) => void setAskId(id), [setAskId]);
  const ask = useAsk(askId, named);
  const { send, stop } = ask;

  const [draft, setDraft] = useState("");
  const [attached, setAttached] = useState<Attached>({});
  // The records pinned with "Add to Ask", for this conversation: each message carries them until they're removed.
  const [pins, setPins] = useState<Pin[]>([]);
  const [pinNote, setPinNote] = useState<string | null>(null);
  // D-218: files attached to the next message, and Send pressed while one is still going up.
  const [files, setFiles] = useState<ComposerFile[]>([]);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [sendWhenStored, setSendWhenStored] = useState(false);
  // A drag of files over the panel: entering and leaving its children counts up and down, so the drop state holds until it leaves the panel.
  const [dropping, setDropping] = useState(false);
  const drags = useRef(0);
  // Conversations, open from History or by "g c" in the panel.
  const [listOpen, setListOpen] = useState(false);
  // The table opened wide. Panel state only, never the address: it goes with its conversation and with full size.
  const [wide, setWide] = useState<(Wide & { conversation: string | null; awaitingFull: boolean }) | null>(null);
  if (wide?.awaitingFull && full) setWide({ ...wide, awaitingFull: false });
  else if (wide && ((!full && !wide.awaitingFull) || wide.conversation !== askId)) setWide(null);
  const columnShown = full && workspace !== "one";
  // The server draws "two" at every width, the sheet's too, since `roomy` starts true there (app-shell.tsx); the client matches it and
  // the flip to "one" is the sheet's own, after mount. Don't read window here to "fix" it: that breaks hydration.
  const onCanvasNow = full && workspace === "three" && !!canvas;
  const conversationsNav = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<ShownTurn | null>(null);
  // The suggestion last picked from the empty state: until its words change, it isn't the person's draft to keep.
  const [picked, setPicked] = useState<string | null>(null);
  const [queued, setQueued] = useState<Queued | null>(null);
  const [mentioned, setMentioned] = useState<Person[]>([]);
  const next = useRef<Queued | null>(null);
  const queue = (q: Queued | null) => {
    next.current = q;
    setQueued(q);
  };
  const [error, setError] = useState<string | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);

  // What openAsk carried: its selection and questions ride with the next message, and a prompt waits in the composer, unsent unless the person sent it from the page.
  const [took, setTook] = useState<AskOpening | null>(null);
  if (opening && opening !== took) {
    setTook(opening);
    // A row's Add to Ask pins its record and leaves what else rides with the next message as it was.
    if (opening.items?.length) {
      const next = pinInto(pins, opening.items);
      setPins(next.tray);
      setPinNote(droppedLine(next.dropped));
    }
    if (!opening.items?.length || opening.selection || opening.question_ids) setAttached({ selection: opening.selection, question_ids: opening.question_ids });
    if (opening.prompt && !opening.send) setDraft(opening.prompt);
  }
  useEffect(() => {
    if (focusKey) composer.current?.focus({ preventScroll: true });
  }, [focusKey]);

  const running = ask.link !== "idle" || ask.turns.some((t) => t.status === "running");

  // The ask layer: Esc stops a running turn, else leaves full size, else closes an idle panel whose draft holds no words of the person's own (escape.ts).
  // Off, it passes on, and the page's own Esc still stands down while focus is here.
  const esc = escapeDoes({ running, wide: !!wide, full, draft, untouched: [took?.prompt, editing?.question, picked] });
  // Back, or Esc: the table goes and focus returns to the "Open wide" pressed; the page under it kept its place.
  const putAway = useCallback(() => {
    const opener = wide?.opener;
    setWide(null);
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else composer.current?.focus({ preventScroll: true });
    });
  }, [wide]);
  useKeys(
    [
      {
        keys: "escape", moves: true,
        label: esc === "stop" ? "Stop the answer" : esc === "wide" ? "Put the wide table away" : esc === "dock" ? "Back to the panel" : esc === "close" ? "Close Ask" : undefined,
        enabled: esc !== null,
        run: () => {
          if (esc === "stop") void stop();
          else if (esc === "wide") putAway();
          else if (esc === "dock") onSize("dock");
          else if (esc === "close") onClose();
          else return false;
        },
      },
      // Listed for the ? sheet; the composer's own key handler does the stepping, only from an untouched draft (recall.ts).
      { keys: "arrowup", moves: true, label: "Your earlier questions", enabled: ask.turns.length > 0, run: () => false },
      // With the column there, the keys put focus in its search instead.
      { keys: "g c", moves: true, label: "Your conversations", run: () => (columnShown ? conversationsNav.current?.querySelector<HTMLElement>("[data-conversations-search]")?.focus() : setListOpen(true)) },
    ],
    { layer: "ask", within: panel, group: "Ask" },
  );

  // A turn that ends with focus in the panel, and focus lost (the stop button gone, a choice disabled), hands it to the composer.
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

  // One polite live region for the panel. Each turn seen running says its finished paragraphs once, then how it ended.
  // What a turn has said is kept by its words, not a count: when the saved turn replaces the streamed one its
  // paragraphs can split differently, and a count would say one again or skip one.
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
  // A line a press asked for ("Copied."), said once in the same region.
  const say = useCallback((line: string) => {
    const p = document.createElement("p");
    p.textContent = line;
    live.current?.append(p);
    while (live.current && live.current.childElementCount > HEARD_KEPT) live.current.firstElementChild?.remove();
  }, []);
  const viewer = (ask.role ?? shell.onboarding.role) === "viewer";
  // Attaching is for placing a file with an act, so only while Ask may act for the person, in their own conversation.
  const canAttach = ask.acts && !viewer && !ask.shared;

  const contextNow = (): TurnContext => {
    const path = where();
    return { path, title: pageTitle(), rfp_id: rfpIn(path), selection: attached.selection ?? null, question_ids: attached.question_ids?.length ? attached.question_ids : undefined, items: pinsToSend(pins) };
  };

  // MessageScroller pins each new question near the top, follows only from the bottom and keeps the place when earlier turns load above.
  const scroller = useRef<HTMLDivElement>(null);
  const { loadEarlier } = ask;
  const showEarlier = useCallback(async () => {
    await loadEarlier();
    // The last earlier turns loaded take "Show earlier" away with them: focus stays in the conversation.
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) scroller.current?.focus({ preventScroll: true });
    });
  }, [loadEarlier]);

  // Retry resumes the failed turn in place; a refusal says why, as a message that couldn't start does.
  const { retry: resume } = ask;
  const tryAgain = useCallback(
    async (turn: ShownTurn) => {
      setError(null);
      const tried = await resume(turn);
      if (!tried.ok) setError(tried.message);
    },
    [resume],
  );

  const start = useCallback(
    async function run(message: string, context: TurnContext, replaces?: string | null, mentions?: Mention[], files?: Outgoing): Promise<void> {
      setError(null);
      const sent = await send(message, context, replaces, mentions, files);
      if (!sent.ok) {
        setError(sent.message);
        setDraft((d) => d || message);
      }
      const waiting = next.current;
      if (!waiting) return;
      next.current = null;
      setQueued(null);
      if (sent.ok && queuedRunsAfter(sent.status)) return run(waiting.message, waiting.context, null, waiting.mentions, waiting.files);
      setDraft((d) => (d ? `${waiting.message}\n${d}` : waiting.message));
    },
    [send],
  );

  /** Sends a message now, or queues it behind the running turn; false when it can't go yet and stays in the field. */
  const dispatch = (message: string, context: TurnContext, mentions: Mention[], files?: Outgoing): boolean => {
    if (running) {
      // One message waits at a time: the field keeps the next words while "Queued" shows the first (a state, never a refusal; D-199).
      if (queued) {
        composer.current?.focus();
        return false;
      }
      // A turn this panel didn't start (the page reloaded mid-turn) has no stream here to queue behind.
      if (ask.link === "reconnecting") {
        setError(BUSY);
        return false;
      }
      queue({ message, context, mentions, files });
    } else void start(message, context, editing?.turn_id ?? null, mentions, files);
    return true;
  };

  const submit = () => {
    const message = draft.trim();
    // D-199: Send on an empty field is live and puts the person in the field; it needs no sentence.
    if (!message) return composer.current?.focus();
    // A file still going up: the message goes once it is stored (the effect below sends it).
    if (uploading(files)) return setSendWhenStored(true);
    const outgoing = filesToSend(files).length ? { ids: filesToSend(files), shown: shownFiles(files) } : undefined;
    // Only the people picked from "@" whose names are still in the words (the server resolves them again).
    if (!dispatch(message, contextNow(), mentionsIn(message, mentioned), outgoing)) return;
    setDraft("");
    // A pick rides on the message it was made in; a later message that only types the name mentions no one.
    setMentioned([]);
    setAttached({});
    // The files rode on this message; one not added has had its say.
    setFiles([]);
    setFileNote(null);
    setEditing(null);
    // The line about a pin that came off is about the last press; the pins themselves stay.
    setPinNote(null);
  };

  // Send pressed while a file was going up: once none is, the message goes as the person left it.
  const sendStored = useEffectEvent(() => {
    setSendWhenStored(false);
    submit();
  });
  useEffect(() => {
    if (sendWhenStored && !uploading(files)) sendStored();
  }, [sendWhenStored, files]);

  /** Files picked or dropped: each a chip at once, going up on its own, and said when stored or refused. */
  const attach = (picked: File[]) => {
    if (!canAttach || !picked.length) return;
    const taken = takeFiles(files, picked, () => crypto.randomUUID());
    setFiles((held) => [...held, ...taken.add]);
    setFileNote(taken.note);
    taken.add.forEach((chip, i) => {
      if (chip.state !== "uploading") return say(`${chip.name}: ${chip.message}`);
      void uploadFile(picked[i]).then((r) => {
        setFiles((held) => held.map((f) => (f.key !== chip.key ? f : r.ok ? { ...f, state: "ready", file_id: r.file_id, name: r.name, type: r.type, size_bytes: r.size_bytes } : { ...f, state: "not_added", message: r.message })));
        say(r.ok ? `Attached ${r.name}.` : `${chip.name}: ${r.message}`);
      });
    });
  };
  const dragHasFiles = (e: React.DragEvent) => canAttach && carriesFiles(e.dataTransfer?.types);

  // Today's Ask field: the person's press there sends their words as this conversation's turn, once, however often a panel mounts on it. Words that can't go yet come back to the field here.
  const sendOpening = useEffectEvent((message: string) => {
    if (dispatch(message, contextNow(), [])) setAttached({});
    else setDraft((d) => d || message);
  });
  useEffect(() => {
    const message = toSend(took);
    if (message) sendOpening(message);
  }, [took]);

  // A workflow from "/" sends its words exactly, naming itself so the server checks it's offered here.
  const runWorkflow = (w: WorkflowRow) => {
    if (!dispatch(w.says, { ...contextNow(), workflow: w.slash }, [])) return;
    setDraft("");
    setMentioned([]);
    setAttached({});
    setPinNote(null);
  };

  // The same actions every render, so a finished turn doesn't draw again while another streams.
  // A press that ran changed the page under the panel, and the top bar's Needs you dot: the server's copy is read again.
  const { press, undoTurn, decideChange, flagTurn } = ask;
  const pressCard = useCallback(
    async (card_id: string, decision: "accepted" | "rejected" | "fresh", edits?: Record<string, unknown>) => {
      // An always-human card's press carries the person's own fields and the records they kept.
      const pressed = await press(card_id, decision, edits);
      // A fresh card changes nothing on the page.
      if (pressed.ok && decision !== "fresh") {
        clearEvidenceCache();
        router.refresh();
      }
      return pressed;
    },
    [press, router],
  );
  // Undo this turn changes the page under the panel too, even when it stops part way.
  const takeBack = useCallback(
    async (turn_id: string) => {
      const undid = await undoTurn(turn_id);
      if (undid.reversed.length || undid.ok) {
        clearEvidenceCache();
        router.refresh();
      }
      return undid;
    },
    [undoTurn, router],
  );
  // Open wide: onto the canvas when full size has one, else over the conversation; from the panel it goes to full size first, by the press.
  const openWide = (block: TableBlock, turn: ShownTurn, opener: HTMLElement) => {
    setWide({ block, asked_at: turn.started_at, opener, settle: full, conversation: askId, awaitingFull: !full });
    if (!full) onSize("full", "click");
  };
  const latest = useRef({ start, tryAgain, contextNow, pressCard, takeBack, decideChange, flagTurn, say, openWide });
  useEffect(() => {
    latest.current = { start, tryAgain, contextNow, pressCard, takeBack, decideChange, flagTurn, say, openWide };
  });
  const actions = useMemo<TurnActions>(
    () => ({
      send: (message) => void latest.current.start(message, latest.current.contextNow()),
      retry: (turn) => void latest.current.tryAgain(turn),
      again: (turn) => void latest.current.start(turn.question, turn.context ?? latest.current.contextNow()),
      say: (line) => latest.current.say(line),
      edit: (turn) => {
        setEditing(turn);
        setDraft(turn.question);
        // An edited question is words only: a pick made for the first one doesn't carry into it.
        setMentioned([]);
        composer.current?.focus();
      },
      press: (card_id, decision, edits) => latest.current.pressCard(card_id, decision, edits),
      // The review refreshes the page under the panel itself once a decision lands.
      decideChange: (input) => latest.current.decideChange(input),
      undo: (turn_id) => latest.current.takeBack(turn_id),
      flag: (turn_id, note) => latest.current.flagTurn(turn_id, note),
      wide: (block, turn, opener) => latest.current.openWide(block, turn, opener),
    }),
    [],
  );

  const pickConversation = (id: string) => {
    // Added records belong to the conversation they were added in; an earlier one opens with none.
    if (id !== askId) {
      setPins([]);
      setPinNote(null);
    }
    void setAskId(id);
  };

  // Start your own leaves a teammate's shared conversation for a new one of the person's own; the composer it brings back takes focus.
  const ownNext = useRef(false);
  useEffect(() => {
    if (!ask.shared && ownNext.current) {
      ownNext.current = false;
      composer.current?.focus({ preventScroll: true });
    }
  }, [ask.shared]);

  const newConversation = () => {
    if (ask.shared) ownNext.current = true;
    void setAskId(NEW_CONVERSATION);
    setDraft("");
    setPins([]);
    setPinNote(null);
    setMentioned([]);
    setEditing(null);
    queue(null);
    setError(null);
    setWide(null);
    composer.current?.focus();
  };

  // The shell holds the page inert only while a table lies over it, never while the live page is the canvas.
  const covering = !!wide && !wide.awaitingFull && onCanvasNow;
  // Where there is no canvas ("two", the sheet), the table lies over the conversation instead.
  const overConversation = !!wide && !wide.awaitingFull && !onCanvasNow;
  useEffect(() => {
    onCanvas?.(covering);
  }, [covering, onCanvas]);
  useEffect(() => () => onCanvas?.(false), [onCanvas]);
  // D-193: pressing Full size where it has a canvas, on a conversation of the person's filed under an RFP and over a page on no
  // RFP (Today, Insights), puts that RFP's Overview on the canvas. Only the press moves the page; a key keeps it.
  const growFromPress = () => {
    const c = ask.conversation;
    if (!full && workspace === "three" && c?.rfp_id && c.rfp_name && !rfpIn(window.location.pathname)) {
      const q = new URLSearchParams([...new URLSearchParams(window.location.search)].filter(([k]) => k === "ask"));
      q.set("askv", "full");
      router.push(`/rfps/${encodeURIComponent(c.rfp_id)}/overview?${q}`);
      return;
    }
    onSize(full ? "dock" : "full", "click");
  };
  const wideView = (back: "page" | "conversation") =>
    wide && <WideBlock wide={wide} zone={zone} back={back} say={say} onEscape={() => (running ? void stop() : putAway())} onBack={putAway} />;

  // A turn whose question was edited folds into one line; the new turn stands in its place.
  const replaced = new Set(ask.turns.map((t) => t.replaces_turn_id).filter(Boolean));
  const questions = useMemo(() => askedBefore(ask.turns), [ask.turns]);
  const last = ask.turns.at(-1) ?? null;
  // The turn meter: a 2 px line under the header fills toward the turn's pause as the stream reports what it has spent.
  const working = ask.turns.findLast((t) => t.status === "running" && t.live);
  const metered = working && ask.pause_usd ? Math.min(1, working.spent_usd / ask.pause_usd) : 0;
  // At full size the conversation and the composer keep to a 620 px column in the middle.
  const column = full ? "px-[max(2rem,calc((100%-620px)/2))]" : "px-4";
  const rfpName = shell.rfpId && shell.rfpId === rfpIn(shell.path) ? shell.rfpName : null;
  const people = usePeople();
  const workflows = useWorkflows(shell.path);
  const { next: ghost, act: nextAct } = useGhost(shell.rfpId && shell.rfpId === rfpIn(shell.path) ? shell.rfpId : null, running);
  const page = [rfpName, title].filter(Boolean).join(" · ");

  return (
    <aside
      ref={panel}
      aria-label="Ask"
      tabIndex={-1}
      data-esc={esc !== null || undefined}
      onFocus={() => (inside.current = true)}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) inside.current = false;
      }}
      className="flex h-full min-w-0 bg-surface outline-none"
    >
      {columnShown && (
        <div ref={conversationsNav} className="contents">
          <ConversationsColumn
            version={`${ask.conversation?.conversation_id ?? ""}|${ask.conversation?.title ?? ""}|${ask.turns.length}`}
            current={ask.conversation?.conversation_id ?? null}
            rfpId={shell.rfpId && shell.rfpId === rfpIn(shell.path) ? shell.rfpId : null}
            zone={zone}
            onPick={pickConversation}
            onChanged={() => void ask.reload()}
            onDeleted={(id) => (id === ask.conversation?.conversation_id ? newConversation() : void ask.reload())}
          />
        </div>
      )}
      <div
        className="relative flex min-w-0 flex-1 flex-col"
        onDragEnter={(e) => {
          if (!dragHasFiles(e)) return;
          e.preventDefault();
          drags.current += 1;
          setDropping(true);
        }}
        onDragOver={(e) => {
          if (!dragHasFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={() => {
          if (!dropping) return;
          drags.current = Math.max(0, drags.current - 1);
          if (!drags.current) setDropping(false);
        }}
        onDrop={(e) => {
          if (!dragHasFiles(e)) return;
          e.preventDefault();
          drags.current = 0;
          setDropping(false);
          attach(Array.from(e.dataTransfer.files));
          composer.current?.focus({ preventScroll: true });
        }}
      >
        <div ref={live} aria-live="polite" className="sr-only" />
        {/* Under a table opened wide, the conversation leaves the tab order and the reading order; the live region stays out, so a wide Copy still says "Copied." */}
        <div inert={overConversation || undefined} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="relative flex h-11 shrink-0 items-center gap-1 border-b border-border pr-2 pl-4">
            <AgentMark className="size-4" />
            <ConversationHead conversation={ask.conversation} pageRfp={shell.rfpId && shell.rfpId === rfpIn(shell.path) ? shell.rfpId : null} />
            {!columnShown && (
              <Conversations
                open={listOpen}
                onOpenChange={setListOpen}
                current={ask.conversation?.conversation_id ?? null}
                rfpId={shell.rfpId && shell.rfpId === rfpIn(shell.path) ? shell.rfpId : null}
                zone={zone}
                onPick={pickConversation}
                onChanged={() => void ask.reload()}
                onDeleted={(id) => (id === ask.conversation?.conversation_id ? newConversation() : void ask.reload())}
              />
            )}
            <button type="button" onClick={newConversation} aria-label="New conversation" className={ICON_BUTTON}>
              <Plus aria-hidden className="size-4" />
            </button>
            <button type="button" onClick={growFromPress} aria-label={full ? "Back to the panel" : "Full size"} title={keys(full ? "Back to the panel (⌘⇧J)" : "Full size (⌘⇧J)")} className={ICON_BUTTON}>
              {full ? <Minimize2 aria-hidden className="size-4" /> : <Maximize2 aria-hidden className="size-4" />}
            </button>
            <button type="button" onClick={onClose} aria-label="Close Ask" title={keys("Close (⌘J)")} className={ICON_BUTTON}>
              <X aria-hidden className="size-4" />
            </button>
            <div aria-hidden className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden">
              <div className={cn("h-full origin-left bg-activity transition-[transform,opacity] duration-(--dur-3) ease-linear", !metered && "opacity-0")} style={{ transform: `scaleX(${metered})` }} />
            </div>
          </div>
          <Landing turns={ask.turns} running={running} />
          {ask.conversation?.marked_at && <p className="shrink-0 border-b border-border px-4 py-1.5 text-meta text-tertiary">Read the buyer&rsquo;s files · will not offer notes for everyone</p>}

          <MessageScrollerProvider autoScroll defaultScrollPosition="last-anchor">
            <MessageScroller className="flex-1">
              <MessageScrollerViewport ref={scroller} aria-label="Conversation" tabIndex={-1} className="outline-none">
                {ask.earlier && (
                  <div className={cn("flex justify-center", full ? "pt-8" : "pt-4", column)}>
                    <button type="button" onClick={() => void showEarlier()} className="rounded-xs text-meta text-muted-foreground hover:text-foreground focus-visible:focus-ring">
                      Show earlier turns
                    </button>
                  </div>
                )}
                {/* With earlier turns above, the log is only as tall as its turns, so "Show earlier" and the turns scroll as one. */}
                <MessageScrollerContent className={cn("gap-4", full ? "py-8" : "py-4", ask.earlier && "min-h-0", column)}>
                  {ask.turns.length === 0 && ask.missing ? (
                    <Missing message={ask.missing} />
                  ) : ask.turns.length === 0 ? (
                    <Empty
                      rfpName={rfpName}
                      rfpFullName={rfpName ? shell.rfpFullName : null}
                      moves={shell.askMoves}
                      act={nextAct}
                      viewer={viewer}
                      acts={ask.acts}
                      firstTime={shell.railConversations.length === 0}
                      personName={personName}
                      zone={zone}
                      onPick={(text) => {
                        setPicked(text);
                        setDraft(text);
                      }}
                    />
                  ) : (
                    ask.turns.map((t, i) =>
                      replaced.has(t.turn_id) ? (
                        // An edited question's turn keeps what it changed until it is undone (editing never reverses a write).
                        <MessageScrollerItem key={t.key ?? t.turn_id} messageId={t.key ?? t.turn_id} className="flex flex-col gap-1">
                          <Markers before={ask.turns[i - 1] ?? null} turn={t} zone={zone} />
                          <Marker>
                            <MarkerContent>Edited: {t.question}</MarkerContent>
                          </Marker>
                          <UndoTurn state={ask.undo[t.turn_id]} idle={!running} undo={() => actions.undo(t.turn_id)} />
                        </MessageScrollerItem>
                      ) : (
                        <Lands key={t.key ?? t.turn_id} turn={t}>
                          <Markers before={ask.turns[i - 1] ?? null} turn={t} zone={zone} />
                          <RecordsAsProvider name={personName ?? null}>
                          <TurnView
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
                            flag={ask.flags[t.turn_id]}
                            answered={ask.turns[i + 1]?.question ?? null}
                            actions={actions}
                            sharedBy={ask.shared?.by}
                          />
                          </RecordsAsProvider>
                        </Lands>
                      ),
                    )
                  )}
                  {ask.link === "reconnecting" && <p className="text-meta text-tertiary">Reconnecting. The turn is still running.</p>}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>

          {ask.shared ? (
            <SharedFooter by={ask.shared.by} column={column} full={full} onStart={newConversation} />
          ) : (
            <Composer
              full={full}
              column={column}
              page={page}
              viewer={viewer}
              running={running}
              error={error}
              busy={error === BUSY}
              spend={ask.spend}
              last={last}
              draft={draft}
              onDraft={setDraft}
              queued={queued}
              onUnqueue={() => queue(null)}
              attached={attached}
              pins={pins}
              pinNote={pinNote}
              onUnpin={(pin) => {
                setPins((t) => t.filter((p) => !(p.kind === pin.kind && p.id === pin.id)));
                setPinNote(null);
              }}
              onDetach={(what) => setAttached((a) => ({ ...a, [what]: undefined }))}
              files={files}
              fileNote={fileNote}
              canAttach={canAttach}
              onAttach={attach}
              onRemoveFile={(key) => {
                setFiles((held) => held.filter((f) => f.key !== key));
                setFileNote(null);
              }}
              waiting={sendWhenStored}
              editing={!!editing}
              editKeepsChanges={!!editing && (ask.undo[editing.turn_id]?.open ?? 0) > 0}
              onStopEditing={() => {
                setEditing(null);
                setDraft("");
                setMentioned([]);
              }}
              inputRef={composer}
              onSubmit={submit}
              onStop={() => void stop()}
              questions={questions}
              // D3: while the empty state offers the page's own act, that is the one next step on screen, so no ghost competes with it.
              ghost={ask.turns.length === 0 && nextAct ? null : ghost}
              people={people}
              onMention={(person) => setMentioned((m) => (m.some((p) => p.person_id === person.person_id) ? m : [...m, person]))}
              workflows={workflows}
              onWorkflow={runWorkflow}
              onGhost={(text) => {
                setPicked(text);
                setDraft(text);
              }}
            />
          )}
        </div>
        {overConversation && <div className="absolute inset-0 z-10">{wideView("conversation")}</div>}
        {dropping && <DropHere />}
      </div>
      {covering && canvas && createPortal(wideView("page"), canvas)}
    </aside>
  );
}

/** While files are held over the panel: a dashed edge and what letting go does. Pointer only; the paperclip is the keyboard's way. */
function DropHere() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-activity bg-surface">
      <Paperclip className="size-5 text-muted-foreground" />
      <p className="text-body font-semibold">Drop to attach</p>
      <p className="text-meta text-tertiary">Up to {FILES_PER_MESSAGE} files, {UPLOAD_LIMIT_MB} MB each</p>
    </div>
  );
}

const ICON_BUTTON = "inline-grid size-7 pointer-coarse:size-11 place-items-center rounded-sm text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring";

/**
 * A turn's place in the conversation, and the anchor MessageScroller pins its question to. A turn
 * that arrives while the panel is open lands (DESIGN.md Motion, "A turn lands": fade and a 4 px rise
 * over dur-2, the rise skipped under reduced motion); turns already there when it opens, and earlier
 * ones loaded above, don't.
 */
function Lands({ turn, children }: { turn: ShownTurn; children: React.ReactNode }) {
  const [lands] = useState(turn.live);
  return (
    // A hairline between turns groups each question with its answer (DESIGN.md Ask, turn rhythm).
    <MessageScrollerItem
      messageId={turn.key ?? turn.turn_id}
      scrollAnchor
      className={cn("border-t border-divider pt-4 first:border-t-0 first:pt-0 has-[[data-markers]]:border-t-0 has-[[data-markers]]:pt-0", lands && "animate-in fade-in-0 slide-in-from-bottom-1 duration-(--dur-2) ease-out-ui")}
    >
      {children}
    </MessageScrollerItem>
  );
}

/** DESIGN.md Ask "Markers": thin centred rules above a turn for a new day and a page the person moved to. */
function Markers({ before, turn, zone }: { before: ShownTurn | null; turn: ShownTurn; zone: string }) {
  const says = markersBefore(before, turn, zone, new Date());
  if (!says.length) return null;
  return (
    <div data-markers className="mb-4 flex flex-col gap-2">
      {says.map((words) => (
        <Marker key={words}>
          <MarkerContent>{words}</MarkerContent>
        </Marker>
      ))}
    </div>
  );
}

/**
 * D-190: in a teammate's shared conversation the composer's place says whose it is and that
 * it reads only, with one way on: a new conversation of the reader's own on this page, carrying
 * nothing from this one.
 */
function SharedFooter({ by, column, full, onStart }: { by: string; column: string; full: boolean; onStart: () => void }) {
  return (
    <div className={cn("flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border", full ? "py-4" : "py-3", column)}>
      <p className="min-w-0 text-meta text-pretty text-muted-foreground">Shared by {by} · read only</p>
      <Button size="sm" variant="outline" onClick={onStart}>
        Start your own
      </Button>
    </div>
  );
}

/** The conversation in the address isn't this person's, or its link is wrong. It says so in the server's one sentence, never the empty state, and asking goes on in a new one. */
function Missing({ message }: { message: string }) {
  return (
    <div className="my-auto flex flex-col gap-2 py-6">
      <p className="text-table text-pretty">{message}</p>
    </div>
  );
}

/**
 * The panel's header names the conversation, with the row's own marks (Pinned, Shared, as the
 * conversations list shows them) and, when it's filed under an RFP other than the page's, that
 * RFP's name as plain words. It carries no control: rename, pin and share live on the row.
 */
export function ConversationHead({ conversation, pageRfp }: { conversation: ConversationRow | null; pageRfp: string | null }) {
  const title = conversation?.title ?? "Signet";
  const elsewhere = conversation?.rfp_id && conversation.rfp_id !== pageRfp ? conversation.rfp_name : null;
  return (
    <div className="ml-1 flex min-w-0 flex-1 items-center gap-1.5">
      <h2 title={conversation?.title ?? undefined} className="min-w-0 truncate text-table font-semibold">
        {title}
      </h2>
      {conversation?.pinned_at && (
        <span data-mark="pinned" className="inline-flex shrink-0">
          <PinIcon aria-hidden className="size-3 text-tertiary" />
          <span className="sr-only">Pinned</span>
        </span>
      )}
      {conversation?.shared_at && (
        <span data-mark="shared" className="inline-flex shrink-0">
          <Users aria-hidden className="size-3 text-tertiary" />
          <span className="sr-only">Shared</span>
        </span>
      )}
      {/* The title keeps its width first; the RFP name takes only what's left. */}
      {elsewhere && <span data-mark="rfp" className="min-w-0 flex-1 basis-0 truncate text-meta text-tertiary">{elsewhere}</span>}
    </div>
  );
}

function Empty({
  rfpName,
  rfpFullName,
  moves: pageMoves,
  act,
  viewer,
  acts,
  firstTime,
  personName,
  zone,
  onPick,
}: {
  rfpName: string | null;
  rfpFullName?: string | null;
  moves?: string[] | null;
  /** D3: the page's own next act, in the app's words (`pageAct`), or null. */
  act?: string | null;
  viewer: boolean;
  acts: boolean;
  /** No conversation yet: the note on what Ask does shows until the person's first turn (rule 17). */
  firstTime: boolean;
  personName?: string;
  zone: string;
  onPick: (text: string) => void;
}) {
  const greeting = useGreeting(personName, zone);
  // A page with its own suggestions (D-193: the Overview's) gives them; elsewhere, the RFP's or the app's.
  const asks = pageMoves?.length
    ? pageMoves
    : rfpName
    ? ["Where does this RFP stand?", "Which questions still need an answer?", "What is due this week?"]
    : ["What needs me today?", "Which RFPs are due next?", viewer ? "How have we answered SOC 2 questions before?" : "What is waiting on my review?"];
  // D3: where the page has a next act Ask can take for the person, it comes first and the questions keep two places.
  const moves = act ? [act, ...asks.filter((m) => m !== act).slice(0, 2)] : asks;
  return (
    // D-228: centred in the panel's height so it breathes away from the composer; the words stay left-aligned.
    <div className="@container my-auto flex flex-col gap-3 py-6">
      {/* D-228: Signet's mark, which says hello when a click opens Ask (the shell's greetMark), and the person's greeting. */}
      <AgentMark className="size-8" greet />
      {greeting && <p className="-mb-2 text-table text-muted-foreground">{greeting}</p>}
      <p className="text-title font-semibold text-balance">
        {rfpName ? (
          <>
            What should we do on {/* The short name in the dock; the whole name where the column has room for it (full size). */}
            <span className={cn(rfpFullName && rfpFullName !== rfpName && "@xl:hidden")}>{rfpName}</span>
            {rfpFullName && rfpFullName !== rfpName && <span className="hidden @xl:inline">{rfpFullName}</span>}?
          </>
        ) : (
          "What should we look at?"
        )}
      </p>
      {/* The suggestions wrap rather than run under the pane's edge. */}
      <Suggestions aria-label={act ? "Suggestions" : "Suggested questions"} className="w-full flex-wrap">
        {moves.map((m) => (
          <Suggestion key={m} suggestion={m} onPick={onPick} />
        ))}
      </Suggestions>
      {firstTime && (
        <p className="text-meta text-tertiary">
          {acts
            ? "Signet reads the app as you and answers with its sources. It changes something only when you ask, and a change it cannot undo waits on a card for you to press."
            : "Signet reads the app as you, answers with its sources, and changes nothing."}
        </p>
      )}
    </div>
  );
}

/**
 * D-228: "Good evening, Connor", from the person's first name and the hour in the app's time zone.
 * The server can't know the hour the person reads it at, so it draws no greeting and the client adds it.
 */
export function greetingFor(personName: string | undefined, zone: string, now: Date): string | null {
  const first = personName?.trim().split(/\s+/)[0];
  if (!first) return null;
  const hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: zone }).format(now));
  return `${hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"}, ${first}`;
}

const noChange = () => () => {};

function useGreeting(personName: string | undefined, zone: string): string | null {
  return useSyncExternalStore(
    noChange,
    () => greetingFor(personName, zone, new Date()),
    () => null,
  );
}
