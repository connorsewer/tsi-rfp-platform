"use client";

import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { useKeys } from "@/components/shell/keymap";
import { SubmitButton } from "@/components/tsi/submit-button";
import { useUnsavedGuard } from "@/components/tsi/unsaved-guard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormError } from "@/components/tsi/form-error";

export type QuestionsActResult = { ok: boolean; message: string; admin?: true };

interface Draft {
  /** The question's id, or null for one added here. */
  id: string | null;
  text: string;
  /** A key for React that survives reordering. */
  key: string;
}

/**
 * D-113 (AE-5). The kick-off questions as a list a super admin edits where they show: rename in
 * place, move up or down, take one off, add one at the end, then Save. Every RFP's plan asks
 * the saved list. An answer already recorded stays with its own question, so nothing an RFP
 * recorded moves onto another question.
 */
export function KickoffQuestionsEditor({
  questions,
  save,
  close,
}: {
  questions: readonly { id: string; text: string }[];
  save: (questions: { id: string | null; text: string }[]) => Promise<QuestionsActResult>;
  close: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft[]>(() => questions.map((q) => ({ id: q.id, text: q.text, key: q.id })));
  const added = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);

  const dirty = JSON.stringify(draft.map((d) => [d.id, d.text.trim()])) !== JSON.stringify(questions.map((q) => [q.id, q.text]));
  useUnsavedGuard(dirty, "Your changes to the kick-off questions aren't saved.");
  useKeys([{ keys: "escape", label: "Cancel the change", run: close }], { within: formRef, group: "Kick-off questions" });

  const missing = draft.some((d) => d.text.trim()) ? null : "Keep at least one question.";
  const set = (key: string, text: string) => setDraft((prev) => prev.map((d) => (d.key === key ? { ...d, text } : d)));
  const move = (i: number, by: -1 | 1) =>
    setDraft((prev) => {
      const next = [...prev];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      return next;
    });
  const focusRow = (key: string) => requestAnimationFrame(() => formRef.current?.querySelector<HTMLInputElement>(`[data-row="${key}"]`)?.focus());
  const add = () => {
    const key = `new-${added.current++}`;
    setDraft((prev) => [...prev, { id: null, text: "", key }]);
    focusRow(key);
  };
  const remove = (i: number) => {
    const neighbour = draft[i + 1] ?? draft[i - 1];
    setDraft((prev) => prev.filter((_, j) => j !== i));
    if (neighbour) focusRow(neighbour.key);
  };

  return (
    <form
      ref={formRef}
      aria-label="Change the kick-off questions"
      className="flex max-w-[80ch] flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        setError(null);
        start(async () => {
          const r = await withAdmin(save)(draft.filter((d) => d.text.trim()).map((d) => ({ id: d.id, text: d.text })));
          if (!r.ok) return setError(r.message);
          toast.success(r.message);
          close();
          router.refresh();
        });
      }}
    >
      <ol className="flex flex-col gap-1.5">
        {draft.map((d, i) => (
          <li key={d.key} className="flex items-center gap-1.5">
            <span className="w-5 shrink-0 text-right text-table text-tertiary tabular-nums">{i + 1}.</span>
            <Input
              data-row={d.key}
              aria-label={`Question ${i + 1}`}
              value={d.text}
              maxLength={300}
              autoFocus={i === 0}
              onChange={(e) => set(d.key, e.target.value)}
              placeholder={d.id ? undefined : "A new question"}
              className="h-8 min-w-0 flex-1"
            />
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)} className="text-muted-foreground">
              <ArrowUp aria-hidden />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move question ${i + 1} down`} disabled={i === draft.length - 1} onClick={() => move(i, 1)} className="text-muted-foreground">
              <ArrowDown aria-hidden />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Take question ${i + 1} off the list`} onClick={() => remove(i)} className="text-muted-foreground">
              <X aria-hidden />
            </Button>
          </li>
        ))}
      </ol>
      <div className="pl-6.5">
        <Button type="button" variant="ghost" size="sm" onClick={add}>
          <Plus data-icon="inline-start" aria-hidden />
          Add a question
        </Button>
      </div>
      <p className="text-meta text-pretty text-muted-foreground">Every RFP&apos;s plan asks these. Answers already recorded stay with the question they answer, and a question taken off keeps its answers on the record.</p>
      {error && (
        <FormError>
          {error}
        </FormError>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton missing={missing} pending={pending} keys={null} primary={false}>
          Save the questions
        </SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
