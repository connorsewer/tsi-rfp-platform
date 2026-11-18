"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { ChoiceList } from "@/components/tsi/choice-list";
import type { AiReaderMode } from "@/lib/library/ai-reader-switch";
import { setAiReaderAction } from "./ai-reader-actions";

const CHOICES: Array<{ value: AiReaderMode; label: string; hint: string }> = [
  { value: "off", label: "Off", hint: "The rules readers read every proposal, as before." },
  { value: "super_admins", label: "Super admins", hint: "Files a super admin adds are read with AI. Everyone else's are read by the rules readers." },
  { value: "on", label: "Everyone", hint: "Every PDF and Excel proposal is read with AI." },
];

/** D-552. Who the AI reader reads for. A choice saves at once. */
export function AiReaderForm({ mode }: { mode: AiReaderMode }) {
  const router = useRouter();
  const [value, setValue] = useState(mode);
  const [pending, start] = useTransition();
  return (
    <div className="flex max-w-md flex-col gap-1">
      <span id="ai-reader-label" className="sr-only">
        Who the AI reader reads for
      </span>
      <ChoiceList
        labelledBy="ai-reader-label"
        value={value}
        disabled={pending}
        choices={CHOICES}
        onValueChange={(next) => {
          const was = value;
          setValue(next);
          start(async () => {
            const r = await withAdmin(() => setAiReaderAction(next))();
            if (!r.ok) {
              setValue(was);
              return void toast.error(r.message);
            }
            toast(r.message);
            router.refresh();
          });
        }}
      />
    </div>
  );
}
