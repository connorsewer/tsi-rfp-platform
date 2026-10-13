"use client";

import { Copy } from "lucide-react";
import { useId, useState } from "react";
import { formatDateTime } from "@/components/rfp/dates";
import { Button } from "@/components/ui/button";
import { useZone } from "@/components/shell/zone";

/**
 * Audit E-01. A review link, shown once: the field to select, Copy, and what happens next.
 * With email on (D-142) it has already gone to them by email; otherwise the person pastes it.
 * An Ask card's link (WO-ask step 3) may not name who it's for: then it reads "The link".
 */
export function LinkBox({ path, expiresAt, who, emailedTo }: { path: string; expiresAt?: string | null; who?: string; emailedTo?: string | null }) {
  const zone = useZone();
  const [copied, setCopied] = useState(false);
  const id = useId();
  const url = typeof window === "undefined" ? path : `${window.location.origin}${path}`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-table">
        {who ? `Link for ${who}` : "The link"}
      </label>
      <div className="flex gap-2">
        <input id={id} readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="h-control min-w-0 flex-1 rounded-sm border border-border-strong bg-surface-subtle px-2 font-mono text-meta" />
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
      <p role="status" className="text-meta text-pretty text-muted-foreground">
        {emailedTo ? `Emailed to ${emailedTo}. Copy it too if you want to send it another way.` : `You send it: paste it into an email or text to ${who ?? "them"}.`} They answer on any device, under their own name, and the answer comes back here.
        {expiresAt ? ` It stops working on ${formatDateTime(expiresAt, zone)} or once they answer.` : ""} This is the only time it&rsquo;s shown.
      </p>
    </div>
  );
}
