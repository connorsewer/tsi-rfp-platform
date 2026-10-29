"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Textarea } from "@/components/ui/textarea";
import { scrollBehavior } from "@/lib/shell/motion";
import { FormError } from "@/components/tsi/form-error";
import type { VerdictWord } from "@/lib/review/verdict-words";
import { VerdictChoice } from "./verdict-choice";

/**
 * The expert's answer, in their own words, recorded under their name. One field and
 * one button; ⌘↵ sends too. The draft stays in the field if sending fails. On a gate
 * (D-271) they first say whether TSI meets it; "can't" needs a line on why.
 */
export function ExpertAnswerForm({ firstName, gate = false, record }: { firstName: string; gate?: boolean; record: (answer: string, verdict?: VerdictWord) => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [verdict, setVerdict] = useState<VerdictWord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const missing = gate
    ? !verdict
      ? "Say whether TSI can meet it first."
      : verdict === "cannot" && !text.trim()
        ? "Say in a line why TSI cannot meet it."
        : null
    : text.trim()
      ? null
      : "Write your answer first.";
  const send = () => {
    if (missing || pending) return;
    setError(null);
    start(async () => {
      const r = await record(text, verdict ?? undefined);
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
      {gate && (
        <>
          <p id={`${id}-v`} className="text-title-sm font-semibold">
            Can TSI meet this, {firstName}?
          </p>
          <VerdictChoice labelledBy={`${id}-v`} value={verdict} onChange={setVerdict} disabled={pending} />
        </>
      )}
      <label htmlFor={id} className={gate ? "text-body font-semibold" : "text-title-sm font-semibold"}>
        {gate ? (
          verdict === "cannot" ? (
            "Why not, and what would it take?"
          ) : (
            <>
              Anything to add? <span className="font-normal text-muted-foreground">Optional</span>
            </>
          )
        ) : (
          `Your answer, ${firstName}`
        )}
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
        className={gate ? "min-h-24 font-reading text-base pointer-fine:text-reading" : "min-h-40 font-reading text-base pointer-fine:text-reading"}
        placeholder={gate ? (verdict === "cannot" ? "For example: 72 hours is too short; we can commit to 5 business days." : "For example: we hold SOC 2 Type II.") : "Answer in your own words. Plain notes are fine."}
      />
      {error && (
        <FormError className="text-body">
          {error}
        </FormError>
      )}
      <SubmitButton missing={missing} pending={pending} keys={null} primary={false} className="h-12 w-full text-title-sm sm:w-auto sm:self-start sm:px-6" hintClassName="text-table">
        Send my answer
      </SubmitButton>
      <p className="text-table text-muted-foreground">It is saved under your name. The TSI team uses it to write the RFP answer. What you write is not sent to the buyer without changes.</p>
    </form>
  );
}
