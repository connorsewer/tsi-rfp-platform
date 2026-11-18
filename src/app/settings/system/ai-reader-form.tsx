"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { ChoiceList } from "@/components/tsi/choice-list";
import type { AiReaderMode } from "@/lib/library/ai-reader-switch";
import { setAiReaderAction } from "./ai-reader-actions";

export const AI_READER_CHOICES: Array<{ value: AiReaderMode; label: string; hint: string }> = [
  { value: "off", label: "Off", hint: "Signet reads every proposal the way it did before." },
  { value: "super_admins", label: "Super admins", hint: "A PDF or Excel proposal a super admin adds is read by the AI reader. Proposals added by other people are read the way they were before." },
  { value: "on", label: "Everyone", hint: "Every PDF or Excel proposal anyone adds is read by the AI reader." },
];

/** D-552. Who the AI reader reads for. A choice saves at once; Undo on the toast, or the previous choice here, takes it back. */
export function AiReaderForm({ mode, changed }: { mode: AiReaderMode; /** "Changed by Nikki Parker on Nov 18, 2026", or null. */ changed: string | null }) {
  const router = useRouter();
  const [value, setValue] = useState(mode);
  const [pending, start] = useTransition();
  const choose = (next: AiReaderMode, was: AiReaderMode, undoing = false) => {
    setValue(next);
    start(async () => {
      const r = await withAdmin(() => setAiReaderAction(next))();
      if (!r.ok) {
        setValue(was);
        return void toast.error(r.message);
      }
      toast(r.message, undoing ? undefined : { action: { label: "Undo", onClick: () => choose(was, next, true) } });
      router.refresh();
    });
  };
  return (
    <div className="flex max-w-md flex-col gap-1">
      <span id="ai-reader-label" className="sr-only">
        Who the AI reader reads for
      </span>
      <ChoiceList
        labelledBy="ai-reader-label"
        value={value}
        disabled={pending}
        choices={AI_READER_CHOICES}
        onValueChange={(next) => choose(next, value)}
      />
      {changed && <p className="text-meta text-pretty text-muted-foreground">{changed}</p>}
    </div>
  );
}
