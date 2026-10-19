"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

export interface ChangeQuestion {
  /** The question, naming the act and the thing: "Change the team's time zone to Eastern?" */
  title: string;
  /** What it is now and what it becomes, when the change is a value. */
  change?: { from: string; to: string };
  /** Who it reaches and when it applies, in one or two sentences. */
  body: ReactNode;
  /** The button: the act itself ("Change time zone"), never "OK". */
  confirm: string;
  /** The way out ("Keep Central"). */
  keep?: string;
  /** For a change that deletes or can't be taken back. */
  destructive?: boolean;
}

/**
 * D-255. The review step before a setting that reaches everyone is saved: what changes, who it
 * reaches, and the act on its button. `ask(question)` resolves true on the act, false on the way
 * out or Esc. Render `dialog` once in the component that asks, and ask before starting the act's
 * transition, so its button doesn't spin while the question is open.
 */
export function useChangeConfirm() {
  const [question, setQuestion] = useState<ChangeQuestion | null>(null);
  const settle = useRef<((yes: boolean) => void) | null>(null);
  const keep = useRef<HTMLButtonElement>(null);

  const ask = useCallback((q: ChangeQuestion) => {
    settle.current?.(false);
    // Out of the caller's transition: inside one, React would hold the dialog until the
    // transition ends, and the transition is waiting on the dialog.
    queueMicrotask(() => setQuestion(q));
    return new Promise<boolean>((resolve) => {
      settle.current = resolve;
    });
  }, []);

  const answer = useCallback((yes: boolean) => {
    settle.current?.(yes);
    settle.current = null;
    setQuestion(null);
  }, []);

  const dialog = (
    <AlertDialog open={question !== null} onOpenChange={(open) => !open && answer(false)}>
      {/* The way out has the focus: Enter alone never makes the change. */}
      <AlertDialogContent initialFocus={keep}>
        <AlertDialogHeader>
          <AlertDialogTitle>{question?.title}</AlertDialogTitle>
          <AlertDialogDescription render={<div />} className="flex flex-col gap-2">
            {question?.change && (
              <span className="text-foreground">
                <span className="text-muted-foreground">{question.change.from}</span>
                <span aria-hidden> → </span>
                <span className="sr-only"> becomes </span>
                {question.change.to}
              </span>
            )}
            <span className="text-pretty">{question?.body}</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={keep}>{question?.keep ?? "Cancel"}</AlertDialogCancel>
          <Button variant={question?.destructive ? "destructive" : "default"} onClick={() => answer(true)}>
            {question?.confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { ask, dialog };
}
