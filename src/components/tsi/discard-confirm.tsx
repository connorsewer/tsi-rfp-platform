"use client";

import { useCallback, useRef, useState } from "react";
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

/**
 * Audit 2 CS-15. The "discard what you wrote?" question in the app's own dialog instead of the
 * browser's. `ask(title)` resolves true when the person chooses Discard, false on Keep editing or Esc.
 * Render `dialog` once in the component that asks.
 */
export function useDiscardConfirm() {
  const [title, setTitle] = useState<string | null>(null);
  const settle = useRef<((discard: boolean) => void) | null>(null);

  const ask = useCallback((question: string) => {
    settle.current?.(false);
    setTitle(question);
    return new Promise<boolean>((resolve) => {
      settle.current = resolve;
    });
  }, []);

  const answer = useCallback((discard: boolean) => {
    settle.current?.(discard);
    settle.current = null;
    setTitle(null);
  }, []);

  const dialog = (
    <AlertDialog open={title !== null} onOpenChange={(open) => !open && answer(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>What you wrote isn&rsquo;t saved anywhere yet.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <Button variant="destructive" onClick={() => answer(true)}>
            Discard
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { ask, dialog };
}
