"use client";

import { Copy, Link2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { formatDateTime } from "@/components/rfp/dates";
import { useZone } from "@/components/shell/zone";
import { Button } from "@/components/ui/button";
import type { RouteShare as Share } from "@/app/intake/actions";
import { HELP } from "@/components/tsi/human-act";

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
    return true;
  } catch {
    toast.error("The browser did not let Signet copy the text. Select it and copy it yourself.");
    return false;
  }
}

/**
 * D-176. Right after routing: the note for the person, ready to paste into an email or Teams,
 * with the link in it. Shown once, since only a hash of the link is kept; "New link and note"
 * on the item makes another. With email on it has already gone, and copying is optional.
 */
export function RouteShare({ share, children }: { share: Share; children?: React.ReactNode }) {
  const zone = useZone();
  const id = useId();
  const [copied, setCopied] = useState(false);
  const url = share.note.match(/https?:\/\/\S+\/r\/\S+/)?.[0] ?? (typeof window === "undefined" ? share.path : `${window.location.origin}${share.path}`);
  return (
    <section aria-labelledby={`${id}-h`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-h`} className="text-body font-semibold text-pretty">
          {share.emailed_to ? `Emailed to ${share.emailed_to}` : `Send this to ${share.to}`}
        </h2>
        <p className={HELP}>
          {share.emailed_to
            ? "Copy it too if you would rather send it another way."
            : `Paste it into an email or a Teams message.${share.email_note ? ` ${share.email_note}` : ""}`}{" "}
          They answer from the link on any device, with no account, and their answer comes back to your Today. Until then the item waits on your Today under Waiting. The link works until {formatDateTime(share.expires_at, zone)}.
        </p>
      </div>
      <label htmlFor={`${id}-note`} className="sr-only">
        Note for {share.to}
      </label>
      <textarea
        id={`${id}-note`}
        readOnly
        value={share.note}
        rows={Math.min(16, share.note.split("\n").length + 1)}
        onFocus={(e) => e.currentTarget.select()}
        className="w-full resize-y rounded-sm border border-border-strong bg-surface-subtle px-3 py-2 text-table text-pretty"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant={copied ? "outline" : "default"} data-primary-act onClick={async () => setCopied(await copy(share.note, "Copied. Paste it into an email or Teams."))}>
          <Copy aria-hidden />
          {copied ? "Copied" : "Copy note"}
        </Button>
        <Button type="button" variant="outline" onClick={() => void copy(url, "Link copied.")}>
          <Link2 aria-hidden />
          Copy link only
        </Button>
        <span className="ml-auto flex items-center gap-2">{children}</span>
      </div>
    </section>
  );
}

/**
 * D-176. A routed item's status for the router, and a fresh link and note when the first is lost,
 * expired or never sent. Making one withdraws the last, so only the newest link works.
 */
export function RouteAgain({ intake_event_id, label = "New link and note", action }: { intake_event_id: string; label?: string; action: (id: string) => Promise<{ ok: boolean; error?: string; share?: Share }> }) {
  const [share, setShare] = useState<Share | null>(null);
  const [pending, setPending] = useState(false);
  if (share) return <RouteShare share={share} />;
  return (
    <Button
      type="button"
      variant="outline"
      disabled={pending}
      className="self-start"
      onClick={async () => {
        setPending(true);
        const r = await action(intake_event_id);
        setPending(false);
        if (!r.ok || !r.share) {
          toast.error(r.error ?? "The link was not made.");
          return;
        }
        setShare(r.share);
      }}
    >
      <Link2 aria-hidden />
      {pending ? "Making the link" : label}
    </Button>
  );
}
