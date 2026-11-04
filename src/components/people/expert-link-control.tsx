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
import { useZone } from "@/components/shell/zone";
import { weekdayMonthDay } from "@/lib/format/date";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { firstName } from "@/lib/text/first-name";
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
  kept?: boolean;
};
export type LinkAct = (
  fd: FormData,
) => Promise<{ ok: boolean; message: string; packets?: Packet[] }>;

/** D-341. What Copy link brings back: the link to show, or why Signet cannot show it. */
export type CopyResult =
  | {
      ok: true;
      path: string;
      expires_at: string;
      made_by: string;
      made_at: string;
      last_copy: { by: string; at: string } | null;
    }
  | {
      ok: false;
      reason:
        | "none"
        | "stopped"
        | "expired"
        | "not_kept"
        | "cannot_open"
        | "refused";
      message: string;
    };
export type CopyAct = (fd: FormData) => Promise<CopyResult>;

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

/** Why Signet cannot show the link, and the way on, which is always New link. */
function refusedWords(
  r: Extract<CopyResult, { ok: false }>,
  name: string,
  waiting: number,
): string {
  const first = firstName(name);
  // With nothing waiting there is nothing to send: the next thing sent to them makes their link.
  if (!waiting && r.reason === "not_kept")
    return `${first}'s link was made before Signet kept links, and nothing is waiting for ${first} now. Signet makes a new link the next time something is sent to ${first}.`;
  if (!waiting && r.reason !== "refused")
    return `Nothing is waiting for ${first}, so there is no link to send now. Signet makes one the next time something is sent to ${first}.`;
  const stays = `The old link stops working. ${first}'s questions and answers stay.`;
  if (r.reason === "stopped" || r.reason === "expired")
    return `This link does not work. Make a new link to send to ${first}.`;
  if (r.reason === "none")
    return `${first} has no expert link yet. Make a new link to send to ${first}.`;
  if (r.reason === "not_kept")
    return `${first}'s link was made before Signet kept links. Make a new link to send to ${first}. ${stays}`;
  if (r.reason === "cannot_open")
    return `Signet cannot open the link it kept for ${first}. Make a new link to send to ${first}. ${stays}`;
  return r.message;
}

type Asking = "make" | "stop" | "copy" | null;

/**
 * D-273 and D-341. The windows behind an expert's link acts, shared by their row on People and the banner on
 * "See their page": Copy link shows the link they have, with who copied it last, and records the copy; New
 * link makes another, shown in full; Stop it ends it at once, for every RFP. Neither of the last two withdraws
 * what was asked. When Signet cannot show a link, the way on is New link, so no act is ever a dead end.
 */
type LinkProps = {
  personId: string;
  name: string;
  opens: boolean;
  waiting: number;
  make: LinkAct;
  stop: LinkAct;
  copy: CopyAct;
};

function useLinkWindows({
  personId,
  name,
  opens,
  waiting,
  make,
  stop,
  copy,
}: LinkProps) {
  const [asking, setAsking] = useState<Asking>(null);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [made, setMade] = useState<{
    message: string;
    packets: Packet[];
  } | null>(null);
  const [copied, setCopied] = useState<CopyResult | null>(null);
  const first = firstName(name);
  const zone = useZone();
  const fd = () => {
    const f = new FormData();
    f.set("person_id", personId);
    return f;
  };
  const go = (which: "make" | "stop") =>
    start(async () => {
      const r = await (which === "make" ? make : stop)(fd());
      setAsking(null);
      setCopied(null);
      if (!r.ok) return void toast.error(r.message);
      if (which === "make")
        setMade({ message: r.message, packets: r.packets ?? [] });
      else toast(r.message);
      router.refresh();
    });
  const ask = (a: Exclude<Asking, null>) => {
    setAsking(a);
    if (a !== "copy") return;
    // The copy is recorded when Signet shows the link, so the record holds even if the clipboard fails.
    setCopied(null);
    if (pending) return;
    start(async () => {
      try {
        setCopied(await copy(fd()));
      } catch {
        setCopied({ ok: false, reason: "refused", message: "Signet could not get the link. Try again." });
      }
    });
  };
  const close = () => {
    setAsking(null);
    setCopied(null);
  };
  const windows = (
    <>
      <Dialog open={asking === "copy"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="sm:max-w-md">
          {copied?.ok ? (
            <>
              <DialogHeader>
                <DialogTitle>{name}&apos;s expert link</DialogTitle>
                <DialogDescription className="text-pretty">
                  Anyone who has this link can answer as {first}, so send it
                  only to {first}.
                </DialogDescription>
              </DialogHeader>
              <LinkBox
                path={copied.path}
                who={name}
                note={`Signet recorded this copy. Works until ${formatDeadlineTime(copied.expires_at, null, null, zone)}. Made by ${copied.made_by} on ${weekdayMonthDay(copied.made_at, zone)}. ${copied.last_copy ? `Last copied by ${copied.last_copy.by} on ${weekdayMonthDay(copied.last_copy.at, zone)}.` : "Nobody copied it before you."}`}
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>
                  Done
                </Button>
              </DialogFooter>
            </>
          ) : copied ? (
            <>
              <DialogHeader>
                <DialogTitle>Signet cannot show this link</DialogTitle>
                <DialogDescription className="text-pretty">
                  {refusedWords(copied, name, waiting)}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>
                  {waiting && copied.reason !== "refused" ? "Cancel" : "Done"}
                </Button>
                {waiting > 0 && copied.reason !== "refused" && (
                  <Button
                    type="button"
                    pending={pending}
                    onClick={() => go("make")}
                  >
                    New link
                  </Button>
                )}
              </DialogFooter>
            </>
          ) : (
            <DialogHeader>
              <DialogTitle>{name}&apos;s expert link</DialogTitle>
              <DialogDescription>Getting the link.</DialogDescription>
            </DialogHeader>
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={asking === "make" || asking === "stop"}
        onOpenChange={(o) => !o && setAsking(null)}
      >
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
              onClick={() =>
                (asking === "make" || asking === "stop") && go(asking)
              }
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
              kept={p.kept}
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
    </>
  );
  return { ask, windows };
}

/**
 * D-273 and D-341, on an expert's row in People › Expert links: "See their page" opens what the expert sees,
 * read inside Signet, and More holds Copy link, New link and Stop it. When something waits and no link
 * opens, New link stands in the row instead, so each act has one home.
 */
export function ExpertLinkActs({
  needsLink,
  ...p
}: LinkProps & { needsLink: boolean }) {
  const { personId, name, opens } = p;
  const { ask, windows } = useLinkWindows(p);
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
          onClick={() => ask("make")}
        >
          New link…
        </Button>
      )}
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
          <DropdownMenuItem onClick={() => ask("copy")}>
            Copy link…
          </DropdownMenuItem>
          {!needsLink && (
            <DropdownMenuItem onClick={() => ask("make")}>
              New link…
            </DropdownMenuItem>
          )}
          {opens && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => ask("stop")}
              >
                Stop it…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {windows}
    </span>
  );
}

/** D-341. Copy link on the banner of "See their page": the same window and the same record as the row's. */
export function ExpertPageCopy(p: LinkProps) {
  const { ask, windows } = useLinkWindows(p);
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={HIT_Y}
        onClick={() => ask("copy")}
      >
        Copy link…
      </Button>
      {windows}
    </>
  );
}
