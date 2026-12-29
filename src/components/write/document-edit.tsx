"use client";

import { useRouter } from "next/navigation";
import { useCallback, useId, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { useKeys } from "@/components/shell/keymap";
import { useDiscardConfirm } from "@/components/tsi/discard-confirm";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { usePaper } from "@/components/tsi/paper";
import { useFigures } from "@/components/exhibits/figure-slot";
import { SubmitButton } from "@/components/tsi/submit-button";
import { useUnsavedGuard } from "@/components/tsi/unsaved-guard";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { FIX_MARKED_HEADING, plainText } from "@/lib/text/rich";
import { citationAtoms, stripMarkers, type MarkTone } from "@/lib/write/citations";
import { editorMarks } from "./answer-body";
import { SavedFirstNotice, type SavedFirstShown } from "./saved-first-notice";
import { sameWords } from "@/lib/write/saved-first-parts";

type Save = (formData: FormData) => Promise<ReviewActionResult>;

/**
 * Edit an answer where it sits on the Document, without leaving the page.
 * The same editor and the same save as Answers (`saveEdit`): the words become the next version,
 * an approved answer goes back to review, and the checks read the new words by themselves.
 */
export function DocumentEdit({
  label,
  responseItemId,
  text,
  version,
  approved,
  sourceSet,
  flagged,
  save,
  onDone,
}: {
  label: string;
  responseItemId: string;
  text: string;
  version: number;
  approved: boolean;
  sourceSet: ReadonlyArray<{ content_item_id: string; rank: number }> | null;
  /** The checks' marks the page shows on these words, kept while they are edited. */
  flagged?: ReadonlyArray<{ phrase: string; tone: MarkTone; detail?: string }>;
  save: Save;
  onDone: () => void;
}) {
  const router = useRouter();
  const id = useId();
  const [words, setWords] = useState(text);
  // D-430: the version this edit opened, kept here while editing, never taken from the page's newest props.
  const [base] = useState({ response_item_id: responseItemId, text });
  const [savedFirst, setSavedFirst] = useState<SavedFirstShown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [headingProblem, setHeadingProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const atoms = useMemo(() => citationAtoms(sourceSet), [sourceSet]);
  const marks = useMemo(() => editorMarks(flagged), [flagged]);
  const dirty = words !== base.text;
  const next = (savedFirst?.version ?? version) + 1;

  const submit = useCallback(() => {
    // D-425: a heading that would come back as words is refused before anything else; the edits stay.
    if (headingProblem) return setError(FIX_MARKED_HEADING);
    if (!dirty && !savedFirst) return onDone();
    if (pending) return;
    setError(null);
    const fd = new FormData();
    fd.set("response_item_id", savedFirst?.response_item_id ?? base.response_item_id);
    fd.set("response_text", words);
    start(async () => {
      const r = await save(fd);
      if (!r.ok && r.saved_first) {
        // The typed words already are the newer version's: nothing to tell.
        if (sameWords(words, r.saved_first.words)) {
          router.refresh();
          return onDone();
        }
        return setSavedFirst(r.saved_first);
      }
      if (!r.ok) return setError(r.message);
      toast(r.message);
      clearEvidenceCache();
      router.refresh();
      onDone();
    });
  }, [headingProblem, dirty, savedFirst, pending, base, words, save, router, onDone]);

  const discard = useDiscardConfirm();
  const cancel = useCallback(async () => {
    if (savedFirst) {
      if (!(await discard.ask(`Discard your words and show version ${savedFirst.version}?`))) return;
      router.refresh();
      return onDone();
    }
    if (dirty && !(await discard.ask("Discard your changes to this answer?"))) return;
    onDone();
  }, [dirty, savedFirst, discard, onDone, router]);

  const formRef = useRef<HTMLFormElement>(null);
  useKeys(
    [
      { keys: "mod+enter", label: `Save as version ${next}`, run: () => formRef.current?.requestSubmit() },
      { keys: "escape", moves: true, label: "Stop editing", run: () => void cancel() },
    ],
    { layer: "page", within: formRef, group: "Draft › Document" },
  );
  useUnsavedGuard(dirty, "Discard your changes to this answer?");

  const count = stripMarkers(plainText(words)).length;
  // D-233: the answer's graphics show as blocks that move but can't be typed into.
  const figures = useFigures();
  // D-653: on the "As in Word" paper the words draw as Word prints them.
  const paper = usePaper();
  return (
    <form
      ref={formRef}
      aria-label={`Edit ${label}`}
      className={cn("flex flex-col gap-1.5", paper && "font-sans text-body")}
      onKeyDown={(e) => {
        // The editor claims Esc for itself; Esc typed in it still stops editing.
        if (e.key === "Escape" && e.nativeEvent.defaultPrevented && (e.target as HTMLElement).isContentEditable) void cancel();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {discard.dialog}
      <span id={id} className="sr-only">
        Answer {label}
      </span>
      {savedFirst && <SavedFirstNotice first={savedFirst} opened={base.text} />}
      {/* The editor takes its paper look when it is made: a new one on a switch of view, with the same words. */}
      <RichTextEditor key={paper ? "paper" : "screen"} ariaLabelledBy={id} autoFocus value={words} onChange={(md, problem) => { setWords(md); setHeadingProblem(problem); }} atoms={atoms} figures={figures ?? undefined} marks={marks} paper={paper} contentClassName={paper ? "reading min-h-40" : "min-h-40"} />
      <p className="text-meta text-tertiary tabular-nums">{count.toLocaleString()} characters. Citations move and delete as one piece.</p>
      {error && (
        <FormError>{error}</FormError>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        {savedFirst ? (
          <span className="flex-1" />
        ) : (
          <p className="min-w-0 flex-[1_1_16rem] text-table text-muted-foreground">
            Saving writes version {next}
            {approved ? " and clears the approval" : ""}. The old version stays.
          </p>
        )}
        <Button type="button" variant="ghost" onClick={() => void cancel()}>
          Cancel
        </Button>
        <SubmitButton missing={dirty || savedFirst ? null : "Change the words first."} pending={pending} primary={false} hintClassName="order-first">
          Save as version {next}
        </SubmitButton>
      </div>
    </form>
  );
}
