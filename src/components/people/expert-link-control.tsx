"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LinkBox } from "@/components/write/link-box";
import { monthDay } from "@/lib/format/date";

/** What the person's row knows about their expert link (D-273), from `pageSummary`. */
export interface ExpertLinkState {
  state: "open" | "lapsed" | "none";
  expires_at: string | null;
  waiting: number;
  rfp_links: number;
}

type Packet = { path: string; expires_at: string; reviewer: string; emailed_to: string | null };
type LinkAct = (fd: FormData) => Promise<{ ok: boolean; message: string; packets?: Packet[] }>;

const things = (n: number) => (n === 1 ? "1 thing" : `${n} things`);

/**
 * D-273 in the person's dialog on People: their one expert link across RFPs, what is waiting on it,
 * and the two acts on it. A new link is for when they lost theirs or it reached someone it shouldn't
 * have; it shows once. Stop ends it at once, for every RFP. Neither withdraws what was asked.
 */
export function ExpertLinkControl({ personId, name, link, make, stop }: { personId: string; name: string; link: ExpertLinkState; make: LinkAct; stop: LinkAct }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState<"make" | "stop" | null>(null);
  const [made, setMade] = useState<{ message: string; packets: Packet[] } | null>(null);
  const [stopped, setStopped] = useState(false);
  const opens = link.state === "open" || link.rfp_links > 0;
  const fd = () => {
    const f = new FormData();
    f.set("person_id", personId);
    return f;
  };
  const go = (which: "make" | "stop") =>
    start(async () => {
      const r = await (which === "make" ? make : stop)(fd());
      setAsking(null);
      if (!r.ok) return void toast.error(r.message);
      setStopped(which === "stop");
      if (which === "make") setMade({ message: r.message, packets: r.packets ?? [] });
      else toast(r.message);
      router.refresh();
    });
  const line =
    stopped && link.state !== "open"
      ? `Stopped now.${link.waiting ? ` ${things(link.waiting)} waiting stay asked; make a new link when ${name} should answer.` : ""}`
      : link.state === "open"
        ? `Works until ${monthDay(link.expires_at!)}. ${link.waiting ? `${things(link.waiting)} waiting.` : "Nothing waiting."} Everything sent to ${name}, on any RFP, goes on this one link. Stop it and New link act at once, without Save.`
        : link.waiting
          ? `${things(link.waiting)} waiting, and no link that opens${link.state === "lapsed" ? " (theirs expired)" : ""}. Make one to send them.`
          : `None yet. One is made the first time something is sent to ${name}.`;
  return (
    <div className="grid gap-1.5 text-table">
      <div className="flex items-center justify-between gap-2">
        <span>Expert link</span>
        <span className="flex gap-1">
          {opens && (
            <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" disabled={pending} onClick={() => setAsking("stop")}>
              Stop it
            </Button>
          )}
          {link.waiting > 0 && (
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setAsking("make")}>
              {opens ? "New link…" : "Make a link…"}
            </Button>
          )}
        </span>
      </div>
      <p className="text-meta text-pretty text-muted-foreground">{line}</p>
      <AlertDialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking === "stop" ? `Stop ${name}'s expert link?` : `A new expert link for ${name}?`}</AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">
              {asking === "stop"
                ? `It stops opening at once, for every RFP. ${link.waiting ? `The ${things(link.waiting)} waiting for them stay asked; make a new link when they should answer.` : ""}`
                : `For when ${name} lost theirs, or it reached someone it should not have. ${opens ? "Their earlier link stops working, for every RFP on it; " : ""}the new one opens everything waiting for them, answers kept.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant={asking === "stop" ? "destructive" : "default"} pending={pending} onClick={() => asking && go(asking)}>
              {asking === "stop" ? "Stop the link" : "Make a new link"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={!!made} onOpenChange={(o) => !o && setMade(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New link made</DialogTitle>
            <DialogDescription className="text-pretty">{made?.message}</DialogDescription>
          </DialogHeader>
          {made?.packets.map((p) => (
            <LinkBox key={p.path} path={p.path} expiresAt={p.expires_at} who={p.reviewer} emailedTo={p.emailed_to} desk />
          ))}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setMade(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
