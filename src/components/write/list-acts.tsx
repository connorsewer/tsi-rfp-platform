"use client";

import { count } from "@/lib/format/count";
import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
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
import { Spinner } from "@/components/ui/spinner";

type Run = (rfp_id: string) => Promise<{ ok: boolean; message: string }>;

/**
 * Audit W-12. The list's whole-RFP acts in one place: the next act as a button (Stop, or Approve
 * the clean answers), the rest in More (Draft all is an override there, AG-S4), and one line that
 * says where the list stands. Replaces three stacked rows.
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
  // Audit M24: Draft all spends money, so it asks with the estimate before it starts.
  const [askingAll, setAskingAll] = useState(false);
  const call = (fn: () => Promise<{ ok: boolean; message: string }>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      after?.();
      router.refresh();
    });

  // Connor 2026-09-25 (AG-S4): first drafts start by themselves once the plan is approved, so
  // Draft all is an override in More. The button is Stop while a run is going, or Approve clean.
  const primary = running ? (
    <Button size="sm" variant="outline" pending={pending} onClick={() => call(() => stop(rfpId))}>
      {/* The drafting run's own Spinner; while Stop is pending, the button's takes its place. */}
      {!pending && <Spinner />}
      Stop drafting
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
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="sm" variant="ghost" className="text-muted-foreground" />}>
            More
            <ChevronDown aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-56">
            {remaining > 0 && !running && (
              <DropdownMenuItem disabled={pending} onClick={() => setAskingAll(true)}>
                Draft all {remaining}
              </DropdownMenuItem>
            )}
            {lastTime && (
              <DropdownMenuItem disabled={pending} onClick={() => call(() => startFromLastTime(rfpId, actorId))}>
                Start {count(lastTime.ready, "question")} from the {lastTime.year} submission
              </DropdownMenuItem>
            )}
            {clean > 0 && running && (
              <DropdownMenuItem disabled={pending} onClick={() => setConfirmClean(true)}>
                Approve {count(clean, "clean answer")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => setOwnersOpen(true)}>Assign owners</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <p className="truncate text-meta text-tertiary" title={status}>
        {status}
      </p>
      <OwnerSheet rfpId={rfpId} {...owners} open={ownersOpen} onOpenChange={setOwnersOpen} />
      <AlertDialog open={askingAll} onOpenChange={setAskingAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Draft all {remaining}?</AlertDialogTitle>
            <AlertDialogDescription>
              {cost ? `This spends ${cost}. ` : ""}Every question without a draft gets one, and the checks read each draft as it lands. Nothing is approved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button pending={pending} onClick={() => call(() => draftAll(rfpId), () => setAskingAll(false))}>
              Draft {remaining}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
            <Button pending={pending} onClick={() => call(() => approveClean(rfpId), () => setConfirmClean(false))}>
              Approve {clean}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
