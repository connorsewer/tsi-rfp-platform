"use client";

import { useId, useSyncExternalStore } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import type { InboxCandidate } from "@/lib/library/inbox";
import { sentLabel } from "@/lib/library/add-trust";

/** D-643: one choice per person, the same on every bid, kept in this browser. Checked unless the person unchecked it. */
const KEY = "signet.add.approve-as-sent";
const listeners = new Set<() => void>();

export function useApproveAsSent(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    (fire) => {
      listeners.add(fire);
      window.addEventListener("storage", fire);
      return () => {
        listeners.delete(fire);
        window.removeEventListener("storage", fire);
      };
    },
    () => window.localStorage.getItem(KEY) !== "off",
    () => true,
  );
  const set = (next: boolean) => {
    window.localStorage.setItem(KEY, next ? "on" : "off");
    for (const fire of listeners) fire();
  };
  return [on, set];
}

/** The bid's sent line: shown when any answer has a sent day, with how many have none when the list is mixed. */
export function ApproveAsSent({ items, on, onChange }: { items: readonly InboxCandidate[]; on: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  const sent = items.filter((c) => c.sent);
  if (!sent.length) return null;
  const newest = sent.reduce((a, b) => (b.sent!.on > a.sent!.on ? b : a)).sent!;
  const none = items.length - sent.length;
  return (
    <div className="flex flex-col gap-0.5 border-b border-divider px-4 py-2">
      <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center gap-2.5 text-table text-pretty sm:min-h-8">
        <Checkbox id={id} checked={on} onCheckedChange={(v) => onChange(v === true)} />
        <span>
          Approve as sent to {newest.to}, {sentLabel(newest.on)}
        </span>
      </label>
      {none > 0 && <p className="pl-6.5 text-meta text-muted-foreground">{none === 1 ? "1 has" : `${none} have`} no sent day and {none === 1 ? "goes" : "go"} in unreviewed.</p>}
    </div>
  );
}
