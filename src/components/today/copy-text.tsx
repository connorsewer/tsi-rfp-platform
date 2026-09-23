"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** Copies a body for the person to send from their own mail. Nothing is sent from this app. */
export function CopyText({ text, className }: { text: string; className?: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast("Copied. Send it from your own mail.");
        } catch {
          toast.error("The browser blocked the copy. Select the text and copy it by hand.");
        }
      }}
    >
      <Copy aria-hidden />
      Copy
    </Button>
  );
}
