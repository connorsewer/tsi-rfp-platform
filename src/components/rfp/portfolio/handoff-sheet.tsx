"use client";

import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { HandoffCard } from "@/lib/shell/prioritize";

const QUESTIONS: Array<[keyof Omit<HandoffCard, "text">, string]> = [
  ["where", "Where is it"],
  ["who", "Who owns it"],
  ["next", "What's next"],
  ["blocked", "What's blocked"],
];

/**
 * BR-020 in one panel (rfps-portfolio.md row menu): the four questions a backup person asks,
 * in sentences, with a copy button because the answer usually goes into a message.
 */
export function HandoffSheet({ rfpName, card, open, onOpenChange }: { rfpName: string; card: HandoffCard | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  async function copy() {
    if (!card) return;
    try {
      await navigator.clipboard.writeText(`${rfpName}\n${card.text}`);
      toast("Handoff card copied.");
    } catch {
      toast.error("The browser blocked the copy. Select the four sentences and copy them by hand.");
    }
  }

  return (
    <Sheet open={open && !!card} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="text-balance">{rfpName}</SheetTitle>
          <SheetDescription>Everything a backup person needs to pick this up, in four sentences.</SheetDescription>
        </SheetHeader>
        {card && (
          <dl className="grid gap-4 px-4">
            {QUESTIONS.map(([key, term]) => (
              <div key={key}>
                <dt className="text-xs font-medium text-muted-foreground">{term}</dt>
                <dd className="mt-0.5 text-reading text-pretty">{card[key]}</dd>
              </div>
            ))}
          </dl>
        )}
        <SheetFooter>
          <Button type="button" variant="outline" onClick={copy}>
            Copy as text
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
