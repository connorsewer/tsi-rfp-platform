"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { NOTE_MAX, type TurnFlag } from "@/lib/ask/flag-shape";
import type { FlagResult } from "./use-ask";

/**
 * "This was wrong," under a finished answer: one optional line of what was wrong, and a plain
 * statement of who sees the flag. The words are saved with the turn for the people who check Ask and
 * never go to the model. A flagged turn offers to change the line or take the flag back. Focus
 * lands in the line when it opens and returns to the control that opened it.
 */
export function FlagForm({
  flag,
  save,
  remove,
  close,
  say,
}: {
  flag: TurnFlag | undefined;
  save: (note: string | null) => Promise<FlagResult>;
  remove: () => Promise<FlagResult>;
  close: () => void;
  say: (line: string) => void;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(flag?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => field.current?.focus({ preventScroll: true }), []);

  const go = async (run: () => Promise<FlagResult>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const done = await run();
      if (done.ok) {
        say(done.message);
        close();
      } else setProblem(done.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      aria-label="This was wrong"
      className="flex flex-col gap-2 border-t border-border pt-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        void go(() => save(text.trim() || null));
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <label htmlFor={id} className="text-table">
        What was wrong? <span className="text-tertiary">Optional.</span>
      </label>
      <Textarea ref={field} id={id} rows={2} maxLength={NOTE_MAX} value={text} disabled={busy} onChange={(e) => setText(e.currentTarget.value)} className="min-h-0" />
      <p className="text-meta text-pretty text-tertiary">Flagging shows this question and answer to the people who check Signet&rsquo;s answers. Signet never reads it.</p>
      {problem && (
        <p role="alert" className="text-meta text-pretty text-destructive">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button type="submit" size="sm" disabled={busy} data-pending={busy || undefined}>
          {flag ? "Save" : "Flag it"}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>
          Cancel
        </Button>
        {flag && (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void go(remove)}>
            Take back flag
          </Button>
        )}
      </div>
    </form>
  );
}
