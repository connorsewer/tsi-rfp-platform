"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { copyAnswer } from "@/lib/library/copy-answer";

/** Audit L-12. Copies an entry's words, and says whether they can be used and what to fill in. */
export function CopyAnswerButton({ body, trustStatus, conditions, label = "Copy answer" }: { body: string; trustStatus: string; conditions: string | null; label?: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        const c = copyAnswer({ body, trust_status: trustStatus, conditions });
        void navigator.clipboard
          .writeText(c.text)
          .then(() => toast(c.notice, c.detail ? { description: c.detail } : undefined))
          .catch(() => toast.error("The browser blocked the copy."));
      }}
    >
      <Copy aria-hidden />
      {label}
    </Button>
  );
}
