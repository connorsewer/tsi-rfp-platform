"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Textarea } from "@/components/ui/textarea";
import { scrollBehavior } from "@/lib/shell/motion";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { RADIO_RING } from "@/components/tsi/human-act";

const CHOICES = [
  { value: "pursue", label: "Pursue it", help: "TSI should look at bidding." },
  { value: "pass", label: "Pass on it", help: "Not a fit for TSI. Say why." },
  { value: "not_mine", label: "Someone else should look", help: "Say who, or why it is not yours." },
] as const;

/**
 * D-176. The routed person's answer: one of three, and a sentence. A pass or "someone else"
 * needs the sentence, so the router can act on it. Big targets: this is often opened on a phone.
 */
export function RouteAnswerForm({ firstName, record }: { firstName: string; record: (answer: string, note: string) => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [answer, setAnswer] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const missing = !answer ? "Choose one first." : answer !== "pursue" && !note.trim() ? "Add a sentence on why." : null;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        setError(null);
        start(async () => {
          const r = await record(answer, note);
          if (!r.ok) return setError(r.message);
          window.scrollTo({ top: 0, behavior: scrollBehavior() });
          router.refresh();
        });
      }}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-title-sm font-semibold">Your call, {firstName}</legend>
        {CHOICES.map((c) => (
          <label
            key={c.value}
            className={cn(
              "flex min-h-12 cursor-pointer items-start gap-3 rounded-md border px-4 py-3 outline-none has-focus-visible:focus-ring",
              answer === c.value ? "border-activity bg-selection" : "border-border bg-surface hover:bg-surface-hover",
            )}
          >
            <input type="radio" name={`${id}-answer`} value={c.value} checked={answer === c.value} onChange={() => setAnswer(c.value)} className={`mt-1 size-4 ${RADIO_RING}`} />
            <span className="flex flex-col">
              <span className="text-title-sm font-semibold">{c.label}</span>
              <span className="text-body text-muted-foreground">{c.help}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <label htmlFor={`${id}-note`} className="flex flex-col gap-1.5">
        <span className="text-body font-semibold">{answer === "pursue" || !answer ? "Anything we should know (optional)" : "Why"}</span>
        <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} className="min-h-28 text-base pointer-fine:text-body" placeholder="A sentence is plenty." />
      </label>
      {error && (
        <FormError className="text-body">
          {error}
        </FormError>
      )}
      <SubmitButton missing={missing} pending={pending} keys={null} primary={false} className="h-12 w-full text-title-sm sm:w-auto sm:self-start sm:px-6" hintClassName="text-table">
        Send my answer
      </SubmitButton>
      <p className="text-table text-muted-foreground">It goes on the record under your name. The team decides what happens next; nothing here reaches the buyer.</p>
    </form>
  );
}
