"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DatePicker } from "@/components/tsi/date-picker";
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { LINK_ALONE } from "@/components/tsi/text-link";
import type { HandoffCard } from "@/lib/shell/prioritize";
import { cn } from "@/lib/utils";

const QUESTIONS: Array<[keyof Omit<HandoffCard, "text">, string]> = [
  ["where", "Where is it"],
  ["who", "Who owns it"],
  ["next", "What is next"],
  ["blocked", "What is blocked"],
];

type Result = { ok: boolean; message: string };

/** D-213: the RFP's next step as a person set it, and the act that sets or takes it off. Absent for a viewer. */
export interface NextStepEdit {
  /** The person's line, when the next step is theirs; empty when the app wrote it. */
  text: string;
  /** Its due day, `YYYY-MM-DD`, else empty. */
  due: string;
  /** Who set it and the day, when it is a person's: "Nikki Parker, Oct 15". */
  by: string | null;
  /**
   * D-481 step 5 (Design): the person's line the RFP no longer shows because the work it was set over is done, where
   * it was, with a press that puts it back: its words, its due day (`YYYY-MM-DD` or empty) and "Nikki Parker on Nov 22".
   */
  removed?: { text: string; due: string; by: string } | null;
  save: (input: { text: string | null; due?: string }) => Promise<Result>;
}

/**
 * BR-020 in one panel (rfps-portfolio.md row menu): the four questions a backup person asks,
 * in sentences, with a copy button because the answer usually goes into a message. A writer sets
 * the next step here in their own words when the app's line is wrong.
 */
export function HandoffSheet({ rfpName, card, open, onOpenChange, next }: { rfpName: string; card: HandoffCard | null; open: boolean; onOpenChange: (open: boolean) => void; next?: NextStepEdit | null }) {
  // The form belongs to the card it was opened on: a new card, or the sheet opening again, shows the sentences.
  const [editingFor, setEditingFor] = useState<string | null>(null);
  const editing = open && editingFor === rfpName;
  const setEditing = (on: boolean) => setEditingFor(on ? rfpName : null);

  async function copy() {
    if (!card) return;
    try {
      await navigator.clipboard.writeText(`${rfpName}\n${card.text}`);
      toast("Handoff card copied.");
    } catch {
      toast.error("The browser did not let Signet copy the text. Select the four sentences and copy them yourself.");
    }
  }

  return (
    <Sheet
      open={open && !!card}
      onOpenChange={(o) => {
        if (!o) setEditing(false);
        onOpenChange(o);
      }}
    >
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle className="text-balance">{rfpName}</SheetTitle>
          <SheetDescription>Everything a backup person needs to pick this up, in four sentences.</SheetDescription>
        </SheetHeader>
        {card && (
          <dl className="grid gap-4 px-4">
            {QUESTIONS.map(([key, term]) => (
              <div key={key}>
                <dt className="text-meta text-muted-foreground">{term}</dt>
                {key === "next" && next && editing ? (
                  <dd className="mt-1">
                    <NextStepForm next={next} onDone={() => setEditing(false)} />
                  </dd>
                ) : (
                  <dd className="mt-0.5 text-body text-pretty">
                    {card[key]}
                    {key === "next" && next?.by && <span className="text-muted-foreground"> Set by {next.by}.</span>}
                    {key === "next" && next?.removed && <RemovedNextStep next={next} removed={next.removed} />}
                    {key === "next" && next && <NextStepLinks next={next} onEdit={() => setEditing(true)} />}
                  </dd>
                )}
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

const LINK = cn(LINK_ALONE, "relative text-meta after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-['']");

function NextStepLinks({ next, onEdit }: { next: NextStepEdit; onEdit: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <span className="mt-1 flex flex-wrap gap-x-3">
      <button type="button" onClick={onEdit} className={LINK}>
        {next.by ? "Change next step" : "Set the next step"}
      </button>
      {next.by && (
        <button
          type="button"
          disabled={pending}
          className={LINK}
          onClick={() =>
            start(async () => {
              const r = await next.save({ text: null });
              if (!r.ok) return setError(r.message);
              toast(r.message);
              setError(null);
              router.refresh();
            })
          }
        >
          Use the app&apos;s
        </button>
      )}
      {error && <FormError className="basis-full text-meta">{error}</FormError>}
    </span>
  );
}

/** The person's line that was removed because its work is done, and one press that sets it again under the presser's name. */
function RemovedNextStep({ next, removed }: { next: NextStepEdit; removed: NonNullable<NextStepEdit["removed"]> }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <span className="mt-2 flex flex-col items-start gap-1.5">
      <span className="text-pretty">
        Next step removed: &ldquo;{removed.text}&rdquo;. The work it was set over is done.{" "}
        <span className="text-muted-foreground">Set by {removed.by}.</span>
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await next.save({ text: removed.text, due: removed.due });
            if (!r.ok) return setError(r.message);
            toast(r.message);
            setError(null);
            router.refresh();
          })
        }
      >
        Put it back
      </Button>
      {error && <FormError className="text-meta">{error}</FormError>}
    </span>
  );
}

function NextStepForm({ next, onDone }: { next: NextStepEdit; onDone: () => void }) {
  const [text, setText] = useState(next.text);
  const [due, setDue] = useState(next.due);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const tid = useId();
  const did = useId();
  const missing = !text.trim() ? "Say what happens next." : text.trim() === next.text && due === next.due ? "Change something to save." : null;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending || missing) return;
        start(async () => {
          const r = await next.save({ text: text.trim(), due });
          if (!r.ok) return setError(r.message);
          toast(r.message);
          setError(null);
          onDone();
          router.refresh();
        });
      }}
    >
      <label htmlFor={tid} className="sr-only">
        Next step
      </label>
      <Input id={tid} value={text} onChange={(e) => setText(e.target.value)} maxLength={160} placeholder="Waiting on the buyer's addendum" autoFocus />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={did} className="text-meta text-muted-foreground">
          Due
        </label>
        <DatePicker id={did} value={due} onChange={setDue} placeholder="No due day" className="w-auto" />
        {due && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setDue("")}>
            No due day
          </Button>
        )}
      </div>
      {error && <FormError className="text-meta">{error}</FormError>}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton missing={missing} pending={pending} keys={null} primary={false} className="h-7 gap-1" hintClassName="order-last basis-full">
          Save
        </SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
      <p className="text-meta text-tertiary">Shows on the RFP list until you remove it or the work it is about is done.</p>
    </form>
  );
}
