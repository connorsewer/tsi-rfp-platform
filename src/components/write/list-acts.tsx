"use client";

import { count } from "@/lib/format/count";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import type { ActResult } from "@/components/tsi/human-act";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { OwnerSheet, type OwnerPerson } from "./owner-sheet";

type Run = (rfp_id: string) => Promise<{ ok: boolean; message: string }>;

/**
 * Audit W-12. The list's whole-RFP acts in one place: the next act as a button (Draft all, Stop,
 * or Approve the clean answers once nothing is left to draft), the rest in one menu, and one
 * line that says where the list stands. Replaces three stacked rows.
 */
export function ListActs({
  rfpId,
  actorId,
  status,
  remaining,
  cost,
  running,
  draftAll,
  stop,
  lastTime,
  startFromLastTime,
  clean,
  approveClean,
  owners,
}: {
  rfpId: string;
  actorId: string;
  /** "80 without a draft · about $8.00 · 12 of 83 with an owner". */
  status: string;
  remaining: number;
  /** Audit M24: what Draft all spends, "about $8.20", asked before it starts. */
  cost?: string | null;
  running: boolean;
  draftAll: Run;
  stop: Run;
  lastTime: { year: string; ready: number } | null;
  startFromLastTime: (rfp_id: string, actor_id: string) => Promise<{ ok: boolean; message: string }>;
  /** Audit W-10: answers nothing asks a person about. */
  clean: number;
  approveClean: Run;
  owners: {
    actorName: string;
    total: number;
    unassigned: number;
    sections: Array<{ section: string; count: number }>;
    people: OwnerPerson[];
    assignGroup: (rfp_id: string, formData: FormData) => Promise<ActResult>;
    fill: (rfp_id: string) => Promise<ActResult>;
  };
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [ownersOpen, setOwnersOpen] = useState(false);
  const [confirmClean, setConfirmClean] = useState(false);
  // Audit M24: Draft all spends money, so the first press asks and the second starts it.
  const [askingAll, setAskingAll] = useState(false);
  useEffect(() => {
    if (!askingAll) return;
    const t = setTimeout(() => setAskingAll(false), 4000);
    return () => clearTimeout(t);
  }, [askingAll]);
  const call = (fn: () => Promise<{ ok: boolean; message: string }>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      after?.();
      router.refresh();
    });

  const primary = running ? (
    <Button size="sm" variant="outline" disabled={pending} aria-busy={pending} onClick={() => call(() => stop(rfpId))}>
      <LoaderCircle aria-hidden className="animate-spin" />
      Stop drafting
    </Button>
  ) : remaining > 0 ? (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      aria-busy={pending}
      onBlur={() => setAskingAll(false)}
      onClick={() => {
        if (!askingAll) return setAskingAll(true);
        setAskingAll(false);
        call(() => draftAll(rfpId));
      }}
    >
      {pending && <LoaderCircle aria-hidden className="animate-spin" />}
      {askingAll ? `Draft ${remaining}${cost ? ` for ${cost}` : ""}?` : `Draft all ${remaining}`}
    </Button>
  ) : clean > 0 ? (
    <Button size="sm" variant="outline" disabled={pending} onClick={() => setConfirmClean(true)}>
      Approve {clean} clean
    </Button>
  ) : null;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        {primary}
        {/* Audit RF-25: a menu of one is a button. */}
        {!lastTime && !(clean > 0 && (remaining > 0 || running)) ? (
          <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setOwnersOpen(true)}>
            Assign owners
          </Button>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" variant="ghost" className="text-muted-foreground" />}>
              {primary ? "More" : "Acts"}
              <ChevronDown aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-56">
              {lastTime && (
                <DropdownMenuItem disabled={pending} onClick={() => call(() => startFromLastTime(rfpId, actorId))}>
                  Start {count(lastTime.ready, "question")} from the {lastTime.year} submission
                </DropdownMenuItem>
              )}
              {clean > 0 && (remaining > 0 || running) && (
                <DropdownMenuItem disabled={pending} onClick={() => setConfirmClean(true)}>
                  Approve {count(clean, "clean answer")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => setOwnersOpen(true)}>Assign owners</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <p className="truncate text-meta text-tertiary" title={status}>
        {status}
      </p>
      <OwnerSheet rfpId={rfpId} {...owners} open={ownersOpen} onOpenChange={setOwnersOpen} />
      <AlertDialog open={confirmClean} onOpenChange={setConfirmClean}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Approve {count(clean, "clean answer")}?</AlertDialogTitle>
            <AlertDialogDescription>
              Each one had its checks run on this version with every claim supported, clears every confidence line in the policy, has no open question or unsupported inference, cites no library text that changed, and fits its limit. Each is approved on its own record, as you. Flagged answers are never in this set.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button disabled={pending} aria-busy={pending} onClick={() => call(() => approveClean(rfpId), () => setConfirmClean(false))}>
              {pending && <LoaderCircle aria-hidden className="animate-spin" />}
              Approve {clean}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
