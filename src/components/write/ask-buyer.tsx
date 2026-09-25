"use client";

import { useState } from "react";
import { submitOnModEnter, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

/**
 * D-102. "Ask the buyer" on a question in Write: when the RFP's wording leaves something open,
 * the question for the buyer is written where the doubt is. It joins the Q&A list to send
 * before the questions deadline; nothing sends from here.
 */
export function AskBuyer({
  rfpId,
  requirementId,
  label,
  due,
  ask,
}: {
  rfpId: string;
  requirementId: string;
  label: string | null;
  /** "Wed, Sep 30", or null when the RFP states none. */
  due: string | null;
  ask: (rfp_id: string, fd: FormData) => Promise<ActResult>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, ask, () => {
    setText("");
    setOpen(false);
  });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<button type="button" className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring" />}>Ask the buyer</PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <form className="flex flex-col gap-2.5" onKeyDown={submitOnModEnter} action={(fd) => run(fd, setError)}>
          <input type="hidden" name="requirement_id" value={requirementId} />
          <p className="text-meta text-muted-foreground">
            A question for the buyer{label ? ` about ${label}` : ""}. It joins the list on The RFP › Q&amp;A{due ? `, due ${due}` : ""}.
          </p>
          <Textarea name="question" aria-label="Question for the buyer" value={text} onChange={(e) => setText(e.target.value)} autoFocus className="min-h-24" placeholder="What does the RFP leave open?" />
          {error && (
            <p role="alert" className="text-table text-gov-contradicts">
              {error}
            </p>
          )}
          <div className="flex items-center justify-end gap-1.5">
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <SubmitButton missing={text.trim() ? null : "Write the question first."} pending={pending} keys={null} primary={false} hintBefore className="h-7 px-2.5">
              Save question
            </SubmitButton>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
