"use client";

import { Ellipsis } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HIT_AREA, HIT_Y } from "@/components/ui/hit-area";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { LinkBox } from "@/components/write/link-box";
import { weekdayMonthDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";

/** What the person's row knows about their expert link (D-273), from `pageSummary`. */
export interface ExpertLinkState {
  state: "open" | "lapsed" | "none";
  expires_at: string | null;
  waiting: number;
  rfp_links: number;
}

type Packet = {
  path: string;
  expires_at: string;
  reviewer: string;
  emailed_to: string | null;
};
export type LinkAct = (
  fd: FormData,
) => Promise<{ ok: boolean; message: string; packets?: Packet[] }>;

const things = (n: number) => (n === 1 ? "1 thing" : `${n} things`);

/**
 * D-341. In the person's window on People, one line about their expert link and where its acts are:
 * New link and Stop it live on the Expert links card only, so each act has one home.
 */
export function ExpertLinkLine({ link }: { link: ExpertLinkState }) {
  // The Expert links card lists only people something was sent to; for anyone else there is nothing to go to.
  const listed =
    link.state !== "none" || link.waiting > 0 || link.rfp_links > 0;
  const line =
    link.state === "open"
      ? `Works until ${weekdayMonthDay(link.expires_at!)}. ${link.waiting ? `${things(link.waiting)} waiting.` : "Nothing waiting."}`
      : link.waiting
        ? `${things(link.waiting)} waiting, and no link that opens.`
        : "None yet. One is made the first time something is sent to them.";
  return (
    <div className="grid gap-1.5 text-table">
      <span>Expert link</span>
      <p className="text-meta text-pretty text-muted-foreground">
        {line}
        {listed && (
          <>
            {" "}
            <a
              href="/people#expert-links-h"
              className={cn(LINK_ALONE, "rounded-xs")}
            >
              See it in Expert links
            </a>
          </>
        )}
      </p>
    </div>
  );
}

/**
 * D-273 and D-341, on an expert's row in People › Expert links: "See their page" opens what the expert sees,
 * read inside Signet, and More holds the two acts on the link. A new link is for when they lost theirs or it
 * reached someone it should not have; it shows once. Stop it ends it at once, for every RFP. Neither
 * withdraws what was asked. When something waits and no link opens, New link also stands in the row.
 */
export function ExpertLinkActs({
  personId,
  name,
  opens,
  waiting,
  needsLink,
  make,
  stop,
}: {
  personId: string;
  name: string;
  opens: boolean;
  waiting: number;
  needsLink: boolean;
  make: LinkAct;
  stop: LinkAct;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState<"make" | "stop" | null>(null);
  const [made, setMade] = useState<{
    message: string;
    packets: Packet[];
  } | null>(null);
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
      if (which === "make")
        setMade({ message: r.message, packets: r.packets ?? [] });
      else toast(r.message);
      router.refresh();
    });
  return (
    <span className="flex items-center justify-end gap-2">
      {/* A narrow pane shows this link under the name instead (expert-links-card.tsx). */}
      <a
        href={`/people/${personId}/expert-page`}
        className={cn(
          LINK_ALONE,
          HIT_Y,
          "rounded-xs text-table whitespace-nowrap @max-2xl:hidden",
        )}
      >
        See their page
      </a>
      {needsLink && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={HIT_Y}
          pending={pending}
          onClick={() => setAsking("make")}
        >
          New link…
        </Button>
      )}
      {/* One home per act: a row that needs a link has New link in the row, so More holds only Stop it, or is not there. */}
      {(!needsLink || opens) && (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`More for ${name}`}
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className={cn(
                  HIT_AREA,
                  "text-muted-foreground data-popup-open:bg-surface-hover",
                )}
              />
            }
          >
            <Ellipsis aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-44">
            {!needsLink && (
              <DropdownMenuItem onClick={() => setAsking("make")}>
                New link…
              </DropdownMenuItem>
            )}
            {opens && (
              <>
                {!needsLink && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setAsking("stop")}
                >
                  Stop it…
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <AlertDialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {asking === "stop"
                ? `Stop ${name}'s expert link?`
                : `A new expert link for ${name}?`}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">
              {asking === "stop"
                ? `It stops opening at once, for every RFP. ${waiting ? `The ${things(waiting)} waiting for them stay asked; make a new link when they should answer.` : ""}`
                : `For when ${name} lost theirs, or it reached someone it should not have. ${opens ? "Their earlier link stops working, for every RFP on it; " : ""}the new one opens everything waiting for them, answers kept.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              variant={asking === "stop" ? "destructive" : "default"}
              pending={pending}
              onClick={() => asking && go(asking)}
            >
              {asking === "stop" ? "Stop it" : "New link"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={!!made} onOpenChange={(o) => !o && setMade(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New link made</DialogTitle>
            <DialogDescription className="text-pretty">
              {made?.message}
            </DialogDescription>
          </DialogHeader>
          {made?.packets.map((p) => (
            <LinkBox
              key={p.path}
              path={p.path}
              expiresAt={p.expires_at}
              who={p.reviewer}
              emailedTo={p.emailed_to}
              desk
            />
          ))}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setMade(null)}
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </span>
  );
}
