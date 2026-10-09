"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Textarea } from "@/components/ui/textarea";
import { scrollBehavior } from "@/lib/shell/motion";
import { FormError } from "@/components/tsi/form-error";

/**
 * Audit E-01. The expert's answer, in their own words, recorded under their name. One field and
 * one button; ⌘↵ sends too. The draft stays in the field if sending fails.
 */
export function ExpertAnswerForm({ firstName, record }: { firstName: string; record: (answer: string) => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const send = () => {
    if (!text.trim() || pending) return;
    setError(null);
    start(async () => {
      const r = await record(text);
      if (!r.ok) return setError(r.message);
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
      router.refresh();
    });
  };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <label htmlFor={id} className="text-title-sm font-semibold">
        Your answer, {firstName}
      </label>
      <Textarea
        id={id}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        className="min-h-40 font-reading text-base pointer-fine:text-reading"
        placeholder="Answer in your own words. Plain notes are fine."
      />
      {error && (
        <FormError className="text-body">
          {error}
        </FormError>
      )}
      <SubmitButton missing={text.trim() ? null : "Write your answer first."} pending={pending} keys={null} primary={false} className="h-12 w-full text-title-sm sm:w-auto sm:self-start sm:px-6" hintClassName="text-table">
        Send my answer
      </SubmitButton>
      <p className="text-table text-muted-foreground">It goes on the record under your name. The team shapes it into the RFP answer; nothing you write is sent to the buyer as is.</p>
    </form>
  );
}
