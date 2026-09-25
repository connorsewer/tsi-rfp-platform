"use client";

import { Check, Copy } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useEmailOn } from "@/components/shell/email-provider";

export interface PacketOwner {
  owner_id: string;
  owner_name: string;
  count: number;
  out: number;
}

/**
 * D-029. Under the recheck act: instead of rechecking every entry yourself, make one link per
 * owner that covers all of theirs. The link shows once; with email on (D-142) it has gone to them by email, otherwise it is to paste into your own.
 */
export function RecheckPackets({ owners, make }: { owners: PacketOwner[]; make: (owner_id: string) => Promise<{ ok: boolean; message: string; path?: string; emailed_to?: string | null }> }) {
  const [links, setLinks] = useState<Record<string, { name: string; count: number; url: string; emailed: boolean }>>({});
  const emailOn = useEmailOn();
  const [copied, setCopied] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // The owner whose link is being made, so that row alone shows the Spinner.
  const [making, setMaking] = useState<string | null>(null);
  // An owner whose link was just made drops off the server's list; keep showing their link.
  const rows: PacketOwner[] = [
    ...Object.entries(links)
      .filter(([id]) => !owners.some((o) => o.owner_id === id))
      .map(([owner_id, l]) => ({ owner_id, owner_name: l.name, count: l.count, out: 0 })),
    ...owners,
  ];
  if (rows.length === 0) return null;
  return (
    <details open={Object.keys(links).length > 0 || undefined} className="group mt-4 rounded-md border border-border text-table">
      <summary className="flex min-h-9 cursor-pointer items-center px-3 text-muted-foreground">Or ask the owners: one recheck link each</summary>
      <ul className="flex flex-col divide-y divide-border border-t border-border">
        {rows.map((o) => {
          const url = links[o.owner_id]?.url;
          return (
            <li key={o.owner_id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
              <span className="min-w-0 flex-1">
                {o.owner_name}
                <span className="text-muted-foreground">
                  {" "}
                  · {url ? `${o.count} in this link${links[o.owner_id]?.emailed ? ", emailed" : ""}` : `${o.count} due`}
                  {!url && o.out ? `, ${o.out} already out` : ""}
                </span>
              </span>
              {url ? (
                <span className="flex w-full items-center gap-2">
                  <input readOnly value={url} aria-label={`Recheck link for ${o.owner_name}`} className="min-w-0 flex-1 rounded-sm border border-border bg-surface px-2 py-1 font-mono text-meta" onFocus={(e) => e.currentTarget.select()} />
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={async () => {
                      await navigator.clipboard.writeText(url);
                      setCopied(o.owner_id);
                    }}
                  >
                    {copied === o.owner_id ? <Check aria-hidden /> : <Copy aria-hidden />}
                    {copied === o.owner_id ? "Copied" : "Copy"}
                  </Button>
                </span>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pending && making !== o.owner_id}
                  pending={pending && making === o.owner_id}
                  onClick={() => {
                    setMaking(o.owner_id);
                    start(async () => {
                      const r = await make(o.owner_id);
                      if (!r.ok || !r.path) return void toast.error(r.message);
                      toast(r.message);
                      setLinks((l) => ({ ...l, [o.owner_id]: { name: o.owner_name, count: o.count, url: `${window.location.origin}${r.path}`, emailed: Boolean(r.emailed_to) } }));
                    });
                  }}
                >
                  {emailOn ? "Email link" : "Make link"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
