"use client";

import { FileText, Paperclip, Square, X } from "lucide-react";
import { useId, useRef, useState, type RefObject } from "react";
import { useZone } from "@/components/shell/zone";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { MySpend } from "@/lib/ask/spend";
import { usd, usdFine, usdGrouped } from "@/lib/format/money";
import { cn } from "@/lib/utils";
import { fileMeta, type ComposerFile } from "./attach";
import { ComposerMenu } from "./composer-menu";
import { SendButton } from "./send-button";
import { SpendRing } from "./context-ring";
import { insertName, peopleFor, typingAt, type Person } from "./mentions";
import { QueueItem, QueueItemAction, QueueItemActions, QueueItemContent, QueueItemIndicator, QueueList } from "./queue";
import { caretAtEdge, composerKey, recall, type Recalled } from "./recall";
import type { ShownTurn } from "./use-ask";
import type { Pin } from "./open-ask";
import { PinLink } from "./pin-chip";
import { KIND_WORD } from "./tray";
import { workflowsMatching, type WorkflowRow } from "./workflows";

/** Send and Stop's shared place: a cross-fade, never a pulse. The global reduced-motion rule keeps opacity fades, so the swap sets its own duration to zero there. */
const SWAP = "absolute right-1.5 bottom-1.5 transition-[opacity,scale] duration-(--dur-1) ease-out-ui motion-reduce:duration-0";

/** What openAsk carried along with the next message: a selection on the page, questions picked. */
export interface Attached {
  selection?: string;
  question_ids?: string[];
}

/**
 * Ask's composer: what the next message is about (the page, a selection, the questions picked,
 * the question being edited), the message waiting as "Next", the field, Send or Stop, and the
 * spend line. The panel keeps every piece of state; this draws it and reports presses.
 */
export function Composer({
  full,
  column,
  page,
  viewer,
  running,
  error,
  busy,
  spend,
  last,
  draft,
  onDraft,
  queued,
  onUnqueue,
  attached,
  onDetach,
  pins,
  pinNote,
  onUnpin,
  files,
  fileNote,
  canAttach,
  onAttach,
  onRemoveFile,
  waiting,
  editing,
  editKeepsChanges,
  onStopEditing,
  inputRef,
  onSubmit,
  onStop,
  questions,
  ghost,
  onGhost,
  people,
  onMention,
  workflows,
  onWorkflow,
}: {
  full: boolean;
  /** The class that keeps the full-size composer to the conversation's column. */
  column: string;
  /** The page the message is about, as its chip says it. */
  page: string;
  viewer: boolean;
  running: boolean;
  error: string | null;
  /** The error is the server's busy sentence: news, not a failure. */
  busy: boolean;
  spend: MySpend | null;
  last: ShownTurn | null;
  draft: string;
  onDraft: (draft: string) => void;
  queued: { message: string } | null;
  onUnqueue: () => void;
  attached: Attached;
  onDetach: (what: keyof Attached) => void;
  /** The records added with "Add to Ask", each a chip with its own remove. */
  pins: readonly Pin[];
  /** Said once in the chip row when a ninth pin made the oldest come off; plain text, no live region. */
  pinNote: string | null;
  onUnpin: (pin: Pin) => void;
  /** D-218: files attached to the next message, each a chip with its own remove; going up, stored, or not added with the sentence why. */
  files: readonly ComposerFile[];
  /** Said once under the chips when a pick held more files than a message carries. */
  fileNote: string | null;
  /** Whether the person can attach a file: Ask may act for them. */
  canAttach: boolean;
  onAttach: (files: File[]) => void;
  onRemoveFile: (key: string) => void;
  /** Send was pressed while a file was still going up: the message goes once it is stored. */
  waiting: boolean;
  editing: boolean;
  /** The question being edited had an answer that changed things, which editing keeps. */
  editKeepsChanges: boolean;
  onStopEditing: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onSubmit: () => void;
  onStop: () => void;
  /** The conversation's questions so far, oldest first, for ↑ and ↓ (recall.ts). */
  questions: readonly string[];
  /** The ghost next move, the app's own sentence; shown in an empty box, taken by Tab or a press, never sent by Enter. */
  ghost: string | null;
  onGhost: (text: string) => void;
  /** Everyone on People, for "@"; null until read. */
  people: readonly Person[] | null;
  /** A person picked from "@" into the words: only the person's own pick makes a mention. */
  onMention: (person: Person) => void;
  /** The workflows "/" offers on this page; null until read. */
  workflows: readonly WorkflowRow[] | null;
  /** A workflow taken from "/": its words are sent as they are, by a press or Enter, never by Tab. */
  onWorkflow: (workflow: WorkflowRow) => void;
}) {
  const [recalled, setRecalled] = useState<Recalled | null>(null);
  const [lift, setLift] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const stopping = running && !draft.trim();
  const shown = ghost && !draft && !running && !editing ? ghost : null;
  const ghostId = useId();
  // The "@" and "/" menus, read from the words before the caret. Esc closes one until the words change.
  const menuId = useId();
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [closedOn, setClosedOn] = useState<string | null>(null);
  const typing = typingAt(draft, caret);
  const open = typing && closedOn !== draft ? typing : null;
  const menu = open?.menu === "@" && people ? open : null;
  // A workflow is a message of its own, so editing a question offers none.
  const slash = open?.menu === "/" && workflows && !editing ? open : null;
  const matches = menu && people ? peopleFor(people, menu.query) : [];
  const flows = slash && workflows ? workflowsMatching(workflows, slash.query) : [];
  const rows = menu ? matches.length : flows.length;
  const at = Math.min(active, Math.max(0, rows - 1));
  const take = (field: HTMLTextAreaElement, i: number) => {
    if (slash) {
      setActive(0);
      return onWorkflow(flows[i]);
    }
    const person = matches[i];
    if (!menu || !person) return;
    const put = insertName(draft, menu, caret, person.name);
    onMention(person);
    onDraft(put.text);
    setCaret(put.caret);
    setActive(0);
    requestAnimationFrame(() => field.setSelectionRange(put.caret, put.caret));
  };
  return (
    <form
      className={cn("flex shrink-0 flex-col gap-2 border-t border-border", full ? cn("pt-3 pb-5", column) : "p-3")}
      onSubmit={(e) => {
        e.preventDefault();
        // The hand-off plays for a new turn only, never for "Send next" while Signet is still working.
        if (!running && (draft.trim() || files.length)) setLift((n) => n + 1);
        onSubmit();
      }}
    >
      {queued && (
        <QueueList aria-label="Waiting to send">
          <QueueItem>
            <QueueItemIndicator />
            <span className="shrink-0 text-tertiary">Queued</span>
            <QueueItemContent>{queued.message}</QueueItemContent>
            <QueueItemActions>
              <QueueItemAction aria-label="Do not send it" onClick={onUnqueue}>
                <X aria-hidden className="size-3.5" />
              </QueueItemAction>
            </QueueItemActions>
          </QueueItem>
        </QueueList>
      )}
      <div className="flex flex-wrap gap-1.5">
        {page && <Chip>{page}</Chip>}
        {pins.map((pin) => (
          <Chip key={`${pin.kind}:${pin.id}`} onRemove={() => onUnpin(pin)} label={`Remove ${KIND_WORD[pin.kind]} · ${pin.label}`}>
            <PinLink pin={pin} />
          </Chip>
        ))}
        {attached.selection && (
          <Chip onRemove={() => onDetach("selection")} label="Remove the selection">
            <span className="font-reading italic">&ldquo;{attached.selection.length > 48 ? `${attached.selection.slice(0, 47).trimEnd()}…` : attached.selection}&rdquo;</span>
          </Chip>
        )}
        {attached.question_ids?.length ? (
          <Chip onRemove={() => onDetach("question_ids")} label="Remove the questions">
            {attached.question_ids.length === 1 ? "1 question" : `${attached.question_ids.length} questions`}
          </Chip>
        ) : null}
        {files.map((f) => (
          <FileChip key={f.key} file={f} onRemove={() => onRemoveFile(f.key)} />
        ))}
        {editing && (
          <Chip onRemove={onStopEditing} label="Stop editing">
            Editing your question
          </Chip>
        )}
      </div>
      {pinNote && <p className="text-meta text-tertiary">{pinNote}</p>}
      {files.map((f) =>
        f.state === "not_added" ? (
          <p key={f.key} role="alert" className="text-meta text-muted-foreground">
            <span className="text-foreground">{f.name}</span>: {f.message}
          </p>
        ) : null,
      )}
      {fileNote && <p className="text-meta text-tertiary">{fileNote}</p>}
      {editing && editKeepsChanges && <p className="text-meta text-tertiary">Its answer changed things. Editing keeps them; Undo this turn takes them back.</p>}
      <div className="relative">
        {menu && (
          <ComposerMenu
            id={menuId}
            label="People"
            rows={matches.map((p) => ({ key: p.person_id, words: p.name }))}
            active={at}
            empty="No one on People by that name."
            onPick={(i) => inputRef.current && take(inputRef.current, i)}
            onActive={setActive}
          />
        )}
        {slash && (
          <ComposerMenu
            id={menuId}
            label="Workflows"
            rows={flows.map((w) => ({ key: w.slash, words: w.slash, detail: w.label }))}
            active={at}
            empty={workflows?.length ? "No workflow by that name here." : "No workflows on this page."}
            onPick={(i) => inputRef.current && take(inputRef.current, i)}
            onActive={setActive}
          />
        )}
        <Textarea
          ref={inputRef}
          data-dock-focus
          aria-label="Your question"
          value={draft}
          onChange={(e) => {
            onDraft(e.target.value);
            setCaret(e.target.selectionStart);
            setActive(0);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          // A textarea keeps its own textbox role (a combobox role isn't allowed on it); the textbox still names the
          // open menu and its active row, so a screen reader follows ↑ and ↓ through the list.
          aria-autocomplete="list"
          aria-controls={menu || slash ? menuId : undefined}
          aria-activedescendant={(menu || slash) && rows ? `${menuId}-${at}` : undefined}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
            // An open menu takes its keys first: Esc closes it (and only it), ↑ and ↓ move, Enter picks.
            if (menu || slash) {
              if (e.key === "Escape") {
                e.preventDefault();
                setClosedOn(draft);
                return;
              }
              if ((e.key === "ArrowUp" || e.key === "ArrowDown") && rows) {
                e.preventDefault();
                setActive((at + (e.key === "ArrowDown" ? 1 : rows - 1)) % rows);
                return;
              }
              // Tab puts a name in the words; a workflow sends, so only Enter (or a press) takes one.
              if ((e.key === "Enter" || (e.key === "Tab" && menu)) && rows) {
                e.preventDefault();
                take(e.currentTarget, at);
                return;
              }
            }
            const act = composerKey(e.key, !!shown);
            if (act === "ghost" && shown) {
              e.preventDefault();
              onGhost(shown);
              return;
            }
            if (act === "recall") {
              const key = e.key === "ArrowUp" ? "up" : "down";
              const field = e.currentTarget;
              const step = caretAtEdge(draft, field.selectionStart, field.selectionEnd, key) ? recall(questions, recalled, draft, key) : undefined;
              if (!step) return;
              e.preventDefault();
              setRecalled(step.at);
              onDraft(step.draft);
              // The caret goes to the end, where ↑ and ↓ step on again from a one-line question.
              requestAnimationFrame(() => field.setSelectionRange(step.draft.length, step.draft.length));
              return;
            }
            if (act !== "send") return;
            e.preventDefault();
            onSubmit();
          }}
          placeholder={shown ? "" : viewer ? "Ask Signet about any RFP" : "Ask Signet, or say what to do"}
          aria-describedby={shown ? ghostId : undefined}
          rows={2}
          maxLength={8_000}
          className={cn("max-h-48 resize-none rounded-lg text-body", canAttach ? "pr-20" : "pr-11")}
        />
        {shown && (
          <>
            <span id={ghostId} className="sr-only">
              Suggestion: {shown}, Tab to use it
            </span>
            <div aria-hidden className={cn("pointer-events-none absolute inset-x-0 top-0 flex items-start gap-2 px-2.5 py-2 text-body text-muted-foreground", canAttach ? "pr-20" : "pr-11")}>
              <span className="line-clamp-2 min-w-0">{shown}</span>
              <button type="button" tabIndex={-1} onClick={() => onGhost(shown)} className="pointer-events-auto relative mt-0.5 shrink-0 rounded-xs focus-visible:focus-ring pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-3">
                <kbd className="kbd pointer-coarse:hidden">Tab</kbd>
                <span className="hidden rounded-xs border border-border px-1.5 text-meta pointer-coarse:inline">Use</span>
              </button>
            </div>
          </>
        )}
        {canAttach && (
          <>
            {/* The picker is the browser's own; the paperclip is a button, so Enter and Space open it from the keyboard. */}
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              tabIndex={-1}
              onChange={(e) => {
                onAttach(Array.from(e.currentTarget.files ?? []));
                e.currentTarget.value = "";
              }}
            />
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button type="button" size="icon-sm" variant="ghost" aria-label="Attach a file" onClick={() => picker.current?.click()} className="absolute right-10 bottom-2 text-muted-foreground pointer-coarse:right-11.5 pointer-coarse:size-8">
                    <Paperclip aria-hidden className="size-4" />
                  </Button>
                }
              />
              <TooltipContent side="top">Attach a file, or drop it on Ask</TooltipContent>
            </Tooltip>
          </>
        )}
        {/* Send and Stop share one place and cross-fade; under reduced motion they swap at once. The one not shown is inert. */}
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Stop (Esc)"
          onClick={onStop}
          inert={!stopping}
          className={cn(SWAP, "rounded-full after:absolute after:-inset-1 pointer-coarse:size-8 pointer-coarse:after:-inset-1.5", !stopping && "opacity-0")}
        >
          <Square aria-hidden className="size-3 fill-current" />
        </Button>
<SendButton ready={!!draft.trim() || files.length > 0} running={running} lift={lift} inert={stopping} className={cn(SWAP, stopping && "opacity-0")} />
      </div>
      {waiting && (
        <p role="status" className="text-meta text-muted-foreground">
          Sends once the file is uploaded.
        </p>
      )}
      {error && (
        // A turn still answering is news, not a failure; anything else on this line is an alert.
        <p role={busy ? "status" : "alert"} className="text-meta text-muted-foreground">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2 text-meta text-tertiary">
        {viewer && <span>Read-only</span>}
        {spend && <Spend spend={spend} turn={last} />}
      </div>
    </form>
  );
}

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

/** A file on the next message: its name, then its size, "Uploading…" while it goes up, or "Not added" with the sentence why under the chips. */
function FileChip({ file, onRemove }: { file: ComposerFile; onRemove: () => void }) {
  const notAdded = file.state === "not_added";
  return (
    <span
      aria-busy={file.state === "uploading" || undefined}
      className={cn("inline-flex max-w-full min-w-0 items-center gap-1 rounded-xs border px-1.5 py-0.5 text-meta text-muted-foreground", notAdded ? "border-dashed border-border-strong" : "border-border")}
    >
      <FileText aria-hidden className="size-3 shrink-0" />
      <span className={cn("min-w-0 truncate", !notAdded && "text-foreground")}>{file.name}</span>
      <span className="shrink-0 text-tertiary tabular-nums">{notAdded ? "Not added" : fileMeta(file)}</span>
      <button type="button" aria-label={`Remove ${file.name}`} onClick={onRemove} className="-mr-0.5 inline-grid size-4 shrink-0 place-items-center rounded-xs hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
        <X aria-hidden className="size-3" />
      </button>
    </span>
  );
}

/** D-182. "AI spend", not "Ask spend": the allowance counts everything the person starts. */
function Spend({ spend, turn }: { spend: MySpend; turn: ShownTurn | null }) {
  const zone = useZone();
  // A super admin's allowance is a day's and comes back at midnight (D-207); a writer's comes back on Monday.
  const resets = spend.period === "day" ? "at midnight" : new Date(spend.resets_at).toLocaleDateString("en-US", { weekday: "long", timeZone: zone });
  const line = (
    <span className={cn("ml-auto inline-flex items-center gap-1.5 tabular-nums", spend.this_week_usd >= spend.allowance_usd && "text-muted-foreground")}>
      <SpendRing used={spend.this_week_usd} allowance={spend.allowance_usd} />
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
          <span>{spend.period === "day" ? "Your AI spend today" : "Your AI spend this week"}</span>
          <span className="tabular-nums">
            {usd(spend.this_week_usd)} of {usdGrouped(spend.allowance_usd)}
          </span>
        </span>
        <span>Resets {resets}</span>
      </TooltipContent>
    </Tooltip>
  );
}

