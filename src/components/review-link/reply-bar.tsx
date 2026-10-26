"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

/**
 * The expert page's reply, always in reach: a bar pinned to the bottom of the screen from the first
 * view, with the page's one primary act, which opens the reply as a sheet from the bottom. The line
 * beside the button says what the reply is, or why approving isn't offered (a blocked claim).
 * The page keeps room at its foot so the bar never covers the last words.
 */
export function ReplyBar({ line, act, title, children }: { line: ReactNode; act: string; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div aria-hidden className="h-24" />
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm">
        <div className="mx-auto flex max-w-measure items-center gap-3 px-4 py-3 sm:px-6">
          <p className="min-w-0 flex-1 text-table text-pretty text-muted-foreground">{line}</p>
          <Button type="button" className="h-11 shrink-0 px-5 text-body" onClick={() => setOpen(true)}>
            {act}
          </Button>
        </div>
      </div>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[90dvh] gap-4 overflow-y-auto px-4 pt-5 pb-[max(2rem,env(safe-area-inset-bottom))] sm:mx-auto sm:max-w-measure sm:rounded-t-md sm:px-6">
          <SheetTitle className="pr-10 text-title-sm font-semibold text-pretty">{title}</SheetTitle>
          {children}
        </SheetContent>
      </Sheet>
    </>
  );
}
