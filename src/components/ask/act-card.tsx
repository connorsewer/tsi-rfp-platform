"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQueryState } from "nuqs";
import { useEffect, useRef, useState } from "react";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";
import type { CardView } from "@/lib/actions/cards";
import { cn } from "@/lib/utils";
import { keepAsk } from "./answer";
import type { Pressed } from "./use-ask";

/**
 * WO-ask step 2, the do-card (D-181's press rule), with audit B5's anatomy (DESIGN, "A card is the
 * always-human act"). An act Ask may not run itself waits here for the person, top to bottom: the
 * RFP and page it changes with "Go to it", the pages the turn read before making it, the sentence
 * its preview drew, where its words came from when they quote text from outside TSI, "Can't be
 * undone" with what stays, what a marked conversation read, "Records as <name>", and one button
 * named by the act beside Dismiss. It is a plain act card, never the confirm form: nothing is
 * preselected and no shortcut presses it. Every press goes through the one endpoint, which checks
 * the card and the person again and draws the preview again before anything runs.
 *
 * This is the container. When step 3's confirm acts arrive, the decision form inside it is the
 * page's own component for that decision (one decision, one form), with its rationale; the card
 * keeps only the lines around it.
 *
 * A dashed edge while it waits; solid once decided, with one line naming who recorded or dismissed
 * it, the same after a reload. A stale card says why in neutral text, never red, offers "Make a
 * fresh card" to its maker, and can't be pressed. A press refused for something a different press
 * could pass (an input the act can't take, words TSI can't say) is a form error, and the button
 * stays; one refused for how things stand (not allowed, a closed RFP, a record gone) takes the
 * button away and says who can.
 *
 * Until the turn that made it is saved, the card shows the sentence Ask was given and no buttons.
 */

/** Refusals a different press could pass: a form error, with the button kept. Any other refusal is how things stand. */
const FORM_CODES = new Set(["invalid_input", "blocked_claim"]);

export function ActCard({
  says,
  card,
  read,
  readFrom,
  idle,
  press,
}: {
  /** The sentence from the turn's own tool result, shown until the saved card arrives. */
  says: string;
  card: CardView | undefined;
  /** The pages the turn read before it made the card, by their titles: the evidence it read. */
  read: ReadonlyArray<{ href: string; page: string }>;
  /** What text from outside TSI the conversation read, for a marked conversation's card to say. */
  readFrom: string | null;
  /** No turn is running, so a press can't cross one. */
  idle: boolean;
  press: (card_id: string, decision: "accepted" | "rejected" | "fresh") => Promise<Pressed>;
}) {
  const [busy, setBusy] = useState(false);
  /** A press refused for how things stand, said in place until the card is read again. */
  const [stopped, setStopped] = useState<string | null>(null);
  /** A press refused for its input: a form error under the buttons. */
  const [failed, setFailed] = useState<string | null>(null);
  /** A press went through, so the buttons go while the card is read again. */
  const [sent, setSent] = useState(false);
  const outcome = useRef<HTMLParagraphElement>(null);
  const act = useRef<HTMLButtonElement>(null);
  const shown = useRef(card?.id);

  const waiting = !card || card.decision === "pending";
  const stale = waiting ? (card?.stale ?? null) : null;
  const held = waiting ? (card?.held ?? stopped) : null;

  // A fresh card drawn in this one's place starts clean, with its button to press.
  useEffect(() => {
    if (!card || shown.current === card.id) return;
    const replaced = !!shown.current;
    shown.current = card.id;
    setStopped(null);
    setFailed(null);
    setSent(false);
    if (replaced) act.current?.focus({ preventScroll: true });
  }, [card]);

  // Once a press lands, the buttons go and focus moves to what happened; a refusal is read the same way.
  useEffect(() => {
    if (sent && !waiting) outcome.current?.focus({ preventScroll: true });
  }, [sent, waiting]);
  useEffect(() => {
    if (stopped) outcome.current?.focus({ preventScroll: true });
  }, [stopped]);

  const go = async (decision: "accepted" | "rejected" | "fresh") => {
    if (!card || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const r = await press(card.id, decision);
      if (r.ok) setSent(true);
      else if (!r.code || FORM_CODES.has(r.code)) setFailed(r.message);
      else setStopped(r.message);
    } finally {
      setBusy(false);
    }
  };

  const dismiss = card?.dismiss && (
    <Button size="sm" variant="ghost" disabled={busy || !idle} onClick={() => void go("rejected")}>
      Dismiss
    </Button>
  );

  return (
    <section
      aria-label={waiting ? "A change waiting for you" : "A change you decided"}
      className={cn("flex flex-col gap-2 rounded-md border p-3", waiting ? "border-dashed border-border-strong" : "border-border")}
    >
      {card?.lands_on && <LandsOn to={card.lands_on} />}
      {read.length > 0 && <ReadLine read={read} />}
      <p className="text-body text-pretty">{card?.says ?? says}</p>
      {card?.source && <p className="text-meta text-pretty text-tertiary">Some of its words come from {card.source}.</p>}
      {waiting && card?.lasting && <p className="text-table text-pretty text-muted-foreground">Can&apos;t be undone. {card.lasting}</p>}
      {waiting && readFrom && <p className="text-meta text-pretty text-tertiary">This conversation read {readFrom}.</p>}

      {waiting && card && !sent && (
        <>
          {stale || held ? (
            <p ref={outcome} tabIndex={-1} className="text-table text-pretty text-muted-foreground outline-none">
              {stale ?? held}
            </p>
          ) : (
            <p className="text-meta text-pretty text-muted-foreground">Records as {card.records_as}</p>
          )}
          {stale ? (
            (card.fresh || card.dismiss) && (
              <div className="flex flex-wrap gap-1.5">
                {card.fresh && (
                  <Button size="sm" variant="secondary" disabled={busy || !idle} data-pending={busy || undefined} onClick={() => void go("fresh")}>
                    Make a fresh card
                  </Button>
                )}
                {dismiss}
              </div>
            )
          ) : held ? (
            dismiss && <div className="flex flex-wrap gap-1.5">{dismiss}</div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              <Button ref={act} size="sm" disabled={busy || !idle} data-pending={busy || undefined} onClick={() => void go("accepted")} className="h-auto min-h-7 py-1 text-left whitespace-normal">
                {card.title}
              </Button>
              {dismiss}
            </div>
          )}
          {failed && <FormError>{failed}</FormError>}
        </>
      )}

      {!waiting && card?.decided && (
        <p ref={outcome} tabIndex={-1} className="flex items-start gap-1.5 text-table text-pretty text-muted-foreground outline-none">
          {card.decided.ran && <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
          {card.decided.line}
        </p>
      )}
    </section>
  );
}

const LINK = "rounded-xs text-link underline-offset-2 hover:underline focus-visible:focus-ring";

/**
 * Audit B5 (DESIGN, Acts say where they land): the RFP and the page the act changes, by their names,
 * with "Go to it" unless the person is on that page already. A link, so it moves the page only when pressed.
 */
function LandsOn({ to }: { to: NonNullable<CardView["lands_on"]> }) {
  const [ask] = useQueryState("ask");
  const here = usePathname() === to.href;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-meta text-tertiary">
      <span className="min-w-0">{to.rfp ? `${to.rfp} · ${to.page}` : to.page}</span>
      {!here && (
        <Link href={keepAsk(to.href, ask)} className={LINK}>
          Go to it
        </Link>
      )}
    </p>
  );
}

/** "Read Plan & assign and The RFP": the pages the turn read before it made the card, each a link by its title, never a path. */
function ReadLine({ read }: { read: ReadonlyArray<{ href: string; page: string }> }) {
  const [ask] = useQueryState("ask");
  return (
    <p className="text-meta text-pretty text-tertiary">
      Read{" "}
      {read.map((r, i) => (
        <span key={r.href}>
          {i > 0 && (i === read.length - 1 ? " and " : ", ")}
          <Link href={keepAsk(r.href, ask)} className={LINK}>
            {r.page}
          </Link>
        </span>
      ))}
    </p>
  );
}
