"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { HandoffCard } from "@/lib/shell/prioritize";

const QUESTIONS: Array<[keyof Omit<HandoffCard, "text">, string]> = [
  ["where", "Where is it"],
  ["who", "Who owns it"],
  ["next", "What is next"],
  ["blocked", "What is blocked"],
];

/**
 * BR-020 in one panel: the four questions a backup person asks, in sentences, with
 * a copy button because the answer usually has to go into a message to someone else.
 */
export function HandoffDrawer({ rfp_name, card }: { rfp_name: string; card: HandoffCard }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(`${rfp_name}\n${card.text}`);
      setState("copied");
      setTimeout(() => setState("idle"), 2000);
    } catch {
      setState("failed");
    }
  }

  return (
    <Sheet>
      <SheetTrigger render={<Button variant="outline" size="sm" />}>
        Handoff
        <span className="sr-only"> card for {rfp_name}</span>
      </SheetTrigger>
      <SheetContent side="right" className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="text-balance">{rfp_name}</SheetTitle>
          <SheetDescription>Everything a backup person needs to pick this up, in four sentences.</SheetDescription>
        </SheetHeader>
        <dl className="grid gap-4 px-4">
          {QUESTIONS.map(([key, term]) => (
            <div key={key}>
              <dt className="text-[11px] font-semibold uppercase text-muted-foreground">{term}</dt>
              <dd className="mt-0.5 text-pretty text-[15px]">{card[key]}</dd>
            </div>
          ))}
        </dl>
        <SheetFooter>
          <Button type="button" variant="outline" onClick={copy}>
            {state === "copied" ? "Copied" : "Copy as text"}
          </Button>
          <p aria-live="polite" className={state === "failed" ? "text-sm font-semibold text-gov-red" : "sr-only"}>
            {state === "copied" ? "Handoff card copied to the clipboard." : ""}
            {state === "failed" ? "The browser blocked the copy. Select the four sentences above and copy them by hand." : ""}
          </p>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
