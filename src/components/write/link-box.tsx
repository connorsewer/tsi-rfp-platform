"use client";

import { Copy } from "lucide-react";
import { useId, useState } from "react";
import { formatDateTime } from "@/components/rfp/dates";
import { Button } from "@/components/ui/button";

/**
 * Audit E-01. A review link, shown once: the field to select, Copy, and what happens next.
 * Nothing sends from the app; the person pastes it into their own email or text.
 */
export function LinkBox({ path, expiresAt, who }: { path: string; expiresAt?: string | null; who: string }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  const url = typeof window === "undefined" ? path : `${window.location.origin}${path}`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        Link for {who}
      </label>
      <div className="flex gap-2">
        <input id={id} readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="h-(--control-h) min-w-0 flex-1 rounded-sm border border-border-strong bg-surface-subtle px-2 font-mono text-xs" />
        <Button
          type="button"
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          <Copy aria-hidden />
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
      <p role="status" className="text-xs text-pretty text-muted-foreground">
        Nothing was sent. Paste it into an email or text to {who}. They answer on any device, under their own name, and the answer comes back here.
        {expiresAt ? ` It stops working on ${formatDateTime(expiresAt)} or once they answer.` : ""} This is the only time it&rsquo;s shown.
      </p>
    </div>
  );
}
