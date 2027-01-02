"use client";

import { Fragment, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { MoreMenu } from "@/components/tsi/more-menu";
import { RichBlocks } from "@/components/tsi/rich-text";
import { useActsIfAny } from "@/components/write/answer-acts";
import { useHeld, useUndo } from "@/components/shell/undo";
import { useUnsavedGuard } from "@/components/tsi/unsaved-guard";
import { leavesAnswer } from "@/lib/write/leaves-answer";
import type { GuessView } from "@/lib/write/best-guess-view";
import { cn } from "@/lib/utils";

type Said = { ok: boolean; message?: string; error?: string };
type Proposed = { proposed: { change_id: string; label: string } } | { left: { label: string; why: string } } | { ok: false; message?: string; error?: string };
export type Decide = (rfp_id: string, sent: { change_id: string; decision: "accepted" | "rejected"; edited_text?: string; seen_version?: number }) => Promise<Said>;
export type Write = (rfp_id: string, requirement_id: string) => Promise<Proposed>;

const BLANK = /(\[To confirm:[^\]\n]*\])/i;
const isBlank = (s: string) => /^\[To confirm:/i.test(s);
const questionOf = (s: string) => s.replace(/^\[To confirm:\s*/i, "").replace(/\]$/, "").trim();
const count = (n: number) => (n === 1 ? "1 blank" : `${n} blanks`);

function said(r: Proposed): { ok: boolean; message: string } {
  if ("proposed" in r) return { ok: true, message: "The best guess is ready. Read it below and keep it, or remove it." };
  if ("left" in r) return { ok: false, message: r.left.why };
  return { ok: false, message: r.message ?? r.error ?? "Nothing was written." };
}

/**
 * D-423. "Write a best guess": one press, its cost beside it. The guess comes back as a proposed
 * change below the answer; nothing reaches the answer until a person keeps it.
 */
export function WriteBestGuess({ rfpId, requirementId, cost, write, label = "Write a best guess" }: { rfpId: string; requirementId: string; cost: string | null; write: Write; label?: string }) {
  const [pending, start] = useTransition();
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <Button
        size="sm"
        variant="secondary"
        pending={pending}
        onClick={() =>
          start(async () => {
            const r = said(await write(rfpId, requirementId));
            if (r.ok) toast(r.message);
            else toast.error(r.message);
          })
        }
      >
        {label}
      </Button>
      {cost && <span className="text-meta text-muted-foreground">{cost}</span>}
    </span>
  );
}

/** What the library does not cover, said on every draft (free), with the act that fills it. */
export function LibraryGap({ parts, children }: { parts: string[]; children?: React.ReactNode }) {
  if (!parts.length) return null;
  return (
    <section aria-label="What the library does not cover" className="flex flex-col gap-2 rounded-sm bg-surface-subtle px-4 py-3 text-table text-pretty">
      <p className="text-muted-foreground">The library does not cover {parts.length === 1 ? "this part" : "these parts"}:</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {parts.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ul>
      {children && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{children}</div>}
    </section>
  );
}

/** One blank, as a chip: its question, and a likely value only where an approved TSI-wide entry states one. */
function Blank({ text, likely, use }: { text: string; likely: GuessView["blanks"][number]["likely"]; use: ((value: string) => void) | null }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLSpanElement>(null);
  const q = questionOf(text);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* A span, not a button: a button wraps as one block, and a blank must stay inline, its highlight following the lines. */}
      <PopoverTrigger
        nativeButton={false}
        render={
          <span
            ref={trigger}
            data-blank=""
            role="button"
            tabIndex={0}
            className="cursor-pointer rounded-[2px] bg-gov-unverified-bg px-1 text-foreground shadow-[inset_0_-1.5px_0_var(--gov-unverified)] [box-decoration-break:clone] focus-visible:focus-ring"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.stopPropagation()}
          />
        }
      >
        {q}
      </PopoverTrigger>
      <PopoverContent align="start" finalFocus={trigger} className="flex w-80 flex-col gap-2 text-table text-pretty">
        <p>{q}</p>
        {likely ? (
          <>
            <p>
              <span className="text-muted-foreground">Likely: </span>
              {likely.value}
            </p>
            <p className="text-meta text-muted-foreground">
              From the library entry &ldquo;{likely.from}&rdquo;{likely.dated ? `, last reviewed ${likely.dated}` : ""}. Check it holds for this answer.
            </p>
            {use && (
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    use(likely.value);
                    setOpen(false);
                  }}
                >
                  Use this
                </Button>
              </div>
            )}
          </>
        ) : (
          <p className="text-meta text-muted-foreground">No library entry states this. An expert fills it.</p>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The guess's words in the answer's own type: "# " lines are its parts' headings (D-424), blanks are chips. */
function GuessWords({ words, blanks, use }: { words: string; blanks: GuessView["blanks"]; use: ((blank: string, value: string) => void) | null }) {
  const likely = new Map(blanks.map((b) => [b.question, b.likely] as const));
  // The blank is an inline span, so the mark after it (a full stop) has no break before it and stays on its line.
  const leaf = (text: string, key: string) =>
    text.split(BLANK).map((piece, k) =>
      isBlank(piece) ? <Blank key={`${key}-${k}`} text={piece} likely={likely.get(questionOf(piece)) ?? null} use={use ? (v) => use(piece, v) : null} /> : <Fragment key={`${key}-${k}`}>{piece}</Fragment>,
    );
  return (
    <div className="reading flex flex-col gap-4 text-reading text-pretty">
      <RichBlocks text={words} leaf={leaf} blockClassName="" />
    </div>
  );
}

/**
 * D-423. A best guess waiting for a person, below the answer. One primary act, Keep, records the
 * words as this person's edit. More holds Ask an expert (every blank as one question) and Remove.
 * With no answer yet, Keep is quiet (`quiet`), so Draft this answer stays the one primary.
 * A click on the words edits them before keeping. Keep, Use this and Remove are a person's acts,
 * never Ask's (D-269).
 */
export function BestGuessBlock({
  rfpId,
  requirementId,
  guess,
  me,
  cost,
  canWrite,
  decide,
  write,
  quiet = false,
}: {
  rfpId: string;
  requirementId: string;
  guess: GuessView;
  me: string;
  cost: string | null;
  canWrite: boolean;
  decide: Decide;
  write: Write;
  quiet?: boolean;
}) {
  // On the Document page there is no Ask an expert sheet: Edit in the row's More opens the answer, where it is.
  const ask = useActsIfAny()?.ask ?? null;
  const [words, setWords] = useState(guess.words);
  const [editing, setEditing] = useState(false);
  const { hold } = useUndo();
  const heldKey = `guess:${guess.change_id}`;
  const held = useHeld(heldKey);
  const [heldAs, setHeldAs] = useState<"accepted" | "rejected">("accepted");
  useUnsavedGuard(!held && !guess.stale && words !== guess.words, "Discard your changes to the best guess?", leavesAnswer);
  const left = words.match(new RegExp(BLANK.source, "gi")) ?? [];

  if (guess.stale) {
    return (
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-table text-muted-foreground">
        The answer changed since the best guess was written, so it was set aside.
        {canWrite && <WriteBestGuess rfpId={rfpId} requirementId={requirementId} cost={cost} write={write} label="Write it again" />}
      </p>
    );
  }

  // D-522: Keep and Remove wait UNDO_MS before they are written (D-100): the toast offers Undo, which cancels the write.
  const run = (decision: "accepted" | "rejected") => {
    const base = guess.base_text;
    const edited = words.trim() !== guess.words.trim() ? (base.trim() ? `${base.trimEnd()}\n\n${words.trim()}` : words.trim()) : undefined;
    const blanks = left.length ? ` Fill ${left.length === 1 ? "its blank" : `its ${left.length} blanks`} before the bid goes out.` : "";
    setHeldAs(decision);
    hold({
      key: heldKey,
      message: decision === "accepted" ? `Kept as your edit.${blanks}` : "Best guess removed",
      commit: async () => {
        const r = await decide(rfpId, { change_id: guess.change_id, decision, edited_text: decision === "accepted" && edited ? edited : undefined, seen_version: guess.base_version || undefined });
        return { ok: r.ok, message: r.message ?? r.error ?? (r.ok ? "" : "Nothing changed.") };
      },
    });
  };

  if (held) return <p className="flex min-h-8 items-center text-table text-muted-foreground">{heldAs === "accepted" ? "Keeping the best guess. Undo keeps it waiting." : "Removing the best guess. Undo keeps it waiting."}</p>;

  return (
    <section aria-label="Best guess" className="flex flex-col gap-3 rounded-sm border border-dashed border-gov-unverified px-5 py-4">
      <p className="text-meta text-muted-foreground">Best guess · not from the library · {count(left.length)}</p>
      {editing ? (
        <Textarea aria-label="The best guess's words" value={words} onChange={(e) => setWords(e.target.value)} autoFocus className="min-h-40" />
      ) : (
        <div
          role={canWrite ? "button" : undefined}
          tabIndex={canWrite ? 0 : undefined}
          aria-label={canWrite ? "Edit the best guess" : undefined}
          className={cn(canWrite && "cursor-text rounded-xs focus-visible:focus-ring")}
          // A press on a blank opens its question, never the editor.
          onClick={(e) => canWrite && !(e.target as HTMLElement).closest("[data-blank]") && setEditing(true)}
          onKeyDown={(e) => canWrite && e.key === "Enter" && e.target === e.currentTarget && setEditing(true)}
        >
          <GuessWords words={words} blanks={guess.blanks} use={canWrite ? (blank, value) => setWords((w) => w.replace(blank, value)) : null} />
        </div>
      )}
      {canWrite && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button size="sm" variant={quiet ? "secondary" : "default"} onClick={() => run("accepted")}>
            Keep
          </Button>
          <span className="text-meta text-muted-foreground">Records as {me}</span>
          <span className="flex-1" />
          {editing && (
            <Button size="sm" variant="ghost" onClick={() => (setWords(guess.words), setEditing(false))}>
              Undo edits
            </Button>
          )}
          <MoreMenu>
            {left.length > 0 && ask && <DropdownMenuItem onClick={() => ask({ question: left.map(questionOf).join(" ") })}>Ask an expert about the blanks</DropdownMenuItem>}
            <DropdownMenuItem onClick={() => run("rejected")}>Remove the best guess</DropdownMenuItem>
          </MoreMenu>
        </div>
      )}
    </section>
  );
}
