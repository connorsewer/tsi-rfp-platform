"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { copyAnswer } from "@/lib/library/copy-answer";

/** The id of the entry preview's Copy button, so the Library's C key copies what the preview shows. */
export const PREVIEW_COPY_ID = "preview-copy";

/** Copies an entry's words, and says whether they can be used and what to fill in. */
export function copyAnswerNow({ body, trustStatus, conditions }: { body: string; trustStatus: string; conditions: string | null }) {
  const c = copyAnswer({ body, trust_status: trustStatus, conditions });
  void navigator.clipboard
    .writeText(c.text)
    .then(() => toast(c.notice, c.detail ? { description: c.detail } : undefined))
    .catch(() => toast.error("The browser did not let Signet copy the text."));
}

/** A button that copies an entry's words (`copyAnswerNow`). */
export function CopyAnswerButton({
  body,
  trustStatus,
  conditions,
  label = "Copy answer",
  id,
  variant = "outline",
  ...rest
}: { body: string; trustStatus: string; conditions: string | null; label?: string; id?: string; variant?: "outline" | "default" } & Omit<React.ComponentProps<typeof Button>, "onClick" | "variant">) {
  return (
    <Button
      {...rest}
      id={id}
      type="button"
      variant={variant}
      size="sm"
      onClick={() => copyAnswerNow({ body, trustStatus, conditions })}
    >
      <Copy aria-hidden />
      {label}
    </Button>
  );
}
