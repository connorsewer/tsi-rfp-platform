"use client";

import { Copy } from "lucide-react";
import { useId, useState } from "react";
import { formatDeadlineTime } from "@/components/rfp/dates";
import { Button } from "@/components/ui/button";
import { useZone } from "@/components/shell/zone";
import { LOST_LINK } from "@/lib/review/link-words";

/**
 * A review link, shown once: the field to select, Copy, and what happens next.
 * With email on (D-142) it has already gone to them by email; otherwise the person pastes it.
 * An Ask card's link may not name who it's for: then it reads "The link".
 * An expert's link (`desk`, D-212) stays open after an answer: everything else sent to them on the RFP goes on it.
 * The expiry says its timezone ("Oct 30, 3:34 AM Central time", D-359).
 * An expert link Signet keeps (`kept`, D-341) can be copied again from People, so it is not the only time;
 * Copy link on People gives its own `note` in place of the line under the field. Any other expert link
 * says where to find it again (`LOST_LINK`), which is true whether or not Signet kept it.
 */
export function LinkBox({
  path,
  expiresAt,
  who,
  emailedTo,
  desk = false,
  kept = false,
  note,
}: {
  path: string;
  expiresAt?: string | null;
  who?: string;
  emailedTo?: string | null;
  desk?: boolean;
  kept?: boolean;
  note?: string;
}) {
  const zone = useZone();
  const [copied, setCopied] = useState(false);
  const id = useId();
  const url =
    typeof window === "undefined" ? path : `${window.location.origin}${path}`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-table">
        {who ? `Link for ${who}` : "The link"}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          readOnly
          value={url}
          onFocus={(e) => e.currentTarget.select()}
          className="h-control min-w-0 flex-1 rounded-sm border border-border-strong bg-surface-subtle px-2 font-mono text-meta"
        />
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
        {note ?? (
          <>
            {emailedTo
              ? `Emailed to ${emailedTo}. Copy it too if you want to send it another way.`
              : `You send it: paste it into an email or text to ${who ?? "them"}.`}{" "}
            They answer on any device, under their own name, and the answer
            comes back here.
            {expiresAt
              ? desk
                ? ` It works until ${formatDeadlineTime(expiresAt, null, null, zone)}. Anything else you ask ${who ?? "them"} about, on any RFP, goes on the same link, and the end date moves later each time.`
                : ` It works until ${formatDeadlineTime(expiresAt, null, null, zone)}.`
              : ""}
            {kept
              ? " You can copy it again from People › Expert links."
              : desk
                ? ` ${LOST_LINK}`
                : " This is the only time it is shown."}
          </>
        )}
      </p>
    </div>
  );
}
