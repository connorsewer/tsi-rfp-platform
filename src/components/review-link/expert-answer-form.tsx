"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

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
      window.scrollTo({ top: 0, behavior: "smooth" });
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
      <label htmlFor={id} className="text-[15px] font-semibold">
        Your answer, {firstName}
      </label>
      <Textarea
        id={id}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            send();
          }
        }}
        className="min-h-40 text-base sm:text-[15px]"
        placeholder="Answer in your own words. Plain notes are fine."
      />
      {error && (
        <p role="alert" className="text-[14px] text-gov-contradicts">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" className="min-h-11 self-start px-5 text-[15px]" disabled={pending || !text.trim()} aria-busy={pending}>
        {pending && <LoaderCircle aria-hidden className="animate-spin" />}
        Send my answer
      </Button>
      <p className="text-[13px] text-muted-foreground">It goes on the record under your name. The team shapes it into the RFP answer; nothing you write is sent to the buyer as is.</p>
    </form>
  );
}
