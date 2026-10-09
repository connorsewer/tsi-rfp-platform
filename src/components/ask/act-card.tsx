"use client";

import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CardView } from "@/lib/actions/cards";
import { cn } from "@/lib/utils";
import type { Pressed } from "./use-ask";

/**
 * WO-ask step 2, the do-card (D-181's press rule). An act Ask may not run itself waits here for the
 * person: a dashed edge until it is decided, the sentence its preview drew, "Can't be undone" with
 * what stays when Undo can't reverse it, where its words came from when they quote text from outside
 * TSI, what a marked conversation read, and one button named by the act beside Dismiss. It is a plain act card, never the confirm form: nothing is preselected and
 * no shortcut presses it. Every press goes through the one endpoint, which checks the card and the
 * person again and draws the preview again before anything runs.
 *
 * Until the turn that made it is saved, the card shows the sentence Ask was given and no buttons.
 */
export function ActCard({
  says,
  card,
  readFrom,
  idle,
  press,
}: {
  /** The sentence from the turn's own tool result, shown until the saved card arrives. */
  says: string;
  card: CardView | undefined;
  /** What text from outside TSI the conversation read, for a marked conversation's card to say. */
  readFrom: string | null;
  /** No turn is running, so a press can't cross one. */
  idle: boolean;
  press: (card_id: string, decision: "accepted" | "rejected") => Promise<Pressed>;
}) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Pressed | null>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  const waiting = !card || card.decision === "pending";

  // The buttons go once a press lands, so focus moves to what happened; a refusal is read the same way.
  useEffect(() => {
    if (said) outcome.current?.focus({ preventScroll: true });
  }, [said]);

  const go = async (decision: "accepted" | "rejected") => {
    if (!card || busy) return;
    setBusy(true);
    try {
      setSaid(await press(card.id, decision));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label={waiting ? "A change waiting for you" : "A change you decided"}
      className={cn("flex flex-col gap-2 rounded-md border p-3", waiting ? "border-dashed border-border-strong" : "border-border")}
    >
      <p className="text-body text-pretty">{card?.says ?? says}</p>
      {card?.source && <p className="text-meta text-pretty text-tertiary">Some of its words come from {card.source}.</p>}
      {waiting && card?.lasting && <p className="text-table text-pretty text-muted-foreground">Can&apos;t be undone. {card.lasting}</p>}
      {waiting && readFrom && <p className="text-meta text-pretty text-tertiary">This conversation read {readFrom}.</p>}
      {waiting && card && !card.held && (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" disabled={busy || !idle} data-pending={busy || undefined} onClick={() => void go("accepted")} className="h-auto min-h-7 py-1 text-left whitespace-normal">
            {card.title}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy || !idle} onClick={() => void go("rejected")}>
            Dismiss
          </Button>
        </div>
      )}
      {waiting && card?.held && <p className="text-meta text-pretty text-tertiary">{card.held}</p>}
      {(said || !waiting) && (
        <p ref={outcome} tabIndex={-1} className={cn("flex items-start gap-1.5 text-table text-pretty outline-none", said && !said.ok ? "text-destructive" : "text-muted-foreground")}>
          {said && !said.ok ? (
            said.message
          ) : card?.decision === "accepted" ? (
            <>
              <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-foreground" />
              {said?.message ?? "Done."}
            </>
          ) : (
            "Dismissed. Nothing changed."
          )}
        </p>
      )}
    </section>
  );
}
